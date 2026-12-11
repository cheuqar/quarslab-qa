import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createHub } from '../../../apps/hub/server.mjs';
import { createBrowserWorker } from '../client.mjs';

const receiptDir = resolve(process.env.ASTRA_SITE_TEST_EVIDENCE_DIR || tmpdir());
await mkdir(receiptDir, { recursive: true });
const root = await mkdtemp(join(receiptDir, 'site-journey-'));
const processes = [];
const servers = [];
const results = [];
const browserToken = 'isolated-browser-test-token-00000';
const hubPassword = 'isolated-hub-test-password';
const entries = {
  loans: fileURLToPath(new URL('../../../examples/loans/server.mjs', import.meta.url)),
  expenses: fileURLToPath(new URL('../../../examples/expenses/server.mjs', import.meta.url)),
  worker: process.env.ASTRA_SITE_TEST_WORKER_ENTRY || fileURLToPath(new URL('../server.mjs', import.meta.url)),
};
let hub;

function recorded(check, evidence) {
  results.push({ check, evidence });
  console.log(check, JSON.stringify(evidence));
}

async function child(entry, env) {
  const processHandle = fork(entry, [], { env: { ...process.env, ...env }, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  processes.push(processHandle);
  const ended = once(processHandle, 'exit').then(([code]) => { throw new Error(`Test process exited early: ${entry} (${code})`); });
  const [message] = await Promise.race([once(processHandle, 'message'), ended, sleep(45_000, null, { ref: false })]);
  assert.equal(message?.type, 'ready');
  return `http://127.0.0.1:${message.port}`;
}

async function httpServer(handler) {
  const server = createServer(handler);
  servers.push(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { server, origin: `http://127.0.0.1:${server.address().port}` };
}

const before = new Date().toISOString();
try {
  const reserved = await httpServer((_request, response) => response.writeHead(404).end());
  await new Promise(done => reserved.server.close(done));
  const hubOrigin = reserved.origin;
  const loans = await child(entries.loans, { LOAN_DEMO_PORT: '0', LOAN_DEMO_DATA: join(root, 'loans') });
  const worker = await child(entries.worker, {
    ASTRA_PERSONAL_MODE: '1', ASTRA_HUB_ORIGIN: hubOrigin, ASTRA_BROWSER_HOST: '127.0.0.1', ASTRA_BROWSER_PORT: '0',
    ASTRA_BROWSER_TOKEN: browserToken, ASTRA_BROWSER_TOKEN_FILE: '', ASTRA_BROWSER_POLICY: '',
    ASTRA_BROWSER_SPOOL: join(root, 'spool'), ASTRA_BROWSER_RECORD_VIDEO: '0',
  });
  const browser = createBrowserWorker({ endpoint: worker, token: browserToken });
  const ok = data => ({ status: 'ok', data, calls: [] });
  async function action(session, name, type = 'click', value) {
    const observation = await session.observe();
    const control = observation.controls.find(item => item.name === name);
    assert.ok(control, `Control not found: ${name}`);
    return session.act({ type, target: control.ref, value });
  }
  async function performed(session, ...operation) {
    const receipt = await action(session, ...operation);
    assert.equal(receipt.status, 'performed', JSON.stringify(receipt));
    return receipt;
  }
  const engine = {
    capabilities: () => ({ browser: 'configured', model: 'offline-fixture' }),
    research: async ({ sources }) => ok({ answer: 'Read local practice source.', findings: [{ citations: [sources[0]] }], questions: [] }),
    design: async () => ok({ digest: 'offline-design', testCase: { checks: [] } }),
    reviewDesign: async () => ok({ verdict: 'proceed' }),
    async execute({ authorization, artifactDir, onProgress }) {
      const session = await browser.open({
        ...authorization, policy: authorization.sitePolicy, artifactDir,
        onArtifact: artifact => onProgress({ artifact }),
      });
      const rejected = authorization.rationale === 'orientation missing';
      const loanSite = authorization.url.startsWith(loans + '/');
      let evidence;
      let closed;
      try {
        if (loanSite) {
          await performed(session, 'Request equipment');
          await performed(session, 'Collection desk', 'select', 'Studio annex');
          await performed(session, 'Borrowing days', 'fill', '2');
          await performed(session, 'Equipment', 'select', 'Field recorder');
          if (!rejected) await performed(session, 'I completed recorder orientation', 'check');
          await performed(session, 'Borrower code', 'fill', 'SYN-17');
          const saved = await performed(session, 'Reserve equipment');
          const confirmation = await session.observe();
          if (rejected) {
            assert.equal(saved.write.httpStatus, 422);
            assert.match(confirmation.text, /Confirm recorder orientation/);
            assert.doesNotMatch(confirmation.text, /L-[0-9A-F]{10}/);
            evidence = { httpStatus: 422, confirmation: confirmation.evidence.id };
          } else {
            assert.equal(saved.write.httpStatus, 201);
            assert.match(confirmation.text, /Reservation recorded/);
            const reference = confirmation.text.match(/L-[0-9A-F]{10}/)?.[0];
            assert.ok(reference);
            assert.equal((await session.reopen()).status, 'performed');
            await performed(session, 'Find a reservation');
            await performed(session, 'Reservation reference', 'fill', reference);
            await performed(session, 'Find reservation');
            const reopened = await session.observe();
            for (const value of [reference, 'Equipment reservation', 'Field recorder', 'Studio annex', 'SYN-17', 'Completed']) {
              assert.ok(reopened.text.includes(value));
            }
            evidence = { reference, confirmation: confirmation.evidence.id, reopened: reopened.evidence.id,
              reopenedImage: reopened.screenshot };
          }
        } else {
          await performed(session, 'Create a new expense draft');
          await performed(session, 'Expense reference', 'fill', 'P2 expenses regression');
          await performed(session, 'Category', 'select', 'Transport');
          await performed(session, 'Amount (HKD)', 'fill', '25.60');
          await performed(session, 'Expense date', 'fill', '2026-12-10');
          assert.equal((await performed(session, 'Save draft')).write.httpStatus, 201);
          const confirmation = await session.observe();
          assert.match(confirmation.text, /Draft saved/);
          const id = confirmation.text.match(/[0-9a-f-]{36}/)?.[0];
          await performed(session, 'Open this draft');
          const reopened = await session.observe();
          assert.ok(id && reopened.text.includes(id) && reopened.text.includes('P2 expenses regression'));
          evidence = { reference: id, confirmation: confirmation.evidence.id, reopened: reopened.evidence.id };
        }
      } catch (error) {
        console.error('Local fixture execution:', error.message);
        throw error;
      } finally {
        closed = await session.close();
      }
      recorded(loanSite ? (rejected ? 'business rejection' : 'loan save then reopen') : 'expense site regression', evidence);
      return ok({ checks: [], artifacts: closed.artifacts });
    },
    reviewExecution: async () => ok({ verdict: 'offline-fixture' }),
  };
  const create = () => createHub({ directory: join(root, 'hub'), origins: [hubOrigin], password: hubPassword,
    personal: true, browser, engine });
  async function startHub() {
    hub = await create();
    hub.server.listen(Number(new URL(hubOrigin).port), '127.0.0.1');
    await once(hub.server, 'listening');
  }
  await startHub();
  let cookie = '';
  async function api(path, body, expected = 200) {
    const headers = { cookie };
    const options = body === undefined ? { headers } : {
      method: 'POST', headers: { ...headers, Origin: hubOrigin, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    };
    const response = await fetch(hubOrigin + path, options);
    const data = await response.json();
    if (path === '/api/login' && response.ok) cookie = response.headers.get('set-cookie').split(';')[0];
    assert.equal(response.status, expected, JSON.stringify(data));
    return data;
  }
  await api('/api/login', { password: hubPassword });
  assert.deepEqual((await api('/api/status')).targets, []);
  async function project(name) {
    const result = await api('/api/projects', { name }, 201);
    const path = '/api/projects/' + result.id;
    assert.deepEqual((await api(path)).browserSite.pages, []);
    return path;
  }
  const A = await project('Lending');
  const B = await project('Expenses');
  const siteConfig = { url: loans + '/loans', readPaths: '/loans/new\n/loans/find\n/lending.css', writePaths: '/loans/register' };
  await api(A + '/site', { url: hubOrigin }, 400);
  await api(A + '/site', { url: hubOrigin.replace('127.0.0.1', '0.0.0.0') }, 400);
  await api(A + '/site', { url: worker }, 400);
  await api(A + '/site', { url: worker.replace('127.0.0.1', 'localhost') }, 400);
  await api(A + '/site', { url: loans + '/loans?token=private' }, 400);
  await api(A + '/site', { url: loans + '/loans/../elsewhere' }, 400);
  const { chromium } = createRequire(entries.worker)('playwright');
  const ui = await chromium.launch({ chromiumSandbox: true });
  try {
    const page = await ui.newPage({ viewport: { width: 1280, height: 960 } });
    await page.goto(hubOrigin + '/#' + A.slice(4));
    assert.equal(await page.locator('html').getAttribute('lang'), 'en');
    await page.getByLabel('Operator password').fill(hubPassword);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.getByLabel('Test start page URL').fill(siteConfig.url);
    await page.getByText('Add readable pages or resources', { exact: true }).click();
    await page.getByLabel('Readable pages or resources').fill(siteConfig.readPaths.split('\n').map(path => loans + path).join('\n'));
    await page.getByText('Specify form save URLs', { exact: true }).click();
    await page.getByLabel('Authorized form save URLs').fill(loans + siteConfig.writePaths);
    await page.getByLabel('I confirm that this project may use the read and save permissions listed above.').check();
    await page.getByRole('button', { name: 'Confirm and save site permissions' }).click();
    await page.getByRole('button', { name: 'Check connection' }).click();
    await page.getByText('The browser opened the start page (HTTP 200).', { exact: true }).waitFor();
    await page.screenshot({ path: join(root, 'hub-site-settings.png'), fullPage: true });
    recorded('configure and probe the second site in the Hub UI', { screenshot: 'hub-site-settings.png' });
  } finally {
    await ui.close();
  }
  let site = (await api(A)).browserSite.site;
  await api(B + '/site/check', { url: siteConfig.url }, 400);
  await api(A + '/site/check', { url: loans + '/loans/new' }, 400);
  assert.deepEqual(await api(A + '/site/check', { url: siteConfig.url }), { status: 'reachable', httpStatus: 200 });
  assert.deepEqual(await readdir(join(root, 'loans')), []);
  recorded('empty base, distinct projects, start paths and control-origin protection', { check: 'reachable', createdDuringProbe: 0 });

  async function readyRun(projectPath, document) {
    const bytes = await readFile(new URL(document, import.meta.url));
    await api(projectPath + '/sources', { files: [{ name: 'Rules.md', base64: bytes.toString('base64') }] });
    const run = await api(projectPath + '/runs', {}, 201);
    const path = projectPath + '/runs/' + run.id;
    await api(path + '/research', { question: 'practice source rules', allowModel: true }, 202);
    const { research: [turn] } = await idle(path);
    await api(path + '/design', { turnId: turn.id, scope: 'One local synthetic test', sourceIds: [turn.sources[0].id], confirm: true }, 202);
    await idle(path);
    return path;
  }
  async function idle(path) {
    for (let i = 0; i < 350; i++) {
      const run = await api(path);
      if (!run.active) return run;
      await sleep(30);
    }
    assert.fail('Run did not finish the local fixture actions.');
  }
  const loanDocument = '../../../examples/loans/knowledge/workshop-lending-rules.md';
  const positive = await readyRun(A, loanDocument);
  const common = { allowedActions: ['click', 'fill', 'select', 'check', 'reopen'], allowWrites: true, confirm: true };
  const allowLoan = { ...common, url: siteConfig.url, purpose: 'Create one synthetic reservation', siteRevision: site.revision };
  await api(positive + '/execute', { ...allowLoan, confirm: false }, 400);
  await api(positive + '/execute', { ...allowLoan, url: loans + '/loans/new' }, 400);
  site = (await api(A + '/site', siteConfig)).site;
  await api(positive + '/execute', allowLoan, 409);
  await api(positive + '/execute', { ...allowLoan, siteRevision: site.revision }, 202);
  const completed = await idle(positive);
  assert.equal(completed.execution.result.status, 'ok');
  assert.ok(Object.values(completed.integrity).every(status => status === 'verified'));

  const negative = await readyRun(A, loanDocument);
  await api(negative + '/execute', { ...allowLoan, purpose: 'orientation missing', siteRevision: site.revision }, 202);
  const invalid = await idle(negative);
  assert.equal(invalid.execution.result.status, 'ok');
  const records = await readdir(join(root, 'loans'));
  assert.equal(records.length, 1);
  recorded('write consent, changed settings and rejected business case', { savedLoanFiles: records });

  await hub.shutdown();
  await startHub();
  await api('/api/login', { password: hubPassword });
  assert.equal((await api(A)).browserSite.site.revision, site.revision);
  const after = await api(positive);
  const loan = results.find(item => item.check === 'loan save then reopen').evidence;
  const artifact = after.execution.result.data.artifacts.find(item => item.id === loan.reopened);
  assert.equal(after.integrity[artifact.id], 'verified');
  const reopenedArtifact = await fetch(hubOrigin + positive + '/artifacts/' + artifact.id, { headers: { cookie } });
  assert.equal(reopenedArtifact.status, 200);
  const observed = await reopenedArtifact.json();
  assert.ok(observed.text.includes(loan.reference));
  assert.deepEqual(observed.screenshot, loan.reopenedImage);
  const image = loan.reopenedImage;
  assert.equal(after.integrity[image.id], 'verified');
  const imageResponse = await fetch(hubOrigin + positive + '/artifacts/' + image.id, { headers: { cookie } });
  assert.equal(imageResponse.status, 200);
  const png = Buffer.from(await imageResponse.arrayBuffer());
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(png.length, image.bytes);
  assert.equal(createHash('sha256').update(png).digest('hex'), image.sha256);
  recorded('reopened Hub after restart', {
    project: A, run: positive, verifiedArtifacts: Object.keys(after.integrity).length, image,
  });

  const expenseHost = await child(entries.expenses, {
    ASTRA_PERSONAL_MODE: '1', EXPENSE_DEMO_PORT: '0', EXPENSE_DEMO_DATA: join(root, 'expenses'),
  });
  const expenseSite = (await api(B + '/site', {
    url: expenseHost, readPaths: '/style.css', readSubtrees: '/expenses', writePaths: '/expenses/save',
  })).site;
  const expense = await readyRun(B, '../../../examples/expenses/knowledge/expense-policy.md');
  const wrongProject = await api(expense + '/execute', { ...allowLoan, siteRevision: expenseSite.revision }, 400);
  assert.match(wrongProject.error, /this project/);
  await api(expense + '/execute', { ...common, url: expenseHost + '/', purpose: 'Expense regression', siteRevision: expenseSite.revision }, 202);
  assert.equal((await idle(expense)).execution.result.status, 'ok');

  const presetRequests = [];
  const preset = await httpServer(async (request, response) => {
    presetRequests.push(request.method + ' ' + request.url);
    if (request.url === '/sign-in') {
      if (request.method === 'POST') {
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        assert.equal(Buffer.concat(chunks).toString(), 'formToken=fresh-page-token&account=sample');
        return response.writeHead(303, { Location: '/', 'Set-Cookie': 'practice=memory-only-fixture-cookie; HttpOnly; Path=/' }).end();
      }
      return response.writeHead(200, { 'Content-Type': 'text/html' }).end(`<form method="post" action="/sign-in">
        <input type="hidden" name="formToken" value="fresh-page-token">
        <button name="account" value="sample">Sample Tester</button>
        <button name="account" value="other">Other Tester</button>
      </form>`);
    }
    if (!request.headers.cookie?.includes('practice=memory-only-fixture-cookie')) {
      return response.writeHead(303, { Location: '/sign-in' }).end();
    }
    return response.writeHead(200, { 'Content-Type': 'text/html' }).end(request.url === '/'
      ? '<header><strong>Sample Tester</strong><small>Observer</small></header>'
      : `<h1>Practice record</h1><a href="/sign-in">Switch account</a><a href="/another">Another page</a>
         <form method="post" action="/print"><button>Save changes</button></form>`);
  });
  const C = await project('Preset practice');
  const presetPage = preset.origin + '/print';
  const setup = { url: presetPage, login: { mode: 'preset', path: '/sign-in', submitPath: '/sign-in',
    button: 'Sample Tester', accountValue: 'Sample Tester', role: 'Observer', identityPath: '/' } };
  await api(C + '/site', setup, 403);
  await api(C + '/site', { ...setup, confirm: true, writePaths: '/print' }, 400);
  await api(C + '/site', { ...setup, confirm: true, readSubtrees: '/some' }, 400);
  await api(C + '/site', { ...setup, confirm: true, login: { ...setup.login, identityPath: '/sign-in' } }, 400);
  const dialog = await chromium.launch({ chromiumSandbox: true });
  try {
    const page = await dialog.newPage();
    await page.goto(hubOrigin + '/#' + C.slice(4));
    await page.getByLabel('Operator password').fill(hubPassword);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.getByLabel('Test start page URL').fill(presetPage);
    await page.getByLabel('Test site sign-in').selectOption('preset');
    await page.getByLabel('Preset sign-in page path').fill('/sign-in');
    await page.getByLabel('I authorize the local browser to open the test page for the connection check.').check();
    await page.getByRole('button', { name: 'Find preset accounts' }).click();
    await page.getByRole('option', { name: 'Other Tester' }).waitFor({ state: 'attached' });
    assert.deepEqual(presetRequests, ['GET /sign-in']);
    assert.equal(await page.getByRole('button', { name: /Add save permission/ }).count(), 0);
    await page.getByLabel('Authorized account button').selectOption({ label: 'Sample Tester' });
    await page.getByLabel('Page showing the signed-in account').fill(preset.origin);
    await page.getByLabel('Name shown after sign-in').fill('Sample Tester');
    await page.getByLabel('Role shown after sign-in').fill('Observer');
    await page.getByRole('button', { name: 'Sign in and verify selected account' }).click();
    await page.getByText('Signed in as Sample Tester (Observer). The browser opened the start page (HTTP 200).').waitFor();
    await page.getByLabel('I confirm the preset account and the read-only site permissions shown above.').check();
    await page.getByRole('button', { name: 'Confirm and save site permissions' }).click();
    await page.getByText('Preset test account: Sample Tester (Observer). Read-only.').waitFor();
  } finally {
    await dialog.close();
  }
  const presetPolicy = (await api(C)).browserSite.site;
  assert.deepEqual(presetPolicy.login, setup.login);
  const inspectFrom = presetRequests.length;
  const wrongButton = { ...presetPolicy, login: { ...presetPolicy.login, button: 'Missing account' } };
  const wrongPath = { ...presetPolicy, login: { ...presetPolicy.login, submitPath: '/elsewhere' } };
  for (const policy of [wrongButton, wrongPath]) {
    assert.equal((await browser.check({ url: presetPage, policy })).status, 'authentication_failed');
  }
  assert.deepEqual(presetRequests.slice(inspectFrom), ['GET /sign-in', 'GET /sign-in']);
  const wrongRole = { ...presetPolicy, login: { ...presetPolicy.login, role: 'Administrator' } };
  const wrongRoleFrom = presetRequests.length;
  assert.equal((await browser.check({ url: presetPage, policy: wrongRole })).status, 'account_scope_unverified');
  assert.deepEqual(presetRequests.slice(wrongRoleFrom), ['GET /sign-in', 'POST /sign-in', 'GET /']);

  const readOnly = await browser.open({ url: presetPage, runId: 'preset-regression', artifactDir: join(root, 'preset'),
    allowedActions: ['click', 'reopen'], allowWrites: false, policy: presetPolicy });
  let presetClosed;
  try {
    const observed = await readOnly.observe();
    assert.equal(observed.title, '');
    assert.match(observed.text, /Practice record/);
    assert.deepEqual(observed.account, { name: 'Sample Tester', role: 'Observer' });
    assert.equal(observed.screenshot, undefined);
    assert.doesNotMatch(JSON.stringify(observed), /fresh-page-token|memory-only-fixture-cookie/);
    for (const name of ['Save changes', 'Switch account', 'Another page']) {
      const beforeAction = presetRequests.length;
      assert.equal((await action(readOnly, name)).status, 'blocked');
      assert.ok(presetRequests.slice(beforeAction).every(request => request === 'GET /'), name);
      assert.equal((await readOnly.reopen()).status, 'performed');
    }
  } finally {
    presetClosed = await readOnly.close();
  }
  assert.equal(presetClosed.events.filter(event => event.kind === 'preset-sign-in').length, 1);
  assert.ok(presetClosed.events.some(event => event.kind === 'identity-verified' && event.role === 'Observer'));
  assert.ok(presetRequests.every(request => request === 'POST /sign-in' || request.startsWith('GET ')));
  recorded('preset sign-in, identity on a separate page, and read-only business observation', { presetRequests });

  const received = [];
  const foreign = await httpServer((request, response) => {
    received.push('foreign ' + request.url);
    response.end('Independent test site');
  });
  const boundary = await httpServer((request, response) => {
    received.push(request.method + ' ' + request.url);
    if (request.url === '/redirect') return response.writeHead(302, { Location: '/final' }).end();
    if (request.url === '/missing') return response.writeHead(404).end('Missing');
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end(`<a href="/redirect">Redirect</a><a href="/other">Unregistered page</a>
      <a href="${foreign.origin}/">Second origin</a><button id="update">Update record</button>
      <script>document.getElementById('update').onclick = () => fetch('/approved', {method:'PUT'}).catch(() => {})</script>
      <form method="post" action="/approved"><button>Registered save</button></form>
      <form method="post" action="/other"><button>Unregistered save</button></form>
      <form method="post" action="/approved?record=1"><button>Save with query</button></form>`);
  });
  const scope = {
    origin: boundary.origin, startPaths: ['/', '/redirect', '/missing'], readPaths: ['/', '/redirect', '/final', '/missing'],
    readSubtrees: [], writePaths: ['/approved'],
  };
  const workerUrl = worker + '/sessions';
  const direct = async (body, auth) => fetch(workerUrl, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: 'Bearer ' + browserToken } : {}) },
    body: JSON.stringify(body),
  });
  const workerInput = { url: boundary.origin + '/', runId: 'direct', allowedActions: ['click'] };
  assert.equal((await direct({ ...workerInput, policy: scope }, false)).status, 401);
  assert.equal((await direct(workerInput, true)).status, 403);
  for (const control of [worker, hubOrigin, hubOrigin.replace('127.0.0.1', '[::1]'),
    worker.replace('127.0.0.1', '0.0.0.0')]) {
    assert.equal((await direct({ ...workerInput, url: control, policy: { ...scope, origin: control } }, true)).status, 403);
  }
  assert.deepEqual(await browser.check({ url: boundary.origin + '/redirect', policy: scope }), { status: 'blocked_redirect' });
  assert.deepEqual(await browser.check({ url: boundary.origin + '/missing', policy: scope }), { status: 'site_http_error', httpStatus: 404 });
  let n = 0;
  for (const [name, allowWrites] of [
    ['Unregistered page', true], ['Second origin', true], ['Redirect', true],
    ['Registered save', false], ['Unregistered save', true], ['Save with query', true], ['Update record', true],
  ]) {
    const session = await browser.open({ ...workerInput, runId: 'boundary-' + ++n, artifactDir: join(root, 'boundaries', String(n)),
      allowWrites, policy: scope });
    let closed;
    try {
      const response = await action(session, name);
      if (name !== 'Update record') assert.equal(response.status, 'blocked');
    } finally {
      closed = await session.close();
    }
    assert.ok(closed.events.some(item => item.kind === (name === 'Redirect' ? 'redirect-blocked' : 'request-blocked') &&
      (name !== 'Update record' || item.method === 'PUT')), name);
  }
  assert.deepEqual([...new Set(received)].sort(), ['GET /', 'GET /missing', 'GET /redirect']);
  const unreachable = await httpServer((_request, response) => response.end());
  await new Promise(done => unreachable.server.close(done));
  const connectionFailure = await browser.check({ url: unreachable.origin + '/', policy: { ...scope, origin: unreachable.origin } });
  assert.equal(connectionFailure.status, 'site_unreachable');
  recorded('worker request boundaries and diagnostics', { confirmedNotDispatched: 7, received, connectionFailure });
  await api(A + '/site', { remove: true });
  assert.deepEqual((await api(A)).browserSite.pages, []);
  assert.ok((await api(B)).browserSite.pages.length);
  assert.equal((await api(positive)).execution.result.status, 'ok');
  recorded('remove site configuration without deleting saved runs', { formerSite: siteConfig.url });
} finally {
  await hub?.shutdown();
  for (const server of servers) server.close();
  await Promise.all(processes.map(async processHandle => {
    if (processHandle.exitCode !== null || processHandle.signalCode !== null) return;
    const exit = once(processHandle, 'exit');
    processHandle.kill();
    await exit;
  }));
  await writeFile(join(root, 'receipt.json'), JSON.stringify({ before, after: new Date().toISOString(), results }, null, 2) + '\n');
  console.log('Evidence directory:', root);
}
