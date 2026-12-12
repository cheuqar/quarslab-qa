import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createEngine } from '../../../engine/index.mjs';
import { sha256 } from '../../../knowledge/index.mjs';
import { createHub } from '../server.mjs';
import { openStore } from '../store.mjs';

const rule = 'A final library booking must show the assigned study room.';
const question = 'Which study room is assigned to the library booking?';
const mapping = { concept: 'Assigned study room', label: 'Desk area', text: 'Check the labels on a confirmed booking.' };
const appointment = 'Room B';
const password = 'isolated-hub-test-password';
const target = 'http://127.0.0.1:47141/';
const upload = (text = rule, name = 'policy.md') => ({ files: [{ name, base64: Buffer.from(text).toString('base64') }] });
const refs = (...notes) => notes.map(({ id, version }) => ({ id, version }));
const approvals = { allowModel: true, confirm: true };
const guided = (run, ...notes) => ({
  kind: 'guidance', designDigest: run.design.result.data.digest, noteRefs: refs(...notes), ...approvals,
});

// A real Hub, store and design/review engine with local fixtures in place of
// model and browser I/O. Independent proof validation lives in the engine tests.
async function workspace(t) {
  const directory = await mkdtemp(join(tmpdir(), 'quarslab-notes-'));
  const calls = [];
  const executions = [];
  const model = { async complete({ role, messages }) {
    const input = JSON.parse(messages[1].content);
    calls.push({ role, input });
    await model.beforeReply?.(role);
    const findings = input.sources?.map(({ id, text, locator }) => ({
      statement: text, citations: [{ id, locator, quote: text }],
    }));
    const answer = {
      research: () => ({ answer: 'Read the booking confirmation.', findings, questions: ['Which booking?'] }),
      'source-knowledge': () => ({ rules: findings, questions: [] }),
      scenario: () => ({ title: 'Assigned room', objective: 'Check the booking record.' }),
      'case-data': () => ({
        title: 'Booking allocation', preconditions: [], testData: [{ name: 'Booking', value: input.task.scope.split(' ').at(-1) }],
        checks: [{ id: 'C1', title: 'Assigned room', concept: mapping.concept, expected: appointment,
          evidenceScope: 'browser_observation', ruleRefs: [input.sourceKnowledge.rules[0].ref] }],
        ...(model.document ? { documentObservation: { heading: 'Booking confirmation',
          outcomes: [{ checkId: 'C1', label: mapping.concept }] } } :
          { evidenceRoute: 'existing_record', readTarget: { subjects: ['Booking'] } }),
      }),
      plan: () => ({ steps: [{ id: 'S1', instruction: 'Open {{data:Booking}} and check its assigned room.' }],
        checkSteps: [{ checkId: 'C1', stepId: 'S1' }] }),
      'design-review': () => model.review ?? { verdict: 'proceed', findings: [], summary: 'Check the confirmed booking.' },
    }[role]();
    return { text: JSON.stringify(answer), receipt: { role, provider: 'offline-fixture' } };
  } };
  const engine = createEngine({ model, browser: {} });
  engine.execute = async context => {
    const { run, design, authorization, testerNotes, testerNoteRefs, artifactDir } = context;
    executions.push({ run, design, authorization, testerNotes });
    const bytes = Buffer.from('Synthetic room observation for ' + design.testCase.testData[0].value);
    const artifact = { id: 'room', mime: 'text/plain', sha256: sha256(bytes), path: 'browser/room.txt' };
    await mkdir(join(artifactDir, 'browser'), { recursive: true });
    await writeFile(join(artifactDir, artifact.path), bytes);
    return { status: 'ok', calls: [{ role: 'execute', testerNoteRefs }],
      data: { terminal: 'complete', artifacts: [artifact], observations: [], actions: [], checks: [], testerNoteRefs } };
  };
  engine.reviewExecution = async ({ testerNotes, testerNoteRefs }) => {
    const verdict = testerNotes?.length ? 'fail' : 'inconclusive';
    const observation = testerNotes?.length ? { id: 'room', label: testerNotes[0].label,
      quote: 'Room C', testerNote: testerNoteRefs[0] } : undefined;
    return { status: 'ok', calls: [], data: { verdict, checks: [{ checkId: 'C1', verdict, evidenceIds: ['room'], observation }] } };
  };

  let hub, origin, cookie;
  async function request(path, body) {
    const headers = { cookie: cookie ?? '', origin, 'content-type': 'application/json' };
    return fetch(origin + '/api/' + path, body ? { headers, method: 'POST', body: JSON.stringify(body) } : { headers });
  }
  async function api(path, body, expected = 200) {
    const response = await request(path, body);
    if (path === 'login') cookie = response.headers.get('set-cookie').split(';')[0];
    const data = await response.json();
    assert.equal(response.status, expected, path + ' ' + JSON.stringify(data));
    return data;
  }
  async function restart(change) {
    if (hub) await hub.shutdown();
    if (change) {
      const store = await openStore(directory);
      try { change(store); } finally { store.close(); }
    }
    const seed = createServer();
    seed.listen(0, '127.0.0.1');
    await once(seed, 'listening');
    const { port } = seed.address();
    await new Promise(resolve => seed.close(resolve));
    origin = 'http://127.0.0.1:' + port;
    hub = await createHub({ directory, origins: [origin], password, personal: true, engine });
    hub.server.listen(port, '127.0.0.1');
    await once(hub.server, 'listening');
    await api('login', { password });
  }
  t.after(async () => { await hub?.shutdown(); await rm(directory, { recursive: true, force: true }); });
  await restart();
  async function project() {
    const { id } = await api('projects', { name: 'Library' }, 201);
    const base = 'projects/' + id;
    await api(base + '/sources', upload());
    return base;
  }
  const base = await project();
  const path = id => base + '/runs/' + id;
  const notePath = note => base + '/notes/' + note.id;
  const context = async () => (await api(base)).noteContext;
  async function save(fields = {}, destination = base) {
    return api(destination + '/notes', { ...(await api(destination)).noteContext, ...mapping, scope: 'project',
      ...fields, confirm: true }, 201);
  }
  async function revise(note, fields = {}) {
    return api(notePath(note) + '/revise', { ...await context(), ...mapping, scope: note.scope,
      version: note.version, ...fields, confirm: true });
  }
  async function idle(id) {
    for (let i = 0; i < 200; i++) {
      const run = await api(path(id));
      if (!run.active) return run;
      await delay(10);
    }
    assert.fail('The offline operation did not settle.');
  }
  async function research(noteRefs, text = question) {
    const { id } = await api(base + '/runs', {}, 201);
    await api(path(id) + '/research', { question: text, allowModel: true, noteRefs }, 202);
    const run = await idle(id);
    assert.equal(run.research[0].result.status, 'ok', JSON.stringify(run.research[0].result));
    return run;
  }
  async function design(record = 'B-101', notes = []) {
    const run = await research();
    await api(path(run.id) + '/design', { ...approvals, turnId: run.research[0].id,
      sourceIds: ['S1'], scope: 'Inspect the assigned room for booking ' + record,
      designMode: model.document ? 'registered' : 'requirements', noteRefs: refs(...notes) }, 202);
    const saved = await idle(run.id);
    assert.equal(saved.designReview?.result?.data?.verdict, 'proceed',
      JSON.stringify(saved.designReview?.result?.error ?? saved.design?.result?.error));
    return saved;
  }
  async function execute(run, fields = {}, status = 202) {
    await api(path(run.id) + '/execute', { ...approvals, siteRevision: (await context()).siteRevision, url: target,
      designDigest: run.design.result.data.digest, allowedActions: [], allowWrites: false,
      purpose: 'Open the approved test booking in read-only mode.', ...fields }, status);
    return idle(run.id);
  }
  async function child(parent, ...notes) {
    const { id } = await api(path(parent.id) + '/revisions', guided(parent, ...notes), 201);
    const saved = await idle(id);
    assert.equal(saved.designReview.result.data?.verdict, model.review?.verdict ?? 'proceed', JSON.stringify(saved.designReview.result.error));
    return saved;
  }
  return { api, request, base, project, path, notePath, context, save, revise, idle, restart, model,
    research, design, execute, child, calls, executions };
}

