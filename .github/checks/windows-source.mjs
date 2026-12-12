// Public, synthetic Windows smoke test. The expense form is driven by this test,
// independently of the Hub's browser connection check. No model is configured.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const hub = 'http://127.0.0.1:57491';
const demo = 'http://127.0.0.1:57492';
const launcher = 'personal/start-source.mjs';
const policyFile = 'examples/expenses/knowledge/expense-policy.md';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const json = async path => JSON.parse(await readFile(path, 'utf8'));
const report = fields => console.log(JSON.stringify(fields));
const title = 'Meal Expense Draft Practice';
const reference = 'Synthetic meal for Windows verification';
const expenseDate = '2026-12-10';
const policyHash = sha(await readFile(policyFile));
const pins = await json('personal/package-pins.json');
let step = 'standard account';
let original;
let draftId;
let writes = 0;

function standardProfile() {
  assert.equal(process.platform, 'win32');
  assert.equal(process.arch, 'x64');
  const command = [
    '$id = [Security.Principal.WindowsIdentity]::GetCurrent()',
    '$admin = $id.Groups.Value -contains "S-1-5-32-544"',
    '$local = [Environment]::GetFolderPath("LocalApplicationData")',
    '[pscustomobject]@{admin=$admin; local=$local; policy=[string](Get-ExecutionPolicy);',
    'processPolicy=[string](Get-ExecutionPolicy -Scope Process); ps=$PSVersionTable.PSVersion.ToString()} | ConvertTo-Json -Compress'
  ].join('\n');
  const { local, ...facts } = JSON.parse(execFileSync('powershell.exe',
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command], { encoding: 'utf8' }));
  assert.equal(facts.admin, false);
  assert.equal(facts.processPolicy, 'Undefined');
  assert.ok(local && local.toLowerCase() === process.env.LOCALAPPDATA?.toLowerCase());
  assert.ok(!process.env.QUARSLAB_QA_SOURCE_PROFILE && !process.env.GITHUB_TOKEN && !process.env.GITHUB_ACTIONS);
  report({ ...facts, node: process.version, platform: process.platform, arch: process.arch });
  return join(local, 'quarslab QA Source');
}

async function checkHub(page, profile, cold) {
  step = 'sign in';
  await page.goto(hub);
  await page.getByLabel('Operator password', { exact: true }).fill((await readFile(join(profile, 'hub-password.txt'), 'utf8')).trim());
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  step = cold ? 'create practice project' : 'reopen practice project';
  if (cold) {
    await page.getByLabel(/I confirm that this local practice site/).check();
    await page.getByRole('button', { name: 'Create practice project', exact: true }).click();
  } else {
    await page.getByRole('link', { name: title, exact: true }).first().click();
  }
  await page.getByRole('heading', { name: title, exact: true }).waitFor();
  const project = sha(new URL(page.url()).hash);
  step = 'Hub worker connection';
  await page.getByRole('button', { name: 'Check connection', exact: true }).click();
  await page.getByText('The browser opened the start page (HTTP 200).', { exact: true }).waitFor();
  step = 'verify original';
  await page.getByRole('link', { name: /^expense-policy\.md · v1/ }).click();
  await page.getByText(/A Meal expense requires a business explanation only when/).waitFor();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Download verified original', exact: true }).click()
  ]);
  const file = await readFile(await download.path());
  assert.equal(sha(file), policyHash);
  const receipt = { project, source: sha(new URL(page.url()).hash), bytes: file.length, sha256: policyHash };
  if (cold) original = receipt;
  else assert.deepEqual(receipt, original);
  report({ phase: cold ? 'cold' : 'warm', workerHttp: 200, ...receipt });
}

async function checkDraft(page, cold) {
  if (cold) {
    step = 'one synthetic save';
    await page.goto(demo + '/expenses/new');
    await page.getByLabel('Expense reference').fill(reference);
    await page.getByLabel('Category').selectOption('Meal');
    await page.getByLabel('Amount (HKD)').fill('299.99');
    await page.getByLabel('Expense date').fill(expenseDate);
    assert.equal(await page.getByLabel('Business explanation').inputValue(), '');
    const [response] = await Promise.all([
      page.waitForResponse(r => r.url() === demo + '/expenses/save'),
      page.getByRole('button', { name: 'Save draft' }).click()
    ]);
    assert.equal(response.status(), 201);
    await page.getByRole('heading', { name: 'Draft saved' }).waitFor();
    draftId = await page.locator('dd').first().innerText();
    assert.match(draftId, /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/);
  } else {
    step = 'find issued draft after restart';
    await page.goto(demo + '/');
    await page.getByRole('link', { name: 'Find a draft' }).click();
    await page.getByLabel('Draft ID').fill(draftId);
    await page.getByRole('button', { name: 'Find draft' }).click();
    await page.getByRole('heading', { name: 'Expense draft', exact: true }).waitFor();
  }
  const fields = (await page.locator('dd').allInnerTexts()).map(value => value.replace(/\s+/g, ' '));
  assert.deepEqual(fields, [draftId, 'Draft', reference, 'Meal', 'HKD 299.99', expenseDate, 'Not provided']);
  assert.equal(writes, 1);
  report({ operation: cold ? 'scripted save' : 'scripted readback', writes, draft: sha(draftId), fields: sha(JSON.stringify(fields)) });
}

