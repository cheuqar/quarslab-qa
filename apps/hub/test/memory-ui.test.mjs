import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createEngine } from '../../../engine/index.mjs';
import { BrowserSession } from '../../../workers/browser/session.mjs';
import { createHub } from '../server.mjs';

const policy = 'The assigned bay for shipment FX-16 is West. The assigned bay for shipment FX-17 is East.';
const projectName = 'Dispatch practice';
const password = 'offline-practice-only';
const out = process.env.QA_MEMORY_UI_EVIDENCE;
const option = { skip: !process.env.QA_P3_PLAYWRIGHT && 'Set QA_P3_PLAYWRIGHT for a local Chromium session.' };

async function listen(server, port = 0) {
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  return 'http://127.0.0.1:' + server.address().port;
}

// The model is a scripted fixture. Actual Hub, persistence, engine, worker,
// evidence checks and Chromium are used. Never call a provider from this test.
function reply(role, input) {
  const citations = input.sources?.map(({ id, locator, text }) => ({ id, locator, quote: text }));
  const findings = [{ statement: 'The schedule defines each shipment’s assigned bay.', citations }];
  if (role === 'research') return { answer: 'Check the applicable shipment in the schedule.', findings, questions: [] };
  if (role === 'source-knowledge') return { rules: findings, questions: [] };
  if (role === 'scenario') return { title: 'Assignment', objective: 'Check the shipment against the dispatch schedule.' };
  if (role === 'case-data') {
    const id = input.task.scope.includes('FX-17') ? 'FX-17' : 'FX-16';
    return { title: 'Assigned bay for ' + id, preconditions: [], testData: [{ name: 'Shipment ID', value: id }],
      evidenceRoute: 'existing_record', readTarget: { subjects: ['Shipment ID'] },
      checks: [{ id: 'C1', title: 'Assigned bay', concept: 'Assigned bay', evidenceScope: 'browser_observation',
        expected: 'The assigned bay is ' + (id === 'FX-16' ? 'West.' : 'East.'),
        observation: 'Read the bay on this shipment.', citations }] };
  }
  if (role === 'plan') return { steps: [{ id: 'P1', instruction: 'Check {{data:Shipment ID}}.' }],
    checkSteps: [{ stepId: 'P1', checkId: 'C1' }] };
  if (role === 'design-review') return { verdict: 'proceed', findings: [], summary: 'The scope and the dispatch schedule agree.' };
  if (role === 'browser-execution') return { done: true, reason: 'The shipment appears to meet expectations.', checks: [
    { checkId: 'C1', status: 'observed', observed: input.current.text, evidenceIds: [input.current.id] }] };
  if (role === 'execution-review') {
    const observation = input.reviewData.readBindings[0];
    return { checks: [observation ? {
      checkId: 'C1', verdict: observation.quote.endsWith(input.plan.testData[0].value === 'FX-16' ? 'West' : 'East') ? 'pass' : 'fail',
      reason: 'Compared the displayed bay for the selected shipment with the schedule.',
      observation, evidenceIds: [observation.snapshot], conditions: { status: 'confirmed', reason: 'The shipment identifier matches.', data: [] },
    } : { checkId: 'C1', verdict: 'inconclusive', reason: 'Which page field gives the assigned bay?',
      evidenceIds: [input.reviewData.observations.at(-1).handle] }] };
  }
  assert.fail('Unexpected model role ' + role);
}

