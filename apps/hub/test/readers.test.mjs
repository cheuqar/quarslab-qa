import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { crc32, deflateRawSync, deflateSync } from 'node:zlib';
import { readSourceDocument } from '../../../knowledge/readers.mjs';
import { readPdfRowPage, validPdfPreview, windowsPreviewFontFiles } from '../../../knowledge/reader/pdf.mjs';
import { findExcerpts, pdfRowChoice, pinReadingView, publishDocuments, readSourceView, sha256, sourceLines } from '../../../knowledge/index.mjs';
import { createHub } from '../server.mjs';

const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const spreadsheet = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const packageRel = 'http://schemas.openxmlformats.org/package/2006/relationships';
const rels = (...children) => `<Relationships xmlns="${packageRel}">${children.join('')}</Relationships>`;
const link = (id, type, part) => `<Relationship Id="${id}" Type="${rel}/${type}" Target="${part}"/>`;

// Store ZIP headers with independent CRCs and actual compressed payloads so the reader exercises both.
function packageBytes(contents) {
  const localParts = [];
  const directoryParts = [];
  let offset = 0;
  for (const [name, xml] of contents) {
    const filename = Buffer.from(name);
    const data = Buffer.from(xml);
    const compressed = deflateRawSync(data);
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(filename.length, 26);
    const directory = Buffer.alloc(46);
    directory.writeUInt32LE(0x02014b50);
    directory.writeUInt16LE(20, 4);
    directory.writeUInt16LE(20, 6);
    directory.writeUInt16LE(8, 10);
    directory.writeUInt32LE(crc, 16);
    directory.writeUInt32LE(compressed.length, 20);
    directory.writeUInt32LE(data.length, 24);
    directory.writeUInt16LE(filename.length, 28);
    directory.writeUInt32LE(offset, 42);
    localParts.push(local, filename, compressed);
    directoryParts.push(directory, filename);
    offset += local.length + filename.length + compressed.length;
  }
  const directory = Buffer.concat(directoryParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(contents.length, 8);
  end.writeUInt16LE(contents.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, directory, end]);
}

const types = (part, format) => ['[Content_Types].xml',
  `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/${part}" ContentType="application/vnd.openxmlformats-officedocument.${format}.main+xml"/></Types>`];
const wordTypes = types('word/document.xml', 'wordprocessingml.document');
const sheetTypes = types('xl/workbook.xml', 'spreadsheetml.sheet');

function document(body, extra = [], preamble = '<?xml version="1.0" encoding="UTF-8"?>') {
  return packageBytes([
    wordTypes, ['_rels/.rels', rels(link('main', 'officeDocument', 'word/document.xml'))],
    ['word/document.xml', `${preamble}<w:document xmlns:w="${word}"><w:body>${body}</w:body></w:document>`],
    ...extra,
  ]);
}

const paragraph = (value) => `<w:p><w:r><w:t>${value}</w:t></w:r></w:p>`;
function row(values) {
  return '<w:tr>' + values.map((value) => `<w:tc>${paragraph(value)}</w:tc>`).join('') + '</w:tr>';
}

function workbook(mainSheet, contentTypes = sheetTypes, target = 'xl/workbook.xml', { styles = '', sheetSuffix = '' } = {}) {
  // The synthetic Chinese sheet name is preserved in citation coordinates.
  const main = `<workbook xmlns="${spreadsheet}" xmlns:r="${rel}"><sheets><sheet name="\u898f\u5247" sheetId="1" r:id="main"/></sheets></workbook>`;
  return packageBytes([
    contentTypes, ['_rels/.rels', rels(link('book', 'officeDocument', target))], ['xl/workbook.xml', main],
    ['xl/_rels/workbook.xml.rels', rels(link('main', 'worksheet', 'worksheets/sheet1.xml'), link('strings', 'sharedStrings', 'sharedStrings.xml'),
      styles ? link('styles', 'styles', 'styles.xml') : '')],
    ['xl/sharedStrings.xml', `<sst xmlns="${spreadsheet}"><si><t>Role</t></si></sst>`],
    ['xl/worksheets/sheet1.xml', `<worksheet xmlns="${spreadsheet}"><sheetData>${mainSheet}</sheetData>${sheetSuffix}</worksheet>`],
    ...(styles ? [['xl/styles.xml', styles]] : []),
  ]);
}

const value = (ref, content) => `<c r="${ref}" t="inlineStr"><is><t>${content}</t></is></c>`;
const native = (view, token) => view.locations[view.lines.findIndex((line) => line.includes(token))];
const appearance = (view, token) => view.lines.filter((line) => line.includes(token));

test('MD/TXT reading uses the same BOM and CRLF treatment and preserves blank lines', async () => {
  // Leading BOMs are stripped once; inline BOMs and non-Latin text are retained.
  const bytes = Buffer.from('\uFEFF\u898f\u5247\r\n\r\nFixture\n\uFEFF\u4fdd\u7559\rEnd\n');
  const view = await readSourceDocument(bytes, 'Rules.markdown');
  assert.deepEqual(view.lines, sourceLines(bytes));
  assert.equal(view.lines[3], '\uFEFF\u4fdd\u7559');
  assert.equal(view.locations.at(-1).line, 6);
  assert.deepEqual(await readSourceDocument(bytes, 'Rules.txt'), view);
});

test('CSV binds the header to the physical record and keeps quoted commas, quotes and newlines', async () => {
  const bytes = Buffer.from('\uFEFFRole,Compare,Value,Note\r\nGeneral,≥,300,"Only if ""approved"",\r\nand never overseas."\r\nTraining,>,300,"Practice only"\r\n');
  const view = await readSourceDocument(bytes, 'limits.csv');
  assert.equal(view.lines.length, 3);
  assert.equal(view.locations[0], null);
  assert.deepEqual(view.locations[1], { kind: 'csv-row', row: 2, startLine: 2, endLine: 3, headerStartLine: 1, headerEndLine: 1,
    cells: [{ column: 1, header: 'Role', value: 'General' }, { column: 2, header: 'Compare', value: '≥' },
      { column: 3, header: 'Value', value: '300' }, { column: 4, header: 'Note', value: 'Only if "approved",\r\nand never overseas.' }] });
  assert.match(view.lines[1], /Role: General.*Compare: ≥.*Value: 300.*never overseas/u);
  assert.match(view.lines[2], /Role: Training.*Compare: >/u);
});

