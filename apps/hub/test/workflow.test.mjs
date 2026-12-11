import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import test from 'node:test';
import { findExcerpts, sha256 } from '../../../knowledge/index.mjs';
import { sitePolicy } from '../../../workers/browser/policy.mjs';
import { createHub } from '../server.mjs';

const origin = 'http://127.0.0.1';
const password = 'practice-operator-password';
const target = 'http://expense-demo:8787';
const siteTargets = new Map([[target, sitePolicy({ origin: target, startPaths: ['/'], writePaths: ['/expenses/save'] })]]);
const evidenceBytes = Buffer.from('{"url":"http://expense-demo:8787/","text":"Explanation required.","controls":[]}');

function fixtureEngine() {
  const verified = { inputTokens: 10, outputTokens: 5, totalTokens: 15 };
  const ok = (data, role) => ({ status: 'ok', data, calls: [{ provider: 'fixture', role, usage: verified }] });
  return {
    capabilities: () => ({ model: 'configured', browser: 'configured' }),
    async research({ task, sources }) {
      const excerpt = sources[0];
      return ok({
        answer: 'The business explanation can be blank.',
        findings: [{ statement: task.question, citations: [{ ...excerpt, quote: 'Meal expenses' }] }],
        questions: [],
      }, 'research');
    },
    async design({ sources }) {
      return ok({
        digest: 'fixture-design-digest', scenario: { title: 'Meal', objective: 'Check the boundary' },
        testCase: {
          title: 'Boundary draft', preconditions: [], testData: [], steps: [{ id: 'step', instruction: 'Save' }],
          checks: [{ id: 'check', title: 'Save with blank explanation', expected: 'Draft is saved.',
            citations: [{ ...sources[0], quote: 'Meal expenses' }], stepId: 'step' }],
        },
      }, 'design');
    },
    async reviewDesign({ design }) {
      return ok({ designDigest: design.digest, verdict: 'proceed', findings: [], summary: 'Scope supports the check.' }, 'design-review');
    },
    async execute({ design, authorization, artifactDir }) {
      assert.equal(authorization.allowWrites, true);
      assert.deepEqual(authorization.allowedActions, ['click']);
      assert.equal(authorization.url, target + '/');
      await mkdir(join(artifactDir, 'browser'), { recursive: true });
      await writeFile(join(artifactDir, 'browser', 'observation-1.json'), evidenceBytes);
      return ok({
        designDigest: design.digest, terminal: 'complete',
        checks: [{ checkId: 'check', status: 'observed', observed: 'Explanation required.', evidenceIds: ['observation-1'] }],
        observations: [],
        actions: [{ type: 'click', status: 'ok' }],
        artifacts: [{ id: 'observation-1', path: 'browser/observation-1.json',
          mime: 'application/json', sha256: sha256(evidenceBytes) }],
      }, 'browser-execution');
    },
    async reviewExecution({ execution, artifactDir }) {
      assert.ok(artifactDir);
      assert.equal(execution.artifacts.length, 1);
      return ok({ verdict: 'fail', summary: 'The site requires an explanation at the boundary.',
        checks: [{ checkId: 'check', verdict: 'fail', reason: 'Unexpected error.', evidenceIds: ['observation-1'] }] }, 'execution-review');
    },
  };
}

async function privatePort() {
  // Let the OS choose a private test port, then configure Host and Origin against it.
  const { createServer } = await import('node:net');
  const seed = createServer();
  seed.listen(0, '127.0.0.1');
  await once(seed, 'listening');
  const { port } = seed.address();
  await new Promise((resolve) => seed.close(resolve));
  return port;
}

