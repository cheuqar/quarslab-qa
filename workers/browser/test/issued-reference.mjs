import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { digest } from '../../../engine/contracts.mjs';
import { executeBrowser, reviewExecutionEvidence } from '../../../engine/execution.mjs';
import { createBrowserWorker } from '../client.mjs';
import { sitePolicy } from '../policy.mjs';

const token = 'isolated-issued-reference-worker-0000';
const workerEntry = process.env.ASTRA_SITE_TEST_WORKER_ENTRY || fileURLToPath(new URL('../server.mjs', import.meta.url));

test('isolated Chromium issued-reference controls and independent review', { timeout: 120_000 }, async t => {
  const directory = await mkdtemp(join(resolve(process.env.ASTRA_SITE_TEST_EVIDENCE_DIR || tmpdir()), 'issued-reference-'));
  const worker = fork(workerEntry, [], { env: { ...process.env,
    ASTRA_PERSONAL_MODE: '1', ASTRA_BROWSER_HOST: '127.0.0.1', ASTRA_BROWSER_PORT: '0', ASTRA_BROWSER_TOKEN: token,
    ASTRA_BROWSER_TOKEN_FILE: '', ASTRA_BROWSER_POLICY: '', ASTRA_BROWSER_SPOOL: join(directory, 'worker'), ASTRA_BROWSER_RECORD_VIDEO: '0',
  }, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  t.after(async () => {
    if (worker.exitCode !== null || worker.signalCode !== null) return;
    const done = once(worker, 'exit');
    worker.kill();
    await done;
  });
  const [ready] = await Promise.race([once(worker, 'message'), once(worker, 'exit').then(() => { throw Error('Worker exited before readiness.'); })]);
  const browser = createBrowserWorker({ endpoint: 'http://127.0.0.1:' + ready.port, token });

  async function scenario(name, variant) {
    const traffic = [];
    const reference = variant.reference || 'Q_' + randomUUID();
    const field = variant.label || 'Work order reference';
    const note = 'DUMMY-WORK-NOTE';
    const details = id => '<dl><dt>' + field + '</dt><dd>' + id + '</dd>'
      + (variant.fieldProof ? '<dt>Work note</dt><dd>' + note + '</dd>' : '')
      + (variant.ambiguous ? '<dt>' + field + '</dt><dd>OTHER-1</dd>' : '') + '</dl>';
    const service = createServer((req, res) => {
      traffic.push(req.method + ' ' + req.url);
      const url = new URL(req.url, 'http://example.test');
      const send = (status, html) => res.writeHead(status, { 'Content-Type': 'text/html' }).end(html);
      const save = '<form method="post" action="/commit">'
        + (variant.fieldProof ? '<label>Work note<input name="note" value="' + note + '"></label>' : '')
        + '<button>Save work</button></form>';
      let lookup = '<form action="/find" method="' + (variant.postLookup ? 'post' : 'get') + '">'
        + '<label>' + field + '<input name="key" type="' + (variant.password ? 'password' : 'text') + '"></label>'
        + (variant.secondParam ? '<input type="hidden" name="other" value="changed">' : '')
        + '<button>Find work</button></form>';
      if (variant.background) lookup += '<script>document.querySelector("[name=key]").oninput = (ev) => fetch("/find?transformed=prefix-" + ev.target.value).catch(() => {});</script>';
      if (url.pathname === '/') return send(200, '<h1>Work intake</h1>' + (variant.known ? details(reference) : '') + save
        + (variant.scoped ? '<a href="/find-form">Find work order</a>' : ''));
      if (url.pathname === '/commit') return send(variant.status || 201,
        '<h1>' + (variant.noConfirmation ? 'Unexpected result' : 'Work order created') + '</h1>' + details(reference)
        + (variant.scoped ? '<a href="/find-form">Find work order</a>' : '<a href="/find">Find work order</a>')
        + save + (variant.samePage ? lookup : ''));
      if (variant.scoped && url.pathname === '/find-form') {
        return send(200, '<h1>Find a work order</h1>' + lookup + '<a href="/find?key=OTHER-1">Other record</a>');
      }
      if (url.pathname === '/find' && url.searchParams.has('key')) {
        return send(200, '<h1>Work order details</h1>' + details(variant.wrongRecord ? 'WRONG-9' : url.searchParams.get('key')));
      }
      return send(200, '<h1>Find a work order</h1>' + lookup);
    });
    service.listen(0, '127.0.0.1');
    await once(service, 'listening');
    const origin = 'http://127.0.0.1:' + service.address().port;
    const policy = sitePolicy({ origin, startPaths: ['/'], readPaths: ['/find', '/elsewhere', '/find-form'],
      writePaths: variant.scoped ? ['/commit'] : ['/commit', '/find'],
      ...(variant.scoped ? { issuedReferencePath: '/find' } : {}) });
    const run = { id: randomUUID(), projectId: 'orders' };
    const project = { id: run.projectId };
    const testCase = { preconditions: [], testData: variant.fieldProof ? [{ name: 'Work note', value: note }] : [],
      checks: [{ id: 'C1' }, { id: 'C2' }, ...(variant.fieldProof ? [{ id: 'C3' }] : [])],
      sameRecordLookup: { saveCheckId: 'C1', readbackCheckId: variant.fieldProof ? 'C3' : 'C2', confirmationQuote: 'Work order created' } };
    const design = { runId: run.id, projectId: project.id, scenario: {}, testCase };
    design.digest = digest(design);
    const authorization = { runId: run.id, projectId: project.id, designDigest: design.digest,
      url: origin + '/', sitePolicy: policy, allowedActions: ['click', 'fill', 'press'], allowWrites: true, allowSameRecordLookup: !variant.noConsent };
    const context = { project, run, design, designReview: { designDigest: design.digest, verdict: 'proceed' },
      authorization, artifactDir: join(directory, name) };
    let fillOption;
    let sourceId;
    let outcomeId;
    let opened = false;
    let execution;
    let rejected;
    try {
      if (variant.scoped) {
        const negative = await browser.open({ url: origin + '/', policy, runId: randomUUID(),
          allowedActions: ['click', 'fill'], allowWrites: false, artifactDir: join(directory, name + '-unissued') });
        try {
          async function act(type, name, value) {
            const state = await negative.observe();
            const control = state.controls.find(control => control.name === name);
            return negative.act({ type, target: control.ref, ...(value ? { value } : {}) });
          }
          assert.equal((await act('click', 'Find work order')).status, 'performed');
          assert.equal((await act('fill', field, reference)).status, 'blocked');
          assert.equal((await act('click', 'Other record')).status, 'blocked');
          assert.ok(traffic.every(item => !item.includes('?')));
        } finally {
          await negative.close();
        }
      }
      try {
        execution = await executeBrowser(context, browser, (_role, input, validate) => {
          opened = true;
          const { current, sameRecordInputs, lookupPending, actionHistory } = input;
          const click = name => validate({ action: { type: 'click', target: current.controls.find(c => c.name === name).ref } });
          function finish() {
            return validate({ done: true, checks: [
              { checkId: 'C1', status: 'observed', observed: 'Observed original save outcome.', evidenceIds: [sourceId] },
              { checkId: 'C2', status: outcomeId ? 'observed' : 'unobserved', observed: 'Readback result.', evidenceIds: outcomeId ? [outcomeId] : [] },
              ...(variant.fieldProof ? [{ checkId: 'C3', status: 'observed', observed: 'Reopened business field.', evidenceIds: [outcomeId] }] : []),
            ] });
          }
          if (current.url === origin + '/') return click('Save work');
          if (current.url === origin + '/commit') {
            sourceId ??= current.id;
            assert.equal(sameRecordInputs.length, 0);
            if (variant.replay && actionHistory.length === 1) return click('Save work');
            return click('Find work order');
          }
          if (current.text.startsWith('Work order details')) {
            outcomeId = current.id;
            return finish();
          }
          if (lookupPending) return click('Find work');
          if (actionHistory.some(row => row.issuedReference)) return finish();
          fillOption = sameRecordInputs[0];
          if (!fillOption) return finish();
          const { target, ...issuedReference } = fillOption;
          // Neither the model nor a saved design supplies the literal value as an input.
          assert.throws(() => validate({ action: { type: 'fill', target, value: reference } }), /literal synthetic/);
          assert.throws(() => validate({ action: { type: 'fill', target, value: reference, issuedReference } }), /without a value/);
          assert.throws(() => validate({ action: { type: 'fill', target, issuedReference: { ...issuedReference, sourceEvidenceId: randomUUID() } } }), /offered/);
          assert.throws(() => validate({ action: { type: 'fill', target, issuedReference: { ...issuedReference, label: 'Unrelated ID' } } }), /offered/);
          return validate({ action: { type: 'fill', target, issuedReference } });
        });
      } catch (error) {
        rejected = error;
        if (variant.status === 500 || variant.replay || variant.secondParam) execution = error.data;
        else if (!variant.noConsent) throw error;
      }
      if (variant.noConsent) {
        assert.match(rejected?.message, /explicit authorization/);
        assert.equal(opened, false);
        assert.deepEqual(traffic, []);
        return;
      }
      assert.equal(traffic.filter(event => event.startsWith('POST ')).length, 1);
      if (variant.status === 500) assert.equal(execution.terminal, 'effect_unknown');
      if (variant.replay) assert.equal(execution.actions.at(-1).status, 'blocked');
      if (variant.secondParam) assert.match(execution.actions.at(-1).message, /did not produce a verified read response/);
      const positive = !variant.noInput && !variant.replay && !variant.secondParam && variant.status !== 500;
      if (positive) {
        assert.ok(outcomeId);
        assert.equal(fillOption.sourceEvidenceId, sourceId);
        assert.deepEqual(traffic.filter(event => event.includes('?')), ['GET /find?key=' + encodeURIComponent(reference)]);
      } else {
        assert.equal(outcomeId, undefined);
        assert.equal(traffic.filter(event => event.includes('?')).length, 0);
        if (variant.noInput) assert.equal(fillOption, undefined);
      }
      if (variant.tamper) {
        const original = execution.artifacts.find(artifact => artifact.id === 'execution-events');
        const filename = join(context.artifactDir, original.path);
        await writeFile(filename, `${await readFile(filename, 'utf8')}\n`);
      }
      const outcome = await reviewExecutionEvidence({ ...context, execution }, (_role, input, validate) => {
        const same = input.reviewData.sameRecord;
        if (positive && !variant.tamper) {
          assert.equal(same?.sourceEvidenceId, sourceId);
          assert.equal(same?.readbackEvidenceId, outcomeId);
          assert.equal(same?.value, reference);
          assert.equal(same?.matches, !variant.wrongRecord);
        } else assert.equal(same, null);
        const check = { checkId: 'C2', verdict: 'pass', reason: 'Independent proposed identity match.',
          conditions: { status: 'confirmed', reason: 'Exact reference.', data: [] },
          observation: { id: outcomeId ?? sourceId, quote: outcomeId ? 'Work order details' : 'Work order created' },
          evidenceIds: outcomeId ? [outcomeId] : sourceId ? [sourceId] : [] };
        if (variant.fieldProof) {
          const { sameRecordProof, observations, inputs, readbackFields } = input.reviewData;
          const handleOf = id => observations.find(observation => observation.id === id).handle;
          assert.equal(sameRecordProof.preSaveSnapshot, handleOf(same.saveInputsEvidenceId));
          assert.equal(sameRecordProof.issuedReferenceSnapshot, handleOf(sourceId));
          assert.equal(sameRecordProof.lookupInputSnapshot, handleOf(same.filledEvidenceId));
          assert.equal(sameRecordProof.reopenedSnapshot, handleOf(outcomeId));
          const [handle] = sameRecordProof.preSaveInputHandles;
          assert.equal(inputs.find(input => input.handle === handle).control, 'Work note');
          const [field] = readbackFields;
          assert.equal(field.label, 'Work note');
          const complete = { ...check,
            conditions: { ...check.conditions, data: [{ name: 'Work note', handle }] },
            readbackFields: [{ name: 'Work note', field: field.handle, reason: 'The saved and read-back note match.' }] };
          if (input.correction) {
            assert.equal(input.correction.length, 1);
            assert.equal(input.correction[0].checkId, 'C2');
            assert.equal(input.correction[0].code, 'missing_input_bindings');
            assert.match(input.correction[0].evidenceToCheck, /issued reference is separate/);
            for (const [proposal, code] of [
              [check, 'missing_input_bindings'],
              [{ ...complete, readbackFields: [] }, 'missing_readback_fields'],
              [{ ...complete, conditions: { ...complete.conditions, data: [{ name: 'Work note', handle: 'I999' }] } }, 'unknown_input_handle'],
              [{ ...complete, readbackFields: [{ ...complete.readbackFields[0], field: 'F999' }] }, 'invalid_readback_field'],
              [{ ...complete, observation: { id: sourceId, quote: 'Work order created' }, evidenceIds: [sourceId] }, 'wrong_readback_snapshot'],
            ]) assert.equal(validate({ checks: [proposal] }).issues[0]?.code, code);
            return validate({ checks: [complete] });
          }
          const save = { checkId: 'C1', verdict: 'inconclusive', reason: 'Outside this control.', evidenceIds: [] };
          const fields = { ...complete, checkId: 'C3' };
          const confirmationOnly = { ...fields, observation: { id: sourceId, quote: 'Work order created' }, evidenceIds: [sourceId] };
          assert.equal(validate({ checks: [save, check, confirmationOnly] }).issues[1].code, 'wrong_readback_snapshot');
          return validate({ checks: [save, check, fields] });
        }
        return validate({ checks: [{ checkId: 'C1', verdict: 'inconclusive', reason: 'Outside this control.', evidenceIds: [] }, check] });
      });
      assert.equal(outcome.checks[1].verdict, positive && !variant.tamper && !variant.wrongRecord ? 'pass' : 'inconclusive');
      if (variant.fieldProof) assert.equal(outcome.checks[2].verdict, 'pass');
    } finally {
      await new Promise(done => service.close(done));
    }
  }

  for (const [name, variant] of [
    ['scoped lookup path accepts only the reference issued in this run', { scoped: true }],
    ['repair readback procedure using exact pre-save and reopened field handles', { fieldProof: true }],
    ['prefixed reference and blocked background traffic', { background: true }],
    ['different UUID form', { reference: randomUUID(), samePage: true }],
    ['no replay after save', { replay: true }],
    ['missing consent', { noConsent: true }],
    ['ambiguous label', { ambiguous: true, noInput: true }],
    ['existing reference', { known: true, noInput: true }],
    ['unconfirmed HTTP 200', { status: 200, noConfirmation: true, noInput: true }],
    ['unknown POST result', { status: 500 }],
    ['sensitive label', { label: 'Password reference', noInput: true }],
    ['sensitive control', { password: true, noInput: true }],
    ['POST lookup form', { postLookup: true, noInput: true }],
    ['additional parameter denied', { secondParam: true }],
    ['wrong reopened record', { wrongRecord: true }],
    ['modified action journal', { tamper: true }],
  ]) await t.test(name, () => scenario(name, variant));
  t.diagnostic('Isolated evidence: ' + directory);
});
