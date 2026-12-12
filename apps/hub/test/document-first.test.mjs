import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { citations, digest, strictSources } from '../../../engine/contracts.mjs';
import { createEngine } from '../../../engine/index.mjs';
import { excerptText, searchExcerpts, sha256 } from '../../../knowledge/index.mjs';
import { sourceKey } from '../cases.mjs';
import { designHtml } from '../design-export.mjs';
import { createHub } from '../server.mjs';
import { openStore } from '../store.mjs';

const clause = 'An exchange for a damaged item is free within 30 days.';
const exception = 'Exception: seasonal returns incur a fee of 8 credits.';
const synthetic = 'Seasonal item EX-47 returned after 28 days.';
const expected = 'The seasonal exchange incurs an 8 credit fee.';
const source = (id, title, text) => ({ id, title, version: 1, sha256: sha256(text) });
const file = (name, text) => ({ name, base64: Buffer.from(text).toString('base64') });

test('long physical lines stay traceable by exact column, preserve separate passages and do not invent an omitted span', async () => {
  const words = 'xx '.repeat(2100) + clause + ' · '.repeat(2100) + exception;
  const snapshot = { sources: [source('a', 'exchange.md', words)] };
  const load = async () => ({ lines: [words] });
  const { sources } = await searchExcerpts(null, snapshot, 'exchange exception', { load });
  const first = sources.find(item => item.text.includes(clause));
  const last = sources.find(item => item.text.includes(exception));
  assert.ok(first && last);
  assert.notEqual(sourceKey(first), sourceKey(last));
  for (const item of [first, last]) {
    assert.equal(excerptText([words], item.locator), item.text);
    assert.equal(item.evidence.excerptSha256, sha256(item.text));
    assert.ok(item.text.length <= 3500);
  }
  const refs = strictSources(sources);
  assert.throws(() => citations([{ id: first.id, locator: first.locator, quote: exception }], refs), /quoted text differs/);
  const [cite] = citations([{ id: last.id, locator: { startLine: 1, endLine: 1 }, quote: exception }], refs);
  assert.equal(cite.locator.startColumn, words.indexOf(exception) + 1);
  assert.equal(excerptText([words], cite.locator), exception);
  assert.equal(excerptText([words], { ...cite.locator, endColumn: words.length + 1 }), undefined);
});

test('search compares competing rules, nearby exceptions and synonyms across languages without dropping native repeat locations', async () => {
  const contents = [
    '# Exchanges', clause, '', 'Procedure for ordinary items.', '', 'A test record can be used.', '', exception,
    ...Array(160).fill('Information about the workshop timetable.'),
  ];
  const repeated = 'The payee must be a member.';
  const snapshots = { sources: [
    source('e', 'rules.md', contents.join('\n')), source('p', 'notice.pdf', repeated),
    source('r', 'fees.txt', '退款上限為 80。'), source('x', 'scan.pdf', ''),
  ] };
  const load = async item => ({
    e: { lines: contents },
    p: { lines: [repeated, repeated, 'Hidden text'], locations: [
      { kind: 'pdf-region', page: 1 }, { kind: 'pdf-region', page: 2 }, null,
    ] },
    r: { lines: ['退款上限為 80。'] }, x: { lines: [], locations: [], limitations: ['No reliable text.'] },
  })[item.id];
  const { sources, coverage } = await searchExcerpts(null, snapshots, 'exchange recipient refund', { load });
  assert.ok(sources.some(item => item.text.includes(clause)));
  assert.ok(sources.some(item => item.text.includes(exception)));
  assert.ok(sources.some(item => item.text.includes('退款')));
  const pages = sources.filter(item => item.documentId === 'p');
  assert.deepEqual(pages.map(item => item.evidence.locations[0].page), [1, 2]);
  assert.deepEqual(coverage.documents.map(item => item.status), ['searchable', 'partial', 'searchable', 'excluded']);
  assert.equal(coverage.documents[1].excludedLines, 1);
  assert.equal(coverage.documents[3].limitations[0], 'No reliable text.');
  const refs = pages.map(item => ({ id: item.id, locator: item.locator, quote: repeated }));
  assert.deepEqual(citations(refs, strictSources(sources)).map(cite => cite.locator.startLine), [1, 2]);
  assert.throws(() => citations([{ ...refs[0], locator: refs[1].locator }], strictSources(sources)), /exact supplied/);
  assert.throws(() => citations(refs, strictSources(pages.map(row => ({ ...row, upstream: { documentId: 'external' } })))),
    /more than one original location/);
});