async function start(directory, engine) {
  const port = await privatePort();
  const url = origin + ':' + port;
  const hub = await createHub({ directory, origins: [url], siteTargets, password, engine });
  hub.server.listen(port, '127.0.0.1');
  await once(hub.server, 'listening');

  let cookie;
  async function request(path, data, headers = {}) {
    if (cookie) headers = { cookie, ...headers };
    const response = await fetch(url + path, data === undefined ? { headers } : {
      method: 'POST', headers: { origin: url, 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(data),
    });
    if (response.headers.has('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
    return response;
  }
  async function json(path, body, status = 200, headers) {
    const response = await request(path, body, headers);
    const result = await response.json();
    assert.equal(response.status, status, JSON.stringify(result));
    return result;
  }
  async function idle(path) {
    for (let attempt = 0; attempt < 100; attempt++) {
      const run = await json(path);
      if (!run.active) return run;
      await sleep(20);
    }
    assert.fail('Run remained active.');
  }

  function partialPost(path, data) {
    const payload = JSON.stringify(data);
    const entered = new Promise((resolve) => {
      function onRequest(incoming) {
        if (incoming.url !== path || incoming.headers['x-test-body'] !== data.question) return;
        hub.server.off('request', onRequest);
        resolve();
      }
      hub.server.on('request', onRequest);
    });
    let outgoing;
    const completed = new Promise((resolve, reject) => {
      outgoing = httpRequest(url + path, {
        method: 'POST', headers: { origin: url, cookie, 'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload), 'X-Test-Body': data.question },
      }, response => {
        response.resume();
        response.once('end', () => resolve(response.statusCode));
        response.once('error', reject);
      });
      outgoing.once('error', reject);
      outgoing.write(payload.slice(0, 1));
    });
    return { entered, completed, finish: () => outgoing.end(payload.slice(1)) };
  }

  return { request, json, idle, partialPost, shutdown: hub.shutdown };
}

test('reports missing or changed cited Markdown and blocks dispatch while preserving the earlier design', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'qa-source-integrity-'));
  const engine = fixtureEngine();
  let executions = 0;
  const execute = engine.execute;
  engine.execute = (...args) => {
    executions++;
    return execute(...args);
  };
  const hub = await start(directory, engine);
  try {
    await hub.json('/api/login', { password });
    const project = await hub.json('/api/projects', { name: 'Original verification' }, 201);
    const base = '/api/projects/' + project.id;
    const document = Buffer.from('Meal expenses at 300.00 require review.\n');
    const imported = await hub.json(base + '/sources', { files: [{ name: 'Meal.md', base64: document.toString('base64') }] });
    const snapshot = imported.project.snapshots[0];
    const source = snapshot.sources[0];
    const original = join(directory, 'projects', project.id, 'originals', source.sha256);
    const sourcePath = `${base}/snapshots/${snapshot.id}/sources/${source.id}`;
    const { id } = await hub.json(base + '/runs', {}, 201);
    const path = base + '/runs/' + id;
    await hub.json(path + '/research', { question: 'Meal expenses review', allowModel: true }, 202);
    const { research: [turn] } = await hub.idle(path);
    await hub.json(path + '/design', { turnId: turn.id, sourceIds: ['S1'], scope: 'Synthetic meal', confirm: true }, 202);
    const prior = await hub.idle(path);
    assert.equal(prior.designReview.result.data.verdict, 'proceed');
    assert.equal(prior.sourceIntegrity[source.id], 'local');
    await writeFile(original, 'Changed bytes');
    assert.equal((await hub.json(path)).sourceIntegrity[source.id], 'mismatch');
    await hub.json(sourcePath, undefined, 409);
    await rm(original);
    assert.equal((await hub.json(path)).sourceIntegrity[source.id], 'missing');
    await hub.json(sourcePath + '?download', undefined, 409);
    await hub.json(path + '/execute', { purpose: 'Synthetic execution', confirm: true, allowWrites: true,
      allowModel: true, allowedActions: ['click'], url: target + '/' }, 202);
    const after = await hub.idle(path);
    assert.deepEqual(after.designReview, prior.designReview);
    assert.equal(after.execution.result.status, 'blocked');
    assert.equal(after.execution.result.error.code, 'source_unavailable');
    assert.equal(executions, 0);
  } finally {
    await hub.shutdown();
    await rm(directory, { recursive: true, force: true });
  }
});

test('opens a saved journey, versioned original and verified evidence after restart', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'astra-hub-test-'));
  let hub;
  try {
    hub = await start(directory, fixtureEngine());
    await hub.json('/api/status', undefined, 401);
    await hub.json('/api/login', { password }, 403, { origin: 'http://untrusted.invalid' });
    await hub.json('/api/login', { password });
    await assert.rejects(() => createHub({ directory, origins: [origin], password, engine: fixtureEngine() }), /Another QA Hub/u);
    const project = await hub.json('/api/projects', { name: 'Practice' }, 201);
    const root = '/api/projects/' + project.id;
    await hub.json(root + '/runs', {}, 409);
    const document = Buffer.from('# Drafts\r\n\r\nMeal expenses at 300.00 do not need an explanation.\r\n');
    const files = [{ name: 'Policy.md', base64: document.toString('base64') }];
    const imported = await hub.json(root + '/sources', { files });
    assert.equal(imported.changed, true);
    assert.equal((await hub.json(root + '/sources', { files })).changed, false);
    const firstSnapshot = imported.project.snapshots[0];

    const created = await hub.json(root + '/runs', {}, 201);
    assert.equal(created.snapshotId, firstSnapshot.id);
    const runPath = root + '/runs/' + created.id;
    await hub.json(runPath + '/research', { question: 'Is an explanation needed for Meal expenses at 300.00?' }, 400);
    await hub.json(runPath + '/research', {
      question: 'Is an explanation needed for Meal expenses at 300.00?', allowModel: true,
    }, 202);
    const research = (await hub.idle(runPath)).research[0];
    assert.equal(research.result.status, 'ok');
    assert.equal(research.sources[0].sha256, sha256(document));
    assert.equal(research.sources[0].locator.startLine, 1);
    assert.equal(research.sources[0].locator.endLine, 4);

    const updated = await hub.json(root + '/sources', {
      files: [{ ...files[0], base64: Buffer.from('# Rule replaced\nMeal expenses always need an explanation.').toString('base64') }],
    });
    assert.equal(updated.project.snapshots[1].sources[0].version, 2);

    await hub.json(runPath + '/design', { turnId: research.id, sourceIds: ['S999'],
      scope: 'Save a single Meal draft at 300.00.', confirm: true }, 400);
    await hub.json(runPath + '/design', { turnId: research.id, sourceIds: [research.sources[0].id],
      scope: 'Save a single Meal draft at 300.00.', confirm: true }, 202);
    const fixed = await hub.idle(runPath);
    assert.equal(fixed.designReview.result.data.verdict, 'proceed');
    assert.equal(fixed.confirmation.sources[0].version, 1);
    const amendment = { scope: 'Recheck one practice draft.', change: 'Name the ordinary applicant role.', confirm: true };
    const successor = await hub.json(runPath + '/revisions', amendment, 201);
    const duplicate = await hub.json(runPath + '/revisions', amendment, 201);
    assert.equal(duplicate.id, successor.id);
    assert.notEqual(successor.id, created.id);
    assert.equal(successor.revision.parentRunId, created.id);
    assert.equal(successor.snapshotId, firstSnapshot.id);
    const revised = await hub.idle(root + '/runs/' + successor.id);
    assert.equal(revised.confirmation.sources[0].version, 1);
    assert.equal(revised.confirmation.scope, amendment.scope);
    assert.equal(revised.revision.change, amendment.change);
    assert.equal((await hub.json(runPath)).confirmation.scope, fixed.confirmation.scope);

    const authorization = { purpose: 'This run may save its own draft.',
      allowedActions: ['click'], allowWrites: true, confirm: true };
    await hub.json(runPath + '/execute', { ...authorization, url: 'https://unconfigured.invalid/' }, 400);
    await hub.json(runPath + '/execute', { ...authorization, url: target + '/' }, 202);
    await hub.json(runPath + '/execute', { ...authorization, url: target + '/' }, 409);
    const completed = await hub.idle(runPath);
    assert.equal(completed.executionReview.result.data.verdict, 'fail');
    assert.equal(completed.integrity['observation-1'], 'verified');

    await hub.shutdown();
    hub = await start(directory, fixtureEngine());
    await hub.json(runPath, undefined, 401);
    await hub.json('/api/login', { password });
    const reopened = await hub.json(runPath);
    assert.equal(reopened.executionReview.result.data.summary, completed.executionReview.result.data.summary);
    assert.deepEqual(reopened.research[0].result.calls[0].usage, { inputTokens: 10, outputTokens: 5, totalTokens: 15 });

    const sourcePath = root + '/snapshots/' + firstSnapshot.id + '/sources/' + firstSnapshot.sources[0].id;
    const original = await hub.request(sourcePath + '?download');
    assert.equal(original.status, 200);
    assert.deepEqual(Buffer.from(await original.arrayBuffer()), document);
    const artifactPath = runPath + '/artifacts/observation-1';
    const evidence = await hub.request(artifactPath);
    assert.equal(evidence.status, 200);
    assert.deepEqual(Buffer.from(await evidence.arrayBuffer()), evidenceBytes);
    const partial = await hub.request(artifactPath, undefined, { range: 'bytes=0-5' });
    assert.equal(partial.status, 206);
    assert.deepEqual(Buffer.from(await partial.arrayBuffer()), evidenceBytes.subarray(0, 6));
    await writeFile(join(directory, 'projects', project.id, 'runs', created.id, 'artifacts', 'browser',
      'observation-1.json'), 'changed');
    assert.equal((await hub.json(runPath)).integrity['observation-1'], 'mismatch');
    await hub.json(artifactPath, undefined, 409);
  } finally {
    await hub?.shutdown();
    await rm(directory, { recursive: true, force: true });
  }
});


