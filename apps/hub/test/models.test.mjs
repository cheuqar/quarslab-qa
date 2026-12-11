import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createHttpModel } from '../../../adapters/http-responses.mjs';
import { createGoModel } from '../../../adapters/opencode-go.mjs';
import { createEngine } from '../../../engine/index.mjs';
import { createModelSettings } from '../models.mjs';
import { createHub } from '../server.mjs';

const call = {
  role: 'research', sessionId: 'fixture-session',
  messages: [{ role: 'system', content: 'fixture system' }, { role: 'user', content: 'fixture question' }],
};
const key = 'synthetic-credential-never-saved';
const model = 'fixture/model';
const textOutput = text => [{ type: 'message', content: [{ type: 'output_text', text }] }];
const fullUsage = { input_tokens: 8, output_tokens: 3, total_tokens: 11 };
const responseEvent = (response, type = 'response.completed') => ({ type, response });
const terminal = (output, usage = fullUsage) => responseEvent({ model, status: 'completed', output, usage });
const frame = value => 'data: ' + JSON.stringify(value) + '\n\n';

test('source launch requires exactly one absolute Go settings path and plain stop', async () => {
  const start = fileURLToPath(new URL('../../../personal/start-source.mjs', import.meta.url));
  const path = '--go-config=' + join(tmpdir(), 'go settings.json');
  const run = (...args) => promisify(execFile)(process.execPath, [start, ...args]);
  await assert.rejects(run('--go-config=go.json'), /Use an absolute path to your private OpenCode CLI settings/u);
  await assert.rejects(run(path, path), /or add stop with no options/u);
  await assert.rejects(run('stop', path), /or add stop with no options/u);
});

async function serverAt(t, handler) {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    return new Promise(resolve => server.close(resolve));
  });
  return 'http://127.0.0.1:' + server.address().port;
}

