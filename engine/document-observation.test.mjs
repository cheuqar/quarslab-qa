import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { sitePolicy } from '../workers/browser/policy.mjs';
import { digest, documentAdmission } from './contracts.mjs';
import { createEngine, reviseStep } from './index.mjs';

const rule = 'The collection desk for site code VEN-4 is North Annex.';
const locator = { startLine: 1, endLine: 1 };
const checksum = value => createHash('sha256').update(value).digest('hex');
const context = {
  project: { id: 'practice' }, run: { id: 'read-permit', projectId: 'practice' },
  sources: [{ id: 'S1', documentId: 'instructions', version: 1, title: 'Permit rules', text: rule, sha256: checksum(rule), locator }],
  approvedDocumentIdentity: { account: 'Training Squad', role: 'Member', revision: 'preset-1' },
  task: { question: 'Which desk does the permit display?', scope: 'Read the Pickup permit for Permit number P-217 and Site code VEN-4 at its starting page only as Training Squad in the Member role. No clicks or other actions.',
    clarifications: [{ questions: ['Where was the issue status checked?'], answer: 'I confirmed issued status on the index during setup.' }] },
};
const citations = [{ id: 'S1', quote: rule, locator }];
const outcome = { id: 'C1', title: 'Assigned desk', expected: 'Collection desk shows North Annex.', evidenceScope: 'browser_observation', citations };
const caseData = { title: 'Read an issued permit', preconditions: [],
  testData: [{ name: 'Permit number', value: 'P-217' }, { name: 'Site code', value: 'VEN-4' }], checks: [outcome],
  documentObservation: { heading: 'Pickup permit', account: 'Training Squad', role: 'Member', outcomes: [{ checkId: 'C1', label: 'Collection desk' }] } };
const origin = 'http://127.0.0.1:14818';
const url = origin + '/permit';
const permitInstruction = 'On the starting page, confirm the heading, Permit number {{data:Permit number}} and Site code {{data:Site code}}. Then read the exact Collection desk value.';

function author({ draft = caseData, instruction = permitInstruction, review } = {}) {
  const answers = {
    'source-knowledge': { rules: [{ statement: rule, citations }], questions: [] },
    scenario: { title: 'Issued pickup permit', objective: 'Check the visible collection desk.' },
    'case-data': draft,
    plan(input) {
      assert.equal(input.scope, context.task.scope);
      assert.deepEqual(input.clarifications, context.task.clarifications);
      assert.deepEqual(input.designCase.documentObservation, draft.documentObservation);
      return { steps: [{ id: 'P1', instruction }], checkSteps: [{ checkId: 'C1', stepId: 'P1' }] };
    },
    'design-review': review ?? { verdict: 'proceed', findings: [], summary: 'The permit itself provides the required subject and measured field.' },
  };
  return engine(answers);
}

function engine(answers, browser) {
  return createEngine({ browser, model: {
    async complete(request) {
      const answer = answers[request.role];
      assert.ok(answer, request.role);
      const result = typeof answer === 'function' ? answer(JSON.parse(request.messages[1].content), request.messages[0].content) : answer;
      return { text: JSON.stringify(result), receipt: { provider: 'fixture', role: request.role, sessionId: request.sessionId } };
    },
  } });
}

async function reviewDesign(engine, drafts = context) {
  const designed = await engine.design(drafts);
  assert.equal(designed.status, 'ok', JSON.stringify(designed.error));
  const design = designed.data;
  const reviewed = await engine.reviewDesign({ ...drafts, design });
  assert.equal(reviewed.status, 'ok', JSON.stringify(reviewed.error));
  return { design, designReview: reviewed.data };
}

