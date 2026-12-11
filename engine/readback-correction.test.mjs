import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { sitePolicy } from '../workers/browser/policy.mjs';
import { digest } from './contracts.mjs';
import { createEngine } from './index.mjs';

async function savedRun(t, { matchingReadback }) {
  const artifactDir = await mkdtemp(join(tmpdir(), 'qa-review-correction-'));
  t.after(() => rm(artifactDir, { recursive: true, force: true }));
  await mkdir(join(artifactDir, 'browser'));
  const origin = 'http://localhost:8080';
  const project = { id: 'practice' };
  const run = { id: 'booking-test', projectId: project.id };
  const design = { runId: run.id, projectId: project.id, scenario: {}, testCase: {
    testData: [{ name: 'room', value: 'Auditorium' }, { name: 'contact', value: 'Practice team' },
      { name: 'deposit', value: '12.50' }],
    preconditions: [], checks: [{ id: 'Save' }, { id: 'Readback' }],
    sameRecordLookup: { saveCheckId: 'Save', readbackCheckId: 'Readback', confirmationQuote: 'Reservation saved' },
  } };
  design.digest = digest(design);
  const authorization = {
    url: origin + '/', allowSameRecordLookup: true,
    sitePolicy: sitePolicy({ origin, startPaths: ['/'], readPaths: ['/find'], writePaths: ['/reserve'] }),
  };
  const reference = 'SYNTHETIC-R249';
  const write = { state: 'responded', httpStatus: 201, rendered: true, url: origin + '/reserve' };
  const issuedReference = { label: 'Reservation ID', sourceEvidenceId: 'saved' };
  const lookup = { ...issuedReference, state: 'responded', httpStatus: 200, url: origin + '/find' };
  const control = (id, name, role, extra) => ({ ref: id, name, role, ...extra });
  const lookupControl = (id, value) => control(id, 'Reservation ID', 'textbox', { value, lookup: { action: lookup.url } });
  const fields = contact => [
    ['Reservation ID', reference], ['Room', 'Auditorium'], ['Contact', contact],
    ['Projected booking total', 'USD 12.50'], ['Unrelated note', 'Practice team'],
  ].map(([label, value]) => ({ label, value }));
  const snapshots = [
    ['before', '/', 'Reservation details', [
      control('room-input', 'Room', 'textbox', { value: 'Auditorium' }),
      control('contact-input', 'Contact', 'textbox', { value: 'Practice team' }),
      control('deposit-input', 'Deposit', 'textbox', { value: '12.50' }),
      control('unrelated-input', 'Unrelated note', 'textbox', { value: 'A different note' }),
      control('save', 'Reserve', 'button'),
    ]],
    ['saved', '/reserve', 'Reservation saved', [control('leave', 'Find', 'link')], fields('Practice team')],
    ['find', '/find', 'Find reservation', [lookupControl('reference', '')]],
    ['entered', '/find', 'Find reservation', [lookupControl('filled', reference), control('submit-find', 'Find', 'button')]],
    ['readback', '/find', 'Reservation details reopened', [], fields(matchingReadback ? 'Practice team' : 'Other contact')],
  ];
  const artifacts = [];
  const observations = [];
  const actions = [];
  const events = [{ kind: 'open', runId: run.id, url: authorization.url, allowSameRecordLookup: true }];
  async function artifact(id, path, body, mime = 'application/json') {
    await writeFile(join(artifactDir, path), body);
    const item = { id, path, mime, sha256: createHash('sha256').update(body).digest('hex') };
    artifacts.push(item);
    return item;
  }
  function act(type, target, beforeEvidenceId, afterEvidenceId, results = {}, value) {
    if (results.write) events.push({ kind: 'write-intent' });
    const workerSequence = events.length + 1;
    events.push({ sequence: workerSequence, kind: 'action', type, target, status: 'performed', ...results });
    actions.push({ workerSequence, action: { type, target, value }, beforeEvidenceId, afterEvidenceId, status: 'performed', ...results });
  }
  for (const [id, path, text, controls, recordFields] of snapshots) {
    if (id === 'saved') act('click', 'save', 'before', id, { write });
    if (id === 'find') act('click', 'leave', 'saved', id);
    if (id === 'entered') act('fill', 'reference', 'find', id, { issuedReference }, reference);
    if (id === 'readback') act('click', 'submit-find', 'entered', id, { lookup });
    events.push({ kind: 'observation', evidenceId: id });
    const evidence = await artifact(id, 'browser/' + id + '.json', JSON.stringify({ url: origin + path, text, controls, recordFields }));
    observations.push({ id, sequence: observations.length + 1, evidence });
  }
  await artifact('execution-events', 'browser/events.jsonl', events.map(event => JSON.stringify(event)).join('\n'), 'application/x-ndjson');
  return { artifactDir, project, run, design, authorization,
    execution: { runId: run.id, projectId: project.id, designDigest: design.digest, authorizationDigest: digest(authorization),
      artifacts, observations, actions, checks: [], terminal: 'complete', closure: { status: 'closed' } },
  };
}

