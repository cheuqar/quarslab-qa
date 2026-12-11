import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { runIdPattern } from './policy.mjs';

const artifactName = /^browser\/([a-z0-9][a-z0-9_.-]+)$/;
const artifactId = /^[a-z0-9-]+$/;

export function createBrowserWorker({ endpoint, token }) {
  if (!endpoint || !token) return undefined;
  const base = new URL(endpoint);
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password ||
      base.pathname !== '/' || base.search || base.hash) {
    throw new Error('Configure the browser worker origin.');
  }
  const authorization = 'Bearer ' + token;

  async function request(path, { body, method = 'POST', signal, timeout = 180_000 } = {}) {
    const res = await fetch(new URL(path, base), {
      method, headers: { authorization, 'content-type': 'application/json' },
      body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined, redirect: 'error',
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout),
    });
    if (!res.ok) {
      const error = (await res.json().catch(() => ({}))).error;
      throw Object.assign(new Error(error || `Browser worker returned HTTP ${res.status}.`), { status: res.status });
    }
    return res;
  }

  return {
    origin: base.origin,
    async check({ url, policy, inspectForms, inspectPresets }) {
      try {
        return await (await request('/probe', {
          body: { url, policy, inspectForms, inspectPresets }, timeout: policy?.login?.mode === 'preset' ? 90_000 : 30_000,
        })).json();
      } catch (error) {
        if (error.status === 401) return { status: 'worker_authorization' };
        if (error.status === 403 || error.status === 409) return { status: 'policy_mismatch' };
        return { status: 'worker_unreachable' };
      }
    },
    async open({ url, runId, artifactDir, allowedActions, allowWrites, allowSameRecordLookup, policy, signal, onArtifact, credentials, reconcile, checkAuthority }) {
      if ((credentials || policy?.login?.mode === 'preset') && base.hostname !== '127.0.0.1') {
        throw new Error('Protected sign-in requires a local browser worker.');
      }
      if (!isAbsolute(artifactDir ?? '') || typeof runId !== 'string' || !runIdPattern.test(runId)) {
        throw new Error('Browser run requires an absolute artifact directory and a valid run identity.');
      }
      const browserDir = join(artifactDir, 'browser');
      await mkdir(browserDir, { recursive: true, mode: 0o700 });
      if (!(await lstat(browserDir)).isDirectory()) throw new Error('Browser artifact directory is not a directory.');
      checkAuthority?.();
      const created = await (await request('/sessions', { body: { url, runId, allowedActions, allowWrites, allowSameRecordLookup, policy, credentials, reconcile }, signal })).json();
      if (!artifactId.test(created.id)) throw new Error('Browser worker returned an invalid session identity.');
      const prefix = '/sessions/' + created.id + '/';
      const verified = new Map();

      async function persist(artifact) {
        const entry = artifactName.exec(artifact?.path);
        if (!entry || !artifactId.test(artifact.id) || !/^[a-f0-9]{64}$/.test(artifact.sha256)) {
          throw new Error('Browser worker returned an invalid artifact reference.');
        }
        if (verified.get(artifact.id) === artifact.sha256) return artifact;
        const response = await request(prefix + 'artifacts/' + artifact.id, { method: 'GET' });
        const payload = Buffer.from(await response.arrayBuffer());
        const hash = createHash('sha256').update(payload).digest('hex');
        if (payload.length !== artifact.bytes || hash !== artifact.sha256) {
          throw new Error('Browser artifact checksum mismatch.');
        }
        const destination = join(browserDir, entry[1]);
        try {
          await writeFile(destination, payload, { flag: 'wx', mode: 0o600 });
        } catch (error) {
          if (error.code !== 'EEXIST' || !(await lstat(destination)).isFile() ||
              !(await readFile(destination)).equals(payload)) throw error;
        }
        verified.set(artifact.id, artifact.sha256);
        await onArtifact?.(artifact);
        return artifact;
      }

      async function act(input) {
        try {
          return await (await request(prefix + 'act', { body: input, signal })).json();
        } catch {
          const mayWrite = allowWrites === true && ['click', 'press'].includes(input.type);
          return { status: mayWrite ? 'effect_unknown' : 'interrupted', message: 'Worker response was interrupted. Inspect the run before retrying.' };
        }
      }

      return {
        id: created.id, url: created.url,
        async reconcile() {
          return (await request(prefix + 'reconcile', { signal })).json();
        },
        async observe() {
          const observation = await (await request(prefix + 'observe', { signal })).json();
          await persist(observation.evidence);
          if (observation.screenshot) await persist(observation.screenshot);
          return observation;
        },
        act,
        reopen() { return act({ type: 'reopen' }); },
        async close() {
          const output = await (await request(prefix + 'close', { timeout: 600_000 })).json();
          for (const artifact of output.artifacts) await persist(artifact);
          return output;
        },
      };
    },
  };
}