test('design review gets the frozen same-page evidence plan for new cases and revisions', async () => {
  const confirmEvidence = (input, prompt) => {
    assert.match(prompt, /Do not request duplicate subject entries under documentObservation/);
    assert.deepEqual(input.startingDocumentEvidence, {
      heading: 'Pickup permit',
      subjectFields: [{ label: 'Permit number', value: 'P-217' }, { label: 'Site code', value: 'VEN-4' }],
      outcomeFields: [{ checkId: 'C1', label: 'Collection desk' }],
      registeredSignInPinned: true,
    });
    assert.deepEqual(input.testCase.documentObservation, caseData.documentObservation);
    assert.deepEqual(input.testCase.testData, caseData.testData);
    assert.match(input.testCase.steps[0].instruction, /Permit number "P-217" and Site code "VEN-4"/);
    assert.equal(input.testCase.checks[0].citations[0].quote, rule);
    return { verdict: 'proceed', findings: [], summary: 'The sign-in and same-page evidence establish the scope.' };
  };
  const qa = author({ review: confirmEvidence });
  const fresh = await reviewDesign(qa);
  assert.equal(fresh.designReview.verdict, 'proceed');
  const revision = { ...context, run: { ...context.run, id: 'new-design' },
    steering: { revision: { request: 'Clarify the wording and retain both identifiers.', priorTestData: caseData.testData } } };
  const redesigned = await reviewDesign(qa, revision);
  assert.equal(redesigned.designReview.verdict, 'proceed');
  const stepRevision = { ...revision, run: { ...context.run, id: 'new-step' },
    steering: { ...revision.steering, stepRevision: { stepId: 'P1', formerInstruction: fresh.design.testCase.steps[0].instruction } },
  };
  const design = reviseStep(fresh.design, stepRevision, 'Read the current page only. ' + fresh.design.testCase.steps[0].instruction);
  assert.deepEqual(design.approvedDocumentIdentity, fresh.design.approvedDocumentIdentity);
  const reviewed = await qa.reviewDesign({ ...stepRevision, design });
  assert.equal(reviewed.status, 'ok', JSON.stringify(reviewed.error));
  assert.equal(reviewed.data.verdict, 'proceed');
});

test('a projected document plan still needs independent approval of its subject and sign-in requirements', async () => {
  const { documentObservation, testData } = caseData;
  const { heading, account, outcomes } = documentObservation;
  const cases = [
    { testData: testData.slice(0, 1), issue: 'The case omits the required Site code.' },
    { testData: [...testData, { name: 'Login role', value: 'Member' }], issue: 'The case tries to prove the login role on the permit.' },
    { testData, documentObservation: { heading, account, outcomes }, issue: 'The explicit sign-in role is missing.' },
  ];
  for (const { issue, ...change } of cases) {
    const draft = { ...caseData, ...change };
    const qa = author({ draft, instruction: 'Read only the starting permit and observe Collection desk.', review(input) {
      assert.deepEqual(input.startingDocumentEvidence.subjectFields, draft.testData.map(({ name, value }) => ({ label: name, value })));
      assert.equal(input.testCase.documentObservation.role, draft.documentObservation.role);
      return { verdict: 'revise', summary: issue, findings: [{ issue, severity: 'blocking', kind: 'unproven_precondition' }] };
    } });
    const { designReview } = await reviewDesign(qa);
    assert.equal(designReview.verdict, 'revise');
    assert.equal(designReview.findings[0].issue, issue);
  }
});

test('stop an independently identified impossible setup recheck before admitting the browser', async (t) => {
  const draft = { ...caseData, documentObservation: undefined, preconditions: ['Confirm the permit was issued on the previous index page.'] };
  const instruction = 'Confirm the issued permit on the index before reading the displayed desk. Take no actions or navigation.';
  const qa = author({ draft, instruction, review(input) {
    assert.equal(input.testCase.steps[0].instruction, instruction);
    assert.equal(input.task.scope, context.task.scope);
    return { verdict: 'proceed', summary: 'Prior setup is unclear.', findings: [{ stepId: 'P1', kind: 'unproven_precondition',
      severity: 'advisory', issue: 'The previous index is unavailable in this run. Treat confirmed issue status as setup and measure only the permit.' }] };
  } });
  const { design, designReview } = await reviewDesign(qa);
  assert.equal(designReview.verdict, 'revise');
  assert.equal(designReview.findings[0].severity, 'blocking');
  assert.equal(designReview.findings[0].stepId, 'P1');
  let opened = false;
  const executed = await engine({}, { open() { opened = true; } }).execute({ ...context, design, designReview,
    authorization: { runId: context.run.id, projectId: context.project.id, designDigest: design.digest,
      url, allowWrites: false, allowedActions: [] }, artifactDir: tmpdir() });
  assert.equal(executed.status, 'failed');
  assert.equal(opened, false);
  assert.deepEqual(executed.calls, []);
});

test('reject a measured outcome reused as a subject field during design', async (t) => {
  const draft = { ...caseData, testData: [{ name: 'collectionDesk', value: 'North Annex' }] };
  const result = await author({ draft }).design(context);
  assert.equal(result.status, 'failed');
  assert.match(result.error.message, /distinct labels/);
});

test('reject unapproved or unstated account bindings before proposing a plan', async () => {
  for (const account of ['other@example.test', 'authorized account', 'Training Squad']) {
    const generic = { ...context, task: { scope: 'Read the permit using the registered account.' } };
    const draft = { ...caseData, documentObservation: { ...caseData.documentObservation, account, role: undefined } };
    const result = await author({ draft }).design(generic);
    assert.equal(result.status, 'failed');
    assert.match(result.error.message, /confirmed scope and approved site sign-in/);
    assert.ok(!result.calls.some(call => call.role === 'plan'));
  }
  const missingApproval = await author().design({ ...context, approvedDocumentIdentity: undefined });
  assert.equal(missingApproval.status, 'failed');
  assert.match(missingApproval.error.message, /approved site sign-in/);
});

