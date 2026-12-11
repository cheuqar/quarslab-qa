import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { digest } from '../../../engine/contracts.mjs';
import { sha256 } from '../../../knowledge/index.mjs';
import { createHub } from '../server.mjs';
import { openStore } from '../store.mjs';

export const reportFixturePassword = 'quarslab-fixture-operator-sample';
const safeTitle = 'Threshold test · HKD 300 meal expense';
export const unsafeQuote = 'Enter a business reason for the meal expense.';
export const privateCanaries = ['quarslab-reflected-credential-sample', 'quarslab-reflected-cookie-sample',
  'report-private-site.invalid', '/Users/fixture-only/private/report.md', 'quarslab-hidden-field-sample',
  'quarslab-unshared-source-sample', 'quarslab-saved-png-sample'];
// A Chinese password label and fullwidth punctuation exercise sharing redaction on localized sites.
const artifactBody = Buffer.from(JSON.stringify({ title: safeTitle, text: [
  'Submit meal expense', unsafeQuote, 'Cookie: ' + privateCanaries[1], '\u5bc6\u78bc', privateCanaries[0], reportFixturePassword,
  'Source\uff1ahttps://' + privateCanaries[2] + '/config', 'Guide path ' + privateCanaries[3],
  '<img src="opaque-host.invalid/canary" onerror="alert(42)">',
].join('\n'), controls: [{ sensitive: true, name: 'Password', value: privateCanaries[4] }],
  url: 'https://' + privateCanaries[2] + '/submit', screenshot: privateCanaries[6] }));

const pinned = (snapshot, rule) => {
  const { id: documentId, title, version, sha256 } = snapshot.sources[0];
  const locator = { startLine: 1, endLine: 1 };
  return { id: 'S1', documentId, title, version, sha256, text: rule, locator };
};

function operation(data, status = 'ok') {
  return { result: { status, data } };
}

function makeRun({ project, snapshot, rule, observed, expected, outcome, parent, label = safeTitle, missing = false, findings = [] }) {
  const id = randomUUID();
  const source = pinned(snapshot, rule);
  const reference = { ...source, quote: rule };
  const design = {
    projectId: project.id, runId: id, sourceInputDigest: digest([source]), schema: 'astra-qa/design/1',
    scenario: { objective: 'Check the reason requirement at HKD 300.' },
    sourceKnowledge: { rules: [{ statement: rule, citations: [reference] }] }, testCase: {
      title: label, preconditions: ['Synthetic test workspace'], testData: [{ name: 'Amount', value: '300.00' }, { name: 'Business reason', value: '' }],
      steps: [{ id: 'P1', instruction: 'Submit the test form and read the visible result.' }],
      checks: [{ id: 'C1', stepId: 'P1', title: 'Visible result on submission', expected, citations: [reference] }],
    },
  };
  design.digest = digest(design);
  const authorization = { runId: id, projectId: project.id, designDigest: design.digest, targetBuild: { value: 'expenses-fixture-1', provenance: 'operator_declared' },
    url: 'http://report-private-site.invalid/expense', sitePolicy: { login: { label: 'Synthetic test workspace' } },
    allowedActions: ['fill', 'click'], allowWrites: true, rationale: 'Synthetic data' };
  const idOfArtifact = randomUUID();
  const evidence = { id: idOfArtifact, path: `browser/${idOfArtifact}.json`, mime: 'application/json',
    bytes: artifactBody.length, sha256: sha256(artifactBody) };
  const wrote = Boolean(observed);
  return {
    run: {
      id, projectId: project.id, snapshotId: snapshot.id, createdAt: '2026-12-10T01:00:00.000Z',
      ...(parent ? { rerun: { parentRunId: parent.id } } : {}),
      research: [],
      confirmation: { sources: [source], scope: 'Use the synthetic meal expense site with HKD 300 and a blank reason.' },
      design: operation(design),
      designReview: operation({ designDigest: design.digest, verdict: outcome === 'revise' ? 'revise' : 'proceed',
        summary: outcome === 'revise' ? 'Confirm when the reason field is required.' : 'An independent review confirmed the source and expected result.', findings }),
      ...(wrote ? {
        authorization,
        execution: operation({
          projectId: project.id, runId: id, authorizationDigest: digest(authorization), designDigest: design.digest,
          terminal: outcome === 'effect_unknown' ? 'effect_unknown' : outcome === 'blocked' ? 'blocked' : 'complete',
          artifacts: [evidence], observations: [{ id: idOfArtifact }],
          actions: [{ status: 'performed', afterEvidenceId: idOfArtifact, write: { rendered: true, httpStatus: 422 } }],
          checks: [outcome === 'effect_unknown' || outcome === 'blocked' ? { checkId: 'C1', status: 'unobserved',
            observed, blockedBy: { code: outcome === 'effect_unknown' ? 'write_effect_unknown' : 'record_lookup_missing', evidenceIds: [idOfArtifact] } } :
            { checkId: 'C1', status: 'observed', observed, evidenceIds: [idOfArtifact] }],
        }),
        ...(['pass', 'fail'].includes(outcome) ? { executionReview: operation({ designDigest: design.digest, verdict: outcome,
          summary: outcome === 'fail' ? 'The site rejected the form, which differs from the rule used at the time.' : 'The site requested a business reason, as expected under the current rule.',
          checks: [{ checkId: 'C1', verdict: outcome, reason: 'Based on the submission response observed during this run.',
            evidenceIds: [idOfArtifact], observation: { id: idOfArtifact, quote: unsafeQuote } }],
        }) } : {}),
      } : {}),
    }, idOfArtifact, evidence, missing,
  };
}

