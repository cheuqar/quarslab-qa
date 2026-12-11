import { createServer } from 'node:http';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, open, readFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import { actionTypes, chooseSite, loadPolicy, loginInput, presetSignInPath, runIdPattern, sitePolicy, validateWriteScope } from './policy.mjs';
import { BrowserSession } from './session.mjs';
import { inspectForms, inspectPresetForms } from './site-preview.mjs';

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function readInput(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 64 * 1024) throw new RequestError(413, 'Browser command body is too large.');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  } catch {
    throw new RequestError(400, 'Expected a JSON browser command.');
  }
}

function reply(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
}

function getToken() {
  const filename = process.env.ASTRA_BROWSER_TOKEN_FILE;
  return filename ? readFile(filename, 'utf8').then(value => value.trim()) : process.env.ASTRA_BROWSER_TOKEN;
}

const token = await getToken();
if (typeof token !== 'string' || token.length < 24) throw new Error('Configure a browser token of at least 24 characters.');
const expectedAuthorization = Buffer.from('Bearer ' + token);
const root = resolve(process.env.ASTRA_BROWSER_SPOOL ?? '/tmp/astra-browser');
const claims = resolve(process.env.ASTRA_BROWSER_CLAIMS ?? resolve(root, 'write-claims'));
const personal = process.env.ASTRA_PERSONAL_MODE === '1';
const host = process.env.ASTRA_BROWSER_HOST || '127.0.0.1';
const port = Number(process.env.ASTRA_BROWSER_PORT || 8790);
if (personal && host !== '127.0.0.1') throw new Error('The personal browser worker must listen on IPv4 loopback.');
const targets = process.env.ASTRA_BROWSER_POLICY ? await loadPolicy(process.env.ASTRA_BROWSER_POLICY) : new Map();
const recordVideo = process.env.ASTRA_BROWSER_RECORD_VIDEO === '1';
await mkdir(root, { recursive: true, mode: 0o700 });
await mkdir(claims, { recursive: true, mode: 0o700 });

const browser = await chromium.launch({
  chromiumSandbox: true,
  args: ['--force-webrtc-ip-handling-policy=disable_non_proxied_udp'],
});
const sessions = new Map();
const runs = new Set();
const sessionIdPath = /^\/sessions\/([a-f0-9-]+)\/(observe|act|reconcile|close|artifacts\/([a-z0-9-]+))$/;

function admit(input) {
  let supplied;
  try {
    if (input?.policy !== undefined) supplied = sitePolicy(input.policy);
  } catch {
    throw new RequestError(403, 'The submitted browser site policy is invalid.');
  }
  const protectedOrigins = [process.env.ASTRA_HUB_ORIGIN, `http://127.0.0.1:${server.address().port}`];
  const target = chooseSite({ targets, personal, current: supplied, protectedOrigins }, input?.url);
  if (!target) throw new RequestError(403, 'The start URL is outside the admitted browser site policy.');
  if (supplied && JSON.stringify(supplied) !== JSON.stringify(target.policy)) {
    throw new RequestError(409, 'Hub and browser site policies differ. Restart the services with the same deployment policy.');
  }
  return target;
}

function claimIdentity(target) {
  return createHash('sha256').update(JSON.stringify([target.url.href, target.policy])).digest('hex');
}

async function claimWrite(filename, identity) {
  let file;
  try {
    file = await open(filename, 'wx', 0o600);
    await file.writeFile(identity);
    await file.sync();
    return true;
  } catch {
    // An existing or unavailable claim never permits sending the production request.
    return false;
  } finally {
    await file?.close().catch(() => {});
  }
}