async function fixture(t, retain = false, requestDetails = false) {
  const { chromium } = createRequire(import.meta.url)(process.env.QA_P3_PLAYWRIGHT);
  if (retain && out) await mkdir(out, { recursive: true, mode: 0o700 });
  const directory = await mkdtemp(join(retain && out ? out : tmpdir(), 'qa-notes-ui-'));
  if (retain && out) t.diagnostic('Retained synthetic Hub and browser evidence in ' + directory);
  const chromiumBrowser = await chromium.launch({ executablePath: process.env.QA_P3_CHROME || undefined });
  t.after(() => chromiumBrowser.close());
  const requests = [];
  let reviews = 0;
  const traffic = [];
  const dispatch = createServer((req, res) => {
    traffic.push(req.method + ' ' + req.url);
    const second = req.url === '/second';
    res.writeHead(200, { 'Content-Type': 'text/html' }).end('<title>Shipment</title><h1>Assignment</h1><dl>'
      + '<dt>Shipment ID</dt><dd>' + (second ? 'FX-17' : 'FX-16') + '</dd><dt>Dispatch point</dt><dd>'
      + (second ? 'South' : 'West') + '</dd><dt>Previously assigned</dt><dd>East</dd></dl>');
  });
  const target = await listen(dispatch);
  const seed = createServer();
  const origin = await listen(seed);
  await new Promise(resolve => seed.close(resolve));
  const model = { async complete({ role, messages, sessionId }) {
    const input = JSON.parse(messages[1].content);
    requests.push({ role, input });
    const result = requestDetails && role === 'design-review' && ++reviews === 2 ? {
      verdict: 'revise', summary: 'Clarify the record check.',
      findings: [{ checkId: 'C1', severity: 'blocking', issue: 'How will the tester identify the shipment before reading Dispatch point?' }],
    } : reply(role, input);
    return { text: JSON.stringify(result), receipt: { role, sessionId, provider: 'offline-dispatch-fixture', status: 'ok' } };
  } };
  const browser = { async open(options) {
    const session = new BrowserSession({ ...options, browser: chromiumBrowser, directory: join(options.artifactDir, 'browser'),
      target: { url: new URL(options.url), policy: options.policy } });
    await session.start();
    return { id: 'local', observe: () => session.observe(), act: action => session.act(action), close: () => session.finish() };
  } };
  let hub;
  const restart = async (offline = false) => {
    await hub?.shutdown();
    hub = await createHub({ directory, origins: [origin], password, personal: true, browser,
      engine: createEngine(offline ? {} : { model, browser }) });
    await listen(hub.server, Number(new URL(origin).port));
  };
  t.after(async () => {
    await hub?.shutdown();
    dispatch.close();
    if (!retain || !out) await rm(directory, { recursive: true, force: true });
  });
  await restart();
  return { chromiumBrowser, target, origin, requests, traffic, restart, dispatch };
}

