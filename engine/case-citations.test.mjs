import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { createEngine } from './index.mjs';

function source(id, title, text, startLine, version = 1) {
  return { id, documentId: id + '-doc', title, text, version, sha256: createHash('sha256').update(text).digest('hex'),
    locator: { startLine, endLine: startLine } };
}
const original = source('S1', 'Permit procedure', 'Items over 3 units go to North Annex.', 12, 2);
const other = source('S2', 'Permit hours', 'The counter opens at 9 a.m.', 5);
const context = { project: { id: 'practice' }, run: { id: 'case-1' }, task: { scope: 'Observe pickup routing.' }, sources: [original, other] };
const reference = ({ id, locator, text }) => ({ id, locator, quote: text });
const frozen = ({ id, documentId, version, sha256, locator, text }) => ({ id, documentId, version, sha256, locator, quote: text });
const check = { id: 'C1', title: 'Pickup desk', expected: 'The pickup desk is North Annex.', evidenceScope: 'browser_observation' };
const draft = bindings => ({ title: 'Permit routing', preconditions: [], testData: [{ name: 'Permit number', value: 'P-217' }],
  documentObservation: { heading: 'Pickup permit', outcomes: [{ checkId: 'C1', label: 'Pickup desk' }] }, checks: [{ ...check, ...bindings }] });

function engine(outputs) {
  const answers = {
    'source-knowledge': ({ sources }) => ({ rules: sources.map(input => ({ statement: input.text, citations: [reference(input)] })), questions: [] }),
    scenario: { title: 'Permit routing', objective: 'Verify the applicable pickup desk.' },
    plan: { steps: [{ id: 'P1', instruction: 'Observe the approved page and fields.' }], checkSteps: [{ checkId: 'C1', stepId: 'P1' }] },
    ...outputs,
  };
  return createEngine({ model: { async complete(request) {
    const value = answers[request.role];
    assert.ok(value, request.role);
    const response = typeof value === 'function' ? value(JSON.parse(request.messages[1].content), request) : value;
    return { text: JSON.stringify(response), receipt: { provider: 'offline-fixture', role: request.role, sessionId: request.sessionId } };
  } } });
}

test('offer grounded rule refs and retain exact versioned original citations in an independently reviewed document case', async () => {
  const qa = engine({
    'case-data'(input) {
      assert.deepEqual(input.sourceKnowledge.rules.map(({ statement }) => statement), [original.text, other.text]);
      const [applicable] = input.sourceKnowledge.rules;
      assert.deepEqual(applicable.citations, [frozen(original)]);
      return draft({ ruleRefs: [applicable.ref], citations: [reference(original)] });
    },
    'design-review'(input) {
      assert.deepEqual(input.testCase.checks[0].citations, [frozen(original)]);
      assert.equal(input.testCase.checks[0].ruleRefs, undefined);
      assert.deepEqual(input.testCase.testData, [{ name: 'Permit number', value: 'P-217' }]);
      assert.deepEqual(input.testCase.documentObservation.outcomes, [{ checkId: 'C1', label: 'Pickup desk' }]);
      return { verdict: 'proceed', findings: [], summary: 'The cited passage supports the measured outcome.' };
    },
  });
  const designed = await qa.design(context);
  assert.equal(designed.status, 'ok', JSON.stringify(designed.error));
  assert.ok(designed.data.sourceKnowledge.rules.every(rule => rule.ref === undefined));
  const reviewed = await qa.reviewDesign({ ...context, design: designed.data });
  assert.equal(reviewed.data?.verdict, 'proceed', JSON.stringify(reviewed.error));
});

test('name the failing check and offer valid refs to the bounded correction', async () => {
  let attempts = 0;
  const qa = engine({ 'case-data'(input, request) {
    attempts++;
    const [{ ref }] = input.sourceKnowledge.rules;
    if (attempts === 1) return draft({});
    assert.match(request.messages.at(-1).content, /Check C1: A business outcome needs an original citation or an applicable rule reference/);
    assert.ok(request.messages.at(-1).content.includes(ref));
    return draft({ ruleRefs: [ref] });
  } });
  const result = await qa.design(context);
  assert.equal(result.status, 'ok', JSON.stringify(result.error));
  assert.equal(attempts, 2);
  assert.deepEqual(result.data.testCase.checks[0].citations, [frozen(original)]);
});

