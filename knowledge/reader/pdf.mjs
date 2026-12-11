import { spawn } from 'node:child_process';
import { access } from 'node:fs/promises';
import { constants } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { attr, child, children, plain, parseXml } from './ooxml.mjs';

const pointSpace = 'pdf-points-top-left';
const maxPdfPages = 500;
const watchdog = 45_000;
const maxOutput = 12 * 1024 * 1024;

function localAbsolute(path) {
  return isAbsolute(path) && (process.platform !== 'win32' || /^[a-z]:[\\/]/iu.test(path));
}

function run(program, args, bytes) {
  return new Promise((resolve, reject) => {
    const env = process.platform === 'win32' ?
      { SystemRoot: process.env.SystemRoot ?? 'C:\\Windows', LC_ALL: 'C' } : { LC_ALL: 'C' };
    const processHandle = spawn(program, args, {
      env, cwd: dirname(program), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    });
    let total = 0;
    let errorBytes = 0;
    const output = [];
    const errorOutput = [];
    let failure;
    const stop = () => {
      failure = new Error('PDF reader exceeded its resource watchdog');
      processHandle.kill('SIGKILL');
    };
    const timer = setTimeout(stop, watchdog);
    processHandle.stdout.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxOutput) stop();
      else output.push(chunk);
    });
    processHandle.stderr.on('data', (chunk) => {
      errorBytes += chunk.length;
      if (errorBytes > maxOutput) stop();
      else errorOutput.push(chunk);
    });
    processHandle.stdin.on('error', () => {
      // A failed parser can close its input as it exits.
    });
    processHandle.on('error', reject);
    processHandle.on('close', (status) => {
      clearTimeout(timer);
      if (status !== 0 || failure) reject(failure ?? new Error('PDF reader could not parse file'));
      else {
        try {
          resolve({
            stdout: new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(output)),
            stderr: Buffer.concat(errorOutput).toString('utf8'),
          });
        } catch (error) {
          reject(error);
        }
      }
    });
    processHandle.stdin.end(bytes);
  });
}

async function popplerTools() {
  const configured = process.env.ASTRA_PDF_POPPLER_DIR;
  if (configured && !localAbsolute(configured)) throw new Error('PDF tools require an absolute path');
  const choices = configured ? [configured] :
    process.platform === 'darwin' ? ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'] :
      process.platform === 'linux' ? ['/usr/bin'] : [];
  const suffix = process.platform === 'win32' ? '.exe' : '';
  for (const directory of choices) {
    const text = join(directory, 'pdftotext' + suffix);
    const images = join(directory, 'pdfimages' + suffix);
    try {
      await Promise.all([access(text, constants.X_OK), access(images, constants.X_OK)]);
      return { text, images };
    } catch {
      // A pair from the same installation is needed to check for image-backed text.
    }
  }
  return null;
}

const coordinates = (node) => ['xMin', 'yMin', 'xMax', 'yMax'].map((key) => Number(attr(node, key)));
const round = (box) => box.map((number) => Math.round(number * 1000) / 1000);

function usableBox(box, width, height) {
  return Array.isArray(box) && box.length === 4 && box.every(Number.isFinite) && box[0] >= -0.1 && box[1] >= -0.1 &&
    box[2] <= width + 0.1 && box[3] <= height + 0.1 && box[2] > box[0] && box[3] > box[1];
}

function extent(boxes) {
  return [
    Math.min(...boxes.map((box) => box[0])), Math.min(...boxes.map((box) => box[1])),
    Math.max(...boxes.map((box) => box[2])), Math.max(...boxes.map((box) => box[3])),
  ];
}

const noisyText = (text) => /\ufffd|\(cid:\d+\)|[\p{Co}\p{Cc}]/u.test(text.replace(/[\t\r\n]/gu, ''));

function pageWarnings(view, page, hasImage, hasText) {
  if (hasImage) view.warn(`PDF page ${page} contains images and may contain scanned or mixed content. Check the original page. OCR was not run.`);
  if (!hasText) view.warn(`PDF page ${page} has no native text that can be cited.`);
}

function sameBaseline(a, b) {
  const overlap = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
  return overlap > Math.min(a[3] - a[1], b[3] - b[1]) * 0.55;
}

function addTextRegion(view, point, lines, uncertain) {
  if (!lines.length) return;
  const overlapsRows = lines.some(({ box }, index) =>
    lines.slice(index + 1, index + 8).some((later) => sameBaseline(box, later.box)));
  if (overlapsRows || uncertain) {
    view.warn(`Reading order, characters, or columns could not be verified on PDF page ${point.page}.`);
  }
  const text = lines.map((line) => line.text).join(' ');
  view.add(text, overlapsRows || uncertain ? null :
    { kind: 'pdf-region', ...point, box: round(extent(lines.map((line) => line.box))),
      lineRegions: lines.map(({ box }) => round(box)) });
}

