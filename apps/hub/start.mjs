import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createEngine } from '../../engine/index.mjs';
import { createWeKnora } from '../../knowledge/weknora.mjs';
import { createBrowserWorker } from '../../workers/browser/client.mjs';
import { loadPolicy } from '../../workers/browser/policy.mjs';
import { createHub } from './server.mjs';
import { createModelSettings } from './models.mjs';
import { launcherLogin, loadSample } from './onboarding.mjs';

process.umask(0o077);

async function secret(name) {
  const file = process.env[`${name}_FILE`];
  if (file && process.env[name]) throw new Error(`Configure a single secret source for ${name}.`);
  return file ? (await readFile(file, 'utf8')).trim() : process.env[name];
}

function origin(value) {
  const parsed = new URL(value.trim());
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password ||
      parsed.pathname !== '/' || parsed.search || parsed.hash) {
    throw new Error('Set HTTP or HTTPS origins for QA Hub and the test site, with no URL paths.');
  }
  return parsed.origin;
}

async function run() {
  const host = process.env.ASTRA_HUB_HOST ?? '127.0.0.1';
  const port = Number(process.env.ASTRA_HUB_PORT ?? 3080);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Choose a valid port for QA Hub.');
  const publicOrigin = origin(process.env.ASTRA_HUB_ORIGIN || `http://127.0.0.1:${port}`);
  const local = new URL(publicOrigin);
  const origins = [publicOrigin];
  if (local.hostname === '127.0.0.1' && local.protocol === 'http:') {
    origins.push(publicOrigin.replace('127.0.0.1', 'localhost'));
  }
  const personal = process.env.ASTRA_PERSONAL_MODE === '1';
  if (personal && (host !== '127.0.0.1' || local.hostname !== '127.0.0.1')) {
    throw new Error('The personal edition must use 127.0.0.1.');
  }
  const siteTargets = process.env.ASTRA_BROWSER_POLICY ? await loadPolicy(process.env.ASTRA_BROWSER_POLICY) : new Map();
  const browser = createBrowserWorker({
    endpoint: process.env.ASTRA_BROWSER_ENDPOINT,
    token: await secret('ASTRA_BROWSER_TOKEN'),
  });
  const modelSettings = createModelSettings({ personal });
  const login = personal && process.send ? launcherLogin(publicOrigin) : undefined;
  const sample = personal ? await loadSample(process.env.ASTRA_DEMO_ORIGIN) : null;
  const hub = await createHub({
    directory: resolve(process.env.ASTRA_DATA_DIR ?? '.astra-data'),
    origins,
    password: await secret('ASTRA_HUB_PASSWORD'),
    git: { configFile: process.env.ASTRA_GIT_CONFIG_FILE },
    personal,
    login,
    sample,
    siteTargets,
    browser,
    modelSettings,
    engine: createEngine({ model: modelSettings.adapter, browser }),
    knowledge: createWeKnora({
      origin: process.env.ASTRA_WEKNORA_ORIGIN,
      readKey: await secret('ASTRA_WEKNORA_READ_KEY'),
      writeKey: await secret('ASTRA_WEKNORA_WRITE_KEY'),
    }),
  });
  try {
    hub.server.listen(port, host);
    await once(hub.server, 'listening');
  } catch (error) {
    await hub.shutdown();
    throw error;
  }
  console.log(`quarslab QA Hub: ${publicOrigin}`);
  if (personal) process.send?.({ type: 'ready', port: hub.server.address().port });
  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    try {
      await hub.shutdown();
    } catch (error) {
      process.exitCode = 1;
      console.error('Hub shutdown:', error.code ?? error.name);
    } finally {
      if (personal && process.connected) process.disconnect();
    }
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  if (personal && process.send) {
    process.on('message', message => {
      if (message === 'quarslab:stop') void shutdown();
      if (!closing && message?.type === 'launcher-login') {
        process.send?.({ type: 'launcher-login', request: message.request, code: login.issue() });
      }
    });
    process.once('disconnect', shutdown);
  }
}

run().catch((error) => {
  console.error(error.code ? `QA Hub could not start (${error.code}).` : error.message);
  process.exitCode = 1;
});
