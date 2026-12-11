import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { setTimeout } from 'node:timers/promises';
import test from 'node:test';
import { createEngine } from '../../../engine/index.mjs';
import { createWeKnora } from '../../../knowledge/weknora.mjs';
import { createHub } from '../server.mjs';

const prepared = process.env.QUARS_KNOWLEDGE_LIVE;
const password = 'qa-knowledge-fixture-password';
const current = 'BAZAARESCALATE rule: Orders require review from HKD 300, including exactly 300.';
const exception = 'Exempt charity orders are outside this threshold.';
const fakeDocument = `# Market pickup rules\n\n${current}\n\n${exception}\n`;
const env = prepared ? JSON.parse(await readFile(prepared, 'utf8')) : null;

async function port() {
  const socket = createServer();
  socket.listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port: number } = socket.address();
  await new Promise((resolve) => socket.close(resolve));
  return number;
}

function fixtureModel(requests, exemption = exception, researchQuestions = []) {
  function firstLine(source, start) {
    const lines = source.text.split('\n');
    const index = lines.findIndex((line) => line.includes(start));
    assert.notEqual(index, -1);
    const number = source.locator.startLine + index;
    return { id: source.id, locator: { startLine: number, endLine: number }, quote: lines[index] };
  }
  return {
    async complete({ role, messages }) {
      const input = JSON.parse(messages[1].content);
      requests.push({ role, input });
      assert.equal(JSON.stringify(input).includes('VAULT_PAYLOAD_CANNOT_REACH_THE_MODEL'), false);
      assert.equal(JSON.stringify(input).includes('X-API-Key'), false);
      if (input.sources) assert.equal(input.sources.some((item) => item.upstream), false);
      const focused = input.sources?.[0];
      if (role === 'research' && focused && !focused.text.includes('BAZAARESCALATE')) {
        return { text: JSON.stringify({
          answer: 'Read the test excerpt.', findings: [{ statement: 'Read the test excerpt.', citations: [
            firstLine(focused, focused.text.split('\n')[0]),
          ] }], questions: [],
        }), receipt: { provider: 'deterministic-test' } };
      }
      const citations = focused ? [
        firstLine(focused, 'BAZAARESCALATE'), firstLine(focused, exemption),
      ] : [];
      const result = {
        research: { answer: 'Check the threshold and charity exemption in the selected version.',
          findings: [{ statement: 'The threshold applies to ordinary orders.', citations }],
          questions: input.clarification ? [] : researchQuestions },
        'source-knowledge': { rules: [{ statement: 'Ordinary and exempt charity orders follow separate rules.', citations }], questions: [] },
        scenario: { title: 'Non-charity order at the threshold', objective: 'Check the threshold at HKD 300.' },
        'case-data': { title: 'Review threshold', preconditions: [], testData: [{ name: 'amount', value: '300' }],
          checks: [{ id: 'check', title: 'Check whether review is required', expected: 'Review is required.', citations }] },
        plan: { steps: [{ id: 'step', instruction: 'Check whether the order requires review' }], checkSteps: [{ checkId: 'check', stepId: 'step' }] },
        'design-review': { verdict: 'proceed', summary: 'The selected source supports the case.', findings: [] },
      }[role];
      assert.ok(result, role);
      return { text: JSON.stringify(result), receipt: { provider: 'deterministic-test', usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } } };
    },
  };
}

