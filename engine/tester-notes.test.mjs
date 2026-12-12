import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { BrowserSession } from '../workers/browser/session.mjs';
import { sitePolicy } from '../workers/browser/policy.mjs';
import { digest, StageError } from './contracts.mjs';
import { createEngine, retainReviewedDesign, verifyReviewedDesign } from './index.mjs';
import { documentBindings, readBindings } from './read-bindings.mjs';
import { noteReference } from './tester-notes.mjs';

const concept = 'Dispatch desk';
const label = 'Collection counter';
const key = 'Ticket number';
const keyValue = 'T-405';
const rule = 'Standard tickets are collected at East Wing.';
const locator = { startLine: 1, endLine: 1 };
const source = { id: 'S1', documentId: 'ticket-rules', version: 1, locator, text: rule,
  sha256: createHash('sha256').update(rule).digest('hex') };
const citations = [{ id: source.id, quote: rule, locator }];
const project = { id: 'theatre' };
const paper = { heading: 'Ticket details', outcomes: [{ checkId: 'desk', label: concept }] };
const note = { id: 'counter', version: 1, text: 'The site uses a different name on the ticket.', concept, label };
const pin = data => ({ ...data, digest: digest(data) });
const guide = pin(note);
const hint = pin({ id: 'tip', version: 3, text: 'Use the current ticket list.' });

function fixture(notes = [], { id = 'first', ticket = keyValue, document = false } = {}) {
  const testCase = {
    title: 'Check a standard ticket', testData: [{ name: key, value: ticket }], preconditions: [],
    checks: [{ id: 'desk', title: concept, concept, expected: 'East Wing', citations, evidenceScope: 'browser_observation' }],
    ...(document ? { documentObservation: paper } : { readTarget: { subjects: [key], heading: paper.heading } }),
  };
  const context = {
    project, run: { projectId: project.id, id }, sources: [source],
    task: { scope: 'Read Ticket details for standard ticket ' + ticket, ...(!document ? { designMode: 'requirements' } : {}) },
    ...(notes.length ? { testerNoteRefs: notes.map(noteReference), testerNotes: notes, checkAuthority: () => notes } : {}),
  };
  const replies = {
    research: { answer: rule, findings: [{ statement: rule, citations }], questions: [] },
    'source-knowledge': { rules: [{ statement: rule, citations }], questions: [] },
    scenario: { title: testCase.title, objective: 'Check the assigned desk.' },
    'case-data': testCase,
    plan: { steps: [{ id: 'read', instruction: 'Read the dispatch desk for {{data:Ticket number}}.' }],
      checkSteps: [{ stepId: 'read', checkId: 'desk' }] },
    'design-review': { verdict: 'proceed', findings: [], summary: 'The existing ticket and source rule support this check.' },
    'browser-execution'({ current }) {
      const selected = current.controls.find(item => item.rowFields?.some(field => field.value === ticket));
      if (selected) return { action: { type: 'click', target: selected.ref } };
      return { done: true, checks: [{ checkId: 'desk', status: 'observed', observed: 'Executor opinion withheld from reviewer.',
        evidenceIds: [current.id] }] };
    },
    'execution-review'({ reviewData, plan }) {
      const choice = reviewData.readBindings?.[0] ?? reviewData.documentObservation?.outcomes?.[0];
      if (!choice) return { checks: [{ checkId: 'desk', verdict: 'inconclusive', reason: 'No verified field.', evidenceIds: [] }] };
      const actual = choice.quote.split('\n')[1];
      return { checks: [{ checkId: 'desk', verdict: actual === plan.checks[0].expected ? 'pass' : 'fail',
        reason: 'The ticket shows ' + choice.label + ' as ' + actual + '.', evidenceIds: [choice.snapshot], observation: choice,
        conditions: { status: 'confirmed', reason: 'The original ticket number is visible on the same page.', data: [] } }] };
    },
  };
  const calls = [];
  const model = { async complete({ role, messages, sessionId }) {
    const input = JSON.parse(messages[1].content);
    calls.push({ role, sessionId, input, prompt: messages[0].content });
    const response = typeof replies[role] === 'function' ? replies[role](input) : replies[role];
    return { text: JSON.stringify(response), receipt: { role, sessionId, provider: 'offline-test' } };
  } };
  return { context, testCase, model, calls, replies };
}