test('streams a split UTF-8 Responses body, authenticates, and accounts only supplied usage', async (t) => {
  const submitted = [];
  // The Japanese word for entrance starts with a three-byte code point.
  const multibyte = '\u5165\u53e3';
  const address = await serverAt(t, async (request, response) => {
    const parts = [];
    for await (const part of request) parts.push(part);
    submitted.push({ auth: request.headers.authorization, body: JSON.parse(Buffer.concat(parts)) });
    response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
    response.write('event: response.created\r\ndata: {"type":"response.created"}\r\n\r\n');
    const end = Buffer.from('data: ' + JSON.stringify(terminal(textOutput(multibyte))) + '\r\n\r\n');
    const split = end.indexOf(Buffer.from(multibyte[0])) + 1;
    response.write(end.subarray(0, split));
    await delay(10);
    response.end(end.subarray(split));
  });
  const adapter = createHttpModel({ endpoint: address + '/v1/responses', model, apiKey: key });
  const output = await adapter.complete(call);
  assert.equal(output.text, multibyte);
  assert.equal(output.receipt.usage.totalTokens, 11);
  assert.equal(output.receipt.usage.cachedInputTokens, null);
  assert.equal(output.receipt.costStatus, 'not_reported');
  assert.equal(output.receipt.endpoint, address + '/v1/responses');
  assert.equal(output.receipt.fallback, false);
  assert.ok(!JSON.stringify(output.receipt).includes(key));
  assert.deepEqual(submitted, [{ auth: 'Bearer ' + key, body: { model, stream: true, store: false, input: call.messages } }]);
  const directory = await mkdtemp(join(tmpdir(), 'qa-model-secret-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const apiKeyFile = join(directory, 'private');
  const fromFile = createHttpModel({ endpoint: address + '/v1/responses', model, apiKeyFile });
  await assert.rejects(fromFile.complete(call), error =>
    error.code === 'credential_unavailable' && error.receipt.usageStatus === 'not_sent');
  assert.equal(submitted.length, 1);
  await writeFile(apiKeyFile, key + '\n', { mode: 0o600 });
  await fromFile.complete(call);
  assert.deepEqual(submitted[1], submitted[0]);
});

test('refuses redirect, HTTP failure, truncation, tools, wrong model and credential reflection', async (t) => {
  const requested = [];
  const address = await serverAt(t, (request, response) => {
    const path = request.url.split('/')[1];
    requested.push(path);
    request.resume();
    if (path === 'redirect') return response.writeHead(307, { Location: '/forbidden/responses' }).end();
    if (path === 'limited') return response.writeHead(429).end('err: ' + key);
    if (path === 'json') return response.writeHead(200, { 'Content-Type': 'application/json' }).end('{}');
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const events = {
      missing: { type: 'response.output_text.delta', delta: 'partial' },
      failed: responseEvent({ model, status: 'failed', usage: fullUsage, error: { message: key } }, 'response.failed'),
      tools: terminal([{ type: 'function_call', name: 'unsafe' }]),
      wrong: responseEvent({ model: 'different', status: 'completed', output: textOutput('wrong') }),
      echo: terminal(textOutput(key)),
      unknown: terminal(textOutput('complete'), {}),
    };
    response.end(path === 'malformed' ? 'data: invalid-json\n\n' : frame(events[path]));
  });
  const complete = path => createHttpModel({ endpoint: address + '/' + path + '/responses', model, apiKey: key }).complete(call);
  const cases = {
    redirect: 'endpoint_redirect', limited: 'endpoint_http', json: 'endpoint_unsupported',
    missing: 'endpoint_incomplete', failed: 'endpoint_incomplete', tools: 'endpoint_unsupported',
    wrong: 'endpoint_model_mismatch', echo: 'endpoint_secret_echo', malformed: 'endpoint_protocol',
  };
  for (const [path, code] of Object.entries(cases)) {
    await assert.rejects(complete(path), (error) => {
      assert.equal(error.code, code);
      assert.equal(error.receipt.fallback, false);
      assert.ok(!JSON.stringify(error.receipt).includes(key));
      assert.equal(error.receipt.usageStatus, ['failed', 'tools', 'echo'].includes(path) ? 'reported' : 'unknown');
      return true;
    });
  }
  const { receipt } = await complete('unknown');
  assert.equal(receipt.usageStatus, 'unknown');
  assert.equal(receipt.usage, null);
  assert.deepEqual(requested, [...Object.keys(cases), 'unknown']);
  assert.throws(() => createHttpModel({ endpoint: 'http://other.example/v1/responses', model }));
  assert.throws(() => createHttpModel({ endpoint: 'https://secret@other.example/v1/responses', model }));
  assert.throws(() => createHttpModel({ endpoint: 'https://opencode.ai/inference/go/openai/v1/responses', model }));
});

test('cancels an in-flight stream and records possible usage without redispatch', { timeout: 5000 }, async (t) => {
  let requests = 0;
  let notify;
  const headersSent = new Promise(resolve => { notify = resolve; });
  const address = await serverAt(t, (request, response) => {
    request.resume();
    requests += 1;
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.write(frame({ type: 'response.output_text.delta', delta: 'partial' }));
    notify();
  });
  const adapter = createHttpModel({ endpoint: address + '/v1/responses', model });
  const stopped = new AbortController();
  const completed = adapter.complete({ ...call, signal: stopped.signal });
  await headersSent;
  stopped.abort();
  await assert.rejects(completed, error => error.code === 'cancelled' && error.receipt.usageStatus === 'unknown');
  await assert.rejects(adapter.complete({ ...call, signal: stopped.signal }), error =>
    error.code === 'cancelled' && error.receipt.usageStatus === 'not_sent');
  assert.equal(requests, 1);
});

test('Go still requires a matching model, eligible subscription and zero balance charge', async (t) => {
  const adapter = createGoModel({ apiKey: key });
  const pinned = adapter.details.model;
  const good = { model: pinned, status: 'completed', output: textOutput('result'),
    usage: { ...fullUsage, opencode: { billing_source: 'go', allowance: 0.01 }, cost: 0 } };
  let response;
  const fetchMock = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, adapter.details.endpoint);
    assert.equal(options.headers.authorization, 'Bearer ' + key);
    assert.equal(options.redirect, 'error');
    const payload = JSON.parse(options.body);
    assert.equal(payload.model, pinned);
    assert.deepEqual(payload.reasoning, { effort: 'high' });
    return response;
  });
  for (const [result, code] of [
    [good, undefined],
    [{ ...good, model: 'other-model' }, 'go_model_unverified'],
    [{ ...good, usage: { ...good.usage, cost: 0.02 } }, 'go_billing_unverified'],
    [{ ...good, usage: { ...good.usage, opencode: { billing_source: 'balance' } } }, 'go_billing_unverified'],
  ]) {
    response = new Response(frame(responseEvent(result)));
    if (code) await assert.rejects(adapter.complete(call), error => error.code === code);
    else {
      const { receipt } = await adapter.complete(call);
      assert.equal(receipt.costStatus, 'verified_subscription');
      assert.equal(receipt.usage.totalTokens, 11);
      assert.equal(receipt.allowance, 0.01);
    }
  }
  response = new Response('refused', { status: 401 });
  await assert.rejects(adapter.complete(call), error => error.code === 'go_access');
  response = new Response('limited', { status: 429 });
  await assert.rejects(adapter.complete(call), error => error.code === 'go_limited');
  assert.equal(fetchMock.mock.callCount(), 6);
});

