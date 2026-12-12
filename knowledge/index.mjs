import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

export function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

const decodeText = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const isPlainText = (name) => /\.(?:txt|md|markdown)$/iu.test(name);
export const testerNoteMarker = '<!-- quarslab-qa/tester-note/1 -->';
export const testerNoteWarning = 'This is an exported tester note. Open Project memory to review guidance. Import a business source here.';
export const isTesterNote = bytes => bytes.subarray(0, 1024).toString('utf8').includes(testerNoteMarker);
export const officeReaders = {
  '.docx': { tool: 'ooxml-word', version: '3' },
  '.xlsx': { tool: 'ooxml-workbook', version: '2' },
};
export const isPdfSource = ({ title }) => /\.pdf$/iu.test(title);

export function isCurrentSourceReader(source) {
  if (isPdfSource(source) && /^(?:1|2)\/poppler-/u.test(source.reader?.version ?? '')) return false;
  const extension = /\.(?:docx|xlsx)$/iu.exec(source.title)?.[0].toLowerCase();
  const reader = officeReaders[extension];
  return !reader || (source.reader?.tool === reader.tool && source.reader.version === reader.version);
}

export const canConfirmPdfRows = (source) => isPdfSource(source) && source.reader?.tool === 'pdf-native' &&
  /^3\/poppler-/u.test(source.reader.version);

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
    if (isTesterNote(bytes)) throw new Error(testerNoteWarning);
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
    const sameOriginal = existing?.sha256 === document.sha256;
    const refreshPdf = isPdfSource({ title: document.name });
    if (sameOriginal && !refreshPdf && isCurrentSourceReader(existing)) continue;
    await saveOriginal(document.sha256, document.bytes);
    const readingView = isPlainText(document.name) ? {} : await pinReadingView(document.bytes, document.name, saveOriginal);
    if (sameOriginal && refreshPdf && (existing.baseViewSha256 ?? existing.viewSha256) === readingView.viewSha256) continue;
    const source = {
      id: existing?.id ?? randomUUID(),
      key: document.key,
      title: document.name,
      version: (existing?.version ?? 0) + 1,
      sha256: document.sha256,
      ...readingView,
    };
    if (existing) sources[sources.indexOf(existing)] = source;
    else sources.push(source);
    changed = true;
  }
  if (!changed) return false;
  addSnapshot(project, sources);
  return true;
}

function addSnapshot(project, sources) {
  const previous = project.snapshots.at(-1);
  project.snapshots.push({
    id: randomUUID(),
    number: (previous?.number ?? 0) + 1,
    previousId: previous?.id ?? null,
    createdAt: new Date().toISOString(),
    sources,
  });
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
  return pinView(await readerFor(bytes, title), save);
}

