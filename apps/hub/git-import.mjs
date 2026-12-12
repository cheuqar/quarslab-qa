import { randomUUID } from 'node:crypto';
import { browseGit, gitLink, originalLimit, readGitFiles } from '../../knowledge/git.mjs';
import { isTesterNote, pinReadingView, prepareDocuments, readSourceView, sha256, testerNoteWarning } from '../../knowledge/index.mjs';
import { isCase } from './cases.mjs';
import { RequestError } from './errors.mjs';

const local = project => project.snapshots.findLast(snapshot => !snapshot.connection);
const sameRepo = (source, pin) => source.git?.provider === pin.provider && source.git.repositoryId === pin.repositoryId;
const latestId = project => project.snapshots.at(-1)?.id ?? null;
const stale = () => new RequestError(409, 'This selection is out of date. Reopen the project and browse the repository again.');

function validateKeys(body, keys) {
  if (Object.keys(body).some(key => !keys.includes(key))) {
    throw new RequestError(400, 'Use the repository picker. Credentials and custom destinations are not accepted.');
  }
}

function impacts(runs, previous, changes) {
  const changed = new Set(changes.filter(item => ['changed', 'removed'].includes(item.kind)).map(item => item.path));
  const byId = new Map(previous.filter(source => changed.has(source.git.path)).map(source => [source.id, source.git.path]));
  return runs.filter(isCase).flatMap(run => {
    // Search results alone do not mean the tester made them part of the test basis.
    const paths = [...new Set((run.confirmation?.sources ?? []).map(item => byId.get(item.documentId)).filter(Boolean))];
    return paths.length ? [{ id: run.id, paths, title: run.design?.result?.data?.testCase?.title ?? 'Case design' }] : [];
  });
}

function selectedFiles(browse, paths) {
  if (!Array.isArray(paths) || (!paths.length && !browse.previous.length) || new Set(paths).size !== paths.length ||
      paths.some(path => typeof path !== 'string' || !browse.files.has(path))) {
    throw new RequestError(400, 'Choose the documents from this revision. Select each path only once.');
  }
  const selection = paths.map(path => browse.files.get(path));
  if (selection.reduce((sum, file) => sum + (file.size ?? 0), 0) > originalLimit) {
    throw new RequestError(413, 'Select up to 23 MB of documents for one import.');
  }
  return selection;
}

function previewLine(lines, index) {
  return { line: index + 1, text: lines[index]?.slice(0, 500) ?? null, clipped: lines[index]?.length > 500 };
}

async function sample(root, old, lines, changed) {
  if (old && changed) {
    try {
      const before = (await readSourceView(root, old)).lines;
      for (let i = 0; i < Math.max(before.length, lines.length); i++) {
        if (lines[i] !== before[i]) return { before: previewLine(before, i), after: previewLine(lines, i) };
      }
    } catch {
      return { previousUnavailable: true };
    }
  }
  const first = lines.findIndex(line => line.trim());
  return first < 0 ? {} : { after: previewLine(lines, first) };
}

async function prepare(store, project, browse, files, options, withSamples) {
  const { pin, previous } = browse;
  const { originals, checkContent } = await readGitFiles(pin, files, options);
  const retained = new Map();
  const current = new Map(previous.map(source => [source.git.path, source]));
  const selections = new Set(files.map(item => item.path));
  const added = new Map();
  const changes = [];
  const sources = [];
  const samples = [];
  let size = 0;
  let retainedSize = 0;
  const stage = (digest, bytes) => {
    if (retained.has(digest)) return;
    retainedSize += bytes.length;
    if (retainedSize > 96 * 1024 * 1024) throw new RequestError(413, 'The reading copies are too large. Choose fewer documents.');
    retained.set(digest, bytes);
  };
  for (const { path, blob, size: listedSize } of files) {
    const bytes = originals.get(blob);
    size += bytes.length;
    if (size > originalLimit) throw new RequestError(413, 'Select up to 23 MB of documents for one import.');
    if (listedSize !== undefined && listedSize !== bytes.length) throw stale();
    if (isTesterNote(bytes)) throw new RequestError(422, testerNoteWarning);
    let document;
    try {
      [document] = prepareDocuments([{ name: path.split('/').at(-1), base64: bytes.toString('base64') }]);
    } catch {
      throw new RequestError(422, 'The document is empty, incomplete or not valid UTF-8 text. Check ' + path + '.');
    }
    const key = 'git/' + pin.provider + '/' + pin.repositoryId + '/' + path;
    const old = current.get(path);
    const prior = old ?? project.snapshots.findLast(snapshot => snapshot.sources.some(source => source.key === key))
      ?.sources.find(source => source.key === key);
    stage(document.sha256, bytes);
    const reading = await pinReadingView(bytes, path, stage);
    const readingText = retained.get(reading.viewSha256).toString('utf8');
    checkContent(readingText);
    const same = old && old.sha256 === document.sha256 && (old.baseViewSha256 ?? old.viewSha256) === reading.viewSha256;
    const kind = !old ? 'added' : same ? 'unchanged' : 'changed';
    const version = same ? old.version : (prior?.version ?? 0) + 1;
    const source = {
      ...(same ? old : { id: prior?.id ?? randomUUID(), key, title: path, version, sha256: document.sha256, ...reading }),
      git: { ...pin, path, blob, link: gitLink(pin, path), retention: 'retained' },
    };
    sources.push(source);
    if (!old) added.set(blob, [...(added.get(blob) ?? []), path]);
    changes.push({ kind, path, from: old?.sha256, to: source.sha256, version, view: source.viewSha256 });
    if (withSamples) {
      const { lines } = JSON.parse(readingText);
      samples.push({ path, size: bytes.length, reader: reading.reader, availability: reading.availability,
        ...await sample(store.projectRoot(project.id), old, lines, kind === 'changed') });
    }
  }
  for (const old of previous) {
    const { path, blob } = old.git;
    if (!selections.has(path)) changes.push({
      kind: 'removed', path, from: old.sha256,
      reason: browse.files.has(path) ? 'Deselected' : 'Missing or no longer eligible',
      possibleMoves: added.get(blob),
    });
  }
  const changed = Boolean(project.snapshots.at(-1)?.connection) || changes.some(item => item.kind !== 'unchanged') ||
    previous.some(source => source.git.commit !== pin.commit || source.git.ref !== pin.ref ||
      source.git.repository !== pin.repository || source.git.privateAccess !== pin.privateAccess);
  const summary = { pin, changes, affected: impacts(store.runs(project.id), previous, changes), changed };
  return { summary, samples, retained, sources };
}