async function visit(profile, cold) {
  const cache = join(profile, 'source-runtime');
  const trees = (await readdir(cache)).filter(name => /^[0-9a-f]{64}$/.test(name));
  assert.equal(trees.length, 1);
  const runtime = join(cache, trees[0]);
  const files = await json('personal/source-files.json');
  const hash = createHash('sha256').update(JSON.stringify([process.platform + '-' + process.arch, process.versions.node]));
  for (const name of files) {
    const bytes = await readFile(name);
    assert.ok((await readFile(join(runtime, name))).equals(bytes));
    hash.update(name).update('\0').update(String(bytes.length)).update('\0').update(bytes);
  }
  assert.equal(hash.digest('hex'), trees[0]);
  process.env.PLAYWRIGHT_BROWSERS_PATH = join(runtime, 'runtime/browsers');
  const worker = join(runtime, 'workers/browser/node_modules/playwright');
  const { chromium } = await import(pathToFileURL(join(worker, 'index.mjs')));
  const browser = await chromium.launch({ headless: true, chromiumSandbox: true });
  try {
    assert.equal(browser.version(), pins.chrome);
    report({ tree: trees[0], sources: files.length, chromium: browser.version(), playwright: (await json(join(worker, 'package.json'))).version });
    const context = await browser.newContext({ acceptDownloads: true, serviceWorkers: 'block' });
    await context.route('**/*', route => {
      const request = route.request();
      const { origin, pathname, protocol } = new URL(request.url());
      if (protocol === 'blob:') return route.continue();
      if (origin !== hub && origin !== demo) return route.abort();
      if (request.method() === 'GET') return route.continue();
      if (request.method() !== 'POST') return route.abort();
      if (origin === hub && (pathname === '/api/login' || (cold && pathname === '/api/samples/expenses') ||
          /^\/api\/projects\/[a-f0-9-]+\/site\/check$/.test(pathname))) return route.continue();
      if (origin === demo && cold && pathname === '/expenses/save' && ++writes === 1) return route.continue();
      return route.abort();
    });
    await checkHub(await context.newPage(), profile, cold);
    await checkDraft(await context.newPage(), cold);
  } finally {
    await browser.close();
  }
}

async function launch(profile, cold) {
  step = cold ? 'cold launch' : 'warm launch';
  const running = join(profile, 'running.json');
  assert.ok(!existsSync(running));
  const child = spawn(process.execPath, [launcher, '--no-open', '--port=57491', '--demo-port=57492'],
    { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const exited = once(child, 'exit');
  let log = '';
  child.stdout.on('data', data => { log += data; });
  child.stderr.resume();
  try {
    const deadline = Date.now() + 25 * 60_000;
    while (!log.includes('Use Stop QA')) {
      assert.ok(child.exitCode === null && Date.now() < deadline);
      await delay(300);
    }
    assert.equal(log.includes('Installing the pinned browser tools'), cold);
    assert.equal(log.includes('Downloading the pinned Chromium'), cold);
    assert.equal((await json(running)).pid, child.pid);
    report({ phase: step, installed: cold, downloaded: cold, desktopSuppressed: true });
    step = 'verify runtime and start Chromium';
    await visit(profile, cold);
  } finally {
    if (child.exitCode === null && existsSync(running) && (await json(running)).pid === child.pid) {
      execFileSync(process.execPath, [launcher, 'stop'], { stdio: 'ignore', timeout: 120_000 });
    } else if (child.exitCode === null) {
      child.kill();
    }
    const [code] = await exited;
    assert.equal(code, 0);
    assert.ok(!existsSync(running));
    for (const endpoint of [hub + '/healthz', demo + '/health']) {
      assert.equal(await fetch(endpoint, { signal: AbortSignal.timeout(3000) }).then(() => true, () => false), false);
    }
    report({ stopped: true, socketsClosed: true });
  }
}

try {
  const profile = standardProfile();
  assert.ok(!existsSync(profile));
  report({ sourceVersion: (await json('package.json')).version, emptyProfile: true,
    npm: (await json(join(dirname(process.execPath), 'node_modules/npm/package.json'))).version });
  await launch(profile, true);
  await launch(profile, false);
  report({ result: 'passed', model: 'off', generatedScripts: 'off', writes });
} catch (error) {
  // Do not include Playwright traces, launcher output, local paths or credentials in public logs.
  report({ result: 'failed', step, kind: error.name, code: error.code, line: error.stack?.match(/windows-source\.mjs:(\d+)/)?.[1] });
  process.exitCode = 1;
}
