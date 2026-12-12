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
import { digest, readAdmission } from './contracts.mjs';
import { createEngine } from './index.mjs';
import { captionBinding, checkReadAction, readBindings } from './read-bindings.mjs';

const rule = 'For the annual cycle the registered custodian of archive AC-8 is Oak Team.';
const project = { id: 'collections' };
const run = { id: 'discovery', projectId: project.id };
const key = { name: 'Archive reference', value: 'AC-8' };
const plan = {
  title: 'Read the custodial assignment',
  preconditions: ['The tester confirms the annual cycle applies.'],
  testData: [key, { name: 'Cycle', value: 'Annual' }],
  readTarget: { subjects: [key.name], heading: 'Assignment' },
  checks: [{ id: 'C1', title: 'Custodian', concept: 'Registered custodian', fieldRole: 'Custodian', observation: 'Read the current assignment.',
    expected: 'The registered custodian is Oak Team.', evidenceScope: 'browser_observation' }],
};
const expectedField = { label: 'Custodian', value: 'Oak Team' };
const decoy = { label: 'Clerk', value: 'Oak Team' };
const subject = { label: 'Archive ID', value: 'AC-8' };
const row = (ref, field) => ({ ref, name: 'Review', role: 'link', rowFields: [field] });

test('bind a unique caption without reading the expected or observed value', () => {
  const concept = plan.checks[0].concept;
  assert.deepEqual(captionBinding(concept, [{ label: 'Custodian', get value() { throw Error('leak'); } }, decoy], 'Custodian'),
    { label: 'Custodian', method: 'reviewed_role' });
  assert.equal(captionBinding(concept, [expectedField]), undefined);
  assert.equal(captionBinding(concept, [decoy]), undefined);
  assert.equal(captionBinding(concept, [expectedField, { label: 'Custodian', value: 'Other' }]), undefined);
  assert.equal(captionBinding(concept, [expectedField, { label: 'Prior custodian', value: 'Other' }], 'Custodian'), undefined);
  assert.equal(captionBinding(concept, [expectedField, { label: 'Registered custodian', value: 'Other' }], 'Custodian'), undefined);
  assert.equal(captionBinding('Prior custodian', [expectedField]), undefined);
  assert.equal(captionBinding('Primary contact', [{ label: 'Act' }], 'Act'), undefined);
  assert.equal(captionBinding('Current holder', [{ label: 'Recipient' }], 'Recipient'), undefined);
  assert.equal(captionBinding('Displayed custodian', [expectedField]).method, 'unique_caption');
  assert.equal(captionBinding('Assigned holder', [{ label: 'Holder', section: 'Assigned' }, { label: 'Holder', section: 'Prior' }]).section, 'Assigned');
  assert.equal(captionBinding('Holder', [{ label: 'Holder', section: 'Assigned' }, { label: 'Holder', section: 'Prior' }]), undefined);
});

test('reject a conflicting or ambiguous row before dispatch and preserve approved sign-in scope', () => {
  const wanted = row('a', subject);
  const other = row('b', { ...subject, value: 'AC-88' });
  const action = { type: 'click' };
  checkReadAction(plan, { controls: [wanted, other] }, wanted, action);
  assert.throws(() => checkReadAction(plan, { controls: [wanted, other] }, other, action), /conflicts/);
  assert.throws(() => checkReadAction(plan, { controls: [wanted, row('b', subject)] }, wanted, action), /Repeated/);
  assert.throws(() => checkReadAction(plan, { controls: [wanted] }, wanted, { type: 'fill', value: 'Annual' }), /subject/);
  const origin = 'http://localhost:3000';
  const auth = { url: origin + '/', sitePolicy: { origin, startPaths: ['/'] }, allowWrites: false };
  assert.ok(readAdmission(auth, plan.readTarget));
  assert.ok(!readAdmission(auth, { ...plan.readTarget, role: 'Operator' }));
  assert.ok(!readAdmission({ ...auth, allowWrites: true }, plan.readTarget));
});

