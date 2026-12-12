import { randomUUID } from 'node:crypto';
import { isCurrentSourceReader, isTesterNote, readOriginal, sha256, testerNoteWarning } from '../../knowledge/index.mjs';
import { caseSourceReferences } from './cases.mjs';
import { createGitImports } from './git-import.mjs';
import { RequestError } from './workflow.mjs';

const token = /^[a-zA-Z0-9_-]{1,100}$/u;
const checkedFile = /^[^/\\\u0000-\u001f\u007f]{1,240}\.(?:txt|md|markdown|csv|pdf|docx|xlsx)$/iu;
const now = () => new Date().toISOString();

function checkedUpload({ name, base64 } = {}) {
  if (typeof name !== 'string' || !checkedFile.test(name) || typeof base64 !== 'string') {
    throw new RequestError(400, 'Choose a supported source file with a standard filename.');
  }
  const bytes = Buffer.from(base64, 'base64');
  if (isTesterNote(bytes)) throw new RequestError(400, testerNoteWarning);
  if (!bytes.length || bytes.toString('base64') !== base64) {
    throw new RequestError(400, 'The source file is empty or the upload is incomplete.');
  }
  return { name, bytes, sha256: sha256(bytes) };
}

function bindingKey({ origin, kbId }) {
  return JSON.stringify([origin, kbId]);
}

function sourceAccessKey({ origin, kbId, documentId }) {
  return JSON.stringify([origin, kbId, documentId]);
}

export function assertSourceAccess(project, snapshot, source) {
  if (source.upstream && project.knowledgeRevocations?.includes(bindingKey(snapshot.connection))) {
    throw new RequestError(403, 'Access to the saved documents from this WeKnora library has been revoked.');
  }
}