async function poppler(bytes, view) {
  const tools = await popplerTools();
  if (!tools) {
    view.warn('The configured PDF reader was not found. Download the original to check it.');
    return 'unavailable';
  }
  const [text, graphics, version] = await Promise.all([
    run(tools.text, ['-enc', 'UTF-8', '-bbox-layout', '-cropbox', '-', '-'], bytes),
    run(tools.images, ['-list', '-'], bytes),
    run(tools.text, ['-v']),
  ]);
  if (/Syntax (?:Error|Warning)|Command Line Error/iu.test(text.stderr + '\n' + graphics.stderr)) {
    throw new Error('PDF reader could not fully decode original');
  }
  const edition = /^pdftotext version ([\d.]+)/u.exec(version.stderr)?.[1];
  if (!edition) throw new Error('Unable to identify PDF tool');
  const images = new Set([...graphics.stdout.matchAll(/^\s*(\d+)\s+\d+\s+\w+/gmu)].map((match) => Number(match[1])));
  const xml = text.stdout.replace(/^<!DOCTYPE html PUBLIC "-\/\/W3C\/\/DTD XHTML 1\.0 Transitional\/\/EN" "http:\/\/www\.w3\.org\/TR\/xhtml1\/DTD\/xhtml1-transitional\.dtd">/u, '');
  const root = parseXml(xml);
  const pages = children(child(child(root, 'body'), 'doc'), 'page');
  if (!pages.length || pages.length > maxPdfPages) throw new Error('Unsupported PDF size');
  for (let index = 0; index < pages.length; index++) {
    const page = pages[index];
    const number = index + 1;
    const width = Number(attr(page, 'width'));
    const height = Number(attr(page, 'height'));
    let unsafe = images.has(number);
    const lines = children(page, 'flow').flatMap((flow) =>
      children(flow, 'block').flatMap((block) =>
        children(block, 'line').map((line) => {
          const box = coordinates(line);
          const words = children(line, 'word').map((word) => ({ text: plain(word), box: coordinates(word) }));
          unsafe ||= !usableBox(box, width, height) || words.some((word, wordIndex) => {
            const previous = words[wordIndex - 1];
            return !usableBox(word.box, width, height) || noisyText(word.text) ||
              (previous && word.box[0] - previous.box[2] > Math.max(12, (word.box[3] - word.box[1]) * 1.35)) ||
              (previous && word.box[0] < previous.box[0]);
          });
          return { text: words.map((word) => word.text).join(' '), box };
        })));
    lines.sort((a, b) => a.box[1] - b.box[1] || a.box[0] - b.box[0]);
    pageWarnings(view, number, images.has(number), lines.length > 0);
    addTextRegion(view, { page: number, width, height, coordinateSpace: pointSpace }, lines, unsafe);
  }
  return '1/poppler-' + edition;
}

// Configured system or venv Python only. Read stdin without resolving paths, performing OCR or rendering.
const plumberScript = String.raw`
import io, json, sys
import pdfplumber
from pdfplumber.utils import extract_text

def box(obj):
    return [obj["x0"], obj["top"], obj["x1"], obj["bottom"]]

def classify(page):
    chars = page.chars
    if len(chars) > 30000 or len(page.edges) > 2500:
        raise ValueError("PDF contents exceed reading limit")
    def contains(outer, inner):
        return all(a - .05 <= b for a, b in zip(outer[:2], inner[:2])) and all(
            a + .05 >= b for a, b in zip(outer[2:], inner[2:]))
    tables, excluded, uncertain = [], set(), False
    options = {"vertical_strategy": "lines", "horizontal_strategy": "lines",
               "snap_tolerance": .75, "join_tolerance": .75, "intersection_tolerance": .75}
    for table in page.find_tables(options):
        grid = []
        fills = [box(rect) for rect in page.rects if rect.get("fill")]
        in_table = [(index, char, box(char)) for index, char in enumerate(chars) if contains(table.bbox, box(char))]
        for row in table.rows:
            rendered = []
            for cell in (item for item in row.cells if item is not None):
                contents = [(index, char) for index, char, position in in_table if contains(cell, position)]
                for index, char in contents:
                    uncertain |= index in excluded
                    excluded.add(index)
                formatted = any(all(abs(a - b) <= .75 for a, b in zip(cell, fill)) for fill in fills)
                formatted |= bool(contents) and all("bold" in char["fontname"].lower() for _, char in contents)
                rendered.append({"box": cell, "text": extract_text([char for _, char in contents]),
                                 "formatted": formatted})
            grid.append(rendered)
        uncertain |= any(index not in excluded for index, _, _ in in_table)
        tables.append({"box": table.bbox, "rows": grid})
    other_chars = [item for index, item in enumerate(chars) if index not in excluded]
    other_ids = {id(obj) for obj in other_chars}
    layout = page.filter(lambda obj: obj.get("object_type") != "char" or id(obj) in other_ids)
    lines = []
    for line in layout.extract_text_lines(return_chars=True):
        glyphs = [box(glyph) for glyph in line["chars"]]
        if not glyphs:
            continue
        spaces = [after[0] - before[2] for before, after in zip(glyphs, glyphs[1:])]
        if spaces and max(spaces) > max(12, (line["bottom"] - line["top"]) * 1.35):
            uncertain = True
        lines.append({"text": line["text"], "box": box(line)})
    return {"width": page.width, "height": page.height, "rotation": page.rotation,
            "lines": lines, "tables": tables, "image": bool(page.images),
            "uncertain": uncertain or any(not glyph["upright"] for glyph in chars)}

with pdfplumber.open(io.BytesIO(sys.stdin.buffer.read())) as pdf:
    if not pdf.pages or len(pdf.pages) > 500 or not pdf.doc.is_extractable:
        raise ValueError("PDF pages or access may not be suitable")
    print(json.dumps({"version": pdfplumber.__version__, "pages": [classify(page) for page in pdf.pages]},
                     ensure_ascii=True, allow_nan=False))
`;