test('a tester supplies a label, checks the proof, transfers it after restart and withdraws it without changing history', option, async t => {
  const { chromiumBrowser, target, origin, requests, traffic, restart, dispatch } = await fixture(t, true);
  const desktop = { width: 1240, height: 940 };
  const mobile = { width: 390, height: 844 };
  const page = await chromiumBrowser.newPage({ viewport: desktop });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const button = name => page.getByRole('button', { name, exact: true });
  const link = name => page.getByRole('link', { name, exact: true });
  const text = name => page.getByText(name, { exact: true });
  const form = name => page.locator('form').filter({ has: button(name) });
  const agree = (name, control = 'confirm') => form(name).locator('input[name=' + control + ']').check();
  const field = name => page.getByLabel(name, { exact: true });
  const panel = page.locator('.note-help');
  const mark = async (name, anchor) => {
    if (anchor) await anchor.evaluate(item => item.scrollIntoView({ block: 'start' }));
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), page.viewportSize().width, name);
    if (out) await page.screenshot({ path: join(out, name + '.png') });
  };
  async function signIn(url) {
    await page.goto(url);
    await field('Operator password').fill(password);
    await button('Sign in').click();
  }
  async function importPolicy(content) {
    await field('Local knowledge documents').setInputFiles({ name: 'Schedule.md', mimeType: 'text/markdown', buffer: Buffer.from(content) });
    await button('Import documents').click();
    await text('Documents imported and knowledge version created.').waitFor();
  }
  async function design(id, reuse = false) {
    await button('Start new research').click();
    const question = 'What is the assigned bay for shipment ' + id + '?';
    await field('Business question').fill(question);
    if (reuse) {
      const choice = form('Research question').getByRole('checkbox', { name: /Dispatch point/ });
      assert.equal(await choice.isChecked(), false);
      await choice.check();
      await mark('06-research-reuse', text('Research conversation'));
    }
    await agree('Research question', 'allowModel');
    await button('Research question').click();
    await field('Scope to verify').fill('Check the assigned bay on shipment ' + id + '.');
    const generate = form('Confirm and generate cases');
    if (reuse) {
      const choice = generate.getByRole('checkbox', { name: /Dispatch point/ });
      assert.equal(await choice.isChecked(), false);
      await generate.locator('[name=coverage]').selectOption('boundary');
      await text('Notes apply to single cases only. Choose one case to include notes.').waitFor();
      await generate.locator('[name=coverage]').selectOption('single');
      await choice.check();
    }
    await generate.locator('input[name=sources]').check();
    await agree('Confirm and generate cases');
    await button('Confirm and generate cases').click();
    await button('Authorize and run').waitFor();
    return page.url();
  }
  async function execute(id, verdict) {
    const run = 'Authorize and run';
    if (id === 'FX-17') await form(run).locator('select[name=url]').selectOption(target + '/second');
    const purpose = field('Authorized actions and data');
    if (!await purpose.inputValue()) await purpose.fill('Read only the assigned bay for shipment ' + id + '.');
    await agree(run);
    await agree(run, 'allowModel');
    await button(run).click();
    await page.locator('p.status').filter({ hasText: verdict }).waitFor();
  }

  await signIn(origin);
  await field('Project name').fill(projectName);
  await button('Create a project').click();
  await importPolicy(policy);
  await field('Test start page URL').fill(target + '/first');
  await text('Add readable pages or resources').click();
  await field('Other allowed start pages').fill(target + '/second');
  await agree('Confirm and save site permissions');
  await button('Confirm and save site permissions').click();
  await text('Site permissions updated for this project.').waitFor();
  const project = page.url();
  const original = await design('FX-16');
  await text('Ready to run').waitFor();
  assert.equal(await button('Copy confirmed scope').count(), 0);
  assert.deepEqual(traffic, []);
  await execute('FX-16', 'Insufficient evidence');
  assert.deepEqual(traffic, ['GET /first']);
  const initialCalls = requests.length;
  await text('Design reviewed').waitFor();
  assert.equal(await text('Ready to run').count(), 0);
  await text('Independent review · Insufficient evidence').waitFor();
  assert.equal(await text('Verified evidence excerpt').count(), 0);
  const summary = text('The shipment appears to meet expectations.');
  assert.equal(await summary.isVisible(), false);
  await text('Provisional browser model summary').click();
  await summary.waitFor();
  await text('Provisional browser model summary').click();
  await mark('19-ruling-first', text('Run Console'));
  const raw = requests.find(item => item.role === 'browser-execution').input.current.text;
  assert.equal(await text(raw).isVisible(), false);
  await text('Provisional browser model observation').click();
  await text(raw).waitFor();
  await text('Review rationale').click();
  await text('Which page field gives the assigned bay?').waitFor();
  await mark('16-unresolved-check', text('Run Console'));
  await button('Open Help QA Hub').click();
  await panel.getByText('Check the fields on the saved page').click();
  await panel.getByText('West', { exact: true }).waitFor();
  await field('Label on the page').selectOption('Dispatch point');
  await field('Where can I use it?').selectOption('project');
  await mark('01-label-from-page', panel);
  await button('Preview note').click();
  await mark('02-check-note', panel);
  await button('Change note').click();
  await button('Preview note').click();
  await button('Approve note').click();
  const review = 'Review a linked case';
  const select = form(review).getByRole('checkbox', { name: /Dispatch point/ });
  assert.equal(await select.isChecked(), false);
  await select.check();
  await agree(review);
  assert.equal(requests.length, initialCalls);
  assert.deepEqual(traffic, ['GET /first']);
  await mark('03-linked-review', panel);
  await button(review).click();
  await button('Authorize and run').waitFor();
  const revised = page.url();
  assert.notEqual(revised, original);
  assert.deepEqual(requests.slice(initialCalls).map(item => item.role), ['design-review']);
  assert.deepEqual(traffic, ['GET /first']);
  assert.equal(await page.locator('input[name=allowWrites]').count(), 0);
  const copy = button('Copy confirmed scope');
  const purpose = field('Authorized actions and data');
  assert.equal(await purpose.inputValue(), '');
  await purpose.fill('My own instructions.');
  assert.equal(await copy.count(), 0);
  await purpose.clear();
  await mark('17-guided-scope', text('Controlled execution'));
  await copy.click();
  assert.equal(await purpose.inputValue(), 'Check the assigned bay on shipment FX-16.');
  assert.equal(await form('Authorize and run').locator('input:checked').count(), 0);
  assert.deepEqual(requests.slice(initialCalls).map(item => item.role), ['design-review']);
  assert.deepEqual(traffic, ['GET /first']);
  await execute('FX-16', 'Met expectations');
  await text('Design reviewed').waitFor();
  await text('Verified evidence excerpt').waitFor();
  assert.equal(await button('Open Help QA Hub').count(), 0);
  await text('What shaped this result?').click();
  await text('Field used in the review').waitFor();
  await mark('04-used-field', text('What shaped this result?'));
  await page.setViewportSize(mobile);
  await mark('05-mobile-used-field', text('What shaped this result?'));

  await restart();
  await signIn(project);
  await design('FX-17', true);
  await execute('FX-17', 'Difference found');
  await text('What shaped this result?').click();
  await text('Field used in the review').waitFor();
  await text('Dispatch point\nSouth').first().waitFor();
  await mark('07-mobile-different-record', text('What shaped this result?'));
  assert.deepEqual(traffic, ['GET /first', 'GET /first', 'GET /second']);
  const previousRequests = requests.length;
  await link('Project memory').click();
  await field('Search notes').fill('absent');
  await text('No notes found.').waitFor();
  await field('Search notes').fill('dispatch point');
  await page.getByText(/Affected cases and research/).click();
  await mark('08-mobile-affected', text('Project memory'));
  await page.setViewportSize(desktop);
  const downloading = page.waitForEvent('download');
  await button('Download Markdown v1').click();
  const markdown = await readFile(await (await downloading).path(), 'utf8');
  assert.match(markdown, /Dispatch point/);
  assert.doesNotMatch(markdown, /FX-1[67]|West|East|South/);
  await text('Edit or change reuse').click();
  await page.locator('article').getByLabel('Label on the page', { exact: true }).fill('Dispatch zone');
  await page.locator('article').getByRole('button', { name: 'Preview note' }).click();
  await button('Approve new version').click();
  await text('Version history (2)').click();
  await mark('09-versions', text('Version history (2)'));
  await text('Withdraw note').click();
  await field('Reason for withdrawal').fill('The warehouse now uses another layout.');
  await button('Confirm withdrawal').click();
  await text('Version history (3)').click();
  await mark('10-withdrawn', text('Project memory'));
  await page.goto(project);
  await button('Start new research').click();
  await field('Business question').waitFor();
  assert.equal(await page.locator('input[name=noteRefs]').count(), 0);
  assert.equal(requests.length, previousRequests);
  const proof = requests.filter(item => item.role === 'execution-review').map(({ input }) => input.reviewData.readBindings);
  assert.deepEqual(proof[0], []);
  const binding = proof[1][0].testerNote;
  assert.equal(binding.version, 1);
  assert.deepEqual(proof[2][0].testerNote, binding);
  assert.equal(proof[1][0].quote, 'Dispatch point\nWest');
  assert.equal(proof[2][0].quote, 'Dispatch point\nSouth');
  assert.deepEqual(requests.filter(item => item.role === 'browser-execution').slice(1)
    .map(item => item.input.testerNotes), Array.from({ length: 2 }, () => [{ ...binding, concept: 'Assigned bay', label: 'Dispatch point' }]));

  dispatch.close();
  await restart(true);
  await signIn(revised);
  await text('What shaped this result?').click();
  await text('Field used in the review').waitFor();
  await page.locator('p.status').filter({ hasText: 'Met expectations' }).waitFor();
  await text('Withdrawn').first().waitFor();
  await mark('11-reopened-offline', text('What shaped this result?'));
  const savedPage = await link('Open the saved observation').getAttribute('href');
  await page.goto(origin + '/' + savedPage);
  await page.getByRole('heading', { name: 'Saved page observation' }).waitFor();
  await page.locator('dd').filter({ hasText: 'West' }).waitFor();
  await page.evaluate(() => window.scrollTo(0, 0));
  await mark('15-offline-original');
  await page.goto(original);
  await page.locator('p.status').filter({ hasText: 'Insufficient evidence' }).waitFor();
  await text('What shaped this result?').click();
  await link(/Latest version/).waitFor();
  assert.equal(requests.length, previousRequests);
  assert.deepEqual(errors, []);
  if (out) await writeFile(join(out, 'offline-browser.json'), JSON.stringify({
    fixture: 'Scripted responses, Chromium, actual local browser worker', traffic,
    roles: requests.map(row => row.role), original, revised, proof, errors,
  }, null, 2));
});

