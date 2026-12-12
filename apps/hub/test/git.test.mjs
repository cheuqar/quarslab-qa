import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { chmod, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { createEngine } from '../../../engine/index.mjs';
import { sha256 } from '../../../knowledge/index.mjs';
import { createHub } from '../server.mjs';

const password = 'local-fixture-operator';
const oldRule = 'For a purchase of 300 or more, a supervisor must approve.';
const newRule = oldRule.replace('300', '450');
const selected = 'rules/approval.md';
const duplicate = 'archive/approval.md';
const moved = 'other/limits.md';
const limit = 'limits.md';
const deleted = 'delete.txt';
const repo = 'team/requirements';
const releases = ['a'.repeat(40), 'b'.repeat(40)];
const roots = ['c'.repeat(40), 'd'.repeat(40)];
const first = { [selected]: oldRule, [duplicate]: oldRule, [limit]: 'Local units apply.', [deleted]: 'Legacy cap.' };
const second = { [selected]: newRule, [duplicate]: oldRule, [moved]: first[limit] };
const blob = bytes => createHash('sha1').update('blob ' + Buffer.byteLength(bytes) + '\0').update(bytes).digest('hex');
const publicReference = ({ provider, host, repositoryId, repository, ref, commit, path, blob, importedAt }) =>
  ({ provider, host, repositoryId, repository, ref, commit, path, blob, importedAt });
const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers });

function fakeRemote(extra = {}) {
  const requests = [];
  const documents = [{ ...first, ...extra }, second];
  const versions = documents.map(rows => Object.entries(rows).map(([path, text]) => ({
    path, mode: '100644', type: 'blob', sha: blob(text), size: Buffer.byteLength(text),
  })));
  const files = new Map(documents.flatMap(items => Object.values(items).map(text => [blob(text), Buffer.from(text)])));
  const state = {
    requests, versions, files, version: 0, id: 42,
    async transport(url, options) {
      const endpoint = new URL(url);
      const github = endpoint.host === 'api.github.com';
      const root = github ? '/repos/' + repo : '/api/v4/projects/' + encodeURIComponent(repo);
      const route = endpoint.pathname.slice(root.length);
      if (!['api.github.com', 'gitlab.com'].includes(endpoint.host) || endpoint.protocol !== 'https:' ||
          !endpoint.pathname.startsWith(root) || options.method !== 'GET' || options.redirect !== 'manual' ||
          options.credentials !== 'omit' || options.body || new Headers(options.headers).has('cookie')) throw new Error('Unexpected transport');
      requests.push({ url, headers: options.headers });
      if (state.offline) throw new Error('Synthetic connection failure');
      if (state.reject) return state.reject();
      if (!route) return json({ id: state.id, full_name: repo, path_with_namespace: repo, default_branch: 'main' });
      const index = state.version;
      if (route === '/commits') return json([{ sha: releases[index], commit: { tree: { sha: roots[index] } } }]);
      if (route.startsWith('/repository/commits/')) return json({ id: releases[index] });
      if (route.startsWith('/git/trees/')) {
        const revision = roots.indexOf(route.split('/').at(-1));
        return json({ sha: roots[revision], tree: versions[revision], truncated: Boolean(state.truncated) });
      }
      if (route === '/repository/tree') {
        const page = Number(endpoint.searchParams.get('page'));
        const entries = versions[releases.indexOf(endpoint.searchParams.get('ref'))];
        return json((page === 1 ? entries.slice(0, 2) : entries.slice(2)).map(({ sha, ...entry }) => ({ ...entry, id: sha })), 200,
          { 'x-next-page': page === 1 ? (state.badPage ? '8' : '2') : '', 'x-page': String(page),
            'x-total-pages': '2', 'x-total': String(entries.length + (state.truncated ? 1 : 0)),
            link: page === 1 ? '<https://example.invalid/git>; rel="next"' : '' });
      }
      if (/^\/(?:git|repository)\/blobs\//u.test(route)) {
        const sha = route.split('/').at(-1);
        if (sha === state.failBlob) return json({ message: state.leak }, 403);
        if (state.interruptBlob === sha) throw new Error('Transport interrupted');
        const bytes = files.get(sha);
        return json({ sha, size: bytes.length, encoding: 'base64', content: bytes.toString('base64'),
          ...state.badBlob });
      }
      return json({}, 404);
    },
  };
  return state;
}