export function createProjectKnowledge(store, client, gitOptions) {
  function requireClient(connection = {}) {
    if (!client) throw new RequestError(503, 'This installation has no WeKnora connection.');
    if (connection.origin && client.origin !== connection.origin) {
      throw new RequestError(403, 'This knowledge version belongs to a different WeKnora instance.');
    }
    return client;
  }

  function capabilities() {
    return { configured: Boolean(client), canUpload: Boolean(client?.canUpload), origin: client?.origin,
      gitPrivate: Boolean(gitOptions?.configFile) };
  }

  function assertAccess(projectId, snapshot, source) {
    assertSourceAccess(store.project(projectId), snapshot, source);
  }

  async function recordDenial(projectId, sources, check) {
    try {
      return await check();
    } catch (error) {
      if ([401, 403].includes(error.upstreamStatus)) {
        const latest = store.project(projectId);
        const blocked = new Set(latest.knowledgeAccessBlocks);
        for (const source of sources) {
          if (!error.deniedDocumentId || error.deniedDocumentId === source.upstream.documentId) {
            blocked.add(sourceAccessKey(source.upstream));
          }
        }
        latest.knowledgeAccessBlocks = [...blocked];
        store.replaceProject(latest);
      }
      throw error;
    }
  }

  async function open(projectId, snapshot, source, signal, { share = false } = {}) {
    if (!source.upstream) return source.git ? 'retained' : 'local';
    assertAccess(projectId, snapshot, source);
    const doc = sourceAccessKey(source.upstream);
    const status = !share && !client && snapshot.connection.retention === 'retained' ? 'retained' :
      await recordDenial(projectId, [source], () =>
        requireClient(snapshot.connection).verifyOpen(source, snapshot.connection, signal, { liveOnly: share }));
    if (share && status !== 'verified') throw new RequestError(409, 'The current original does not match this knowledge version.');
    assertAccess(projectId, snapshot, source);
    const latest = store.project(projectId);
    if (latest.knowledgeAccessBlocks?.includes(doc)) {
      if (status !== 'verified') throw new RequestError(403, 'Access to this source was denied. Check its permissions online again.');
      latest.knowledgeAccessBlocks = latest.knowledgeAccessBlocks.filter((item) => item !== doc);
      store.replaceProject(latest);
    }
    return status;
  }

  return {
    git: createGitImports(store, gitOptions),
    capabilities,
    open,
    async listBases(projectId) {
      const provider = requireClient();
      const bases = await provider.listBases();
      const revoked = store.project(projectId).knowledgeRevocations ?? [];
      return bases.filter(({ id }) => !revoked.includes(bindingKey({ origin: provider.origin, kbId: id })));
    },
    async listDocuments(projectId, kbId, page, keyword) {
      const provider = requireClient();
      const key = bindingKey({ origin: provider.origin, kbId });
      function assertNotRevoked() {
        if (store.project(projectId).knowledgeRevocations?.includes(key)) {
          throw new RequestError(403, 'This project has revoked access to saved documents from that WeKnora library.');
        }
      }
      if (!token.test(kbId ?? '') || !Number.isSafeInteger(page) || page < 1 || keyword.length > 160) {
        throw new RequestError(400, 'Choose a valid document library and enter a search query.');
      }
      assertNotRevoked();
      const result = await provider.listDocuments(kbId, page, keyword);
      assertNotRevoked();
      return result;
    },
    async openRun(projectId, run, snapshot) {
      const root = store.projectRoot(projectId);
      const references = caseSourceReferences(run);
      const ids = new Set(references.map((item) => item.documentId));
      const states = await Promise.all([...ids].map(async (id) => {
        const source = snapshot?.sources.find((item) => item.id === id);
        if (!source) return [id, 'missing'];
        const access = await open(projectId, snapshot, source);
        let state = access;
        try {
          await readOriginal(root, source);
          if (source.viewSha256) await readOriginal(root, { sha256: source.viewSha256 });
          if (!isCurrentSourceReader(source)) state = 'outdated';
          if (references.some((item) => item.documentId === id && item.sha256 !== source.sha256)) state = 'mismatch';
        } catch (error) {
          state = error.code === 'ENOENT' ? 'missing' : 'mismatch';
        }
        assertAccess(projectId, snapshot, source);
        return [source.id, state];
      }));
      return Object.fromEntries(states);
    },
    async change(project, settings) {
      if (settings.provider === 'local') {
        const previous = project.snapshots.at(-1);
        if (!previous?.connection) return false;
        // Reuse the last local release in a new snapshot while preserving the current external history.
        const lastLocal = project.snapshots.findLast((snapshot) => !snapshot.connection);
        if (!lastLocal) throw new RequestError(409, 'Import a local document before switching to local sources.');
        project.snapshots.push({
          ...lastLocal, id: randomUUID(), number: previous.number + 1,
          previousId: previous.id, createdAt: now(),
        });
        return true;
      }
      if (settings.provider !== 'weknora') throw new RequestError(400, 'Choose local documents or WeKnora as the source.');
      const provider = requireClient();
      if (project.knowledgeRevocations?.includes(bindingKey({ origin: provider.origin, kbId: settings.kbId }))) {
        throw new RequestError(403, 'This project has revoked access to saved documents from that WeKnora library.');
      }
      await provider.bind(project, settings, (digest, bytes) => {
        if (isTesterNote(bytes)) throw new RequestError(400, testerNoteWarning);
        return store.saveOriginal(project.id, digest, bytes);
      });
      return true;
    },
    revoke(project, snapshotId) {
      const snapshot = project.snapshots.find((item) => item.id === snapshotId);
      if (!snapshot?.connection) throw new RequestError(404, 'This WeKnora connection version could not be found.');
      const key = bindingKey(snapshot.connection);
      project.knowledgeRevocations = [...new Set([...(project.knowledgeRevocations ?? []), key])];
      store.replaceProject(project);
    },
    async search(projectId, snapshot, question, signal) {
      for (const source of snapshot.sources) assertAccess(projectId, snapshot, source);
      const provider = requireClient(snapshot.connection);
      const found = await recordDenial(projectId, snapshot.sources.filter(isCurrentSourceReader),
        () => provider.search(store.projectRoot(projectId), snapshot, question, signal));
      for (const source of snapshot.sources) assertAccess(projectId, snapshot, source);
      return found;
    },
    async reverify(projectId, snapshot, excerpt, signal) {
      const source = snapshot.sources.find((item) => item.id === excerpt.documentId);
      if (!source) throw new RequestError(409, 'The original could not be found in the pinned knowledge version.');
      assertAccess(projectId, snapshot, source);
      const provider = requireClient(snapshot.connection);
      await recordDenial(projectId, [source], () => provider.reverify(snapshot, excerpt, signal));
      assertAccess(projectId, snapshot, source);
    },
    async upload(projectId, body) {
      const project = store.project(projectId);
      const snapshot = project.snapshots.at(-1);
      const connection = snapshot?.connection;
      const provider = requireClient(connection);
      if (!connection || !provider.canUpload || body.confirm !== true ||
          project.knowledgeRevocations?.includes(bindingKey(connection))) {
        throw new RequestError(403, 'Confirm that you are authorized to upload to the current WeKnora library for this project.');
      }
      if (body.snapshotId !== snapshot.id) {
        throw new RequestError(409, 'The knowledge version has changed or is unconfirmed. Reopen the project and check the destination before uploading again.');
      }
      if (body.tagId && (typeof body.tagId !== 'string' || !token.test(body.tagId))) {
        throw new RequestError(400, 'Enter a valid WeKnora tag ID.');
      }
      const file = checkedUpload(body.file);
      const key = JSON.stringify([bindingKey(connection), file.sha256]);
      const records = project.knowledgeUploads ?? [];
      const existing = records.findLast((item) => item.key === key);
      if (existing && (existing.status !== 'rejected' || body.retryRejected !== true)) return existing;
      const entry = { id: randomUUID(), key, title: file.name, sha256: file.sha256,
        origin: connection.origin, kbId: connection.kbId, sentAt: now(),
        status: 'submission-unknown', tagId: body.tagId || null,
        ...(existing ? { retryOf: existing.id } : {}) };
      project.knowledgeUploads = [...records, entry];
      store.replaceProject(project);
      try {
        Object.assign(entry, await provider.upload(connection.kbId, file, body.tagId));
      } catch (error) {
        if ([400, 401, 403, 404, 409, 413, 422].includes(error.upstreamStatus)) {
          entry.status = error.upstreamStatus === 409 ? 'duplicate-at-provider' : 'rejected';
        }
        entry.http = error.upstreamStatus ?? null;
      }
      const updatedProject = store.project(projectId);
      updatedProject.knowledgeUploads = updatedProject.knowledgeUploads.map((item) => item.id === entry.id ? entry : item);
      store.replaceProject(updatedProject);
      return entry;
    },
    async uploadProgress(projectId, uploadId) {
      const project = store.project(projectId);
      const entry = project.knowledgeUploads?.find((item) => item.id === uploadId);
      if (!entry) throw new RequestError(404, 'This upload record could not be found.');
      if (project.knowledgeRevocations?.includes(bindingKey(entry))) {
        throw new RequestError(403, 'Access to this library has been revoked.');
      }
      if (!entry.documentId) return entry;
      const provider = requireClient(entry);
      return { ...entry, ...await provider.progress(entry.kbId, entry.documentId) };
    },
  };
}