for (const [mode, expectedCode] of [
  ['exact pair', undefined],
  ['unrelated formatted amount', 'readback_input_not_established'],
  ['wrong field with equal value', 'readback_field_label_mismatch'],
  ['unsupported missing field', 'missing_readback_input'],
]) test('focused readback correction: ' + mode, async t => {
  const fixture = await savedRun(t, { matchingReadback: mode !== 'unsupported missing field' });
  const requests = [];
  const reviewed = await createEngine({
    model: { async complete({ messages }) {
      const { reviewData, correction } = JSON.parse(messages[1].content);
      requests.push(correction);
      const before = name => reviewData.inputs.find(input => input.names.includes(name)
        && reviewData.sameRecordProof.preSaveInputHandles.includes(input.handle)).handle;
      const field = label => reviewData.readbackFields.find(entry => entry.label === label).handle;
      const check = (checkId, snapshot, quote) => ({
        checkId, verdict: 'pass', reason: 'The current reservation is visible.', evidenceIds: [snapshot],
        observation: { snapshot, quote },
        conditions: { status: 'confirmed', reason: 'Verified snapshot.', data: [{ name: 'room', handle: before('room') }] },
      });
      const readback = check('Readback', reviewData.sameRecordProof.reopenedSnapshot, 'Reservation details reopened');
      readback.readbackFields = [{ name: 'room', field: field('Room'), reason: 'The room matches.' }];
      const checks = correction ? [readback] : [check('Save', reviewData.sameRecordProof.issuedReferenceSnapshot, 'Reservation saved'), readback];
      if (correction) {
        assert.equal(correction.length, 1);
        assert.equal(correction[0].code, 'missing_readback_input');
        assert.equal(correction[0].name, 'contact');
        assert.match(correction[0].evidenceToCheck, /Add only the missing name/);
        assert.match(correction[0].evidenceToCheck, /return inconclusive/);
        assert.deepEqual(correction[0].exactCorroboration, {
          retainedInputs: [{ name: 'room', handle: before('room') }],
          retainedFields: [{ name: 'room', field: field('Room') }],
          eligiblePairs: mode === 'unsupported missing field' ? [] : [{ handle: before('contact'), field: field('Contact') }],
        });
        if (mode !== 'unsupported missing field') {
          readback.conditions.data.push({ name: 'contact', handle: before('contact') });
          const label = mode === 'wrong field with equal value' ? 'Unrelated note' : 'Contact';
          readback.readbackFields.push({ name: 'contact', field: field(label), reason: 'Compare visible contact evidence.' });
        }
        if (mode === 'unrelated formatted amount') {
          readback.conditions.data.push({ name: 'deposit', handle: before('deposit') });
          readback.readbackFields.push({ name: 'deposit', field: field('Projected booking total'), reason: 'These appear to be the same amount.' });
        }
      }
      return { receipt: { provider: 'test-fixture' }, text: JSON.stringify({ summary: 'Reviewed reservation.', checks }) };
    } },
  }).reviewExecution(fixture);
  assert.equal(reviewed.status, 'ok');
  assert.equal(requests.length, 2);
  assert.equal(reviewed.data.checks[0].verdict, 'pass');
  assert.equal(reviewed.data.checks[1].verdict, expectedCode ? 'inconclusive' : 'pass');
  assert.equal(reviewed.data.issues?.[0].code, expectedCode);
  assert.deepEqual(reviewed.data.diagnostics.rejectedProposals.map(({ code }) => code),
    ['missing_readback_input', ...(expectedCode ? [expectedCode] : [])]);
  assert.equal(reviewed.data.diagnostics.authoritative, false);
  assert.equal(JSON.stringify(reviewed.data).includes('eligiblePairs'), false);
});