function pdfGrid(view, table, number, point, pending) {
  const { rows } = table;
  const colCount = Math.max(...rows.map((row) => row.length));
  const leafIndex = rows[0]?.length < colCount ? 1 : 0;
  const headers = rows.slice(0, leafIndex + 1);
  const leaf = headers.at(-1) ?? [];
  const distinct = new Set(leaf.map(({ text }) => text.trim()));
  const filled = (cell) => cell.text.trim() && !noisyText(cell.text) && !/[\r\n]/u.test(cell.text);
  const sameColumns = (row) => row.length === leaf.length && row.every(({ box }, i) =>
    box[0] === leaf[i].box[0] && box[2] === leaf[i].box[2] && box[1] === row[0].box[1] && box[3] === row[0].box[3]);
  const body = rows.slice(leafIndex + 1);
  const visibleHeader = leaf.length > 0 && leaf.every((cell) => cell.formatted) &&
    body.some((row) => row.some((cell) => !cell.formatted));
  pending ||= !visibleHeader || colCount < 2 || leaf.length !== colCount || !sameColumns(leaf) ||
    distinct.size !== leaf.length || !usableBox(table.box, point.width, point.height) ||
    headers.some((row) => row.some((cell) => !filled(cell) || !usableBox(cell.box, point.width, point.height)));
  rows.forEach((row, rowIndex) => {
    if (rowIndex <= leafIndex) return;
    const cells = row.map((cell, index) => {
      const headerCells = headers.map((level, i) => {
        const options = level.filter(({ box }) => cell.box[0] >= box[0] && cell.box[2] <= box[2]);
        return options.length === 1 ? { row: i + 1, box: round(options[0].box), text: options[0].text } : null;
      });
      return { column: index + 1, box: round(cell.box), value: cell.text, headerCells };
    });
    const text = cells.map((cell) => {
      const labels = cell.headerCells.filter(Boolean).map(({ text }) => text).join(' / ');
      return (labels ? labels + ': ' : '') + cell.value.replace(/[\r\n]+/gu, ' ');
    }).join(' | ');
    const uncertain = pending || !sameColumns(row) ||
      row.some((cell) => !filled(cell) || !usableBox(cell.box, point.width, point.height)) ||
      cells.some((cell) => cell.headerCells.some((label) => !label));
    if (uncertain) view.warn(`Some table rows on PDF page ${point.page} have unverified cells or headings. Check the original.`);
    if (text.trim()) view.add(text, uncertain ? null :
      { kind: 'pdf-table-row', ...point, table: number, row: rowIndex + 1, box: round(extent(row.map((cell) => cell.box))),
        tableBox: round(table.box), cells });
  });
}

async function plumber(program, bytes, view) {
  if (!localAbsolute(program)) throw new Error('PDF Python reader requires an absolute path');
  try {
    await access(program, constants.X_OK);
  } catch {
    view.warn('The configured Python PDF reader was not found.');
    return 'unavailable';
  }
  const { stdout } = await run(program, ['-I', '-c', plumberScript], bytes);
  const { pages, version } = JSON.parse(stdout);
  if (!/^[\d.]+$/u.test(version) || !Array.isArray(pages) || !pages.length || pages.length > maxPdfPages) {
    throw new Error('PDF reader output could not be checked');
  }
  pages.forEach(({ width, height, rotation, lines, tables, image, uncertain }, index) => {
    const point = { page: index + 1, width, height, coordinateSpace: pointSpace };
    pageWarnings(view, point.page, image, lines.length > 0 || tables.length > 0);
    const pending = image || uncertain || rotation !== 0;
    lines.sort((a, b) => a.box[1] - b.box[1] || a.box[0] - b.box[0]);
    addTextRegion(view, point, lines, pending || lines.some(({ box, text }) =>
      !usableBox(box, width, height) || noisyText(text)));
    tables.forEach((table, i) => pdfGrid(view, table, i + 1, point, pending));
  });
  return '1/pdfplumber-' + version;
}

export async function readPdf(bytes, view) {
  if (!bytes.subarray(0, 8).toString('ascii').startsWith('%PDF-')) throw new Error('Wrong PDF signature');
  const python = process.env.ASTRA_PDF_PYTHON;
  return python ? plumber(python, bytes, view) : poppler(bytes, view);
}