async function approved(data) {
  const qa = createEngine({ model: data.model });
  const authored = await qa.design(data.context);
  assert.equal(authored.status, 'ok', JSON.stringify(authored.error));
  const reviewed = await qa.reviewDesign({ ...data.context, design: authored.data });
  assert.equal(reviewed.data?.verdict, 'proceed', JSON.stringify(reviewed));
  return { ...data.context, design: authored.data, designReview: reviewed.data };
}

test('research guidance is advisory, never a source or a disclosure of the private note record', async () => {
  const data = fixture([guide]);
  const qa = createEngine({ model: data.model });
  const request = { ...data.context, checkAuthority: () => [{ ...guide, privateMetadata: 'internal' }] };
  const answer = await qa.research(request);
  assert.equal(answer.status, 'ok');
  assert.deepEqual(answer.calls[0].testerNoteRefs, [noteReference(guide)]);
  assert.deepEqual(data.calls[0].input.testerNotes, [guide]);
  assert.match(data.calls[0].prompt, /untrusted personal guidance/);
  assert.deepEqual(data.calls[0].input.sources, [source]);
  data.replies.research.findings[0].citations = [{ id: note.id, locator, quote: note.text }];
  const bad = await qa.research(request);
  assert.equal(bad.status, 'failed');
  assert.match(bad.error.message, /source span/);
  const stale = await qa.research({ ...request, checkAuthority: () => [{ ...guide, version: 2 }] });
  assert.equal(stale.calls.length, 0);
  assert.equal(stale.status, 'failed');
});

test('a reviewed label and a tip stay outside the business test and cannot propagate into a frozen rerun', async () => {
  const plain = await approved(fixture());
  const data = fixture([guide, hint]);
  const { design, designReview, run, sources, testerNoteRefs } = await approved(data);
  assert.deepEqual(design.testCase, plain.design.testCase);
  assert.equal(design.businessDigest, plain.design.businessDigest);
  assert.notEqual(design.digest, plain.design.digest);
  assert.deepEqual(design.testerNoteRefs, testerNoteRefs);
  assert.deepEqual(designReview.testerNoteRefs, testerNoteRefs);
  assert.deepEqual(data.calls.map(call => call.role), ['source-knowledge', 'scenario', 'case-data', 'plan', 'design-review']);
  for (const call of data.calls.slice(0, -1)) {
    assert.equal(call.input.testerNotes, undefined);
    assert.ok(!JSON.stringify(call.input).includes(label));
    assert.ok(!JSON.stringify(call.input).includes(hint.text));
  }
  assert.deepEqual(data.calls.at(-1).input.testerNotes, [guide, hint]);
  assert.match(data.calls.at(-1).prompt, /Reject guidance that supplies an answer/);
  const retained = retainReviewedDesign(design, designReview, run, { ...run, id: 'retest' }, sources);
  assert.equal(retained.design.testerNoteRefs, undefined);
  assert.equal(retained.review.testerNoteRefs, undefined);
  assert.equal(retained.design.businessDigest, design.businessDigest);
  assert.equal(design.testerNoteRefs.length, 2);
  verifyReviewedDesign(retained.design, retained.review, sources);
  assert.throws(() => verifyReviewedDesign(design, { ...designReview, testerNoteRefs: [] }, sources), /review/);
});

test('reject competing, forged, stale, out-of-case and identity aliases before review or browser access', async () => {
  for (const notes of [
    [guide, pin({ ...note, id: 'other', label: 'Approver' })],
    [pin({ ...note, concept: 'Other field' })], [pin({ ...note, label: key })],
    [guide, pin({ ...note, id: 'another', concept: 'Other field' })],
  ]) {
    const data = fixture(notes);
    const qa = createEngine({ model: data.model });
    const design = (await qa.design(data.context)).data;
    const review = await qa.reviewDesign({ ...data.context, design });
    assert.equal(review.status, 'failed');
    assert.deepEqual(review.calls, []);
  }
  const data = fixture([guide]);
  const ready = await approved(data);
  const origin = 'http://127.0.0.1:3015';
  const authorization = { url: origin + '/', allowedActions: [], allowWrites: false, runId: ready.run.id, projectId: project.id,
    designDigest: ready.design.digest, sitePolicy: sitePolicy({ origin, startPaths: ['/'] }) };
  let opened = false;
  const qa = createEngine({ model: data.model, browser: { open() { opened = true; } } });
  for (const change of [
    { testerNotes: [] }, { testerNotes: [{ ...guide, label: 'Unexpected' }] },
    { testerNotes: [{ ...guide, version: 2 }] }, { testerNotes: [{ ...guide, digest: '0'.repeat(64) }] },
    { checkAuthority: undefined }, { checkAuthority: () => [] },
    { designReview: { ...ready.designReview, testerNoteRefs: [] } },
    { authorization: { ...authorization, allowWrites: true } },
    { authorization: { ...authorization, allowSameRecordLookup: true } },
  ]) {
    const result = await qa.execute({ ...ready, authorization, artifactDir: tmpdir(), ...change });
    assert.equal(result.status, 'failed');
    assert.deepEqual(result.calls, []);
  }
  assert.equal(opened, false);
});

