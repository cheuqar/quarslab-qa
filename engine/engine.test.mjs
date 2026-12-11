import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { digest, StageError } from './contracts.mjs';
import { reviewExecutionEvidence } from './execution.mjs';
import { createEngine } from './index.mjs';
import { canUseRecordReference } from '../workers/browser/policy.mjs';

const text = 'Reservations open at 9:00 a.m.';
const source = {
  id: 'S1', documentId: 'venue-rules', version: 1, title: 'Venue rules',
  text, sha256: createHash('sha256').update(text).digest('hex'), locator: { startLine: 4, endLine: 4 }
};
const citation = { id: 'S1', locator: { startLine: 4, endLine: 4 }, quote: text };
const context = {
  project: { id: 'venue' }, run: { id: 'run-1', projectId: 'venue' },
  task: { question: 'When does booking open?', scope: 'Read ordinary booking time' }, sources: [source]
};

function testModel(extra = {}) {
  const seen = [];
  const outputs = {
    research: { answer: '9:00 a.m.', findings: [{ statement: text, citations: [citation] }], questions: [] },
    'source-knowledge': { rules: [{ statement: text, citations: [citation] }], questions: [] },
    scenario: { title: 'Opening time', objective: 'Find when booking starts' },
    'case-data': {
      title: 'Observe opening time', preconditions: [], testData: [],
      checks: [{ id: 'T1', title: 'Booking opening', expected: text, citations: [citation] }]
    },
    plan: { steps: [{ id: 'P1', instruction: 'Read the displayed booking hours' }], checkSteps: [{ checkId: 'T1', stepId: 'P1' }] },
    'design-review': { verdict: 'proceed', summary: 'The source supports the check.', findings: [] },
    ...extra
  };
  return {
    seen,
    async complete(request) {
      seen.push(request);
      const output = outputs[request.role];
      assert.ok(output, request.role);
      const response = typeof output === 'function' ? output(JSON.parse(request.messages[1].content)) : output;
      return { text: JSON.stringify(response), receipt: { provider: 'test-fixture', role: request.role, sessionId: request.sessionId } };
    }
  };
}

async function accepted(engine) {
  const designed = await engine.design(context);
  assert.equal(designed.status, 'ok', JSON.stringify(designed.error));
  const design = designed.data;
  const reviewed = await engine.reviewDesign({ ...context, design });
  assert.equal(reviewed.status, 'ok', JSON.stringify(reviewed.error));
  return {
    ...context, design, designReview: reviewed.data,
    authorization: {
      runId: context.run.id, projectId: context.project.id, designDigest: design.digest,
      url: 'http://localhost:8080/reservations', allowedActions: ['click'], allowWrites: false
    }
  };
}

test('freezes literal source and expected inputs, and keeps design review independent', async () => {
  const model = testModel();
  const engine = createEngine({ model });
  const current = await accepted(engine);
  assert.equal(current.design.testCase.checks[0].citations[0].documentId, 'venue-rules');
  assert.equal(current.design.testCase.checks[0].citations[0].sha256, source.sha256);
  assert.equal(model.seen.length, 5);
  assert.equal(new Set(model.seen.map(request => request.sessionId)).size, 5);
  const mutated = structuredClone(current.design);
  mutated.testCase.checks[0].expected = 'Bookings open at 10:00 a.m.';
  const refused = await engine.reviewDesign({ ...context, design: mutated });
  assert.equal(refused.status, 'failed');
  assert.equal(refused.calls.length, 0);
  const revisedSource = { ...source, version: 2 };
  const wrongSource = await engine.reviewDesign({ ...context, design: current.design, sources: [revisedSource] });
  assert.equal(wrongSource.status, 'failed');
  assert.equal(wrongSource.calls.length, 0);
});

test('retains repair attempts and rejects a quote outside the original lines', async () => {
  const model = testModel({
    research: {
      answer: 'At noon.',
      findings: [{ statement: 'At noon.', citations: [{ ...citation, quote: 'noon' }] }],
      questions: []
    }
  });
  const result = await createEngine({ model }).research(context);
  assert.equal(result.status, 'failed');
  assert.equal(result.calls.length, 2);
  assert.equal(result.calls[0].sessionId, result.calls[1].sessionId);
  assert.equal(result.calls[1].outputError.code, 'contract_mismatch');
});

