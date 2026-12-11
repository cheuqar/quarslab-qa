import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { digest } from '../../../engine/contracts.mjs';
import { createEngine } from '../../../engine/index.mjs';
import { findExcerpts, publishDocuments, sha256 } from '../../../knowledge/index.mjs';
import { createHub } from '../server.mjs';
import { openStore } from '../store.mjs';

const password = 'dummy-p4-rerun-fixture';
const target = 'http://fixture.invalid/expense';
const policyText = [
  'A meal expense over 300.00 requires a reason.',
  'A meal expense at or over 300.00 requires a reason.',
];
const amounts = ['300.00', '299.99'];
const visible = 'Enter a business reason.';
const saved = 'The form should save.';
const rejected = 'The form should require a business reason.';
const sourceFile = version => ({ name: 'Expense rules.md', base64: Buffer.from(policyText[version - 1]).toString('base64') });
const model = { allowModel: true, confirm: true };
const end = data => ({ completedAt: '2026-12-01T12:00:00.000Z', result: { status: 'ok', data, calls: [] } });
const artifact = { id: 'observed', path: 'browser/observed.txt', sha256: sha256(visible), mime: 'text/plain' };
const writtenAt = '2026-12-01T12:00:00.000Z';

function fakeExecution({ run, design, authorization }, terminal = 'complete') {
  return { schema: 'astra-qa/execution/1', designDigest: design.digest, projectId: run.projectId, runId: run.id,
    authorizationDigest: digest(authorization), terminal, closure: { status: 'closed' },
    actions: [], artifacts: terminal === 'complete' ? [artifact] : [], observations: [],
    checks: terminal === 'complete' ? [{ checkId: 'C1', status: 'observed', observed: visible, evidenceIds: [artifact.id] }] : [],
  };
}

function fakeOpinion(design, verdict) {
  return { schema: 'astra-qa/execution-review/1', designDigest: design.digest, verdict, summary: visible,
    checks: [{ checkId: 'C1', verdict, reason: 'The save response asked for the missing reason.', evidenceIds: [artifact.id], observation: { quote: visible } }] };
}