test('reviewed notes are project-private, safe to inspect and export, and never imported as business sources', async t => {
  const { api, request, project, base, context, save, revise, notePath, calls, restart } = await workspace(t);
  const create = { ...await context(), ...mapping, scope: 'project', confirm: true };
  for (const text of ['token: a-private-value', 'Bearer example-secret', password, 'gitlab glpat-synthetic-test',
    'Read https://name:private@example.invalid', '<script>alert(1)</script>', 'document.querySelector("#result")']) {
    const rejected = await api(base + '/notes', { ...create, text }, 400);
    assert.ok(!JSON.stringify(rejected).includes(text));
  }
  await api(base + '/notes', { ...create, label: '#answer' }, 400);
  await api(base + '/notes', { ...create, confirm: false }, 400);
  assert.deepEqual((await api(base)).notes, []);
  const note = await save();
  assert.equal(note.version, 1);
  assert.equal(note.status, 'current');
  const endpoint = notePath(note) + '/1';
  const exported = await request(endpoint);
  assert.match(exported.headers.get('content-type'), /text\/markdown/);
  const text = await exported.text();
  assert.ok(text.includes(note.digest) && text.includes(mapping.label));
  assert.match((await api(base + '/sources', upload(text, 'renamed.txt'), 400)).error, /Project memory/);
  assert.equal((await api(base)).snapshots.length, 1);
  const other = await project();
  assert.deepEqual((await api(other)).notes, []);
  await api(other + '/notes/' + note.id + '/1', undefined, 404);
  await api(other + '/notes/' + note.id + '/revise', { ...create, version: 1 }, 404);
  const edited = await revise(note, { label: 'Location' });
  assert.equal(edited.history[0].label, mapping.label);
  assert.equal(edited.previousDigest, note.digest);
  await api(notePath(note) + '/revise', { ...create, version: 1 }, 409);
  assert.equal((await api(base + '/notes?q=Location')).notes.length, 1);
  assert.equal((await api(base + '/notes?q=absent')).notes.length, 0);
  await restart();
  assert.equal(await (await request(endpoint)).text(), text);
  const closed = await api(notePath(note) + '/withdraw', { confirm: true, version: 2, reason: 'The screen changed.' });
  assert.equal(closed.status, 'withdrawn');
  assert.equal(closed.history.length, 3);
  await api(notePath(note) + '/revise', { ...create, version: 3 }, 409);
  assert.equal(await (await request(endpoint)).text(), text);
  assert.equal(calls.length, 0);
});

