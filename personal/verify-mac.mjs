import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { access, mkdtemp, readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout as wait } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const [bundleArg, sandboxArg] = process.argv.slice(2);
if (process.platform !== 'darwin' || !bundleArg || !sandboxArg) {
  throw new Error('Usage on macOS: node personal/verify-mac.mjs <unpacked-bundle> <scratch-directory>');
}
const bundle = resolve(bundleArg);
const home = await mkdtemp(join(resolve(sandboxArg), 'Clean Home.'));
const profile = join(home, 'Library', 'Application Support', 'quarslab QA');
const environment = {
  HOME: home, PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
  ASTRA_OPENCODE_GO_API_KEY: 'synthetic-value-must-not-be-inherited',
};
const loginPath = join(profile, 'hub-password.txt');
const children = new Set();
const allocate = async () => {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server;
};
const hubReservation = await allocate();
const demoReservation = await allocate();
const port = hubReservation.address().port;
const demoPort = demoReservation.address().port;
for (const server of [hubReservation, demoReservation]) await new Promise(resolve => server.close(resolve));
const hub = 'http://127.0.0.1:' + port;
const demo = 'http://127.0.0.1:' + demoPort;
let session;

function launch(name, args = []) {
  const child = spawn(join(bundle, name + '.command'), args, { env: environment, stdio: ['ignore', 'pipe', 'pipe'] });
  children.add(child);
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  const exited = once(child, 'exit').then(([code]) => {
    children.delete(child);
    return { code, output };
  });
  return { child, exited, get output() { return output; } };
}

async function start(name) {
  const started = performance.now();
  const proc = launch(name, ['--port=' + port, '--demo-port=' + demoPort, '--no-open']);
  const deadline = started + 180_000;
  while (!proc.output.includes('Use Stop QA') && proc.child.exitCode === null && performance.now() < deadline) {
    await wait(100);
  }
  assert.match(proc.output, /quarslab QA Hub/u);
  assert.doesNotMatch(proc.output, /synthetic-value-must-not-be-inherited/u);
  const response = await fetch(hub + '/healthz');
  assert.equal(response.status, 200);
  console.log(JSON.stringify({ step: name, readyMs: Math.round(performance.now() - started), rootPid: proc.child.pid }));
  const sockets = execFileSync('/usr/sbin/lsof', ['-nP', '-iTCP', '-sTCP:LISTEN'], { encoding: 'utf8' });
  assert.match(sockets, new RegExp('127\\.0\\.0\\.1:' + port + ' ', 'u'));
  assert.doesNotMatch(sockets, new RegExp('\\*:' + port + ' ', 'u'));
  return proc;
}

