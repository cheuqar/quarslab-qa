import { fork, spawn } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { constants } from 'node:fs';
import { access, lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { verifyOpenCodeCli } from '../adapters/opencode-go.mjs';

const bundle = fileURLToPath(new URL('../', import.meta.url));
const windows = process.platform === 'win32';
const loopback = '127.0.0.1';
const [command, ...options] = process.argv.slice(2);
const watchdogMs = 180_000;
process.umask(0o077);

function fail(message) {
  throw new Error(message);
}

function profilePath() {
  const override = process.env.QUARSLAB_QA_PROFILE;
  if (override && !isAbsolute(override)) fail('QUARSLAB_QA_PROFILE must be an absolute path.');
  if (override) return resolve(override);
  const local = process.env.LOCALAPPDATA;
  if (windows && (!local || !isAbsolute(local))) fail('The local Windows user folder could not be found.');
  return join(windows ? local : join(homedir(), 'Library', 'Application Support'), 'quarslab QA');
}

function localURL(port) {
  return 'http://' + loopback + ':' + port;
}

function openBrowser(url) {
  const command = windows ? join(process.env.SystemRoot ?? 'C:\\Windows', 'explorer.exe') : '/usr/bin/open';
  const target = windows && url.startsWith('file:') ? fileURLToPath(url) : url;
  const browser = spawn(command, [target], { stdio: 'ignore', windowsHide: true });
  browser.once('error', () => console.error('The browser could not be opened. Open the QA Hub address shown above.'));
  browser.unref();
}

function requestLogin(child) {
  const request = randomBytes(16).toString('hex');
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => done(new Error('Automatic sign-in is unavailable.')), 3000);
    function done(error, code) {
      clearTimeout(timer);
      child.off('message', receive);
      if (error) reject(error);
      else resolve(code);
    }
    function receive(message) {
      if (message?.type === 'launcher-login' && message.request === request &&
          /^[a-z0-9_-]{43}$/iu.test(message.code)) done(null, message.code);
    }
    child.on('message', receive);
    child.send({ type: 'launcher-login', request }, error => { if (error) done(error); });
  });
}

function isLive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    return true;
  }
}

async function readState(filename) {
  try {
    const info = await lstat(filename);
    if (!info.isFile()) fail('The startup record has an invalid format.');
    const state = JSON.parse(await readFile(filename, 'utf8'));
    if (!Number.isSafeInteger(state.pid) || state.pid < 1 || !Number.isInteger(state.port) ||
      state.port < 1 || state.port > 65535 || !/^[a-f0-9]{64}$/u.test(state.key)) fail('The startup record has an invalid format.');
    return state;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    if (error instanceof SyntaxError) fail('Another launch is in progress, or the previous session did not close cleanly.');
    throw error;
  }
}

async function askController(state, path, method = 'GET') {
  return fetch(localURL(state.port) + path, {
    method, redirect: 'error', headers: { Authorization: 'Bearer ' + state.key }, signal: AbortSignal.timeout(4000),
  });
}

async function clearDeadState(filename, state) {
  // Serialize stale-state recovery with any other Stop invocation. Starts still
  // acquire the running file using an exclusive create.
  const cleanup = filename + '.recovering';
  await mkdir(cleanup);
  try {
    const current = await readState(filename);
    if (current?.key === state.key && !isLive(current.pid)) await rm(filename);
  } finally {
    await rm(cleanup, { recursive: true });
  }
}

async function stop(filename) {
  const state = await readState(filename);
  if (!state) return console.log('quarslab QA has stopped.');
  if (!isLive(state.pid)) {
    await clearDeadState(filename, state);
    return console.log('The interrupted startup record was cleared. You can start quarslab QA again.');
  }
  const response = await askController(state, '/stop', 'POST').catch(() => null);
  if (response?.status !== 202) fail('Could not reach quarslab QA for this profile. Check the window where you started it.');
  const end = Date.now() + 2 * watchdogMs + 20_000;
  while (Date.now() < end) {
    const current = await readState(filename);
    if (current?.key !== state.key) return console.log('quarslab QA has stopped.');
    await wait(250);
  }
  fail('Shutdown is still pending. Check the window where you started quarslab QA.');
}