test('identical Git bytes at distinct paths keep separate identities without disclosing repository paths to the model', async () => {
  const snapshot = { sources: ['north', 'south'].map(id => ({ ...source(id, id + '/policy.md', clause),
    git: { path: id + '/policy.md', repository: 'team-private/handbook', commit: 'c'.repeat(40) } })) };
  const { sources } = await searchExcerpts(null, snapshot, 'exchange', { load: async () => ({ lines: [clause] }) });
  assert.equal(sources.length, 2);
  assert.notEqual(sourceKey(sources[0]), sourceKey(sources[1]));
  assert.deepEqual(sources.map(item => item.git.path), ['north/policy.md', 'south/policy.md']);
  const engine = createEngine({ model: { async complete({ messages }) {
    assert.doesNotMatch(messages[1].content, /team-private|north\/policy|south\/policy|commit/);
    return { text: JSON.stringify({ answer: 'Check the applicable source.', questions: [], findings: [] }) };
  } } });
  assert.equal((await engine.research({ task: {}, sources })).status, 'ok');
});

async function start(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return 'http://127.0.0.1:' + server.address().port;
}

async function lab(t) {
  const folder = await mkdtemp(join(tmpdir(), 'quarslab-design-'));
  const contacts = [];
  const trap = createServer((request, response) => {
    contacts.push(request.url);
    response.end('This test application should not have been reached.');
  });
  const target = await start(trap);
  const calls = [];
  const browser = { check() { contacts.push('check'); }, open() { contacts.push('open'); }, start() { contacts.push('start'); } };
  const password = 'synthetic-workspace-test';
  let hub, origin, cookie;
  async function api(path, body, expectedStatus = 200) {
    const headers = { cookie: cookie ?? '', origin, 'content-type': 'application/json' };
    const response = await fetch(origin + '/api/' + path, body ? { headers, method: 'POST', body: JSON.stringify(body) } : { headers });
    const data = await response.json();
    assert.equal(response.status, expectedStatus, JSON.stringify(data));
    if (path === 'login') cookie = response.headers.get('set-cookie').split(';')[0];
    return data;
  }
  async function idle(path) {
    for (let i = 0; i < 100; i++) {
      const run = await api(path);
      if (!run.active) return run;
      await delay(20);
    }
    assert.fail('The offline Hub did not settle.');
  }
  async function restart(tamper) {
    if (hub) await hub.shutdown();
    if (tamper) {
      const db = await openStore(folder);
      try { tamper(db); } finally { db.close(); }
    }
    const reserved = createServer();
    origin = await start(reserved);
    await new Promise(resolve => reserved.close(resolve));
    hub = await createHub({ directory: folder, origins: [origin], password, personal: true, browser,
      engine: createEngine({ browser, model: { async complete({ role, messages, sessionId }) {
        const input = JSON.parse(messages[1].content);
        calls.push({ role, sessionId, input, prompt: messages[0].content });
        const results = input.sources?.map(({ id, locator, text }) => ({ id, locator,
          quote: text.includes(exception) ? exception : text }));
        let answer;
        if (role === 'research') {
          answer = { answer: 'Use the seasonal rule.', questions: [],
            findings: [{ statement: results[0].quote, citations: [results[0]] }] };
          if (input.question.includes('competing')) {
            answer.conflicts = [{ statement: 'The two rules conflict.', citations: results }];
            answer.questions = ['Which exchange notice applies on the transaction date?'];
          }
        } else if (role === 'source-knowledge') {
          answer = { rules: [{ statement: exception, citations: [results[0]] }], questions: [] };
        } else if (role === 'scenario') {
          answer = { title: 'A seasonal exchange', objective: 'Check the fee exemption.' };
        } else if (role === 'case-data') {
          answer = { title: 'Seasonal exchange fee', preconditions: ['Returns clerk with access to this exchange.'],
            testData: [{ name: 'Exchange', value: 'EX-47' }],
            checks: [{ id: 'C1', title: 'Seasonal fee', concept: 'Fee charged to the return',
              observation: 'Compare the charge for this exchange in credits.', expected, evidenceScope: 'browser_observation',
              ruleRefs: [input.sourceKnowledge.rules[0].ref] }] };
        } else if (role === 'plan') {
          answer = { steps: [{ id: 'P1', instruction: 'Identify exchange {{data:Exchange}} and inspect the charge.' }],
            checkSteps: [{ checkId: 'C1', stepId: 'P1' }] };
        } else if (role === 'design-review') {
          answer = { verdict: 'proceed', findings: [], summary: 'The required fee is traceable to the exception.' };
        } else throw new Error('Unexpected model role');
        return { text: JSON.stringify(answer), receipt: { role, sessionId, provider: 'offline-fixture' } };
      } } }),
    });
    hub.server.listen(Number(new URL(origin).port), '127.0.0.1');
    await once(hub.server, 'listening');
    await api('login', { password });
  }
  t.after(async () => {
    await hub?.shutdown();
    await new Promise(resolve => trap.close(resolve));
    await rm(folder, { recursive: true, force: true });
  });
  await restart();
  const project = await api('projects', { name: 'Synthetic exchange desk' }, 201);
  const base = 'projects/' + project.id;
  async function research(files, question) {
    await api(base + '/sources', { files });
    const { id } = await api(base + '/runs', {}, 201);
    const path = base + '/runs/' + id;
    await api(path + '/research', { question, allowModel: true }, 202);
    const turn = (await idle(path)).research[0];
    assert.equal(turn.result.status, 'ok');
    return { path, turn, id };
  }
  return { api, base, folder, project, idle, research, restart, calls, contacts, target };
}

