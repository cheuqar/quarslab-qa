import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';
import { sitePolicy } from '../policy.mjs';
import { BrowserSession } from '../session.mjs';

async function open(t, respond, settings = {}, options = {}) {
  const visits = [];
  const server = createServer((request, response) => {
    visits.push([request.method, request.url]);
    response.setHeader('content-type', 'text/html; charset=utf-8');
    respond(request, response);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const origin = 'http://127.0.0.1:' + server.address().port;
  const policy = sitePolicy({ origin, startPaths: ['/desk'], ...settings });
  const root = await mkdtemp(join(process.env.QA_OBSERVATION_OUTPUT || tmpdir(), 'observed-route-'));
  if (!process.env.QA_OBSERVATION_OUTPUT) t.after(() => rm(root, { recursive: true, force: true }));
  else t.diagnostic('Observation directory ' + root);
  const browser = await chromium.launch({ chromiumSandbox: true });
  t.diagnostic('Chromium ' + browser.version());
  t.after(() => browser.close());
  const session = new BrowserSession({ browser, directory: join(root, 'browser'), runId: 'observation-tests',
    target: { url: new URL('/desk', origin), policy }, allowedActions: ['click','reopen'], ...options });
  await session.start();
  return { session, visits, origin };
}

function directory(reverse) {
  const rows = ['RD-12', 'RD-31'];
  if (reverse) rows.reverse();
  return '<h1>Repairs</h1><section><h2>Ready for pickup</h2><table><thead><tr><th>Job number</th><th>Details</th></tr></thead><tbody>' +
    rows.map(key => '<tr><td>' + key + '</td><td><a href="/jobs/' + key + '">Open</a></td></tr>').join('') +
    '</tbody></table></section><a href="/private">Outside scope</a>';
}

test('Repeated links keep their visible row and section. A changed row or destination needs new evidence.', async t => {
  let reverse = false;
  const { session, visits } = await open(t, (request, response) => {
    if (request.url === '/desk') return response.end(directory(reverse));
    response.end('<section><h2>Pickup receipt</h2><h3 hidden>Decoy</h3><dl><dt>Job number</dt><dd>' +
      request.url.split('/').at(-1) + '</dd><dt>Location</dt><dd>Counter Four</dd></dl></section>');
  }, { readPaths: ['/jobs/RD-12','/jobs/RD-31'] });
  const pick = page => page.controls.find(item => item.name === 'Open' && item.rowFields[0].value === 'RD-31');
  const click = item => session.act({ type: 'click', target: item.ref });
  const first = await session.observe();
  assert.deepEqual(first.headings, ['Repairs','Ready for pickup']);
  assert.deepEqual(first.topHeadings, ['Repairs']);
  assert.deepEqual(first.recordFields, []);
  assert.deepEqual(pick(first).rowFields, [{ label: 'Job number', value: 'RD-31' }]);
  assert.equal(pick(first).section, 'Ready for pickup');
  const second = await session.observe();
  assert.equal((await click(pick(first))).staleTarget, true);
  await session.page.evaluate(() => { document.querySelector('tbody tr:last-child td').textContent = 'RD-00'; });
  assert.equal((await click(pick(second))).staleTarget, true);
  await session.openPage();
  const third = await session.observe();
  await session.page.evaluate(() => { document.querySelector('tbody tr:last-child a').href = '/jobs/RD-12'; });
  assert.equal((await click(pick(third))).staleTarget, true);
  reverse = true;
  assert.equal((await session.act({ type: 'reopen' })).status, 'performed');
  const changed = await session.observe();
  assert.equal(pick(changed), changed.controls[0]);
  assert.equal((await click(pick(changed))).status, 'performed');
  const receipt = await session.observe();
  assert.deepEqual(receipt.headings, ['Pickup receipt']);
  assert.deepEqual(receipt.topHeadings, []);
  assert.deepEqual(receipt.recordFields, [
    { label: 'Job number', value: 'RD-31', section: 'Pickup receipt' },
    { label: 'Location', value: 'Counter Four', section: 'Pickup receipt' },
  ]);
  const stored = JSON.parse(await readFile(join(session.directory, receipt.evidence.filename), 'utf8'));
  assert.deepEqual(stored.recordFields, receipt.recordFields);
  assert.equal((await session.act({ type: 'reopen' })).status, 'performed');
  assert.equal((await click((await session.observe()).controls.find(item => item.name === 'Outside scope'))).status, 'blocked');
  assert.deepEqual(visits.filter(([, url]) => url !== '/desk'), [['GET','/jobs/RD-31']]);
  assert.equal((await session.finish()).status, 'closed');
});

test('A custom tab opens a dialog at the same URL. Blocked requests and a no-op are not a transition.', async t => {
  const { session, visits } = await open(t, (request, response) => {
    response.end(`<!doctype html><h1>Workshop</h1>
      <div role="tab" aria-selected="false" tabindex="0" id="job">Details</div>
      <div role="button" tabindex="0">No change</div><span role="button" aria-disabled="true">Disabled</span>
      <dialog aria-labelledby="subject"><h2 id="subject">Repair</h2>
        <dl><dt>Job number</dt><dd>RD-31</dd></dl>
        <span role="button" tabindex="0" id="close">Close</span>
      </dialog>
      <form method="post" action="/save"><label>Username<input autocomplete="username" value="sensitive-username"></label>
      <label>Secret<input type="password" value="sensitive-password"></label><button>Sign in</button></form>
      <script>
        const modal = document.querySelector('dialog');
        document.querySelector('#job').onclick = event => {
          event.currentTarget.setAttribute('aria-selected', 'true');
          modal.showModal();
        };
        document.querySelector('#close').onclick = () => modal.close();
        fetch('/not-approved').catch(() => {});
        fetch('/desk', { method: 'POST', body: 'unapproved' }).catch(() => {});
      </script>`);
  }, {}, { allowedActions: ['click','fill','press'] });
  const find = (page, name) => page.controls.find(item => item.name === name);
  const click = (page, name) => session.act({ type: 'click', target: find(page, name).ref });
  const first = await session.observe();
  assert.equal(find(first, 'Disabled'), undefined);
  assert.equal(find(first, 'Details').role, 'tab');
  assert.equal(find(first, 'Details').selected, false);
  for (const name of ['Username','Secret','Sign in']) assert.equal(find(first, name).sensitive, true);
  assert.doesNotMatch(JSON.stringify(first), /sensitive-username|sensitive-password/);
  assert.equal((await click(first, 'Sign in')).status, 'blocked');
  assert.equal((await click(await session.observe(), 'No change')).status, 'performed');
  const before = await session.observe();
  assert.equal(session.events.at(-1).samePageChange, undefined);
  assert.equal((await click(before, 'Details')).status, 'performed');
  const opened = await session.observe();
  assert.equal(opened.url, first.url);
  assert.deepEqual(opened.recordFields, [{ label: 'Job number', value: 'RD-31', section: 'Repair' }]);
  assert.equal(opened.controls.length, 1);
  assert.equal(find(opened, 'Close').section, 'Repair');
  const change = session.events.at(-1).samePageChange;
  assert.equal(change.beforeEvidenceId, before.evidence.id);
  assert.ok(change.changes.includes('headings') && change.changes.includes('recordFields'));
  assert.equal((await click(opened, 'Close')).status, 'performed');
  assert.equal(find(await session.observe(), 'Details').selected, true);
  assert.deepEqual(visits, [['GET','/desk']]);
  await session.finish();
});

test('A visible record change invalidates a still-mounted control. Signed-in pages keep scripts off.', async t => {
  const credentials = { username: crypto.randomUUID(), password: crypto.randomUUID() };
  let admitted = false;
  const { session, visits } = await open(t, (request, response) => {
    if (request.url === '/enter') return response.end('<form method="post" action="/enter/session">' +
      '<input name="member"><input name="pass" type="password"><button>Continue</button></form>');
    if (request.url === '/enter/session') {
      let body = '';
      request.on('data', chunk => { body += chunk; });
      request.on('end', () => {
        const submitted = new URLSearchParams(body);
        admitted = submitted.get('member') === credentials.username && submitted.get('pass') === credentials.password;
        response.writeHead(admitted ? 200 : 403, { 'Set-Cookie': 'deskSession=' + crypto.randomUUID() + '; HttpOnly; Path=/' }).end();
      });
      return;
    }
    if (!admitted || !request.headers.cookie?.startsWith('deskSession=')) return response.writeHead(403).end();
    response.end('<h1>Repairs</h1><dl><dt>Workspace</dt><dd>Evening shift</dd><dt>Job number</dt><dd id="job">RD-31</dd></dl>' +
      '<a href="/print">Print view</a><script>document.querySelector("h1").textContent="Script ran"; fetch("/print")</script>');
  }, { readPaths: ['/print'], login: { path: '/enter', submitPath: '/enter/session', usernameField: 'member',
    passwordField: 'pass', accountLabel: 'Workspace', accountValue: 'Evening shift' } }, { credentials });
  const first = await session.observe();
  assert.equal(first.screenshot, undefined);
  assert.deepEqual(first.headings, ['Repairs']);
  assert.ok(Object.values(credentials).every(secret => !JSON.stringify(first).includes(secret)));
  await session.page.evaluate(() => { document.querySelector('#job').textContent = 'RD-12'; });
  const stale = await session.act({ type: 'click', target: first.controls[0].ref });
  assert.equal(stale.staleTarget, true);
  assert.deepEqual(visits, [['GET','/enter'], ['POST','/enter/session'], ['GET','/desk']]);
  const closed = await session.finish();
  assert.equal(closed.media.length, 0);
  assert.ok(Object.values(credentials).every(secret => !JSON.stringify(closed).includes(secret)));
});