function privateChildEnv() {
  const allowed = new Set(['home', 'user', 'logname', 'lang', 'lc_all', 'tmpdir', 'tmp', 'temp', 'systemroot',
    'windir', 'systemdrive', 'userprofile', 'localappdata', 'appdata', 'comspec', 'programfiles', 'programfiles(x86)',
    'commonprogramfiles', 'commonprogramfiles(x86)', 'public', 'username', 'pathext', 'number_of_processors', 'processor_architecture']);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => allowed.has(key.toLowerCase())));
  env.PATH = windows ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32') : '/usr/bin:/bin:/usr/sbin:/sbin';
  env.ASTRA_PERSONAL_MODE = '1';
  return env;
}

async function weKnoraEnvironment() {
  const filename = process.env.QUARSLAB_QA_WEKNORA_CONFIG;
  if (!filename) return {};
  async function verifyPrivate(file) {
    const metadata = await lstat(file);
    if (!metadata.isFile() || (process.getuid && (metadata.uid !== process.getuid() || (metadata.mode & 0o077) !== 0))) {
      fail('Only the current user may read the WeKnora settings and key files.');
    }
  }
  if (!isAbsolute(filename)) fail('QUARSLAB_QA_WEKNORA_CONFIG must be an absolute path.');
  await verifyPrivate(filename);
  let data;
  try {
    data = JSON.parse(await readFile(filename, 'utf8'));
  } catch {
    fail('The WeKnora settings could not be read.');
  }
  if (typeof data?.origin !== 'string' || !data.origin ||
      typeof data.readKeyFile !== 'string' || !data.readKeyFile ||
      (data.writeKeyFile !== undefined && (typeof data.writeKeyFile !== 'string' || !data.writeKeyFile))) {
    fail('Set origin and readKeyFile for WeKnora. Add a separate writeKeyFile if you need uploads.');
  }
  const readKey = resolve(dirname(filename), data.readKeyFile);
  await verifyPrivate(readKey);
  const environment = { ASTRA_WEKNORA_ORIGIN: data.origin, ASTRA_WEKNORA_READ_KEY_FILE: readKey };
  if (data.writeKeyFile) {
    const writeKey = resolve(dirname(filename), data.writeKeyFile);
    await verifyPrivate(writeKey);
    environment.ASTRA_WEKNORA_WRITE_KEY_FILE = writeKey;
  }
  return environment;
}

async function openCodeEnvironment(filename) {
  if (!filename) return {};
  if (!isAbsolute(filename)) fail('Use an absolute path to your private OpenCode CLI settings.');
  const file = await lstat(filename).catch(() => fail('Could not find or access the OpenCode CLI settings file.'));
  if (!file.isFile() || (process.getuid && (file.uid !== process.getuid() || (file.mode & 0o077) !== 0))) {
    fail('Only the current user may read the OpenCode CLI settings file.');
  }
  let settings;
  try {
    settings = JSON.parse(await readFile(filename, 'utf8'));
  } catch {
    fail('The OpenCode CLI settings could not be read.');
  }
  if (typeof settings?.cli !== 'string' || !isAbsolute(settings.cli) ||
      typeof settings.sha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(settings.sha256) || Object.keys(settings).length !== 2) {
    fail('Provide the verified OpenCode CLI executable as an absolute path and SHA-256 checksum.');
  }
  try {
    await verifyOpenCodeCli(settings.cli, settings.sha256);
  } catch {
    fail('The OpenCode CLI executable is unavailable or differs from its SHA-256 pin. Check the actual executable path and checksum.');
  }
  return { ASTRA_OPENCODE_CLI: settings.cli, ASTRA_OPENCODE_CLI_SHA256: settings.sha256 };
}