export async function startReportFixture({ knowledge, outdatedStorageClaim = false } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'quarslab-report-'));
  const store = await openStore(directory);
  const project = { id: randomUUID(), name: 'Synthetic meal expense check', snapshots: [] };
  const external = { id: randomUUID(), name: 'External source access fixture', snapshots: [] };
  const oldRule = 'A meal expense above HKD 300 requires a business reason.';
  const newRule = 'A meal expense of HKD 300 or more requires a business reason.';
  const knowledgeOrigin = 'http://knowledge-fixture.invalid';
  for (const item of [project, external]) {
    const documentId = randomUUID();
    for (const [index, rule] of [oldRule, newRule].entries()) {
      const bytes = Buffer.from(rule + '\n' + privateCanaries[5]);
      const checksum = sha256(bytes);
      await store.saveOriginal(item.id, checksum, bytes);
      const upstream = item === external ? { origin: knowledgeOrigin, kbId: 'fixture-base', documentId: 'fixture-doc' } : undefined;
      item.snapshots.push({ id: randomUUID(), number: index + 1,
        ...(upstream ? { connection: { ...upstream, retention: 'retained' } } : {}),
        sources: [{ id: documentId, title: 'Meal expense rules.md', version: index + 1, sha256: checksum, upstream }] });
    }
    store.insertProject(item);
  }
  const old = makeRun({ project, snapshot: project.snapshots[0], rule: oldRule, expected: 'The form should save and show a claim number.',
    observed: 'The site rejected the form and requested a reason. The page did not display a claim number.', outcome: 'fail' });
  const current = makeRun({ project, snapshot: project.snapshots[1], rule: newRule,
    expected: outdatedStorageClaim ? 'No new record was written to storage.' : 'The form should be rejected with a prompt for a reason.',
    findings: outdatedStorageClaim ? [{ checkId: 'C1', severity: 'advisory', issue: 'Check the stored records. The page only shows that no claim number appeared.' }] : [],
    observed: 'The site rejected the form and requested a reason. The page did not display a claim number.', outcome: 'pass', parent: old.run });
  const secondary = (label, outcome, observed, missing) => makeRun({ project, snapshot: project.snapshots[1], rule: newRule,
    expected: 'The form should be rejected with a prompt for a reason.', observed, outcome, label, missing });
  const planned = secondary('Planned · awaiting execution', null);
  const revise = secondary('Original design · needs revision', 'revise');
  const unknown = secondary('Write awaiting verification', 'effect_unknown', 'The connection dropped after submission.');
  const blocked = secondary('Record reopen blocked', 'blocked', 'No new reference was available.');
  const missing = secondary('Earlier verdict with missing evidence', 'pass', 'A rejection was recorded.', true);
  const remote = makeRun({ project: external, snapshot: external.snapshots[1], rule: newRule, expected: 'Frozen expectation from an external source.',
    observed: 'The site rejected the form and requested a reason.', outcome: 'pass', label: 'Sharing permission still needs verification' });
  const cases = { old, current, planned, revise, unknown, blocked, missing, remote };
  for (const { run, evidence, missing } of Object.values(cases)) {
    store.insertRun(run);
    if (run.execution && !missing) {
      const folder = store.artifactDir(run.projectId, run.id);
      await mkdir(join(folder, 'browser'), { recursive: true });
      await writeFile(join(folder, evidence.path), artifactBody);
    }
  }
  store.close();
  const seed = createServer();
  seed.listen(0, '127.0.0.1');
  await once(seed, 'listening');
  const { port } = seed.address();
  await new Promise(resolve => seed.close(resolve));
  const origin = `http://127.0.0.1:${port}`;
  const provider = { origin: knowledgeOrigin, async verifyOpen() { return 'verified'; }, ...knowledge };
  const engine = { capabilities: () => ({ model: 'unavailable', browser: 'unavailable' }) };
  const hub = await createHub({ directory, origins: [origin], password: reportFixturePassword, engine, knowledge: provider });
  hub.server.listen(port, '127.0.0.1');
  await once(hub.server, 'listening');
  async function login() {
    const response = await fetch(origin + '/api/login', { method: 'POST', headers: { origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: reportFixturePassword }) });
    return response.headers.get('set-cookie').split(';')[0];
  }
  const primaryCookie = await login();
  const request = (path, body, { cookie = primaryCookie, from = origin } = {}) => fetch(origin + path, body === undefined ? {
    headers: { cookie },
  } : { method: 'POST', headers: { cookie, origin: from, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return {
    cases, directory, project, external, origin, request, login, stop: hub.shutdown,
    close: async () => { await hub.shutdown(); await rm(directory, { recursive: true, force: true }); },
    artifact: name => join(directory, 'projects', cases[name].run.projectId, 'runs', cases[name].run.id, 'artifacts', cases[name].evidence.path),
  };
}