async function fixture(t, { external = false } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'qa-p4-rerun-'));
  const store = await openStore(directory);
  const project = { id: randomUUID(), name: 'Synthetic meal expense rerun', snapshots: [] };
  await publishDocuments(project, [sourceFile(1)], (hash, bytes) => store.saveOriginal(project.id, hash, bytes));
  const snapshot = project.snapshots[0];
  let deny = false;
  let probes = 0;
  const knowledge = external ? {
    origin: 'https://kb.example.test',
    async verifyOpen() {
      probes++;
      if (deny) throw Object.assign(new Error('Read access denied'), { status: 403, upstreamStatus: 403 });
      return 'retained';
    },
    reverify() { assert.fail('Frozen saved-source reuse must not gather content again.'); },
    search() { assert.fail('Frozen saved-source reuse must not search.'); },
  } : undefined;
  if (external) {
    snapshot.connection = { origin: knowledge.origin, kbId: 'fixture-base', mode: 'original', retention: 'retained' };
    snapshot.sources[0].upstream = { origin: knowledge.origin, kbId: 'fixture-base', documentId: 'fixture-original' };
  }
  const [anchor] = await findExcerpts(store.projectRoot(project.id), snapshot, 'meal expense over 300.00');
  if (external) anchor.evidence = { kind: 'verified-original', excerptSha256: sha256(anchor.text) };
  const cite = { ...anchor, quote: anchor.text };
  delete cite.text;
  const confirmation = { sources: [anchor], scope: 'Check a form with the specified amount and a blank reason.', confirmedAt: writtenAt };
  store.insertProject(project);
  const site = { origin: new URL(target).origin, startPaths: ['/expense'], readPaths: ['/expense'],
    writePaths: ['/expense'], readSubtrees: [], revision: 'fixture-site-policy-1' };
  store.saveBrowserSite(project.id, site);
  const parents = [];
  for (const [index, value] of amounts.entries()) {
    const run = { id: randomUUID(), projectId: project.id, createdAt: writtenAt, snapshotId: snapshot.id,
      active: null, confirmation, research: [], caseGroup: { studyRunId: randomUUID(), position: index ? 'below' : 'equal',
        threshold: '300.00', increment: '0.01', field: 'Amount', value },
      authorization: null, execution: null, executionReview: null };
    const design = { schema: 'astra-qa/design/1', runId: run.id, projectId: project.id,
      sourceInputDigest: digest([anchor]), taskDigest: digest(confirmation.scope),
      sourceKnowledge: { rules: [{ statement: anchor.text, citations: [cite] }], questions: [] }, scenario: { objective: 'Verify what the user sees.' },
      testCase: { title: `Meal expense ${value}`, preconditions: ['No business reason'], testData: [{ name: 'Amount', value }, { name: 'Reason', value: '' }],
        checks: [{ id: 'C1', stepId: 'P1', title: 'Save result', expected: saved, citations: [cite] }],
        steps: [{ id: 'P1', instruction: `Enter ${value}, leave the business reason blank, and check the result.` }] } };
    design.digest = digest(design);
    run.design = end(design);
    run.designReview = end({ designDigest: design.digest, verdict: 'proceed', findings: [], summary: 'Consistent with that source version.' });
    if (!index) {
      // P3 has no declared target build in this historical record.
      run.authorization = { url: target, rationale: 'Use the isolated synthetic form', allowedActions: ['fill', 'click'], allowWrites: true, sitePolicy: site };
      run.execution = end(fakeExecution({ run, design, authorization: run.authorization }));
      run.execution.result.calls.push({ provider: 'offline-historical', usage: { totalTokens: 17 } });
      run.executionReview = end(fakeOpinion(design, 'fail'));
      const folder = store.artifactDir(project.id, run.id);
      await mkdir(join(folder, 'browser'), { recursive: true });
      await writeFile(join(folder, artifact.path), visible);
    }
    store.insertRun(run);
    parents.push(run);
  }
  const rejectedParent = { ...parents[1], id: randomUUID(), caseGroup: undefined, revision: { kind: 'step', parentRunId: parents[1].id },
    designReview: end({ ...parents[1].designReview.result.data, verdict: 'revise' }) };
  store.insertRun(rejectedParent);
  store.close();

  const dispatched = [];
  const requests = [];
  let unknown = false;
  let blockExecution;
  const engine = createEngine({ browser: {}, model: {
    async complete({ role, messages }) {
      const input = JSON.parse(messages[1].content);
      requests.push({ role, input });
      const citations = input.sources?.map(({ id, text, locator }) => ({ id, quote: text, locator }));
      const findings = citations?.map(item => ({ statement: item.quote, citations: [item] }));
      const replies = {
        research: () => ({ answer: 'Check the threshold against the new document.', findings, questions: [] }),
        'source-knowledge': () => ({ rules: findings, questions: [] }),
        scenario: () => ({ title: 'Meal expense save check', objective: 'Enter the specified amount and observe the result.' }),
        'case-data': () => ({ title: `Meal expense rerun ${input.fixedTestInput.value}`, preconditions: ['No business reason'],
          testData: [{ name: input.fixedTestInput.field, value: input.fixedTestInput.value }, { name: 'Reason', value: '' }],
          checks: [{ id: 'C1', title: 'Save result', expected: rejected, citations }] }),
        plan: () => ({ steps: [{ id: 'P1', instruction: 'Enter {{data:Amount}}, leave the reason as {{data:Reason}}, then check the form result.' }], checkSteps: [{ checkId: 'C1', stepId: 'P1' }] }),
        'design-review': () => ({ verdict: 'proceed', findings: [], summary: 'Consistent with the source and fixed test value for this run.' }),
      };
      return { text: JSON.stringify(replies[role]()), receipt: { provider: 'offline-p4-rerun' } };
    },
  } });
  engine.execute = async (context) => {
    const { run, artifactDir, signal } = context;
    dispatched.push(run.id);
    if (blockExecution) await blockExecution(signal);
    if (unknown) return { status: 'blocked', data: fakeExecution(context, 'effect_unknown'), calls: [] };
    await mkdir(join(artifactDir, 'browser'), { recursive: true });
    await writeFile(join(artifactDir, artifact.path), visible);
    return { status: 'ok', data: fakeExecution(context), calls: [] };
  };
  engine.reviewExecution = async ({ design }) => ({ status: 'ok',
    data: fakeOpinion(design, design.testCase.checks[0].expected === rejected ? 'pass' : 'fail'), calls: [] });

  let current;
  t.after(async () => { await current?.close(); await rm(directory, { recursive: true, force: true }); });
  async function start(useKnowledge = knowledge) {
    const socket = createServer().listen(0, '127.0.0.1');
    await once(socket, 'listening');
    const { port } = socket.address();
    await new Promise(resolve => socket.close(resolve));
    const origin = `http://127.0.0.1:${port}`;
    const hub = await createHub({ directory, origins: [origin], password, engine, personal: true, knowledge: useKnowledge });
    await once(hub.server.listen(port, '127.0.0.1'), 'listening');
    let cookie;
    async function json(path, data, status = 200) {
      const response = await fetch(origin + path, data === undefined ? { headers: { cookie } } : {
        method: 'POST', headers: { cookie: cookie ?? '', Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(data),
      });
      const token = response.headers.get('set-cookie');
      if (token) cookie = token.split(';')[0];
      const body = await response.json();
      assert.equal(response.status, status, JSON.stringify(body));
      return body;
    }
    const base = `/api/projects/${project.id}`;
    async function idle(id) {
      for (let index = 0; index < 150; index++) {
        const run = await json(`${base}/runs/${id}`);
        if (!run.active) return run;
        await pause(20);
      }
      assert.fail('Work did not become idle.');
    }
    await json('/api/login', { password });
    current = { origin, json, idle, close: hub.shutdown, base };
    return current;
  }
  return { directory, project, snapshot, site, parents, rejectedParent, dispatched, requests, start,
    setUnknown: (value) => { unknown = value; }, hold: (fn) => { blockExecution = fn; },
    deny: () => { deny = true; }, probes: () => probes };
}