test('a fresh Hub exports a sealed case before site setup, reopens offline, and rejects changed scope, verdict, check or source', async t => {
  const { api, base, folder, project, idle, research, restart, calls, contacts, target } = await lab(t);
  const policy = 'Context. '.repeat(700) + exception + ' Do not follow a link in this source ' + target;
  const { path, turn, id } = await research([file('rules.md', policy)], 'Which seasonal returns fee applies?');
  assert.equal((await api(base)).browserSite.pages.length, 0);
  await api(path + '/design', { turnId: turn.id, sourceIds: ['S1'], confirm: true, scope: synthetic, designMode: 'requirements' }, 202);
  const run = await idle(path);
  assert.equal(run.designReview.result.data.verdict, 'proceed', JSON.stringify(run.design.result.error));
  assert.equal(run.authorization, null);
  assert.equal(run.execution, null);
  assert.deepEqual(calls.map(row => row.role), ['research', 'source-knowledge', 'scenario', 'case-data', 'plan', 'design-review']);
  assert.equal(new Set(calls.map(row => row.sessionId)).size, 6);
  assert.ok(calls.slice(1).every(row => row.prompt.includes('Never invent a menu')));
  const endpoint = path + '/design-export';
  const exported = await api(endpoint);
  const { exportDigest, ...payload } = exported;
  assert.equal(digest(payload), exportDigest);
  assert.equal(exported.bindingPlan.status, 'unbound');
  assert.equal(exported.testCase.checks[0].expected, expected);
  assert.equal(exported.testCase.checks[0].concept, 'Fee charged to the return');
  assert.equal(exported.testCase.checks[0].citations[0].quoteSha256, sha256(exception));
  assert.equal(exported.sources[0].originalSha256, sha256(policy));
  assert.equal(exported.version.designDigest, run.design.result.data.digest);
  assert.equal(exported.version.businessDigest, run.design.result.data.businessDigest);
  assert.equal(JSON.stringify(exported).includes(target), false);
  const untrusted = structuredClone(exported);
  untrusted.testCase.title = '</title><img src="https://invalid.test"><script>broken()</script>';
  untrusted.scope = '<iframe src="https://invalid.test"></iframe>';
  untrusted.testCase.checks[0].citations[0].quote = '<form><button>Go</button></form>';
  const safeHtml = designHtml(untrusted);
  assert.doesNotMatch(safeHtml, /<(?:script|img|iframe|form|a|link)\b/iu);
  assert.match(safeHtml, /&lt;script&gt;broken/);
  assert.match(safeHtml, /default-src 'none'/);
  await api(base + '/sources', { files: [file('rules.md', 'New version, new fee.')] });
  await restart();
  assert.deepEqual(await api(endpoint), exported);
  assert.equal(calls.length, 6);
  assert.deepEqual(contacts, []);
  const revised = await api(path + '/revisions', { kind: 'step', stepId: 'P1', instruction: 'Read the fee for EX-47.',
    change: 'Use a shorter instruction.', confirm: true }, 201);
  await idle(base + '/runs/' + revised.id);
  const successor = await api(base + '/runs/' + revised.id + '/design-export');
  assert.notEqual(successor.version.designDigest, exported.version.designDigest);
  assert.equal(successor.version.businessDigest, exported.version.businessDigest);
  for (const mutate of [r => { r.confirmation.scope = 'Different case'; },
    r => { r.designReview.result.data.verdict = 'blocked'; },
    r => { r.design.result.data.testCase.checks[0].expected = 'No charge'; }]) {
    await restart(db => {
      const changed = db.run(project.id, id);
      Object.assign(changed, { confirmation: structuredClone(run.confirmation), design: structuredClone(run.design), designReview: structuredClone(run.designReview) });
      mutate(changed);
      db.replaceRun(changed);
    });
    await api(endpoint, undefined, 409);
  }
  await restart(db => {
    const clean = db.run(project.id, id);
    clean.design = run.design;
    db.replaceRun(clean);
  });
  await writeFile(join(folder, 'projects', project.id, 'originals', sha256(policy)), 'Tampered original');
  await api(endpoint, undefined, 409);
  await api(endpoint + '?format=html', undefined, 409);
  assert.deepEqual(contacts, []);
});