test('CSV refuses malformed quoting, ragged records and ambiguous column headers', async () => {
  const invalid = await readSourceDocument(Buffer.from('Role,Limit\n"unclosed,3'), 'limits.csv');
  assert.deepEqual(invalid.lines, []);
  assert.ok(invalid.limitations.length);
  const ragged = await readSourceDocument(Buffer.from('Role,Limit\nNight\nMorning,3'), 'limits.csv');
  assert.equal(ragged.locations[1], null);
  assert.equal(ragged.locations[2].kind, 'csv-row');
  const duplicate = await readSourceDocument(Buffer.from('Role,role\nNight,3'), 'limits.csv');
  assert.deepEqual(duplicate.locations, [null, null]);
});

// Keep a synthetic Chinese permission value in a Word table to exercise verbatim citation.
test('Word paragraph and row locators preserve document order and role/limit/exception associations', async () => {
  const bytes = document(paragraph('Never attach without approval.') +
    '<w:tbl>' + row(['Role', 'Limit', 'Permission']) + row(['Outreach', '&gt; 40', '\u4e0d\u5f97\u5916\u767c']) +
    '</w:tbl>' + paragraph('Record the approval ID.'));
  const view = await readSourceDocument(bytes, 'rules.docx');
  assert.match(view.lines[2], /Role: Outreach.*Limit: > 40.*Permission: \u4e0d\u5f97\u5916\u767c/u);
  assert.equal(native(view, 'Never attach').paragraph, 1);
  assert.equal(native(view, '\u4e0d\u5f97\u5916\u767c').table, 1);
  assert.equal(native(view, '\u4e0d\u5f97\u5916\u767c').row, 2);
  assert.equal(native(view, 'approval ID').paragraph, 2);
  assert.equal(native(view, '\u4e0d\u5f97\u5916\u767c').cells[2].headerCells[0].columnStart, 3);
});

test('Word holds tracked changes and rejects DTDs, duplicate entries, mismatched namespace and corrupted archives', async () => {
  const revision = await readSourceDocument(document(
    '<w:p><w:ins><w:r><w:t>New policy</w:t></w:r></w:ins></w:p>' + paragraph('Original paragraph.')
  ), 'rules.docx');
  assert.equal(native(revision, 'New policy'), null);
  assert.ok(native(revision, 'Original paragraph.'));
  const bytes = document(paragraph('Should not be read.'));
  const damaged = Buffer.from(bytes);
  const firstCentral = damaged.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  const nextCentral = damaged.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]), firstCentral + 4);
  damaged.writeUInt32LE(0, nextCentral + 16);
  for (const invalid of [
    document(paragraph('&outside;'), [], '<!DOCTYPE x [<!ENTITY outside SYSTEM "file:///etc/passwd">]>'),
    document(paragraph('Duplicate'), [['word/document.xml', '<fake/>']]),
    packageBytes([wordTypes, ['_rels/.rels', rels(link('main', 'officeDocument', 'word/document.xml'))],
      ['word/document.xml', '<document><body><p><t>Falsely sourced</t></p></body></document>']]),
    damaged,
    bytes.subarray(0, bytes.length - 7),
  ]) {
    const view = await readSourceDocument(invalid, 'rules.docx');
    assert.deepEqual(view.lines, []);
    assert.ok(view.limitations.length);
  }
});

test('Excel proves exact cells and holds both absent and stored formula caches without recalculating', async () => {
  const bytes = workbook(
    '<row r="1"><c r="A1" t="s"><v>0</v></c>' + value('B1', 'Threshold (HKD)') + value('C1', 'Exception') + '</row>' +
    '<row r="2">' + value('A2', 'General') + '<c r="B2"><v>300</v></c>' + value('C2', 'Cannot delegate') + '</row>' +
    '<row r="3">' + value('A3', 'Calculation sample') + '<c r="B3"><f>B2*2</f><v/></c>' + value('C3', 'General roles only') + '</row>' +
    '<row r="4">' + value('A4', 'Saved cache sample') + '<c r="B4"><f>B2*2</f><v>17</v></c>' + value('C4', 'Saved and recalculated values may differ') + '</row>' +
    '<row r="5" hidden="1">' + value('A5', 'Hidden role') + '<c r="B5"><v>9</v></c>' + value('C5', 'Hidden') + '</row>'
  );
  const view = await readSourceDocument(bytes, 'rules.xlsx');
  const verified = native(view, 'Cannot delegate');
  assert.equal(verified.sheet, '\u898f\u5247');
  assert.equal(verified.cells[1].cell, 'B2');
  assert.equal(verified.cells[1].value, '300');
  assert.deepEqual(verified.cells[1].headerCells, [{ cell: 'B1', value: 'Threshold (HKD)' }]);
  assert.match(appearance(view, 'Calculation sample')[0], /=B2\*2 \[no cached value\]/u);
  assert.match(appearance(view, 'Saved cache sample')[0], /=B2\*2 \[saved cached value: 17\]/u);
  assert.equal(native(view, 'Calculation sample'), null);
  assert.equal(native(view, 'Saved cache sample'), null);
  assert.equal(native(view, 'Hidden role'), null);
  assert.deepEqual(await readSourceDocument(bytes, 'rules.xlsx'), view);
});

const workbookType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml';
const defaultWorkbookType = `<Default Extension="XML" ContentType="${workbookType}"/>`;
const fixtureRows = '<row r="1">' + value('A1', 'Category') + value('B1', 'Limit') + '</row>' +
  '<row r="2">' + value('A2', 'Routine') + value('B2', 'Seven permits') + '</row>';