test('claims one same-run POST when two request bodies overlap', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'astra-hub-claim-'));
  const fixture = fixtureEngine();
  const { promise: finishResearch, resolve: release } = Promise.withResolvers();
  let dispatches = 0;
  const hub = await start(directory, {
    ...fixture,
    async research(input) {
      dispatches++;
      await finishResearch;
      return fixture.research(input);
    },
  });
  try {
    await hub.json('/api/login', { password });
    const project = await hub.json('/api/projects', { name: 'Concurrent practice' }, 201);
    const root = '/api/projects/' + project.id;
    await hub.json(root + '/sources', { files: [{ name: 'Policy.md', base64: Buffer.from('Meal expenses').toString('base64') }] });
    const run = await hub.json(root + '/runs', {}, 201);
    const path = root + '/runs/' + run.id;
    const first = hub.partialPost(path + '/research', { question: 'Meal A', allowModel: true });
    const second = hub.partialPost(path + '/research', { question: 'Meal B', allowModel: true });
    await Promise.all([first.entered, second.entered]);
    first.finish();
    second.finish();
    assert.deepEqual((await Promise.all([first.completed, second.completed])).sort(), [202, 409]);
    release();
    const saved = await hub.idle(path);
    assert.equal(dispatches, 1);
    assert.equal(saved.research.length, 1);
    assert.equal(saved.research[0].result.status, 'ok');
  } finally {
    release();
    await hub.shutdown();
    await rm(directory, { recursive: true, force: true });
  }
});


