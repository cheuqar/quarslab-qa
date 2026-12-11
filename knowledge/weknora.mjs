import { createHash, randomUUID } from 'node:crypto';
import { containsSearchTerms, findExcerpts, isCurrentSourceReader, isPdfSource, pinReadingView, readSourceView, sha256 } from './index.mjs';

const maxOriginalBytes = 24 * 1024 * 1024;
const maxAPIBytes = 8 * 1024 * 1024;
const maxResults = 12;
const identifier = /^[a-zA-Z0-9_-]{1,100}$/u;
const filename = /^[^/\\\u0000-\u001f\u007f]{1,240}\.(?:txt|md|markdown|csv|pdf|docx|xlsx)$/iu;
const modes = new Set(['keyword', 'vector', 'hybrid', 'original']);
const retentionPolicies = new Set(['retained', 'online']);
const stamp = () => new Date().toISOString();

class KnowledgeError extends Error {
  constructor(status, message, upstreamStatus) {
    super(message);
    this.status = status;
    this.upstreamStatus = upstreamStatus;
  }
}

function validID(value) {
  if (typeof value !== 'string' || !identifier.test(value)) {
    throw new KnowledgeError(400, 'Enter a valid WeKnora ID.');
  }
  return value;
}

async function boundedBytes(response, limit) {
  if (Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel();
    throw new KnowledgeError(413, 'The WeKnora response or original file exceeded the local size limit.');
  }
  const chunks = [];
  let length = 0;
  if (response.body) {
    for await (const chunk of response.body) {
      length += chunk.length;
      if (length > limit) throw new KnowledgeError(413, 'The WeKnora response or original file exceeded the local size limit.');
      chunks.push(chunk);
    }
  }
  return Buffer.concat(chunks, length);
}

function checkedOrigin(value) {
  const url = new URL(value);
  const local = ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname);
  if (!(url.protocol === 'https:' || (local && url.protocol === 'http:')) ||
      url.pathname !== '/' || url.search || url.hash || url.username || url.password) {
    throw new Error('Use the configured HTTPS or loopback HTTP origin to connect to WeKnora.');
  }
  return url.origin;
}

function safeBody(value) {
  if (!value || value.success !== true || !Object.hasOwn(value, 'data')) {
    throw new KnowledgeError(502, 'WeKnora did not accept the operation. Check the WeKnora management page.', 200);
  }
  return value.data;
}

function signature(detail) {
  return JSON.stringify([
    detail.id, detail.knowledge_base_id, detail.file_name, detail.file_hash,
    detail.file_size, detail.parse_status, detail.updated_at,
  ]);
}

function chunkSignature(chunk) {
  return JSON.stringify([
    chunk.id, chunk.knowledge_id, chunk.knowledge_base_id, chunk.content, chunk.content_revision,
    chunk.index_status, chunk.is_enabled, chunk.start_at, chunk.end_at, chunk.source_locators,
  ]);
}

function stableFile(detail, kbId, id) {
  if (!detail || detail.id !== id || detail.knowledge_base_id !== kbId ||
      typeof detail.file_name !== 'string' || !filename.test(detail.file_name) ||
      !Number.isSafeInteger(detail.file_size) || detail.file_size < 1 ||
      typeof detail.updated_at !== 'string' || !/^[a-f0-9]{32}$/iu.test(detail.file_hash ?? '')) {
    throw new KnowledgeError(409, 'The WeKnora document ID, version, or original file format could not be verified.');
  }
  return detail;
}

function tagIDs(detail) {
  return (Array.isArray(detail.tags) ? detail.tags : []).map((tag) => tag?.id)
    .filter((id) => typeof id === 'string' && identifier.test(id));
}

function competingLocations(haystack, needle) {
  const start = haystack.indexOf(needle);
  return start === -1 || haystack.indexOf(needle, start + 1) !== -1 ? -1 : start;
}

function verifiedMatch(text, title, question, mode) {
  const anchors = question.match(/(?<![\p{L}\p{N}_])[A-Z][A-Z0-9_-]{5,}(?![\p{L}\p{N}_])/gu) ?? [];
  if (anchors.length && !anchors.some((anchor) => text.includes(anchor))) return false;
  return mode !== 'keyword' || containsSearchTerms(text + ' ' + title, question);
}