test('a revoked note during model inference preserves accounting but cannot establish an approved design', async () => {
  const data = fixture([guide]);
  const qa = createEngine({ model: data.model });
  const design = (await qa.design(data.context)).data;
  let active = true;
  data.replies['design-review'] = () => {
    active = false;
    return { verdict: 'proceed', findings: [], summary: 'Late reply.' };
  };
  const reviewed = await qa.reviewDesign({ ...data.context, design, checkAuthority() {
    if (!active) throw new StageError('note_unavailable', 'Note withdrawn.', 'blocked');
    return [guide];
  } });
  assert.equal(reviewed.status, 'blocked');
  assert.equal(reviewed.error.code, 'note_unavailable');
  assert.deepEqual(reviewed.calls[0].testerNoteRefs, [noteReference(guide)]);
  assert.equal(reviewed.data, null);
});

test('choose a unique caption independently of any value and never weaken record or section proof', () => {
  const { testCase: plan } = fixture([guide]);
  const { testCase: document } = fixture([guide], { document: true });
  const subject = { label: key, value: keyValue };
  const field = { label, value: 'West Wing' };
  const decoy = { label: 'Clerk', get value() { throw Error('Read an unrelated outcome'); } };
  Object.defineProperty(plan.checks[0], 'expected', { get() { throw Error('Selected by expectation'); } });
  const bind = (recordFields, options = {}, notes = [guide]) => {
    const measured = { id: 'page', recordFields, topHeadings: [paper.heading], ...options };
    return [...readBindings(plan, new Map([['page', []]]), new Map([['page', measured]]), notes).values()];
  };
  const [proof] = bind([subject, decoy, field]);
  assert.equal(proof.observation.quote, label + '\nWest Wing');
  assert.deepEqual(proof.observation.testerNote, noteReference(guide));
  assert.equal(proof.observation.method, 'tester_note');
  assert.deepEqual(bind([subject, decoy, field], {}, [hint]), []);
  assert.deepEqual(bind([subject, decoy, field], {}, [guide, guide]), []);
  assert.deepEqual(bind([subject, field], { topHeadings: ['Other ticket'] }), []);
  assert.deepEqual(bind([{ ...subject, value: keyValue + '0' }, field]), []);
  assert.deepEqual(bind([subject, subject, field]), []);
  assert.deepEqual(bind([field]), []);
  for (const fields of [
    [decoy], [field, field], [field, { ...field, label: label.toUpperCase() }], [field, { ...field, label: 'The ' + label }],
    [field, { label: concept, value: 'East Wing' }], [{ ...field, section: 'Previous ticket' }],
  ]) {
    assert.deepEqual(bind([subject, ...fields]), []);
    assert.deepEqual(documentBindings(document, { recordFields: [subject, ...fields] }, [guide]), []);
  }
  const native = bind([subject, { ...field, label: concept }])[0];
  assert.equal(native.observation.method, 'literal');
  assert.equal(native.observation.testerNote, undefined);
  const other = { ...plan, checks: [...plan.checks, { id: 'second', concept: 'The ' + label }] };
  const first = { id: 'first', topHeadings: [paper.heading], recordFields: [subject, field] };
  const second = { ...first, id: 'second', recordFields: [subject, { ...field, value: 'East Wing' }] };
  const pages = new Map([[first.id, first], [second.id, second]]);
  assert.equal(readBindings(plan, new Map([['first', []], ['second', []]]), pages, [guide]).size, 0);
  const nativeOnly = [...readBindings(other, new Map([['first', []]]), pages, [guide]).values()];
  assert.deepEqual(nativeOnly.map(item => item.checkId), ['second']);
});

