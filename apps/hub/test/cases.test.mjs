import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createConnection, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { boundaryData } from '../../../engine/boundary.mjs';
import { createEngine } from '../../../engine/index.mjs';
import { sha256 } from '../../../knowledge/index.mjs';
import { sitePolicy } from '../../../workers/browser/policy.mjs';
import { createHub } from '../server.mjs';

const password = 'isolated-p3-fixture-password';
const target = 'http://practice-site.invalid';
const general = 'The general Recorder maximum is 2 whole days.';
const notice = 'The Training Recorder maximum is 3 whole days in its own workspace.';
const files = [
  { name: 'Lending.md', base64: Buffer.from(general).toString('base64') },
  { name: 'Notice.md', base64: Buffer.from(notice).toString('base64') },
];
const evidence = Buffer.from('Spare equipment unavailable.');
const artifact = { id: 'site-result', path: 'browser/site-result.txt', mime: 'text/plain', sha256: sha256(evidence) };

function fixture(pauseModel = async () => {}) {
  const requests = [];
  const engine = createEngine({ browser: {}, model: {
    async complete(request) {
      const { role, sessionId, messages } = request;
      const input = JSON.parse(messages[1].content);
      requests.push({ role, sessionId, input, prompt: messages[0].content });
      await pauseModel({ role, input });
      const references = input.sources?.map(({ id, locator, text }) => ({ id, locator, quote: text }));
      const findings = references?.map((reference) => ({ statement: reference.quote, citations: [reference] }));
      const sample = (position, value, revised = false) => ({
        title: `Recorder ${position} ${value}`,
        preconditions: ['Training workspace'],
        testData: [{ name: 'Days', value }],
        checks: [{ id: 'C1', title: 'Recorder result', expected: revised ? 'Revalidated visible result.' : `Visible result for ${value} days.`,
          citations: references }],
      });
      let reply;
      if (role === 'research') {
        if (input.question.includes('handover fee')) {
          reply = { answer: 'No original establishes a handover fee.', findings: [], questions: ['What is the handover fee?'] };
        } else if (input.question.includes('bad quote')) {
          reply = { answer: 'Wrong', findings: [{ statement: 'Wrong.', citations: [{ ...references[0], quote: 'invented' }] }], questions: [] };
        } else {
          const resolved = input.decisions?.length;
          reply = { answer: resolved ? 'The selected decision qualifies the exception.' : 'Two rules describe the Recorder maximum.',
            findings, questions: resolved ? [] : ['Which workspace rule applies?'],
            conflicts: resolved ? [] : [{ statement: 'Check workspace scope for 2 versus 3 days.', citations: references }],
          };
        }
      } else if (role === 'source-knowledge') {
        reply = { rules: findings, questions: [] };
      } else if (role === 'scenario') {
        reply = { title: 'Recorder maximum', objective: 'Check the exception below, at and above the boundary.' };
      } else if (role === 'boundary-cases') {
        if (input.task.scope.includes('ambiguous')) {
          reply = { questions: ['What increment is accepted in the selected workspace?'] };
        } else {
          const cases = [['below', '2'], ['equal', '3'], ['above', '4']];
          if (input.task.scope.includes('wrong value')) cases[1][1] = '5';
          reply = { boundary: { field: 'Days', threshold: '3', increment: '1', basis: 'Training workspace uses whole days.',
            citations: references }, cases: cases.map(([position, value]) => ({ position, ...sample(position, value) })) };
        }
      } else if (role === 'case-data') {
        reply = sample(input.boundaryCase.position, input.boundaryCase.value, true);
      } else if (role === 'plan') {
        reply = { steps: [{ id: 'P1', instruction: 'Read the workspace label.' },
          { id: 'P2', instruction: 'Enter {{data:Days}} and observe the result.' }], checkSteps: [{ checkId: 'C1', stepId: 'P2' }] };
      } else if (role === 'design-review') {
        if (input.boundaryCase) {
          assert.ok(input.task.scope.startsWith(`Evaluate this case only: Days = ${input.boundaryCase.value}`));
          assert.equal(input.task.confirmedStudyScope, scope);
          assert.equal(input.scenario.objective, input.task.scope);
          assert.match(messages[0].content, /do not count sibling coverage as a requirement or a defect here/i);
        }
        const unsafe = input.testCase.steps.some(({ instruction }) => instruction.includes('Enter 99'));
        reply = unsafe ? { verdict: 'revise', findings: [{ issue: 'The instruction changes the frozen input.', severity: 'blocking', checkId: 'C1' }],
          summary: 'The planned value differs from the case.' } :
          { verdict: 'proceed', findings: [], summary: 'Applicable sources and observable case.' };
      }
      return { text: JSON.stringify(reply), receipt: { role, sessionId, provider: 'offline-cases-fixture', usageStatus: 'verified',
        usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } } };
    },
  } });
  const ok = (data) => ({ status: 'ok', data, calls: [] });
  engine.execute = async ({ design, artifactDir, authorization }) => {
    assert.equal(authorization.designDigest, design.digest);
    await mkdir(join(artifactDir, 'browser'), { recursive: true });
    await writeFile(join(artifactDir, artifact.path), evidence);
    return ok({ terminal: 'complete', artifacts: [artifact], observations: [], actions: [],
      checks: [{ checkId: 'C1', observed: evidence.toString(), status: 'observed', evidenceIds: [artifact.id] }],
    });
  };
  engine.reviewExecution = async ({ execution }) => {
    assert.deepEqual(execution.artifacts, [artifact]);
    return ok({ verdict: 'fail', summary: 'The observed result differed.',
      checks: [{ checkId: 'C1', verdict: 'fail', reason: 'Unexpected visible wording.', evidenceIds: [artifact.id] }] });
  };
  return { engine, requests };
}