function locate(view, chunk, bytes) {
  if (typeof chunk.content !== 'string' || chunk.content.length > 75_000) return null;
  const alleged = (chunk.source_locators ?? []);
  if (!Array.isArray(alleged)) return null;
  const md5 = createHash('md5').update(bytes).digest('hex');
  const originalHash = sha256(bytes);
  if (alleged.some((item) => item.source_hash && ![md5, originalHash].includes(item.source_hash))) return null;
  const needle = chunk.content.replace(/\r\n?|\n/gu, '\n').trim();
  if (!needle) return null;
  const original = view.lines.join('\n');
  const index = competingLocations(original, needle);
  if (index < 0) return null;
  const startLine = original.slice(0, index).split('\n').length;
  const endLine = startLine + needle.split('\n').length - 1;
  const lines = view.lines.slice(startLine - 1, endLine);
  // A fragment in the middle of a rule may omit a condition. Expand to its whole verified lines.
  const text = lines.join('\n');
  if (text.length > 12_000) return null;
  const native = view.locations?.slice(startLine - 1, endLine);
  if (view.locations && (!native?.length || native.some((entry, i) => !entry && lines[i].trim()))) return null;
  if (native) {
    // We do not certify vendor coordinates for structured formats. Use the independent original-reading mode.
    if (alleged.length) return null;
    const pages = new Set(native.map((entry) => entry?.page).filter(Number.isInteger));
    if (pages.size > 1) return null;
  } else if (alleged.length) {
    if (alleged.length !== 1 || alleged[0].type !== 'text' || alleged[0].mapping !== 'exact') return null;
    const { start = 0, end } = alleged[0];
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start) return null;
    const decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const matches = [decoded, original].some((candidate) => {
      const codePoints = Array.from(candidate);
      const claimed = codePoints.slice(start, end).join('').replace(/\r\n?|\n/gu, '\n').trim();
      return claimed === needle;
    });
    if (!matches) return null;
  }
  return {
    locator: { startLine, endLine },
    text,
    evidence: {
      kind: native ? 'verified-reading-view' : 'verified-original',
      ...(native ? { locations: native } : {}),
      excerptSha256: sha256(text),
    }
  };
}

function parseReceipt(data, knowledgeID) {
  if (!data || data.knowledge_id !== knowledgeID || !Number.isSafeInteger(data.attempt)) {
    throw new KnowledgeError(502, 'WeKnora did not return a parsing attempt that could be verified.');
  }
  const remember = (node) => ({
    stage: typeof node.name === 'string' ? node.name : null,
    status: typeof node.status === 'string' ? node.status : null,
    ...(typeof node.output?.engine === 'string' ? { engine: node.output.engine } : {}),
    ...(typeof node.input?.parser_engine === 'string' ? { parserEngine: node.input.parser_engine } : {}),
  });
  return {
    attempt: data.attempt,
    status: data.parse_status,
    stages: [data.trace, ...(data.trace?.children ?? [])].filter(Boolean).map(remember),
  };
}