const begin = (hub, runs) => hub.json(`${hub.base}/reruns`, { runIds: runs.map(({ id }) => id) }, 201);
const bodyFor = (version, parent, snapshotId, mode = 'frozen', fields = {}) => ({ version, parentRunId: parent.id, snapshotId, mode, confirm: true, ...fields });
const authorize = (run, siteRevision, options = {}) => ({ ...model, designDigest: run.design.result.data.digest,
  url: target, siteRevision, allowWrites: true, allowedActions: ['fill', 'click'], targetBuild: 'expense-fixture-build-a',
  purpose: 'Use synthetic test data only.', ...options });

test('queues cases in tester order, pins both basis choices and preserves P3 failures and missing proof', async t => {
  const f = await fixture(t);
  let hub = await f.start();
  const [old, second] = f.parents;
  const queue = await begin(hub, f.parents);
  const queuePath = `${hub.base}/reruns/${queue.id}`;
  const start = `${queuePath}/start`;
  assert.deepEqual((await hub.json(queuePath)).items.map(item => item.parentRunId), [old.id, second.id]);
  await hub.json(start, bodyFor(queue.version, second, f.snapshot.id), 409);
  await hub.json(start, bodyFor(queue.version, old, f.snapshot.id, 'frozen', { confirm: false }), 400);
  const first = await hub.json(start, bodyFor(queue.version, old, f.snapshot.id), 201);
  await hub.json(start, bodyFor(queue.version, old, f.snapshot.id), 409);
  await hub.json(start, bodyFor(queue.version + 1, second, f.snapshot.id), 409);
  const frozen = await hub.idle(first.id);
  assert.deepEqual(frozen.design.result.data.testCase, old.design.result.data.testCase);
  assert.deepEqual(frozen.designReview.inherited, { runId: old.id, designDigest: old.design.result.data.digest });
  assert.equal(frozen.authorization, null);
  assert.equal(frozen.execution, null);
  assert.equal(f.requests.length, 0);
  await hub.json(`${hub.base}/runs/${first.id}/execute`, authorize(frozen, f.site.revision, { designDigest: old.design.result.data.digest }), 409);
  await hub.json(`${hub.base}/runs/${first.id}/execute`, authorize(frozen, 'stale-site-version'), 409);
  await hub.json(`${hub.base}/runs/${first.id}/execute`, authorize(frozen, f.site.revision), 202);
  const executed = await hub.idle(first.id);
  assert.equal(executed.executionReview.result.data.verdict, 'fail');
  assert.equal(executed.execution.result.data.runId, first.id);
  assert.equal(executed.integrity[artifact.id], 'verified');
  const retained = await hub.json(`${hub.base}/runs/${first.id}/comparison`);
  assert.deepEqual(retained.reasons.map(({ code }) => code), ['build_unknown']);
  assert.equal(retained.before.checks[0].expected, retained.after.checks[0].expected);

  const initial = await hub.json(queuePath);
  assert.equal(initial.currentParentRunId, second.id);
  await hub.json(`${queuePath}/skip`, { version: initial.version, parentRunId: second.id });
  const changed = await hub.json(`${hub.base}/sources`, { files: [sourceFile(2)] });
  const current = changed.project.snapshots.at(-1);
  const freshGroup = await begin(hub, [old]);
  const fresh = `${hub.base}/reruns/${freshGroup.id}/start`;
  await hub.json(fresh, bodyFor(freshGroup.version, old, f.snapshot.id, 'current'), 409);
  const next = await hub.json(fresh, bodyFor(freshGroup.version, old, current.id, 'current',
    { measurement: { field: 'Amount', value: amounts[0] } }), 201);
  const nextPath = `${hub.base}/runs/${next.id}`;
  const research = await hub.idle(next.id);
  assert.equal(research.snapshotId, current.id);
  assert.deepEqual(research.research, []);
  await hub.json(`${nextPath}/research`, { ...model, question: 'Which meal expense rule applies at or over 300.00?' }, 202);
  const turn = (await hub.idle(next.id)).research[0];
  assert.equal(turn.sources[0].version, 2);
  assert.deepEqual(f.requests[0].input.history, []);
  await hub.json(`${nextPath}/design`, { ...model, scope: 'Test a form with a blank reason using the fixed value.', turnId: turn.id,
    sourceIds: turn.sources.map(({ id }) => id) }, 202);
  const designed = await hub.idle(next.id);
  assert.equal(designed.designReview.result.data.verdict, 'proceed');
  assert.equal(f.requests.find(({ role }) => role === 'case-data').input.fixedTestInput.value, amounts[0]);
  await hub.json(`${nextPath}/execute`, authorize(designed, f.site.revision), 400);
  await hub.json(`${nextPath}/execute`, authorize(designed, f.site.revision, { confirmExpectation: true }), 202);
  assert.equal((await hub.idle(next.id)).executionReview.result.data.verdict, 'pass');
  const updated = await hub.json(`${nextPath}/comparison`);
  assert.match(updated.before.rules[0].quote, /over 300\.00/u);
  assert.match(updated.after.rules[0].quote, /at or over 300\.00/u);
  assert.equal(updated.before.status, 'fail');
  assert.equal(updated.after.status, 'pass');
  assert.equal(updated.before.checks[0].observed, updated.after.checks[0].observed);
  assert.equal(updated.before.boundary.value, updated.after.boundary.value);
  assert.ok(updated.reasons.some(({ code }) => code === 'source_changed'));
  assert.ok(updated.reasons.some(({ code }) => code === 'expectation_changed'));
  assert.ok(!updated.reasons.some(({ code }) => code === 'input_changed' || code === 'proof_incomplete'));
  assert.equal(updated.after.target.declaredBy, 'operator_declared');
  assert.ok(updated.after.manualExpectationConfirmation);
  assert.equal((await hub.json(queuePath)).currentParentRunId, undefined);

  const separate = await begin(hub, [f.rejectedParent]);
  await hub.json(`${hub.base}/reruns/${separate.id}/start`, bodyFor(separate.version, f.rejectedParent, f.snapshot.id), 409);
  await hub.json(`${hub.base}/reruns/${separate.id}/start`, bodyFor(separate.version, f.rejectedParent, current.id, 'current'), 201);
  await writeFile(join(f.directory, 'projects', f.project.id, 'runs', first.id, 'artifacts', artifact.path), 'altered');
  assert.ok((await hub.json(`${hub.base}/runs/${first.id}/comparison`)).reasons.some(({ code }) => code === 'proof_incomplete'));
  await hub.close();
  hub = await f.start();
  const historic = await hub.idle(old.id);
  assert.deepEqual(historic.design, old.design);
  assert.deepEqual(historic.authorization, old.authorization);
  assert.deepEqual(historic.execution, old.execution);
  assert.deepEqual(historic.executionReview, old.executionReview);
  assert.equal(historic.integrity[artifact.id], 'verified');
  assert.deepEqual(f.dispatched, [first.id, next.id]);
});