test('bind the registered identity locally while preserving explicit historical requirements', async () => {
  const generic = { ...context, task: { scope: 'Read the permit using the registered account.' } };
  const { heading, outcomes } = caseData.documentObservation;
  const draft = { ...caseData, documentObservation: { heading, outcomes } };
  const privateIdentity = input => {
    assert.doesNotMatch(JSON.stringify(input), /Training Squad|Member|preset-1|approvedDocumentIdentity/u);
  };
  const qa = engine({
    'source-knowledge': { rules: [{ statement: rule, citations }], questions: [] },
    scenario: { title: 'Read permit', objective: 'Check collection desk.' },
    'case-data': (input, prompt) => {
      privateIdentity(input);
      assert.equal(input.registeredSignInAvailable, true);
      assert.match(prompt, /These are sign-in requirements, never document fields/);
      return draft;
    },
    plan(input) {
      privateIdentity(input);
      return { steps: [{ id: 'P1', instruction: 'Check the same permit’s heading and labeled subject fields, then read Collection desk.' }],
        checkSteps: [{ checkId: 'C1', stepId: 'P1' }] };
    },
    'design-review': input => {
      privateIdentity(input);
      assert.equal(input.startingDocumentEvidence.registeredSignInPinned, true);
      return { verdict: 'proceed', findings: [], summary: 'Reviewed.' };
    },
  });
  const { design, designReview } = await reviewDesign(qa, generic);
  assert.equal(designReview.verdict, 'proceed');
  assert.deepEqual(design.approvedDocumentIdentity, context.approvedDocumentIdentity);
  assert.deepEqual(design.testCase.documentObservation, { heading, outcomes });
  const sitePolicy = { origin, startPaths: ['/permit'], revision: 'preset-1', login: { accountValue: 'Training Squad', role: 'Member' } };
  const authorization = { url, allowedActions: [], allowWrites: false, sitePolicy };
  assert.equal(documentAdmission(authorization, design.testCase.documentObservation, design.approvedDocumentIdentity), true);
  for (const altered of [{ ...sitePolicy, revision: 'preset-2' }, { ...sitePolicy, login: undefined },
    { ...sitePolicy, login: { ...sitePolicy.login, role: 'Manager' } }]) {
    assert.equal(documentAdmission({ ...authorization, sitePolicy: altered }, design.testCase.documentObservation,
      design.approvedDocumentIdentity), false);
  }
  assert.equal(documentAdmission(authorization, caseData.documentObservation), true);
  assert.equal(documentAdmission({ ...authorization, sitePolicy: { ...sitePolicy, login: { accountValue: 'Other', role: 'Member' } } },
    caseData.documentObservation), false);
});

async function original(t, changes = {}) {
  const qa = author();
  const { design, designReview } = await reviewDesign(qa);
  assert.equal(designReview.verdict, 'proceed');
  const { run, project } = context;
  const policy = { ...sitePolicy({ origin, startPaths: ['/permit'], login: { mode: 'preset', path: '/sign-in', submitPath: '/sign-in/select',
    button: 'Training Squad', identityPath: '/', accountValue: 'Training Squad', role: 'Member' } }), revision: 'preset-1' };
  const authorization = { runId: run.id, projectId: project.id, designDigest: design.digest, url, allowWrites: false, allowedActions: [], sitePolicy: policy };
  const artifactDir = await mkdtemp(join(tmpdir(), 'document-observation-'));
  t.after(() => rm(artifactDir, { recursive: true, force: true }));
  await mkdir(join(artifactDir, 'browser'));
  const actual = changes.actual ?? 'North Annex';
  const recordFields = [
    ...caseData.testData.map(({ name, value }) => ({ label: name, value })), { label: 'Collection desk', value: actual },
    { label: 'Applicant', value: 'North Annex' },
  ];
  const { fields = recordFields, headings = ['Pickup permit'], pageURL = url } = changes;
  const body = { url: pageURL, title: 'Pickup permit | Test venue', headings, recordFields: fields, controls: [],
    text: fields.map(({ label, value }) => `${label}\n${value}`).join('\n') };
  async function artifact(id, name, mime, data) {
    const path = 'browser/' + name;
    await writeFile(join(artifactDir, path), data);
    return { id, path, mime, sha256: checksum(data) };
  }
  const events = [
    { kind: 'open', url, runId: run.id, allowWrites: false },
    { kind: 'preset-sign-in', httpStatus: 303 },
    ...(changes.missingIdentity ? [] : [{ kind: 'identity-verified', account: changes.account ?? 'Training Squad',
      role: changes.role ?? 'Member', url: origin + '/' }]),
    ...(changes.action ? [{ kind: 'action', status: 'performed' }] : []),
    { kind: 'observation', url: pageURL, evidenceId: 'doc' },
    { kind: 'close', unknownWrite: false },
  ];
  const evidence = await artifact('doc', 'doc.json', 'application/json', JSON.stringify(body));
  const journal = await artifact('execution-events', 'events.jsonl', 'application/x-ndjson',
    events.map((entry, index) => JSON.stringify({ sequence: index + 1, ...entry })).join('\n') + '\n');
  const execution = { runId: run.id, projectId: project.id, designDigest: design.digest, authorizationDigest: digest(authorization),
    artifacts: [evidence, ...changes.missingJournal ? [] : [journal]], observations: [{ id: 'doc', sequence: 1, evidence }],
    actions: [], checks: [{ checkId: 'C1', status: 'observed', observed: actual, evidenceIds: ['doc'] }], terminal: 'complete', closure: { status: 'closed' } };
  return { ...context, artifactDir, design, designReview, authorization, execution };
}