export function createWeKnora({ origin, readKey, writeKey, fetch: fetcher = globalThis.fetch } = {}) {
  if (!origin && !readKey && !writeKey) return null;
  if (!origin || !readKey || writeKey === readKey) throw new Error('WeKnora requires a service address and a read-only key. Configure a separate write key if needed.');
  const endpoint = checkedOrigin(origin);

  async function request(path, { signal, body, method = 'GET', binary = false, write = false, envelope = false } = {}) {
    signal?.throwIfAborted();
    const headers = { 'X-API-Key': write ? writeKey : readKey };
    if (!headers['X-API-Key']) throw new KnowledgeError(403, 'This installation has no WeKnora upload key configured.');
    const json = body !== undefined && !(body instanceof FormData);
    if (json) headers['Content-Type'] = 'application/json';
    const timeout = AbortSignal.timeout(90_000);
    const signalWithTimeout = signal ? AbortSignal.any([signal, timeout]) : timeout;
    try {
      const response = await fetcher(endpoint + '/api/v1' + path, {
        method, body: json ? JSON.stringify(body) : body, headers, signal: signalWithTimeout,
        redirect: 'manual',
      });
      if (!response.ok) {
        const status = response.status;
        await response.body?.cancel().catch(() => {});
        const error = status === 401 || status === 403 ? 'WeKnora did not authorize this operation.' :
          status === 404 ? 'WeKnora could not find the authorized version or excerpt.' :
          status === 409 ? 'The file already exists in WeKnora or its version has changed. Check the WeKnora management page.' :
          'WeKnora could not complete this operation.';
        throw new KnowledgeError(status === 401 ? 403 : (status >= 400 && status < 500 ? status : 502), error, status);
      }
      const bytes = await boundedBytes(response, binary ? maxOriginalBytes : maxAPIBytes);
      if (binary) return bytes;
      try {
        const parsed = JSON.parse(bytes);
        const data = safeBody(parsed);
        return envelope ? parsed : data;
      } catch (error) {
        if (error instanceof KnowledgeError) throw error;
        throw new KnowledgeError(502, 'The WeKnora response format could not be verified.', response.status);
      }
    } catch (error) {
      if (error instanceof KnowledgeError) throw error;
      signal?.throwIfAborted();
      throw new KnowledgeError(503, 'WeKnora is currently unreachable.', 0);
    }
  }

  const knowledgePath = (id) => '/knowledge/' + validID(id);
  const kbPath = (id) => '/knowledge-bases/' + validID(id);
  const liveDetail = async (kbId, id, signal) =>
    stableFile(await request(knowledgePath(id), { signal }), kbId, id);
  const readLiveFile = (id, signal) => request(knowledgePath(id) + '/download', { signal, binary: true });
  const liveChunk = (id, signal) => request('/chunks/by-id/' + validID(id), { signal });

  function checkBinding(source) {
    if (source.upstream.origin !== endpoint) {
      throw new KnowledgeError(403, 'This knowledge version belongs to a different WeKnora instance.');
    }
  }

  async function checkedChunk(source, ref, signal) {
    const id = source.upstream.documentId;
    checkBinding(source);
    const { kbId } = source.upstream;
    const detail = await liveDetail(kbId, id, signal);
    if (detail.parse_status !== 'completed') throw new KnowledgeError(409, 'The document has not finished processing.');
    const chunk = await liveChunk(ref.chunkId, signal);
    if (!chunk || chunk.id !== ref.chunkId || chunk.knowledge_id !== id || chunk.knowledge_base_id !== kbId ||
        chunk.is_enabled !== true || chunk.chunk_type !== 'text' || !Number.isSafeInteger(chunk.content_revision)) {
      throw new KnowledgeError(409, 'The WeKnora excerpt ID, status, or revision could not be verified.');
    }
    const stages = parseReceipt(await request(knowledgePath(id) + '/stages', { signal }), id);
    const bytes = await readLiveFile(id, signal);
    const [after, chunkAfter] = await Promise.all([liveDetail(kbId, id, signal), liveChunk(ref.chunkId, signal)]);
    if (sha256(bytes) !== source.sha256 || signature(detail) !== signature(after) ||
        chunkSignature(chunk) !== chunkSignature(chunkAfter) || stages.status !== 'completed') {
      throw new KnowledgeError(409, 'The WeKnora original, parsed content, or excerpt changed during verification. Select the version again.');
    }
    return { detail, chunk, bytes, stages, chunkSha256: sha256(chunkSignature(chunk)) };
  }

  return {
    origin: endpoint,
    canUpload: Boolean(writeKey),
    async listBases() {
      const data = await request('/knowledge-bases');
      if (!Array.isArray(data)) throw new KnowledgeError(502, 'The list of WeKnora document libraries could not be verified.');
      return data.filter(item => item?.type === 'document' && typeof item.name === 'string')
        .map(item => ({ id: validID(item.id), name: item.name, description: item.description }));
    },
    async listDocuments(kbId, page, keyword = '') {
      const params = new URLSearchParams({ page: String(page), page_size: '25', sort_by: 'file_name' });
      if (keyword) params.set('keyword', keyword);
      const result = await request(kbPath(kbId) + '/knowledge?' + params, { envelope: true });
      if (!Array.isArray(result.data) || result.page !== page || !Number.isSafeInteger(result.total) ||
          !Number.isSafeInteger(result.page_size) || result.page_size < 1 ||
          result.data.some(item => item?.knowledge_base_id !== kbId)) {
        throw new KnowledgeError(502, 'The WeKnora document versions or their library could not be verified.');
      }
      return {
        page, next: page * result.page_size < result.total,
        documents: result.data.filter(item => typeof item.file_name === 'string' && item.file_name).map(item => ({
          id: validID(item.id), name: item.file_name, updatedAt: item.updated_at,
          folder: item.folder_path, status: item.parse_status,
        })),
      };
    },
    async bind(project, settings, saveOriginal) {
      const kbId = validID(settings.kbId);
      const docs = settings.documentIds;
      if (!Array.isArray(docs) || !docs.length || docs.some((item) => !item) || new Set(docs).size !== docs.length) {
        throw new KnowledgeError(400, 'Select distinct authorized document IDs.');
      }
      docs.forEach(validID);
      let selectedVersions;
      if (settings.documentVersions !== undefined) {
        if (!Array.isArray(settings.documentVersions) || settings.documentVersions.length !== docs.length ||
            settings.documentVersions.some(item => !item || !docs.includes(item.id) || typeof item.updatedAt !== 'string' ||
              !Number.isFinite(Date.parse(item.updatedAt))) ||
            new Set(settings.documentVersions.map(item => item.id)).size !== docs.length) {
          throw new KnowledgeError(400, 'Refresh the list and select document versions that can be verified.');
        }
        selectedVersions = new Map(settings.documentVersions.map(item => [item.id, item.updatedAt]));
      }
      if (!modes.has(settings.mode) || !retentionPolicies.has(settings.retention) || settings.allowRetention !== true) {
        throw new KnowledgeError(400, 'Choose a search mode and confirm permission to keep and reopen the originals in this project.');
      }
      const kb = await request(kbPath(kbId));
      if (kb?.id !== kbId || kb.type !== 'document') throw new KnowledgeError(409, 'Choose an authorized document library.');
      if (settings.mode !== 'original' && ((settings.mode !== 'vector' && kb.capabilities?.keyword !== true) ||
          (settings.mode !== 'keyword' && kb.capabilities?.vector !== true))) {
        throw new KnowledgeError(409, 'This library does not report support for the selected search mode. Choose an enabled mode.');
      }
      const previous = project.snapshots.at(-1);
      const next = [];
      const titles = new Set();
      for (const id of docs) {
        const detail = await liveDetail(kbId, id);
        if (selectedVersions && selectedVersions.get(id) !== detail.updated_at) {
          throw new KnowledgeError(409, 'A selected document changed after the list was loaded. Open the document picker again and verify the new version.');
        }
        const bytes = await readLiveFile(id);
        const after = await liveDetail(kbId, id);
        if (signature(detail) !== signature(after) || bytes.length !== detail.file_size ||
            createHash('md5').update(bytes).digest('hex') !== detail.file_hash.toLowerCase()) {
          throw new KnowledgeError(409, 'The retrieved original does not match the WeKnora document version.');
        }
        const hash = sha256(bytes);
        const versionName = detail.file_name.normalize('NFC').toLowerCase();
        if (titles.has(versionName)) throw new KnowledgeError(409, 'Check each original with the same name and select the version that applies.');
        titles.add(versionName);
        const existing = project.snapshots.slice().reverse().flatMap(({ sources }) => sources).find(({ upstream }) =>
          upstream?.origin === endpoint && upstream.kbId === kbId && upstream.documentId === id);
        await saveOriginal(hash, bytes);
        const readingView = await pinReadingView(bytes, detail.file_name, saveOriginal);
        const samePdfView = !isPdfSource({ title: detail.file_name }) || existing?.viewSha256 === readingView.viewSha256;
        next.push({
          id: existing?.id ?? randomUUID(),
          version: !existing ? 1 : existing.version + Number(existing.sha256 !== hash || !isCurrentSourceReader(existing) || !samePdfView),
          title: detail.file_name, sha256: hash,
          ...readingView,
          upstream: {
            origin: endpoint, kbId, documentId: id, acquiredAt: stamp(), parseStatus: detail.parse_status,
            fileHash: detail.file_hash, updatedAt: detail.updated_at,
            tagIds: tagIDs(detail),
          },
        });
      }

      const connection = {
        origin: endpoint, kbId, mode: settings.mode, retention: settings.retention, allowedAt: stamp(),
        embeddingModelId: typeof kb.embedding_model_id === 'string' ? kb.embedding_model_id : null,
        capabilities: { keyword: kb.capabilities?.keyword === true, vector: kb.capabilities?.vector === true },
      };
      project.snapshots.push({
        id: randomUUID(), number: (previous?.number ?? 0) + 1, previousId: previous?.id ?? null,
        createdAt: stamp(), connection, sources: next,
      });
    },
    async search(root, snapshot, question, signal) {
      const { connection } = snapshot;
      if (connection.origin !== endpoint) throw new KnowledgeError(403, 'This knowledge version belongs to a different WeKnora instance.');
      const currentSources = snapshot.sources.filter(isCurrentSourceReader);
      const documentIds = currentSources.map((source) => source.upstream.documentId);
      const { mode, kbId } = connection;
      const at = stamp();
      if (!documentIds.length) return { sources: [], receipt: { provider: 'WeKnora', mode, at,
        candidateCount: 0, accepted: 0, rejected: 0, documentIds, kbId } };
      if (mode === 'original') {
        const sources = await findExcerpts(root, snapshot, question, async (source) => {
          try {
            await this.verifyOpen(source, { ...connection, retention: 'online' }, signal);
          } catch (error) {
            if ([401, 403].includes(error.upstreamStatus)) error.deniedDocumentId = source.upstream.documentId;
            throw error;
          }
          return readSourceView(root, source);
        });
        const verified = sources.filter((item) => verifiedMatch(item.text, item.title, question, mode)).map((item, index) => ({
          ...item, id: 'S' + (index + 1),
          evidence: item.evidence ?? { kind: 'verified-original', excerptSha256: sha256(item.text) },
          upstream: {
            origin: endpoint, kbId, retrievedAt: at, mode: 'original',
            documentId: snapshot.sources.find((source) => source.id === item.documentId).upstream.documentId,
          },
        }));
        return { sources: verified, receipt: { provider: 'WeKnora', mode, at, candidateCount: sources.length,
          rejected: sources.length - verified.length, accepted: verified.length, documentIds, kbId } };
      }
      const hits = await request(kbPath(kbId) + '/hybrid-search', {
        method: 'POST', signal, body: {
          query_text: question, knowledge_ids: documentIds, match_count: maxResults,
          skip_context_enrichment: true, disable_vector_match: mode === 'keyword',
          disable_keywords_match: mode === 'vector', vector_threshold: 0.35, keyword_threshold: 0,
        },
      });
      if (hits !== null && !Array.isArray(hits)) throw new KnowledgeError(502, 'The WeKnora search returned an unexpected format.');
      const results = [];
      let rejected = 0;
      for (const [index, hit] of (hits ?? []).slice(0, maxResults).entries()) {
        const source = currentSources.find((entry) => entry.upstream.documentId === hit?.knowledge_id);
        if (!source || hit.knowledge_base_id !== kbId || !identifier.test(hit.id ?? '')) {
          rejected++;
          continue;
        }
        let verified;
        try {
          const check = await checkedChunk(source, { chunkId: hit.id }, signal);
          if (hit.content !== check.chunk.content) {
            rejected++;
            continue;
          }
          const view = await readSourceView(root, source);
          const found = locate(view, check.chunk, check.bytes);
          if (found && verifiedMatch(found.text, source.title, question, mode)) {
            verified = {
              ...found, documentId: source.id, title: source.title, version: source.version, sha256: source.sha256,
              upstream: {
                origin: endpoint, kbId, documentId: source.upstream.documentId, retrievedAt: at,
                chunkId: check.chunk.id, contentRevision: check.chunk.content_revision,
                chunkSha256: check.chunkSha256, order: index + 1, parse: check.stages,
                score: Number.isFinite(hit.score) ? hit.score : null,
                matchType: Number.isInteger(hit.match_type) ? hit.match_type : null,
              },
            };
          }
        } catch (error) {
          if ([401, 403].includes(error.upstreamStatus)) error.deniedDocumentId = source.upstream.documentId;
          if (![404, 409].includes(error.status)) throw error;
        }
        if (verified && !results.some((item) => item.documentId === verified.documentId &&
            item.locator.startLine === verified.locator.startLine && item.locator.endLine === verified.locator.endLine)) {
          results.push({ ...verified, id: 'S' + (results.length + 1) });
        } else {
          rejected++;
        }
      }
      return { sources: results, receipt: { provider: 'WeKnora', mode, at, candidateCount: hits?.length ?? 0,
        accepted: results.length, rejected, documentIds, kbId, embeddingModelId: connection.embeddingModelId } };
    },
    async reverify(snapshot, excerpt, signal) {
      const source = snapshot.sources.find((item) => item.id === excerpt.documentId);
      if (!source || !excerpt.upstream || source.sha256 !== excerpt.sha256) {
        throw new KnowledgeError(409, 'This citation does not match the selected original version.');
      }
      if (snapshot.connection.mode === 'original' && excerpt.upstream.mode === 'original') {
        await this.verifyOpen(source, { ...snapshot.connection, retention: 'online' }, signal);
        return;
      }
      const current = await checkedChunk(source, excerpt.upstream, signal);
      if (current.chunkSha256 !== excerpt.upstream.chunkSha256 || current.stages.attempt !== excerpt.upstream.parse.attempt) {
        throw new KnowledgeError(409, 'The excerpt or parsing version changed after research. Retrieve the source again.');
      }
    },
    async verifyOpen(source, connection, signal, { liveOnly = false } = {}) {
      checkBinding(source);
      const id = source.upstream.documentId;
      try {
        await liveDetail(source.upstream.kbId, id, signal);
        // Check the download permission independently of metadata access.
        const bytes = await readLiveFile(id, signal);
        if (sha256(bytes) === source.sha256) return 'verified';
        if (liveOnly || connection.retention !== 'retained') {
          throw new KnowledgeError(409, 'The current original does not match this knowledge version.');
        }
        return 'retained';
      } catch (error) {
        if (!liveOnly && connection.retention === 'retained' && [0, 404].includes(error.upstreamStatus)) return 'retained';
        throw error;
      }
    },
    async upload(kbId, file, tagId) {
      const form = new FormData();
      form.append('file', new Blob([file.bytes]), file.name);
      if (tagId) form.append('tag_ids', validID(tagId));
      form.append('enable_multimodel', 'false');
      form.append('process_config', JSON.stringify({
        summary_enabled: false, graph_enabled: false, image_attrs_enabled: false, image_vector_enabled: false,
        question_generation_config: { enabled: false },
        vlm_config: { enabled: false }, asr_config: { enabled: false },
      }));
      const data = await request(kbPath(kbId) + '/knowledge/file', { method: 'POST', body: form, write: true });
      if (!data || data.knowledge_base_id !== kbId || !data.id) {
        throw new KnowledgeError(502, 'The upload result could not be verified. Check its status in WeKnora before trying again.');
      }
      return { documentId: validID(data.id), status: data.parse_status };
    },
    async progress(kbId, id) {
      const detail = await liveDetail(kbId, id);
      let parse = null;
      try {
        parse = parseReceipt(await request(knowledgePath(id) + '/stages'), id);
      } catch (error) {
        if (error.status !== 404 || !['pending', 'processing'].includes(detail.parse_status)) throw error;
      }
      return { documentId: id, title: detail.file_name, status: detail.parse_status, tagIds: tagIDs(detail), parse };
    },
  };
}
