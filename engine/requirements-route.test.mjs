import assert from 'node:assert/strict';
import test from 'node:test';
import { createEngine } from './index.mjs';
import { digest, readAdmission } from './contracts.mjs';
import { systemPrompt } from './prompts.mjs';

const scope = 'As a Dispatcher, check the assigned bay on shipment FX-16.';
const text = 'For the current shift the assigned bay for shipment FX-16 is West.';
const source = { id: 'S1', version: 1, documentId: 'schedule', text, sha256: digest(text), locator: { startLine: 1, endLine: 1 } };
const citations = [{ id: source.id, locator: source.locator, quote: text }];
const keys = [{ name: 'Shipment ID', value: 'FX-16' }];
const check = { id: 'C1', title: 'Bay', concept: 'Assigned bay', fieldRole: 'Bay', evidenceScope: 'browser_observation',
  expected: 'The assigned bay is West.', observation: 'Read the assignment for this shipment.', citations };
const draft = { title: 'Bay check', preconditions: [], testData: keys, checks: [check] };
const target = { subjects: ['Shipment ID'] };
const steps = { steps: [{ id: 'P1', instruction: 'Check {{data:Shipment ID}}.' }], checkSteps: [{ stepId: 'P1', checkId: 'C1' }] };
const saveSteps = { steps: [...steps.steps, { id: 'P2', instruction: 'Reopen the newly issued record.' }],
  checkSteps: [...steps.checkSteps, { stepId: 'P2', checkId: 'C2' }],
  sameRecordLookup: { saveCheckId: 'C1', readbackCheckId: 'C2' } };
const savedCase = evidenceScope => ({ ...draft, checks: [check, { ...check, id: 'C2', evidenceScope }] });

async function author({ route, data = draft, plan = steps, taskScope = scope, scenarioRoute, scenario } = {}) {
  const requests = [];
  const answers = {
    'source-knowledge': { rules: [{ statement: text, citations }], questions: [] },
    scenario: scenario ?? { title: 'Assignment', objective: 'Verify the assigned bay.', evidenceRoute: scenarioRoute },
    'case-data': route ? { ...data, evidenceRoute: route } : data,
    plan, 'design-review': { verdict: 'proceed', findings: [], summary: 'Visible evidence identified.' },
  };
  const engine = createEngine({ model: { async complete({ role, messages }) {
    const input = JSON.parse(messages[1].content);
    const request = { role, input, prompt: messages[0].content, correction: messages[3]?.content };
    requests.push(request);
    const answer = answers[role];
    return { text: JSON.stringify(typeof answer === 'function' ? answer(request) : answer), receipt: { provider: 'offline-test' } };
  } } });
  const context = { project: { id: 'training' }, run: { id: 'r1' }, sources: [source], task: { scope: taskScope, designMode: 'requirements' } };
  const result = await engine.design(context);
  if (result.status === 'ok') {
    const review = await engine.reviewDesign({ ...context, design: result.data });
    assert.equal(review.data.verdict, 'proceed');
  }
  return { requests, result, testCase: result.data?.testCase };
}

test('requirements mode gives structured instructions without the registered starting-page example', async () => {
  const { requests, testCase } = await author({ route: 'existing_record',
    data: { ...draft, operatorRole: 'Dispatcher', readTarget: target } });
  const authoring = requests.find(request => request.role === 'case-data');
  assert.match(authoring.prompt, /exactly one top-level JSON string/);
  assert.doesNotMatch(authoring.prompt, /Pickup permit|registeredSignInAvailable/);
  assert.equal(Object.hasOwn(authoring.input, 'registeredSignInAvailable'), false);
  assert.match(requests.find(request => request.role === 'design-review').prompt, /require readTarget even when/);
  assert.match(systemPrompt('case-data', false, 'registered'), /Pickup permit/);
  assert.equal(testCase.operatorRole, 'Dispatcher');
  assert.equal(testCase.readTarget.role, undefined);
  assert.equal(testCase.evidenceRoute, 'existing_record');
});

