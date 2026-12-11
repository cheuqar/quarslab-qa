import { extname } from 'node:path';
import { sourceLines, wordReaderVersion } from './index.mjs';
import { inline, readWord, readWorkbook } from './reader/office.mjs';
import { readPdf } from './reader/pdf.mjs';

const maxSourceBytes = 24 * 1024 * 1024;
const maxViewBytes = 16 * 1024 * 1024;

function newView(tool) {
  const lines = [];
  const locations = [];
  const limits = new Set();
  let size = 0;
  return {
    add(text, location) {
      size += Buffer.byteLength(text) + Buffer.byteLength(JSON.stringify(location)) + 6;
      if (lines.length >= 100000 || size > maxViewBytes) throw new Error('Reading view resource limit');
      lines.push(text);
      locations.push(location);
    },
    warn(message) { limits.add(message); },
    finish(version = '1') {
      if (!lines.length) limits.add('No text could be extracted for review.');
      return { lines, locations, tool, version, ...(tool === 'utf8-lines' ? {} : { presentationVersion: '2' }),
        ...(limits.size ? { limitations: [...limits] } : {}) };
    },
  };
}

function csvRecords(bytes) {
  const raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  if (raw.includes('\x00')) throw new Error('Invalid CSV encoding');
  const records = [];
  let cells = [];
  let line = 1;
  let recordStart = 1;
  let offset = 0;
  const field = /(?:"((?:[^"]|"")*)"|([^,"\r\n]*))(,|\r\n|\r|\n|$)/gyu;
  do {
    field.lastIndex = offset;
    const match = field.exec(raw);
    if (!match) throw new Error('Invalid CSV quoting');
    const [, quoted, unquoted, delimiter] = match;
    const value = quoted === undefined ? unquoted : quoted.replace(/""/gu, '"');
    line += (value.match(/\r\n|\n|\r/gu) ?? []).length;
    cells.push(value);
    if (cells.length > 16384) throw new Error('CSV column count is too large');
    offset = field.lastIndex;
    if (delimiter !== ',') {
      records.push({ cells, startLine: recordStart, endLine: line });
      if (records.length > 100000) throw new Error('CSV record count is too large');
      cells = [];
      recordStart = ++line;
    }
  } while (offset < raw.length || cells.length > 0);
  return records;
}

function readCsv(bytes, view) {
  const records = csvRecords(bytes);
  const headers = records[0].cells;
  const distinct = headers.map((header) => header.trim().normalize('NFC').toLowerCase());
  const validHeader = distinct.every(Boolean) && new Set(distinct).size === distinct.length;
  if (!validHeader) view.warn('The CSV header has blank or duplicate column names. Check the original.');
  records.forEach(({ cells, startLine, endLine }, index) => {
    const complete = cells.length === headers.length;
    if (index > 0 && !complete) view.warn('Some CSV records have a different number of columns from the header. Check the original.');
    const usable = index > 0 && validHeader && complete && cells.some((text) => text.trim());
    const text = usable ? cells.map((cell, column) => `${inline(headers[column])}: ${inline(cell)}`).join(' | ') :
      cells.map(inline).join(' | ');
    const loc = usable ? { kind: 'csv-row', row: index + 1, startLine, endLine,
      headerStartLine: records[0].startLine, headerEndLine: records[0].endLine,
      cells: cells.map((value, column) => ({ column: column + 1, header: headers[column], value })) } : null;
    view.add(text, loc);
  });
}

export async function readSourceDocument(bytes, title) {
  const format = typeof title === 'string' ? extname(title).toLowerCase() : '';
  const tool = {
    '.md': 'utf8-lines', '.markdown': 'utf8-lines', '.txt': 'utf8-lines',
    '.csv': 'csv-records', '.docx': 'ooxml-word', '.xlsx': 'ooxml-workbook', '.pdf': 'pdf-native',
  }[format];
  const version = tool === 'ooxml-word' ? wordReaderVersion : '1';
  if (!(bytes instanceof Uint8Array) || !bytes.byteLength || bytes.byteLength > maxSourceBytes || !tool) {
    const view = newView(tool ?? 'unavailable');
    view.warn('The file format is unsupported, or the file is empty or too large for the reader.');
    return view.finish(version);
  }
  const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  const view = newView(tool);
  try {
    if (tool === 'utf8-lines') {
      sourceLines(buffer).forEach((text, index) => view.add(text, { kind: 'text-line', line: index + 1 }));
    } else if (format === '.csv') {
      readCsv(buffer, view);
    } else if (format === '.docx') {
      readWord(buffer, view);
    } else if (format === '.xlsx') {
      readWorkbook(buffer, view);
    } else if (format === '.pdf') {
      return view.finish(await readPdf(buffer, view));
    }
    return view.finish(version);
  } catch {
    const refused = newView(tool);
    refused.warn('The file could not be read within the supported format, integrity, or size limits. Check the original.');
    return refused.finish(version);
  }
}