test('binds plan inputs to named case data and gives the reviewer the expanded saved plan', async () => {
  const task = { question: 'How do all bookings work?', scope: 'Check one new hold at opening with a blank note.' };
  const request = 'Preserve the previously confirmed station. Choose a new hold reference.';
  const priorTestData = [{ name: 'Station', value: 'KIOSK-4' }, { name: 'Hold reference', value: 'OLD-1' }];
  const steering = { revision: { request, priorTestData, previousCase: { title: 'Obsolete test prose' } } };
  // Keep a non-Latin value and a JavaScript replacement token literal when expanding steps.
  const testData = [
    { name: 'Station', value: 'KIOSK-4' }, { name: 'Hold reference', value: '\u65b0-$&-7' },
    { name: 'Opening time', value: '09:00' }, { name: 'Note', value: '' }
  ];
  const scenario = { title: 'Hold at opening', objective: 'Check one new reservation hold as booking opens.' };
  const instruction = 'At {{data:Opening time}}, use {{data:Station}} for {{data:Hold reference}} with note {{data:Note}}.';
  let planAttempts = 0;
  const model = testModel({
    'source-knowledge': input => {
      assert.equal(input.revisionRequest, request);
      assert.equal(input.priorTestData, undefined);
      return { rules: [{ statement: 'Bookings open in the morning.', citations: [citation] }], questions: [] };
    },
    scenario: input => {
      assert.deepEqual(input, { scope: task.scope, ruleStatements: ['Bookings open in the morning.'] });
      return scenario;
    },
    'case-data': input => {
      assert.deepEqual(input.priorTestData, priorTestData);
      assert.equal(input.revisionRequest, request);
      assert.equal(input.steering, undefined);
      assert.deepEqual(input.scenario, scenario);
      return { title: 'Place a hold', preconditions: [], testData,
        checks: [{ id: 'T1', title: 'Availability at opening', expected: text, citations: [citation] }] };
    },
    plan: input => {
      assert.deepEqual(input.designCase.testData, testData.map(({ name }) => ({ name })));
      assert.equal(input.designCase.checks[0].citations, undefined);
      planAttempts++;
      return {
        steps: [{ id: 'P1', instruction: planAttempts === 1 ? 'Enter {{data:Old token}}.' : instruction }],
        checkSteps: [{ checkId: 'T1', stepId: 'P1' }]
      };
    },
    'design-review': input => {
      assert.deepEqual(input.priorTestData, priorTestData);
      assert.deepEqual(input.testCase.testData, testData);
      assert.equal(input.testCase.steps[0].instruction, 'At "09:00", use "KIOSK-4" for "\u65b0-$&-7" with note "".');
      assert.equal(input.testCase.checks[0].expected, text);
      assert.equal(input.testCase.checks[0].citations[0].quote, text);
      return { verdict: 'proceed', findings: [{ severity: 'advisory', issue: 'The title could be more specific.' }],
        summary: 'The case and source are consistent.' };
    }
  });
  const engine = createEngine({ model });
  const reviewedContext = { ...context, task, steering };
  const designed = await engine.design(reviewedContext);
  assert.equal(designed.status, 'ok', JSON.stringify(designed.error));
  assert.equal(planAttempts, 2);
  assert.match(designed.calls.at(-2).outputError.message, /unknown test data/);
  const reviewed = await engine.reviewDesign({ ...reviewedContext, design: designed.data });
  assert.equal(reviewed.status, 'ok', JSON.stringify(reviewed.error));
  assert.equal(reviewed.data.verdict, 'proceed');
  assert.ok(designed.calls.every(call => call.sessionId !== reviewed.calls[0].sessionId));
  assert.ok(model.seen.every(call => !call.messages[1].content.includes('Obsolete test prose')));
});

test('recognizes localized record references and excludes credential labels', () => {
  const value = 'LOAN-123';
  const traditionalChineseNumber = '\u7de8\u865f';
  const japaneseNumber = '\u756a\u53f7';
  const verification = '\u9a57\u8b49';
  assert.equal(canUseRecordReference({ label: traditionalChineseNumber, value }), true);
  assert.equal(canUseRecordReference({ label: japaneseNumber, value }), true);
  assert.equal(canUseRecordReference({ label: verification + traditionalChineseNumber, value }), false);
});

test('preserves a case-data clarification without retrying or planning invented inputs', async () => {
  const unresolved = ['What exact station identifier should be retained for this revision?'];
  const model = testModel({ 'case-data': { questions: unresolved } });
  const engine = createEngine({ model });
  const result = await engine.design({ ...context, steering: { revision: { request: 'Keep the same station.' } } });
  assert.equal(result.status, 'blocked');
  assert.equal(result.error.code, 'unresolved_test_data');
  assert.deepEqual(result.data.caseDataQuestions, unresolved);
  assert.equal(result.data.digest, undefined);
  assert.deepEqual(model.seen.map(call => call.role), ['source-knowledge', 'scenario', 'case-data']);
});

test('retains completed design stages when a later output fails its contract', async () => {
  const model = testModel({ plan: { steps: [], checkSteps: [] } });
  const result = await createEngine({ model }).design(context);
  assert.equal(result.status, 'failed');
  assert.equal(result.data.partial, true);
  assert.equal(result.data.caseData.checks[0].expected, text);
  assert.equal(result.data.digest, undefined);
  assert.match(result.calls.at(-1).promptSha256, /^[a-f0-9]{64}$/);
});