test('personal notes stay local until selected, are isolated and need confirmation again after a knowledge change', option, async t => {
  const { chromiumBrowser, origin, requests, traffic } = await fixture(t);
  const page = await chromiumBrowser.newPage({ viewport: { width: 390, height: 844 } });
  const button = name => page.getByRole('button', { name, exact: true });
  const link = name => page.getByRole('link', { name, exact: true });
  const text = name => page.getByText(name, { exact: true });
  const field = name => page.getByLabel(name, { exact: true });
  const panel = page.locator('.note-help');
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const save = async name => {
    await button('Preview note').click();
    await button(name).click();
  };
  async function upload(contents) {
    await field('Local knowledge documents').setInputFiles({ name: 'Schedule.md', mimeType: 'text/markdown', buffer: Buffer.from(contents) });
    await button('Import documents').click();
    await text('Documents imported and knowledge version created.').waitFor();
  }
  async function create(name) {
    await field('Project name').fill(name);
    await button('Create a project').click();
    await upload(policy);
    return page.url();
  }
  const mark = async (name, anchor) => {
    await anchor.evaluate(item => item.scrollIntoView({ block: 'start' }));
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
    if (out) await page.screenshot({ path: join(out, name + '.png') });
  };
  await page.goto(origin);
  await field('Operator password').fill(password);
  await button('Sign in').click();
  const project = await create(projectName);
  await button('Start new research').click();
  const question = 'What is the assigned bay for shipment FX-16?';
  const note = 'Open the current assignment in the dispatch schedule.';
  await field('Business question').fill(question);
  await text('Help QA Hub').click();
  await panel.getByLabel('What should QA Hub know?', { exact: true }).fill('<button>Plain text only</button>');
  await save('Approve note');
  await page.getByText(/Remove code, markup and selectors/).waitFor();
  assert.equal(await button('Plain text only').count(), 0);
  await button('Change note').click();
  await panel.getByLabel('What should QA Hub know?', { exact: true }).fill(note);
  assert.equal(await field('Where can I use it?').inputValue(), 'once');
  await save('Approve note');
  await text('Note saved. Select it when you want to use it.').waitFor();
  assert.equal(await field('Business question').inputValue(), question);
  assert.equal(requests.length, 0);
  const choice = page.locator('[data-note-picker=research] input[name=noteRefs]');
  assert.equal(await choice.isChecked(), false);
  await choice.check();
  await page.locator('input[name=allowModel]').check();
  await button('Research question').click();
  await text('What shaped this result?').click();
  await text('Sharing a note alone cannot show whether it changed a model response.').waitFor();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].input.testerNotes[0].text, note);
  assert.equal(await text('Field used in the review').count(), 0);
  await mark('12-supplied-only', text('What shaped this result?'));
  await page.goto(project);
  await button('Start new research').click();
  await field('Business question').waitFor();
  assert.equal(await choice.count(), 0);
  await link('Project memory').click();
  await text('Edit or change reuse').click();
  const item = page.locator('article');
  await item.getByLabel('Where can I use it?', { exact: true }).selectOption('project');
  await save('Approve new version');
  await text('Version history (2)').click();
  await mark('13-remember', text('Project memory'));
  await page.goto(project);
  await upload(policy + ' Check the next schedule for exceptions.');
  await link('Project memory').click();
  await text('Needs review').waitFor();
  await mark('14-stale-note', text('Project memory'));
  await page.goto(project);
  await button('Start new research').click();
  await field('Business question').waitFor();
  assert.equal(await choice.count(), 0);
  await link('Project memory').click();
  await text('Review for the current version').click();
  await save('Approve new version');
  await text('Version history (3)').waitFor();
  await page.goto(project);
  await button('Start new research').click();
  assert.equal(await choice.isChecked(), false);
  await link('Create a project').click();
  await create('Separate project');
  await link('Project memory').click();
  await text('Save the first note here or use Help QA Hub in a run.').waitFor();
  assert.equal(await text(note).count(), 0);
  assert.equal(requests.length, 1);
  assert.deepEqual(traffic, []);
  assert.deepEqual(errors, []);
});