async function start(directory, engine) {
  const seed = createServer();
  seed.listen(0, '127.0.0.1');
  await once(seed, 'listening');
  const { port } = seed.address();
  await new Promise((resolve) => seed.close(resolve));
  const origin = `http://127.0.0.1:${port}`;
  const siteTargets = new Map([[target, sitePolicy({ origin: target, startPaths: ['/'] })]]);
  const hub = await createHub({ directory, origins: [origin], password, siteTargets, engine });
  hub.server.listen(port, '127.0.0.1');
  await once(hub.server, 'listening');
  let cookie;
  async function request(path, data) {
    const headers = cookie ? { cookie } : {};
    return fetch(origin + path, data === undefined ? { headers } : {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json', origin }, body: JSON.stringify(data),
    });
  }
  async function json(path, input, status = 200) {
    const response = await request(path, input);
    if (response.headers.has('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
    const body = await response.json();
    assert.equal(response.status, status, JSON.stringify(body));
    return body;
  }
  async function idle(path) {
    for (let index = 0; index < 100; index++) {
      const run = await json(path);
      if (!run.active) return run;
      await pause(20);
    }
    assert.fail('Recorded work did not complete.');
  }
  await json('/api/login', { password });
  return { origin, json, idle, request, close: hub.shutdown };
}

async function study(hub, base, question) {
  const run = await hub.json(base + '/runs', {}, 201);
  const path = base + '/runs/' + run.id;
  await hub.json(path + '/research', { question, allowModel: true }, 202);
  const { research: [turn] } = await hub.idle(path);
  return { path, turn, sourceIds: turn.sources.map(({ id }) => id) };
}

const scope = 'Check Recorder for training-workbench below, exactly at and above the applicable maximum in three cases using synthetic data.';
const approval = { allowModel: true, confirm: true };
const execute = { ...approval, allowWrites: false, url: target + '/', allowedActions: ['click'], purpose: 'Authorized synthetic display' };

test('calculates exact decimal neighbors without assuming a zero-based step grid', () => {
  const reference = { id: 'S1', locator: { startLine: 1, endLine: 1 },
    quote: 'Values use whole units above 1.50. The threshold is 3.50.' };
  const sources = new Map([['S1', { ...reference, text: reference.quote }]]);
  const boundary = boundaryData({
    field: 'Amount', threshold: '3.50', increment: '1', basis: reference.quote, citations: [reference],
  }, sources);
  assert.deepEqual(boundary.cases.map(({ value }) => value), ['2.50', '3.50', '4.50']);
  assert.throws(() => boundaryData({ ...boundary, increment: '-1' }, sources), /positive/);
});

test('keeps source decisions scoped and creates independently reviewed cases and immutable targeted revisions', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'p3-cases-'));
  const { engine, requests } = fixture();
  let hub = await start(directory, engine);
  t.after(async () => { await hub.close(); await rm(directory, { recursive: true, force: true }); });
  const project = await hub.json('/api/projects', { name: 'Cases offline fixture' }, 201);
  const base = '/api/projects/' + project.id;
  const initial = await hub.json(base + '/sources', { files });
  const snapshot = initial.project.snapshots[0];
  const noAnswer = await study(hub, base, 'What is the Recorder handover fee?');
  assert.deepEqual(noAnswer.turn.result.data.questions, ['What is the handover fee?']);
  await hub.json(noAnswer.path + '/design', { ...approval, scope, turnId: noAnswer.turn.id, sourceIds: noAnswer.sourceIds }, 409);
  const badQuote = await study(hub, base, 'Recorder bad quote maximum');
  assert.equal(badQuote.turn.result.status, 'failed');
  assert.equal(badQuote.turn.result.calls.length, 2);

  const { path, turn, sourceIds } = await study(hub, base, 'Recorder maximum whole days workspace');
  assert.equal(turn.result.data.conflicts[0].citations.length, 2);
  const draft = { ...approval, scope, turnId: turn.id, sourceIds, coverage: 'boundary' };
  await hub.json(path + '/design', draft, 409);
  const oneTime = await hub.json(path + '/decisions', { ...draft, question: 'Which maximum?',
    answer: 'The Training notice applies in training-workbench.', reuse: 'study' }, 201);
  const repeatable = await hub.json(path + '/decisions', { ...draft, question: 'Does orientation still apply?',
    answer: 'Yes, in the Training workspace.', reuse: 'project' }, 201);
  const other = await study(hub, base, 'Recorder maximum whole days workspace');
  assert.deepEqual((await hub.json(other.path)).decisionOptions.map(({ id }) => id), [repeatable.id]);
  await hub.json(other.path + '/research', { question: 'Can I use the one-time decision?', allowModel: true, decisionIds: [oneTime.id] }, 409);
  await hub.json(other.path + '/research', { question: 'Use selected decision for the Recorder workspace.', allowModel: true,
    decisionIds: [repeatable.id] }, 202);
  let followup = (await hub.idle(other.path)).research.at(-1);
  assert.equal(followup.result.data.conflicts, undefined);
  assert.equal(requests.at(-1).input.decisions[0].id, repeatable.id);
  assert.deepEqual(requests.at(-1).input.history.map(({ question }) => question), [other.turn.question]);

  const before = requests.length;
  await hub.json(path + '/design', { ...draft, decisionIds: [oneTime.id] }, 202);
  const parent = await hub.idle(path);
  assert.equal(parent.caseIds.length, 3);
  assert.match(parent.boundaryDesign.result.data.scenario.objective, /below, at and above/);
  const memberPaths = parent.caseIds.map((id) => base + '/runs/' + id);
  const [below, equal, above] = await Promise.all(memberPaths.map(hub.idle));
  assert.deepEqual([below, equal, above].map(({ design }) => design.result.data.testCase.testData[0].value), ['2', '3', '4']);
  assert.deepEqual([below, equal, above].map(({ designReview }) => designReview.result.data.verdict), ['proceed', 'proceed', 'proceed']);
  const designRequests = requests.slice(before);
  const stages = designRequests.map(({ role }) => role);
  assert.equal(stages.length, 9);
  assert.equal(stages.filter(role => role === 'source-knowledge').length, 1);
  assert.equal(stages.filter(role => role === 'scenario').length, 1);
  const plans = designRequests.filter(({ role }) => role === 'plan');
  assert.deepEqual(plans.map(({ input }) => input.boundaryCase.value).sort(), ['2', '3', '4']);
  assert.ok(plans.every(({ prompt }) => prompt.includes('one assigned boundaryCase position and literal value')));
  assert.ok(designRequests.filter(({ role }) => ['source-knowledge', 'scenario', 'boundary-cases'].includes(role))
    .every(({ prompt }) => !prompt.includes('one assigned boundaryCase position and literal value')));
  const reviews = designRequests.filter(({ role }) => role === 'design-review');
  assert.equal(new Set(reviews.map(({ sessionId }) => sessionId)).size, 3);
  assert.deepEqual(reviews.map(({ input }) => input.boundaryCase.position).sort(), ['above', 'below', 'equal']);
  assert.ok(reviews.every(({ input }) => input.sources.length === 2 && input.decisions[0].id === oneTime.id));

  await hub.json(memberPaths[1] + '/execute', { ...execute, confirm: false }, 400);
  await hub.json(memberPaths[1] + '/execute', execute, 202);
  const executed = await hub.idle(memberPaths[1]);
  assert.equal(executed.executionReview.result.data.verdict, 'fail');
  assert.equal(executed.integrity[artifact.id], 'verified');
  const oldCheck = executed.design.result.data.testCase.checks[0];
  const oldStudy = await hub.json(path);
  const oldSiblings = [await hub.json(memberPaths[0]), await hub.json(memberPaths[2])];

  const instruction = 'Observe the test workspace label before continuing.';
  const change = { ...approval, kind: 'step', stepId: 'P1', instruction, change: 'Clarify existing navigation step.' };
  const countBeforeRevision = requests.length;
  const revision = await hub.json(memberPaths[1] + '/revisions', change, 201);
  assert.equal((await hub.json(memberPaths[1] + '/revisions', change, 201)).id, revision.id);
  const revisedPath = base + '/runs/' + revision.id;
  const revised = await hub.idle(revisedPath);
  assert.deepEqual(requests.slice(countBeforeRevision).map(({ role }) => role), ['design-review']);
  assert.equal(requests.at(-1).input.boundaryCase.value, '3');
  assert.deepEqual(revised.design.result.data.scenario, executed.design.result.data.scenario);
  assert.equal(revised.design.result.data.testCase.steps[0].instruction, instruction);
  assert.deepEqual(revised.design.result.data.testCase.steps[1], executed.design.result.data.testCase.steps[1]);
  assert.deepEqual(revised.design.result.data.testCase.testData, executed.design.result.data.testCase.testData);
  assert.deepEqual(revised.design.result.data.testCase.checks[0], oldCheck);
  assert.deepEqual(revised.confirmation.sources, executed.confirmation.sources);
  assert.equal(revised.design.result.data.sourceInputDigest, executed.design.result.data.sourceInputDigest);
  assert.deepEqual([await hub.json(memberPaths[0]), await hub.json(memberPaths[2])], oldSiblings);
  assert.deepEqual(await hub.json(path), oldStudy);

  const wrong = await hub.json(revisedPath + '/revisions', { ...change, instruction: 'Enter 99 days.' }, 201);
  const wrongPath = base + '/runs/' + wrong.id;
  assert.equal((await hub.idle(wrongPath)).designReview.result.data.verdict, 'revise');
  await hub.json(wrongPath + '/execute', execute, 409);
  const changed = await hub.json(revisedPath + '/revisions', { ...approval, kind: 'expectation', scope,
    change: 'Check amended expected wording against the existing originals.' }, 201);
  const revalidated = await hub.idle(base + '/runs/' + changed.id);
  assert.notEqual(revalidated.design.result.data.testCase.checks[0].expected, oldCheck.expected);
  assert.equal(revalidated.designReview.result.data.verdict, 'proceed');

  const badDigestSource = revised.confirmation.sources[0];
  const corruptPath = join(directory, 'projects', project.id, 'originals', badDigestSource.sha256);
  await writeFile(corruptPath, 'tampered');
  const beforeCorrupt = requests.length;
  const broken = await hub.json(revisedPath + '/revisions', { ...change, instruction: 'Read the current workspace label carefully.' }, 201);
  assert.equal((await hub.idle(base + '/runs/' + broken.id)).designReview.result.error.code, 'source_unavailable');
  assert.equal(requests.length, beforeCorrupt);
  await writeFile(corruptPath, badDigestSource.text);

  await hub.json(path + '/decisions/' + oneTime.id, { ...approval, reason: 'Reassess exception applicability.' });
  await hub.json(revisedPath + '/execute', execute, 409);
  await hub.json(revisedPath + '/revisions', change, 409);
  await hub.json(other.path + '/decisions/' + repeatable.id, { ...approval, reason: 'Withdraw QA authority.' });
  await hub.json(other.path + '/design', { ...approval, scope, turnId: followup.id,
    sourceIds: followup.sources.map(({ id }) => id) }, 409);
  await hub.json(other.path + '/research', { question: 'Research Recorder maximum again in this workspace.', allowModel: true }, 202);
  followup = (await hub.idle(other.path)).research.at(-1);
  assert.ok(!requests.at(-1).input.history.some(({ answer }) => answer.includes('selected decision')));
  assert.equal(requests.at(-1).input.decisions, undefined);
  assert.ok(followup.result.data.conflicts?.length);

  const oldVersion = await hub.json(base + '/sources', {
    files: [{ ...files[1], base64: Buffer.from(notice + '\nNew synthetic edition.').toString('base64') }],
  });
  assert.notEqual(oldVersion.project.snapshots.at(-1).id, snapshot.id);
  const newer = await study(hub, base, 'Recorder maximum whole days workspace');
  assert.deepEqual((await hub.json(newer.path)).decisionOptions, []);
  await hub.close();
  hub = await start(directory, createEngine());
  const opened = await hub.json(base + '/cases?q=Recorder%20equal');
  assert.ok(opened.cases.some(({ id, successors }) => id === equal.id && successors.includes(revision.id)));
  const historic = await hub.json(memberPaths[1]);
  assert.deepEqual(historic.design, executed.design);
  assert.deepEqual(historic.execution, executed.execution);
  assert.deepEqual(historic.executionReview, executed.executionReview);
  assert.equal(await (await hub.request(memberPaths[1] + '/artifacts/' + artifact.id)).text(), evidence.toString());
});

