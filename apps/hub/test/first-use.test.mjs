import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createEngine } from '../../../engine/index.mjs';
import { createModelSettings } from '../models.mjs';
import { createHub } from '../server.mjs';

const password = 'practice-only-operator';
const model = 'fixture/research';
const policy = 'For a Meal expense of 300, a business explanation is optional.\n';
const scope = 'Observe whether a Meal expense of 300 accepts a blank explanation.';

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return 'http://127.0.0.1:' + server.address().port;
}

async function fixture(t, { rejectFirst = false } = {}) {
  const requests = [];
  let rejectReview = true;
  const endpoint = createServer(async (request, response) => {
    const parts = [];
    for await (const part of request) parts.push(part);
    const { input: messages } = JSON.parse(Buffer.concat(parts));
    const input = JSON.parse(messages[1].content);
    requests.push(input);
    if (rejectFirst && requests.length === 1) return response.writeHead(401).end('synthetic rejection');
    const source = input.sources?.find(source => source.text.trim() === policy.trim());
    const quote = source && { id: source.id, locator: source.locator, quote: policy.trim() };
    let answer;
    if ('history' in input) {
      const count = input.clarification?.answers.length ?? 0;
      answer = {
        answer: count ? 'I recorded your test conditions.' : 'The policy makes the explanation optional.',
        questions: count === 0 ? ['Which expense category?'] : count === 1 ? ['What value will you enter?'] : [],
        findings: count ? [] : [
          { statement: 'A Meal expense is in scope.', citations: [quote] },
          { statement: 'An explanation is optional at 300.', citations: [quote] },
        ],
      };
    } else if ('testCase' in input) {
      if (rejectReview) {
        rejectReview = false;
        return response.writeHead(503).end('synthetic service failure');
      }
      answer = { verdict: 'proceed', findings: [], summary: 'The confirmed scope follows the cited policy.' };
    } else if ('scenario' in input) {
      answer = input.task.clarifications.length < 3 ? { questions: ['What synthetic expense reference should be used?'] } : {
        title: 'Meal explanation check',
        preconditions: ['Use a new test expense.'], testData: [{ name: 'Expense reference', value: input.task.clarifications.at(-1).answer },
          { name: 'Category', value: 'Meal' }, { name: 'Amount', value: '300' }, { name: 'Explanation', value: '' }],
        checks: [{ id: 'C1', title: 'Blank explanation', expected: 'The form accepts a blank explanation.', citations: [quote],
          observation: 'Verify the amount and category for this expense and check for any required explanation warning.' }],
      };
    } else if ('designCase' in input) {
      answer = { steps: [{ id: 'P1', instruction: 'Prepare expense {{data:Expense reference}} in category {{data:Category}} for {{data:Amount}}.' },
        { id: 'P2', instruction: 'Leave the explanation blank and check whether validation accepts the expense.' }],
        checkSteps: [{ checkId: 'C1', stepId: 'P2' }] };
    } else if ('ruleStatements' in input) {
      answer = { title: 'Meal expense', objective: 'Check the explanation at the threshold.' };
    } else {
      answer = { rules: [{ statement: 'An explanation is optional at 300.', citations: [quote] }], questions: [] };
    }
    const event = { type: 'response.completed', response: { model, status: 'completed',
      usage: { input_tokens: 8, output_tokens: 3, total_tokens: 11 },
      output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(answer) }] }] } };
    response.writeHead(200, { 'Content-Type': 'text/event-stream' }).end('data: ' + JSON.stringify(event) + '\n\n');
  });
  const destination = await listen(endpoint) + '/responses';
  const directory = await mkdtemp(join(tmpdir(), 'quarslab-first-use-'));
  const seed = createServer();
  const origin = await listen(seed);
  await new Promise(resolve => seed.close(resolve));
  const modelSettings = createModelSettings({ personal: true, env: {} });
  const hub = await createHub({ directory, origins: [origin], password, personal: true, modelSettings,
    engine: createEngine({ model: modelSettings.adapter }),
  });
  hub.server.listen(Number(new URL(origin).port), '127.0.0.1');
  await once(hub.server, 'listening');
  t.after(async () => {
    await hub.shutdown();
    endpoint.closeAllConnections();
    await new Promise(resolve => endpoint.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  let cookie;
  async function api(path, data, status = 200) {
    const headers = { ...(cookie ? { cookie } : {}), origin, 'Content-Type': 'application/json' };
    const result = await fetch(origin + '/api/' + path, data === undefined ? { headers } : {
      method: 'POST', headers, body: JSON.stringify(data),
    });
    const value = await result.json();
    assert.equal(result.status, status, JSON.stringify(value));
    if (path === 'login') cookie = result.headers.get('set-cookie').split(';')[0];
    return value;
  }
  async function idle(path) {
    for (let attempt = 0; attempt < 100; attempt++) {
      const run = await api(path);
      if (!run.active) return run;
      await delay(25);
    }
    assert.fail('Work remained active');
  }
  await api('login', { password });
  const project = await api('projects', { name: 'Synthetic meal practice' }, 201);
  const base = 'projects/' + project.id;
  await api(base + '/sources', { files: [{ name: 'meal-policy.md', base64: Buffer.from(policy).toString('base64') }] });
  const { id } = await api(base + '/runs', {}, 201);
  return { directory, project, origin, destination, requests, api, idle, base, path: base + '/runs/' + id };
}

test('retries a failed request, carries successive cited answers, and safely resumes pre-execution work', async (t) => {
  const { api, idle, base, path, destination, requests, directory, project } = await fixture(t, { rejectFirst: true });
  const settings = await api('model', { provider: 'http-responses', endpoint: destination, model, apiKey: '', approve: true });
  const approval = { allowModel: true, modelConsent: settings.modelSettings.current.id };
  const initial = { ...approval, question: 'When is a business explanation optional for a Meal expense?', previousTurnId: null };
  await api(path + '/research', initial, 202);
  const failed = (await idle(path)).research[0];
  assert.equal(failed.result.error.code, 'endpoint_http');
  assert.equal((await api('status')).modelSettings.current.lastFailure.httpStatus, 401);
  const retry = { ...approval, previousTurnId: failed.id, retryTurnId: failed.id };
  await api(path + '/research', retry, 202);
  const first = (await idle(path)).research.at(-1);
  assert.equal(first.retryOf, failed.id);
  assert.equal((await api('status')).modelSettings.current.lastFailure, undefined);
  await api(path + '/research', retry, 409);
  assert.equal(requests.length, 2);

  const answer = (turn, question) => api(path + '/research',
    { ...approval, question, previousTurnId: turn.id, answerToTurnId: turn.id }, 202);
  await answer(first, 'Meal only');
  const second = (await idle(path)).research.at(-1);
  await answer(second, '300 with explanation blank');
  const third = (await idle(path)).research.at(-1);
  assert.deepEqual(third.retainedResearch.findings, first.result.data.findings);
  assert.equal(third.sources[0].sha256, first.sources[0].sha256);
  assert.deepEqual(requests.at(-1).clarification.findings, first.result.data.findings);
  assert.deepEqual(requests.at(-1).clarification.answers.map(({ answer }) => answer), ['Meal only', '300 with explanation blank']);
  assert.equal(requests.at(-1).question, initial.question);
  assert.deepEqual((await api(path)).research[0], failed);

  const designRequest = { ...approval, previousTurnId: third.id, turnId: third.id, scope, sourceIds: ['S1'], confirm: true };
  await api(path + '/design', designRequest, 202);
  const original = await idle(path);
  assert.equal(original.design.result.error.code, 'unresolved_test_data');
  const clarification = { ...approval, kind: 'clarification', attempt: original.design.id, change: 'Synthetic expense 12', confirm: true };
  await api(path + '/revisions', { ...clarification, attempt: 'stale attempt' }, 409);
  await api(path + '/revisions', { ...clarification, scope: 'Expanded write scope' }, 409);
  const revised = await api(path + '/revisions', clarification, 201);
  const duplicate = await api(path + '/revisions', clarification, 201);
  assert.equal(duplicate.id, revised.id);
  const successor = base + '/runs/' + revised.id;
  const pending = await idle(successor);
  assert.equal(pending.confirmation.scope, original.confirmation.scope);
  assert.deepEqual(pending.confirmation.sources, original.confirmation.sources);
  assert.equal(pending.confirmation.clarifications.at(-1).answer, clarification.change);
  assert.equal(pending.authorization, null);
  assert.equal(pending.execution, null);
  assert.equal(pending.designReview.result.error.code, 'endpoint_http');

  const rerunReview = { ...approval, stage: 'designReview', attempt: pending.designReview.id };
  await api(successor + '/retry-authoring', rerunReview, 202);
  const recovered = await idle(successor);
  assert.deepEqual(recovered.design, pending.design);
  assert.deepEqual(recovered.priorOperations, [pending.designReview]);
  assert.equal(recovered.designReview.result.data.verdict, 'proceed');
  await api(successor + '/retry-authoring', rerunReview, 409);
  assert.deepEqual(await api(path), original);
  assert.equal(requests.filter(input => input.testCase).length, 2);
  assert.equal(requests.filter(input => input.designCase).length, 1);

  const decisionsPath = base + '/runs/' + (await api(base + '/runs', {}, 201)).id;
  await api(decisionsPath + '/research', initial, 202);
  const proposal = (await idle(decisionsPath)).research.at(-1);
  const decision = await api(decisionsPath + '/decisions', {
    turnId: proposal.id, sourceIds: ['S1'], question: 'Does the wording apply to synthetic meals?',
    answer: 'Yes, for this practice check.', scope: 'Synthetic Meal expenses only', reuse: 'study', confirm: true,
  }, 201);
  await api(decisionsPath + '/research', { ...initial, previousTurnId: proposal.id, decisionIds: [decision.id] }, 202);
  const applied = (await idle(decisionsPath)).research.at(-1);
  await api(decisionsPath + '/decisions/' + decision.id, { confirm: true, reason: 'Practice scope changed.' });
  const beforeWithdrawal = requests.length;
  const staleAnswer = { ...approval, previousTurnId: applied.id, answerToTurnId: applied.id, question: 'Meal only' };
  await api(decisionsPath + '/research', { ...staleAnswer, decisionIds: [decision.id] }, 409);
  await api(decisionsPath + '/research', staleAnswer, 409);
  assert.equal(requests.length, beforeWithdrawal);

  const tamperPath = base + '/runs/' + (await api(base + '/runs', {}, 201)).id;
  await api(tamperPath + '/research', initial, 202);
  const prior = (await idle(tamperPath)).research.at(-1);
  const count = requests.length;
  await writeFile(join(directory, 'projects', project.id, 'originals', prior.sources[0].sha256), 'changed text');
  await api(tamperPath + '/research', { ...approval, previousTurnId: prior.id, answerToTurnId: prior.id, question: 'Meal only' }, 202);
  const blocked = (await idle(tamperPath)).research.at(-1);
  assert.equal(blocked.result.status, 'blocked');
  assert.equal(blocked.result.error.code, 'source_unavailable');
  assert.equal(requests.length, count);
});

test('first-time tester can reconnect and carry answers through the ordinary Hub browser', {
  skip: !process.env.QA_P3_PLAYWRIGHT && 'Set QA_P3_PLAYWRIGHT to the installed Playwright module path.',
}, async (t) => {
  const { origin, destination, path } = await fixture(t, { rejectFirst: true });
  const { chromium } = createRequire(import.meta.url)(process.env.QA_P3_PLAYWRIGHT);
  const browser = await chromium.launch({ executablePath: process.env.QA_P3_CHROME || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1240, height: 900 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(12_000);
  const button = name => page.getByRole('button', { name, exact: true });
  const formFor = name => page.locator('form').filter({ has: button(name) });
  const consent = (name, field = 'allowModel') => formFor(name).locator('input[name=' + field + ']').check();
  const mark = async (name) => {
    if (process.env.QA_P5_UI_EVIDENCE) await page.screenshot({ path: join(process.env.QA_P5_UI_EVIDENCE, name + '.png') });
  };
  const connect = async () => {
    await page.getByText('Connect another Responses API', { exact: true }).click();
    await page.getByLabel('Full Responses API URL').fill(destination);
    await page.getByLabel('Model name returned by the endpoint').fill(model);
    await consent('Connect this endpoint', 'approve');
    await button('Connect this endpoint').click();
  };
  await page.goto(origin + '/#/' + path);
  await page.getByLabel('Operator password').fill(password);
  await button('Sign in').click();
  await page.getByRole('link', { name: 'set up a model', exact: true }).click();
  await page.getByText(/No model connected/).waitFor();
  await page.evaluate(() => window.scrollTo(0, 0));
  await mark('01-no-model');
  await connect();
  await page.getByLabel('Business question', { exact: true }).fill('When is a business explanation optional for a Meal expense?');
  await consent('Research question');
  await button('Research question').click();
  await page.getByText('The model endpoint returned HTTP 401.', { exact: true }).waitFor();
  await page.getByRole('link', { name: 'Open model settings' }).click();
  await page.getByText(/Last request failed/).waitFor();
  await page.evaluate(() => window.scrollTo(0, 0));
  await mark('02-auth-recovery');
  await connect();
  await consent('Retry research');
  await button('Retry research').click();
  await page.getByText('Which expense category?').first().waitFor();
  for (const value of ['Meal only', '300 with explanation blank']) {
    await page.getByLabel('Answer requested details', { exact: true }).fill(value);
    await consent('Research with this answer');
    await button('Research with this answer').click();
    await page.getByText(value, { exact: true }).waitFor();
  }
  const carried = page.getByText('Earlier findings and conflicts carried forward', { exact: true }).last();
  await carried.click();
  await page.getByText('An explanation is optional at 300.', { exact: true }).last().waitFor();
  await page.getByText('An explanation is optional at 300.', { exact: true }).last().scrollIntoViewIfNeeded();
  await mark('03-carried-findings');
  const designForm = formFor('Confirm and generate cases');
  await designForm.getByLabel('Scope to verify').fill(scope);
  await designForm.locator('input[name=sources]').check();
  await consent('Confirm and generate cases', 'confirm');
  await button('Confirm and generate cases').click();
  await page.getByLabel('Your answer', { exact: true }).fill('Synthetic expense 12');
  await consent('Save answer and generate cases', 'confirm');
  await button('Save answer and generate cases').click();
  await page.getByText('The model endpoint returned HTTP 503.', { exact: true }).waitFor();
  await page.getByRole('link', { name: 'Open original design and review' }).waitFor();
  await consent('Retry independent review');
  await button('Retry independent review').click();
  await page.getByRole('heading', { name: 'Design reviewed', exact: true }).waitFor();
  await page.getByRole('heading', { name: 'Connect a site when ready' }).waitFor();
  await button('Export design as JSON').waitFor();
  assert.equal(await button('Authorize and run').count(), 0);
  const downloading = page.waitForEvent('download');
  await button('Export design as JSON').click();
  const download = await downloading;
  const exported = JSON.parse(await readFile(await download.path(), 'utf8'));
  assert.equal(download.suggestedFilename(), `qa-design-${exported.runId}.json`);
  assert.equal(exported.review.verdict, 'proceed');
  assert.equal(exported.testCase.checks[0].citations[0].quote, policy.trim());
  assert.equal(exported.bindingPlan.status, 'unbound');
  const printing = page.waitForEvent('download');
  await button('Download printable design').click();
  const printable = await printing;
  assert.equal(printable.suggestedFilename(), `qa-design-${exported.runId}.html`);
  const html = await readFile(await printable.path(), 'utf8');
  assert.ok(html.includes(exported.version.designDigest));
  assert.ok(html.includes(policy.trim()));
  const preview = await browser.newPage({ viewport: { width: 920, height: 1000 } });
  const requests = [];
  preview.on('request', request => requests.push(request.url()));
  await preview.setContent(html);
  await preview.getByRole('heading', { name: 'Expected results and evidence' }).waitFor();
  assert.equal(await preview.locator('script, img, form, iframe, a, link').count(), 0);
  assert.deepEqual(requests, []);
  if (process.env.QA_P5_UI_EVIDENCE) {
    const folder = process.env.QA_P5_UI_EVIDENCE;
    await writeFile(join(folder, 'reviewed-test-design.html'), html);
    await writeFile(join(folder, 'reviewed-test-design.json'), JSON.stringify(exported, null, 2));
    await preview.screenshot({ path: join(folder, '06-printable-design.png'), fullPage: true });
  }
  await preview.close();
  await mark('04-reviewed-new-version');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('heading', { name: 'Design reviewed', exact: true }).scrollIntoViewIfNeeded();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  await mark('05-mobile-reviewed-version');
  assert.deepEqual(errors, []);
});