test('uses a standalone Console export and only retries an explicitly unsupported flag', { skip: process.platform === 'win32' }, async (t) => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'qa-go-cli-')));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const cli = join(directory, 'opencode');
  const log = join(directory, 'attempts');
  const fetchMock = t.mock.method(globalThis, 'fetch', async (_url, options) => {
    assert.equal(options.headers.authorization, 'Bearer ' + key);
    return new Response(frame(responseEvent({
      model: 'deepseek-v4.1-flash', status: 'completed', output: textOutput('result'),
      usage: { ...fullUsage, opencode: { billing_source: 'go' }, cost: 0 },
    })));
  });
  const exportCredential = `printf '%s\\n' '[{"active":true,"value":{"type":"oauth","access":"${key}","expires":9000000000000}}]'`;
  for (const [mode, failure, attempts] of [
    ['standalone', '', '--standalone\n'],
    ['legacy', 'Unrecognized flag: --standalone in command opencode auth export', '--standalone\n\n'],
    ['denied', 'Console credential unavailable', '--standalone\n'],
  ]) {
    await writeFile(log, '');
    const script = ['#!/bin/sh', 'printf \'%s\\n\' "$4" >> "$(dirname "$0")/attempts"',
      ...(failure ? [`if [ "$4" = --standalone ]; then echo '${failure}' >&2; exit 1; fi`] : []), exportCredential].join('\n');
    await writeFile(cli, script, { mode: 0o700 });
    const adapter = createGoModel({ cli, cliSha256: createHash('sha256').update(script).digest('hex') });
    if (mode === 'denied') {
      await assert.rejects(adapter.complete(call), error => error.code === 'credential_unavailable' &&
        error.receipt.usageStatus === 'not_sent' && !JSON.stringify(error.receipt).includes(key));
    } else {
      const result = await adapter.complete(call);
      assert.equal(result.receipt.costStatus, 'verified_subscription');
      assert.ok(!JSON.stringify(result.receipt).includes(key));
    }
    assert.equal(await readFile(log, 'utf8'), attempts);
  }
  assert.equal(fetchMock.mock.callCount(), 2);
});