test('the planner can complete an omitted readTarget using exact subject names only', async () => {
  const { testCase, requests } = await author({ route: 'existing_record', plan({ input, correction }) {
    assert.match(input.evidenceDecision, /Required output: readTarget/);
    if (!correction) return steps;
    assert.match(correction, /Specify readTarget/);
    return { ...steps, readTarget: target };
  } });
  assert.deepEqual(testCase.readTarget, target);
  assert.equal(requests.filter(item => item.role === 'plan').length, 2);
  assert.equal(requests.at(-1).input.testCase.checks[0].expected, check.expected);
  assert.deepEqual(requests.at(-1).input.testCase.readTarget, target);
});

test('unresolved route, unknown names and contradictory targets never reach approval', async () => {
  for (const variant of [
    { route: 'existing_record' },
    { route: 'existing_record', plan: { ...steps, evidenceRoute: 'other' } },
    { route: 'other', data: { ...draft, readTarget: target } },
    { data: { ...draft, readTarget: target }, plan: { ...steps, readTarget: { ...target, heading: 'Dispatcher' } } },
    { plan: { ...steps, readTarget: { subjects: ['Ship'] } } },
    { data: { ...draft, testData: [...keys, { name: 'Shift', value: 'Current' }] } },
    { data: { ...draft, operatorRole: 'Unassigned operator' } },
    { data: { ...draft, readTarget: { ...target, role: 'Dispatcher' } } },
  ]) {
    const { result, requests } = await author(variant);
    assert.equal(result.status, 'failed', JSON.stringify(variant));
    assert.equal(requests.some(item => item.role === 'design-review'), false);
  }
});

test('preassigned role is distinct from an explicitly required login', async () => {
  const signInRequirement = 'Verify the Dispatcher sign-in before reading the record.';
  const { testCase } = await author({ taskScope: scope + ' ' + signInRequirement,
    data: { ...draft, readTarget: { ...target, role: 'Dispatcher', signInRequirement } } });
  const authorization = { url: 'http://localhost/', allowWrites: false, sitePolicy: { origin: 'http://localhost', startPaths: ['/'] } };
  assert.equal(readAdmission(authorization, testCase.readTarget), false);
  authorization.sitePolicy.login = { role: 'Dispatcher' };
  assert.equal(readAdmission(authorization, testCase.readTarget), true);
});

test('a single supplied subject is projected for independent review, an explicit ordinary form stays separate', async () => {
  const single = await author();
  assert.equal(single.testCase.readTarget.basis, 'single_scope_literal');
  assert.deepEqual(single.testCase.readTarget.subjects, target.subjects);
  const form = await author({ route: 'other' });
  assert.equal(form.testCase.readTarget, undefined);
  assert.equal(form.testCase.evidenceRoute, 'other');
});

test('a declared ordered lookup requires same-record proof before review and preserves the expected outcome', async () => {
  for (const evidenceScope of [undefined, 'browser_observation', 'same_record_readback']) {
    const { testCase, requests } = await author({ route: 'save_and_reopen', data: savedCase(evidenceScope), plan: saveSteps });
    assert.equal(testCase.sameRecordLookup.binding, 'issued_reference');
    assert.equal(testCase.checks[1].evidenceScope, 'same_record_readback');
    assert.equal(testCase.checks[1].expected, check.expected);
    assert.deepEqual(testCase, requests.at(-1).input.testCase);
  }
  for (const evidenceScope of ['pre_submit_form', 'record_absence']) {
    assert.equal((await author({ route: 'save_and_reopen', data: savedCase(evidenceScope), plan: saveSteps })).result.status, 'failed');
  }
  const missing = await author({ data: savedCase('same_record_readback'), plan: { ...saveSteps, sameRecordLookup: undefined } });
  assert.match(missing.result.error.message, /Supply sameRecordLookup/);
});