test('allow only a unique identifier column for the complete entity name, in either direction', () => {
  const choose = (testCase, wanted, ...others) =>
    checkReadAction(testCase, { controls: [wanted, ...others] }, wanted, { type: 'click' });
  const from = (name, value = 'A-009') => ({
    ...plan, testData: [{ name, value }], readTarget: { subjects: [name] },
  });
  const column = (label, value = 'A-009') => row('chosen', { label, value });
  const other = row('another', { label: 'Active batch', value: 'A-0090' });
  const bare = column('Active batch');
  const qualified = from('Active batch identifier');
  for (const suffix of ['ID', 'identifier', 'No.', 'number', 'ref', 'reference']) {
    choose(from('Active batch ' + suffix), bare, other);
    choose(from('Active batch'), column('Active batch ' + suffix), other);
  }
  choose(from('activeBatchId', '0012'), column('Active batch', '0012'), other);
  choose(from('Active batch identifier', 'North'), column('Active batch ID', 'North'), other);
  for (const label of ['Previous batch', 'Batch', 'Active batch group', 'Pending active batch', 'Manifest ID', 'ID']) {
    assert.throws(() => choose(qualified, column(label), other), /Repeated/);
  }
  for (const value of ['A-09', 'A-0090', 'a-009', ' A-009']) {
    assert.throws(() => choose(qualified, column('Active batch', value), other), /conflicts/);
  }
  for (const value of ['North', 'North 9']) {
    assert.throws(() => choose(from('Active batch identifier', value), column('Active batch', value), other), /conflicts/);
  }
  const duplicate = { ...other, rowFields: [...bare.rowFields, { label: 'Active batch ID', value: 'A-0090' }] };
  assert.throws(() => choose(qualified, bare, { ...other, rowFields: bare.rowFields }), /Repeated/);
  assert.throws(() => choose(qualified, duplicate, other), /conflicts/);
  assert.throws(() => choose(qualified, bare, duplicate), /Repeated/);
  const withTwo = name => ({ ...qualified, testData: [...qualified.testData, { name, value: 'AC-8' }],
    readTarget: { subjects: [...qualified.readTarget.subjects, name] } });
  assert.throws(() => choose(withTwo('Active batch'), bare, other), /distinct/);
  const wrongSecondKey = { ...bare, rowFields: [...bare.rowFields, { label: 'Archive', value: 'AC-9' }] };
  assert.throws(() => choose(withTwo('Archive ID'), wrongSecondKey, other), /conflicts/);
});

test('prove shortened identifiers again on the measured page without using the result to choose a field', () => {
  const bare = { label: 'Archive', value: key.value };
  const bind = (fields, check = plan.checks[0], initial = bare) => {
    const index = { id: 'one', controls: [row('a', initial)] };
    const detail = { id: 'two', headings: ['Assignment'], recordFields: fields };
    const navigation = new Map([['two', [{ evidenceId: index.id, target: 'a' }]]]);
    return [...readBindings({ ...plan, checks: [check] }, navigation, new Map([['one', index], ['two', detail]])).values()];
  };
  const [binding] = bind([bare, expectedField, decoy]);
  assert.equal(binding.readContext[0].label, 'Archive');
  assert.equal(binding.readContext[0].selected[0].label, 'Archive');
  assert.equal(binding.readContext[0].name, key.name);
  assert.equal(binding.readContext[0].value, key.value);
  for (const fields of [[bare, subject], [bare, bare], [bare, { ...subject, value: 'AC-9' }],
    [{ ...bare, value: 'AC-88' }], [{ ...bare, label: 'Parent archive' }], [{ ...bare, label: 'Shelf' }], []]) {
    assert.deepEqual(bind([...fields, expectedField]), []);
  }
  assert.deepEqual(bind([bare, expectedField], undefined, { ...bare, value: 'AC-9' }), []);
  assert.deepEqual(bind([bare], { id: 'C1', concept: 'Archive' }), []);
  assert.deepEqual(bind([bare, expectedField], { id: 'C1', concept: 'Custodian ID' }), []);
});

