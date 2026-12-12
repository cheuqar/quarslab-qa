import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { canConfirmPdfRows, isCurrentSourceReader, pdfRowChoice, pinConfirmedPdfRow, publishDocuments, readOriginal,
  readSourceView, sha256, sourceLines } from '../../knowledge/index.mjs';
import { readPdfRowPage } from '../../knowledge/reader/pdf.mjs';
import { caseParentId, caseSourceReferences, decisionOptions, isCase, listCases } from './cases.mjs';
import { changeNote, noteMarkdown, noteView } from './notes.mjs';
import { createProjectKnowledge } from './knowledge.mjs';
import { createSample } from './onboarding.mjs';
import { designCsp, designHtml } from './design-export.mjs';
import { reportStyleHash } from './report-html.mjs';
import { buildComparison, createReruns } from './reruns.mjs';
import { createReports } from './reports.mjs';
import { openStore } from './store.mjs';
import { createSiteManager } from './site.mjs';
import { createWorkflow, designClarificationQuestions, RequestError, requiredText, savedArtifacts } from './workflow.mjs';

const securityHeaders = {
  'Cache-Control': 'no-store',
  'Content-Security-Policy': `default-src 'none'; script-src 'self'; style-src 'self' 'sha256-${reportStyleHash}'; img-src 'self' blob:; media-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'`,
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
};
const assetFiles = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/cases.js': ['cases.js', 'text/javascript; charset=utf-8'],
  '/memory.js': ['memory.js', 'text/javascript; charset=utf-8'],
  '/memory.css': ['memory.css', 'text/css; charset=utf-8'],
  '/reruns.js': ['reruns.js', 'text/javascript; charset=utf-8'],
  '/reruns.css': ['reruns.css', 'text/css; charset=utf-8'],
  '/report.js': ['report.js', 'text/javascript; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/git.js': ['git.js', 'text/javascript; charset=utf-8'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/onboarding.js': ['onboarding.js', 'text/javascript; charset=utf-8'],
  '/onboarding.css': ['onboarding.css', 'text/css; charset=utf-8'],
  '/report.css': ['report.css', 'text/css; charset=utf-8'],
};
const evidenceTypes = new Set(['image/png', 'image/jpeg', 'video/webm', 'video/mp4', 'text/plain', 'application/json']);
const sessionLifetime = 12 * 60 * 60 * 1000;

function send(response, status, body, headers) {
  response.writeHead(status, {
    ...securityHeaders, 'Content-Type': 'application/json; charset=utf-8', ...headers,
  });
  response.end(Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

async function jsonBody(request) {
  if (request.headers['content-type']?.split(';')[0] !== 'application/json') {
    throw new RequestError(415, 'Send a JSON request.');
  }
  const byteLimit = 32 * 1024 * 1024;
  if (Number(request.headers['content-length']) > byteLimit) throw new RequestError(413, 'The total upload size exceeds 32 MB.');
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes > byteLimit) throw new RequestError(413, 'The total upload size exceeds 32 MB.');
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value;
  } catch {
    throw new RequestError(400, 'The request data could not be read.');
  }
}

function secretHash(value) {
  return createHash('sha256').update(typeof value === 'string' ? value : '').digest();
}

function projectView(project, store) {
  const restrictedSnapshots = new Set(project.snapshots.filter(({ connection }) => connection &&
    project.knowledgeRevocations?.includes(JSON.stringify([connection.origin, connection.kbId]))).map(({ id }) => id));
  return {
    ...project,
    ...noteView(store, project),
    snapshots: project.snapshots.map((snapshot) => restrictedSnapshots.has(snapshot.id) ?
      { ...snapshot, sources: [], revoked: true } : { ...snapshot,
        sources: snapshot.sources.map((source) => isCurrentSourceReader(source) ? source : { ...source, readerOutdated: true }),
      }),
    runs: store.runs(project.id).map(({ id, snapshotId, active, createdAt, research, revision, rerun, caseGroup, executionReview }) => ({
      id, snapshotId, active, createdAt, parentRunId: caseParentId({ revision, rerun }),
      question: project.snapshots.find((snapshot) => snapshot.id === snapshotId)?.connection ? 'WeKnora research' :
        research[0]?.question ?? (revision ? `Revision · ${revision.scope}` : caseGroup ? `${caseGroup.field} ${caseGroup.value}` : ''),
      verdict: executionReview?.result?.data?.verdict,
    })),
  };
}

function artifactHeaders(mime, id) {
  if (mime === 'application/json' || mime === 'text/plain') {
    return { 'Content-Type': 'text/plain; charset=utf-8' };
  }
  return {
    'Content-Type': evidenceTypes.has(mime) ? mime : 'application/octet-stream',
    'Content-Disposition': evidenceTypes.has(mime) ? 'inline' : `attachment; filename="${id.replace(/[^a-z0-9_-]/gi, '_')}"`,
  };
}

function serveEvidence(request, response, bytes, headers) {
  const range = request.headers.range;
  if (!range) {
    return send(response, 200, bytes, { ...headers, 'Accept-Ranges': 'bytes', 'Content-Length': bytes.length });
  }
  const match = /^bytes=(\d*)-(\d*)$/u.exec(range);
  const start = match?.[1] ? Number(match[1]) : Math.max(0, bytes.length - Number(match?.[2]));
  const end = match?.[1] && match[2] ? Math.min(bytes.length - 1, Number(match[2])) : bytes.length - 1;
  if (!match || (!match[1] && !match[2]) || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
      end < start || start >= bytes.length) {
    return send(response, 416, { error: 'This byte range is unavailable for the evidence file.' }, { 'Content-Range': `bytes */${bytes.length}` });
  }
  send(response, 206, bytes.subarray(start, end + 1), {
    ...headers, 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1,
    'Content-Range': `bytes ${start}-${end}/${bytes.length}`,
  });
}

function requestSession(request, useBearer) {
  if (useBearer) return /^Bearer ([a-f0-9]{64})$/u.exec(request.headers.authorization ?? '')?.[1];
  return /(?:^|;\s*)astra_session=([a-f0-9]{64})(?:;|$)/u.exec(request.headers.cookie ?? '')?.[1];
}

export async function createHub({
  git,
  directory, origins, password, siteTargets = new Map(), personal = false, browser, engine, knowledge, modelSettings, login, sample,
}) {
  if (!password || password.length < 12) throw new Error('Set a QA Hub operator password of at least 12 characters.');
  const expectedPassword = secretHash(password);
  const sessionInstance = login ? randomBytes(24).toString('hex') : null;
  const trustedOrigins = new Set(origins);
  const trustedHosts = new Set(origins.map((origin) => new URL(origin).host));
  const assets = new Map(await Promise.all(Object.entries(assetFiles).map(async ([path, [file, mime]]) => [
    path, { bytes: await readFile(new URL(`./public/${file}`, import.meta.url)), mime },
  ])));
  const store = await openStore(directory);
  const sites = createSiteManager({ store, targets: siteTargets, personal, origins, browser, sampleOrigin: sample?.origin });
  const projectKnowledge = createProjectKnowledge(store, knowledge, git);
  const gitShutdown = new AbortController();
  const workflow = createWorkflow({ store, engine, projectKnowledge, modelSettings, browserWorker: browser });
  const reruns = createReruns({ store, workflow });
  const reports = createReports({ store, directory, projectKnowledge, password, compare: buildComparison });
  const sessions = new Map();
  const importQueues = new Map();
  const cookie = (token, lifetime, request) => `astra_session=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${lifetime}${request.headers.origin?.startsWith('https://') ? '; Secure' : ''}`;

  function storeSession(request, response) {
    const now = Date.now();
    projectKnowledge.git.discard(requestSession(request, login));
    sessions.delete(requestSession(request, login));
    for (const [key, expiry] of sessions) {
      if (expiry < now) sessions.delete(key);
    }
    const token = randomBytes(32).toString('hex');
    sessions.set(token, now + sessionLifetime);
    if (login) return send(response, 200, { ok: true, sessionToken: token, sessionInstance });
    send(response, 200, { ok: true }, { 'Set-Cookie': cookie(token, sessionLifetime / 1000, request) });
  }

  function updateSnapshot(projectId, update) {
    const pending = (importQueues.get(projectId) ?? Promise.resolve()).catch(() => {}).then(async () => {
      const project = store.project(projectId);
      const changed = await update(project);
      const latest = store.project(projectId);
      if (changed) {
        latest.snapshots = project.snapshots;
        store.replaceProject(latest);
      }
      return { changed, project: projectView(latest, store) };
    }).finally(() => {
      if (importQueues.get(projectId) === pending) importQueues.delete(projectId);
    });
    importQueues.set(projectId, pending);
    return pending;
  }

  function importFiles(projectId, files) {
    return updateSnapshot(projectId, async (project) => {
      try {
        return await publishDocuments(project, files, (digest, bytes) => store.saveOriginal(projectId, digest, bytes));
      } catch (error) {
        if (error.code) throw error;
        throw new RequestError(400, error.message);
      }
    });
  }

  async function openPdfRowPage(source, page, bytes, { render = false, historical = false } = {}) {
    let layout;
    try {
      layout = await readPdfRowPage(bytes, page, render);
    } catch (error) {
      throw new RequestError(422, error.message);
    }
    if (!historical && layout.version !== source.reader.version) {
      throw new RequestError(409, 'Import the same original again to review rows with the current PDF reader.');
    }
    return layout;
  }

  async function caseViews(project, runs, query, { share = false } = {}) {
    const access = new Map();
    async function canRead(snapshot, documentId) {
      const key = JSON.stringify([snapshot.id, documentId]);
      if (!access.has(key)) {
        const source = snapshot.sources.find(({ id }) => id === documentId);
        const check = source ? projectKnowledge.open(project.id, snapshot, source, undefined, { share })
          .then(() => true, () => false) : false;
        access.set(key, check);
      }
      return access.get(key);
    }
    const authorized = new Set();
    await Promise.all(runs.filter(isCase).map(async (run) => {
      const snapshot = project.snapshots.find(({ id }) => id === run.snapshotId);
      if (!snapshot?.connection) return;
      const refs = caseSourceReferences(run);
      const documents = [...new Set(refs.map(({ documentId }) => documentId))];
      if (documents.length && (await Promise.all(documents.map((id) => canRead(snapshot, id)))).every(Boolean)) {
        authorized.add(run.id);
      }
    }));
    const latest = store.project(project.id);
    for (const run of runs) {
      const connection = latest.snapshots.find(({ id }) => id === run.snapshotId)?.connection;
      if (connection && latest.knowledgeRevocations?.includes(JSON.stringify([connection.origin, connection.kbId]))) {
        authorized.delete(run.id);
      }
    }
    const restricted = share ? new Set(runs.filter(run => run.confirmation?.decisions?.some(({ id }) => {
      const decision = store.decision(project.id, id);
      return !decision || decision.retraction;
    })).map(({ id }) => id)) : new Set();
    if (share) {
      for (const run of runs) {
        const snapshot = latest.snapshots.find(item => item.id === run.snapshotId);
        const privateIds = new Set(snapshot?.sources.filter(source => source.git?.privateAccess).map(source => source.id));
        if (caseSourceReferences(run).some(source => privateIds.has(source.documentId))) restricted.add(run.id);
      }
    }
    return listCases(latest, runs, query, authorized, restricted);
  }

  let closing = false;
  async function readBody(request) {
    const body = await jsonBody(request);
    if (closing) throw new RequestError(503, 'QA Hub is shutting down.');
    return body;
  }

  async function handle(request, response) {
    if (closing) throw new RequestError(503, 'QA Hub is shutting down.');
    const { method, headers } = request;
    if (!trustedHosts.has(headers.host)) throw new RequestError(403, 'This QA Hub address is outside the installation settings.');
    if (method !== 'GET' && method !== 'POST') throw new RequestError(405, 'This request method is unsupported.');
    if (method === 'POST' && !trustedOrigins.has(headers.origin)) throw new RequestError(403, 'Complete this action from the QA Hub page.');

    const path = new URL(request.url, 'http://hub.invalid').pathname;
    if (method === 'GET' && path === '/healthz') {
      return send(response, 200, sessionInstance ? { ok: true, sessionInstance } : { ok: true });
    }
    if (method === 'GET' && assets.has(path)) {
      const { bytes, mime } = assets.get(path);
      return send(response, 200, bytes, { 'Content-Type': mime });
    }
    if (method === 'POST' && path === '/api/login') {
      const body = await readBody(request);
      if (!timingSafeEqual(secretHash(body.password), expectedPassword)) throw new RequestError(401, 'The QA Hub password is incorrect.');
      return storeSession(request, response);
    }
    if (method === 'POST' && path === '/api/launcher-login' && login) {
      login.use(request, (await readBody(request)).code);
      return storeSession(request, response);
    }

    const session = requestSession(request, login);
    const assertSession = () => {
      if (!session || (sessions.get(session) ?? 0) <= Date.now()) throw new RequestError(401, 'Sign in to QA Hub.');
    };
    assertSession();
    if (method === 'POST' && path === '/api/logout') {
      projectKnowledge.git.discard(session);
      sessions.delete(session);
      return send(response, 200, { ok: true }, login ? undefined : { 'Set-Cookie': cookie('', 0, request) });
    }
    if (method === 'GET' && path === '/api/status') {
      return send(response, 200, { capabilities: workflow.capabilities(), targets: [...siteTargets.keys()],
        modelSettings: modelSettings?.view(),
        ...(personal ? { personal: true, sample: sample ? { origin: sample.origin, name: sample.name } : null } : {}) });
    }
    if (method === 'POST' && path === '/api/model' && modelSettings) {
      const body = await readBody(request);
      workflow.assertNoActiveModelWork();
      return send(response, 200, { modelSettings: modelSettings.change(body) });
    }
    if (method === 'POST' && path === '/api/samples/expenses' && personal) {
      const project = await createSample({ body: await readBody(request), sample, sites, store });
      return send(response, 201, projectView(project, store));
    }
    if (path === '/api/projects') {
      if (method === 'GET') return send(response, 200, { projects: store.projects().map(({ id, name }) => ({ id, name })) });
      const body = await readBody(request);
      const project = { id: randomUUID(), name: requiredText(body.name, 'Project name', 120), snapshots: [] };
      store.insertProject(project);
      return send(response, 201, projectView(project, store));
    }

    const [, api, group, projectId, category, recordId, operation, artifactId] = path.split('/');
    const project = api === 'api' && group === 'projects' && store.project(projectId ?? '');
    if (!project) throw new RequestError(404, 'This project or item could not be found.');
    if (category === 'notes') {
      const pathLength = path.split('/').length;
      if (method === 'GET' && pathLength === 5) {
        const params = new URL(request.url, 'http://hub.invalid').searchParams;
        const run = params.has('runId') ? store.run(projectId, params.get('runId')) : undefined;
        if (params.has('runId') && !run) throw new RequestError(404, 'This run could not be found.');
        return send(response, 200, noteView(store, project, run, params.get('q')?.trim()));
      }
      if (method === 'GET' && pathLength === 7 && recordId && operation) {
        const text = noteMarkdown(store, project, recordId, operation);
        return send(response, 200, Buffer.from(text), {
          'Content-Type': 'text/markdown; charset=utf-8',
          'Content-Disposition': `attachment; filename="tester-note-${recordId}-v${operation}.md"`,
        });
      }
      if (method === 'POST' && (pathLength === 5 || pathLength === 7 && recordId && ['revise', 'withdraw'].includes(operation))) {
        const body = await readBody(request);
        assertSession();
        const note = changeNote(store, store.project(projectId), recordId, operation, body, [password, session]);
        return send(response, recordId ? 200 : 201, note);
      }
      throw new RequestError(404, 'This tester note action could not be found.');
    }
    if (!category && method === 'GET') {
      return send(response, 200, { ...projectView(project, store), browserSite: sites.view(projectId),
        knowledgeService: projectKnowledge.capabilities() });
    }
    if (category === 'reports' && !operation) {
      if (method === 'GET' && recordId === 'options') {
        const cases = await caseViews(project, store.runs(projectId), '', { share: true });
        assertSession();
        return send(response, 200, { cases, ...reports.candidates(projectId, cases) });
      }
      if (method === 'POST' && ['preview', 'export'].includes(recordId)) {
        const body = await readBody(request);
        assertSession();
        if (recordId === 'export' && (!['html', 'json'].includes(body.format) || !/^[a-f0-9]{64}$/u.test(body.previewToken ?? ''))) {
          throw new RequestError(409, 'Preview this export before choosing a download format.');
        }
        const report = await reports.prepare(projectId, session, body, assertSession);
        if (recordId === 'preview') {
          return send(response, 200, { html: report.html.toString('utf8'), previewToken: report.token.toString('hex') });
        }
        reports.match(report.token, body.previewToken);
        const isHtml = body.format === 'html';
        return send(response, 200, isHtml ? report.html : Buffer.from(JSON.stringify(report.manifest, null, 2)), {
          'Content-Type': isHtml ? 'text/html; charset=utf-8' : 'application/json; charset=utf-8',
          'Content-Disposition': `attachment; filename="qa-report.${body.format}"`,
        });
      }
    }
    if (category === 'site' && method === 'POST') {
      const body = await readBody(request);
      if (recordId === 'check' && !operation) return send(response, 200, await sites.check(projectId, body.url));
      if (recordId === 'preview' && !operation) return send(response, 200, await sites.probe(projectId, body));
      if (!recordId) return send(response, 200, { site: sites.save(projectId, body) });
      throw new RequestError(404, 'This site setting could not be found.');
    }
    if (category === 'sources' && method === 'POST') {
      return send(response, 200, await importFiles(projectId, (await readBody(request)).files));
    }
    if (category === 'git' && method === 'POST' && !operation && ['browse', 'preview', 'import'].includes(recordId)) {
      const body = await readBody(request);
      assertSession();
      const disconnected = new AbortController();
      response.once('close', () => disconnected.abort());
      const signal = AbortSignal.any([gitShutdown.signal, disconnected.signal]);
      const check = () => {
        assertSession();
        if (signal.aborted) throw new RequestError(409, 'The Git request was interrupted. Reopen the project.');
      };
      const result = recordId === 'import' ? await updateSnapshot(projectId, current =>
        projectKnowledge.git.publish(session, current, body, signal, check)) :
        await projectKnowledge.git[recordId](session, store.project(projectId), body, signal, check);
      return send(response, 200, result);
    }
    if (category === 'knowledge') {
      if (method === 'GET' && recordId === 'browse' && !artifactId) {
        if (!operation) return send(response, 200, { bases: await projectKnowledge.listBases(projectId) });
        const query = new URL(request.url, 'http://hub.invalid').searchParams;
        return send(response, 200, await projectKnowledge.listDocuments(projectId,
          operation, Number(query.get('page') ?? 1), query.get('q') ?? ''));
      }
      if (method === 'GET' && recordId === 'uploads' && operation && !artifactId) {
        return send(response, 200, await projectKnowledge.uploadProgress(projectId, operation));
      }
      if (method !== 'POST' || operation) throw new RequestError(404, 'This knowledge setting could not be found.');
      const settings = await readBody(request);
      if (!recordId) {
        return send(response, 200, await updateSnapshot(projectId, (current) => projectKnowledge.change(current, settings)));
      }
      if (recordId === 'revoke' && settings.confirm === true) {
        projectKnowledge.revoke(store.project(projectId), settings.snapshotId);
        return send(response, 200, { ok: true });
      }
      if (recordId === 'uploads') {
        return send(response, 200, await projectKnowledge.upload(projectId, settings));
      }
      throw new RequestError(404, 'This knowledge setting could not be found.');
    }
    if (category === 'snapshots' && operation === 'sources' && (method === 'GET' || method === 'POST')) {
      const snapshot = project.snapshots.find((entry) => entry.id === recordId);
      const source = snapshot?.sources.find((entry) => entry.id === artifactId);
      if (!source) throw new RequestError(404, 'The original could not be found for this version.');
      const query = new URL(request.url, 'http://hub.invalid').searchParams;
      const rowReview = query.has('pdfRows');
      if (rowReview && (snapshot.connection || !canConfirmPdfRows(source))) {
        throw new RequestError(409, 'Row review is available for local PDFs read with the current Poppler reader.');
      }
      if (method === 'POST' && !rowReview) throw new RequestError(404, 'This source operation could not be found.');
      const access = await projectKnowledge.open(projectId, snapshot, source);
      const root = store.projectRoot(projectId);
      if (rowReview) {
        if (method === 'POST') {
          const body = await readBody(request);
          if (body.confirm !== true || !/^[a-f0-9]{64}$/u.test(body.rowId ?? '')) {
            throw new RequestError(400, 'Choose a row and confirm both texts and their relationship on the original page.');
          }
          let line;
          const result = await updateSnapshot(projectId, async (current) => {
            const previous = current.snapshots.at(-1);
            if (previous?.id !== snapshot.id) {
              throw new RequestError(409, 'Open the current knowledge version before confirming another PDF row.');
            }
            const { bytes, ...view } = await readSourceView(root, source);
            const { point, rows } = await openPdfRowPage(source, body.page, bytes);
            const choice = rows.map((row) => pdfRowChoice(source, point, row)).find(({ id }) => id === body.rowId);
            if (!choice) throw new RequestError(409, 'The selected row could not be verified against the original page.');
            assertSession();
            const alreadyConfirmed = view.locations.findIndex((location) => location?.associationId === choice.id);
            line = alreadyConfirmed < 0 ? view.lines.length + 1 : alreadyConfirmed + 1;
            return pinConfirmedPdfRow(current, source, { point, choice, view }, (digest, content) =>
              store.saveOriginal(projectId, digest, content));
          });
          return send(response, 200, { ...result, line });
        }
        const page = Number(query.get('page') ?? 1);
        const { bytes, locations } = await readSourceView(root, source);
        const saved = locations.filter((location) => location?.kind === 'pdf-confirmed-row' && location.page === page);
        const editable = project.snapshots.at(-1)?.id === snapshot.id;
        if (!editable && !saved.length) throw new RequestError(409, 'Open the current knowledge version to review new PDF rows.');
        const { point, rows, png } = await openPdfRowPage(source, page, bytes, { render: true, historical: !editable });
        if (saved.some(({ width, height }) => width !== point.width || height !== point.height)) {
          throw new RequestError(409, 'The saved page coordinates could not be matched to this reader. Download the verified original.');
        }
        const confirmed = new Set(saved.map(({ associationId }) => associationId));
        const choices = editable ? rows.map((row) => pdfRowChoice(source, point, row)).filter(({ id }) => !confirmed.has(id)) : [];
        assertSession();
        return send(response, 200, { point, png, choices });
      }
      if (query.has('download')) {
        let bytes;
        try {
          bytes = await readOriginal(root, source);
        } catch {
          throw new RequestError(409, 'The original source is missing or failed its integrity check.');
        }
        return send(response, 200, bytes, {
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(source.title.split('/').at(-1)).replace(/['()]/g, (character) => `%${character.charCodeAt(0).toString(16)}`)}`,
        });
      }
      let view;
      try {
        view = source.viewSha256 ? await readSourceView(root, source) : { lines: sourceLines(await readOriginal(root, source)) };
      } catch {
        throw new RequestError(409, 'The saved reading copy is missing or failed its integrity check.');
      }
      const references = store.runs(projectId).filter((run) => (!source.git || run.snapshotId === snapshot.id) &&
        [...run.research.flatMap((turn) => turn.sources ?? []), ...(run.confirmation?.sources ?? [])]
          .some((item) => item.documentId === source.id && item.sha256 === source.sha256))
        .map(({ id, createdAt }) => ({ id, createdAt }));
      const limitations = isCurrentSourceReader(source) ? view.limitations : [
        ...(view.limitations ?? []), 'This reading copy is for historical reference. Import or select the original again to use it in a new run.',
      ];
      return send(response, 200, { source, lines: view.lines, locations: view.locations, limitations,
        access, references, snapshot: snapshot.number,
        canReviewPdfRows: !snapshot.connection && canConfirmPdfRows(source) && project.snapshots.at(-1)?.id === snapshot.id,
      });
    }
    if (category === 'cases' && method === 'GET' && !recordId) {
      const query = new URL(request.url, 'http://hub.invalid').searchParams.get('q') ?? '';
      if (query.length > 400) throw new RequestError(400, 'Keep the search text to 400 characters or fewer.');
      return send(response, 200, { cases: await caseViews(project, store.runs(projectId), query), reruns: reruns.list(project) });
    }
    if (category === 'reruns' && !artifactId) {
      if (method === 'GET' && recordId && !operation) {
        const initial = reruns.view(project, recordId);
        const cases = await caseViews(project, initial.items.map(({ parentRunId }) => store.run(projectId, parentRunId)).filter(Boolean));
        const latest = store.project(projectId);
        return send(response, 200, { ...reruns.view(latest, recordId), cases });
      }
      if (method === 'POST') {
        const body = await readBody(request);
        const latest = store.project(projectId);
        if (!recordId) return send(response, 201, reruns.create(latest, body));
        if (operation === 'start') {
          const { id } = await reruns.start(latest, recordId, body);
          return send(response, 201, { id });
        }
        if (['pause', 'resume', 'skip', 'reset'].includes(operation)) {
          return send(response, 200, reruns.update(latest, recordId, operation, body));
        }
      }
      throw new RequestError(404, 'This rerun action could not be found.');
    }
    if (category !== 'runs') throw new RequestError(404, 'This page could not be found.');
    if (!recordId && method === 'POST') return send(response, 201, workflow.create(project));

    const needsBody = method === 'POST' && ['research', 'design', 'revisions', 'retry-authoring', 'execute', 'reconcile', 'decisions'].includes(operation);
    const body = needsBody ? await readBody(request) : undefined;
    // No await between the fresh read and the workflow's synchronous persisted claim.
    const run = store.run(projectId, recordId ?? '');
    if (!run) throw new RequestError(404, 'This run could not be found.');
    if (method === 'GET' && operation === 'design-export' && !artifactId) {
      const format = new URL(request.url, 'http://hub.invalid').searchParams.get('format') ?? 'json';
      if (!['json', 'html'].includes(format)) throw new RequestError(400, 'Choose a JSON or HTML design export.');
      const design = await workflow.exportDesign(project, run);
      assertSession();
      if (format === 'html') return send(response, 200, Buffer.from(designHtml(design)), {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': designCsp + "; frame-ancestors 'none'",
        'Content-Disposition': `attachment; filename="qa-design-${run.id}.html"`,
      });
      return send(response, 200, Buffer.from(JSON.stringify(design, null, 2)), {
        'Content-Disposition': `attachment; filename="qa-design-${run.id}.json"`,
      });
    }
    if (method === 'GET' && operation === 'comparison' && !artifactId) {
      const before = store.run(projectId, run.rerun?.parentRunId ?? '');
      return send(response, 200, await buildComparison({ project, before, after: run, store, projectKnowledge }));
    }
    if (method === 'GET' && !operation) {
      const snapshot = project.snapshots.find((item) => item.id === run.snapshotId);
      const sourceIntegrity = await projectKnowledge.openRun(projectId, run, snapshot);
      const items = savedArtifacts(run);
      const integrity = await Promise.all(items.map(async (artifact) => {
        let state;
        try {
          const bytes = await store.readArtifact(projectId, run.id, artifact.path);
          state = sha256(bytes) === artifact.sha256 ? 'verified' : 'mismatch';
        } catch {
          state = 'missing';
        }
        return [artifact.id, state];
      }));
      const choices = [];
      for (const decision of decisionOptions(store, run)) {
        if (snapshot?.connection && !decision.sources.every(({ documentId }) => sourceIntegrity[documentId])) {
          try {
            await projectKnowledge.openRun(projectId, {
              research: [], confirmation: { sources: decision.sources },
            }, snapshot);
          } catch {
            continue;
          }
        }
        choices.push(decision);
      }
      const family = run.caseIds?.length
        ? listCases(project, run.caseIds.map((id) => store.run(projectId, id)).filter(Boolean), '', new Set(run.caseIds)) : undefined;
      const current = store.project(projectId);
      return send(response, 200, { ...run, sourceIntegrity, integrity: Object.fromEntries(integrity),
        ...noteView(store, current, run), ...workflow.guidanceState(current, run, sourceIntegrity),
        designQuestions: designClarificationQuestions(run),
        decisionOptions: choices, caseFamily: family });
    }
    if (method === 'GET' && operation === 'artifacts') {
      const artifact = savedArtifacts(run).find((entry) => entry.id === artifactId);
      if (!artifact) throw new RequestError(404, 'This evidence could not be found.');
      await projectKnowledge.openRun(projectId, run, project.snapshots.find((item) => item.id === run.snapshotId));
      let bytes;
      try {
        bytes = await store.readArtifact(projectId, run.id, artifact.path);
      } catch {
        throw new RequestError(409, 'The original evidence file is missing.');
      }
      if (sha256(bytes) !== artifact.sha256) throw new RequestError(409, 'The evidence failed its integrity check.');
      return serveEvidence(request, response, bytes, artifactHeaders(artifact.mime, artifact.id));
    }
    if (method !== 'POST') throw new RequestError(404, 'This page could not be found.');
    const currentProject = needsBody ? store.project(projectId) : project;
    const assertRerunWork = () => reruns.assertWork(store.project(projectId), run, {
      executing: operation === 'execute', writing: body?.allowWrites === true,
    });
    if (['research', 'design', 'retry-authoring', 'decisions', 'execute'].includes(operation)) assertRerunWork();
    if (run.rerun && ['continue-study', 'revisions'].includes(operation)) {
      throw new RequestError(409, 'Choose a basis again from the rerun list or start a separate batch of reruns.');
    }
    if (operation === 'research') workflow.research(currentProject, run, body);
    else if (operation === 'design') workflow.design(currentProject, run, body);
    else if (operation === 'retry-authoring') workflow.retryAuthoring(currentProject, run, body);
    else if (operation === 'continue-study') {
      const { id } = workflow.continueStudy(currentProject, run);
      return send(response, 201, { id });
    }
    else if (operation === 'decisions') {
      if (artifactId) {
        workflow.retractDecision(run, artifactId, body);
        return send(response, 200, { ok: true });
      }
      return send(response, 201, await workflow.saveDecision(currentProject, run, body));
    }
    else if (operation === 'revisions') {
      const { id, snapshotId, revision: { parentRunId } } = workflow.revise(currentProject, run, body);
      return send(response, 201, { id, snapshotId, revision: { parentRunId } });
    }
    else if (operation === 'execute') workflow.execute(currentProject, run, body, sites, assertRerunWork);
    else if (operation === 'reconcile') workflow.reconcile(currentProject, run, body, sites);
    else if (operation === 'stop') workflow.requestStop(run);
    else throw new RequestError(404, 'This action could not be found.');
    send(response, 202, { ok: true });
  }

  const pendingRequests = new Set();
  const server = createServer((request, response) => {
    const pending = handle(request, response).catch((error) => {
      if (!error.status && !closing) console.error('Hub request failed', error?.name ?? 'Error', error?.code ?? '');
      if (!response.headersSent && !response.destroyed) send(response, error.status ?? 500, {
        error: error.status ? error.message : 'QA Hub could not complete this action. The server logged the error.',
      });
    }).finally(() => pendingRequests.delete(pending));
    pendingRequests.add(pending);
  });
  let stopped;
  return {
    server,
    shutdown() {
      if (stopped) return stopped;
      closing = true;
      gitShutdown.abort();
      projectKnowledge.git.close();
      const listenerClosed = server.listening ? new Promise((resolve) => {
        server.close(resolve);
        server.closeIdleConnections();
      }) : Promise.resolve();
      stopped = (async () => {
        try {
          await workflow.shutdown();
        } finally {
          // Chromium can leave a TCP connection open before sending a request.
          server.closeAllConnections();
          await listenerClosed;
          await Promise.allSettled([...pendingRequests, ...importQueues.values()]);
          store.close();
        }
      })();
      return stopped;
    },
  };
}