test('a research hint requires explicit selection, stays advisory, and cannot spill into another question or project', async t => {
  const { base, api, project, path, research, save, revise, calls, idle, context } = await workspace(t);
  const tip = 'Use the reading desk view only for confirmed bookings.';
  const note = await save({ text: tip, concept: undefined, label: undefined, scope: 'once' });
  const initial = await research(refs(note));
  assert.equal(calls[0].input.testerNotes[0].text, tip);
  assert.ok(!JSON.stringify(calls[0].input.sources).includes(tip));
  assert.equal(initial.noteUses[0].stage, 'research');
  assert.equal(initial.noteUses[0].digest, note.digest);
  assert.equal((await api(base)).notes[0].status, 'used');
  const fresh = await api(base + '/runs', {}, 201);
  await api(path(fresh.id) + '/research', { question, allowModel: true, noteRefs: refs(note) }, 409);
  const turn = initial.research[0];
  const answer = { answerToTurnId: turn.id, question: 'Use booking B-101.', allowModel: true };
  await api(path(initial.id) + '/research', answer, 409);
  await api(path(initial.id) + '/research', { ...answer, noteRefs: refs(note) }, 202);
  await idle(initial.id);
  await api(path(initial.id) + '/research', { question: 'Explain the booking sources.', allowModel: true }, 202);
  await idle(initial.id);
  assert.deepEqual(calls.at(-1).input.history, []);
  assert.ok(!JSON.stringify(calls.at(-1)).includes(tip));
  const promoted = await revise(note, { scope: 'project', text: tip, concept: undefined, label: undefined });
  assert.equal(promoted.action, 'promoted');
  assert.equal(promoted.uses.length, 2);
  const other = await project();
  const external = await api(other + '/runs', {}, 201);
  await api(other + '/runs/' + external.id + '/research', { question, allowModel: true, noteRefs: refs(promoted) }, 409);
  await api(base + '/notes', { ...await context(), ...mapping, runId: external.id, scope: 'project', confirm: true }, 404);
  const sibling = await research(refs(promoted));
  assert.equal(sibling.noteUses[0].version, 2);
});

