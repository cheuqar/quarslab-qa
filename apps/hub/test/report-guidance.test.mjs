import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { digest } from '../../../engine/contracts.mjs';
import { createEngine } from '../../../engine/index.mjs';
import { sha256 } from '../../../knowledge/index.mjs';
import { createReports } from '../reports.mjs';
import { openStore } from '../store.mjs';

const seal = row => ({ ...row, digest: digest(row) });
const operation = (data, calls = []) => ({ result: { status: 'ok', data, calls } });

async function savedCase(t, startingDocument) {
  const directory = await mkdtemp(join(tmpdir(), 'guided-report-'));
  const store = await openStore(directory);
  t.after(async () => { store.close(); await rm(directory, { recursive: true, force: true }); });
  const rule = 'Standard parcels are collected at Window 4.';
  const doc = { id: randomUUID(), title: 'Collection instructions', version: 1, sha256: sha256(rule) };
  const snapshot = { id: randomUUID(), number: 1, sources: [doc] };
  const project = { id: randomUUID(), name: 'Parcel centre', snapshots: [snapshot] };
  const run = { id: randomUUID(), projectId: project.id, snapshotId: snapshot.id, research: [] };
  store.insertProject(project);
  await store.saveOriginal(project.id, doc.sha256, Buffer.from(rule));
  const source = { ...doc, id: 'S1', documentId: doc.id, text: rule, locator: { startLine: 1, endLine: 1 } };
  const note = seal({ id: randomUUID(), version: 1, projectId: project.id, snapshotId: snapshot.id, siteRevision: 'first-site',
    concept: 'Collection location', label: 'Pickup counter', text: 'Personal phrase about the service desk.', action: 'created' });
  const testerNoteRefs = [{ id: note.id, version: note.version, digest: note.digest }];
  const confidential = [note.text, note.id, note.digest];
  const privateText = confidential.join(' ');
  store.appendNote(note);
  run.confirmation = { scope: 'Check parcel PK-8.', noteRefs: testerNoteRefs, sources: [source] };
  const heading = 'Parcel details';
  const testCase = {
    title: 'Where should the recipient collect the parcel?', testData: [{ name: 'Parcel ID', value: 'PK-8' }], preconditions: [],
    checks: [{ id: 'C1', concept: note.concept, title: 'Collection location', evidenceScope: 'browser_observation',
      expected: 'Window 4', citations: [{ ...source, quote: rule }] }],
    ...(startingDocument ? { documentObservation: { heading, outcomes: [{ checkId: 'C1', label: note.concept }] } }
      : { readTarget: { subjects: ['Parcel ID'], heading } }),
  };
  const design = seal({ projectId: project.id, runId: run.id, sourceInputDigest: digest([source]), testCase, testerNoteRefs });
  run.design = operation(design);
  const decision = { designDigest: design.digest, verdict: 'proceed', findings: [], summary: privateText, testerNoteRefs };
  const designReview = { ...decision, reviewDigest: digest(decision) };
  run.designReview = operation(designReview);
  const origin = 'http://127.0.0.1:16987';
  const url = origin + '/parcel';
  const authorization = { projectId: project.id, runId: run.id, designDigest: design.digest, allowWrites: false,
    allowedActions: [], url, sitePolicy: { origin, startPaths: ['/parcel'], revision: note.siteRevision } };
  run.authorization = authorization;
  const artifactDir = store.artifactDir(project.id, run.id);
  await mkdir(join(artifactDir, 'browser'), { recursive: true });
  async function save(id, path, mime, content) {
    const bytes = Buffer.from(content);
    await writeFile(join(artifactDir, path), bytes);
    return { id, path, mime, bytes: bytes.length, sha256: sha256(bytes) };
  }
  const snapshotId = randomUUID();
  const browser = await save(snapshotId, 'browser/parcel.json', 'application/json', JSON.stringify({
    url, title: heading, controls: [], topHeadings: [heading],
    text: 'Parcel ID\tPK-8\nPickup counter\tWindow 2\nEntrance\tWindow 4',
    recordFields: [{ label: 'Parcel ID', value: 'PK-8' }, { label: note.label, value: 'Window 2' }, { label: 'Entrance', value: 'Window 4' }],
  }));
  const journal = await save('execution-events', 'browser/events.jsonl', 'text/plain', [
    { sequence: 1, kind: 'open', runId: run.id, url, allowWrites: false },
    { sequence: 2, kind: 'observation', evidenceId: snapshotId, url },
    { sequence: 3, kind: 'close', unknownWrite: false },
  ].map(item => JSON.stringify(item)).join('\n'));
  const execution = { projectId: project.id, runId: run.id, authorizationDigest: digest(authorization), designDigest: design.digest,
    terminal: 'complete', closure: { status: 'closed' }, artifacts: [browser, journal], actions: [], testerNoteRefs,
    observations: [{ id: snapshotId, sequence: 1, evidence: browser }],
    checks: [{ checkId: 'C1', status: 'observed', evidenceIds: [snapshotId], observed: privateText }] };
  run.execution = operation(execution, [{ role: 'browser-execution', testerNoteRefs }]);
  const engine = createEngine({ model: { async complete({ role, messages }) {
    assert.equal(role, 'execution-review');
    const { reviewData } = JSON.parse(messages[1].content);
    const observation = (reviewData.readBindings ?? reviewData.documentObservation.outcomes)[0];
    const review = { summary: privateText, checks: [{ checkId: 'C1', verdict: 'fail', observation, reason: privateText,
      evidenceIds: [observation.snapshot], conditions: { status: 'confirmed', data: [], reason: 'The parcel number matches.' } }] };
    return { text: JSON.stringify(review), receipt: { role, provider: 'offline-test' } };
  } } });
  const result = await engine.reviewExecution({ run, project, authorization, design, designReview, execution, artifactDir,
    testerNotes: [note], testerNoteRefs, checkAuthority: () => [note] });
  assert.equal(result.data?.verdict, 'fail', JSON.stringify(result));
  run.executionReview = { result };
  store.insertRun(run);
  const reports = createReports({ store, directory, projectKnowledge: { async open() { return 'verified'; } } });
  const prepare = () => reports.prepare(project.id, 'local-test-session', {
    runIds: [run.id], evidence: run.execution ? [{ runId: run.id, evidenceId: snapshotId }] : [],
  }, () => {});
  return { prepare, confidential, store, note, run, artifactDir };
}