test('result reviewer reads original evidence and never adopts the operator narrative', async t => {
  const artifactDir = await mkdtemp(join(tmpdir(), 'astra-engine-'));
  t.after(() => rm(artifactDir, { force: true, recursive: true }));
  await mkdir(join(artifactDir, 'browser'));
  const snapshot = {
    url: 'http://localhost:8080/reservations', title: 'Reservations',
    text: 'Open at 10:00 a.m.', controls: []
  };
  const bytes = JSON.stringify(snapshot);
  const evidence = {
    id: 'one', mime: 'application/json', path: 'browser/one.json',
    sha256: createHash('sha256').update(bytes).digest('hex')
  };
  await writeFile(join(artifactDir, evidence.path), bytes);
  const model = testModel({
    'browser-execution': () => ({
      done: true,
      checks: [{ checkId: 'T1', status: 'observed', observed: 'Opened at 9:00 a.m.', evidenceIds: ['one'] }]
    }),
    'execution-review': ({ reviewData }) => {
      const hasEvidence = reviewData.observations.some(({ text }) => text === 'Open at 10:00 a.m.');
      return {
        summary: hasEvidence ? 'The published time differs.' : 'Evidence is missing.',
        checks: [{
          checkId: 'T1', verdict: hasEvidence ? 'fail' : 'inconclusive',
          reason: hasEvidence ? 'The screen showed 10:00 and requirement was 9:00.' : 'No evidence',
          evidenceIds: hasEvidence ? ['one'] : [],
          ...(hasEvidence ? {
            observation: { id: 'one', quote: 'Open at 10:00 a.m.' },
            conditions: { status: 'confirmed', reason: 'The plan measures published hours directly.', data: [] }
          } : {})
        }]
      };
    }
  });
  const browser = {
    async open() {
      return {
        observe: async () => ({ ...snapshot, evidence }),
        close: async () => ({ status: 'closed', artifacts: [evidence] })
      };
    }
  };
  const engine = createEngine({ model, browser });
  const current = await accepted(engine);
  const executed = await engine.execute({ ...current, artifactDir });
  assert.equal(executed.status, 'ok', JSON.stringify(executed.error));
  assert.equal(executed.data.checks[0].observed, 'Opened at 9:00 a.m.');
  const input = { ...current, artifactDir, execution: executed.data };
  const review = await engine.reviewExecution(input);
  assert.equal(review.status, 'ok', JSON.stringify(review.error));
  assert.equal(review.data.verdict, 'fail');
  assert.notEqual(review.calls[0].sessionId, executed.calls[0].sessionId);
  await writeFile(join(artifactDir, evidence.path), JSON.stringify({ ...snapshot, text }));
  const tampered = await engine.reviewExecution(input);
  assert.equal(tampered.data.verdict, 'inconclusive');
});

test('an independent design review cannot allow a browser-only storage absence claim', async () => {
  const engine = createEngine({ model: testModel({ 'case-data': {
    title: 'Record storage', preconditions: [], testData: [],
    checks: [{ id: 'T1', title: 'Record absence', expected: 'No record was stored.', evidenceScope: 'record_absence', citations: [citation] }],
  } }) });
  const current = await accepted(engine);
  assert.equal(current.design.testCase.checks[0].evidenceScope, 'record_absence');
  assert.equal(current.designReview.verdict, 'revise');
  assert.equal(current.designReview.findings[0].kind, 'unproven_expectation');
});