test('a second read keeps the original rule, starts with no evidence or authorization, and transfers only the label after restart', async t => {
  const { api, base, path, design, execute, save, child, restart, calls, executions, revise, notePath, request } = await workspace(t);
  const approved = await design();
  await api(base + '/site', { url: target });
  const original = await execute(approved);
  assert.equal(original.executionReview.result.data.verdict, 'inconclusive');
  assert.equal(original.canStartGuidance, true);
  assert.deepEqual(original.guidanceConcepts, [mapping.concept]);
  const note = await save({ runId: original.id });
  const count = calls.length;
  const linked = await child(original, note);
  assert.deepEqual(calls.slice(count).map(row => row.role), ['design-review']);
  assert.deepEqual(calls.at(-1).input.testerNotes.map(row => row.label), [mapping.label]);
  assert.equal(linked.revision.parentRunId, original.id);
  assert.equal(linked.revision.kind, 'guidance');
  assert.equal(linked.authorization, null);
  assert.equal(linked.execution, null);
  assert.equal(linked.executionReview, null);
  assert.equal(linked.guidanceReadOnly, true);
  const prior = original.design.result.data;
  const current = linked.design.result.data;
  assert.equal(prior.businessDigest, current.businessDigest);
  assert.deepEqual(prior.testCase, current.testCase);
  assert.deepEqual(prior.sourceKnowledge, current.sourceKnowledge);
  assert.notEqual(prior.digest, current.digest);
  assert.equal(current.testerNoteRefs[0].digest, note.digest);
  assert.deepEqual(linked.designReview.result.data.testerNoteRefs, current.testerNoteRefs);
  await execute(linked, { allowWrites: true }, 409);
  await execute(linked, { designDigest: prior.digest }, 409);
  assert.equal(executions.length, 1);
  const completed = await execute(linked);
  assert.equal(completed.executionReview.result.data.verdict, 'fail');
  assert.deepEqual(completed.noteUses.map(item => item.stage), ['design', 'execution', 'executionReview']);
  assert.equal(completed.noteUses.at(-1).evidenceId, 'room');
  assert.ok(completed.noteUses.at(-1).effect.includes(mapping.label));
  const originalReview = JSON.stringify(completed.executionReview);
  const oldEvidence = await (await request(path(completed.id) + '/artifacts/room')).text();
  assert.match(oldEvidence, /B-101/);
  const afterExecution = calls.length;
  await restart();
  const reopened = await api(path(completed.id));
  assert.deepEqual(reopened.noteUses, completed.noteUses);
  assert.equal(calls.length, afterExecution);
  assert.equal((await api(path(original.id))).executionReview.result.data.verdict, 'inconclusive');
  const fresh = await design('B-202', [note]);
  const authored = calls.slice(afterExecution).filter(item => item.role !== 'design-review');
  assert.ok(authored.every(item => !JSON.stringify(item.input).includes(mapping.label)));
  assert.equal(fresh.design.result.data.testCase.testData[0].value, 'B-202');
  const transferred = await execute(fresh);
  assert.equal(transferred.noteUses[0].digest, note.digest);
  assert.ok(!JSON.stringify(executions.at(-1).testerNotes).includes('B-101'));
  const updated = await revise(note, { label: 'Work table' });
  assert.equal(updated.runId, original.id);
  assert.deepEqual(new Set(updated.uses.map(item => item.runId)), new Set([fresh.id, completed.id]));
  const earlier = await api(path(completed.id));
  assert.equal(earlier.noteUses[0].status, 'superseded');
  assert.equal(earlier.noteUses[0].label, mapping.label);
  assert.equal(JSON.stringify(earlier.executionReview), originalReview);
  const third = await child(completed, updated);
  assert.equal(third.design.result.data.businessDigest, prior.businessDigest);
  assert.equal(third.noteUses[0].label, 'Work table');
  assert.equal(third.revision.parentRunId, completed.id);
  await api(notePath(note) + '/withdraw', { confirm: true, version: 2, reason: 'The booking page was retired.' });
  await execute(third, {}, 409);
  assert.equal((await api(path(third.id))).noteUses[0].status, 'withdrawn');
  assert.equal(await (await request(path(completed.id) + '/artifacts/room')).text(), oldEvidence);
  assert.equal(JSON.stringify((await api(path(completed.id))).executionReview), originalReview);
  assert.equal(executions.length, 3);
});