test('reopens known usage, indexed originals and an unknown action after SIGKILL', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'astra-hub-interrupted-'));
  let hub;
  let child;
  try {
    hub = await start(directory, fixtureEngine());
    await hub.json('/api/login', { password });
    const project = await hub.json('/api/projects', { name: 'Interruption practice' }, 201);
    const root = '/api/projects/' + project.id;
    await hub.json(root + '/sources', { files: [{ name: 'Policy.md', base64: Buffer.from('Meal expenses').toString('base64') }] });
    const run = await hub.json(root + '/runs', {}, 201);
    const path = root + '/runs/' + run.id;
    await hub.json(path + '/research', { question: 'Meal expenses', allowModel: true }, 202);
    const turn = (await hub.idle(path)).research[0];
    await hub.json(path + '/design', { turnId: turn.id, sourceIds: [turn.sources[0].id], scope: 'Practice scope', confirm: true }, 202);
    await hub.idle(path);
    await hub.shutdown();
    hub = null;

    const childUrl = origin + ':' + await privatePort();
    const hubModule = new URL('../server.mjs', import.meta.url).href;
    child = spawn(process.execPath, ['--input-type=module', '-e', `
      import { createHub } from ${JSON.stringify(hubModule)};
      import { mkdir, writeFile } from 'node:fs/promises';
      import { join } from 'node:path';
      const [directory, origin, password, target] = process.argv.slice(1);
      const siteTargets = new Map([[target, ${JSON.stringify(siteTargets.get(target))}]]);
      const engine = {
        async execute({ artifactDir, onProgress }) {
          const bytes = Buffer.from(${JSON.stringify(evidenceBytes.toString('base64'))}, 'base64');
          await mkdir(join(artifactDir, 'browser'));
          const artifact = { id: 'original', path: 'browser/observation.json', mime: 'application/json',
            sha256: ${JSON.stringify(sha256(evidenceBytes))} };
          await writeFile(join(artifactDir, artifact.path), bytes);
          onProgress({ artifact });
          onProgress({ observation: { id: artifact.id, sequence: 1, evidence: artifact } });
          onProgress({ calls: [{ role: 'browser-execution', usage: { totalTokens: 15 } }], pendingCall: null });
          onProgress({ pendingAction: { action: { type: 'click' }, beforeEvidenceId: artifact.id, status: 'pending' } });
          onProgress({ calls: [{ role: 'browser-execution', usage: { totalTokens: 15 } }],
            pendingCall: { role: 'browser-execution', usageStatus: 'unknown' } });
          process.send('checkpoint');
          await new Promise(() => {});
        }
      };
      const { server } = await createHub({ directory, origins: [origin], password, siteTargets, engine });
      server.listen(Number(new URL(origin).port), '127.0.0.1', () => process.send('listening'));
    `, directory, childUrl, password, target], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    const earlyExit = once(child, 'exit').then(([code, signal]) => { throw new Error(`Hub child exited early: ${code ?? signal}`); });
    assert.equal((await Promise.race([once(child, 'message'), earlyExit]))[0], 'listening');
    const post = (route, data, cookie) => fetch(childUrl + route, {
      method: 'POST', headers: { origin: childUrl, 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}) },
      body: JSON.stringify(data),
    });
    const auth = await post('/api/login', { password });
    const cookie = auth.headers.get('set-cookie').split(';')[0];
    const checkpoint = once(child, 'message');
    assert.equal((await post(path + '/execute', { url: target, allowedActions: ['click'], allowWrites: true,
      confirm: true, purpose: 'Practice only' }, cookie)).status, 202);
    assert.equal((await Promise.race([checkpoint, earlyExit]))[0], 'checkpoint');
    const during = await (await fetch(childUrl + path, { headers: { cookie } })).json();
    assert.equal(during.active, 'execution');
    assert.equal(during.integrity.original, 'verified');
    child.kill('SIGKILL');
    await once(child, 'close');
    child = null;

    hub = await start(directory, fixtureEngine());
    await hub.json('/api/login', { password });
    const recovered = await hub.json(path);
    assert.equal(recovered.active, null);
    assert.equal(recovered.executionReview, null);
    const result = recovered.execution.result;
    assert.equal(result.usageUnknown, true);
    assert.equal(result.calls[0].usage.totalTokens, 15);
    assert.equal(result.calls[1].usageStatus, 'unknown');
    assert.equal(result.calls[1].status, 'interrupted');
    assert.equal(result.data.terminal, 'effect_unknown');
    assert.equal(result.data.actions[0].status, 'effect_unknown');
    assert.equal(result.data.actions[0].beforeEvidenceId, 'original');
    assert.equal(result.data.observations[0].evidence.id, 'original');
    assert.equal(recovered.integrity.original, 'verified');
    const opened = await hub.request(path + '/artifacts/original');
    assert.deepEqual(Buffer.from(await opened.arrayBuffer()), evidenceBytes);
    await hub.json(path + '/execute', { url: target, allowedActions: ['click'], allowWrites: true,
      confirm: true, purpose: 'Practice only' }, 409);
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
      await once(child, 'close');
    }
    await hub?.shutdown();
    await rm(directory, { recursive: true, force: true });
  }
});