test('pre-submit form evidence and visible rejection have distinct proof requirements', async t => {
  const artifactDir = await mkdtemp(join(tmpdir(), 'astra-proof-scope-'));
  t.after(() => rm(artifactDir, { recursive: true, force: true }));
  await mkdir(join(artifactDir, 'browser'));
  const url = 'http://localhost:8080/expenses';
  const artifacts = [];
  const observations = [];
  for (const [index, date, message] of [[1, '', 'Expense form'], [2, '2026-12-10', 'Expense form'], [3, '2026-12-10', 'Explanation required']]) {
    const id = `observation-${index}`;
    const bytes = JSON.stringify({ url, text: message, controls: [
      { ref: `${id}:1`, name: 'Reference', role: 'textbox', value: 'TEST-ONLY' },
      { ref: `${id}:2`, name: 'Date', role: 'textbox', value: date },
      { ref: `${id}:3`, name: 'Save', role: 'button' },
    ] });
    const evidence = { id, mime: 'application/json', path: `browser/${id}.json`, sha256: digestForBytes(bytes) };
    await writeFile(join(artifactDir, evidence.path), bytes);
    artifacts.push(evidence);
    observations.push({ id, sequence: index, evidence });
  }
  const checks = [['A', 'pre_submit_form'], ['B', 'browser_observation'], ['C', 'record_absence'], ['D', undefined]]
    .map(([id, evidenceScope]) => ({ id, ...(evidenceScope ? { evidenceScope } : {}) }));
  const design = { runId: context.run.id, projectId: context.project.id,
    testCase: { preconditions: [], testData: [{ name: 'reference', value: 'TEST-ONLY' }], checks } };
  design.digest = digest(design);
  const write = { url, rendered: true, httpStatus: 422 };
  const execution = { runId: context.run.id, projectId: context.project.id, designDigest: design.digest,
    artifacts, observations, checks: [], terminal: 'complete', closure: { status: 'closed' }, actions: [
      { status: 'performed', action: { type: 'fill', target: 'observation-1:2' },
        beforeEvidenceId: 'observation-1', afterEvidenceId: 'observation-2' },
      { status: 'performed', write, action: { type: 'click', target: 'observation-2:3' },
        beforeEvidenceId: 'observation-2', afterEvidenceId: 'observation-3' },
    ] };
  const designReview = { designDigest: design.digest,
    findings: [{ checkId: 'D', severity: 'advisory', issue: 'The result needs separate storage evidence.' }] };
  const runReview = badBindings => reviewExecutionEvidence({ ...context, design, designReview, execution, artifactDir },
    async (_role, { reviewData, correction }, validate) => {
      const handle = snapshot => reviewData.inputs.find(input => input.snapshot === snapshot).handle;
      assert.deepEqual(reviewData.submissions, [{ before: 'S2', response: 'S3' }]);
      const ids = correction?.map(({ checkId }) => checkId) ?? checks.map(({ id }) => id);
      const proposals = ids.map(checkId => {
        const snapshot = checkId === 'A' && !badBindings ? 'S2' : 'S3';
        return { checkId, verdict: 'pass', reason: 'The proposed observation supports the check.', evidenceIds: [snapshot],
          observation: { snapshot, quote: snapshot === 'S2' ? 'TEST-ONLY' : 'Explanation required' },
          conditions: { status: 'confirmed', reason: 'The original input is present.',
            data: [{ name: 'reference', handle: handle(badBindings ? 'S3' : 'S2') }] } };
      });
      return validate({ summary: 'Observed', checks: proposals });
    });
  const result = await runReview(false);
  assert.deepEqual(result.checks.map(({ verdict }) => verdict), ['pass', 'pass', 'inconclusive', 'inconclusive']);
  assert.ok(result.checks[0].evidenceIds.includes('observation-3'));
  assert.deepEqual(result.issues.map(({ code }) => code), ['unproven_expectation', 'unproven_legacy_response_expectation']);
  const bad = await runReview(true);
  assert.deepEqual(bad.issues.map(({ code }) => code), ['unproven_expectation', 'unproven_legacy_response_expectation',
    'pre_submit_form_not_established', 'input_requires_trigger_snapshot']);
  assert.equal(bad.verdict, 'inconclusive');
});