test('holds ungrounded boundary plans and wrong values before creating or reviewing any cases', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'p3-cases-blocked-'));
  const { engine, requests } = fixture();
  const hub = await start(directory, engine);
  t.after(async () => { await hub.close(); await rm(directory, { recursive: true, force: true }); });
  const project = await hub.json('/api/projects', { name: 'Blocked boundary fixture' }, 201);
  const base = '/api/projects/' + project.id;
  await hub.json(base + '/sources', { files });
  for (const [note, expectedCode] of [['ambiguous', 'unresolved_boundary'], ['wrong value', 'contract_mismatch']]) {
    const { path, turn, sourceIds } = await study(hub, base, 'Recorder maximum whole days workspace');
    const decision = await hub.json(path + '/decisions', { ...approval, turnId: turn.id, sourceIds,
      question: 'Which maximum?', answer: 'Apply the explicit exception.', reuse: 'study', scope }, 201);
    const before = requests.length;
    await hub.json(path + '/design', { ...approval, turnId: turn.id, sourceIds,
      coverage: 'boundary', decisionIds: [decision.id], scope: `${scope} ${note}` }, 202);
    const run = await hub.idle(path);
    assert.equal(run.boundaryDesign.result.error.code, expectedCode);
    assert.equal(run.caseIds, undefined);
    assert.equal(requests.slice(before).some(({ role }) => role === 'design-review' || role === 'plan'), false);
    if (note === 'ambiguous') {
      const count = requests.length;
      const branch = await hub.json(path + '/continue-study', {}, 201);
      const branchPath = base + '/runs/' + branch.id;
      const continued = await hub.json(branchPath);
      assert.equal(continued.previousStudyId, run.id);
      assert.equal(continued.confirmation, null);
      assert.ok(continued.research.every((turn) => turn.inherited));
      assert.deepEqual(await hub.json(path), run);
      assert.deepEqual(continued.decisionOptions.map(({ id }) => id), [decision.id]);
      assert.equal(requests.length, count);
    }
  }
  assert.deepEqual((await hub.json(base + '/cases')).cases, []);
});