test('a clarification can reselect a project note separately from the answer and never reuses a spent note', option, async t => {
  const { chromiumBrowser, origin, target, requests, traffic } = await fixture(t, false, true);
  const page = await chromiumBrowser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = [];
  const answers = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if (request.method() === 'POST' && request.url().endsWith('/revisions')) {
      const body = request.postDataJSON();
      if (body.kind === 'clarification') answers.push(body);
    }
  });
  const button = name => page.getByRole('button', { name, exact: true });
  const text = name => page.getByText(name, { exact: true });
  const field = name => page.getByLabel(name, { exact: true });
  const form = name => page.locator('form').filter({ has: button(name) });
  const confirm = name => form(name).locator('input[name=confirm]');
  const review = 'Review a linked case';
  const save = 'Save answer and generate cases';
  const authorize = 'Authorize and run';
  await page.goto(origin);
  await field('Operator password').fill(password);
  await button('Sign in').click();
  await field('Project name').fill(projectName);
  await button('Create a project').click();
  await field('Local knowledge documents').setInputFiles({ name: 'Schedule.md', mimeType: 'text/markdown', buffer: Buffer.from(policy) });
  await button('Import documents').click();
  await text('Documents imported and knowledge version created.').waitFor();
  await field('Test start page URL').fill(target + '/first');
  await confirm('Confirm and save site permissions').check();
  await button('Confirm and save site permissions').click();
  await text('Site permissions updated for this project.').waitFor();
  await button('Start new research').click();
  await field('Business question').fill('Which bay is assigned to shipment FX-16?');
  await form('Research question').locator('input[name=allowModel]').check();
  await button('Research question').click();
  const scope = 'Check the assigned bay on shipment FX-16.';
  await field('Scope to verify').fill(scope);
  await form('Confirm and generate cases').locator('input[name=sources]').check();
  await confirm('Confirm and generate cases').check();
  await button('Confirm and generate cases').click();
  await button(authorize).waitFor();
  await text('Help QA Hub').click();
  await field('Label on the page').fill('Dispatch point');
  await field('Where can I use it?').selectOption('project');
  await button('Preview note').click();
  await button('Approve note').click();
  await text('Add a note').click();
  await field('What would help?').selectOption('background');
  await field('What should QA Hub know?').fill('Read the current shipment.');
  await button('Preview note').click();
  await button('Approve note').click();
  await form(review).getByRole('checkbox', { name: /Read the current shipment/ }).check();
  await form(review).getByRole('checkbox', { name: /Dispatch point/ }).check();
  await confirm(review).check();
  await button(review).click();
  await button(save).waitFor();
  const parent = page.url();
  const answer = 'Read the shipment ID on the selected record before checking its assigned bay.';
  await form(save).getByText(/Describe the change in your own words/).waitFor();
  await form(save).getByText(/A one-time note has already been used/).waitFor();
  const choice = form(save).getByRole('checkbox', { name: /Dispatch point/ });
  assert.equal(await form(save).locator('input[name=noteRefs]').count(), 1);
  assert.equal(await choice.isChecked(), false);
  const selected = JSON.parse(await choice.inputValue());
  await field('Your answer').fill(answer);
  await confirm(save).check();
  await choice.check();
  assert.equal(await confirm(save).isChecked(), false);
  assert.equal(await field('Your answer').inputValue(), answer);
  await text('Answer requested details').evaluate(item => item.scrollIntoView({ block: 'start' }));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  if (out) await page.screenshot({ path: join(out, '18-clarification.png') });
  await confirm(save).check();
  const earlier = requests.length;
  await button(save).click();
  await button(authorize).waitFor();
  const chosen = page.url();
  assert.deepEqual(answers[0].noteRefs, [selected]);
  assert.equal(answers[0].change, answer);
  assert.equal('scope' in answers[0], false);
  assert.ok(requests.slice(earlier).every(({ role, input }) => role === 'design-review' || !JSON.stringify(input).includes('Dispatch point')));
  await form(authorize).getByText(/Dispatch point/).waitFor();
  assert.equal(await form(authorize).locator('input[name=allowWrites]').count(), 0);
  await button('Copy confirmed scope').click();
  assert.equal(await field('Authorized actions and data').inputValue(), scope);
  assert.equal(await form(authorize).locator('input:checked').count(), 0);
  assert.deepEqual(traffic, []);
  await page.goto(parent);
  await field('Your answer').fill(answer);
  assert.equal(await choice.isChecked(), false);
  await confirm(save).check();
  await button(save).click();
  await button(authorize).waitFor();
  assert.equal('noteRefs' in answers[1], false);
  assert.notEqual(page.url(), chosen);
  assert.equal(await form(authorize).getByText(/Dispatch point/).count(), 0);
  await page.goto(parent);
  await button(save).waitFor();
  await page.getByRole('link', { name: 'Project memory', exact: true }).click();
  await field('Search notes').fill('Read the current shipment.');
  await text('Edit or change reuse').click();
  const record = page.locator('article');
  await record.getByLabel('Where can I use it?', { exact: true }).selectOption('project');
  await record.getByRole('button', { name: 'Preview note' }).click();
  await button('Approve new version').click();
  await text('Version history (2)').waitFor();
  await page.getByRole('link', { name: 'Back to run' }).click();
  const updated = form(save).getByRole('checkbox', { name: /Read the current shipment/ });
  assert.equal(await updated.isChecked(), false);
  assert.equal(await button(authorize).count(), 0);
  await field('Your answer').fill(answer);
  await updated.check();
  await confirm(save).check();
  await button(save).click();
  await button(authorize).waitFor();
  assert.equal(answers[2].noteRefs.length, 1);
  assert.equal(answers[2].noteRefs[0].version, 2);
  await form(authorize).getByText('Read the current shipment.').waitFor();
  assert.equal(await form(authorize).getByText(/Dispatch point/).count(), 0);
  assert.deepEqual(traffic, []);
  assert.deepEqual(errors, []);
});