function digestForBytes(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

test('review binds an existing record through verified read-only navigation and exact visible roles', async t => {
  const artifactDir = await mkdtemp(join(tmpdir(), 'qa-navigation-evidence-'));
  t.after(() => rm(artifactDir, { recursive: true, force: true }));
  await mkdir(join(artifactDir, 'browser'));
  const origin = 'http://127.0.0.1:8888';
  const index = origin + '/list';
  const record = origin + '/record';
  const letter = origin + '/letter';
  const plan = { preconditions: ['Identify the record without entering any data.'],
    testData: [{ name: 'recordReference', value: 'R-4' }, { name: 'accountOwner', value: 'Sample A' },
      { name: 'recordContact', value: 'Sample A' }],
    checks: [{ id: 'notice', evidenceScope: 'browser_observation' }] };
  const authorization = { url: index, allowedActions: ['click'], allowWrites: false,
    sitePolicy: { origin, readPaths: ['/list', '/record', '/letter'], readSubtrees: [] } };
  const design = { runId: context.run.id, projectId: context.project.id, testCase: plan };
  design.digest = digest(design);
  const artifacts = [];
  const observations = [];
  async function artifact(id, bytes, mime = 'application/json') {
    const item = { id, path: `browser/${id}.json`, sha256: digestForBytes(bytes), mime };
    await writeFile(join(artifactDir, item.path), bytes);
    artifacts.push(item);
    return item;
  }
  for (const [indexNumber, [id, url, screenshot]] of [
    ['one', index, { text: 'Records', controls: [{ name: 'R-4', role: 'link', ref: 'one:1' }] }],
    ['two', record, { text: 'Owner and contact', controls: [{ name: 'Notice', role: 'link', ref: 'two:1' }],
      recordFields: [{ label: 'Account owner', value: 'Sample B' }, { label: 'Record contact', value: 'Sample A' }] }],
    ['three', letter, { text: 'Signed in as Sample B\nNotice recipient\nSample B', controls: [],
      recordFields: [{ label: 'Notice recipient', value: 'Sample B' }] }],
  ].entries()) {
    const evidence = await artifact(id, JSON.stringify({ url, ...screenshot }));
    observations.push({ id, sequence: indexNumber + 1, evidence });
  }
  const events = [
    { kind: 'open', runId: context.run.id, url: index, allowWrites: false },
    { kind: 'observation', evidenceId: 'one' },
    { kind: 'action', type: 'click', target: 'one:1', status: 'performed' },
    { kind: 'observation', evidenceId: 'two' },
    { kind: 'action', type: 'click', target: 'two:1', status: 'performed' },
    { kind: 'observation', evidenceId: 'three' },
  ];
  const journal = await artifact('execution-events', events.map((event, index) =>
    JSON.stringify({ sequence: index + 1, ...event })).join('\n'), 'text/plain');
  const actions = [['one', 'two', 3], ['two', 'three', 5]].map(([before, after, workerSequence]) => ({
    beforeEvidenceId: before, afterEvidenceId: after, workerSequence, status: 'performed',
    action: { type: 'click', target: `${before}:1` },
  }));
  const execution = { runId: context.run.id, projectId: context.project.id, designDigest: design.digest,
    authorizationDigest: digest(authorization), artifacts, observations, actions, checks: [],
    terminal: 'complete', closure: { status: 'closed' } };
  const linked = { name: 'recordReference', snapshot: 'S1', source: 'selected_link' };
  const contact = { name: 'recordContact', snapshot: 'S2', source: 'labeled_field', label: 'Record contact' };
  async function review(proposed, { repair, changed = {}, verdict = 'pass', quote = 'Notice recipient\nSample B' } = {}) {
    const model = testModel({ 'execution-review': ({ reviewData, correction }) => {
      if (correction && repair) {
        assert.equal(correction[0].code, 'missing_read_context');
        assert.match(correction[0].evidenceToCheck, /earlier snapshots/);
        assert.deepEqual(reviewData.readOnlyNavigation.at(-1), { outcome: 'S3',
          earlier: [{ snapshot: 'S1', link: 'R-4' }, { snapshot: 'S2', link: 'Notice' }] });
      }
      return { checks: [{ checkId: 'notice', verdict, reason: 'Compare the notice recipient with the frozen criterion.',
        evidenceIds: ['S3'], observation: { snapshot: 'S3', quote, source: 'labeled_field', label: 'Notice recipient' },
        conditions: { status: 'confirmed', reason: 'Use the observed context before the notice opened.', data: [],
          ...(correction && repair ? { readContext: repair } : proposed ? { readContext: proposed } : {}) } }], summary: 'Review' };
    } });
    const output = await createEngine({ model }).reviewExecution({ ...context, design, authorization, execution, artifactDir, ...changed });
    assert.equal(output.status, 'ok', JSON.stringify(output.error));
    return output.data;
  }
  const measured = await review(undefined, { repair: [linked, contact], verdict: 'fail' });
  assert.equal(measured.verdict, 'fail', 'a measured difference stays a difference');
  assert.deepEqual(measured.checks[0].conditions.readContext, [
    { name: 'recordReference', evidenceId: 'one', source: 'selected_link', value: 'R-4' },
    { name: 'recordContact', evidenceId: 'two', source: 'labeled_field', label: 'Record contact', value: 'Sample A' },
  ]);
  assert.deepEqual(measured.checks[0].evidenceIds, ['three', 'one', 'two']);
  for (const invalid of [
    { ...linked, snapshot: 'S3' }, { ...linked, snapshot: 'S2' },
    { ...contact, name: 'accountOwner' }, { ...contact, name: 'accountOwner', label: 'Account owner' },
  ]) {
    const result = await review([invalid]);
    assert.equal(result.verdict, 'inconclusive');
    assert.equal(result.issues[0].code, 'unverified_read_context');
  }
  assert.equal((await review([linked], { changed: { authorization: { ...authorization, allowWrites: true } } }))
    .issues[0].code, 'read_context_outside_navigation');
  assert.equal((await review([linked], { quote: 'Sample B' })).issues[0].code, 'unverified_read_outcome');
  await rm(join(artifactDir, journal.path));
  assert.equal((await review([linked])).issues[0].code, 'read_context_outside_navigation');
});

test('an unknown effect causes a final read without replaying any action', async () => {
  const observed = [];
  const actions = [];
  const model = testModel({
    'browser-execution': ({ current }) => ({ action: { type: 'click', target: current.controls[0].ref } })
  });
  const engine = createEngine({
    model,
    browser: {
      async open() {
        return {
          async observe() {
            const id = String(observed.length + 1);
            observed.push(id);
            return {
              url: 'http://localhost:8080/reservations', title: 'Reservations',
              text: 'Confirm reservation', controls: [{ ref: id, name: 'Confirm' }],
              evidence: { id }
            };
          },
          async act(action) {
            actions.push(action);
            return { status: 'effect_unknown' };
          },
          async close() { return { status: 'effect_unknown', artifacts: [] }; }
        };
      }
    }
  });
  const current = await accepted(engine);
  const executed = await engine.execute({ ...current, artifactDir: tmpdir() });
  assert.equal(executed.status, 'blocked');
  assert.equal(executed.data.terminal, 'effect_unknown');
  assert.equal(executed.data.closure.status, 'effect_unknown');
  assert.equal(actions.length, 1);
  assert.equal(observed.length, 2);
  assert.equal(executed.calls.length, 1);
});

test('an independent revise decision prevents browser admission', async () => {
  const engine = createEngine({
    model: testModel({
      'design-review': {
        verdict: 'revise', findings: [{ checkId: 'T1', issue: 'Need a more specific time zone', severity: 'blocking' }],
        summary: 'Clarify the source time zone.'
      }
    }),
    browser: { open() { assert.fail('A rejected design must not reach the browser'); } }
  });
  const current = await accepted(engine);
  assert.equal(current.designReview.verdict, 'revise');
  const executed = await engine.execute({ ...current, artifactDir: tmpdir() });
  assert.equal(executed.status, 'failed');
  assert.deepEqual(executed.calls, []);
});

test('withdrawal after a browser proposal prevents its action and preserves prior write receipts', async () => {
  const actions = [];
  const model = testModel({
    'browser-execution': ({ current }) => ({ action: { type: 'click', target: current.controls[0].ref } })
  });
  const entered = Promise.withResolvers();
  const resume = Promise.withResolvers();
  let proposals = 0;
  let observations = 0;
  const engine = createEngine({
    model: { async complete(request) {
      if (request.role === 'browser-execution' && ++proposals === 2) {
        entered.resolve();
        await resume.promise;
      }
      return model.complete(request);
    } },
    browser: { async open() {
      return {
        async observe() {
          const id = 'observation-' + ++observations;
          return { url: 'http://localhost:8080/reservations', title: 'Reservations', text: 'Confirm',
            controls: [{ ref: id, name: 'Confirm' }], evidence: { id } };
        },
        async act(action) {
          actions.push(action);
          return { status: 'performed', write: { httpStatus: 201 } };
        },
        async close() { return { status: 'closed', artifacts: [] }; },
      };
    } },
  });
  const current = await accepted(engine);
  current.authorization.allowWrites = true;
  let withdrawn = false;
  const execution = engine.execute({ ...current, artifactDir: tmpdir(),
    checkAuthority() {
      if (withdrawn) throw new StageError('decision_unavailable', 'Decision withdrawn.', 'blocked');
    },
  });
  await entered.promise;
  withdrawn = true;
  resume.resolve();
  const result = await execution;
  assert.equal(actions.length, 1);
  assert.equal(result.calls.length, 2);
  assert.equal(result.data.actions[0].write.httpStatus, 201);
  assert.equal(result.data.diagnostic, 'decision_unavailable');
  assert.equal(result.data.terminal, 'effect_unknown');
});


test('qualifies each result against the check, literal source observation and actual action condition', async t => {
  const artifactDir = await mkdtemp(join(tmpdir(), 'astra-engine-conditions-'));
  t.after(() => rm(artifactDir, { force: true, recursive: true }));
  await mkdir(join(artifactDir, 'browser'));
  const seed = (id, amount, content) => ({
    id, url: 'http://localhost:8080/reservations', title: 'Rental deposit', text: content,
    controls: [{ ref: id + ':1', name: 'Deposit', value: amount }, { ref: id + ':2', name: 'Request quote' }]
  });
  const states = [
    seed('start', '', 'A receipt is available from the header.'),
    seed('entered', '250.00', 'Rental deposit preview.'),
    seed('result', '250.00', 'Receipt denied.'),
    seed('other', '260.00', 'Receipt available.')
  ];
  for (const entry of states) {
    const { id, ...snapshot } = entry;
    const bytes = JSON.stringify(snapshot);
    entry.evidence = {
      id, path: `browser/${id}.json`, mime: 'application/json', sha256: createHash('sha256').update(bytes).digest('hex')
    };
    await writeFile(join(artifactDir, entry.evidence.path), bytes);
  }
  let cursor = 0;
  let candidate = 'result';
  let binding = { name: 'Standard deposit', evidenceId: 'entered', ref: 'entered:1' };
  let quote = 'Receipt denied.';
  let verdict = 'fail';
  const model = testModel({
    'case-data': {
      title: 'Get a rent receipt', preconditions: ['Ordinary renter'], testData: [{ name: 'Standard deposit', value: '250.00' }],
      checks: [{ id: 'T1', title: 'Receipt for standard deposit', expected: 'Receipt available.', citations: [citation] }]
    },
    plan: { steps: [{ id: 'P1', instruction: 'Request the receipt using the standard deposit and measure the outcome.' }], checkSteps: [{ checkId: 'T1', stepId: 'P1' }] },
    'browser-execution': ({ current }) => current.id === 'other' ? ({
      done: true, checks: [{ checkId: 'T1', status: 'observed', observed: 'Operator says success.', evidenceIds: ['start', 'result', 'other'] }]
    }) : ({ action: { type: 'click', target: current.controls[1].ref } }),
    'execution-review': ({ reviewData }) => {
      assert.doesNotMatch(JSON.stringify(reviewData), /Operator says success/u);
      assert.deepEqual(reviewData.actions[1], {
        type: 'click', control: 'Request quote', status: 'performed', beforeEvidenceId: 'entered',
        afterEvidenceId: 'result', workerSequence: 4, at: '2026-01-01T01:00:00Z'
      });
      return { summary: 'Measured.', checks: [{
        checkId: 'T1', verdict, reason: 'The UI recorded an actual result.', evidenceIds: [candidate],
        observation: { id: candidate, quote }, conditions: { status: 'confirmed', reason: 'Ordinary renter and named deposit.', data: [binding] }
      }] };
    }
  });
  const browser = {
    async open() {
      return {
        observe: async () => states[cursor++],
        act: async () => ({ status: 'performed', sequence: cursor * 2, at: '2026-01-01T01:00:00Z' }),
        close: async () => ({ status: 'closed', artifacts: [] })
      };
    }
  };
  const engine = createEngine({ model, browser });
  const acceptedRun = await accepted(engine);
  const executed = await engine.execute({ ...acceptedRun, artifactDir });
  assert.equal(executed.status, 'ok');
  const input = { ...acceptedRun, artifactDir, execution: executed.data };
  assert.equal((await engine.reviewExecution(input)).data.verdict, 'fail');

  candidate = 'start';
  binding = { name: 'Standard deposit', evidenceId: 'start', ref: 'start:1' };
  quote = 'A receipt is available';
  verdict = 'pass';
  assert.equal((await engine.reviewExecution(input)).data.verdict, 'inconclusive');
  candidate = 'other';
  binding = { name: 'Standard deposit', evidenceId: 'other', ref: 'other:1' };
  quote = 'Receipt available.';
  assert.equal((await engine.reviewExecution(input)).data.verdict, 'inconclusive');
  binding = { name: 'Standard deposit', evidenceId: 'entered', ref: 'entered:1' };
  assert.equal((await engine.reviewExecution(input)).data.verdict, 'inconclusive');
  binding = { name: 'Standard deposit', evidenceId: 'result', ref: 'result:1' };
  assert.equal((await engine.reviewExecution(input)).data.verdict, 'inconclusive', 'the same field changed in the outcome');
  candidate = 'result';
  assert.equal((await engine.reviewExecution(input)).data.verdict, 'inconclusive', 'the quote must occur in the cited original');
  quote = 'Receipt denied.';
  verdict = 'fail';
  binding = { name: 'Standard deposit', evidenceId: 'entered', ref: 'entered:1' };
  const withoutObservation = { ...input, execution: {
    ...input.execution, checks: [{ ...input.execution.checks[0], status: 'unobserved', evidenceIds: [] }]
  } };
  assert.equal((await engine.reviewExecution(withoutObservation)).data.verdict, 'fail', 'the reviewer can recover a difference directly from originals');
});

test('isolates invalid or absent execution and review rows by frozen check', async t => {
  const artifactDir = await mkdtemp(join(tmpdir(), 'astra-engine-closeout-'));
  t.after(() => rm(artifactDir, { force: true, recursive: true }));
  await mkdir(join(artifactDir, 'browser'));
  const snapshot = { url: 'http://localhost:8080/reservations', title: 'Reservations', text: 'Opens at 10:00 a.m.', controls: [] };
  const bytes = JSON.stringify(snapshot);
  const evidence = {
    id: 'current', path: 'browser/current.json', mime: 'application/json',
    sha256: createHash('sha256').update(bytes).digest('hex')
  };
  await writeFile(join(artifactDir, evidence.path), bytes);
  const ids = ['T1', 'T2', 'T3', 'T4'];
  const inputRow = (checkId, status, evidenceIds) => ({ checkId, status, observed: 'Operator observation.', evidenceIds });
  const reviewRow = (checkId, id) => ({
    checkId, verdict: 'fail', reason: 'Displayed opening time disagrees with the source.', evidenceIds: [id],
    observation: { id, quote: snapshot.text },
    conditions: { status: 'confirmed', reason: 'The display is visible.', data: [] }
  });
  const model = testModel({
    'case-data': {
      title: 'Review the opening-time display', preconditions: [], testData: [],
      checks: ids.map(id => ({ id, title: id, expected: text, citations: [citation] }))
    },
    plan: {
      steps: [{ id: 'P1', instruction: 'Inspect the display.' }],
      checkSteps: ids.map(checkId => ({ checkId, stepId: 'P1' }))
    },
    'browser-execution': { done: true, checks: [
      inputRow('T1', 'observed', ['current']),
      inputRow('T2', 'observed', ['another-run']),
      inputRow('T2', 'observed', ['current']),
      inputRow('T3', 'unobserved', ['current']),
      inputRow('other', 'observed', ['current'])
    ] },
    'execution-review': { summary: 'Unverified summary', checks: [
      reviewRow('T1', 'current'), reviewRow('T2', 'another-run'),
      reviewRow('T3', 'current'), reviewRow('T3', 'current'), null
    ] }
  });
  const browser = { open: async () => ({
    observe: async () => ({ ...snapshot, evidence }),
    close: async () => ({ status: 'closed', artifacts: [evidence] })
  }) };
  const engine = createEngine({ model, browser });
  const current = await accepted(engine);
  const result = await engine.execute({ ...current, artifactDir });
  assert.equal(result.data.terminal, 'blocked');
  assert.deepEqual(result.data.checks.map(check => [check.status, check.evidenceIds]), [
    ['observed', ['current']], ['unobserved', []], ['unobserved', []], ['unobserved', []]
  ]);
  assert.equal(result.calls.length, 1);
  assert.deepEqual(result.data.closeoutIssues, [
    { checkId: 'T2', code: 'duplicate_check' }, { checkId: 'T3', code: 'invalid_snapshot_reference' },
    { checkId: 'T4', code: 'missing_check' }, { code: 'unknown_check', count: 1 }
  ]);
  const review = await engine.reviewExecution({ ...current, artifactDir, execution: result.data });
  assert.equal(review.data.verdict, 'fail');
  assert.deepEqual(review.data.checks.map(check => [check.verdict, check.evidenceIds]), [
    ['fail', ['current']], ['inconclusive', []], ['inconclusive', []], ['inconclusive', []]
  ]);
  assert.equal(review.calls.length, 2, 'one pure correction call');
  assert.deepEqual(review.data.issues.filter(issue => issue.checkId), [
    { checkId: 'T2', code: 'invalid_snapshot_reference' }, { checkId: 'T3', code: 'duplicate_check' },
    { checkId: 'T4', code: 'missing_check' }
  ]);
  assert.doesNotMatch(JSON.stringify(review.data.checks), /another-run|Unverified summary/u);
  assert.equal(review.data.diagnostics.authoritative, false);
  assert.match(review.data.diagnostics.rejectedProposals.find(item => item.checkId === 'T2').proposal, /another-run/u);
});

test('continues past 100 observed progress actions and does not complete with zero observed checks', async () => {
  let observations = 0;
  let actions = 0;
  const model = testModel({
    'browser-execution': ({ current, snapshotIndex, actionHistory }) => {
      if (observations <= 105) return { action: { type: 'click', target: current.controls[0].ref } };
      assert.equal(snapshotIndex.length, 106);
      assert.deepEqual(snapshotIndex[0], { id: '1', sequence: 1 });
      assert.equal(actionHistory.length, 105);
      assert.equal(actionHistory[0].control, 'Next');
      assert.equal(actionHistory[0].afterEvidenceId, '2');
      return { done: true, checks: [{ checkId: 'T1', status: 'unobserved', observed: 'No outcome yet', evidenceIds: [] }] };
    },
  });
  const browser = {
    async open() {
      return {
        async observe() {
          const id = String(++observations);
          return { url: 'http://localhost:8080/reservations', text: id, controls: [{ ref: id, name: 'Next' }], evidence: { id } };
        },
        async act() { actions++; return { status: 'performed' }; },
        async close() { return { status: 'closed', artifacts: [] }; },
      };
    },
  };
  const engine = createEngine({ model, browser });
  const current = await accepted(engine);
  const executed = await engine.execute({ ...current, artifactDir: tmpdir() });
  assert.equal(actions, 105);
  assert.equal(executed.data.checks[0].status, 'unobserved');
  assert.equal(executed.data.terminal, 'blocked');
  assert.equal(executed.data.checks[0].observed, 'No outcome yet');
});
