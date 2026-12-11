import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { reportHtml } from '../../../apps/hub/report-html.mjs';
import { privateCanaries, reportFixturePassword, startReportFixture } from '../../../apps/hub/test/report-fixture.mjs';

const output = process.argv[2] && resolve(process.argv[2]);
if (!output) throw new Error('Pass an output directory for the synthetic report and browser evidence.');
await mkdir(output, { recursive: true });
const browser = await chromium.launch();
const fixture = await startReportFixture();
const { cases, project, origin } = fixture;
const browserVersion = browser.version();

try {
  const operator = await browser.newContext({ viewport: { width: 1280, height: 940 } });
  const page = await operator.newPage();
  page.on('pageerror', error => console.error('Operator page error:', error.message));
  page.setDefaultTimeout(8000);
  await page.goto(origin + '/#/projects/' + project.id + '/runs/' + cases.current.run.id);
  await page.getByLabel('Operator password').fill(reportFixturePassword);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByRole('link', { name: 'Create report' }).click();
  const selected = page.locator('input[name=reportRun]:checked');
  await selected.first().waitFor();
  assert.equal(await selected.count(), 1);
  assert.equal(await selected.first().getAttribute('value'), cases.current.run.id);

  const defaultResponse = page.waitForResponse(response => response.url().endsWith('/reports/preview'));
  await page.getByRole('button', { name: 'Preview report' }).click();
  const defaultReport = await (await defaultResponse).json();
  await page.frameLocator('iframe').getByRole('heading', { name: 'QA report for sharing' }).waitFor();
  assert.doesNotMatch(defaultReport.html, /<pre data-evidence=/u);

  await page.goto(origin + '/#/projects/' + project.id + '/report?' + new URLSearchParams([
    ['run', cases.old.run.id], ['run', cases.current.run.id], ['before', cases.old.run.id],
  ]));
  await page.locator(`input[name=reportRun][value="${cases.old.run.id}"]:checked`).waitFor();
  await page.locator('select[name=reportComparison]').waitFor();
  assert.equal(await page.locator('select[name=reportComparison]').inputValue(), cases.current.run.id);
  const missing = page.locator(`input[name=reportRun][value="${cases.missing.run.id}"]`);
  await missing.check();
  await page.locator(`input[name=reportRun][value="${cases.planned.run.id}"]`).check();
  const chosen = page.locator(`input[name=reportEvidence][data-run="${cases.current.run.id}"]`);
  await chosen.check();
  assert.equal(await page.getByRole('button', { name: 'Download HTML report' }).count(), 0);
  const response = page.waitForResponse(result => result.url().endsWith('/reports/preview') && result.ok());
  await page.getByRole('button', { name: 'Preview report' }).click();
  const readback = await (await response).json();
  const preview = page.frameLocator('iframe[title="Preview of the report for sharing"]');
  await preview.getByRole('heading', { name: 'Before and after' }).waitFor();
  const previewStyle = await preview.locator('body').evaluate(body => getComputedStyle(body).backgroundColor);
  assert.equal(previewStyle, 'rgb(242, 246, 246)');
  assert.equal(await preview.locator('img, script[src], iframe').count(), 0);
  await page.screenshot({ path: join(output, '01-preview.png') });
  for (const [label, name] of [['Download HTML report', 'qa-report.html'], ['Download JSON manifest', 'qa-report.json']]) {
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: label }).click();
    const file = await download;
    assert.equal(file.suggestedFilename(), name);
    await file.saveAs(join(output, name));
  }
  const file = await readFile(join(output, 'qa-report.html'), 'utf8');
  assert.equal(file, readback.html);
  const manifest = await readFile(join(output, 'qa-report.json'), 'utf8');
  assert.ok([...privateCanaries, reportFixturePassword].every(value => !file.includes(value) && !manifest.includes(value)));
  assert.equal(JSON.parse(manifest).cases[1].evidence[0].included, true);
  await operator.close();
  await fixture.stop();

  const offline = await browser.newContext({ offline: true, viewport: { width: 1280, height: 1000 } });
  const recipient = await offline.newPage();
  recipient.setDefaultTimeout(8000);
  const requests = [];
  recipient.on('request', request => requests.push(request.url()));
  const dialogue = [];
  recipient.on('dialog', dialog => { dialogue.push(dialog.message()); void dialog.dismiss(); });
  await recipient.goto(pathToFileURL(join(output, 'qa-report.html')).href);
  assert.equal(await recipient.locator('html').getAttribute('lang'), 'en');
  await recipient.getByRole('heading', { name: 'QA report for sharing' }).waitFor();
  await recipient.getByRole('heading', { name: 'Before and after' }).waitFor();
  await recipient.getByRole('heading', { name: 'Earlier verdict with missing evidence' }).waitFor();
  await recipient.getByRole('heading', { name: 'Results at a glance' }).waitFor();
  assert.match(await recipient.locator('body').innerText(), /Observation recorded|requested a reason/u);
  await recipient.screenshot({ path: join(output, '02-offline-summary.png') });
  await recipient.getByText('Read attached text excerpt', { exact: true }).click();
  const attached = recipient.locator('pre[data-evidence]');
  await attached.scrollIntoViewIfNeeded();
  assert.match(await attached.textContent(), /Enter a business reason for the meal expense/u);
  assert.match(await attached.textContent(), /Reconstructed signed-in view/u);
  assert.doesNotMatch(await attached.textContent(), /quarslab-reflected|quarslab-hidden/u);
  await recipient.screenshot({ path: join(output, '03-offline-evidence.png') });
  const verify = async (pattern, screenshot) => {
    await recipient.getByRole('button', { name: 'Verify attached evidence' }).click();
    await recipient.getByText(pattern, { exact: false }).waitFor();
    if (screenshot) await recipient.screenshot({ path: join(output, screenshot) });
    return recipient.locator('#verification-result').innerText();
  };
  const ok = await verify(/Attached excerpts verified: 1/u);
  const tampered = file.replace(/(<pre data-evidence="[^"]+">[\s\S]*?)(Enter a business reason)/u, '$1Altered excerpt');
  assert.notEqual(tampered, file);
  const variants = [
    ['tamper', tampered, /checksum does not match/u, '04-tamper-warning.png'],
    ['missing', file.replace(/<pre data-evidence="[^"]+">[\s\S]+?<\/pre>/u, ''), /is missing or appears more than once/u, '05-missing-warning.png'],
    ['visible-data', file.replace('>Local materials verified</span>', '>Modified display status</span>'), /Data displayed in the report is missing or has changed/u],
    ['manifest', file.replace(/(<pre id="manifest">[\s\S]*?)(Local materials verified)/u, '$1Modified JSON'), /The JSON manifest is missing or has changed/u],
  ];
  const results = [];
  for (const [name, source, pattern, screenshot] of variants) {
    assert.notEqual(source, file);
    // These diagnostic copies stay temporary. The retained report remains clean.
    const path = join(fixture.directory, name + '.html');
    await writeFile(path, source);
    await recipient.goto(pathToFileURL(path).href);
    results.push([name, await verify(pattern, screenshot)]);
  }
  assert.ok(requests.every(url => url.startsWith('file://')));
  assert.deepEqual(dialogue, []);
  assert.equal((await offline.cookies()).length, 0);
  await offline.close();

  const mobile = await browser.newContext({ offline: true, viewport: { width: 390, height: 844 }, isMobile: true });
  const mobilePage = await mobile.newPage();
  await mobilePage.goto(pathToFileURL(join(output, 'qa-report.html')).href);
  await mobilePage.getByRole('heading', { name: 'Results at a glance' }).waitFor();
  await mobilePage.screenshot({ path: join(output, '06-offline-mobile.png') });
  const long = JSON.parse(manifest);
  long.cases = [long.cases.find(item => item.title === 'Planned · awaiting execution')];
  delete long.comparison;
  // Exercise wrapping with a long mixed-script case title supplied by a tester.
  long.cases[0].title = 'Long title ' + '\u6d41\u6c34\u865fABCD'.repeat(40);
  long.cases[0].checks[0].expected = 'VeryLongExternalReturnValue'.repeat(80);
  const longPath = join(fixture.directory, 'long-report.html');
  await writeFile(longPath, reportHtml(long, []));
  await mobilePage.goto(pathToFileURL(longPath).href);
  assert.equal(await mobilePage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  await mobile.close();

  const disabled = await browser.newContext({ offline: true, javaScriptEnabled: false });
  const staticPage = await disabled.newPage();
  await staticPage.goto(pathToFileURL(join(output, 'qa-report.html')).href);
  assert.equal(await staticPage.locator('#verification-result').innerText(), 'This copy has yet to be verified.');
  assert.ok(await staticPage.getByRole('button', { name: 'Verify attached evidence' }).isDisabled());
  await disabled.close();
  await writeFile(join(output, 'verified-offline.json'), JSON.stringify({
    browser: 'Chromium ' + browserVersion, matching: ok, controls: results, previewStyle,
    exactPreview: true, rejectedPrivateCanaries: privateCanaries.length + 1, externalRequests: 0,
    javascriptDisabledStayedUnverified: true, noRecipientCookies: true, fixtureHubStoppedBeforeOpening: true,
    longTextMobileStayedWithinViewport: true,
  }, null, 2) + '\n');
  console.log('Report UI, downloaded preview, standalone verification and tamper controls passed.');
} catch (error) {
  const failedPage = browser.contexts()[0]?.pages()[0];
  if (failedPage) {
    await failedPage.screenshot({ path: join(output, 'browser-failure.png') });
    console.error(await failedPage.locator('body').innerText());
  }
  throw error;
} finally {
  await browser.close();
  await fixture.close();
}