export function createGitImports(store, options = {}) {
  // A session gets one current listing. No original bytes, access tokens or remote URLs are stored in a ticket.
  const selections = new Map();
  function discard(session) {
    clearTimeout(selections.get(session)?.timer);
    selections.delete(session);
  }
  function check(session, project, ticket) {
    const browse = selections.get(session);
    if (!browse || browse.id !== ticket || browse.projectId !== project.id || browse.snapshotId !== latestId(project)) throw stale();
    return browse;
  }
  return {
    discard,
    close() { for (const session of selections.keys()) discard(session); },
    async browse(session, project, body, signal, assertSession) {
      validateKeys(body, ['provider', 'repository', 'ref', 'privateAccess', 'snapshotId']);
      if (body.snapshotId !== latestId(project)) throw stale();
      discard(session);
      const listing = await browseGit(body, { ...options, signal });
      assertSession();
      const { pin, excluded } = listing;
      const previous = (local(project)?.sources ?? []).filter(source => sameRepo(source, pin));
      if (project.snapshots.some(snapshot => snapshot.sources.some(source => source.git?.provider === pin.provider &&
          source.git.repository.toLowerCase() === pin.repository.toLowerCase() && !sameRepo(source, pin)))) {
        throw new RequestError(409, 'A different repository used this name. Verify the change and use a separate project.');
      }
      const id = randomUUID();
      const files = new Map(listing.files.map(file => [file.path, file]));
      discard(session);
      selections.set(session, { id, projectId: project.id, snapshotId: latestId(project), pin, previous, files,
        timer: setTimeout(() => discard(session), 20 * 60_000).unref() });
      const selected = new Set(previous.map(source => source.git.path));
      return { ticket: id, pin, excluded, files: listing.files.map(({ path, size }) => ({ path, size, selected: selected.has(path) })),
        missing: [...selected].filter(path => !files.has(path)), previousCommit: previous[0]?.git.commit };
    },
    async preview(session, project, body, signal, assertSession) {
      validateKeys(body, ['ticket', 'paths']);
      const browse = check(session, project, body.ticket);
      delete browse.preview;
      const files = selectedFiles(browse, body.paths);
      const { summary, samples } = await prepare(store, project, browse, files, { ...options, signal }, true);
      assertSession();
      check(session, store.project(project.id), body.ticket);
      const id = randomUUID();
      browse.preview = { id, files, digest: sha256(JSON.stringify(summary)) };
      return { previewId: id, ...summary, samples };
    },
    async publish(session, project, body, signal, assertSession) {
      validateKeys(body, ['ticket', 'previewId', 'retain']);
      if (body.retain !== true) throw new RequestError(403, 'Confirm permission to retain and reopen these documents locally.');
      const browse = check(session, project, body.ticket);
      const preview = browse.preview;
      if (!preview || preview.id !== body.previewId) throw stale();
      // Recheck permission and every selected blob. A revoked grant cannot commit a previously displayed preview.
      const { summary, retained, sources } = await prepare(store, project, browse, preview.files, { ...options, signal }, false);
      if (sha256(JSON.stringify(summary)) !== preview.digest) throw stale();
      const validate = () => {
        assertSession();
        if (signal.aborted || check(session, project, body.ticket).preview !== preview) throw stale();
      };
      validate();
      for (const [digest, bytes] of retained) {
        try {
          await store.saveOriginal(project.id, digest, bytes);
        } catch {
          throw new RequestError(409, 'Could not verify or save an original. Check storage and retained files. No version was published.');
        }
        validate();
      }
      discard(session);
      if (!summary.changed) return false;
      const createdAt = new Date().toISOString();
      for (const source of sources) source.git.importedAt = createdAt;
      const other = (local(project)?.sources ?? []).filter(source => !sameRepo(source, browse.pin));
      const previous = project.snapshots.at(-1);
      project.snapshots.push({ id: randomUUID(), number: (previous?.number ?? 0) + 1, previousId: previous?.id ?? null,
        createdAt, sources: [...other, ...sources], gitImport: summary });
      return true;
    },
  };
}