test('shutdown closes a browser-style preconnection and preserves in-flight request receipts', { timeout: 30_000 }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'p3-hub-preconnect-'));
  const { engine } = fixture();
  let entered;
  const dispatch = new Promise((resolve) => { entered = resolve; });
  engine.research = async ({ signal }) => {
    entered();
    if (!signal.aborted) await once(signal, 'abort');
    return { status: 'failed', data: null, calls: [{ provider: 'offline-fixture', status: 'cancelled' }] };
  };
  let hub = await start(directory, engine);
  t.after(async () => { await hub.close(); await rm(directory, { recursive: true, force: true }); });
  const project = await hub.json('/api/projects', { name: 'Shutdown fixture' }, 201);
  const base = '/api/projects/' + project.id;
  await hub.json(base + '/sources', { files });
  const run = await hub.json(base + '/runs', {}, 201);
  const path = base + '/runs/' + run.id;
  await hub.json(path + '/research', { question: 'Recorder maximum', allowModel: true }, 202);
  await dispatch;
  const socket = createConnection(Number(new URL(hub.origin).port), '127.0.0.1');
  t.after(() => socket.destroy());
  await once(socket, 'connect');
  const disconnected = new Promise((resolve, reject) => {
    socket.once('error', (error) => {
      if (error.code !== 'ECONNRESET') reject(error);
    });
    socket.once('close', resolve);
  });
  await Promise.all([hub.close(), disconnected]);
  hub = await start(directory, createEngine());
  const saved = await hub.json(path);
  assert.equal(saved.active, null);
  assert.equal(saved.research[0].result.calls[0].status, 'cancelled');
});