test('only a verified starting document supports a separate labeled outcome', async t => {
  const missingSubject = [{ label: 'Permit number', value: 'P-217' }, { label: 'Collection desk', value: 'North Annex' }];
  const duplicateSubject = [...missingSubject, { label: 'Site code', value: 'VEN-4' }, { label: 'Site Code', value: 'VEN-4' }];
  const wrongSubjectLabel = [...missingSubject, { label: 'Other site code', value: 'VEN-4' }];
  const wrongRecord = [...missingSubject, { label: 'Site code', value: 'VEN-9' }];
  const missingOutcome = [
    ...caseData.testData.map(({ name, value }) => ({ label: name, value })),
    { label: 'Applicant', value: 'North Annex' },
  ];
  for (const [name, changes, wanted, code] of [
    ['matching result', {}, 'pass'],
    ['measured difference', { actual: 'South Annex' }, 'fail'],
    ['missing subject field', { fields: missingSubject }, 'inconclusive', 'unverified_start_document'],
    ['same value under another label', { fields: wrongSubjectLabel }, 'inconclusive', 'unverified_start_document'],
    ['wrong record with matching permit number', { fields: wrongRecord }, 'inconclusive', 'unverified_start_document'],
    ['ambiguous subject field', { fields: duplicateSubject }, 'inconclusive', 'unverified_start_document'],
    ['wrong heading', { headings: ['Unrelated permit'] }, 'inconclusive', 'unverified_start_document'],
    ['wrong measured field', { label: 'Applicant' }, 'inconclusive', 'unverified_read_outcome'],
    ['outcome missing despite matching value elsewhere', { fields: missingOutcome }, 'inconclusive', 'unverified_read_outcome'],
    ['wrong signed-in account', { account: 'Different Squad' }, 'inconclusive', 'unverified_start_document'],
    ['wrong signed-in role', { role: 'Manager' }, 'inconclusive', 'unverified_start_document'],
    ['missing sign-in evidence', { missingIdentity: true }, 'inconclusive', 'unverified_start_document'],
    ['missing original journal', { missingJournal: true }, 'inconclusive', 'unverified_start_document'],
    ['different page URL', { pageURL: origin + '/other' }, 'inconclusive', 'unverified_start_document'],
    ['a business action in the journal', { action: true }, 'inconclusive', 'unverified_start_document'],
  ]) {
    await t.test(name, async subtest => {
      const input = await original(subtest, changes);
      const label = changes.label ?? 'Collection desk';
      const verdict = changes.actual ? 'fail' : 'pass';
      const quote = `${label}\n${changes.actual ?? 'North Annex'}`;
      const qa = engine({ 'execution-review': ({ reviewData }) => {
        assert.equal(reviewData.documentObservation.verified, code !== 'unverified_start_document');
        return { summary: 'Compare the displayed desk with the source.', checks: [{ checkId: 'C1', verdict, reason: 'Measured desk comparison.',
          evidenceIds: ['S1'], observation: { snapshot: 'S1', source: 'labeled_field', label, quote },
          conditions: { status: 'confirmed', reason: 'The same page shows its subject.', data: [] } }] };
      } });
      const result = await qa.reviewExecution(input);
      assert.equal(result.status, 'ok', JSON.stringify(result.error));
      assert.equal(result.data.verdict, wanted);
      if (code) assert.equal(result.data.issues[0].code, code);
      else {
        assert.equal(result.data.checks[0].observation.quote, quote);
        assert.deepEqual(result.data.checks[0].conditions.readContext.map(field => field.label), ['Permit number', 'Site code']);
      }
    });
  }
});