function workbookWithTypes(declarations, target = '/xl/workbook.xml') {
  const manifest = ['[Content_Types].xml',
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">${declarations}</Types>`];
  return workbook(fixtureRows, manifest, target);
}

test('Excel resolves the root part media type from an extension default or a higher-priority override', async () => {
  const worksheetType = '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>';
  const override = `<Override PartName="/XL/WORKBOOK.XML" ContentType="${workbookType}"/>`;
  for (const declarations of [defaultWorkbookType + worksheetType,
    '<Default Extension="xml" ContentType="application/xml"/>' + override + worksheetType]) {
    const view = await readSourceDocument(workbookWithTypes(declarations), 'rules.xlsx');
    const location = native(view, 'Seven permits');
    assert.equal(location?.row, 2);
    assert.equal(location.part, 'xl/worksheets/sheet1.xml');
    assert.equal(location.cells[1].cell, 'B2');
    assert.deepEqual(location.cells[1].headerCells, [{ cell: 'B1', value: 'Limit' }]);
  }
});

test('Excel rejects conflicting, duplicate and unsafe root media declarations', async () => {
  const override = `<Override PartName="/xl/workbook.xml" ContentType="${workbookType}"/>`;
  const conflictingOverride = '<Override PartName="/XL/WORKBOOK.XML" ContentType="application/xml"/>';
  const invalid = [
    workbookWithTypes(defaultWorkbookType + conflictingOverride),
    workbookWithTypes(defaultWorkbookType + defaultWorkbookType.replace('XML', 'xml') + override),
    workbookWithTypes(override + conflictingOverride),
    workbookWithTypes(override, '/../../xl/workbook.xml'),
  ];
  for (const bytes of invalid) {
    const view = await readSourceDocument(bytes, 'rules.xlsx');
    assert.deepEqual(view.lines, []);
    assert.match(view.limitations[0], /could not be read/u);
  }
});

test('Excel re-imports the same original with a new reader and preserves the prior pinned view', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'qa-xlsx-reader-version-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const originals = join(directory, 'originals');
  await mkdir(originals);
  const save = (digest, content) => writeFile(join(originals, digest), content);
  const title = 'Rules.xlsx';
  const bytes = workbookWithTypes(defaultWorkbookType);
  const originalDigest = sha256(bytes);
  const preservedView = { tool: 'ooxml-workbook', version: '1', lines: [], locations: [],
    limitations: ['The original needs review.'] };
  const encoded = Buffer.from(JSON.stringify(preservedView));
  const previous = { id: 'original', key: title.toLowerCase(), title, version: 1, sha256: originalDigest,
    reader: { tool: preservedView.tool, version: preservedView.version }, viewSha256: sha256(encoded) };
  await save(originalDigest, bytes);
  await save(previous.viewSha256, encoded);
  const project = { snapshots: [{ id: 'first', number: 1, sources: [previous] }] };
  const upload = [{ name: title, base64: bytes.toString('base64') }];

  assert.equal(await publishDocuments(project, upload, save), true);
  const current = project.snapshots[1];
  const source = current.sources[0];
  assert.equal(current.previousId, 'first');
  assert.equal(source.id, previous.id);
  assert.equal(source.sha256, originalDigest);
  assert.equal(source.version, 2);
  assert.equal(source.reader.version, '2');
  assert.notEqual(source.viewSha256, previous.viewSha256);
  assert.deepEqual(await readSourceView(directory, previous), { ...preservedView, bytes });
  assert.deepEqual(await findExcerpts(directory, project.snapshots[0], 'Seven'), []);
  assert.match((await findExcerpts(directory, current, 'Seven'))[0].text, /B2 Limit: Seven permits/u);
  assert.equal(await publishDocuments(project, upload, save), false);
});

test('Excel keeps supported sparse column headings and does not promote first data rows', async () => {
  const styles = `<styleSheet xmlns="${spreadsheet}"><fonts><font/><font><b/></font></fonts>` +
    '<fills><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="solid"/></fill></fills>' +
    '<cellXfs><xf fontId="0" fillId="0" applyFont="1"/>' +
    '<xf fontId="1" fillId="1" applyFont="1" applyFill="1"/>' +
    '<xf fontId="1" fillId="0" applyFont="1"/></cellXfs></styleSheet>';
  const styled = (address, text, style) => value(address, text).replace(' t=', ` s="${style}" t=`);
  const rows = '<row r="2">' + value('B2', 'Routine') + value('C2', 'Seven permits') + '</row>' +
    '<row r="3">' + value('B3', 'Escalation') + value('C3', 'Five permits') + '</row>';
  const read = (firstRow, sheetSuffix) => readSourceDocument(workbook(
    '<row r="1">' + value('A1', 'Marker') + firstRow + '</row>' + rows,
    sheetTypes, undefined, { styles, sheetSuffix }), 'Rules.xlsx');

  const view = await read(styled('B1', 'Category', 1) + styled('C1', 'Limit', 1));
  for (const [index, token] of ['Seven permits', 'Five permits'].entries()) {
    const location = native(view, token);
    assert.equal(location?.row, index + 2);
    assert.deepEqual(location.cells[1].headerCells, [{ cell: 'C1', value: 'Limit' }]);
  }

  for (const [uncertain, merge] of [
    [styled('B1', 'Total', 2) + styled('C1', 'Figures', 2)],
    [styled('B1', 'Category', 1) + value('C1', 'Limit')],
    [styled('B1', 'Section title', 1), '<mergeCells><mergeCell ref="B1:C1"/></mergeCells>'],
  ]) {
    const ambiguous = await read(uncertain, merge);
    assert.match(appearance(ambiguous, 'Seven permits')[0], /C2: Seven permits/u);
    assert.match(appearance(ambiguous, 'Five permits')[0], /C3: Five permits/u);
    assert.equal(native(ambiguous, 'Seven permits'), null);
    assert.equal(native(ambiguous, 'Five permits'), null);
  }
});

function pdf(pages) {
  const catalog = ['<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${pages.map((_, i) => 4 + 2 * i + ' 0 R').join(' ')}] /Count ${pages.length} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  for (const [i, { content, image, rotate }] of pages.entries()) {
    const contentId = 5 + i * 2;
    const img = image ? ` /XObject << /Im ${4 + pages.length * 2} 0 R >>` : '';
    const orientation = rotate ? ` /Rotate ${rotate}` : '';
    catalog.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792]${orientation} /Resources << /Font << /F 3 0 R >>${img} >> /Contents ${contentId} 0 R >>`,
      `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`);
  }
  if (pages.some(({ image }) => image)) {
    catalog.push('<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8 /Length 3 /Filter /ASCIIHexDecode >>\nstream\nff>\nendstream');
  }
  let file = '%PDF-1.4\n';
  const offsets = [0];
  for (const [i, object] of catalog.entries()) {
    offsets.push(Buffer.byteLength(file));
    file += `${i + 1} 0 obj\n${object}\nendobj\n`;
  }
  const cursor = Buffer.byteLength(file);
  file += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  file += offsets.slice(1).map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('');
  file += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${cursor}\n%%EOF\n`;
  return Buffer.from(file);
}