function fixtureModel(requests) {
  return {
    async complete({ role, messages }) {
      const input = JSON.parse(messages[1].content);
      requests.push(input);
      const source = input.sources?.[0];
      const citations = source && [{ id: source.id, quote: oldRule, locator: { startLine: 1, endLine: 1 } }];
      const result = {
        research: { answer: oldRule, findings: [{ statement: oldRule, citations }], questions: [] },
        'source-knowledge': { rules: [{ statement: oldRule, citations }], questions: [] },
        scenario: { title: 'Purchase at threshold', objective: 'Check supervisor approval.' },
        'case-data': { title: 'Purchase approval', preconditions: [], testData: [{ name: 'amount', value: '300' }],
          checks: [{ id: 'approval', title: 'Approval', expected: 'Supervisor approval is required.', citations }] },
        plan: { steps: [{ id: 'check', instruction: 'Check the purchase approval requirement at 300.' }],
          checkSteps: [{ checkId: 'approval', stepId: 'check' }] },
        'design-review': { verdict: 'proceed', findings: [], summary: 'The threshold is documented.' },
      }[role];
      return { text: JSON.stringify(result), receipt: { provider: 'deterministic-test' } };
    },
  };
}

async function fixture(t, remote = fakeRemote(), { configFile, directory } = {}) {
  const data = directory ?? await mkdtemp(join(tmpdir(), 'qa-git-'));
  const seed = createServer().listen(0, '127.0.0.1');
  await once(seed, 'listening');
  const { port } = seed.address();
  await new Promise(resolve => seed.close(resolve));
  const origin = 'http://127.0.0.1:' + port;
  const inputs = [];
  const hub = await createHub({ directory: data, password, personal: true, origins: [origin],
    git: { configFile, transport: remote.transport }, engine: createEngine({ model: fixtureModel(inputs) }) });
  hub.server.listen(port, '127.0.0.1');
  await once(hub.server, 'listening');
  t.after(async () => {
    await hub.shutdown();
    if (!directory) await rm(data, { recursive: true, force: true });
  });
  let cookie;
  async function api(path, body, expected = 200) {
    const headers = { ...(cookie && { cookie }), origin, 'Content-Type': 'application/json' };
    const response = await fetch(origin + path, body === undefined ? { headers } : { method: 'POST', headers, body: JSON.stringify(body) });
    if (response.headers.has('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
    const result = await response.json();
    assert.equal(response.status, expected, JSON.stringify(result).slice(0, 600));
    return result;
  }
  async function idle(path) {
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      const run = await api(path);
      if (!run.active) return run;
      await wait(15);
    }
    assert.fail('Timed out waiting for the fixture workflow.');
  }
  await api('/api/login', { password });
  const project = directory ? (await api('/api/projects')).projects[0] : await api('/api/projects', { name: 'Purchases' }, 201);
  const base = '/api/projects/' + project.id;
  const browse = async (extra = {}, status) => api(base + '/git/browse', { provider: 'github', repository: repo, ref: 'main',
    snapshotId: (await api(base)).snapshots.at(-1)?.id ?? null, ...extra }, status);
  const preview = ({ ticket }, paths, status) => api(base + '/git/preview', { ticket, paths }, status);
  const publish = ({ ticket }, { previewId }, status) => api(base + '/git/import', { ticket, previewId, retain: true }, status);
  const inspect = async (settings, paths, status) => {
    const listing = await browse(settings);
    return publish(listing, await preview(listing, paths), status);
  };
  return { directory: data, project, base, inputs, origin, api, idle, browse, preview, publish, inspect, shutdown: hub.shutdown };
}

async function design(hub, sourceTitle) {
  const { api, base, idle } = hub;
  const run = await api(base + '/runs', {}, 201);
  const path = base + '/runs/' + run.id;
  await api(path + '/research', { question: 'Which purchases require supervisor approval?', allowModel: true }, 202);
  const turn = (await idle(path)).research[0];
  assert.equal(turn.result.status, 'ok', JSON.stringify(turn.result));
  const source = turn.sources.find(item => item.title === sourceTitle);
  assert.ok(source);
  await api(path + '/design', { turnId: turn.id, sourceIds: [source.id], scope: 'Purchase of 300', confirm: true }, 202);
  const reviewed = await idle(path);
  assert.equal(reviewed.designReview?.result?.data?.verdict, 'proceed', JSON.stringify(reviewed.design));
  const exported = await api(path + '/design-export');
  assert.equal(exported.sources[0].originalSha256, sha256(oldRule));
  assert.equal(exported.testCase.checks[0].citations[0].quoteSha256, sha256(oldRule));
  return { path, run: reviewed, exported };
}

for (const provider of ['github', 'gitlab']) {
  test(provider + ' keeps duplicate paths distinct, pins a moving branch and shows only confirmed case impacts', async t => {
    const remote = fakeRemote();
    const hub = await fixture(t, remote);
    const { base, api, browse, preview, publish } = hub;
    const listing = await browse({ provider });
    assert.equal(listing.files.length, 4);
    assert.equal(listing.pin.commit, releases[0]);
    remote.version = 1;
    const checked = await preview(listing, Object.keys(first));
    const stored = await publish(listing, checked);
    const snapshot = stored.project.snapshots[0];
    assert.deepEqual(snapshot.sources.map(source => source.title), Object.keys(first));
    const [one, two] = snapshot.sources;
    assert.equal(one.sha256, two.sha256);
    assert.notEqual(one.id, two.id);
    assert.equal(one.git.blob, blob(oldRule));
    assert.equal(one.git.commit, releases[0]);
    assert.equal(one.git.repositoryId, '42');
    assert.ok(one.git.link.includes(releases[0] + '/' + selected));
    assert.equal(remote.requests.filter(item => item.url.includes('/commits')).length, 1);
    if (provider === 'gitlab') assert.equal(remote.requests.filter(item => item.url.includes('/repository/tree')).length, 2);
    const affected = await design(hub, selected);
    const unaffected = await design(hub, duplicate);
    assert.deepEqual(affected.exported.sources[0].git, publicReference(one.git));
    const request = { runIds: [affected.run.id] };
    const report = await hub.api(base + '/reports/preview', request);
    assert.match(report.html, /Git revision and reader/);
    const manifest = await hub.api(base + '/reports/export', { ...request, previewToken: report.previewToken, format: 'json' });
    const citation = manifest.cases[0].checks[0].source[0];
    assert.equal(citation.git.commit, releases[0]);
    assert.equal(citation.git.path, selected);
    assert.equal(citation.quoteSha256, sha256(oldRule));
    const updated = await browse({ provider });
    assert.deepEqual(updated.missing, [limit, deleted]);
    const changes = await preview(updated, Object.keys(second));
    assert.deepEqual(changes.changes.map(row => row.kind), ['changed', 'unchanged', 'added', 'removed', 'removed']);
    assert.deepEqual(changes.changes[3].possibleMoves, [moved]);
    assert.equal(changes.samples[0].before.text, oldRule);
    assert.equal(changes.samples[0].after.text, newRule);
    assert.deepEqual(changes.affected.map(item => item.id), [affected.run.id]);
    assert.notEqual(affected.run.id, unaffected.run.id);
    const later = (await publish(updated, changes)).project.snapshots;
    assert.deepEqual(later[0], snapshot);
    assert.equal(later[1].sources[0].id, one.id);
    assert.equal(later[1].sources[0].version, 2);
    assert.equal(later[1].sources[1].version, 1);
    assert.equal(later[1].sources[2].version, 1);
    assert.equal(later[1].sources[0].git.commit, releases[1]);
    assert.deepEqual(later[1].gitImport.affected, changes.affected);
    assert.equal((await hub.inspect({ provider }, Object.keys(second))).changed, false);
    assert.equal((await api(base)).snapshots.length, 2);
    const original = base + '/snapshots/' + snapshot.id + '/sources/' + one.id;
    await hub.shutdown();
    const count = remote.requests.length;
    remote.offline = true;
    const reopened = await fixture(t, remote, { directory: hub.directory });
    assert.deepEqual((await reopened.api(original)).lines, [oldRule]);
    assert.deepEqual((await reopened.api(affected.path + '/design-export')), affected.exported);
    assert.equal(remote.requests.length, count);
    await writeFile(join(hub.directory, 'projects', hub.project.id, 'originals', one.sha256), 'tampered');
    await reopened.api(original, undefined, 409);
    assert.equal((await reopened.api(affected.path)).sourceIntegrity[one.id], 'mismatch');
    await reopened.api(affected.path + '/design-export', undefined, 409);
  });
}

test('ordinary local import, GitHub and GitLab resolve the same rule without colliding', async t => {
  const hub = await fixture(t);
  const local = { name: 'approval.md', base64: Buffer.from(oldRule).toString('base64') };
  await hub.api(hub.base + '/sources', { files: [local] });
  const result = [await design(hub, local.name)];
  for (const provider of ['github', 'gitlab']) {
    const { project } = await hub.inspect({ provider }, [selected]);
    const snapshot = project.snapshots.at(-1);
    const path = hub.base + '/runs/' + (await hub.api(hub.base + '/runs', {}, 201)).id;
    await hub.api(path + '/research', { question: 'Which purchases require supervisor approval?', allowModel: true }, 202);
    const turn = (await hub.idle(path)).research[0];
    const source = turn.sources.find(entry => entry.git?.provider === provider);
    assert.equal(source.git.path, selected);
    await hub.api(path + '/design', { turnId: turn.id, sourceIds: [source.id], scope: 'Purchase of 300', confirm: true }, 202);
    await hub.idle(path);
    const exported = await hub.api(path + '/design-export');
    assert.deepEqual(exported.sources[0].git, publicReference(snapshot.sources.at(-1).git));
    result.push({ exported });
  }
  assert.equal(new Set(result.map(item => item.exported.sources[0].documentId)).size, 3);
  assert.equal(new Set(result.map(item => item.exported.sources[0].originalSha256)).size, 1);
  assert.equal(new Set(result.map(item => item.exported.testCase.checks[0].citations[0].quoteSha256)).size, 1);
  const current = await hub.api(hub.base + '/sources', { files: [{ ...local, base64: Buffer.from(newRule).toString('base64') }] });
  assert.equal(current.project.snapshots.at(-1).sources.filter(source => source.git).length, 2);
});

test('the browser cannot supply a host, credential, repository escape, commit, blob, path outside the listing or stale preview', async t => {
  const remote = fakeRemote();
  const hub = await fixture(t, remote);
  const markers = ['sk-', 'sk-proj-', 'sk-opencode-', 'ghp_', 'github_pat_', 'glpat-'].map(prefix => prefix + 'sample'.repeat(5));
  for (const body of [{ provider: '__proto__' }, { host: 'localhost' }, { repository: 'https://github.com/a/b' },
    { repository: 'group/../admin' }, { repository: 'x/%2e%2e' }, { ref: '../main' }, { ref: 'private?query' },
    { token: 'synthetic' }, ...markers.flatMap(marker => [{ ref: marker }, { repository: 'group/' + marker }])]) {
    await hub.browse(body, 400);
  }
  assert.equal(remote.requests.length, 0);
  const listing = await hub.browse();
  const { ticket } = listing;
  const path = hub.base + '/git/';
  await hub.preview(listing, ['.env'], 400);
  await hub.preview(listing, [selected, selected], 400);
  await hub.api(path + 'preview', { ticket, paths: [selected], commit: releases[1] }, 400);
  await hub.api(path + 'preview', { ticket, paths: [selected], blob: blob(newRule) }, 400);
  await hub.api(path + 'import', { ticket, retain: true }, 409);
  await hub.api(path + 'import', { ticket, retain: false }, 403);
  const viewed = await hub.preview(listing, [selected]);
  const other = await hub.api('/api/projects', { name: 'Another' }, 201);
  await hub.api('/api/projects/' + other.id + '/git/preview', { ticket, paths: [selected] }, 409);
  await hub.publish(listing, { previewId: 'forged' }, 409);
  await hub.preview(listing, [duplicate]);
  await hub.publish(listing, viewed, 409);
  const fresh = await hub.preview(listing, [selected]);
  await hub.api(hub.base + '/sources', { files: [{ name: 'update.txt', base64: Buffer.from('New rule').toString('base64') }] });
  await hub.publish(listing, fresh, 409);
  const newer = await hub.browse();
  await hub.api('/api/logout', {});
  await hub.preview(newer, [selected], 401);
  await hub.api('/api/login', { password });
  await hub.preview(newer, [selected], 409);
  assert.equal((await hub.api(hub.base)).snapshots.length, 1);
});

test('redirects, partial trees, inconsistent pagination, rate limits and unavailable services fail closed', async t => {
  const remote = fakeRemote();
  const hub = await fixture(t, remote);
  for (const [status, expected] of [[302, 502], [401, 403], [403, 403], [404, 403], [429, 429], [500, 502]]) {
    remote.reject = () => json({ error: 'echo-must-be-hidden' }, status, { location: 'https://example.invalid/' });
    const count = remote.requests.length;
    const result = await hub.browse({}, expected);
    assert.doesNotMatch(result.error, /example.invalid|echo-must/);
    assert.equal(remote.requests.length, count + 1);
  }
  remote.reject = () => new Response('{"id":42');
  await hub.browse({}, 502);
  remote.reject = null;
  remote.truncated = true;
  await hub.browse({}, 409);
  await hub.browse({ provider: 'gitlab' }, 502);
  remote.truncated = false;
  remote.badPage = true;
  await hub.browse({ provider: 'gitlab' }, 502);
  await hub.browse({ ref: releases[1] }, 502);
  const listing = await hub.browse();
  remote.id = 999;
  await hub.preview(listing, [selected], 409);
  remote.id = 42;
  for (const badBlob of [{ content: 'YmFk' }, { size: 22 }, { truncated: true }, { sha: releases[0] },
    { encoding: 'utf8' }, { content: Buffer.alloc(Buffer.byteLength(oldRule), 42).toString('base64') }]) {
    remote.badBlob = badBlob;
    await hub.preview(listing, [selected], 502);
  }
  assert.equal((await hub.api(hub.base)).snapshots.length, 0);
});

test('links, submodules, sensitive paths, unsafe formats, LFS, credentials and interrupted selections cannot publish', async t => {
  const marker = 'sk-' + 'not-a-real-credential'.repeat(2);
  const pointer = 'version https://git-lfs.github.com/spec/v1\noid sha256:' + '0'.repeat(64) + '\nsize 100\n';
  const remote = fakeRemote({ 'lfs.md': pointer, 'key.md': marker, 'image.txt': '\0', 'private/passwords.csv': 'a,b',
    '.env.md': oldRule, 'credentials/notes.md': oldRule, '../rule.txt': oldRule, 'script.js': oldRule,
    [marker + '.txt']: oldRule, 'rules.md\u202e.txt': oldRule });
  remote.versions[0].push({ type: 'blob', mode: '120000', path: 'symlink.md', sha: blob(oldRule) },
    { type: 'commit', mode: '160000', path: 'vendor', sha: releases[0] },
    { type: 'blob', mode: '100755', path: 'run.md', sha: blob(oldRule) });
  const hub = await fixture(t, remote);
  const listing = await hub.browse();
  assert.equal(listing.excluded['Symbolic link'], 1);
  assert.equal(listing.excluded.Submodule, 1);
  assert.equal(listing.excluded['Hidden, sensitive or unsafe path'], 6);
  assert.deepEqual(listing.files.map(file => file.path), [...Object.keys(first), 'lfs.md', 'key.md', 'image.txt']);
  assert.ok(!JSON.stringify(listing).includes(marker));
  for (const path of ['lfs.md', 'key.md', 'image.txt']) {
    const result = await hub.preview(listing, [selected, path], 422);
    assert.ok(!JSON.stringify(result).includes(marker));
  }
  const preview = await hub.preview(listing, [selected, deleted]);
  remote.interruptBlob = blob(first[deleted]);
  await hub.publish(listing, preview, 502);
  assert.deepEqual((await hub.api(hub.base)).snapshots, []);
  await assert.rejects(readdir(join(hub.directory, 'projects', hub.project.id, 'originals')), { code: 'ENOENT' });
  remote.interruptBlob = null;
  remote.failBlob = blob(first[deleted]);
  await hub.publish(listing, preview, 403);
  assert.deepEqual((await hub.api(hub.base)).snapshots, []);
});

for (const provider of ['github', 'gitlab']) {
  test(provider + ' private grant is explicit, scoped, never echoed or persisted and can be revoked before import', async t => {
    const root = await mkdtemp(join(tmpdir(), 'qa-grant-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const token = randomBytes(28).toString('hex');
    const tokenFile = join(root, 'token');
    const configFile = join(root, 'grants.json');
    await writeFile(tokenFile, token, { mode: 0o600 });
    await writeFile(configFile, JSON.stringify({ repositories: [{ provider, repository: repo, repositoryId: '42', tokenFile }] }), { mode: 0o600 });
    const remote = fakeRemote({ 'unsafe.txt': token });
    const hub = await fixture(t, remote, { configFile });
    await hub.browse({ provider });
    assert.ok(remote.requests.every(({ headers }) => !JSON.stringify(headers).includes(token)));
    remote.requests.length = 0;
    const settings = { provider, privateAccess: true };
    await hub.browse({ ...settings, repository: 'other/target' }, 403);
    await hub.browse({ ...settings, ref: token }, 403);
    assert.equal(remote.requests.length, 0);
    remote.id = 43;
    await hub.browse(settings, 409);
    remote.id = 42;
    const listing = await hub.browse(settings);
    const rejected = await hub.preview(listing, ['unsafe.txt'], 422);
    const preview = await hub.preview(listing, [selected]);
    if (process.getuid) {
      await chmod(tokenFile, 0o644);
      await hub.publish(listing, preview, 403);
      await chmod(tokenFile, 0o600);
    }
    remote.failBlob = blob(oldRule);
    remote.leak = token;
    const denied = await hub.publish(listing, preview, 403);
    assert.deepEqual((await hub.api(hub.base)).snapshots, []);
    remote.failBlob = null;
    const stored = await hub.publish(listing, preview);
    await rm(tokenFile);
    await hub.browse(settings, 403);
    const result = await design(hub, selected);
    assert.equal(result.exported.sources[0].git.privateDetailsWithheld, true);
    assert.doesNotMatch(JSON.stringify(result.exported), /team\/requirements|rules\/approval\.md/);
    const share = { runIds: [result.run.id] };
    const report = await hub.api(hub.base + '/reports/preview', share);
    assert.doesNotMatch(report.html, /team\/requirements|rules\/approval\.md/);
    assert.doesNotMatch(report.html, /Purchase approval|supervisor must approve/);
    assert.equal((await hub.api(hub.base + '/reports/options')).cases[0].status, 'source_unavailable');
    const reportJson = await hub.api(hub.base + '/reports/export', { ...share, previewToken: report.previewToken, format: 'json' });
    assert.equal(reportJson.cases[0].sourceRestriction, 'withheld');
    assert.ok(!JSON.stringify([listing, rejected, preview, denied, stored, result, report, reportJson, hub.inputs]).includes(token));
    assert.doesNotMatch(JSON.stringify(hub.inputs), /team\/requirements|rules\/approval\.md/);
    for (const { headers, url } of remote.requests) {
      assert.equal(headers[provider === 'github' ? 'Authorization' : 'PRIVATE-TOKEN'], provider === 'github' ? 'Bearer ' + token : token);
      assert.ok(!url.includes(token));
    }
    await hub.shutdown();
    const persisted = await readFile(join(hub.directory, 'hub.sqlite'));
    assert.ok(!persisted.includes(token));
    const folder = join(hub.directory, 'projects', hub.project.id, 'originals');
    for (const file of await readdir(folder)) assert.ok(!(await readFile(join(folder, file))).includes(token));
  });
}

test('the Hub picker previews, imports, reopens and refreshes a pinned version with a case impact', {
  skip: !process.env.QA_P3_PLAYWRIGHT && 'Set QA_P3_PLAYWRIGHT to the installed Playwright module path.',
}, async t => {
  const remote = fakeRemote({ 'rules/Line <details>.md': 'Read <script> as text.' });
  const hub = await fixture(t, remote);
  const { chromium } = createRequire(import.meta.url)(process.env.QA_P3_PLAYWRIGHT);
  const browser = await chromium.launch({ executablePath: process.env.QA_P3_CHROME || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1260, height: 980 } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.setDefaultTimeout(10000);
  const button = name => page.getByRole('button', { name, exact: true });
  const text = name => page.getByText(name, { exact: true });
  const pick = async () => { await text('Import or refresh from GitHub or GitLab').click(); };
  const mark = async name => {
    if (process.env.QA_GIT_UI_EVIDENCE) await page.screenshot({ path: join(process.env.QA_GIT_UI_EVIDENCE, name + '.png') });
  };
  const publish = async () => {
    await page.getByLabel(/I can retain and reopen/).check();
    await button('Import this version').click();
    await text('Start new research').waitFor();
  };
  await page.goto(hub.origin + '/#/projects/' + hub.project.id);
  await page.getByLabel('Operator password').fill(password);
  await button('Sign in').click();
  await pick();
  await page.getByLabel('Git service').selectOption('gitlab');
  await page.getByLabel('Repository name').fill(repo);
  await button('Browse repository').click();
  await page.getByLabel(selected, { exact: true }).check();
  await page.getByLabel(limit, { exact: true }).check();
  await page.getByLabel('rules/Line <details>.md', { exact: true }).waitFor();
  await page.getByLabel('Filter paths').fill('approval');
  await text('2 selected across all pages').waitFor();
  await button('Preview changes').click();
  await text('Added · ' + selected).waitFor();
  await publish();
  const link = page.getByRole('link', { name: /rules\/approval.md · v1 · gitlab.com/ }).first();
  await link.click();
  assert.ok((await page.getByRole('link', { name: /Open this file at/ }).getAttribute('href'))
    .endsWith('/-/blob/' + releases[0] + '/' + selected));
  await text(oldRule).waitFor();
  await design(hub, selected);
  remote.version = 1;
  await page.getByRole('main').getByRole('link', { name: 'Purchases' }).click();
  await pick();
  await button('Refresh gitlab.com/' + repo).click();
  await button('Browse repository').click();
  await page.getByLabel(moved, { exact: true }).check();
  await button('Preview changes').click();
  await text('Cases to review · 1').waitFor();
  await text('First difference before · Line 1 · ' + oldRule).waitFor();
  await text('After · Line 1 · ' + newRule).waitFor();
  await text('Changed · ' + selected).evaluate(node => node.scrollIntoView({ block: 'start' }));
  await mark('offline-git-review');
  await page.setViewportSize({ width: 390, height: 850 });
  await text('Changed · ' + selected).evaluate(node => node.scrollIntoView({ block: 'start' }));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  await mark('offline-git-mobile');
  await publish();
  await text('Git changes and cases to review · version 2').click();
  await page.getByRole('link', { name: 'Purchase approval' }).first().click();
  await page.getByText('Supervisor approval is required.', { exact: true }).first().waitFor();
  assert.deepEqual(errors, []);
});