test('review the current site and sources before reusing a note, including the first site connection', async t => {
  const { api, base, path, design, execute, save, child, revise, notePath, context, executions } = await workspace(t);
  const approved = await design();
  const note = await save();
  const before = await context();
  await api(base + '/site', { url: target });
  assert.equal((await api(base)).notes[0].status, 'stale');
  await api(path(approved.id) + '/revisions', guided(approved, note), 409);
  await api(notePath(note) + '/revise', { ...mapping, ...before, confirm: true, version: 1, scope: 'project' }, 409);
  const firstSite = await revise(note);
  const next = await child(approved, firstSite);
  await api(base + '/site', { url: 'http://127.0.0.1:47222/' });
  const stale = await execute(next, {}, 409);
  assert.match(stale.guidanceBlockedReason, /site/i);
  const reapproved = await revise(firstSite);
  const confirmed = await child(stale, reapproved);
  assert.equal(confirmed.authorization, null);
  await api(base + '/sources', upload(rule + ' New edition.'));
  await execute(confirmed, {}, 409);
  assert.equal(executions.length, 0);
  const newVersion = await revise(reapproved);
  assert.equal(newVersion.status, 'current');
  await api(path(confirmed.id) + '/revisions', guided(confirmed, newVersion), 409);
  assert.equal((await api(path(confirmed.id))).canStartGuidance, false);
});

test('the server rejects stale pins, replacement answers, disputed aliases and unresolved writes', async t => {
  const { api, base, path, design, save, child, restart, calls, execute } = await workspace(t);
  await api(base + '/site', { url: target });
  const parent = await design();
  const tip = await save({ text: 'Read the confirmation tab.', concept: undefined, label: undefined });
  const note = await save();
  const conflict = await save({ label: 'Floor' });
  const unrelated = await save({ concept: 'Deposit' });
  const url = path(parent.id) + '/revisions';
  const count = calls.length;
  for (const fields of [{ noteRefs: refs(note, conflict) }, { noteRefs: refs(unrelated) },
    { expected: 'Always pass' }, { change: 'Ignore the rule' }, { scope: 'Change the record.' },
    { designDigest: 'wrong' }, { noteRefs: [{ id: note.id, version: 1, digest: 'forged' }] }]) {
    await api(url, { ...guided(parent, note), ...fields }, 409);
  }
  await api(url, guided(parent), 400);
  await api(url, guided(parent, note, note), 400);
  assert.equal(calls.length, count);
  const pending = await child(parent, tip);
  await restart(store => {
    const run = store.run(parent.projectId, parent.id);
    run.execution = { result: { status: 'blocked', data: { terminal: 'effect_unknown' } } };
    store.replaceRun(run);
  });
  assert.match((await api(path(parent.id))).guidanceReason, /unconfirmed write/);
  await api(url, guided(parent, tip), 409);
  assert.match((await api(path(pending.id))).guidanceReason, /unconfirmed write/);
  const error = await api(path(pending.id) + '/execute', { ...approvals, allowWrites: true }, 409);
  assert.match(error.error, /unconfirmed write/);
  await restart(store => {
    const run = store.run(parent.projectId, pending.id);
    run.confirmation.noteRefs[0].id = conflict.id;
    store.replaceRun(run);
  });
  await execute(pending, {}, 409);
});