test('normal Hub pages create, search and revise cases and reopen a verified difference', {
  skip: !process.env.QA_P3_PLAYWRIGHT && 'Set QA_P3_PLAYWRIGHT to the installed Playwright module path.',
}, async (t) => {
  const require = createRequire(import.meta.url);
  const { chromium } = require(process.env.QA_P3_PLAYWRIGHT);
  const browser = await chromium.launch({
    executablePath: process.env.QA_P3_CHROME || undefined,
  });
  const directory = await mkdtemp(join(tmpdir(), 'p3-cases-ui-'));
  const { engine } = fixture();
  let hub = await start(directory, engine);
  t.after(async () => { await browser.close(); await hub.close(); await rm(directory, { recursive: true, force: true }); });
  const project = await hub.json('/api/projects', { name: 'Workshop boundary' }, 201);
  const base = '/api/projects/' + project.id;
  await hub.json(base + '/sources', { files });
  const errors = [];
  async function openPage() {
    const newPage = await browser.newPage({ viewport: { width: 1180, height: 850 } });
    newPage.setDefaultTimeout(12_000);
    newPage.on('pageerror', (error) => errors.push(error.message));
    return newPage;
  }
  const page = await openPage();
  const mark = async (name) => {
    if (process.env.QA_P3_UI_EVIDENCE) await page.screenshot({ path: join(process.env.QA_P3_UI_EVIDENCE, name + '.png'), fullPage: true });
  };
  async function login() {
    await page.goto(hub.origin + '/#/projects/' + project.id);
    await page.getByLabel('Operator password').fill(password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.getByRole('heading', { name: 'Workshop boundary' }).waitFor();
  }
  const fill = (container, name, value) => container.locator(`[name=${name}]`).fill(value);
  async function checkAll(container, name) {
    for (const box of await container.locator(`input[name=${name}]`).all()) await box.check();
  }
  await login();
  await page.getByRole('button', { name: 'Start new research' }).click();
  await page.getByLabel('Business question', { exact: true }).fill('Recorder maximum whole days workspace');
  await page.locator('input[name=allowModel]').check();
  await page.getByRole('button', { name: 'Research question' }).click();
  await page.getByRole('heading', { name: 'Conflicting sources' }).waitFor();
  await page.getByText('Record a business decision', { exact: true }).click();
  const decisionForm = page.locator('form').filter({ has: page.getByRole('button', { name: 'Save decision' }) });
  await fill(decisionForm, 'answer', 'The Training notice governs this case.');
  await fill(decisionForm, 'scope', 'Training workspace only');
  await checkAll(decisionForm, 'sources');
  await checkAll(decisionForm, 'confirm');
  await decisionForm.getByRole('button', { name: 'Save decision' }).click();
  await page.getByText('The Training notice governs this case.', { exact: true }).waitFor();
  await mark('01-decision');

  const designForm = page.locator('form').filter({ has: page.getByRole('button', { name: 'Confirm and generate cases' }) });
  await fill(designForm, 'scope', scope);
  await designForm.locator('[name=coverage]').selectOption('boundary');
  await checkAll(designForm, 'decisions');
  await checkAll(designForm, 'sources');
  await checkAll(designForm, 'confirm');
  await designForm.getByRole('button', { name: 'Confirm and generate cases' }).click();
  await page.getByRole('heading', { name: 'Threshold comparison' }).waitFor();
  await page.getByText(/Ready to run/).nth(2).waitFor();
  await mark('02-three-cases');
  await page.getByRole('link', { name: /At threshold.*Recorder equal 3/ }).click();
  await page.getByRole('heading', { name: 'Recorder equal 3', exact: true }).first().waitFor();
  const original = page.url().split('#')[1];
  const authorization = page.locator('form').filter({ has: page.getByRole('button', { name: 'Authorize and run' }) });
  await fill(authorization, 'purpose', 'Just read the authorized output.');
  await authorization.locator('[name=actions][value=click]').check();
  await checkAll(authorization, 'confirm');
  await checkAll(authorization, 'allowModel');
  await authorization.getByRole('button', { name: 'Authorize and run' }).click();
  await page.getByText('The observed result differed.', { exact: true }).waitFor();
  await mark('03-observed-difference');

  await page.getByText('Edit one step', { exact: true }).click();
  const revisionForm = page.locator('form').filter({ has: page.getByRole('button', { name: 'Save new version and review independently' }) });
  await fill(revisionForm, 'instruction', 'Start by observing the visible workspace label.');
  await fill(revisionForm, 'change', 'Clarify the order of the first observation.');
  await checkAll(revisionForm, 'confirm');
  await revisionForm.getByRole('button', { name: 'Save new version and review independently' }).click();
  await page.getByRole('link', { name: 'Open original design and review' }).waitFor();
  await page.getByRole('heading', { name: 'Ready to run', exact: true }).waitFor();
  await page.getByText('Preconditions, test data and steps', { exact: true }).click();
  await page.locator('li').getByText('Start by observing the visible workspace label.', { exact: true }).waitFor();
  await mark('04-step-revision');

  await hub.close();
  hub = await start(directory, createEngine());
  await login();
  await page.getByRole('link', { name: 'Case library' }).click();
  await page.getByRole('searchbox').fill('Recorder equal');
  const searchReply = page.waitForResponse((response) => response.url().includes('/cases?q=Recorder%20equal'));
  await page.getByRole('button', { name: 'Search cases' }).click();
  const returned = (await (await searchReply).json()).cases;
  assert.ok(returned.length > 0 && returned.every(({ title }) => title.includes('Recorder equal')));
  await page.getByRole('link', { name: 'Open revision' }).waitFor();
  await page.getByRole('link', { name: /Recorder above/ }).waitFor({ state: 'hidden' });
  await mark('05-case-library-reopened');
  await page.goto(hub.origin + '/#' + original);
  await page.getByText('The observed result differed.', { exact: true }).waitFor();
  assert.deepEqual(errors, []);
});

test('continued boundary study can save and use a new study-only decision', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'p3-audit-continued-study-'));
  const { engine, requests } = fixture();
  const hub = await start(directory, engine);
  t.after(async () => { await hub.close(); await rm(directory, { recursive: true, force: true }); });
  const project = await hub.json('/api/projects', { name: 'Independent continued study' }, 201);
  const base = '/api/projects/' + project.id;
  await hub.json(base + '/sources', { files });
  const { path, turn, sourceIds } = await study(hub, base, 'Recorder maximum whole days workspace');
  const initial = await hub.json(path + '/decisions', { ...approval, turnId: turn.id, sourceIds,
    question: 'Which maximum?', answer: 'Use the Training exception.', reuse: 'study', scope }, 201);
  await hub.json(path + '/design', { ...approval, turnId: turn.id, sourceIds,
    coverage: 'boundary', decisionIds: [initial.id], scope: scope + ' ambiguous' }, 202);
  assert.equal((await hub.idle(path)).boundaryDesign.result.error.code, 'unresolved_boundary');

  const branch = await hub.json(path + '/continue-study', {}, 201);
  const continuation = base + '/runs/' + branch.id;
  const added = await hub.json(continuation + '/decisions', { ...approval, turnId: turn.id, sourceIds,
    question: 'Which increment?', answer: 'Apply one whole day.', reuse: 'study', scope }, 201);
  const run = await hub.json(continuation);
  const listed = run.decisionOptions.some(({ id }) => id === added.id);
  const research = await hub.request(continuation + '/research', { allowModel: true,
    question: 'Recheck with the confirmed increment.', decisionIds: [initial.id, added.id] });
  assert.equal(listed, true, 'The current study must be able to select its newly saved decision.');
  assert.equal(research.status, 202);
  assert.equal((await hub.idle(continuation)).research.at(-1).result.status, 'ok');
  assert.deepEqual(requests.at(-1).input.decisions.map(({ id }) => id), [initial.id, added.id]);
  const unrelated = await study(hub, base, 'Recorder maximum whole days other study');
  assert.deepEqual((await hub.json(unrelated.path)).decisionOptions, []);
  const newTurn = (await hub.json(continuation)).research.at(-1);
  await hub.json(continuation + '/design', { ...approval, turnId: newTurn.id,
    sourceIds: newTurn.sources.map(({ id }) => id), coverage: 'boundary', decisionIds: [initial.id, added.id], scope }, 202);
  const finished = await hub.idle(continuation);
  assert.equal(finished.caseIds.length, 3);
  for (const id of finished.caseIds) {
    const sibling = await hub.idle(base + '/runs/' + id);
    assert.equal(sibling.designReview.result.data.verdict, 'proceed');
  }
});