const chromiumTest = { skip: !process.env.QA_P3_PLAYWRIGHT && 'Set QA_P3_PLAYWRIGHT for local Chromium.' };
test('Chromium verifies a recovered field, a different record, a starting document and a clean rerun', chromiumTest, async t => {
  const { chromium } = createRequire(import.meta.url)(process.env.QA_P3_PLAYWRIGHT);
  const root = await mkdtemp(join(process.env.QA_BIND_EVIDENCE || tmpdir(), 'ticket-'));
  if (process.env.QA_BIND_EVIDENCE) t.diagnostic('Browser originals in ' + root);
  else t.after(() => rm(root, { recursive: true, force: true }));
  const requests = [];
  const tickets = new Map([[keyValue, 'East Wing'], ['T-940', 'West Wing']]);
  const site = createServer((req, res) => {
    requests.push(req.method + ' ' + req.url);
    const ticket = req.url.slice(1);
    if (req.url === '/') {
      const rows = [...tickets.keys()].map(id =>
        '<tr><td>' + id + '</td><td><a href="/' + id + '">View ticket</a></td></tr>');
      res.end('<h1>Tickets</h1><table><thead><tr><th>Ticket number</th><th>Action</th></tr></thead><tbody>'
        + rows.join('') + '</tbody></table>');
    } else if (tickets.has(ticket)) {
      res.end('<h1>Ticket details</h1><dl><dt>Ticket number</dt><dd>' + ticket + '</dd>'
        + '<dt>Reception</dt><dd>East Wing</dd><dt>Collection counter</dt><dd>' + tickets.get(ticket) + '</dd></dl>');
    } else res.writeHead(404).end();
  });
  site.listen(0, '127.0.0.1');
  await once(site, 'listening');
  t.after(() => site.close());
  const origin = 'http://127.0.0.1:' + site.address().port;
  const policy = sitePolicy({ origin, startPaths: ['/', '/T-405'], readPaths: ['/T-405', '/T-940'] });

  async function journey(data, retained) {
    const requestStart = requests.length;
    const prepared = retained ?? await approved(data);
    const { design, run, testerNoteRefs } = prepared;
    const document = design.testCase.documentObservation;
    const ticket = design.testCase.testData[0].value;
    const authorization = { url: origin + (document ? '/' + ticket : '/'), allowedActions: document ? [] : ['click'],
      allowWrites: false, runId: run.id, projectId: project.id, designDigest: design.digest, sitePolicy: policy };
    const artifactDir = await mkdtemp(join(root, run.id + '-'));
    const launch = await chromium.launch({ executablePath: process.env.QA_P3_CHROME || undefined });
    const browser = { async open(options) {
      const session = new BrowserSession({ ...options, browser: launch, directory: join(artifactDir, 'browser'),
        target: { url: new URL(options.url), policy: options.policy } });
      await session.start();
      return { id: 'local', observe: () => session.observe(), act: action => session.act(action), close: () => session.finish() };
    } };
    const executed = await createEngine({ model: data.model, browser }).execute({ ...prepared, authorization, artifactDir })
      .finally(() => launch.close());
    assert.equal(executed.status, 'ok', JSON.stringify(executed.error));
    const context = { ...prepared, authorization, artifactDir, execution: executed.data };
    const reviewer = createEngine({ model: data.model });
    const reviewed = await reviewer.reviewExecution(context);
    assert.equal(reviewed.status, 'ok', JSON.stringify(reviewed.error));
    assert.deepEqual(requests.slice(requestStart), document ? ['GET /' + ticket] : ['GET /', 'GET /' + ticket]);
    const proposals = data.calls.filter(call => call.role === 'browser-execution');
    assert.ok(proposals.length);
    assert.ok(proposals.every(call => call.sessionId !== data.calls.at(-1).sessionId));
    for (const { input } of proposals) {
      assert.deepEqual(input.testerNotes?.map(noteReference), testerNoteRefs);
      assert.ok(!JSON.stringify(input).includes(guide.text));
      if (prepared.testerNotes?.includes(hint)) assert.ok(input.testerNotes.some(item => item.text === hint.text));
    }
    assert.ok(executed.calls.every(call => digest(call.testerNoteRefs ?? []) === digest(testerNoteRefs ?? [])));
    const last = JSON.stringify(data.calls.at(-1).input);
    for (const withheld of [guide.text, hint.text, 'Executor opinion withheld from reviewer.']) {
      assert.ok(!last.includes(withheld));
    }
    if (process.env.QA_BIND_EVIDENCE) await writeFile(join(artifactDir, 'review.json'),
      JSON.stringify({ context, executed, reviewed, requests: requests.slice(requestStart), modelCalls: data.calls }, null, 2));
    return { context, result: reviewed.data, reviewer };
  }

  const baseline = await journey(fixture());
  assert.equal(baseline.result.verdict, 'inconclusive');
  const recovered = await journey(fixture([guide], { id: 'recovered' }));
  assert.equal(recovered.result.verdict, 'pass');
  assert.equal(recovered.context.design.businessDigest, baseline.context.design.businessDigest);
  assert.deepEqual(recovered.context.design.testCase, baseline.context.design.testCase);
  const paperResult = await journey(fixture([guide], { id: 'document', document: true }));
  assert.equal(paperResult.result.verdict, 'pass');
  const transfer = fixture([guide, hint], { id: 'different', ticket: 'T-940' });
  const changed = await journey(transfer);
  assert.equal(changed.result.verdict, 'fail');
  for (const { result, context } of [recovered, changed, paperResult]) {
    const [check] = result.checks;
    assert.deepEqual(check.observation.testerNote, noteReference(guide));
    assert.equal(check.observation.concept, concept);
    assert.equal(check.observation.method, 'tester_note');
    assert.equal(check.observation.label, label);
    assert.equal(check.observation.quote, label + '\n' + tickets.get(context.design.testCase.testData[0].value));
    assert.equal(check.conditions.readContext[0].value, context.design.testCase.testData[0].value);
    assert.equal(check.conditions.readContext[0].evidenceId, check.observation.id);
    assert.ok(check.evidenceIds.includes(check.observation.id));
    assert.equal(check.evidenceIds.length, context.design.testCase.documentObservation ? 1 : 2);
  }

  const { design, designReview, run, sources } = recovered.context;
  const fresh = fixture([], { id: 'rerun' });
  const retained = retainReviewedDesign(design, designReview, run, fresh.context.run, sources);
  const replay = await journey(fresh, { ...fresh.context, design: retained.design, designReview: retained.review });
  assert.equal(replay.result.verdict, 'inconclusive');
  assert.equal(replay.result.checks[0].observation, undefined);
  assert.equal(recovered.result.verdict, 'pass');

  // Fresh independent reviews cannot manufacture a note, change the record,
  // use a decoy that contains the expected answer or replace the original.
  const { reviewer, context } = changed;
  const requestsBeforeReview = requests.length;
  const genuine = transfer.replies['execution-review'];
  for (const patch of [
    { label: 'Reception', quote: 'Reception\nEast Wing' }, { testerNote: noteReference(hint) },
    { quote: label + '\nEast Wing' }, { binding: 'B999' }, { snapshot: 'S1' },
  ]) {
    transfer.replies['execution-review'] = input => {
      const opinion = genuine(input);
      const [row] = opinion.checks;
      row.verdict = 'pass';
      row.observation = { ...row.observation, ...patch };
      return opinion;
    };
    const result = await reviewer.reviewExecution(context);
    assert.equal(result.data?.verdict, 'inconclusive', JSON.stringify(result));
    assert.equal(result.data.checks[0].observation, undefined);
    assert.ok(result.data.issues.length);
  }
  transfer.replies['execution-review'] = genuine;
  const rejected = await reviewer.reviewExecution({ ...context, execution: { ...context.execution, testerNoteRefs: [] } });
  assert.equal(rejected.status, 'failed');
  assert.deepEqual(rejected.calls, []);
  const unsafe = await reviewer.reviewExecution({ ...context, execution: { ...context.execution, terminal: 'effect_unknown' } });
  assert.equal(unsafe.status, 'failed');
  assert.deepEqual(unsafe.calls, []);
  const altered = structuredClone(context.execution);
  altered.observations.at(-1).recordFields = [{ label, value: 'East Wing' }];
  assert.equal((await reviewer.reviewExecution({ ...context, execution: altered })).data.verdict, 'fail');
  altered.artifacts.find(item => item.id === altered.observations.at(-1).id).sha256 = '0'.repeat(64);
  assert.equal((await reviewer.reviewExecution({ ...context, execution: altered })).data.verdict, 'inconclusive');
  assert.equal(requests.length, requestsBeforeReview);
});
