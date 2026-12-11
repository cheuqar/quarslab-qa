import assert from 'node:assert/strict';
import { readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { sha256 } from '../../../knowledge/index.mjs';
import { privateCanaries, reportFixturePassword, startReportFixture } from './report-fixture.mjs';

const routes = project => `/api/projects/${project.id}/reports`;

async function json(response, code = 200) {
  assert.equal(response.status, code, await response.clone().text());
  return response.json();
}

test('report preview seals the precise comparison, independently readable text and selected evidence projection', async t => {
  const fixture = await startReportFixture();
  t.after(fixture.close);
  const { project, cases, request } = fixture;
  const base = routes(project);
  const runIds = ['old', 'current', 'planned', 'revise', 'unknown', 'blocked', 'missing'].map(name => cases[name].run.id);
  const comparison = { beforeId: runIds[0], afterId: runIds[1] };
  const values = { runIds, comparison };
  const preview = await json(await request(base + '/preview', values));
  assert.match(preview.html, /above HKD 300/);
  assert.match(preview.html, /HKD 300 or more/);
  assert.match(preview.html, /Difference found/);
  assert.match(preview.html, /Target version \(tester-reported\)/);
  assert.match(preview.html, /Designed, not run/);
  assert.match(preview.html, /Design needs revision/);
  assert.match(preview.html, /Write outcome unknown/);
  assert.match(preview.html, /Materials missing/);
  assert.match(preview.html, /The original pixels and layout are unavailable/);
  assert.doesNotMatch(preview.html, /<pre data-evidence=/);
  assert.ok([...privateCanaries, reportFixturePassword].every(secret => !preview.html.includes(secret)));
  const file = await request(base + '/export', { ...values, previewToken: preview.previewToken, format: 'html' });
  assert.equal(file.headers.get('content-disposition'), 'attachment; filename="qa-report.html"');
  assert.equal(await file.text(), preview.html);

  const evidence = [{ runId: runIds[1], evidenceId: cases.current.idOfArtifact }];
  assert.equal((await request(base + '/export', { ...values, evidence, previewToken: preview.previewToken, format: 'html' })).status, 409);
  const selected = await json(await request(base + '/preview', { ...values, evidence }));
  const manifest = await json(await request(base + '/export', { ...values, evidence,
    previewToken: selected.previewToken, format: 'json' }));
  assert.deepEqual(manifest.cases.map(item => item.executionStatus), ['fail', 'pass', 'planned', 'revise', 'effect_unknown', 'blocked', 'inconclusive']);
  assert.deepEqual(manifest.cases.slice(0, 2).map(item => item.checks[0].proof), ['verified', 'verified']);
  assert.equal(manifest.cases.at(-1).resultVerdict, 'pass');
  assert.equal(manifest.cases.at(-1).evidence[0].state, 'missing');
  assert.equal(manifest.cases[1].write.httpStatus, 422);
  assert.equal(manifest.cases[1].checks[0].reviewedObservation, 'O1');
  assert.equal(manifest.cases[0].checks[0].source[0].locator.startLine, 1);
  assert.equal(manifest.comparison.comparable, false);
  assert.deepEqual([manifest.comparison.before, manifest.comparison.after], [1, 2]);
  const evidenceRecord = manifest.cases[1].evidence[0];
  assert.equal(evidenceRecord.originalSha256, cases.current.evidence.sha256);
  assert.notEqual(evidenceRecord.exportedSha256, evidenceRecord.originalSha256);
  assert.match(selected.html, /data-evidence="C2-O1"/);
  assert.doesNotMatch(selected.html, /<img\b|<script\s+src=/);
  assert.ok([...privateCanaries, reportFixturePassword, 'sitePolicy', 'authorizationDigest', 'artifacts/'].every(secret =>
    !selected.html.includes(secret) && !JSON.stringify(manifest).includes(secret)));
  const excerpt = /data-evidence="C2-O1">([\s\S]*?)<\/pre>/u.exec(selected.html)[1]
    .replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');
  assert.equal(sha256(excerpt), evidenceRecord.exportedSha256);
});

test('the export rejects stale sessions, cross-project selection, stale evidence, and path indirection', async t => {
  const fixture = await startReportFixture();
  t.after(fixture.close);
  const { project, external, cases, request, login } = fixture;
  const base = routes(project);
  const runId = cases.current.run.id;
  const values = { runIds: [runId], evidence: [{ runId, evidenceId: cases.current.idOfArtifact }] };
  assert.equal((await request(base + '/preview', { runIds: [cases.remote.run.id] })).status, 404);
  assert.equal((await request(base + '/preview', { runIds: ['../' + external.id] })).status, 400);
  assert.equal((await request(base + '/preview', { ...values, evidence: [{ runId, evidenceId: '../hub.sqlite' }] })).status, 400);
  assert.equal((await request(base + '/preview', values, { cookie: '' })).status, 401);
  assert.equal((await request(base + '/preview', values, { from: 'https://other.invalid' })).status, 403);
  assert.equal((await request(base + '/export', { ...values, format: 'html' })).status, 409);
  const { previewToken } = await json(await request(base + '/preview', values));
  const body = { ...values, previewToken, format: 'html' };
  assert.equal((await request(base + '/export', body, { cookie: await login() })).status, 409);
  const artifact = fixture.artifact('current');
  const bytes = await readFile(artifact);
  await writeFile(artifact, 'changed bytes');
  assert.equal((await request(base + '/export', body)).status, 409);
  const altered = await json(await request(base + '/preview', values));
  assert.match(altered.html, /Content or checksum mismatch/);
  assert.doesNotMatch(altered.html, /<pre data-evidence=/);
  const outside = join(fixture.directory, 'alternative.json');
  await writeFile(outside, bytes);
  await rm(artifact);
  await symlink(outside, artifact);
  assert.match((await json(await request(base + '/preview', values))).html, /Content or checksum mismatch/);
  await request('/api/logout', {});
  assert.equal((await request(base + '/export', body)).status, 401);
});

test('source updates and both local and remote withdrawal invalidate report preview', async t => {
  let remoteStatus;
  let reportRechecks = 0;
  const fixture = await startReportFixture({ knowledge: {
    async verifyOpen(_source, _connection, _signal, options) {
      if (options?.liveOnly) reportRechecks++;
      if (remoteStatus) throw Object.assign(new Error('Fixture'), { upstreamStatus: remoteStatus, status: 409 });
      return 'verified';
    },
  } });
  t.after(fixture.close);
  const { project, external, cases, request } = fixture;
  const path = routes(project);
  const payload = { runIds: [cases.current.run.id] };
  const local = await json(await request(path + '/preview', payload));
  await json(await request(`/api/projects/${project.id}/sources`, {
    files: [{ name: 'Meal expense rules.md', base64: Buffer.from('Replacement source version').toString('base64') }],
  }));
  assert.equal((await request(path + '/export', { ...payload, previewToken: local.previewToken, format: 'html' })).status, 409);

  const externalPath = routes(external);
  const selection = { runIds: [cases.remote.run.id] };
  const remote = await json(await request(externalPath + '/preview', selection));
  assert.match(remote.html, /Frozen expectation from an external source/);
  remoteStatus = 404;
  assert.equal((await request(externalPath + '/export', { ...selection, previewToken: remote.previewToken, format: 'html' })).status, 409);
  const removed = await json(await request(externalPath + '/preview', selection));
  assert.doesNotMatch(removed.html, /Frozen expectation from an external source|HKD 300 or more/);
  remoteStatus = 403;
  const stale = await request(externalPath + '/export', { ...selection, previewToken: remote.previewToken, format: 'html' });
  assert.equal(stale.status, 409);
  const denied = await json(await request(externalPath + '/preview', selection));
  assert.match(denied.html, /Permission or business decision revoked or denied/);
  assert.doesNotMatch(denied.html, /Frozen expectation from an external source|HKD 300 or more/);
  remoteStatus = undefined;
  const restored = await request(externalPath + '/preview', selection);
  assert.equal(restored.status, 409, 'The first restored access changes the stored denial state.');
  const newPreview = await json(await request(externalPath + '/preview', selection));
  await json(await request(`/api/projects/${external.id}/knowledge/revoke`, { confirm: true, snapshotId: external.snapshots.at(-1).id }));
  assert.equal((await request(externalPath + '/export', { ...selection, previewToken: newPreview.previewToken, format: 'html' })).status, 409);
  assert.doesNotMatch((await json(await request(externalPath + '/preview', selection))).html, /Frozen expectation from an external source|HKD 300 or more/);
  assert.ok(reportRechecks >= 6);
});

test('a browser rejection does not prove the historical storage claim with a linked advisory', async t => {
  const fixture = await startReportFixture({ outdatedStorageClaim: true });
  t.after(fixture.close);
  const { project, cases, request } = fixture;
  const beforeId = cases.old.run.id;
  const afterId = cases.current.run.id;
  const base = routes(project);
  const payload = { runIds: [beforeId, afterId], comparison: { beforeId, afterId } };
  const preview = await json(await request(base + '/preview', payload));
  assert.match(preview.html, /Verdict supported by available evidence[\s\S]+Insufficient evidence/);
  assert.match(preview.html, /Check the stored records. The page only shows that no claim number appeared/);
  assert.match(preview.html, /meal expense above HKD 300/);
  assert.match(preview.html, /meal expense of HKD 300 or more/);
  const manifest = await json(await request(base + '/export', { ...payload, previewToken: preview.previewToken, format: 'json' }));
  assert.equal(manifest.cases[1].resultVerdict, 'pass');
  assert.equal(manifest.cases[1].executionStatus, 'inconclusive');
  assert.equal(manifest.cases[1].checks[0].proof, 'limited');
  assert.equal(manifest.cases[1].checks[0].verdict, 'pass');
  assert.equal(manifest.cases[1].checks[0].currentVerdict, 'inconclusive');
  assert.equal(manifest.cases[0].checks[0].currentVerdict, 'fail');
  assert.match(manifest.cases[0].adoptedBasis[0].quote, /above HKD 300/);
  assert.match(manifest.cases[1].adoptedBasis[0].quote, /HKD 300 or more/);
  const comparison = await json(await request(`/api/projects/${project.id}/runs/${afterId}/comparison`));
  assert.equal(comparison.after.status, 'pass');
  assert.equal(comparison.after.currentStatus, 'inconclusive');
  assert.equal(comparison.after.checks[0].verified, false);
});