test('retraction while one accepted model request is pending stops later boundary requests', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'p3-audit-retract-boundary-'));
  let release;
  let signalStarted;
  const started = new Promise((resolve) => { signalStarted = resolve; });
  const paused = new Promise((resolve) => { release = resolve; });
  const { engine, requests } = fixture(async ({ role }) => {
    if (role === 'source-knowledge') {
      signalStarted();
      await paused;
    }
  });
  const hub = await start(directory, engine);
  t.after(async () => { release(); await hub.close(); await rm(directory, { recursive: true, force: true }); });
  const project = await hub.json('/api/projects', { name: 'Independent retraction' }, 201);
  const base = '/api/projects/' + project.id;
  await hub.json(base + '/sources', { files });
  const { path, turn, sourceIds } = await study(hub, base, 'Recorder maximum whole days workspace');
  const decision = await hub.json(path + '/decisions', { ...approval, turnId: turn.id, sourceIds,
    question: 'Which maximum?', answer: 'Use the Training exception.', reuse: 'study', scope }, 201);
  await hub.json(path + '/design', { ...approval, turnId: turn.id, sourceIds,
    coverage: 'boundary', decisionIds: [decision.id], scope }, 202);
  await started;
  await hub.json(path + '/decisions/' + decision.id, { ...approval, reason: 'Applicability rescinded in this fixture.' });
  const afterRetraction = requests.length;
  release();
  const run = await hub.idle(path);
  const later = requests.slice(afterRetraction);
  assert.equal(run.caseIds, undefined, 'Withdrawal must stop creation of dependent cases.');
  assert.equal(later.length, 0, 'Withdrawal must prevent additional model calls in the dependent stage.');
  assert.equal(run.boundaryDesign.result.error.code, 'decision_unavailable');
  assert.deepEqual(run.boundaryDesign.result.calls.map(({ role }) => role), ['source-knowledge']);
});