function launchChild(label, entry, environment, children, failed, portOption = '--port') {
  const child = fork(join(bundle, entry), [], {
    cwd: bundle, env: { ...privateChildEnv(), ...environment }, execArgv: [],
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'], windowsHide: true,
  });
  children.push(child);
  let details = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { details = (details + chunk).slice(-16_384); });
  return new Promise((ready, reject) => {
    const timeout = setTimeout(() => reject(new Error(label + ' did not finish starting. Open Start QA again.')), watchdogMs);
    const launchError = error => {
      clearTimeout(timeout);
      reject(new Error(label + ' could not start (' + (error.code ?? error.name) + ').'));
    };
    child.on('error', launchError);
    child.once('exit', (code, signal) => {
      clearTimeout(timeout);
      const safeDetail = details.match(/EADDRINUSE|EACCES|EPERM|ENOENT|ERR_MODULE_NOT_FOUND/u)?.[0];
      const tip = safeDetail === 'EADDRINUSE'
        ? ' Check what is using the port or choose another one with ' + portOption + '.'
        : '';
      const result = new Error(label + ' exited (' + (safeDetail ?? signal ?? code) + ').' + tip);
      reject(result);
      failed(result);
    });
    child.on('message', message => {
      if (message?.type !== 'ready' || !Number.isInteger(message.port) || message.port < 1 || message.port > 65535) return;
      clearTimeout(timeout);
      ready(message.port);
    });
  });
}

async function stopChild(child) {
  if (child.exitCode !== null || child.signalCode !== null) return child.exitCode === 0;
  const exited = once(child, 'exit').catch(() => {});
  if (child.connected) child.send('quarslab:stop', () => {});
  const timer = setTimeout(() => child.kill('SIGKILL'), watchdogMs);
  try {
    await exited;
  } finally {
    clearTimeout(timer);
  }
  return child.exitCode === 0;
}

async function publish(info, open) {
  console.log('quarslab QA Hub  ' + info.hub);
  if (info.demo) console.log('Practice site  ' + info.demo + '/');
  if (options.includes('--no-open')) return;
  try {
    openBrowser(await open());
  } catch {
    console.error('Automatic sign-in is unavailable. Open Start QA again or sign in to QA Hub with your local password.');
    openBrowser(info.hub);
  }
}

