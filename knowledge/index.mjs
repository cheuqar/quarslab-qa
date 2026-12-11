import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

export function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

const decodeText = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const isPlainText = (name) => /\.(?:txt|md|markdown)$/iu.test(name);
export const wordReaderVersion = '2';
export const isPdfSource = ({ title }) => /\.pdf$/iu.test(title);

export function isCurrentSourceReader(source) {
  return !/\.docx$/iu.test(source.title) ||
    (source.reader?.tool === 'ooxml-word' && source.reader.version === wordReaderVersion);
}

export function prepareDocuments(uploads) {
  if (!Array.isArray(uploads) || !uploads.length) {
    throw new Error('Select at least one source document.');
  }
  const names = new Set();
  return uploads.map(({ name, base64 } = {}) => {
    if (typeof name !== 'string' || name.length > 240 ||
        /[/\\\u0000-\u001f\u007f]/u.test(name) || !/\.(?:txt|md|markdown|csv|docx|xlsx|pdf)$/iu.test(name)) {
      throw new Error('Use a plain filename and a text, Markdown, CSV, Word, Excel, or PDF file.');
    }
    const title = name.normalize('NFC');
    const key = title.toLocaleLowerCase('en');
    if (names.has(key)) throw new Error('Each filename can appear only once per import.');
    names.add(key);
    if (typeof base64 !== 'string' || !base64.length) {
      throw new Error(`${title} has no readable content.`);
    }
    const bytes = Buffer.from(base64, 'base64');
    if (bytes.toString('base64') !== base64) throw new Error(`${title} was not uploaded in full.`);
    if (isPlainText(title)) {
      let content;
      try {
        content = decodeText.decode(bytes);
      } catch {
        throw new Error(`${title} must use UTF-8 encoding.`);
      }
      if (!content.trim() || content.includes('\u0000')) {
        throw new Error(`${title} contains no readable UTF-8 text.`);
      }
    }
    return { name: title, key, sha256: sha256(bytes), bytes };
  });
}

export async function publishDocuments(project, uploads, saveOriginal) {
  const documents = prepareDocuments(uploads);
  const previous = project.snapshots.at(-1);
  const previousLocal = project.snapshots.findLast((snapshot) => !snapshot.connection);
  const sources = previousLocal ? structuredClone(previousLocal.sources) : [];
  let changed = Boolean(previous?.connection);
  for (const document of documents) {
    const existing = sources.find((source) => source.key === document.key);
    if (existing?.sha256 === document.sha256 && isCurrentSourceReader(existing)) continue;
    await saveOriginal(document.sha256, document.bytes);
    const source = {
      id: existing?.id ?? randomUUID(),
      key: document.key,
      title: document.name,
      version: (existing?.version ?? 0) + 1,
      sha256: document.sha256,
      ...(isPlainText(document.name) ? {} : await pinReadingView(document.bytes, document.name, saveOriginal)),
    };
    if (existing) sources[sources.indexOf(existing)] = source;
    else sources.push(source);
    changed = true;
  }
  if (!changed) return false;
  project.snapshots.push({
    id: randomUUID(),
    number: (previous?.number ?? 0) + 1,
    previousId: previous?.id ?? null,
    createdAt: new Date().toISOString(),
    sources,
  });
  return true;
}

export async function readOriginal(root, source) {
  const bytes = await readFile(join(root, 'originals', source.sha256));
  if (sha256(bytes) !== source.sha256) throw new Error('The original file failed its integrity check.');
  return bytes;
}

export function sourceLines(bytes) {
  return decodeText.decode(bytes).replace(/^\uFEFF/u, '').split(/\r\n|\n|\r/u);
}

async function readerFor(bytes, title) {
  if (isPlainText(title)) return { lines: sourceLines(bytes), tool: 'utf8-lines', version: '1' };
  const { readSourceDocument } = await import('./readers.mjs');
  return readSourceDocument(bytes, title);
}