test('retraction while three sibling plans are pending stops all later reviews', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'p3-audit-retract-siblings-'));
  let release;
  let signalStarted;
  let count = 0;
  const started = new Promise((resolve) => { signalStarted = resolve; });
  const paused = new Promise((resolve) => { release = resolve; });
  const { engine, requests } = fixture(async ({ role }) => {
    if (role === 'plan') {
      count += 1;
      if (count === 3) signalStarted();
      await paused;
    }
  });
  const hub = await start(directory, engine);
  t.after(async () => { release(); await hub.close(); await rm(directory, { recursive: true, force: true }); });
  const project = await hub.json('/api/projects', { name: 'Independent sibling retraction' }, 201);
  const base = '/api/projects/' + project.id;
  await hub.json(base + '/sources', { files });
  const { path, turn, sourceIds } = await study(hub, base, 'Recorder maximum whole days workspace');
  const decision = await hub.json(path + '/decisions', { ...approval, turnId: turn.id, sourceIds,
    question: 'Which maximum?', answer: 'Use the Training exception.', reuse: 'study', scope }, 201);
  await hub.json(path + '/design', { ...approval, turnId: turn.id, sourceIds,
    coverage: 'boundary', decisionIds: [decision.id], scope }, 202);
  await started;
  const frozenStudy = await hub.idle(path);
  await hub.json(path + '/decisions/' + decision.id, { ...approval, reason: 'Applicability rescinded in this fixture.' });
  const afterRetraction = requests.length;
  release();
  const siblings = await Promise.all(frozenStudy.caseIds.map((id) => hub.idle(base + '/runs/' + id)));
  const reviews = siblings.map((run) => run.designReview?.result?.error?.code);
  assert.equal(requests.length, afterRetraction);
  assert.deepEqual(reviews, ['decision_unavailable', 'decision_unavailable', 'decision_unavailable']);
  for (const sibling of siblings) await hub.json(base + '/runs/' + sibling.id + '/execute', execute, 409);
});