test('sends matched short sources with complete contextual paragraphs and keeps long exact excerpts', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'astra-short-excerpts-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await mkdir(join(directory, 'originals'));
  const short = [
    '# Standalone policy', '', '## Meal draft', '', 'A Meal draft has a boundary for explanations.', '',
    'Follow ordinary recording rules.', '', 'Relevant categories are documented separately.', '',
    '## Final receipt', '', 'The archive row displays the unique reference after recording completes.'
  ].join('\n');
  // The non-Latin phrase for garden ticket lets one query match across scripts.
  const gardenTicket = '\u5ead\u5712\u7968';
  const foreign = `# Policy in two languages\n\n${gardenTicket} must show the admission date.\n\n## Confirmation\n\nThe final receipt displays the vendor number.`;
  const unrelated = '# Inventory memo\n\nPrivate shorthand only applies to spare cabinets.';
  const long = [
    '# Large handbook', ...Array.from({ length: 140 }, () => 'Procedural text for ordinary annual activities.'),
    'The Meal reconciliation record has a precise numeric format.', 'Last paragraph with no related term.'
  ].join('\n');
  const sources = [];
  for (const [id, text] of Object.entries({ short, foreign, unrelated, long })) {
    const bytes = Buffer.from(text);
    const digest = sha256(bytes);
    await writeFile(join(directory, 'originals', digest), bytes);
    sources.push({ id, version: 1, title: id + '.md', sha256: digest });
  }

  const question = 'What reason does a Meal draft require? Cite the relevant passages.';
  const excerpts = await findExcerpts(directory, { sources }, question);
  const policy = excerpts.find(source => source.documentId === 'short');
  assert.equal(policy.text, short);
  assert.deepEqual(policy.locator, { startLine: 1, endLine: short.split('\n').length });
  assert.equal(policy.sha256, sources[0].sha256);
  assert.equal(excerpts.filter(source => source.documentId === 'short').length, 1);
  assert.deepEqual(excerpts.map(({ documentId }) => documentId), ['short', 'long']);
  assert.doesNotMatch(excerpts[1].text, /Large handbook/u);
  assert.match(excerpts[1].text, /Meal reconciliation/u);

  const otherQuestion = await findExcerpts(directory, { sources }, gardenTicket + ' confirmation?');
  assert.deepEqual(otherQuestion.map(({ documentId }) => documentId), ['foreign']);
  assert.equal(otherQuestion[0].text, foreign);
  assert.equal((await findExcerpts(directory, { sources }, gardenTicket))[0].text, foreign);
  assert.deepEqual(await findExcerpts(directory, { sources }, 'volcano'), []);
});
