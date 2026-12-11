import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { publishDocuments } from '../../knowledge/index.mjs';
import { safeUrl } from '../../workers/browser/policy.mjs';
import { RequestError } from './workflow.mjs';

const ticketDigest = value => createHash('sha256').update(value).digest();
const ticketLifetime = 90_000;

export function launcherLogin(origin) {
  let pending;
  return {
    issue() {
      const code = randomBytes(32).toString('base64url');
      pending = { digest: ticketDigest(code), expires: Date.now() + ticketLifetime };
      return code;
    },
    use(request, code) {
      if (request.headers.origin !== origin || request.socket.remoteAddress !== '127.0.0.1' ||
          typeof code !== 'string' || !/^[a-z0-9_-]{43}$/iu.test(code) || !pending ||
          pending.expires <= Date.now() || !timingSafeEqual(ticketDigest(code), pending.digest)) {
        throw new RequestError(401, 'The sign-in link has expired. Open Start QA again or sign in with your local password.');
      }
      pending = undefined;
    },
  };
}

export async function loadSample(origin) {
  if (!origin) return null;
  const url = safeUrl(origin);
  if (url?.origin !== origin || url.hostname !== '127.0.0.1' || url.protocol !== 'http:') {
    throw new Error('The practice site must use a local loopback HTTP address.');
  }
  const base64 = await readFile(new URL('../../examples/expenses/knowledge/expense-policy.md', import.meta.url), 'base64');
  return {
    origin,
    name: 'Meal Expense Draft Practice',
    // The sample is built from the shipped site, not any browser-discovered permission.
    site: {
      url: origin + '/expenses/new',
      startPaths: origin + '/expenses',
      readPaths: ['/', '/style.css', '/expenses/find', '/expenses/lookup'].map(path => origin + path).join('\n'),
      writePaths: origin + '/expenses/save',
      confirm: true,
    },
    file: { name: 'expense-policy.md', base64 },
  };
}

export async function createSample({ body, sample, sites, store }) {
  if (!sample || body.confirm !== true || body.origin !== sample.origin) {
    throw new RequestError(403, 'Check the current practice site and confirm the test scope.');
  }
  const project = { id: randomUUID(), name: sample.name, snapshots: [], sampleOrigin: sample.origin };
  const policy = sites.preview(sample.site, { issuedReferencePath: '/expenses/lookup' });
  await publishDocuments(project, [sample.file], (digest, bytes) => store.saveOriginal(project.id, digest, bytes));
  store.insertSampleProject(project, { ...policy, revision: randomUUID() });
  return project;
}