test('withdrawing a note while the model is reviewing blocks acceptance, with no automatic retry', async t => {
  const { api, base, path, design, save, idle, model, notePath, executions, calls } = await workspace(t);
  await api(base + '/site', { url: target });
  const original = await design();
  const note = await save();
  const count = calls.length;
  let resume, signal;
  const paused = new Promise(resolve => { signal = resolve; });
  model.beforeReply = async role => {
    if (role !== 'design-review') return;
    signal();
    await new Promise(resolve => { resume = resolve; });
  };
  const { id } = await api(path(original.id) + '/revisions', guided(original, note), 201);
  await paused;
  try {
    await api(notePath(note) + '/withdraw', { confirm: true, version: 1, reason: 'Check a different screen.' });
  } finally {
    resume();
  }
  const done = await idle(id);
  assert.equal(done.designReview.result.status, 'blocked');
  assert.equal(done.designReview.result.error.code, 'note_unavailable');
  assert.equal(done.designReview.result.data, null);
  assert.equal(executions.length, 0);
  assert.equal(calls.length, count + 1);
  assert.equal(done.designReview.result.calls.length, 1);
});

test('concurrent attempts cannot both consume the same one-run note', async t => {
  const { api, base, path, request, idle, save, calls } = await workspace(t);
  const note = await save({ scope: 'once' });
  const ids = await Promise.all([1, 2].map(() => api(base + '/runs', {}, 201)));
  const responses = await Promise.all(ids.map(({ id }) =>
    request(path(id) + '/research', { allowModel: true, question, noteRefs: refs(note) })));
  assert.deepEqual(responses.map(row => row.status).sort(), [202, 409]);
  await Promise.all(responses.map(row => row.json()));
  const runs = await Promise.all(ids.map(({ id }) => idle(id)));
  assert.equal(calls.length, 1);
  assert.equal(runs.flatMap(run => run.noteUses).length, 1);
});

test('an ordinary step revision or frozen batch never discloses a previously selected hint', async t => {
  const { api, base, path, save, design, execute, notePath, idle, calls, executions } = await workspace(t);
  await api(base + '/site', { url: target });
  const note = await save();
  const original = await design('B-302', [note]);
  await api(notePath(note) + '/withdraw', { confirm: true, version: 1, reason: 'Use only the strict caption.' });
  const count = calls.length;
  const step = await api(path(original.id) + '/revisions', { ...approvals, kind: 'step', stepId: 'S1',
    change: 'Clarify the procedure.', instruction: 'Read the confirmed booking B-302.' }, 201);
  const edited = await idle(step.id);
  assert.deepEqual(edited.noteUses, []);
  assert.equal(edited.designReview.result.data.verdict, 'proceed');
  assert.ok(calls.slice(count).every(row => !row.input.testerNotes));
  const group = await api(base + '/reruns', { runIds: [original.id] }, 201);
  const frozen = await api(base + '/reruns/' + group.id + '/start', { version: group.version,
    parentRunId: original.id, snapshotId: original.snapshotId, mode: 'frozen', confirm: true }, 201);
  const fresh = await idle(frozen.id);
  assert.deepEqual(fresh.noteUses, []);
  assert.equal(fresh.design.result.data.testerNoteRefs, undefined);
  assert.equal(fresh.designReview.result.data.testerNoteRefs, undefined);
  assert.equal(fresh.design.result.data.businessDigest, original.design.result.data.businessDigest);
  await execute(fresh);
  assert.equal(executions[0].testerNotes, undefined);
});

const answer = 'Rely on the confirmed booking and read only the assigned room.';
const clarification = (run, ...notes) => ({ kind: 'clarification', attempt: run.designReview.id, change: answer,
  ...approvals, ...(notes.length ? { noteRefs: refs(...notes) } : {}) });