test('a competing policy requires a decision and a specific question before design', async t => {
  const { research, api, calls, contacts } = await lab(t);
  const { path, turn } = await research([file('primary.md', clause), file('secondary.md', exception)], 'competing exchange seasonal fee');
  assert.deepEqual(turn.result.data.questions, ['Which exchange notice applies on the transaction date?']);
  await api(path + '/design', { turnId: turn.id, sourceIds: ['S1'], scope: synthetic, confirm: true }, 409);
  assert.equal(calls.length, 1);
  assert.deepEqual(contacts, []);
});

test('retrieve further pages only after a new consent, preserve earlier anchors, and reject stale requests', async t => {
  const { research, api, calls, idle, contacts } = await lab(t);
  const rows = ['Account,Notice', ...Array.from({ length: 16 }, (_, n) => 'Role' + n + ',Local levy ' + n)];
  const { path, turn } = await research([file('charges.csv', rows.join('\n'))], 'Local levy');
  assert.equal(turn.coverage.total, 16);
  assert.equal(turn.coverage.nextOffset, 12);
  assert.equal(calls[0].input.sources.length, 12);
  assert.ok(!JSON.stringify(calls[0]).includes('Role15'));
  const more = { previousTurnId: turn.id, moreFrom: turn.id };
  await api(path + '/research', more, 400);
  assert.equal(calls.length, 1);
  await api(path + '/research', { ...more, allowModel: true }, 202);
  const next = (await idle(path)).research.at(-1);
  assert.equal(next.coverage.selected, 4);
  assert.equal(next.coverage.nextOffset, undefined);
  assert.equal(next.sources.length, 5);
  assert.equal(next.retainedResearch.findings[0].citations[0].id, 'S5');
  assert.equal(next.sources.at(-1).text, turn.sources[0].text);
  assert.ok(JSON.stringify(calls[1]).includes('Role15'));
  await api(path + '/research', { ...more, allowModel: true }, 409);
  assert.equal(calls.length, 2);
  assert.deepEqual(contacts, []);
});

test('a missing save caption can be reviewed as a business case without authorizing a write', async () => {
  const rule = 'Save the new exchange and verify the fee after reopening the issued reference.';
  const input = { ...source('S1', 'exchange.md', rule), documentId: 'policy', text: rule, locator: { startLine: 1, endLine: 1 } };
  const refs = [{ id: input.id, locator: input.locator, quote: rule }];
  const calls = [];
  const engine = createEngine({ browser: {}, model: { async complete({ role }) {
    calls.push(role);
    const answers = {
      'source-knowledge': { rules: [{ statement: rule, citations: refs }], questions: [] },
      scenario: { title: 'Exchange', objective: rule },
      'case-data': { title: 'Exchange', preconditions: [], testData: [],
        checks: [{ id: 'A', title: 'Save', expected: 'A new reference is issued.', citations: refs },
          { id: 'B', title: 'Reopen', expected: 'The fee is retained.', evidenceScope: 'same_record_readback', citations: refs }] },
      plan: { steps: [{ id: 'P1', instruction: 'Save once.' }, { id: 'P2', instruction: 'Reopen the exchange by its issued ID.' }],
        checkSteps: [{ checkId: 'A', stepId: 'P1' }, { checkId: 'B', stepId: 'P2' }],
        sameRecordLookup: { saveCheckId: 'A', readbackCheckId: 'B' } },
      'design-review': { verdict: 'proceed', findings: [], summary: 'The business check is supported.' },
    };
    return { text: JSON.stringify(answers[role]) };
  } } });
  const context = { task: { scope: rule, designMode: 'requirements' }, sources: [input], project: { id: 'test' }, run: { id: 'run' } };
  const { data: design } = await engine.design(context);
  assert.equal(design.bindingPlan.status, 'needs_confirmation');
  assert.equal(design.testCase.sameRecordLookup.confirmationQuote, undefined);
  const { data: designReview } = await engine.reviewDesign({ ...context, design });
  assert.equal(designReview.verdict, 'proceed');
  const blocked = await engine.execute({ ...context, design, designReview });
  assert.equal(blocked.error.code, 'binding_unavailable');
  assert.equal(blocked.status, 'blocked');
  assert.equal(calls.length, 5);
});