test('fail closed on missing, invented and stale references or an invalid supplied literal quote', async t => {
  let stale;
  const first = engine({ 'case-data'(input) {
    stale = input.sourceKnowledge.rules[0].ref;
    return draft({ ruleRefs: [stale] });
  } });
  assert.equal((await first.design(context)).status, 'ok');
  const current = { ...context, sources: [{ ...original, version: 3 }, other] };
  for (const [name, select, message] of [
    ['no citation or reference', () => ({}), /business outcome needs/],
    ['invented rule reference', () => ({ ruleRefs: ['R1-invented'] }), /distinct ruleRefs supplied/],
    ['stale version', () => ({ ruleRefs: [stale] }), /distinct ruleRefs supplied/],
    ['bad quote with otherwise valid rule', ref => ({ ruleRefs: [ref], citations: [{ ...reference(original), quote: 'invented' }] }), /quoted text differs/],
    ['wrong line with otherwise valid rule', ref => ({ ruleRefs: [ref], citations: [{ ...reference(original), locator: { startLine: 1, endLine: 1 } }] }), /exact supplied source span/],
  ]) {
    await t.test(name, async () => {
      const qa = engine({ 'case-data': ({ sourceKnowledge }) => draft(select(sourceKnowledge.rules[0].ref)) });
      const result = await qa.design(current);
      assert.equal(result.status, 'failed');
      assert.equal(result.data?.digest, undefined);
      assert.equal(result.calls.at(-1).role, 'case-data');
      assert.match(result.error.message, /Check C1/);
      assert.match(result.error.message, message);
    });
  }
});

test('the independent review still rejects a structurally valid reference with different applicability', async () => {
  const qa = engine({
    'case-data': ({ sourceKnowledge }) => draft({ ruleRefs: [sourceKnowledge.rules[1].ref] }),
    'design-review'({ testCase }) {
      assert.deepEqual(testCase.checks[0].citations, [frozen(other)]);
      return { verdict: 'revise', findings: [{ checkId: 'C1', kind: 'unproven_expectation', severity: 'blocking',
        issue: 'Counter opening hours do not support pickup routing.' }], summary: 'Use evidence for the applicable routing rule.' };
    },
  });
  const designed = await qa.design(context);
  assert.equal(designed.status, 'ok', JSON.stringify(designed.error));
  const reviewed = await qa.reviewDesign({ ...context, design: designed.data });
  assert.equal(reviewed.data?.verdict, 'revise', JSON.stringify(reviewed.error));
});

test('group preparation supports rule refs and stores original citations for every later plan', async () => {
  const qa = engine({ 'boundary-cases'({ sourceKnowledge }) {
    return {
      boundary: { field: 'Units', threshold: '3', increment: '1', basis: 'Count items using whole units.', citations: [reference(original)] },
      cases: [['below', '2'], ['equal', '3'], ['above', '4']].map(([position, value]) => ({ position, title: 'Pickup routing ' + position,
        preconditions: [], testData: [{ name: 'Units', value }], checks: [{ ...check, ruleRefs: [sourceKnowledge.rules[0].ref] }] })),
    };
  } });
  const study = await qa.designBoundary(context);
  assert.equal(study.status, 'ok', JSON.stringify(study.error));
  for (const { position, caseData } of study.data.cases) {
    assert.deepEqual(caseData.checks[0].citations, [frozen(original)]);
    const boundaryCase = { field: 'Units', ...study.data.boundary.cases.find(item => item.position === position) };
    const planned = await qa.planBoundaryCase({ ...context, steering: { boundaryCase }, prepared: { sourceKnowledge: study.data.sourceKnowledge, caseData } });
    assert.equal(planned.status, 'ok', JSON.stringify(planned.error));
    assert.deepEqual(planned.data.testCase.checks[0].citations, [frozen(original)]);
  }
});