test('require all declared subject names, the heading and one actual outcome independent of setup data', () => {
  const bind = (recordFields, headings = ['Assignment'], testCase = plan) => {
    const start = { id: 'one', controls: [], headings, recordFields };
    return [...readBindings(testCase, new Map([['one', []]]), new Map([['one', start]])).values()];
  };
  const fields = [subject, expectedField, decoy];
  assert.equal(bind(fields)[0].readContext.length, 1);
  assert.equal(bind(fields, ['Summary']).length, 0);
  assert.equal(bind([decoy, expectedField]).length, 0);
  assert.equal(bind([{ ...subject, value: 'AC-88' }, expectedField]).length, 0);
  assert.equal(bind([...fields, subject]).length, 0);
  assert.equal(bind(fields, undefined, { ...plan, readTarget: { subjects: [key.name, 'Cycle'] } }).length, 0);
  assert.equal(bind([subject, decoy]).length, 0);
  assert.equal(bind([subject, { ...expectedField, section: 'Previous' }], ['Assignment', 'Previous']).length, 0);
  assert.equal(bind([subject, { ...expectedField, value: 'Other' }, decoy])[0].observation.quote, 'Custodian\nOther');
});

async function designed(browser, testCase, steps, rule, answers) {
  const source = { id: 'S1', documentId: 'archive', version: 1, text: rule, locator: { startLine: 1, endLine: 1 },
    sha256: createHash('sha256').update(rule).digest('hex') };
  const citations = [{ id: source.id, locator: source.locator, quote: rule }];
  const context = { project, run, sources: [source], task: { scope: rule + ' Read Assignment as an authorized tester.', designMode: 'requirements' } };
  const replies = {
    'source-knowledge': { rules: [{ statement: rule, citations }], questions: [] },
    scenario: { title: testCase.title, objective: rule },
    'case-data': { ...testCase, checks: testCase.checks.map(check => ({ ...check, citations })) },
    plan: steps, 'design-review': { verdict: 'proceed', findings: [], summary: 'Checks refer to the current policy.' }, ...answers,
  };
  const model = { async complete({ role, messages }) {
    const response = replies[role];
    const answer = typeof response === 'function' ? response(JSON.parse(messages[1].content)) : response;
    return { text: JSON.stringify(answer), receipt: { provider: 'offline-test' } };
  } };
  const engine = createEngine({ model, browser });
  const authored = await engine.design(context);
  assert.equal(authored.status, 'ok', JSON.stringify(authored.error));
  const { data: design } = authored;
  assert.equal(authored.calls.length, 4, 'no scenario retry for an advisory route hint');
  assert.equal(design.scenario.evidenceRoute, undefined);
  const reviewed = await engine.reviewDesign({ ...context, design });
  assert.equal(reviewed.data?.verdict, 'proceed', JSON.stringify(reviewed.error));
  return { engine, context: { ...context, design, designReview: reviewed.data } };
}

const chromiumTest = { skip: !process.env.QA_P3_PLAYWRIGHT && 'Set QA_P3_PLAYWRIGHT for local Chromium.' };
async function localBrowser(t, handle) {
  const { chromium } = createRequire(import.meta.url)(process.env.QA_P3_PLAYWRIGHT);
  const chromiumBrowser = await chromium.launch({ executablePath: process.env.QA_P3_CHROME || undefined });
  t.after(() => chromiumBrowser.close());
  const root = await mkdtemp(join(process.env.QA_NAV_EVIDENCE || tmpdir(), 'navigation-'));
  if (!process.env.QA_NAV_EVIDENCE) t.after(() => rm(root, { recursive: true, force: true }));
  else t.diagnostic('Saved browser originals in ' + root);
  const traffic = [];
  const service = createServer((req, res) => {
    traffic.push(req.method + ' ' + req.url);
    const [code, body] = handle(req.url, req.method);
    res.writeHead(code, { 'Content-Type': 'text/html' }).end(body);
  });
  service.listen(0, '127.0.0.1');
  await once(service, 'listening');
  t.after(() => service.close());
  const browser = { async open(options) {
    const session = new BrowserSession({ ...options, browser: chromiumBrowser, directory: join(root, 'browser'),
      target: { url: new URL(options.url), policy: options.policy } });
    await session.start();
    return { id: 'local', observe: () => session.observe(), act: value => session.act(value), close: () => session.finish() };
  } };
  return { origin: 'http://127.0.0.1:' + service.address().port, browser, traffic, artifactDir: root };
}