async function probe(target, { inspectForms: includeForms, inspectPresets } = {}) {
  if (inspectPresets) {
    if (!personal || target.policy.login) throw new RequestError(403, 'Preset inspection requires a local practice site.');
    try {
      presetSignInPath(target.policy.origin, target.url.pathname);
    } catch (error) {
      throw new RequestError(403, error.message);
    }
  }
  const preset = target.policy.login?.mode === 'preset';
  if (preset && !personal) throw new RequestError(403, 'Preset sign-in requires the local personal browser worker.');
  const scratch = await mkdtemp(resolve(root, 'probe-'));
  const session = new BrowserSession({ browser, target, directory: resolve(scratch, 'browser'), allowWrites: false, inspectPresets });
  const checkedPage = target.policy.login && !preset || inspectPresets ? { checkedPage: 'login' } : {};
  try {
    const httpStatus = await session.start({ timeout: 15_000, probe: !preset });
    const reachable = httpStatus >= 200 && httpStatus < 300;
    const result = { status: reachable ? 'reachable' : 'site_http_error', httpStatus, ...checkedPage };
    if (reachable && preset) result.account = session.observedIdentity;
    if (reachable && inspectPresets) result.presets = await inspectPresetForms(session.page);
    if (includeForms && !inspectPresets) result.forms = reachable && !target.policy.login ? await inspectForms(session.page, target.policy.origin) : [];
    return result;
  } catch {
    return { status: session.navigationIssue || 'site_unreachable', ...checkedPage };
  } finally {
    await session.context?.close().catch(() => {});
    await rm(scratch, { recursive: true, force: true });
  }
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://worker');
    if (url.pathname === '/health' && req.method === 'GET') {
      return reply(res, browser.isConnected() ? 200 : 503, { ready: browser.isConnected() });
    }
    const provided = Buffer.from(req.headers.authorization ?? '');
    if (provided.length !== expectedAuthorization.length || !timingSafeEqual(provided, expectedAuthorization)) {
      return reply(res, 401, { error: 'Browser worker authorization required.' });
    }
    if (url.pathname === '/probe' && req.method === 'POST') {
      const input = await readInput(req);
      return reply(res, 200, await probe(admit(input), {
        inspectForms: input.inspectForms === true, inspectPresets: input.inspectPresets === true,
      }));
    }
    if (url.pathname === '/sessions' && req.method === 'POST') {
      const input = await readInput(req);
      if (!input || typeof input.runId !== 'string' || !runIdPattern.test(input.runId) ||
          (input.allowedActions !== undefined && (!Array.isArray(input.allowedActions) || input.allowedActions.some(type => !actionTypes.includes(type))))) {
        throw new RequestError(400, 'Invalid browser run identity or actions.');
      }
      const target = admit(input);
      try {
        validateWriteScope(target.policy, input.allowWrites === true);
      } catch (error) {
        throw new RequestError(400, error.message);
      }
      const recoverySession = input.reconcile === true;
      const claimFile = resolve(claims, input.runId.toLowerCase() + '.claim');
      const identity = claimIdentity(target);
      let credentials;
      if (target.policy.login) {
        if (!personal) throw new RequestError(403, 'Protected sign-in requires the local personal browser worker.');
        try {
          credentials = loginInput(target.policy.login, input.credentials);
        } catch {
          throw new RequestError(400, 'The required test sign-in input is unavailable.');
        }
        if (input.allowWrites === true && input.allowSameRecordLookup !== true) {
          throw new RequestError(403, 'Protected writes require a single new record and exact readback authorization.');
        }
      }
      if (recoverySession) {
        if (!target.policy.recovery || input.allowWrites === true
            || await readFile(claimFile, 'utf8').catch(() => '') !== identity) {
          throw new RequestError(409, 'No matching write claim is available for read-only reconciliation.');
        }
        const previous = [...sessions.values()].find(entry => entry.runId === input.runId && !entry.recoverySession);
        if (previous) await previous.serial(() => previous.finish()).catch(() => {});
      } else if (runs.has(input.runId)) {
        throw new RequestError(409, 'The browser run has already been opened. Inspect the saved attempt.');
      }
      const id = randomUUID();
      const session = new BrowserSession({
        browser, target, directory: resolve(root, id), runId: input.runId,
        allowedActions: input.allowedActions, allowWrites: input.allowWrites,
        allowSameRecordLookup: input.allowWrites === true && input.allowSameRecordLookup === true,
        recordVideo: recordVideo && target.policy.recordVideo === true, credentials, recoverySession,
        ...(recoverySession ? {} : { claimWrite: () => claimWrite(claimFile, identity) }),
      });
      session.recoverySession = recoverySession;
      sessions.set(id, session);
      if (!recoverySession) runs.add(input.runId);
      try {
        const httpStatus = await session.start();
        if (httpStatus < 200 || httpStatus >= 300) {
          session.navigationIssue = 'site_http_error';
          throw new Error('Unsuccessful HTTP response from the start page.');
        }
      } catch {
        await session.finish().catch(() => {});
        throw new RequestError(502, `Could not open the admitted browser target (${session.navigationIssue || 'site_unreachable'}).`);
      }
      return reply(res, 201, { id, runId: input.runId, url: session.startUrl });
    }
    const match = sessionIdPath.exec(url.pathname);
    const session = match && sessions.get(match[1]);
    if (!session) throw new RequestError(404, 'Browser session not found.');
    session.lastAccess = Date.now();
    if (match[3] && req.method === 'GET') {
      const artifact = session.artifacts.find(item => item.id === match[3]);
      if (!artifact) throw new RequestError(404, 'Browser artifact not found.');
      const stream = createReadStream(resolve(session.directory, artifact.filename));
      stream.on('error', error => res.destroy(error));
      res.on('close', () => stream.destroy());
      res.writeHead(200, { 'Content-Type': artifact.mime, 'Content-Length': artifact.bytes, 'Cache-Control': 'no-store' });
      return stream.pipe(res);
    }
    if (req.method !== 'POST') throw new RequestError(405, 'Expected POST.');
    if (match[2] === 'close') return reply(res, 200, await session.serial(() => session.finish()));
    if (session.closed) throw new RequestError(409, 'Browser session is closed.');
    if (session.recoverySession) {
      if (match[2] !== 'reconcile') throw new RequestError(403, 'This session can only reconcile a matching write.');
      const outcome = await session.serial(async () => {
        try {
          return await session.reconcile(session.runId);
        } catch {
          return { status: 'unknown', code: session.navigationIssue ?? 'readback_unavailable' };
        }
      });
      return reply(res, 200, outcome);
    }
    if (match[2] === 'observe') {
      return reply(res, 200, await session.serial(async () => {
        try {
          return await session.observe();
        } catch {
          const code = session.failedRecordBoundary ? 'record_scope_unverified' : session.navigationIssue;
          throw new RequestError(409, `Could not capture admitted evidence (${code || 'observation_unavailable'}).`);
        }
      }));
    }
    if (match[2] === 'act') {
      const input = await readInput(req);
      return reply(res, 200, await session.serial(() => session.act(input)));
    }
    throw new RequestError(404, 'Unknown browser command.');
  } catch (error) {
    reply(res, error.status ?? 500, { error: error.status ? error.message : 'Browser operation failed.' });
  }
});

const cleanup = setInterval(async () => {
  const time = Date.now();
  for (const [id, session] of sessions) {
    if (time - session.lastAccess < 45 * 60 * 1000) continue;
    if (!session.closed) {
      await session.serial(() => session.finish()).catch(() => {});
    } else {
      await rm(session.directory, { recursive: true, force: true });
      sessions.delete(id);
    }
  }
}, 5 * 60 * 1000);
cleanup.unref();

server.listen(port, host, () => {
  if (personal) process.send?.({ type: 'ready', port: server.address().port });
});
let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  clearInterval(cleanup);
  server.close();
  await Promise.allSettled([...sessions.values()].map(session => session.serial(() => session.finish())));
  await browser.close();
  if (personal && process.connected) process.disconnect();
}
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, shutdown);
}
if (personal && process.send) {
  process.on('message', message => { if (message === 'quarslab:stop') void shutdown(); });
  process.once('disconnect', shutdown);
}
