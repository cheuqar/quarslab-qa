import { strict as assert } from 'node:assert';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { crc32, deflateRawSync } from 'node:zlib';
import { readSourceDocument } from '../../../knowledge/readers.mjs';
import { findExcerpts, pinReadingView, publishDocuments, readSourceView, sha256, sourceLines } from '../../../knowledge/index.mjs';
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

function workbook(mainSheet) {
  // The synthetic Chinese sheet name is preserved in citation coordinates.
  const main = `<workbook xmlns="${spreadsheet}" xmlns:r="${rel}"><sheets><sheet name="\u898f\u5247" sheetId="1" r:id="main"/></sheets></workbook>`;
  return packageBytes([
    sheetTypes, ['_rels/.rels', rels(link('book', 'officeDocument', 'xl/workbook.xml'))], ['xl/workbook.xml', main],
    ['xl/_rels/workbook.xml.rels', rels(link('main', 'worksheet', 'worksheets/sheet1.xml'), link('strings', 'sharedStrings', 'sharedStrings.xml'))],
    ['xl/sharedStrings.xml', `<sst xmlns="${spreadsheet}"><si><t>Role</t></si></sst>`],
    ['xl/worksheets/sheet1.xml', `<worksheet xmlns="${spreadsheet}"><sheetData>${mainSheet}</sheetData></worksheet>`],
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

function pdf(pages) {
  const catalog = ['<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${pages.map((_, i) => 4 + 2 * i + ' 0 R').join(' ')}] /Count ${pages.length} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  for (const [i, { content, image }] of pages.entries()) {
    const contentId = 5 + i * 2;
    const img = image ? ` /XObject << /Im ${4 + pages.length * 2} 0 R >>` : '';
    catalog.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F 3 0 R >>${img} >> /Contents ${contentId} 0 R >>`,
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
  assert.equal(local.version, '2');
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