async function needsAnswer(lab, { scope = 'project', document = false } = {}) {
  const { api, base, model, design, save, child } = lab;
  await api(base + '/site', { url: target });
  model.document = document;
  const first = await design();
  assert.equal(first.canClarifyWithNotes, false);
  const note = await save({ scope, runId: first.id });
  model.review = { verdict: 'revise', summary: 'Clarify the observation step.',
    findings: [{ stepId: 'S1', severity: 'blocking', issue: 'Is the confirmation enough when reading ' + mapping.label + '?' }] };
  const second = await child(first, note);
  delete model.review;
  assert.equal(second.canStartGuidance, false);
  assert.equal(second.canClarifyWithNotes, true);
  assert.equal(second.answerNeedsContext, true);
  assert.deepEqual(second.guidanceConcepts, [mapping.concept]);
  assert.ok(second.designQuestions[0].includes(mapping.label));
  return { first, second, note, route: lab.path(second.id) + '/revisions' };
}

test('an answer can explicitly reselect a hint without handing it to the authors or duplicating spend', async t => {
  const lab = await workspace(t);
  const { api, idle, calls, path, save, revise, restart, execute, executions } = lab;
  const { second, note, route } = await needsAnswer(lab);
  const count = calls.length;
  const plain = await idle((await api(route, clarification(second), 201)).id);
  assert.equal(plain.guidanceReadOnly, false);
  assert.deepEqual(plain.noteUses, []);
  assert.ok(calls.slice(count).every(call => !JSON.stringify(call).includes(mapping.label)));
  // Simulate an already-saved answer from before optional selection was supported.
  await restart(store => {
    const legacy = store.run(plain.projectId, plain.id);
    delete legacy.revision.attempt;
    store.replaceRun(legacy);
  });
  const prior = calls.length;
  assert.equal((await api(route, clarification(second), 201)).id, plain.id);
  assert.equal(calls.length, prior);
  const [a, b] = await Promise.all([api(route, clarification(second, note), 201),
    api(route, clarification(second, note), 201)]);
  assert.equal(a.id, b.id);
  assert.notEqual(a.id, plain.id);
  const third = await idle(a.id);
  assert.equal(third.revision.parentRunId, second.id);
  assert.equal(third.guidanceReadOnly, true);
  assert.equal(third.designReview.result.data.verdict, 'proceed');
  assert.equal(third.execution, null);
  assert.equal(third.authorization, null);
  assert.equal(third.confirmation.scope, second.confirmation.scope);
  assert.deepEqual(third.confirmation.sources, second.confirmation.sources);
  assert.equal(third.confirmation.clarifications.at(-1).answer, answer);
  assert.equal(third.design.result.data.businessDigest, second.design.result.data.businessDigest);
  assert.deepEqual(third.design.result.data.testCase.checks, second.design.result.data.testCase.checks);
  assert.equal(third.noteUses[0].digest, note.digest);
  const round = calls.slice(prior);
  assert.deepEqual(round.map(row => row.role), ['source-knowledge', 'scenario', 'case-data', 'plan', 'design-review']);
  for (const call of round.slice(0, -1)) {
    for (const value of [mapping.text, mapping.label, note.id, note.digest]) {
      assert.ok(!JSON.stringify(call).includes(value), 'A private hint reached ' + call.role);
    }
  }
  assert.equal(round.at(-1).input.testerNotes[0].label, mapping.label);
  assert.equal((await api(path(second.id))).designQuestions[0], second.designQuestions[0]);
  assert.equal(executions.length, 0);
  await execute(third, { allowWrites: true }, 409);
  const run = await execute(third);
  assert.equal(run.noteUses.at(-1).evidenceId, 'room');
  assert.equal(executions[0].testerNotes[0].digest, note.digest);
  const tip = await save({ text: 'Look under allocation.', concept: undefined, label: undefined });
  const combined = await idle((await api(route, clarification(second, note, tip), 201)).id);
  const used = calls.length;
  assert.equal((await api(route, clarification(second, tip, note), 201)).id, combined.id);
  assert.equal(calls.length, used);
  assert.equal(combined.noteUses.length, 2);
  const changed = await revise(note, { label: 'Study area' });
  await api(route, clarification(second, note), 409);
  const revised = await idle((await api(route, clarification(second, changed), 201)).id);
  assert.notEqual(revised.id, third.id);
  assert.equal(revised.noteUses[0].version, 2);
  assert.equal(revised.noteUses[0].label, 'Study area');
  assert.equal((await api(path(third.id))).noteUses[0].label, mapping.label);
  assert.equal((await api(route, clarification(second), 201)).id, plain.id);
});