async function createPassword(file) {
  try {
    await writeFile(file, randomBytes(32).toString('base64url') + '\n', { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const info = await lstat(file);
    if (!info.isFile() || process.getuid && (info.uid !== process.getuid() || (info.mode & 0o077) !== 0)) {
      fail('Only the current user may read the operator password file.');
    }
  }
}

async function start(profile, filename, port, demoPort, goConfig, gitConfig) {
  const release = JSON.parse(await readFile(join(bundle, 'runtime', 'release.json'), 'utf8'));
  if (release.platform !== process.platform + '-' + process.arch || 'v' + release.node !== process.version) {
    fail('Open quarslab QA from the original bundle for your operating system and processor.');
  }
  const passwordFile = join(profile, 'hub-password.txt');
  const status = await readState(filename);
  if (status) {
    const response = await askController(status, '/status').catch(() => null);
    if (!response?.ok) fail('This profile is unavailable. Check the original launch window or run Stop QA.');
    const info = await response.json();
    if (!info.hub) fail('quarslab QA is starting. Give it a moment.');
    if (!info.tree || info.tree !== release.tree) fail('Another version is using this profile. Run Stop QA before opening the new version.');
    if (options.includes('--demo') && !info.demo) fail('Run Stop QA before opening Start QA Demo.');
    if (goConfig !== undefined) fail('This profile is already running. Run Stop QA before starting with --go-config.');
    if (gitConfig !== undefined) fail('This profile is already running. Run Stop QA before starting with --git-config.');
    await publish(info, async () => {
      const response = await askController(status, '/open', 'POST');
      if (!response.ok) fail('Automatic sign-in is unavailable.');
      return (await response.json()).url;
    });
    return;
  }

  const browserPath = join(bundle, 'runtime', 'browsers');
  await access(join(browserPath, 'chromium_headless_shell-' + release.chromeRevision), constants.R_OK);
  const knowledgeEnvironment = await weKnoraEnvironment();
  const modelEnvironment = await openCodeEnvironment(goConfig ?? process.env.QUARSLAB_QA_OPENCODE_CONFIG);

  const children = [];
  const key = randomBytes(32).toString('hex');
  const expectedAuth = Buffer.from('Bearer ' + key);
  const info = { hub: null, demo: null, tree: release.tree };
  const bridges = new Map();
  let hub;
  let resolveClose;
  const closing = new Promise(resolve => { resolveClose = resolve; });
  let running = false;
  let stopping = false;
  function requestStop() {
    stopping = true;
    resolveClose();
  }
  function childFailed(error) {
    if (running && !stopping) {
      console.error(error.message);
      process.exitCode = 1;
      requestStop();
    }
  }

  async function createLoginBridge() {
    if (!hub || !info.hub || stopping) fail('Automatic sign-in is unavailable.');
    const code = await requestLogin(hub);
    const folder = await mkdtemp(join(profile, 'open-'));
    const expire = setTimeout(() => {
      bridges.delete(folder);
      void rm(folder, { recursive: true, force: true }).catch(() => {});
    }, 90_000);
    expire.unref();
    bridges.set(folder, expire);
    const file = join(folder, 'qa-hub.html');
    // The OS opens a private file path. The one-use code stays out of command-line arguments and request URLs.
    await writeFile(file, '<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer">' +
      '<meta http-equiv="refresh" content="0;url=' + info.hub + '/#launcher-login=' + code +
      '"><title>quarslab QA Hub</title>', { flag: 'wx', mode: 0o600 });
    return pathToFileURL(file).href;
  }

  const controller = createServer((request, response) => {
    const auth = Buffer.from(request.headers.authorization ?? '');
    const trusted = request.headers.host === loopback + ':' + controller.address()?.port &&
      auth.length === expectedAuth.length && timingSafeEqual(auth, expectedAuth);
    response.setHeader('Cache-Control', 'no-store');
    if (!trusted) {
      response.writeHead(403).end();
    } else if (request.method === 'GET' && request.url === '/status') {
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(info));
    } else if (request.method === 'POST' && request.url === '/open') {
      createLoginBridge().then(url => {
        response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ url }));
      }, () => response.writeHead(503).end());
    } else if (request.method === 'POST' && request.url === '/stop') {
      response.writeHead(202).end();
      requestStop();
    } else {
      response.writeHead(404).end();
    }
  });

  let ownsState = false;
  let spool;
  process.on('SIGINT', requestStop);
  process.on('SIGTERM', requestStop);
  try {
    controller.listen(0, loopback);
    await once(controller, 'listening');
    const state = { port: controller.address().port, key, pid: process.pid };
    await writeFile(filename, JSON.stringify(state) + '\n', { flag: 'wx', mode: 0o600 });
    ownsState = true;
    await createPassword(passwordFile);
    const browserToken = randomBytes(32).toString('hex');
    spool = join(profile, 'browser-spool', randomBytes(16).toString('hex'));
    const origin = localURL(port);
    const workerPort = await launchChild('Browser service', 'workers/browser/server.mjs', {
      ASTRA_BROWSER_TOKEN: browserToken, ASTRA_BROWSER_HOST: loopback, ASTRA_BROWSER_PORT: '0',
      ASTRA_BROWSER_SPOOL: spool, ASTRA_HUB_ORIGIN: origin, PLAYWRIGHT_BROWSERS_PATH: browserPath,
      ASTRA_BROWSER_CLAIMS: join(profile, 'browser-write-claims'),
      ASTRA_BROWSER_RECORD_VIDEO: '0',
    }, children, childFailed);
    if (stopping) return;

    if (options.includes('--demo')) {
      const readyPort = await launchChild('Practice site', 'examples/expenses/server.mjs', {
        EXPENSE_DEMO_HOST: loopback, EXPENSE_DEMO_PORT: String(demoPort), EXPENSE_DEMO_DATA: join(profile, 'expense-demo'),
      }, children, childFailed, '--demo-port');
      info.demo = localURL(readyPort);
    }
    if (stopping) return;

    const ready = launchChild('QA Hub', 'apps/hub/start.mjs', {
      ASTRA_HUB_HOST: loopback, ASTRA_HUB_PORT: String(port), ASTRA_HUB_ORIGIN: origin,
      ASTRA_DATA_DIR: join(profile, 'workspace'), ASTRA_HUB_PASSWORD_FILE: passwordFile,
      ...(gitConfig ? { ASTRA_GIT_CONFIG_FILE: gitConfig } : {}),
      ASTRA_BROWSER_TOKEN: browserToken, ASTRA_BROWSER_ENDPOINT: localURL(workerPort),
      ...Object.fromEntries(['ASTRA_PDF_POPPLER_DIR', 'ASTRA_PDF_PYTHON']
        .filter((key) => process.env[key]).map((key) => [key, process.env[key]])),
      ...(info.demo ? { ASTRA_DEMO_ORIGIN: info.demo } : {}),
      ...knowledgeEnvironment,
      ...modelEnvironment,
    }, children, childFailed);
    hub = children.at(-1);
    const hubPort = await ready;
    if (stopping) return;

    info.hub = localURL(hubPort);
    if (children.some(child => child.exitCode !== null || child.signalCode !== null)) fail('A local service exited during startup.');
    running = true;
    await publish(info, createLoginBridge);
    console.log('Use Stop QA or Ctrl+C to stop.');
    await closing;
  } finally {
    stopping = true;
    // The Hub appends any final Run evidence via the worker before it exits.
    let graceful = true;
    for (const child of children.reverse()) {
      if (!await stopChild(child)) graceful = false;
    }
    if (controller.listening) await new Promise(resolve => controller.close(resolve));
    for (const [folder, expire] of bridges) {
      clearTimeout(expire);
      await rm(folder, { recursive: true, force: true }).catch(() => {});
    }
    // Only disposable browser scratch created by this specific process.
    if (spool && graceful && !process.exitCode) await rm(spool, { recursive: true, force: true });
    if (ownsState) await rm(filename, { force: true });
  }
}