export async function pinReadingView(bytes, title, save) {
  const view = await readerFor(bytes, title);
  const encoded = Buffer.from(JSON.stringify(view));
  const viewSha256 = sha256(encoded);
  await save(viewSha256, encoded);
  return {
    viewSha256,
    availability: view.lines.some((line, i) => line.trim() && (!view.locations || view.locations[i])) ?
      'readable' : 'original-only',
    reader: { tool: view.tool, version: view.version,
      ...(view.presentationVersion ? { presentationVersion: view.presentationVersion } : {}),
      limitations: view.limitations ?? [] },
  };
}

export async function readSourceView(root, source) {
  const bytes = await readOriginal(root, source);
  const view = source.viewSha256 ? JSON.parse(await readOriginal(root, { sha256: source.viewSha256 })) :
    await readerFor(bytes, source.title);
  return { ...view, bytes };
}

const segmenter = new Intl.Segmenter(undefined, { granularity: 'word' });
const commonWords = new Set(
  'a an and are at be can did do for from how i if in is it of on or should so that the then this to we what when where which who will with would you'.split(' '),
);

function terms(text) {
  return [...new Set(Array.from(segmenter.segment(text.normalize('NFKC').toLowerCase()))
    .filter(({ isWordLike, segment }) => isWordLike && !commonWords.has(segment))
    .map(({ segment }) => segment.replace(/(?<=\d),(?=\d)/gu, '')))].filter(Boolean);
}

export function containsSearchTerms(text, question) {
  const query = new Set(terms(question));
  return terms(text).some((term) => query.has(term));
}

export async function findExcerpts(root, snapshot, question, load = (source) => readSourceView(root, source)) {
  const query = terms(question);
  const ranked = [];
  const excerptLimit = 3500;
  for (const source of snapshot.sources) {
    if (!isCurrentSourceReader(source)) continue;
    const { lines, locations } = await load(source);
    const titleMatches = terms(source.title).filter((word) => query.includes(word)).length;
    const firstContent = lines.findIndex((line) => line.trim());
    const shortDocument = !locations && lines.join('\n').length <= excerptLimit;
    for (const [index, line] of lines.entries()) {
      if (!line.trim() || line.length > excerptLimit || (locations && !locations[index])) continue;
      const words = terms(line);
      const score = query.filter((word) => words.includes(word)).length;
      if (!score && !(titleMatches && index === firstContent)) continue;
      ranked.push({ source, lines, locations, index, shortDocument, score: score + titleMatches * 0.3 });
    }
  }
  const results = [];
  const repeats = new Map();
  const bareIdentifier = /^[A-Z][A-Z0-9_-]{5,}$/u.test(question);
  const identity = (source, line) => bareIdentifier ? source.id : line;
  for (const { source, lines, index, locations } of ranked) {
    if (!locations) continue;
    const key = identity(source, lines[index]);
    repeats.set(key, (repeats.get(key) ?? 0) + 1);
  }
  ranked.sort((a, b) => b.score - a.score);
  for (const { source, lines, locations, index, shortDocument } of ranked) {
    if (locations && repeats.get(identity(source, lines[index])) !== 1) continue;
    if (results.some((entry) => entry.documentId === source.id &&
        entry.locator.startLine <= index + 1 && entry.locator.endLine >= index + 1)) continue;
    // A matched short source fits in one excerpt with its complete paragraph context and original line numbers.
    let start = shortDocument ? 0 : Math.max(0, index - 2);
    let end = shortDocument ? lines.length : Math.min(lines.length, index + 3);
    if (locations || lines.slice(start, end).join('\n').length > excerptLimit) {
      start = index;
      end = index + 1;
    }
    results.push({
      id: `S${results.length + 1}`,
      documentId: source.id,
      version: source.version,
      title: source.title,
      locator: { startLine: start + 1, endLine: end },
      text: lines.slice(start, end).join('\n'),
      sha256: source.sha256,
      ...(locations ? {
        evidence: { kind: 'verified-reading-view', locations: locations.slice(start, end),
          excerptSha256: sha256(lines.slice(start, end).join('\n')) },
      } : {}),
    });
    if (results.length === 12) break;
  }
  return results;
}