async function pinView(view, save) {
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

export function pdfRowChoice(source, point, row) {
  const id = sha256(JSON.stringify([source.id, source.sha256, point, row]));
  return { id, ...row };
}

export async function pinConfirmedPdfRow(project, source, { point, choice, view }, save) {
  if (view.locations.some((location) => location?.associationId === choice.id)) return false;
  const { label, value } = choice;
  const [left, right] = [label.box, value.box];
  const location = {
    kind: 'pdf-confirmed-row', ...point,
    box: [left[0], Math.min(left[1], right[1]), right[2], Math.max(left[3], right[3])],
    lineRegions: [left, right], label, value, associationId: choice.id, confirmedAt: new Date().toISOString(),
  };
  const derived = { ...view, lines: [...view.lines, `${label.text}: ${value.text}`], locations: [...view.locations, location] };
  if (derived.lines.length > 100000 || Buffer.byteLength(JSON.stringify(derived)) > 16 * 1024 * 1024) {
    throw new Error('This reading view has reached its size limit.');
  }
  const readingView = await pinView(derived, save);
  const sources = project.snapshots.at(-1).sources.map((entry) => entry.id === source.id ? {
    ...source, ...readingView, baseViewSha256: source.baseViewSha256 ?? source.viewSha256, version: source.version + 1,
  } : entry);
  addSnapshot(project, sources);
  return true;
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

// Keep the model-facing page size unchanged. More results require a separate, explicit request.
export const researchPageSize = 12;
const excerptLength = 3500;
const aliases = [
  ['limit', 'limits', 'maximum', 'cap', 'threshold', '上限', '限額'],
  ['exception', 'exceptions', 'exemption', 'exempt', 'except', 'unless', '例外', '豁免'],
  ['recipient', 'payee', '收款人'], ['approve', 'approval', 'approved', '批准', '審批'],
  ['mandatory', 'required', 'require', 'requires', '必須', '必填'],
  ['refund', 'refunds', '退款'], ['fee', 'fees', '費用'],
];
const equivalent = new Map(aliases.flatMap(group => group.map(word => [word, group])));
const exception = /\b(?:except(?:ion|ions)?|unless|exempt(?:ion|ions)?|however|overrid(?:e|es)|does not apply|notwithstanding|waived?)\b|例外|除非|豁免|不適用/iu;

function relevance(question) {
  const query = terms(question);
  const weights = new Map();
  for (const term of query) {
    for (const alias of equivalent.get(term) ?? []) if (!weights.has(alias)) weights.set(alias, 0.65);
    weights.set(term, 1);
  }
  return text => {
    const matched = new Map();
    for (const word of terms(text)) {
      const weight = weights.get(word);
      if (!weight) continue;
      const key = equivalent.get(word)?.[0] ?? word;
      matched.set(key, Math.max(matched.get(key) ?? 0, weight));
    }
    return [...matched.values()].reduce((sum, value) => sum + value, 0);
  };
}

// A long line stays one original line. Columns are one-based, inclusive UTF-16 positions.
export function excerptText(lines, { startLine, endLine, startColumn, endColumn }) {
  if (!Number.isSafeInteger(startLine) || !Number.isSafeInteger(endLine) ||
      startLine < 1 || endLine < startLine || endLine > lines.length) return;
  if (startColumn === undefined && endColumn === undefined) return lines.slice(startLine - 1, endLine).join('\n');
  if (startLine !== endLine || !Number.isSafeInteger(startColumn) || !Number.isSafeInteger(endColumn) ||
      startColumn < 1 || endColumn < startColumn || endColumn > lines[startLine - 1].length) return;
  return lines[startLine - 1].slice(startColumn - 1, endColumn);
}

function* windows(line) {
  if (line.length <= excerptLength) {
    yield { text: line };
    return;
  }
  // Overlap protects a word or short condition that crosses a cut. Never split a surrogate pair.
  const edge = i => /[\uDC00-\uDFFF]/u.test(line[i]) ? i - 1 : i;
  for (let from = 0; from < line.length;) {
    const end = edge(Math.min(line.length, from + excerptLength));
    yield { text: line.slice(from, end), columns: { startColumn: from + 1, endColumn: end } };
    if (end === line.length) break;
    from = edge(end - 240);
  }
}

function candidateRanges(source, view, score, identifier, coverage) {
  const { lines, locations } = view;
  const title = score(source.title);
  const first = lines.findIndex((line, i) => line.trim() && (!locations || locations[i]));
  const short = !locations && lines.length <= excerptLength && lines.join('\n').length <= excerptLength;
  const matches = [];
  const nearby = [];
  let sectionScore = 0;
  for (const [index, line] of lines.entries()) {
    if (!line.trim()) continue;
    if (locations && !locations[index]) {
      // The CSV header is included in each verified row, never a separate rule.
      if (!(index === 0 && view.tool === 'csv-records')) coverage.excludedLines++;
      continue;
    }
    coverage.searchableLines++;
    const heading = !locations && /^\s*#{1,6}\s/u.test(line);
    if (heading) sectionScore = score(line);
    for (const { text, columns } of windows(line)) {
      if (!text.trim()) continue;
      const direct = identifier ? Number(text.includes(identifier)) : score(text);
      const isException = !identifier && exception.test(text);
      const candidate = { index, columns, score: direct + title * 0.3 };
      if (direct || !identifier && title && index === first && (!columns || columns.startColumn === 1)) {
        if (isException) candidate.score += 1;
        matches.push(candidate);
      } else if (isException || sectionScore && !heading) {
        // A heading or nearby match helps discovery. The evidence remains the exact local passage.
        nearby.push({ ...candidate, sectionScore, isException });
      }
    }
  }
  if (identifier && locations && matches.length > 1) {
    coverage.ambiguous = matches.length;
    coverage.reason = 'This identifier occurs in several locations. Add the row, region or another distinguishing term.';
    return [];
  }
  if (!matches.length) return [];
  if (short) return [{ source, view, start: 0, end: lines.length, score: Math.max(...matches.map(row => row.score)) }];
  const directMatches = new Map(matches.map(({ index, score }) => [index, score]));
  for (const row of nearby) {
    let localScore = 0;
    if (row.isException) {
      for (let i = row.index - 8; i <= row.index + 8; i++) localScore = Math.max(localScore, directMatches.get(i) ?? 0);
    }
    if (localScore || row.sectionScore) {
      row.score = Math.max(localScore, row.sectionScore) * (row.isException ? 0.95 : 0.5);
      matches.push(row);
    }
  }
  const taken = new Set();
  const ranges = [];
  for (const { index, columns, score } of matches.sort((a, b) => b.score - a.score)) {
    if (taken.has(index)) continue;
    let start = index;
    let end = index + 1;
    if (!locations && !columns) {
      start = Math.max(0, index - 2);
      end = Math.min(lines.length, index + 3);
      if (lines.slice(start, end).reduce((size, line) => size + line.length + 1, -1) > excerptLength) {
        start = index;
        end = index + 1;
      }
    }
    if (!columns) for (let i = start; i < end; i++) taken.add(i);
    ranges.push({ source, view, start, end, columns, score });
  }
  return ranges;
}

export async function searchExcerpts(root, snapshot, question, { offset = 0, load = source => readSourceView(root, source) } = {}) {
  const score = relevance(question);
  const identifier = /^[A-Z][A-Z0-9_-]{5,}$/u.test(question.trim()) ? question.trim() : null;
  const documents = [];
  const ranked = [];
  for (const source of snapshot.sources) {
    const info = { documentId: source.id, title: source.title, searchableLines: 0, excludedLines: 0, matches: 0, selected: 0 };
    documents.push(info);
    if (!isCurrentSourceReader(source)) {
      info.status = 'excluded';
      info.reason = 'Update this reading copy before using it in a new case.';
      continue;
    }
    const view = await load(source);
    info.limitations = view.limitations ?? [];
    const matches = candidateRanges(source, view, score, identifier, info);
    info.matches = matches.length;
    info.status = info.ambiguous ? 'ambiguous' : !info.searchableLines ? 'excluded' :
      info.excludedLines || info.limitations.length ? 'partial' : 'searchable';
    if (!info.searchableLines) info.reason = 'No text with a verified location. Check the original or provide a readable copy.';
    matches.forEach((match, rank) => ranked.push({ ...match, rank, info }));
  }
  // Keep a strong hit from a competing source visible even when one document repeats the same term.
  ranked.sort((a, b) => Number(!b.rank) - Number(!a.rank) || b.score - a.score || a.rank - b.rank);
  const sources = ranked.slice(offset, offset + researchPageSize).map(({ source, view, start, end, columns, info }, index) => {
    info.selected++;
    const locator = { startLine: start + 1, endLine: end, ...columns };
    const text = excerptText(view.lines, locator);
    return {
      id: 'S' + (index + 1), documentId: source.id, version: source.version, title: source.title,
      locator, text, sha256: source.sha256,
      ...(source.git ? { git: source.git } : {}),
      ...(view.locations || columns ? {
        evidence: { kind: view.locations ? 'verified-reading-view' : 'verified-original',
          ...(view.locations ? { locations: view.locations.slice(start, end) } : {}), excerptSha256: sha256(text) },
      } : {}),
    };
  });
  const next = offset + sources.length;
  return { sources, coverage: { offset, total: ranked.length, selected: sources.length,
    ...(next < ranked.length ? { nextOffset: next } : {}), documents } };
}

export async function findExcerpts(root, snapshot, question, load) {
  return (await searchExcerpts(root, snapshot, question, { load })).sources;
}