async function runLocal(local, setup, policy, permissions) {
  const { artifactDir, origin, traffic } = local;
  const { context, engine } = setup;
  assert.deepEqual(traffic, [], 'design and independent design review must not contact the target');
  const authorization = { url: origin + '/', designDigest: context.design.digest, runId: run.id, projectId: project.id,
    sitePolicy: sitePolicy({ origin, startPaths: ['/'], ...policy }), ...permissions };
  const executed = await engine.execute({ ...context, artifactDir, authorization });
  assert.equal(executed.status, 'ok', JSON.stringify(executed.error));
  const full = { ...context, artifactDir, authorization, execution: executed.data };
  const reviewed = await engine.reviewExecution(full);
  assert.equal(reviewed.status, 'ok', JSON.stringify(reviewed.error));
  assert.equal(context.design.digest, authorization.designDigest);
  if (process.env.QA_NAV_EVIDENCE) await writeFile(join(artifactDir, 'result.json'),
    JSON.stringify({ ...full, executed, reviewed, traffic }, null, 2));
  return { result: reviewed.data, full };
}

for (const variant of ['direct', 'changed', 'planned subjects', 'same URL', 'decoy', 'ambiguous', 'wrong subject', 'wrong heading',
  'missing final key', 'forged outcome', 'short key', 'short key changed', 'short key collision', 'short key wrong qualifier',
  'short key duplicate rows']) {
  test('local Chromium reads an existing record, ' + variant, chromiumTest, async t => {
    const direct = variant === 'direct';
    const changed = variant === 'changed' || variant === 'short key changed';
    const value = changed ? 'Birch Team' : 'Oak Team';
    const column = variant.startsWith('short key') ? 'Archive' : 'Archive ID';
    const label = variant === 'short key wrong qualifier' ? 'Parent archive' : column;
    const details = ('<h1>' + (variant === 'wrong heading' ? 'Unrelated' : 'Assignment') + '</h1><dl><dt>' + label + '</dt><dd>'
      + (variant === 'wrong subject' ? 'AC-9' : 'AC-8') + '</dd><dt>Clerk</dt><dd>Oak Team</dd>'
      + (variant === 'short key collision' ? '<dt>Archive ID</dt><dd>AC-88</dd>' : '')
      + (variant === 'decoy' ? '' : '<dt>Custodian</dt><dd>' + value + '</dd>')
      + (variant === 'ambiguous' ? '<dt>Custodian</dt><dd>Beech Team</dd>' : '') + '</dl>').replace(variant === 'missing final key' ? '<dt>Archive ID</dt><dd>AC-8</dd>' : 'NO-REPLACEMENT', '');
    const duplicate = variant === 'short key duplicate rows';
    const list = '<h1>Archives</h1><table><thead><tr><th>' + column + '</th><th>Action</th></tr></thead><tbody>'
      + '<tr><td>' + (duplicate ? 'AC-8' : 'AC-88') + '</td><td><a href="/unrelated">Review</a></td></tr>'
      + '<tr><td>AC-8</td><td><a href="/summary">Review</a></td></tr></tbody></table>';
    const samePage = '<h1>Summary</h1><button onclick="document.body.innerHTML= document.querySelector(&quot;template&quot;).innerHTML">Open assignment</button><template>' + details + '</template>';
    const local = await localBrowser(t, url => [200, variant === 'same URL' ? samePage : direct || url === '/detail' ? details :
      url === '/' ? list : '<h1>Summary</h1><dl><dt>Archive reference</dt><dd>AC-8</dd></dl><a href="/detail">Open assignment</a>']);
    const repaired = variant === 'planned subjects';
    const draft = repaired ? { ...plan, operatorRole: 'authorized tester', evidenceRoute: 'existing_record', readTarget: undefined } : plan;
    let attempts = 0;
    const setup = await designed(local.browser, draft, { steps: [{ id: 'P1', instruction: 'Read the assignment.' }],
      ...(repaired ? { readTarget: plan.readTarget } : {}), checkSteps: [{ stepId: 'P1', checkId: 'C1' }] }, rule, {
      ...(repaired ? { scenario: { title: draft.title, objective: rule, evidenceRoute: { kind: 'other' } } } : {}),
      'browser-execution'({ current }) {
        const selected = current.controls.find(control => control.rowFields?.some(item => item.value === 'AC-8') || control.name === 'Open assignment');
        if (selected && (!duplicate || ++attempts === 1)) return { action: { type: 'click', target: selected.ref } };
        return { done: true, checks: [{ checkId: 'C1', status: 'observed', observed: current.text, evidenceIds: [current.id] }] };
      },
      'execution-review'({ reviewData }) {
        const candidate = reviewData.readBindings[0];
        const snapshot = reviewData.observations.at(-1).handle;
        const observation = candidate && variant !== 'forged outcome' ? candidate : { snapshot, label: 'Clerk', quote: 'Clerk\nOak Team' };
        return { checks: [{ checkId: 'C1', verdict: observation.quote.endsWith('Oak Team') ? 'pass' : 'fail',
          reason: 'Compare the custodian field on the identified record.', observation, evidenceIds: [snapshot],
          conditions: { status: 'confirmed', reason: 'The frozen setup and assignment identify the applicable field.', data: [] } }] };
      },
    });
    const { result } = await runLocal(local, setup, { readPaths: ['/summary', '/detail', '/unrelated'] },
      { allowWrites: false, allowedActions: direct ? [] : ['click'] });
    if (duplicate) assert.equal(attempts, 2, 'an ambiguous proposal must be rejected before either row opens');
    assert.deepEqual(local.traffic, direct || duplicate || variant === 'same URL' ? ['GET /'] : ['GET /', 'GET /summary', 'GET /detail']);
    assert.equal(result.verdict, direct || repaired || variant === 'same URL' || variant === 'short key' ? 'pass' : changed ? 'fail' : 'inconclusive', JSON.stringify(result));
    if (changed) {
      assert.equal(result.checks[0].observation.quote, 'Custodian\nBirch Team');
      assert.equal(result.checks[0].evidenceIds.length, 3);
    }
  });
}