async function main() {
  const goOptions = options.filter(value => value.startsWith('--go-config='));
  const goConfig = goOptions[0]?.slice('--go-config='.length);
  const gitOptions = options.filter(value => value.startsWith('--git-config='));
  const gitConfig = gitOptions[0]?.slice('--git-config='.length);
  if (!['start', 'stop'].includes(command) || goOptions.length > 1 || gitOptions.length > 1 ||
      (command === 'stop' && (goOptions.length || gitOptions.length))
      || options.some(value => !['--demo', '--no-open'].includes(value) && !/^--(?:demo-)?port=\d{1,5}$/u.test(value)
        && !value.startsWith('--go-config=') && !value.startsWith('--git-config='))) {
    fail('Usage: Start QA [--demo] [--no-open] [--port=3080] [--demo-port=3082] [--go-config=<absolute path>] [--git-config=<absolute path>] or Stop QA.');
  }
  if (gitConfig !== undefined && !isAbsolute(gitConfig)) fail('Use an absolute path to your private Git settings.');
  if (goConfig !== undefined && !isAbsolute(goConfig)) fail('Use an absolute path to your private OpenCode CLI settings.');
  const port = Number(options.find(value => value.startsWith('--port='))?.slice('--port='.length) ?? 3080);
  const demoPort = Number(options.find(value => value.startsWith('--demo-port='))?.slice('--demo-port='.length) ?? 3082);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) fail('Choose a QA Hub port between 1024 and 65535.');
  if (options.includes('--demo') && (demoPort < 1024 || demoPort > 65535 || demoPort === port)) {
    fail('Choose a practice site port between 1024 and 65535 that differs from the QA Hub port.');
  }
  const profile = profilePath();
  if (command === 'stop' && !await lstat(profile).catch(error => error.code === 'ENOENT' ? null : Promise.reject(error))) {
    return console.log('quarslab QA has stopped.');
  }
  await mkdir(profile, { mode: 0o700, recursive: true });
  const info = await lstat(profile);
  if (!info.isDirectory() || process.getuid && (info.uid !== process.getuid() || (info.mode & 0o077) !== 0)) {
    fail('Use a real profile directory that only the current user can access.');
  }
  const filename = join(profile, 'running.json');
  if (command === 'stop') await stop(filename);
  else await start(profile, filename, port, demoPort, goConfig, gitConfig);
}

main().catch(error => {
  console.error('quarslab QA: ' + (error.code ? error.code : error.message));
  process.exitCode = 1;
});