async function request(route, { body, code = 200, anonymous = false, raw = false } = {}) {
  const headers = anonymous || !session ? {} : { Authorization: 'Bearer ' + session };
  if (body !== undefined) Object.assign(headers, { origin: hub, 'content-type': 'application/json' });
  const response = await fetch(hub + route, { method: body === undefined ? 'GET' : 'POST', headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  if (response.status !== code) throw new Error(route + ' expected ' + code + ', got ' + response.status + ' ' + await response.text());
  if (raw) return response;
  return await response.json();
}

async function login() {
  const password = (await readFile(loginPath, 'utf8')).trim();
  const response = await request('/api/login', { body: { password }, anonymous: true, raw: true });
  session = (await response.json()).sessionToken;
}

async function stop(proc) {
  const stopped = await launch('Stop QA').exited;
  assert.equal(stopped.code, 0, stopped.output);
  assert.equal((await proc.exited).code, 0);
  await assert.rejects(fetch(hub + '/healthz'));
  await assert.rejects(access(join(profile, 'running.json')));
}

try {
  assert.throws(() => execFileSync('/bin/sh', ['-c', 'command -v node'], { env: environment }));
  let proc = await start('Start QA');
  await assert.rejects(fetch(demo + '/health'));
  await assert.rejects(access(join(profile, 'expense-demo')));
  await request('/api/projects', { code: 401, anonymous: true });
  await login();
  assert.deepEqual((await request('/api/projects')).projects, []);
  const status = await request('/api/status');
  assert.equal(status.capabilities.model, 'unavailable');
  assert.equal(status.capabilities.browser, 'configured');
  process.env.PLAYWRIGHT_BROWSERS_PATH = join(bundle, 'runtime', 'browsers');
  const playwright = pathToFileURL(join(bundle, 'workers/browser/node_modules/playwright/index.mjs'));
  const { chromium } = await import(playwright.href);
  const viewer = await chromium.launch({ chromiumSandbox: true });
  try {
    const page = await viewer.newPage({ viewport: { width: 1280, height: 850 } });
    await page.goto(hub);
    assert.equal(await page.locator('html').getAttribute('lang'), 'en');
    const password = page.getByLabel('Operator password');
    await password.fill((await readFile(loginPath, 'utf8')).trim());
    await page.getByRole('button', { name: 'Sign in', exact: true }).click({ timeout: 15_000 });
    await page.getByRole('button', { name: 'Create a project', exact: true }).waitFor();
    const png = await page.screenshot({ path: join(home, 'hub-empty.png'), timeout: 15_000 });
    assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    console.log(JSON.stringify({ step: 'Hub UI clicked login and captured empty onboarding in Chromium',
      screenshotBytes: png.length, screenshotSha256: createHash('sha256').update(png).digest('hex') }));
  } finally {
    await viewer.close();
  }
  assert.equal((await stat(loginPath)).mode & 0o077, 0);
  const passwordHash = createHash('sha256').update(await readFile(loginPath)).digest('hex');
  const project = await request('/api/projects', { body: { name: 'Synthetic personal setup' }, code: 201 });
  const base = '/api/projects/' + project.id;
  const contents = Buffer.from('Synthetic fixture\nApproved tests use one dummy record.\n');
  const imported = await request(base + '/sources', { body: { files: [{ name: 'Practice.md', base64: contents.toString('base64') }] } });
  const snapshot = imported.project.snapshots[0];
  const sourceURL = base + '/snapshots/' + snapshot.id + '/sources/' + snapshot.sources[0].id + '?download';
  const run = await request(base + '/runs', { body: {}, code: 201 });
  const runPath = base + '/runs/' + run.id;
  const duplicate = await launch('Start QA', ['--port=' + port, '--no-open']).exited;
  assert.equal(duplicate.code, 0, duplicate.output);
  await stop(proc);

  proc = await start('Start QA Demo');
  await request('/api/projects', { code: 401 });
  await login();
  assert.equal(createHash('sha256').update(await readFile(loginPath)).digest('hex'), passwordHash);
  assert.deepEqual(Buffer.from(await (await request(sourceURL, { raw: true })).arrayBuffer()), contents);
  assert.equal((await request(runPath)).id, run.id);
  const siteBody = { url: demo + '/', startPaths: '/expenses/new', readPaths: '/, /expenses/new, /style.css',
    readSubtrees: '/expenses', writePaths: '/expenses/save' };
  await request(base + '/site', { body: { ...siteBody, url: hub + '/' }, code: 400 });
  await request(base + '/site', { body: siteBody });
  const probe = await request(base + '/site/check', { body: { url: demo + '/' } });
  assert.equal(probe.status, 'reachable', JSON.stringify(probe));
  assert.equal(probe.httpStatus, 200);
  console.log(JSON.stringify({ step: 'restart, project, Run, original and actual sandboxed Chromium probe', project: project.id, run: run.id,
    sourceSha256: createHash('sha256').update(contents).digest('hex'), probe }));
  await stop(proc);
  await assert.rejects(fetch(demo + '/health'));

  const collision = createServer().listen(port, '127.0.0.1');
  await once(collision, 'listening');
  try {
    const failed = await launch('Start QA', ['--port=' + port, '--no-open']).exited;
    assert.equal(failed.code, 1);
    assert.match(failed.output, /EADDRINUSE/u);
    await assert.rejects(access(join(profile, 'running.json')));
    console.log(JSON.stringify({ step: 'port collision', outcome: 'EADDRINUSE and released profile' }));
  } finally {
    await new Promise(resolve => collision.close(resolve));
  }
  await stop(await start('Start QA'));
  console.log(JSON.stringify({ step: 'retry', outcome: 'started and stopped' }));
} finally {
  for (const child of children) child.kill('SIGTERM');
}