for (const variant of ['new reference', 'scope completed by plan', 'preexisting reference', 'ambiguous reference',
  'no corroboration', 'wrong input', 'wrong reference', 'approved folder', 'sibling folder', 'restricted folder', 'other origin folder']) {
  test('local Chromium reads back one authorized save without prescribed wording, ' + variant, chromiumTest, async t => {
    const material = 'Training binder';
    const reference = 'BX-329';
    const submit = '<form action="/file" method="post"><label>Material<input name="item"></label><button>File now</button></form>';
    const folder = variant.endsWith('folder');
    const search = !folder ? '/search' : variant === 'sibling folder' ? '/boxes-other/search' : '/boxes/search';
    const lookup = () => {
      const action = variant === 'other origin folder' ? local.origin.replace('127.0.0.1', 'localhost') + search : search;
      return '<form action="' + action + '" method="get"><label>Box ID<input name="key"></label><button>Find box</button></form>';
    };
    const detail = id => '<dl><dt>Box ID</dt><dd>' + id + '</dd>'
      + (variant === 'ambiguous reference' ? '<dt>Receipt ID</dt><dd>ALT-562</dd>' : '')
      + (variant === 'no corroboration' ? '' : '<dt>Material</dt><dd>' + (variant === 'wrong input' ? 'Other material' : material) + '</dd>') + '</dl>';
    const local = await localBrowser(t, (url, method) => {
      if (url === '/') return [200, (variant === 'preexisting reference' ? detail(reference) : '') + submit];
      if (url === '/file' && method === 'POST') return [201, '<h1>Dispatch log</h1>' + detail(reference) + '<a href="/find">Find the box</a>'];
      if (url === '/find') return [200, lookup()];
      if (url === search + '?key=' + reference) return [200, '<h1>Box contents</h1>' + detail(variant === 'wrong reference' ? 'BX-945' : reference)];
      return [404, 'Missing'];
    });
    const business = 'After filing a new box, look it up by its issued ID and confirm the recorded material.';
    const newPlan = { title: 'File a box', preconditions: [], testData: [{ name: 'Material', value: material }],
      checks: [{ id: 'save', title: 'Issue a box ID', expected: 'One new box ID is displayed.', evidenceScope: 'browser_observation' },
        { id: 'read', title: 'Reopen the issued box', expected: 'Material matches the filed item.', evidenceScope: variant === 'scope completed by plan' ? 'browser_observation' : 'same_record_readback' }] };
    const steps = { steps: [{ id: 'A', instruction: 'File {{data:Material}} once.' }, { id: 'B', instruction: 'Read back the issued box.' }],
      checkSteps: [{ stepId: 'A', checkId: 'save' }, { stepId: 'B', checkId: 'read' }],
      sameRecordLookup: { saveCheckId: 'save', readbackCheckId: 'read' } };
    let saved;
    let offered = 0;
    const setup = await designed(local.browser, newPlan, steps, business, {
      ...(variant === 'scope completed by plan' ? { scenario: { title: newPlan.title, objective: business,
        evidenceRoute: [{ kind: 'existing_record' }] } } : {}),
      'browser-execution'({ current, sameRecordInputs, lookupPending }) {
        const ref = name => current.controls.find(control => control.name === name)?.ref;
        const click = name => ({ action: { type: 'click', target: ref(name) } });
        if (ref('Material')) {
          return current.controls.find(control => control.name === 'Material').value === material ? click('File now') :
            { action: { type: 'fill', target: ref('Material'), value: material } };
        }
        if (ref('Find the box')) {
          saved = current.id;
          return click('Find the box');
        }
        if (lookupPending) return click('Find box');
        if (sameRecordInputs.length) {
          offered += sameRecordInputs.length;
          const [{ target, ...issuedReference }] = sameRecordInputs;
          return { action: { type: 'fill', target, issuedReference } };
        }
        const found = current.text.includes('Box contents');
        return { done: true, checks: [
          { checkId: 'save', status: 'observed', observed: 'Observed filing response.', evidenceIds: [saved] },
          { checkId: 'read', status: found ? 'observed' : 'unobserved', observed: 'Box contents or unsupported lookup.', evidenceIds: found ? [current.id] : [] },
        ] };
      },
      'execution-review'({ reviewData, correction }) {
        const { sameRecordProof, inputs, readbackFields } = reviewData;
        const handle = inputs.find(item => item.control === 'Material').handle;
        const check = (checkId, snapshot, quote) => ({ checkId, verdict: 'pass', reason: 'Issued box and material compared.',
          evidenceIds: [snapshot], observation: { snapshot, quote },
          conditions: { status: 'confirmed', reason: 'Current filing.', data: [{ name: 'Material', handle }] } });
        const save = check('save', 'S3', 'Dispatch log');
        const read = sameRecordProof ? { ...check('read', sameRecordProof.reopenedSnapshot, 'Box contents'),
          readbackFields: [{ name: 'Material', field: readbackFields[0].handle, reason: 'Read the confirmed material.' }] } :
          { checkId: 'read', verdict: 'inconclusive', reason: 'No verified readback.', evidenceIds: [] };
        return { checks: [save, read].filter(item => !correction || correction.some(issue => issue.checkId === item.checkId)) };
      },
    });
    assert.equal(setup.context.design.testCase.sameRecordLookup.confirmationQuote, undefined);
    assert.equal(setup.context.design.testCase.sameRecordLookup.binding, 'issued_reference');
    assert.equal(setup.context.design.testCase.checks[1].evidenceScope, 'same_record_readback');
    const { result } = await runLocal(local, setup, { readPaths: ['/find', '/search'], writePaths: ['/file'],
      ...(folder ? { readSubtrees: ['/boxes'] } : {}),
      ...(variant === 'restricted folder' ? { issuedReferencePath: '/search' } : {}) },
      { allowWrites: true, allowSameRecordLookup: true, allowedActions: ['fill', 'click'] });
    assert.equal(local.traffic.filter(item => item.startsWith('POST')).length, 1, 'never replay the save');
    const valid = ['new reference', 'scope completed by plan', 'approved folder'].includes(variant);
    const reached = valid || variant === 'wrong reference';
    assert.equal(offered, reached ? 1 : 0);
    assert.deepEqual(local.traffic.filter(item => item.includes('?')), reached ? ['GET ' + search + '?key=BX-329'] : []);
    assert.equal(result.verdict, valid ? 'pass' : 'inconclusive', JSON.stringify(result));
    if (!valid) assert.ok(!result.checks.some(item => item.verdict === 'pass'));
  });
}