const pdfText = (text, x = 50, y = 700) => `BT /F 12 Tf 1 0 0 1 ${x} ${y} Tm (${text}) Tj ET\n`;

test('Word holds inherited hidden styles and re-imports a prior projection without changing the historical original', async (t) => {
  const body = '<w:p><w:r><w:rPr><w:rStyle w:val="DerivedHidden"/></w:rPr><w:t>Retired limit 99</w:t></w:r></w:p>' +
    paragraph('Visible limit 14');
  const styles = '<w:style w:type="character" w:styleId="DerivedHidden"><w:basedOn w:val="BaseHidden"/></w:style>' +
    '<w:style w:type="character" w:styleId="BaseHidden"><w:rPr><w:vanish/></w:rPr></w:style>';
  const styled = (content) => document(body, [
    ['word/_rels/document.xml.rels', rels(link('sty', 'styles', 'styles.xml'))],
    ['word/styles.xml', `<w:styles xmlns:w="${word}">${content}</w:styles>`],
  ]);
  const bytes = styled(styles);
  const local = await readSourceDocument(bytes, 'Rules.docx');
  assert.equal(local.version, '3');
  assert.equal(native(local, 'Retired'), null);
  assert.equal(native(local, 'Visible').paragraph, 2);
  assert.equal(native(await readSourceDocument(styled(styles +
    '<w:docDefaults><w:rPrDefault><w:rPr><w:webHidden/></w:rPr></w:rPrDefault></w:docDefaults>'), 'Rules.docx'), 'Visible'), null);

  const directory = await mkdtemp(join(tmpdir(), 'qa-docx-reader-version-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const originals = join(directory, 'originals');
  await mkdir(originals);
  const save = (digest, data) => writeFile(join(originals, digest), data);
  const project = { snapshots: [] };
  const upload = [{ name: 'Rules.docx', base64: bytes.toString('base64') }];
  await publishDocuments(project, upload, save);
  const original = project.snapshots[0];
  original.sources[0].reader.version = '1';
  assert.deepEqual(await findExcerpts(directory, original, 'Visible'), []);
  assert.equal(await publishDocuments(project, upload, save), true);
  const fresh = project.snapshots.at(-1);
  assert.equal(fresh.sources[0].sha256, original.sources[0].sha256);
  assert.equal(fresh.sources[0].version, 2);
  assert.equal((await findExcerpts(directory, fresh, 'Visible'))[0].text, 'Visible limit 14');
  assert.deepEqual((await readSourceView(directory, original.sources[0])).bytes, bytes);
  assert.equal(original.sources[0].reader.version, '1');
});

test('new view presentation revisions leave older pinned warnings and citations intact', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'qa-reader-presentation-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const originals = join(directory, 'originals');
  await mkdir(originals);
  const save = (checksum, data) => writeFile(join(originals, checksum), data);
  const title = 'Rules.docx';
  const bytes = document('<w:p><w:ins><w:r><w:t>Unconfirmed edit</w:t></w:r></w:ins></w:p>' +
    paragraph('Visible limit 14.'));
  const originalDigest = sha256(bytes);
  await save(originalDigest, bytes);
  const current = await pinReadingView(bytes, title, save);
  const { bytes: reopenedBytes, presentationVersion, ...legacyView } =
    await readSourceView(directory, { title, sha256: originalDigest, ...current });
  assert.deepEqual(reopenedBytes, bytes);
  assert.equal(presentationVersion, '2');
  assert.equal(current.reader.presentationVersion, presentationVersion);
  assert.match(current.reader.limitations.join(' '), /require checking in the original/u);

  // Legacy reading views have no presentation revision and carry their original warning text.
  legacyView.limitations = ['\u9808\u56de\u6838\u539f\u4ef6\u3002'];
  const legacyJson = Buffer.from(JSON.stringify(legacyView));
  const legacy = { id: 'doc', title, version: 1, sha256: originalDigest, viewSha256: sha256(legacyJson),
    reader: { tool: legacyView.tool, version: legacyView.version, limitations: legacyView.limitations } };
  await save(legacy.viewSha256, legacyJson);
  assert.notEqual(current.viewSha256, legacy.viewSha256);
  assert.equal(current.reader.version, legacy.reader.version);

  const reopened = await readSourceView(directory, legacy);
  assert.deepEqual(reopened, { ...legacyView, bytes });
  assert.equal((await findExcerpts(directory, { sources: [legacy] }, 'Visible'))[0].text, 'Visible limit 14.');
});

test('PDF text-layer candidates require per-excerpt visual confirmation before design dispatch', async (t) => {
  const bytes = pdf([
    { content: 'BT /F 12 Tf 3 Tr 1 0 0 1 50 700 Tm (Retired limit 99) Tj ET\n' },
    { content: pdfText('Visible limit 14') },
  ]);
  const view = await readSourceDocument(bytes, 'Rules.pdf');
  if (view.version === 'unavailable') return t.skip('PDF utilities are optional');
  const directory = await mkdtemp(join(tmpdir(), 'qa-pdf-confirmation-'));
  const password = 'synthetic-pdf-test-password';
  const engineCalls = [];
  const pass = (data) => ({ status: 'ok', data, calls: [] });
  const engine = {
    capabilities: () => ({ model: 'fixture' }),
    async research({ task, sources }) {
      assert.deepEqual(task.pdfTextLayerCandidates, sources.map(({ id }) => id));
      return pass({ answer: 'Candidate text pending verification.', findings: [], questions: [] });
    },
    async design({ sources }) {
      engineCalls.push(sources.map(({ text }) => text));
      return pass({ digest: 'synthetic-pdf-design' });
    },
    async reviewDesign() { return pass({ verdict: 'proceed' }); },
  };
  const reservation = createServer().listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const { port } = reservation.address();
  await new Promise((resolve) => reservation.close(resolve));
  const address = 'http://127.0.0.1:' + port;
  const hub = await createHub({ directory, origins: [address], password, engine });
  hub.server.listen(port, '127.0.0.1');
  await once(hub.server, 'listening');
  t.after(async () => {
    await hub.shutdown();
    await rm(directory, { recursive: true, force: true });
  });
  let cookie;
  async function request(path, body, status = 200) {
    const headers = { cookie: cookie ?? '' };
    const response = await fetch(address + path, body === undefined ? { headers } : {
      method: 'POST', headers: { ...headers, origin: address, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const result = await response.json();
    assert.equal(response.status, status, JSON.stringify(result));
    if (path === '/api/login') cookie = response.headers.get('set-cookie').split(';')[0];
    return result;
  }
  async function idle(path) {
    for (let i = 0; i < 100; i++) {
      const run = await request(path);
      if (!run.active) return run;
      await sleep(15);
    }
    assert.fail('PDF Run did not finish.');
  }
  await request('/api/login', { password });
  const { id } = await request('/api/projects', { name: 'Synthetic PDF visibility' }, 201);
  const base = '/api/projects/' + id;
  await request(base + '/sources', { files: [{ name: 'Rules.pdf', base64: bytes.toString('base64') }] });
  const run = await request(base + '/runs', {}, 201);
  const path = base + '/runs/' + run.id;
  await request(path + '/research', { question: 'limit', allowModel: true }, 202);
  const { research: [turn] } = await idle(path);
  const visible = turn.sources.find(({ text }) => text === 'Visible limit 14');
  assert.ok(visible);
  const body = { turnId: turn.id, sourceIds: [visible.id], scope: 'Use the visible rule only', confirm: true };
  const unverified = turn.sources.find(({ text }) => text.includes('Retired limit 99'));
  if (unverified) await request(path + '/design', { ...body, sourceIds: [unverified.id] }, 400);
  await request(path + '/design', body, 400);
  await request(path + '/design', { ...body, checkedPdfSourceIds: ['not-the-selected-source'] }, 400);
  assert.deepEqual(engineCalls, []);
  await request(path + '/design', { ...body, checkedPdfSourceIds: [visible.id] }, 202);
  const checked = await idle(path);
  assert.deepEqual(engineCalls, [['Visible limit 14']]);
  assert.deepEqual(checked.confirmation.checkedPdfExcerpts, [{
    id: visible.id, sha256: visible.sha256, startLine: visible.locator.startLine, endLine: visible.locator.endLine,
  }]);
});

test('PDF page boxes keep repeated text at both original pages and hold mixed or multi-column reading', async (t) => {
  const bytes = pdf([
    { content: pdfText('REPEAT RULE') + pdfText('Staffed counters only.', 50, 675) },
    { content: pdfText('REPEAT RULE') + pdfText('Night drawer only.', 50, 675) },
    { content: pdfText('Suspicious searchable layer') + 'q 420 0 0 500 50 90 cm /Im Do Q', image: true },
    { content: pdfText('General limit') + pdfText('Exempt volunteer only', 400) },
    { content: 'q 420 0 0 500 50 90 cm /Im Do Q', image: true },
  ]);
  const view = await readSourceDocument(bytes, 'rules.pdf');
  if (view.version === 'unavailable') return t.skip('PDF utilities are optional');
  assert.equal(appearance(view, 'REPEAT RULE').length, 2);
  assert.equal(native(view, 'Staffed counters').page, 1);
  const second = native(view, 'Night drawer');
  assert.equal(second.page, 2);
  assert.equal(second.coordinateSpace, 'pdf-points-top-left');
  assert.ok(second.box[0] < second.box[2]);
  assert.equal(native(view, 'Suspicious searchable layer'), null);
  assert.equal(native(view, 'Exempt volunteer'), null);
  assert.ok(view.limitations.some((message) => message.includes('OCR')));
  assert.ok(view.limitations.some((message) => /PDF page 5 has no native text/u.test(message)));
});

test('Missing PDF utilities keep a readable reason without turning bytes into text', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'reader-pdf-missing-'));
  const originals = [process.env.ASTRA_PDF_POPPLER_DIR, process.env.ASTRA_PDF_PYTHON];
  process.env.ASTRA_PDF_POPPLER_DIR = dir;
  delete process.env.ASTRA_PDF_PYTHON;
  try {
    const noReader = await readSourceDocument(pdf([{ content: pdfText('Rule') }]), 'rules.pdf');
    assert.equal(noReader.version, 'unavailable');
    assert.deepEqual(noReader.lines, []);
    assert.ok(noReader.limitations.some((message) => message.includes('not found')));
  } finally {
    for (const [i, name] of ['ASTRA_PDF_POPPLER_DIR', 'ASTRA_PDF_PYTHON'].entries()) {
      if (originals[i] === undefined) delete process.env[name];
      else process.env[name] = originals[i];
    }
    await rm(dir, { recursive: true, force: true });
  }
});

test('Poppler preserves isolated body paragraphs without treating crossed or staggered columns as prose', async (t) => {
  if (process.env.ASTRA_PDF_PYTHON) return t.skip('This test exercises the Poppler reader');
  const bytes = pdf([{ content:
    pdfText('Fictional accounts office', 50, 754) + pdfText('Training copy', 450, 754) +
    pdfText('Receipt review applies after 14 June.', 50, 714) +
    pdfText('Do not accept HKD 1,234.90 if the limit is > 19.', 50, 699) +
    pdfText('Policy condition', 50, 654) + pdfText('Exception amount', 390, 648) +
    pdfText('Condition continues', 50, 642) + pdfText('Amount continues', 390, 636) +
    pdfText('Left value', 50, 588) + pdfText('Right value', 440, 588) +
    pdfText('Ambiguous token', 50, 548) + pdfText('Overprint', 67, 548) +
    pdfText('Retain the submitted reference.', 50, 497) +
    pdfText('Controlled copy', 50, 30) + pdfText('Page one', 450, 30),
  }]);
  const view = await readSourceDocument(bytes, 'Regional conditions.pdf');
  if (view.version === 'unavailable') return t.skip('PDF utilities are optional');
  const quote = view.lines.find((line) => line.includes('1,234.90'));
  assert.equal(quote, 'Receipt review applies after 14 June. Do not accept HKD 1,234.90 if the limit is > 19.');
  const region = native(view, '1,234.90');
  assert.equal(region?.page, 1);
  assert.equal(region.coordinateSpace, 'pdf-points-top-left');
  assert.equal(region.lineRegions.length, 2);
  assert.ok(region.box[1] < region.lineRegions[1][1]);
  assert.ok(native(view, 'Retain the submitted reference.'));
  for (const text of ['Fictional accounts', 'Training copy', 'Policy condition', 'Exception amount', 'continues',
    'Left value', 'Right value', 'Ambiguous token', 'Overprint', 'Controlled copy', 'Page one']) {
    assert.ok(!view.lines.some((line, i) => line.includes(text) && view.locations[i]), text);
  }
  assert.ok(view.limitations.some((limit) => limit.includes('PDF page 1')));
  assert.match(view.version, /^3\/poppler-/u);
});

test('A real no-copy or password-protected PDF retains no extracted text', async (t) => {
  const raw = pdf([{ content: pdfText('Visible cap HKD 19.90.') }]);
  if ((await readSourceDocument(raw, 'Rule.pdf')).version === 'unavailable') return t.skip('PDF utilities are optional');
  const qpdf = spawnSync('qpdf', ['--version']);
  if (qpdf.error?.code === 'ENOENT') return t.skip('qpdf is optional for generating the test documents');
  assert.equal(qpdf.status, 0, qpdf.stderr?.toString());
  const directory = await mkdtemp(join(tmpdir(), 'qa-pdf-permissions-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const input = join(directory, 'unprotected.pdf');
  await writeFile(input, raw);
  const project = { snapshots: [] };
  const originals = join(directory, 'originals');
  await mkdir(originals);
  const save = (digest, content) => writeFile(join(originals, digest), content);
  for (const [title, userPassword, allowCopy, allowPrint = true] of [
    ['Anonymous-copy-allowed.pdf', '', true], ['Anonymous-no-copy.pdf', '', false], ['Password-required.pdf', 'test-user', true],
    ['Copy-allowed-print-restricted.pdf', '', true, false],
  ]) {
    const output = join(directory, title);
    const command = spawnSync('qpdf', ['--encrypt', userPassword, 'test-owner', '256', '--extract=' + (allowCopy ? 'y' : 'n'),
      '--print=' + (allowPrint ? 'full' : 'none'), '--', input, output]);
    assert.equal(command.status, 0, command.stderr?.toString());
    const bytes = await readFile(output);
    const view = await readSourceDocument(bytes, title);
    if (!userPassword && allowCopy) {
      assert.equal(view.lines[0], 'Visible cap HKD 19.90.');
      assert.equal(native(view, 'Visible cap').page, 1);
      if (!allowPrint && !process.env.ASTRA_PDF_PYTHON) {
        await assert.rejects(readPdfRowPage(bytes, 1, true), /PDF restricts printing/u);
      }
    } else {
      await publishDocuments(project, [{ name: title, base64: bytes.toString('base64') }], save);
      const snapshot = project.snapshots.at(-1);
      const stored = snapshot.sources.find((source) => source.title === title);
      const historical = await readSourceView(directory, stored);
      assert.equal(stored.availability, 'original-only');
      assert.deepEqual(historical, { ...view, bytes });
      assert.deepEqual(historical.lines, []);
      assert.deepEqual(historical.locations, []);
      assert.ok(historical.limitations.length);
      assert.deepEqual(await findExcerpts(directory, snapshot, 'Visible cap'), []);
      if (!process.env.ASTRA_PDF_PYTHON) await assert.rejects(readPdfRowPage(bytes, 1, true));
    }
  }
  assert.deepEqual((await readSourceDocument(Buffer.from('%PDF-1.4\ntruncated'), 'Truncated.pdf')).lines, []);
});

test('Windows PDF preview only accepts known startup font diagnostics with verified page substitutions', () => {
  const stderr = ["Syntax Error: No display font for 'Symbol'", "Syntax Error: No display font for 'ArialNarrow,Bold'"].join('\r\n');
  const catalogue = {
    stdout: [
      'name                                 type              encoding         emb sub uni object ID',
      '------------------------------------ ----------------- ---------------- --- --- --- ---------',
      'Helvetica                            Type 1            WinAnsi          no  no  no       2  0',
      'Helvetica-Bold                       Type 1            WinAnsi          no  no  no       3  0',
    ].join('\r\n'), stderr,
  };
  const substitutions = {
    stdout: [
      'name                                 object ID substitute font                      substitute font file',
      '------------------------------------ --------- ------------------------------------ ------------------------------------',
      'Helvetica                                 2  0 [none]                               C:/Windows/Fonts/arial.ttf',
      'Helvetica-Bold                            3  0 [none]                               C:/Windows/Fonts/arialbd.ttf',
    ].join('\r\n'), stderr,
  };
  assert.deepEqual(windowsPreviewFontFiles(stderr, catalogue, substitutions),
    ['C:/Windows/Fonts/arial.ttf', 'C:/Windows/Fonts/arialbd.ttf']);
  for (const [warning, pageFonts, reportedFiles] of [
    [stderr + '\r\nSyntax Error: bad content stream', catalogue, substitutions],
    ["Syntax Error: No display font for 'Helvetica'", catalogue, substitutions],
    [stderr, { ...catalogue, stdout: catalogue.stdout.replace('Helvetica ', 'Symbol    ') }, substitutions],
    [stderr, { ...catalogue, stderr: stderr + '\r\nFont decoding error' }, substitutions],
    [stderr, catalogue, { ...substitutions, stdout: substitutions.stdout.split('\r\n').slice(0, -1).join('\r\n') }],
    [stderr, catalogue, { ...substitutions, stdout: substitutions.stdout.replace('3  0', '8  0') }],
    [stderr, catalogue, { ...substitutions, stdout: substitutions.stdout.replace('[none] ', 'Symbol ') }],
    [stderr, catalogue, { ...substitutions, stdout: 'Unexpected output' }],
  ]) {
    assert.equal(windowsPreviewFontFiles(warning, pageFonts, reportedFiles), null);
  }
});

test('PDF preview validates PNG geometry, checksums and complete pixel data', () => {
  function chunk(kind, data) {
    const bytes = Buffer.alloc(data.length + 12);
    bytes.writeUInt32BE(data.length);
    bytes.write(kind, 4, 'ascii');
    data.copy(bytes, 8);
    bytes.writeUInt32BE(crc32(bytes.subarray(4, bytes.length - 4)), bytes.length - 4);
    return bytes;
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(800, 0);
  header.writeUInt32BE(1600, 4);
  header[8] = 8;
  header[9] = 2;
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const start = Buffer.concat([signature, chunk('IHDR', header)]);
  const end = chunk('IEND', Buffer.alloc(0));
  const pixels = Buffer.alloc((800 * 3 + 1) * 1600);
  const png = Buffer.concat([start, chunk('IDAT', deflateSync(pixels)), end]);
  const point = { width: 400, height: 800 };
  assert.ok(validPdfPreview(png, point));
  assert.equal(validPdfPreview(png, { ...point, width: 420 }), false);
  assert.equal(validPdfPreview(png.subarray(0, -3), point), false);
  assert.equal(validPdfPreview(Buffer.concat([png, Buffer.from([0])]), point), false);
  const wrongChecksum = Buffer.from(png);
  wrongChecksum[41] ^= 1;
  assert.equal(validPdfPreview(wrongChecksum, point), false);
  const missingRow = Buffer.concat([start, chunk('IDAT', deflateSync(pixels.subarray(0, -2401))), end]);
  assert.equal(validPdfPreview(missingRow, point), false);
});

test('Confirmed PDF rows require a local original-page review and pin a distinct source for research and design', async (t) => {
  if (process.env.ASTRA_PDF_PYTHON) return t.skip('Row confirmation uses the optional Poppler reader');
  const twoColumns = [
    ['Ledger field', 'Registered value'], ['Northern limit', 'HKD >= -19.90'],
    ['Southern limit', 'HKD 0.00'], ['Eastern limit', 'HKD 0.00'],
  ].map(([label, value], index) => [label, value].map((text, column) => pdfText(text, 52 + column * 218, 701 - index * 24)).join('')).join('');
  const threeColumns = Array.from({ length: 4 }, (_, index) => [0, 1, 2].map((column) =>
    pdfText(`Cell ${index + 1}${column + 1}`, 52 + column * 150, 701 - index * 24)).join('')).join('');
  const offset = Array.from({ length: 4 }, (_, index) => pdfText('Debit', 52, 701 - index * 24) +
    pdfText('Not the same row', 270, 697 - index * 24)).join('');
  const bytes = pdf([{ content: twoColumns }, { content: threeColumns }, { content: offset },
    { content: twoColumns, rotate: 90 }, { content: twoColumns + 'q 400 0 0 500 50 90 cm /Im Do Q', image: true }]);
  if ((await readSourceDocument(bytes, 'Ledger.pdf')).version === 'unavailable') return t.skip('Poppler is optional');
  try {
    await readPdfRowPage(bytes, 1, true);
  } catch (error) {
    if (error.message.startsWith('Install pdftoppm')) return t.skip('Poppler page rendering is optional');
    throw error;
  }

  const directory = await mkdtemp(join(tmpdir(), 'qa-pdf-row-confirmation-'));
  const password = 'synthetic-pdf-row-password';
  const calls = [];
  const success = (data) => ({ status: 'ok', data, calls: [] });
  const engine = {
    capabilities: () => ({ model: 'fixture' }),
    async research({ task, sources }) {
      assert.deepEqual(task.pdfTextLayerCandidates, sources.map(({ id }) => id));
      calls.push({ stage: 'research', sources });
      return success({ answer: 'Review the selected ledger entry.', findings: [], questions: [] });
    },
    async design({ sources }) {
      calls.push({ stage: 'design', sources });
      return success({ digest: 'synthetic-row-design' });
    },
    async reviewDesign() { return success({ verdict: 'proceed' }); },
  };
  const reservation = createServer().listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const { port } = reservation.address();
  await new Promise((resolve) => reservation.close(resolve));
  const address = 'http://127.0.0.1:' + port;
  const hub = await createHub({ directory, origins: [address], password, engine });
  hub.server.listen(port, '127.0.0.1');
  await once(hub.server, 'listening');
  t.after(async () => {
    await hub.shutdown();
    await rm(directory, { recursive: true, force: true });
  });
  let cookie;
  async function request(path, body, status = 200) {
    const headers = { cookie: cookie ?? '' };
    const response = await fetch(address + path, body === undefined ? { headers } : {
      method: 'POST', headers: { ...headers, origin: address, 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    const result = await response.json();
    assert.equal(response.status, status, JSON.stringify(result));
    if (path === '/api/login') cookie = response.headers.get('set-cookie').split(';')[0];
    return result;
  }
  async function idle(path) {
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      const run = await request(path);
      if (!run.active) return run;
      await sleep(25);
    }
    assert.fail('PDF row example run did not finish.');
  }
  const files = ['Ledger.pdf', 'Unrelated ledger.pdf'].map((name) => ({ name, base64: bytes.toString('base64') }));
  await request('/api/login', { password });
  const { id } = await request('/api/projects', { name: 'Local PDF row fixture' }, 201);
  const base = '/api/projects/' + id;
  const imported = await request(base + '/sources', { files });
  const [first] = imported.project.snapshots;
  const [source, otherSource] = first.sources;
  const originalReading = `${base}/snapshots/${first.id}/sources/${source.id}`;
  const preview = originalReading + '?pdfRows';
  assert.equal((await fetch(address + preview)).status, 401);
  assert.equal((await request(originalReading)).locations.filter(Boolean).length, 0);
  const page = await request(preview);
  assert.ok(Buffer.from(page.png, 'base64').subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])));
  assert.equal(page.point.page, 1);
  assert.equal(page.choices.length, 4);
  const left = page.choices.find(({ label }) => label.text === 'Northern limit');
  const neighbor = page.choices.find(({ label }) => label.text === 'Southern limit');
  assert.equal(left.value.text, 'HKD >= -19.90');
  assert.equal(neighbor.value.text, 'HKD 0.00');
  assert.deepEqual((await request(preview + '&page=2')).choices, []);
  assert.deepEqual((await request(preview + '&page=3')).choices, []);
  await request(preview + '&page=4', undefined, 422);
  await request(preview + '&page=5', undefined, 422);
  await request(preview, { page: 1, rowId: left.id }, 400);
  const forged = pdfRowChoice(source, page.point, { label: left.label, value: neighbor.value });
  await request(preview, { page: 1, rowId: forged.id, confirm: true }, 409);
  await request(preview, { page: 2, rowId: left.id, confirm: true }, 409);
  const other = `${base}/snapshots/${first.id}/sources/${otherSource.id}?pdfRows`;
  await request(other, { page: 1, rowId: left.id, confirm: true }, 409);
  assert.equal((await request(base)).snapshots.length, 1);
  assert.deepEqual(calls, []);

  const saved = await request(preview, { page: 1, rowId: left.id, confirm: true });
  const second = saved.project.snapshots.at(-1);
  const [revised] = second.sources;
  assert.equal(second.previousId, first.id);
  assert.equal(revised.id, source.id);
  assert.equal(revised.sha256, source.sha256);
  assert.equal(revised.version, 2);
  assert.notEqual(revised.viewSha256, source.viewSha256);
  const currentReading = `${base}/snapshots/${second.id}/sources/${source.id}`;
  const current = await request(currentReading);
  const position = current.locations[saved.line - 1];
  assert.equal(current.lines[saved.line - 1], 'Northern limit: HKD >= -19.90');
  assert.equal(position.kind, 'pdf-confirmed-row');
  assert.deepEqual(position.label, left.label);
  assert.deepEqual(position.value, left.value);
  assert.ok(position.confirmedAt);
  assert.equal((await request(originalReading)).locations.filter(Boolean).length, 0);
  assert.equal((await request(base + '/sources', { files })).changed, false);
  assert.equal((await request(currentReading + '?pdfRows')).choices.some(({ id }) => id === left.id), false);
  await request(preview, { page: 1, rowId: neighbor.id, confirm: true }, 409);

  const run = await request(base + '/runs', {}, 201);
  const path = base + '/runs/' + run.id;
  await request(path + '/research', { question: 'Northern limit', allowModel: true }, 202);
  const { research: [turn] } = await idle(path);
  assert.equal(turn.sources.length, 1);
  const [excerpt] = turn.sources;
  assert.equal(excerpt.version, 2);
  assert.deepEqual(excerpt.evidence.locations, [position]);
  const body = { turnId: turn.id, sourceIds: [excerpt.id], scope: 'Use the confirmed row only', confirm: true };
  await request(path + '/design', body, 400);
  await request(path + '/design', { ...body, checkedPdfSourceIds: [excerpt.id] }, 202);
  await idle(path);
  assert.deepEqual(calls.map(({ stage, sources }) => [stage, sources[0].text]),
    [['research', current.lines[saved.line - 1]], ['design', current.lines[saved.line - 1]]]);
});

test('Reimporting an unchanged PDF refreshes the reading view and keeps the old source version reopenable', async (t) => {
  if (process.env.ASTRA_PDF_PYTHON) return t.skip('This test exercises the Poppler reader');
  const bytes = pdf([{ content: pdfText('Allowed limit is 14.') }]);
  const title = 'Limits.pdf';
  const current = await readSourceDocument(bytes, title);
  if (current.version === 'unavailable') return t.skip('PDF utilities are optional');

  const directory = await mkdtemp(join(tmpdir(), 'qa-pdf-reader-version-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const originals = join(directory, 'originals');
  await mkdir(originals);
  const save = (digest, content) => writeFile(join(originals, digest), content);
  const originalDigest = sha256(bytes);
  const oldView = { ...current, version: current.version.replace(/^3\//u, '1/') };
  const encoded = Buffer.from(JSON.stringify(oldView));
  const oldSource = { id: 'original', key: title.toLowerCase(), title, version: 1, sha256: originalDigest,
    reader: { tool: oldView.tool, version: oldView.version }, viewSha256: sha256(encoded), availability: 'readable' };
  await save(originalDigest, bytes);
  await save(oldSource.viewSha256, encoded);
  const oldSnapshot = { id: 'first', number: 1, sources: [oldSource] };
  const project = { snapshots: [oldSnapshot] };
  const upload = [{ name: title, base64: bytes.toString('base64') }];

  assert.equal(await publishDocuments(project, upload, save), true);
  const latest = project.snapshots[1];
  const source = latest.sources[0];
  assert.equal(latest.previousId, oldSnapshot.id);
  assert.equal(source.id, oldSource.id);
  assert.equal(source.sha256, originalDigest);
  assert.equal(source.version, 2);
  assert.equal(source.reader.version, current.version);
  assert.notEqual(source.viewSha256, oldSource.viewSha256);
  assert.deepEqual(await readSourceView(directory, oldSource), { ...oldView, bytes });
  assert.deepEqual(await findExcerpts(directory, oldSnapshot, 'Allowed limit'), []);
  const [passage] = await findExcerpts(directory, latest, 'Allowed limit');
  assert.equal(passage.text, 'Allowed limit is 14.');
  assert.equal(passage.version, 2);
  assert.equal(passage.evidence.locations[0].kind, 'pdf-region');
  assert.equal(await publishDocuments(project, upload, save), false);
});

function pdfGrid(rows, formatted) {
  const widths = [120, 75, 90, 175];
  return rows.map((row, y) => row.map((text, x) => {
    const left = 50 + widths.slice(0, x).reduce((sum, val) => sum + val, 0);
    const bottom = 680 - y * 37;
    const highlight = formatted && y === 0;
    const color = highlight ? '0.9 0.9 0.9 rg ' : '';
    const cell = `q ${color}${left} ${bottom} ${widths[x]} 37 re ${highlight ? 'B' : 'S'} Q\n`;
    return cell + pdfText(text, left + 10, bottom + 12);
  }).join('')).join('');
}

test('Optional PDF grid reader uses visibly identifiable row headings and exact second-page boxes', async (t) => {
  if (!process.env.ASTRA_PDF_PYTHON) return t.skip('Configured PDF grid reader is optional');
  const bytes = pdf([
    { content: pdfGrid([['Policy', 'Condition', 'Limit HKD', 'Role'], ['FRONT', '>=', '300', 'General customer']], true) },
    { content: pdfGrid([['Policy', 'Condition', 'Limit HKD', 'Role'], ['NIGHT', '>', '900', 'Exempt volunteer']], true) },
    { content: pdfGrid([['BASIC', '>=', '800', 'General'], ['PRACTICE', '>', '100', 'Staff']], false) },
  ]);
  const view = await readSourceDocument(bytes, 'grid.pdf');
  assert.ok(view.version.includes('pdfplumber'), JSON.stringify(view));
  assert.match(appearance(view, 'FRONT')[0], /Condition: >=.*Limit HKD: 300.*Role: General customer/u);
  assert.match(appearance(view, 'NIGHT')[0], /Condition: >.*Limit HKD: 900.*Role: Exempt volunteer/u);
  assert.equal(native(view, 'FRONT').page, 1);
  const continuation = native(view, 'NIGHT');
  assert.equal(continuation.kind, 'pdf-table-row');
  assert.equal(continuation.page, 2);
  assert.equal(continuation.cells[3].headerCells[0].text, 'Role');
  assert.ok(continuation.cells[3].box[0] > continuation.cells[2].box[0]);
  assert.equal(native(view, 'PRACTICE'), null);
});