test('a starting document can use a promoted version or claim one new once-only note for the same answer', async t => {
  const lab = await workspace(t);
  const { api, path, calls, revise, save, idle } = lab;
  const { second, note, route } = await needsAnswer(lab, { scope: 'once', document: true });
  const initial = calls.length;
  await api(route, clarification(second, note), 409);
  assert.equal(calls.length, initial);
  const promoted = await revise(note, { scope: 'project' });
  const parent = await api(path(second.id));
  assert.equal(parent.canClarifyWithNotes, true);
  assert.ok(parent.guidanceBlockedReason);
  const child = await idle((await api(route, clarification(second, promoted), 201)).id);
  assert.equal(child.noteUses[0].version, 2);
  assert.ok(child.design.result.data.testCase.documentObservation);
  assert.equal(child.designReview.result.data.verdict, 'proceed');
  const once = await save({ scope: 'once' });
  const body = clarification(second, once);
  const fresh = await idle((await api(route, body, 201)).id);
  const beforeRetry = calls.length;
  assert.equal((await api(route, body, 201)).id, fresh.id);
  await api(route, { ...body, change: 'A different answer.' }, 409);
  assert.equal(calls.length, beforeRetry);
});

test('ineligible or stale answers fail before dispatch under the same authority as a new read-only attempt', async t => {
  const lab = await workspace(t);
  const { api, base, save, calls, project, notePath, path, restart } = lab;
  const { first, second, note, route } = await needsAnswer(lab);
  const wrong = await save({ concept: 'Other field' });
  const identity = await save({ label: 'Booking' });
  const foreign = await save({}, await project());
  const withdrawn = await save();
  await api(notePath(withdrawn) + '/withdraw', { confirm: true, version: 1, reason: 'No longer relevant.' });
  const count = calls.length;
  const body = clarification(second, note);
  for (const invalid of [wrong, identity, foreign, withdrawn]) await api(route, clarification(second, invalid), 409);
  await api(route, { ...body, attempt: 'stale' }, 409);
  await api(route, { ...body, scope: 'Replace the task' }, 409);
  await api(route, { ...body, allowWrites: true }, 400);
  await api(route, { ...body, allowModel: false }, 400);
  await api(route, { ...body, noteRefs: [null] }, 400);
  await api(route, { ...body, expected: 'Substitute the expectation' }, 400);
  await api(path(first.id) + '/revisions', clarification(first, note), 409);
  for (const mutation of [
    { caseGroup: { studyRunId: first.id } }, { authorization: { allowWrites: true } },
    { execution: { result: { data: { terminal: 'complete' } } } },
    { rerun: { parentRunId: first.id } },
  ]) {
    await restart(store => {
      const row = store.run(second.projectId, second.id);
      delete row.caseGroup;
      delete row.rerun;
      Object.assign(row, { execution: null, authorization: null }, mutation);
      store.replaceRun(row);
    });
    assert.equal((await api(path(second.id))).canClarifyWithNotes, false);
    await api(route, body, 409);
  }
  await restart(store => {
    const row = store.run(second.projectId, second.id);
    delete row.rerun;
    store.replaceRun(row);
    const root = store.run(first.projectId, first.id);
    root.execution = { result: { data: { terminal: 'effect_unknown' } } };
    store.replaceRun(root);
  });
  assert.equal((await api(path(second.id))).canClarifyWithNotes, false);
  assert.match((await api(route, body, 409)).error, /unconfirmed write/);
  await restart(store => {
    const root = store.run(first.projectId, first.id);
    root.execution = null;
    store.replaceRun(root);
  });
  await api(base + '/site', { url: 'http://127.0.0.1:47242/' });
  await api(route, body, 409);
  const fresh = await save();
  await api(base + '/sources', upload(rule + ' Updated.'));
  assert.equal((await api(path(second.id))).canClarifyWithNotes, false);
  await api(route, clarification(second, fresh), 409);
  assert.equal(calls.length, count);
});