test('requires authenticated settings and current action consent, then reopens saved usage with the model disabled', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'qa-model-test-'));
  const password = 'test-only-hub-password';
  const sent = [];
  const address = await serverAt(t, (request, response) => {
    request.resume();
    sent.push(request.url);
    const text = JSON.stringify({ answer: 'Reviewed the example.', findings: [], questions: [] });
    response.writeHead(200, { 'Content-Type': 'text/event-stream' }).end(frame(terminal(textOutput(text))));
  });
  let currentHub;
  let origin;
  async function start() {
    const seed = createServer();
    seed.listen(0, '127.0.0.1');
    await once(seed, 'listening');
    const { port } = seed.address();
    await new Promise(resolve => seed.close(resolve));
    origin = 'http://127.0.0.1:' + port;
    const modelSettings = createModelSettings({ personal: true, env: {} });
    currentHub = await createHub({
      directory, origins: [origin], password, personal: true, modelSettings,
      engine: createEngine({ model: modelSettings.adapter }),
    });
    currentHub.server.listen(port, '127.0.0.1');
    await once(currentHub.server, 'listening');
  }
  t.after(async () => {
    await currentHub?.shutdown();
    await rm(directory, { recursive: true, force: true });
  });
  await start();
  let cookie;
  async function api(path, body, status = 200, suppliedOrigin = origin) {
    const response = await fetch(origin + '/api/' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { origin: suppliedOrigin, 'content-type': 'application/json',
        ...(cookie ? { cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    assert.equal(response.status, status);
    const value = await response.json();
    assert.ok(!JSON.stringify(value).includes(key));
    if (path === 'login' && response.ok) cookie = response.headers.get('set-cookie').split(';')[0];
    return value;
  }
  async function setEndpoint(path) {
    const { modelSettings } = await api('model', { provider: 'http-responses', endpoint: address + path, model,
      apiKey: key, approve: true });
    return modelSettings.current;
  }
  const { id } = await api('model', { provider: 'disabled' }, 401);
  assert.equal(id, undefined);
  await api('login', { password });
  assert.equal((await api('status')).capabilities.model, 'unavailable');
  await api('model', { provider: 'opencode-go', apiKey: key, approve: true }, 403, 'http://outside.example');
  await api('model', { provider: 'opencode-go', apiKey: key }, 400);
  const go = (await api('model', { provider: 'opencode-go', apiKey: key, approve: true })).modelSettings.current;
  assert.equal(go.mode, 'memory');
  assert.equal(go.verification, 'configured');
  assert.match(go.endpoint, /^https:\/\/opencode\.ai\//u);
  const old = await setEndpoint('/old/responses');
  const next = await setEndpoint('/second/responses');
  assert.notEqual(old.id, next.id);
  assert.deepEqual(sent, []);
  const project = await api('projects', { name: 'Offline project' }, 201);
  const root = 'projects/' + project.id;
  await api(root + '/sources', { files: [{
    name: 'practice.md', base64: Buffer.from('A synthetic test source asserts a threshold of 3.').toString('base64'),
  }] });
  const run = await api(root + '/runs', {}, 201);
  const path = root + '/runs/' + run.id;
  const request = { question: 'What is the test threshold?', allowModel: true };
  await api(path + '/research', { ...request, allowModel: false, modelConsent: next.id }, 400);
  await api(path + '/research', { ...request, modelConsent: old.id }, 409);
  assert.deepEqual(sent, []);
  await api(path + '/research', { ...request, modelConsent: next.id }, 202);
  let saved;
  for (let tries = 0; tries < 80; tries += 1) {
    saved = await api(path);
    if (!saved.active) break;
    await delay(20);
  }
  assert.equal(saved.research[0].result.status, 'ok');
  assert.equal(saved.research[0].modelConsent.endpoint, next.endpoint);
  assert.deepEqual(sent, ['/second/responses']);
  assert.equal((await api('status')).modelSettings.current.verification, 'http-response');
  await api('model', { provider: 'disabled' });
  await api(path + '/research', { ...request, modelConsent: next.id }, 409);
  assert.equal((await api(path)).research[0].result.calls[0].usage.totalTokens, 11);
  await currentHub.shutdown();
  currentHub = null;
  await start();
  cookie = undefined;
  await api('login', { password });
  assert.equal((await api('status')).modelSettings.current, null);
  assert.deepEqual((await api(path)).research, saved.research);
  const workspaceBytes = await readFile(join(directory, 'hub.sqlite'));
  assert.ok(!workspaceBytes.includes(key));
  assert.deepEqual(sent, ['/second/responses']);
});