async function useHub(t, credential, requests, path, exemption, researchQuestions) {
  const directory = path ?? await mkdtemp(join(tmpdir(), 'qa-knowledge-'));
  if (!path) t.after(() => rm(directory, { recursive: true, force: true }));
  const listenPort = await port();
  const origin = 'http://127.0.0.1:' + listenPort;
  const hub = await createHub({ directory, origins: [origin], password,
    knowledge: credential, engine: createEngine({ model: fixtureModel(requests, exemption, researchQuestions) }) });
  const server = hub.server;
  t.after(() => server.listening ? hub.shutdown() : undefined);
  server.listen(listenPort, '127.0.0.1');
  await once(server, 'listening');
  let cookie;
  async function http(path, body, authenticated = true) {
    const headers = authenticated && cookie ? { cookie } : {};
    if (body !== undefined) Object.assign(headers, { origin, 'Content-Type': 'application/json' });
    const response = await fetch(origin + path, body === undefined ? { headers } :
      { headers, method: 'POST', body: JSON.stringify(body) });
    if (response.headers.get('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
    return response;
  }
  async function json(path, body, expected = 200) {
    const response = await http(path, body);
    const data = await response.json();
    assert.equal(response.status, expected, JSON.stringify(data));
    return data;
  }
  async function idle(path) {
    const deadline = Date.now() + 180000;
    while (Date.now() < deadline) {
      const run = await json(path);
      if (!run.active) return run;
      await setTimeout(40);
    }
    assert.fail('Run did not become idle.');
  }
  await json('/api/login', { password });
  return { http, json, idle, shutdown: hub.shutdown, directory };
}

function binding(kbId, documentIds, mode = 'keyword', retention = 'retained') {
  return { provider: 'weknora', kbId, documentIds, mode, retention, allowRetention: true };
}

async function runResearch(hub, base, query) {
  const run = await hub.json(base + '/runs', {}, 201);
  const path = `${base}/runs/${run.id}`;
  await hub.json(path + '/research', { question: query, allowModel: true }, 202);
  return { path, run: await hub.idle(path) };
}

function sha(algorithm, text) {
  return createHash(algorithm).update(text).digest('hex');
}

function fakeProvider({ deny = false, edit = false, repeat = false, uploadFailure } = {}) {
  let revoked = false;
  let offline = false;
  let denyPath;
  let observedDenial;
  let uploadAttempts = 0;
  const hits = [{ id: 'good-chunk', knowledge_id: 'doc-v2', knowledge_base_id: 'public-kb' }];
  let file = repeat ? fakeDocument + fakeDocument : fakeDocument;
  const chunk = { ...hits[0], content_revision: 0, is_enabled: true, chunk_type: 'text', content: fakeDocument };
  const receipt = (data) => Response.json({ success: true, data });
  const client = createWeKnora({
    origin: 'http://127.0.0.1:17654', readKey: 'only-test', writeKey: uploadFailure && 'upload-test', fetch(url, request) {
      assert.equal(request.redirect, 'manual');
      if (url.endsWith('/knowledge/file')) {
        assert.equal(request.headers['X-API-Key'], 'upload-test');
        uploadAttempts += 1;
        if (uploadAttempts === 1 && uploadFailure === 'rejected') return new Response('', { status: 403 });
        if (uploadAttempts === 1 && uploadFailure === 'unknown') throw new Error('connection lost after request');
        const target = new URL(url).pathname.split('/').at(-3);
        return receipt({ id: 'new-demo-doc', knowledge_base_id: target, parse_status: 'pending' });
      }
      assert.equal(request.headers['X-API-Key'], 'only-test');
      if (offline) throw new Error('offline');
      if (revoked || (deny && url.endsWith('/download'))) return new Response('', { status: 403 });
      if (denyPath && url.endsWith(denyPath)) {
        observedDenial();
        return new Response('', { status: 403 });
      }
      if (url.endsWith('/download')) return new Response(file);
      if (url.endsWith('/public-kb')) return receipt({ id: 'public-kb', type: 'document', capabilities: { keyword: true, vector: false } });
      if (url.endsWith('/second-kb')) return receipt({ id: 'second-kb', type: 'document', capabilities: { keyword: true, vector: false } });
      if (url.endsWith('/doc-v2')) return receipt({
        id: 'doc-v2', knowledge_base_id: 'public-kb', file_name: 'policy.md', file_size: Buffer.byteLength(file),
        file_hash: sha('md5', file), parse_status: 'completed', updated_at: '2026-12-10',
      });
      if (url.endsWith('/second-doc')) return receipt({
        id: 'second-doc', knowledge_base_id: 'second-kb', file_name: 'other.md', file_size: Buffer.byteLength(file),
        file_hash: sha('md5', file), parse_status: 'completed', updated_at: '2026-12-10',
      });
      if (url.endsWith('/hybrid-search')) {
        assert.deepEqual(JSON.parse(request.body).knowledge_ids, ['doc-v2']);
        return receipt([{ ...hits[0], content: fakeDocument }, {
          id: 'vault-chunk', knowledge_id: 'vault-doc', knowledge_base_id: 'vault-kb',
          content: 'VAULT_PAYLOAD_CANNOT_REACH_THE_MODEL',
        }]);
      }
      if (url.endsWith('/good-chunk')) return receipt(edit ? { ...chunk, content: fakeDocument.replace('from HKD', 'above HKD') } : chunk);
      if (url.endsWith('/stages')) return receipt({ knowledge_id: 'doc-v2', attempt: 1, parse_status: 'completed' });
      throw Error('Unexpected upstream request.');
    },
  });
  return {
    client, revoke() { revoked = true; }, offline() { offline = true; }, attempts() { return uploadAttempts; },
    replaceFile(next) { file = next; },
    denyOn(path) {
      denyPath = path;
      return new Promise((resolve) => { observedDenial = resolve; });
    },
    restore() { denyPath = undefined; },
  };
}

test('Hub validates original access, filters foreign hits, preserves retained data and blocks explicit revocation', async (t) => {
  const provider = fakeProvider();
  const requests = [];
  const hub = await useHub(t, provider.client, requests);
  const project = await hub.json('/api/projects', { name: 'Proof' }, 201);
  const base = '/api/projects/' + project.id;
  assert.equal((await hub.http(base + '/knowledge', binding('public-kb', ['doc-v2']), false)).status, 401);
  const bound = await hub.json(base + '/knowledge', binding('public-kb', ['doc-v2']));
  const snapshot = bound.project.snapshots[0];
  const original = `${base}/snapshots/${snapshot.id}/sources/${snapshot.sources[0].id}`;
  const { path, run } = await runResearch(hub, base, 'BAZAARESCALATE');
  assert.equal(run.research[0].retrieval.candidateCount, 2);
  assert.equal(run.research[0].retrieval.accepted, 1);
  assert.equal(run.research[0].retrieval.rejected, 1);
  assert.doesNotMatch(JSON.stringify(run), /VAULT_PAYLOAD_CANNOT_REACH_THE_MODEL/);
  assert.match((await hub.json(original)).lines.join('\n'), /from HKD 300/);
  assert.equal((await hub.json(original)).references[0].id, run.id);
  await hub.json(path + '/design', {
    turnId: run.research[0].id, sourceIds: ['S1'], scope: 'HKD 300 non-charity order', confirm: true,
  }, 202);
  const design = await hub.idle(path);
  assert.equal(design.designReview?.result?.data?.verdict, 'proceed', JSON.stringify(design.design));
  assert.equal(design.design.result.data.testCase.checks[0].citations[0].quote, current);
  assert.deepEqual(requests.map(({ role }) => role),
    ['research', 'source-knowledge', 'scenario', 'case-data', 'plan', 'design-review']);
  const share = { runIds: [run.id] };
  const preview = await hub.json(base + '/reports/preview', share);
  assert.match(preview.html, /BAZAARESCALATE/);
  provider.replaceFile('# New version of the same document\n\nSynthetic replacement policy.\n');
  assert.equal((await hub.json(original)).access, 'retained');
  assert.match((await hub.json(original)).lines.join('\n'), /from HKD 300/);
  await hub.json(base + '/reports/export', { ...share, previewToken: preview.previewToken, format: 'html' }, 409);
  const options = await hub.json(base + '/reports/options');
  assert.equal(options.cases[0].status, 'source_unavailable');
  assert.doesNotMatch(JSON.stringify(options), /Review threshold|HKD 300/);
  const changed = await hub.json(base + '/reports/preview', share);
  assert.match(changed.html, /The source version changed/);
  assert.doesNotMatch(changed.html, /BAZAARESCALATE|from HKD 300/);
  const replacement = await hub.http(base + '/reports/export', { ...share, previewToken: changed.previewToken, format: 'json' });
  assert.equal(replacement.status, 200);
  assert.equal((await replacement.json()).cases[0].sourceRestriction, 'version_changed');
  await hub.shutdown();
  const offlineHub = await useHub(t, null, [], hub.directory);
  assert.equal((await offlineHub.json(original)).access, 'retained');
  assert.equal((await offlineHub.json(path)).design.result.data.testCase.checks[0].expected, 'Review is required.');
  await offlineHub.json(base + '/knowledge/revoke', { snapshotId: snapshot.id, confirm: true });
  await offlineHub.json(original, undefined, 403);
  await offlineHub.json(path, undefined, 403);
});

test('Hub refuses unavailable downloads, changed chunks and repeated unverified spans before inference', async (t) => {
  for (const [name, controls] of Object.entries({ noDownload: { deny: true }, editedChunk: { edit: true }, repeated: { repeat: true } })) {
    const provider = fakeProvider(controls);
    const requests = [];
    const hub = await useHub(t, provider.client, requests);
    const project = await hub.json('/api/projects', { name }, 201);
    const base = '/api/projects/' + project.id;
    await hub.json(base + '/knowledge', binding('public-kb', ['doc-v2']), controls.deny ? 403 : 200);
    if (!controls.deny) {
      const { run } = await runResearch(hub, base, 'BAZAARESCALATE');
      assert.equal(run.research[0].result.status, 'blocked');
      assert.deepEqual(run.research[0].sources, []);
    }
    assert.deepEqual(requests, []);
  }
});

test('persists upstream permission denials during search or design and requires an online recheck to reopen', { timeout: 10_000 }, async (t) => {
  for (const stage of ['search', 'design']) await t.test(stage, async (t) => {
    const provider = fakeProvider();
    const requests = [];
    const hub = await useHub(t, provider.client, requests);
    const project = await hub.json('/api/projects', { name: 'Historical access ' + stage }, 201);
    const base = '/api/projects/' + project.id;
    const bound = await hub.json(base + '/knowledge', binding('public-kb', ['doc-v2']));
    const snapshot = bound.project.snapshots.at(-1);
    const original = `${base}/snapshots/${snapshot.id}/sources/${snapshot.sources[0].id}`;
    const { path, run } = await runResearch(hub, base, 'BAZAARESCALATE');
    assert.equal(run.research[0].result.status, 'ok');
    assert.equal(requests.length, 1);
    const denied = provider.denyOn(stage === 'search' ? '/hybrid-search' : '/good-chunk');
    if (stage === 'search') {
      await hub.json(path + '/research', { question: 'BAZAARESCALATE', allowModel: true }, 202);
    } else {
      await hub.json(path + '/design', {
        turnId: run.research[0].id, sourceIds: ['S1'], scope: 'Synthetic design', confirm: true,
      }, 202);
    }
    await denied;
    await hub.shutdown();
    assert.equal(requests.length, 1);

    const disconnected = await useHub(t, null, [], hub.directory);
    await disconnected.json(path, undefined, 403);
    await disconnected.json(original + '?download', undefined, 403);
    await disconnected.shutdown();

    provider.restore();
    const resumed = await useHub(t, provider.client, [], hub.directory);
    assert.equal((await resumed.json(original)).access, 'verified');
    const persisted = await resumed.json(path);
    const attempted = stage === 'search' ? persisted.research.at(-1) : persisted.design;
    assert.equal(attempted.result.status, 'blocked');
    assert.equal(persisted.research[0].result.status, 'ok');
  });
});

test('short answers reuse pinned external excerpts and refuse dispatch when the source changed', async (t) => {
  const provider = fakeProvider();
  const requests = [];
  const hub = await useHub(t, provider.client, requests, undefined, undefined, ['Which order type are you testing?']);
  const project = await hub.json('/api/projects', { name: 'Order clarification' }, 201);
  const base = '/api/projects/' + project.id;
  await hub.json(base + '/knowledge', binding('public-kb', ['doc-v2']));
  const first = await runResearch(hub, base, 'BAZAARESCALATE');
  const second = await runResearch(hub, base, 'BAZAARESCALATE');
  const followUp = ({ run }) => ({
    question: 'Ordinary',
    answerToTurnId: run.research[0].id, previousTurnId: run.research[0].id, allowModel: true,
  });
  await hub.json(first.path + '/research', followUp(first), 202);
  const successful = (await hub.idle(first.path)).research.at(-1);
  assert.equal(successful.result.status, 'ok');
  assert.deepEqual(successful.retainedResearch.findings, first.run.research[0].result.data.findings);
  assert.deepEqual(requests.at(-1).input.clarification.answers,
    [{ questions: ['Which order type are you testing?'], answer: 'Ordinary' }]);
  provider.replaceFile(fakeDocument.replace('from HKD', 'above HKD'));
  await hub.json(second.path + '/research', followUp(second), 202);
  const blocked = (await hub.idle(second.path)).research.at(-1);
  assert.equal(blocked.result.status, 'blocked');
  assert.equal(blocked.result.error.code, 'source_unavailable');
  assert.equal(requests.length, 3);
});

test('records upload failure durably and retries only after a known rejection and explicit request', async (t) => {
  for (const uploadFailure of ['rejected', 'unknown']) {
    const provider = fakeProvider({ uploadFailure });
    const hub = await useHub(t, provider.client, []);
    const project = await hub.json('/api/projects', { name: uploadFailure }, 201);
    const base = '/api/projects/' + project.id;
    const approval = await hub.json(base + '/knowledge', binding('public-kb', ['doc-v2']));
    const upload = { file: { name: 'synthetic.txt', base64: Buffer.from('example').toString('base64') },
      confirm: true, snapshotId: approval.project.snapshots.at(-1).id };
    const endpoint = base + '/knowledge/uploads';
    const first = await hub.json(endpoint, upload);
    assert.equal(first.status, uploadFailure === 'unknown' ? 'submission-unknown' : 'rejected');
    assert.equal((await hub.json(endpoint, upload)).id, first.id);
    assert.equal(provider.attempts(), 1);
    const requested = await hub.json(endpoint, { ...upload, retryRejected: true });
    if (uploadFailure === 'unknown') {
      assert.equal(requested.id, first.id);
      assert.equal(provider.attempts(), 1);
    } else {
      assert.equal(requested.retryOf, first.id);
      assert.equal(requested.documentId, 'new-demo-doc');
      assert.equal(provider.attempts(), 2);
    }
  }
});

test('upload requires the currently approved knowledge snapshot and never dispatches stale bytes', async (t) => {
  const provider = fakeProvider({ uploadFailure: 'none' });
  const hub = await useHub(t, provider.client, []);
  const project = await hub.json('/api/projects', { name: 'Explicit upload destination' }, 201);
  const base = '/api/projects/' + project.id;
  const endpoint = base + '/knowledge/uploads';
  const first = await hub.json(base + '/knowledge', binding('public-kb', ['doc-v2']));
  const upload = { file: { name: 'practice.txt', base64: Buffer.from('Synthetic source').toString('base64') }, confirm: true };
  await hub.json(endpoint, upload, 409);
  const second = await hub.json(base + '/knowledge', binding('second-kb', ['second-doc']));
  await hub.json(endpoint, { ...upload, snapshotId: first.project.snapshots.at(-1).id }, 409);
  assert.equal(provider.attempts(), 0);
  const exact = await hub.json(endpoint, { ...upload, snapshotId: second.project.snapshots.at(-1).id });
  assert.equal(exact.kbId, 'second-kb');
  assert.equal(exact.documentId, 'new-demo-doc');
  assert.equal(provider.attempts(), 1);
});

test('uses real scoped Lite search and originals for Hub research and design', { skip: !env }, async (t) => {
  // The optional live fixture uses an existing Traditional Chinese source and exemption.
  const liveThreshold = 'BAZAARESCALATE \u898f\u5247\uff1a\u53ea\u6709\u8a02\u55ae\u91d1\u984d\u9054\u5230 300 ' +
    '\u6e2f\u5143\u624d\u9700\u8986\u6838\uff1b\u7b49\u65bc 300 \u4ea6\u9700\u8981\u8986\u6838\u3002';
  const liveExemption = '\u7372\u8c41\u514d\u7684\u6148\u5584\u8a02\u55ae\u4e0d\u53d7\u6b64\u9580\u6abb\u9650\u5236\u3002';
  const readonly = createWeKnora({ origin: env.origin, readKey: env.readKey });
  const requests = [];
  const hub = await useHub(t, readonly, requests, undefined, liveExemption);
  const project = await hub.json('/api/projects', { name: 'Fresh synthetic' }, 201);
  const base = '/api/projects/' + project.id;
  for (const lane of [env.vaultKB, env.deniedKB]) {
    const response = await hub.http(base + '/knowledge', binding(lane, [env.files.vault.id]));
    assert.equal(response.status, 403);
  }
  const selected = await hub.json(base + '/knowledge', binding(env.allowedKB, [env.files.release2.id]));
  const snapshot = selected.project.snapshots.at(-1);
  const original = `${base}/snapshots/${snapshot.id}/sources/${snapshot.sources[0].id}`;
  for (const question of ['VAULTONLYZEBRA', 'B9_UNLISTED_NOT_IN_EVIDENCE']) {
    const { run } = await runResearch(hub, base, question);
    assert.deepEqual(run.research[0].sources, []);
    assert.equal(run.research[0].result.status, 'blocked');
  }
  assert.equal(requests.length, 0);
  const query = 'BAZAARESCALATE';
  const research = await runResearch(hub, base, query);
  assert.match(research.run.research[0].sources[0].text, /\u9054\u5230 300/u);
  assert.doesNotMatch(research.run.research[0].sources[0].text, /\u8d85\u904e 300/u);
  const turn = research.run.research[0];
  await hub.json(research.path + '/design', { turnId: turn.id, sourceIds: ['S1'], scope: 'HKD 300 ordinary order', confirm: true }, 202);
  const result = await hub.idle(research.path);
  assert.equal(result.designReview?.result?.data?.verdict, 'proceed', JSON.stringify(result.design));
  const frozen = result.design.result.data.testCase.checks[0].citations;
  assert.equal(frozen[0].quote, liveThreshold);
  assert.equal(frozen[1].quote, liveExemption);
  const originalBytes = Buffer.from(await (await hub.http(original + '?download')).arrayBuffer());
  assert.equal(sha('sha256', originalBytes), snapshot.sources[0].sha256);
  const other = await hub.json(base + '/knowledge', binding(env.allowedKB, [env.files.release1.id]));
  const otherOriginal = other.project.snapshots.at(-1).sources[0];
  assert.equal(otherOriginal.title, snapshot.sources[0].title);
  assert.notEqual(otherOriginal.id, snapshot.sources[0].id);
  assert.notEqual(otherOriginal.sha256, snapshot.sources[0].sha256);
  assert.match((await hub.json(`${base}/snapshots/${other.project.snapshots.at(-1).id}/sources/${otherOriginal.id}`)).lines.join('\n'), /\u8d85\u904e 300/u);
  assert.match((await hub.json(original)).lines.join('\n'), /\u9054\u5230 300/u);
  assert.equal((await hub.json(research.path)).design.result.data.testCase.checks[0].citations[0].quote, liveThreshold);
  assert.equal((await hub.http(original, undefined, false)).status, 401);
  await hub.shutdown();

  const wrongScope = createWeKnora({ origin: env.origin, readKey: env.wrongKey });
  const deniedHub = await useHub(t, wrongScope, [], hub.directory);
  await deniedHub.json(original, undefined, 403);
  await deniedHub.json(research.path, undefined, 403);
});

test('real upload is explicit, uses scoped ingest, preserves tags and never resubmits the same bytes', { skip: !env }, async (t) => {
  const client = createWeKnora({ origin: env.origin, readKey: env.readKey, writeKey: env.writeKey });
  const hub = await useHub(t, client, []);
  const project = await hub.json('/api/projects', { name: 'Synthetic upload' }, 201);
  const base = '/api/projects/' + project.id;
  const approval = await hub.json(base + '/knowledge', binding(env.allowedKB, [env.files.release2.id]));
  const note = Buffer.from(`P2 upload acceptance for a fresh synthetic source. ${randomUUID()}\n`);
  const upload = { file: { name: 'lending.txt', base64: note.toString('base64') }, tagId: env.tagId, confirm: true,
    snapshotId: approval.project.snapshots.at(-1).id };
  await hub.json(base + '/knowledge/uploads', { ...upload, confirm: false }, 403);
  const result = await hub.json(base + '/knowledge/uploads', upload);
  assert.ok(result.documentId, JSON.stringify(result));
  assert.equal(result.sha256, sha('sha256', note));
  assert.equal((await hub.json(base + '/knowledge/uploads', upload)).id, result.id);
  const deadline = Date.now() + 120000;
  let final;
  while (Date.now() < deadline) {
    final = await hub.json(`${base}/knowledge/uploads/${result.id}`);
    if (['failed', 'completed'].includes(final.status)) break;
    await setTimeout(200);
  }
  assert.equal(final.status, 'completed', JSON.stringify(final));
  assert.deepEqual(final.tagIds, [env.tagId]);
  const fresh = await hub.json(base + '/knowledge', binding(env.allowedKB, [result.documentId]));
  const snapshot = fresh.project.snapshots.at(-1);
  const original = `${base}/snapshots/${snapshot.id}/sources/${snapshot.sources[0].id}`;
  const bytes = Buffer.from(await (await hub.http(original + '?download')).arrayBuffer());
  assert.deepEqual(bytes, note);
});

test('a disposable real reparse blocks stale design and a retained Run reopens after upstream deletion', { skip: !env }, async (t) => {
  const client = createWeKnora({ origin: env.origin, readKey: env.readKey, writeKey: env.writeKey });
  const requests = [];
  const hub = await useHub(t, client, requests);
  const project = await hub.json('/api/projects', { name: 'Fresh reparse/delete control' }, 201);
  const base = '/api/projects/' + project.id;
  const approval = await hub.json(base + '/knowledge', binding(env.allowedKB, [env.files.release2.id]));
  const disposable = Buffer.from(fakeDocument + '\nIsolated deletion control ' + randomUUID());
  const upload = await hub.json(base + '/knowledge/uploads', {
    file: { name: 'p2-disposable-deletion.txt', base64: disposable.toString('base64') }, confirm: true,
    snapshotId: approval.project.snapshots.at(-1).id,
  });
  assert.ok(upload.documentId, JSON.stringify(upload));
  const uploadPath = `${base}/knowledge/uploads/${upload.id}`;
  async function parsed(after = 0) {
    const deadline = Date.now() + 120000;
    while (Date.now() < deadline) {
      const stage = await hub.json(uploadPath);
      if (stage.status === 'completed' && stage.parse?.attempt > after) return stage.parse.attempt;
      await setTimeout(200);
    }
    assert.fail('WeKnora did not finish parsing the disposable control.');
  }
  const first = await parsed();
  const selected = await hub.json(base + '/knowledge', binding(env.allowedKB, [upload.documentId]));
  const snap = selected.project.snapshots.at(-1);
  const original = `${base}/snapshots/${snap.id}/sources/${snap.sources[0].id}`;
  const existing = await runResearch(hub, base, 'BAZAARESCALATE');
  const research = await runResearch(hub, base, 'BAZAARESCALATE');
  const design = (entry) => hub.json(entry.path + '/design', {
    turnId: entry.run.research[0].id, sourceIds: ['S1'], scope: 'Check the rule at HKD 300', confirm: true,
  }, 202);
  await design(existing);
  assert.equal((await hub.idle(existing.path)).designReview.result.data.verdict, 'proceed');
  const oldChunk = research.run.research[0].sources[0].upstream.chunkId;
  const before = requests.length;
  const headers = { Authorization: 'Bearer ' + env.admin, 'Content-Type': 'application/json' };
  const docPath = `${env.origin}/api/v1/knowledge/${upload.documentId}`;
  const reparse = await fetch(docPath + '/reparse', { headers, method: 'POST', body: JSON.stringify({
    process_config: { summary_enabled: false, graph_enabled: false, question_generation_config: { enabled: false } },
  }) });
  assert.equal(reparse.status, 200);
  assert.ok(await parsed(first) > first);
  assert.equal((await fetch(env.origin + '/api/v1/chunks/by-id/' + oldChunk, { headers })).status, 404);
  await design(research);
  const blocked = await hub.idle(research.path);
  assert.equal(blocked.design.result.status, 'blocked');
  assert.equal(requests.length, before);
  assert.equal((await fetch(docPath, { headers, method: 'DELETE' })).status, 200);
  const deleteDeadline = Date.now() + 120000;
  let downloadStatus;
  while (Date.now() < deleteDeadline) {
    const response = await fetch(docPath + '/download', { headers });
    downloadStatus = response.status;
    await response.body?.cancel();
    if (downloadStatus === 404) break;
    await setTimeout(200);
  }
  assert.equal(downloadStatus, 404);
  assert.equal((await hub.json(original)).access, 'retained');
  assert.equal((await hub.json(existing.path)).design.result.data.testCase.checks[0].citations[0].quote, current);

  await hub.shutdown();
  const disconnected = await useHub(t, null, [], hub.directory);
  const downloaded = Buffer.from(await (await disconnected.http(original + '?download')).arrayBuffer());
  assert.deepEqual(disposable, downloaded);
  await disconnected.json(base + '/knowledge/revoke', { snapshotId: snap.id, confirm: true });
  await disconnected.json(original, undefined, 403);
});

test('Lite original mode surfaces independent PDF, Word, CSV and workbook locations and excludes uncertain content', { skip: !env }, async (t) => {
  const client = createWeKnora({ origin: env.origin, readKey: env.readKey });
  const requests = [];
  const hub = await useHub(t, client, requests);
  const project = await hub.json('/api/projects', { name: 'Local readers over selected Lite originals' }, 201);
  const base = '/api/projects/' + project.id;
  const docs = ['csv', 'docx', 'xlsx', 'pdf', 'scan'];
  const bound = await hub.json(base + '/knowledge', binding(env.allowedKB, docs.map((name) => env.files[name].id), 'original'));
  const snapshot = bound.project.snapshots.at(-1);
  for (const [query, kind, location, expected] of [
    ['ROUTEORANGE West', 'csv-row', { row: 3 }, /Region: West.*fee waived only for members, not visitors/],
    ['RECEIPTCOPY', 'docx-paragraph', { paragraph: 2 }, /Never attach an expired receipt unless supervisor approval is recorded/],
    ['DOCXTABLE', 'docx-row', { row: 2 }, /Publication: DOCXTABLE.*Permission: \u50c5\u9650\u5167\u90e8\uff1b\u4e0d\u5f97\u5916\u767c/],
    ['BULKPACK', 'xlsx-row', { sheet: 'Base Rules', row: 3 }, /Amount HKD: 30.*Operators: >=/],
    ['NIGHTLOCK', 'pdf-region', { page: 2 }, /Do not unlock unless two staff are present/],
  ]) {
    const { run } = await runResearch(hub, base, query);
    const turn = run.research[0];
    assert.equal(turn.result.status, 'ok', JSON.stringify(turn));
    const hit = turn.sources.find((item) => expected.test(item.text));
    assert.ok(hit, JSON.stringify(turn.sources));
    const native = hit.evidence.locations[0];
    assert.equal(native.kind, kind);
    for (const [field, value] of Object.entries(location)) assert.equal(native[field], value);
    const view = await hub.json(`${base}/snapshots/${snapshot.id}/sources/${hit.documentId}`);
    assert.equal(view.lines[hit.locator.startLine - 1], hit.text);
    assert.deepEqual(view.locations[hit.locator.startLine - 1], native);
  }
  const sent = requests.length;
  for (const query of ['RETURNREPEAT', 'SHEETQUOTA', 'CALCLIMIT', 'SCANONLYBLUE']) {
    const { run } = await runResearch(hub, base, query);
    assert.equal(run.research[0].result.status, 'blocked', JSON.stringify(run.research[0].sources));
    assert.deepEqual(run.research[0].sources, []);
  }
  assert.equal(requests.length, sent);
  const scan = snapshot.sources.find((doc) => doc.upstream.documentId === env.files.scan.id);
  const view = await hub.json(`${base}/snapshots/${snapshot.id}/sources/${scan.id}`);
  assert.match(view.limitations.join(' '), /OCR/);
  assert.deepEqual(view.lines, []);
});

test('local native import works without WeKnora and keeps originals and versioned reading views', async (t) => {
  const requests = [];
  const hub = await useHub(t, null, requests);
  const project = await hub.json('/api/projects', { name: 'Local and offline' }, 201);
  const base = '/api/projects/' + project.id;
  const rows = 'Region,Rule,Permission\r\nWest,ALWAYSALERT,Only members\r\nEast,ALWAYSALERT,All visitors\r\n';
  const file = (name, value) => ({ name, base64: Buffer.from(value).toString('base64') });
  const uploaded = await hub.json(base + '/sources', { files: [file('2026.csv', rows), file('unreadable.pdf', '%PDF-1.7')] });
  const first = uploaded.project.snapshots[0];
  const source = first.sources[0];
  assert.equal(first.connection, undefined);
  assert.equal(source.availability, 'readable');
  assert.match(source.viewSha256, /^[0-9a-f]{64}$/);
  assert.equal(first.sources[1].availability, 'original-only');
  const path = `${base}/snapshots/${first.id}/sources/${source.id}`;
  const original = Buffer.from(await (await hub.http(path + '?download')).arrayBuffer());
  assert.deepEqual(original, Buffer.from(rows));
  const ambiguous = await runResearch(hub, base, 'ALWAYSALERT');
  assert.equal(ambiguous.run.research[0].result.status, 'blocked');
  assert.equal(requests.length, 0);
  const research = await runResearch(hub, base, 'ALWAYSALERT West');
  const turn = research.run.research[0];
  const west = turn.sources.find((item) => item.text.includes('Only members'));
  const view = await hub.json(path);
  assert.equal(view.locations[west.locator.startLine - 1].row, 2);
  assert.match(west.text, /Region: West.*Permission: Only members/);
  await hub.json(base + '/sources', { files: [file('2026.csv', rows.replace('Only members', 'Anyone'))] });
  assert.match((await hub.json(path)).lines[1], /Only members/);
  await hub.shutdown();
  const restarted = await useHub(t, null, [], hub.directory);
  assert.deepEqual((await restarted.json(path)).locations[1], view.locations[1]);
  assert.equal((await restarted.json(research.path)).sourceIntegrity[source.id], 'local');
});

const formatFixtures = process.env.QUARS_KNOWLEDGE_FORMAT_FIXTURES;
test('local-only PDF, Word and Excel preserve native reading views', { skip: !formatFixtures }, async (t) => {
  const hub = await useHub(t, null, []);
  const project = await hub.json('/api/projects', { name: 'Local Office and PDF' }, 201);
  const base = '/api/projects/' + project.id;
  const inputs = ['Returns.pdf', 'Receipts.docx', 'Thresholds.xlsx', 'ImageOnly.pdf'];
  const files = await Promise.all(inputs.map(async (name) => ({
    name, base64: (await readFile(join(formatFixtures, name))).toString('base64'),
  })));
  await hub.json(base + '/sources', { files });
  for (const [query, kind] of [['NIGHTLOCK', 'pdf-region'], ['DOCXTABLE', 'docx-row'], ['BULKPACK', 'xlsx-row']]) {
    const { run } = await runResearch(hub, base, query);
    const hit = run.research[0].sources[0];
    assert.equal(hit?.evidence.locations[0].kind, kind);
  }
  for (const query of ['RETURNREPEAT', 'CALCLIMIT', 'SCANONLYBLUE']) {
    const { run } = await runResearch(hub, base, query);
    assert.equal(run.research[0].result.status, 'blocked');
    assert.deepEqual(run.research[0].sources, []);
  }
});

test('external case search and analyst decisions follow the pinned original access after denial', async (t) => {
  const provider = fakeProvider();
  const requests = [];
  const hub = await useHub(t, provider.client, requests);
  const project = await hub.json('/api/projects', { name: 'External case search' }, 201);
  const base = '/api/projects/' + project.id;
  await hub.json(base + '/knowledge', binding('public-kb', ['doc-v2']));
  const { path, run } = await runResearch(hub, base, 'BAZAARESCALATE');
  const selection = { turnId: run.research[0].id, sourceIds: ['S1'], scope: 'HKD 300 non-charity order', confirm: true };
  const decision = await hub.json(path + '/decisions', {
    ...selection, reuse: 'project', question: 'Does the charity exemption apply to this order?', answer: 'The ordinary order rule applies.',
  }, 201);
  await hub.json(path + '/design', { ...selection, decisionIds: [decision.id] }, 202);
  assert.equal((await hub.idle(path)).designReview.result.data.verdict, 'proceed');
  const filtered = base + '/cases?q=' + encodeURIComponent('Review threshold');
  assert.equal((await hub.json(filtered)).cases[0].title, 'Review threshold');
  const emptyRun = await hub.json(base + '/runs', {}, 201);
  const emptyPath = base + '/runs/' + emptyRun.id;
  assert.equal((await hub.json(emptyPath)).decisionOptions[0].answer, decision.answer);

  provider.revoke();
  assert.deepEqual((await hub.json(filtered)).cases, []);
  const redacted = (await hub.json(base + '/cases')).cases[0];
  assert.equal(redacted.title, 'WeKnora case');
  assert.equal(redacted.topic, '');
  assert.deepEqual((await hub.json(emptyPath)).decisionOptions, []);
  await hub.json(path, undefined, 403);
  const before = requests.length;
  await hub.json(emptyPath + '/research', {
    allowModel: true, question: 'Continue using this authority.', decisionIds: [decision.id],
  }, 202);
  const denied = await hub.idle(emptyPath);
  assert.equal(denied.research[0].result.error.code, 'source_unavailable');
  assert.equal(requests.length, before);
});