for (const starting of [false, true]) {
  test('share a verified tester label without private commentary or note identifiers on a ' +
    (starting ? 'starting document' : 'read-only record'), async t => {
    const { prepare, confidential, store, note, run, artifactDir } = await savedCase(t, starting);
    const first = await prepare();
    const [record] = first.manifest.cases;
    assert.equal(record.executionStatus, 'fail');
    assert.equal(record.testerGuidance, 'measured');
    assert.deepEqual(record.checks[0].testerGuidance, { method: 'tester_confirmed_label',
      version: 1, field: 'Collection location', label: 'Pickup counter' });
    assert.equal(record.checks[0].reviewedQuote, 'Pickup counter\nWindow 2');
    assert.match(first.html.toString(), /Note version 1 identified “Collection location” as “Pickup counter” on the page/);
    for (const value of confidential) {
      assert.ok(!first.html.includes(value));
      assert.ok(!JSON.stringify(first.manifest).includes(value));
    }
    const { digest: previousDigest, ...content } = note;
    store.appendNote(seal({ ...content, previousDigest, action: 'withdrawn', version: 2, reason: 'Removed for future use.' }));
    assert.deepEqual((await prepare()).manifest, first.manifest);

    const claim = run.executionReview.result.data.checks[0].observation;
    claim.testerNote.version = 2;
    store.replaceRun(run);
    const [forged] = (await prepare()).manifest.cases;
    assert.equal(forged.executionStatus, 'inconclusive');
    assert.equal(forged.testerGuidance, 'unverified');
    assert.equal(forged.checks[0].testerGuidance, undefined);
    claim.testerNote.version = 1;
    store.replaceRun(run);
    await writeFile(join(artifactDir, 'browser/events.jsonl'), 'changed');
    const [altered] = (await prepare()).manifest.cases;
    assert.equal(altered.resultVerdict, 'fail');
    assert.equal(altered.executionStatus, 'inconclusive');
    assert.equal(altered.testerGuidance, 'unverified');
    assert.equal(altered.checks[0].testerGuidance, undefined);
    assert.equal(altered.checks[0].reviewedQuote, '');

    run.executionReview = operation({ verdict: 'inconclusive', designDigest: run.design.result.data.digest, checks: [] });
    store.replaceRun(run);
    assert.equal((await prepare()).manifest.cases[0].testerGuidance, 'provided');
    delete run.execution;
    delete run.executionReview;
    store.replaceRun(run);
    assert.equal((await prepare()).manifest.cases[0].testerGuidance, 'selected');
  });
}