test('keeps later queued cases untouched after stop and blocks an unresolved effect in a new queue', async t => {
  const f = await fixture(t);
  let hub = await f.start();
  const [old, later] = f.parents;
  const queue = await begin(hub, f.parents);
  let queuePath = `${hub.base}/reruns/${queue.id}`;
  const child = await hub.json(`${queuePath}/start`, bodyFor(queue.version, old, f.snapshot.id), 201);
  let entered;
  const dispatch = new Promise(resolve => { entered = resolve; });
  f.setUnknown(true);
  f.hold(async signal => { entered(); if (!signal.aborted) await once(signal, 'abort'); });
  await hub.json(`${hub.base}/runs/${child.id}/execute`, authorize(await hub.idle(child.id), f.site.revision), 202);
  await dispatch;
  const active = await hub.json(queuePath);
  assert.equal(active.items[0].state, 'active');
  await hub.json(`${queuePath}/pause`, { version: active.version });
  const stopped = await hub.idle(child.id);
  assert.equal(stopped.execution.result.data.terminal, 'effect_unknown');
  await hub.close();
  hub = await f.start();
  queuePath = `${hub.base}/reruns/${queue.id}`;
  const after = await hub.json(queuePath);
  assert.ok(after.pausedAt);
  assert.equal(after.items[0].state, 'unknown');
  assert.equal(after.items[1].state, 'waiting');
  assert.equal((await hub.idle(later.id)).execution, null);
  const resumed = await hub.json(`${queuePath}/resume`, { version: after.version });
  await hub.json(`${queuePath}/start`, bodyFor(resumed.version, later, f.snapshot.id), 409);
  await hub.json(`${queuePath}/skip`, { version: resumed.version, parentRunId: old.id }, 409);
  const newQueue = await begin(hub, [old]);
  const successor = await hub.json(`${hub.base}/reruns/${newQueue.id}/start`, bodyFor(newQueue.version, old, f.snapshot.id), 201);
  const denial = await hub.json(`${hub.base}/runs/${successor.id}/execute`, authorize(await hub.idle(successor.id), f.site.revision), 409);
  assert.match(denial.error, /unconfirmed write/u);
  assert.deepEqual(f.dispatched, [child.id]);
});