test('a scenario contains only the business title and objective, regardless of unsolicited route shape', async () => {
  const secret = 'PRIVATE-TEST-CANARY';
  for (const [scenarioRoute, shape] of [
    [undefined, undefined], [null, 'null'], [{ title: secret, objective: secret, type: 'other' }, 'object'],
    [[{ [secret]: 'save_and_reopen' }], 'array'], ['save_and_reopen', 'known_string'], [secret, 'unknown_string'],
    [true, 'boolean'], [1, 'number'], [{ route: { kind: 'other' } }, 'object'],
  ]) {
    const { requests, result, testCase } = await author({ scenarioRoute, route: 'existing_record', data: { ...draft, readTarget: target } });
    assert.equal(result.status, 'ok');
    assert.equal(requests.filter(item => item.role === 'scenario').length, 1);
    assert.doesNotMatch(requests.find(item => item.role === 'scenario').prompt, /evidenceRoute|readTarget|sameRecordLookup/);
    assert.deepEqual(result.data.scenario, { title: 'Assignment', objective: 'Verify the assigned bay.' });
    assert.equal(testCase.evidenceRoute, 'existing_record');
    const receipt = result.calls[1];
    assert.equal(receipt.outputError, undefined);
    assert.deepEqual(receipt.outputNotice, shape ? { code: 'ignored_scenario_route', shape } : undefined);
    assert.ok(!JSON.stringify([requests, result]).includes(secret));
  }
  const malformed = await author({ scenario: { title: 'Missing objective', evidenceRoute: { objective: 'Not a top-level business objective' } } });
  assert.equal(malformed.result.status, 'failed');
  assert.match(malformed.result.error.message, /title and objective/);
});

test('only case or plan may choose the route and material malformed declarations still fail safely', async () => {
  const secret = 'PRIVATE-ROUTE-VALUE';
  for (const [invalid, shape] of [[{ [secret]: 'other' }, 'object'], [[secret], 'array'], [secret, 'unknown_string'], [null, 'null']]) {
    for (const data of [{ route: invalid, data: { ...draft, evidenceRoute: invalid } }, { route: 'existing_record', plan: { ...steps, evidenceRoute: invalid, readTarget: target } }]) {
      const { result, requests } = await author(data);
      assert.equal(result.status, 'failed');
      assert.ok(!requests.some(row => row.role === 'design-review'));
      assert.ok(result.error.message.includes('(' + shape + ')'));
      assert.ok(!JSON.stringify(result).includes(secret));
    }
  }
  const corrected = await author({ route: 'existing_record', plan({ correction }) {
    return { ...steps, evidenceRoute: correction ? 'existing_record' : { kind: 'existing_record' }, readTarget: target };
  } });
  assert.equal(corrected.result.status, 'ok');
  assert.match(corrected.result.calls.find(row => row.outputError).outputError.message, /one top-level string/);
});

test('each requirements prompt has one parseable object example with the right route and arrays', () => {
  function example(role, designCase) {
    const objects = systemPrompt(role, false, 'requirements', { designCase }).split('\n').filter(line => line.startsWith('{'));
    assert.equal(objects.length, 1, role);
    return JSON.parse(objects[0]);
  }
  assert.deepEqual(Object.keys(example('scenario')), ['title', 'objective']);
  const item = example('case-data');
  assert.equal(item.evidenceRoute, 'existing_record');
  for (const fields of [item.testData, item.checks, item.readTarget.subjects, item.preconditions, item.checks[0].ruleRefs]) {
    assert.ok(Array.isArray(fields));
  }
  for (const route of ['existing_record', 'save_and_reopen', 'other']) {
    const plan = example('plan', { evidenceRoute: route });
    assert.equal(plan.evidenceRoute, route);
    assert.ok(Array.isArray(plan.steps) && Array.isArray(plan.checkSteps));
    assert.equal(Boolean(plan.readTarget), route === 'existing_record');
    assert.equal(Boolean(plan.sameRecordLookup), route === 'save_and_reopen');
  }
  assert.equal(example('plan', { readTarget: target }).readTarget, undefined,
    'a preserved binding must not be replaced with illustrative subjects');
});