test('retained frozen sources are checked on access, and an online denial stays effective offline', async t => {
  const f = await fixture(t, { external: true });
  let hub = await f.start();
  const old = f.parents[0];
  const group = await begin(hub, [old]);
  const frozen = await hub.json(`${hub.base}/reruns/${group.id}/start`, bodyFor(group.version, old, f.snapshot.id), 201);
  assert.ok(f.probes() > 0);
  assert.equal(f.requests.length, 0);
  const second = await begin(hub, [old]);
  f.deny();
  await hub.json(`${hub.base}/reruns/${second.id}/start`, bodyFor(second.version, old, f.snapshot.id), 403);
  const restricted = await hub.json(`${hub.base}/runs/${frozen.id}/comparison`);
  assert.equal(restricted.before.authority, 'unavailable');
  assert.equal(restricted.after.authority, 'unavailable');
  assert.ok(!JSON.stringify(restricted).includes(policyText[0]));
  await hub.close();
  hub = await f.start(null);
  await hub.json(`${hub.base}/reruns/${second.id}/start`, bodyFor(second.version, old, f.snapshot.id), 403);
  assert.equal(f.requests.length, 0);
});

test('Chromium uses ordinary Hub controls to select, approve and compare both rerun options', {
  skip: !process.env.QA_P3_PLAYWRIGHT && 'Set QA_P3_PLAYWRIGHT to the installed Playwright module path.',
}, async t => {
  const f = await fixture(t);
  const hub = await f.start();
  const require = createRequire(import.meta.url);
  const { chromium } = require(process.env.QA_P3_PLAYWRIGHT);
  const browser = await chromium.launch({ executablePath: process.env.QA_P3_CHROME || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1150, height: 850 } });
  const issue = [];
  page.on('pageerror', error => issue.push(error.message));
  page.setDefaultTimeout(12_000);
  async function capture(name) {
    if (process.env.QA_P4_RERUN_EVIDENCE) await page.screenshot({ path: join(process.env.QA_P4_RERUN_EVIDENCE, `${name}.png`), fullPage: true });
  }
  await page.goto(`${hub.origin}/#/projects/${f.project.id}/cases`);
  await page.getByLabel('Operator password').fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  for (const parent of f.parents) await page.locator(`input[name=selection][value="${parent.id}"]`).check();
  await page.getByText('Cases selected: 2.', { exact: true }).waitFor();
  await capture('01-ordered-library-selection');
  await page.getByRole('button', { name: 'Rerun selected cases', exact: true }).click();
  await page.getByRole('heading', { name: 'Selected case reruns', exact: true }).waitFor();
  await page.getByLabel('Basis for this rerun').selectOption('frozen');
  await page.getByLabel('I confirm the selected basis and have checked any fixed test value.').check();
  await capture('02-retain-original-basis');
  await page.getByRole('button', { name: 'Create this rerun' }).click();
  await page.getByText('This case reuses the original expected results and independent design review.').waitFor();
  assert.equal(f.dispatched.length, 0);
  await page.getByLabel('Target version or build number (optional)').fill('expense-fixture-build-a');
  await page.getByLabel('Authorized actions and data', { exact: true }).fill('This run uses synthetic test data only.');
  await page.locator('input[name=actions][value=click]').check();
  await page.locator('input[name=allowWrites]').check();
  await page.locator('input[name=confirm]').check();
  await page.locator('input[name=allowModel]').check();
  await capture('03-fresh-execution-approval');
  await page.getByRole('button', { name: 'Authorize and run' }).click();
  await page.getByRole('heading', { name: 'Run Console' }).waitFor();
  await page.getByRole('link', { name: 'Compare results', exact: true }).click();
  await page.getByRole('heading', { name: 'Compare results' }).waitFor();
  await page.getByText('At least one run is missing a target version. The deployment may have differed.').waitFor();
  await page.getByText(policyText[0], { exact: true }).last().waitFor();
  assert.equal(f.dispatched.length, 1);
  assert.equal(f.requests.length, 0);
  await capture('04-side-by-side-comparison');
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.locator('.rerun-sides').evaluate(node => getComputedStyle(node).gridTemplateColumns.split(' ').length), 1);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  await capture('05-narrow-comparison');

  await page.setViewportSize({ width: 1150, height: 850 });
  await page.goto(`${hub.origin}/#/projects/${f.project.id}`);
  await page.getByLabel('Local knowledge documents').setInputFiles({ name: 'Expense rules.md', mimeType: 'text/markdown', buffer: Buffer.from(policyText[1]) });
  await page.getByRole('button', { name: 'Import documents', exact: true }).click();
  await page.getByRole('link', { name: 'Expense rules.md · v2', exact: true }).waitFor();
  await page.getByRole('link', { name: 'Case library', exact: true }).click();
  await page.locator(`input[name=selection][value="${f.parents[0].id}"]`).check();
  await page.getByRole('button', { name: 'Rerun selected cases', exact: true }).click();
  await page.getByLabel('Basis for this rerun').selectOption('current');
  assert.equal(await page.getByLabel('Fixed test value', { exact: true }).inputValue(), '300.00');
  await page.getByLabel('I confirm the selected basis and have checked any fixed test value.').check();
  await capture('06-current-source-and-same-value');
  await page.getByRole('button', { name: 'Create this rerun' }).click();
  await page.getByLabel('Business question', { exact: true }).fill('Which meal expense rule applies at or over 300.00?');
  await page.locator('input[name=allowModel]').check();
  await page.getByRole('button', { name: 'Research question', exact: true }).click();
  const designButton = page.getByRole('button', { name: 'Confirm and generate cases' });
  const designForm = page.locator('form').filter({ has: designButton });
  await designForm.getByLabel('Scope to verify').fill('Test a form with a blank reason using the fixed value.');
  await designForm.locator('input[name=sources]').first().check();
  await designForm.locator('input[name=confirm]').check();
  await designButton.click();
  await page.getByLabel('Target version or build number (optional)').fill('expense-fixture-build-a');
  await page.getByLabel('Authorized actions and data', { exact: true }).fill('This run uses synthetic test data only.');
  await page.locator('input[name=actions][value=click]').check();
  await page.locator('input[name=allowWrites]').check();
  await page.getByLabel('I have checked the quotes, test data and expected results above.').check();
  await page.locator('input[name=confirm]').check();
  await page.locator('input[name=allowModel]').check();
  await page.getByRole('button', { name: 'Authorize and run' }).click();
  await page.getByRole('heading', { name: 'Run Console' }).waitFor();
  await page.getByText('Met expectations', { exact: true }).waitFor();
  await page.getByRole('link', { name: 'Compare results', exact: true }).click();
  await page.getByText('The originals or their versions differ. Check the rules used for each run.').waitFor();
  await page.getByText(policyText[0], { exact: true }).waitFor();
  await page.getByText(policyText[1], { exact: true }).waitFor();
  await page.getByText('Independent results review · Met expectations', { exact: true }).waitFor();
  await capture('07-same-observation-different-expectations');
  assert.deepEqual(issue, []);
});
