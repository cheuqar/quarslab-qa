import { spawn } from 'node:child_process';
import { access } from 'node:fs/promises';
import { constants } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { crc32, inflateSync } from 'node:zlib';
import { attr, child, children, plain, parseXml } from './ooxml.mjs';

const pointSpace = 'pdf-points-top-left';
const maxPdfPages = 500;
const watchdog = 45_000;
const maxOutput = 12 * 1024 * 1024;
const previewSize = 1600;
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function localAbsolute(path) {
  return isAbsolute(path) && (process.platform !== 'win32' || /^[a-z]:[\\/]/iu.test(path));
}

function run(program, args, bytes, binary = false) {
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
          const data = Buffer.concat(output);
          resolve({
            stdout: binary ? data : new TextDecoder('utf-8', { fatal: true }).decode(data),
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
    const info = join(directory, 'pdfinfo' + suffix);
    try {
      await Promise.all([text, images, info].map((tool) => access(tool, constants.X_OK)));
      return { text, images, info, render: join(directory, 'pdftoppm' + suffix), fonts: join(directory, 'pdffonts' + suffix) };
    } catch {
      // Require the tools for permissions and image checks from the same installation.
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

function overlappingRows(lines) {
  return lines.some(({ box }, index) => lines.slice(index + 1, index + 8).some((later) => sameBaseline(box, later.box)));
}

function addTextRegion(view, point, lines, uncertain) {
  if (!lines.length) return;
  const text = lines.map((line) => line.text).join(' ');
  view.add(text, uncertain ? null :
    { kind: 'pdf-region', ...point, box: round(extent(lines.map((line) => line.box))),
      lineRegions: lines.map(({ box }) => round(box)) });
}

function inside(inner, outer) {
  return inner[0] >= outer[0] - 0.1 && inner[1] >= outer[1] - 0.1 &&
    inner[2] <= outer[2] + 0.1 && inner[3] <= outer[3] + 0.1;
}

function popplerRegion(block, width, height) {
  const box = coordinates(block);
  let uncertain = !usableBox(box, width, height);
  const lines = children(block, 'line').map((line) => {
    const lineBox = coordinates(line);
    const words = children(line, 'word').map((word) => ({ text: plain(word), box: coordinates(word) }));
    uncertain ||= !words.length || !usableBox(lineBox, width, height) || !inside(lineBox, box) ||
      words.some((word, index) => {
        const previous = words[index - 1];
        if (!word.text.trim() || noisyText(word.text) || !usableBox(word.box, width, height) ||
            !inside(word.box, lineBox)) return true;
        if (!previous) return false;
        const gap = word.box[0] - previous.box[2];
        return gap < -1 || gap > Math.max(12, (word.box[3] - word.box[1]) * 1.35);
      });
    return { text: words.map((word) => word.text).join(' '), box: lineBox };
  });
  uncertain ||= overlappingRows(lines) || lines.some((line, index) => index > 0 && line.box[1] < lines[index - 1].box[1]);
  return { box, lines, uncertain, conflicts: false };
}

function markSharedBands(regions) {
  // Blocks from any flow can cover the same vertical band. Alignment alone supplies no reading order
  // or table relationship, including where staggered text has no matching first baseline.
  let lowest;
  for (const region of regions) {
    if (lowest && region.box[1] < lowest.box[3] - 0.1) {
      lowest.conflicts = true;
      region.conflicts = true;
    }
    if (!lowest || region.box[3] > lowest.box[3]) lowest = region;
  }
}

async function popplerPages(bytes, pageNumber) {
  const tools = await popplerTools();
  if (!tools) return { version: 'unavailable', warning: 'The configured PDF reader was not found. Download the original to check it.' };
  const range = pageNumber ? ['-f', String(pageNumber), '-l', String(pageNumber)] : [];
  const [info, version] = await Promise.all([
    run(tools.info, [...range, ...(pageNumber ? ['-box'] : []), '-'], bytes),
    run(tools.text, ['-v']),
  ]);
  const decoderWarning = /Syntax (?:Error|Warning)|Command Line Error/iu;
  const edition = /^pdftotext version ([\d.]+)/u.exec(version.stderr)?.[1];
  const encryption = [...info.stdout.matchAll(/^Encrypted:[ \t]+([^\r\n]+)$/gmu)].map((match) => match[1]);
  if (!edition || decoderWarning.test(info.stderr) || encryption.length !== 1 ||
      !/^(?:no|yes \([^\r\n]+\))$/u.test(encryption[0])) {
    throw new Error('Unable to verify the PDF tool or extraction permission');
  }
  const readerVersion = '3/poppler-' + edition;
  // Builds of pdftotext can extract a text layer even when the PDF forbids copying.
  if (encryption[0] !== 'no' && !/\bcopy:yes(?: |\))/u.test(encryption[0])) {
    return { version: readerVersion, warning: 'The PDF permissions do not allow text extraction. Download the original to review it if authorized.' };
  }
  if (pageNumber && encryption[0] !== 'no' && !/\bprint:yes(?: |\))/u.test(encryption[0])) {
    return { version: readerVersion, warning: 'The PDF restricts printing. Open the original to review its page.' };
  }
  const [text, graphics] = await Promise.all([
    run(tools.text, [...range, '-enc', 'UTF-8', '-bbox-layout', '-cropbox', '-', '-'], bytes),
    run(tools.images, [...range, '-list', '-'], bytes),
  ]);
  if (decoderWarning.test(text.stderr + '\n' + graphics.stderr)) {
    throw new Error('PDF reader could not fully decode original');
  }
  const images = new Set([...graphics.stdout.matchAll(/^\s*(\d+)\s+\d+\s+\w+/gmu)].map((match) => Number(match[1])));
  const xml = text.stdout.replace(/^<!DOCTYPE html PUBLIC "-\/\/W3C\/\/DTD XHTML 1\.0 Transitional\/\/EN" "http:\/\/www\.w3\.org\/TR\/xhtml1\/DTD\/xhtml1-transitional\.dtd">/u, '');
  const root = parseXml(xml);
  const pages = children(child(child(root, 'body'), 'doc'), 'page');
  if (!pages.length || pages.length > maxPdfPages) throw new Error('Unsupported PDF size');
  if (pageNumber && pages.length !== 1) throw new Error('PDF original page could not be identified');
  const layout = pages.map((page, index) => {
    const number = pageNumber ?? index + 1;
    const width = Number(attr(page, 'width'));
    const height = Number(attr(page, 'height'));
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
      throw new Error('PDF page dimensions could not be verified');
    }
    const hasImage = images.has(number);
    const regions = children(page, 'flow').flatMap((flow) =>
      children(flow, 'block').map((block) => popplerRegion(block, width, height)))
      .filter(({ lines }) => lines.some(({ text }) => text.trim()));
    if (regions.some(({ box }) => !box.every(Number.isFinite))) throw new Error('PDF text geometry could not be verified');
    regions.sort((a, b) => a.box[1] - b.box[1] || a.box[0] - b.box[0]);
    return { point: { page: number, width, height, coordinateSpace: pointSpace }, regions, hasImage };
  });
  return { version: readerVersion, pages: layout, tool: tools.render, fonts: tools.fonts, info: info.stdout, range };
}

async function poppler(bytes, view) {
  const { version, warning, pages } = await popplerPages(bytes);
  if (warning) {
    view.warn(warning);
    return version;
  }
  for (const { point, regions, hasImage } of pages) {
    const number = point.page;
    markSharedBands(regions);
    pageWarnings(view, number, hasImage, regions.length > 0);
    if (regions.some(({ conflicts }) => conflicts)) {
      view.warn(`Some text regions on PDF page ${number} share the same vertical space. Check mastheads, footers, columns and table rows against the original.`);
    }
    if (regions.some(({ uncertain }) => uncertain)) {
      view.warn(`Some text regions on PDF page ${number} have uncertain characters, spacing or reading order. Check the original.`);
    }
    regions.forEach(({ lines, uncertain, conflicts }) => addTextRegion(view, point, lines, hasImage || uncertain || conflicts));
  }
  return version;
}

function isolatedPairs(regions) {
  const bands = [];
  let bottom = -Infinity;
  for (const region of regions) {
    if (region.box[1] >= bottom - 0.1) {
      bands.push([]);
      bottom = -Infinity;
    }
    bands.at(-1).push(region);
    bottom = Math.max(bottom, region.box[3]);
  }
  const pairs = bands.map((band) => {
    if (band.length !== 2 || band.some(({ lines, uncertain }) => lines.length !== 1 || uncertain)) return null;
    const [label, value] = band.map(({ lines }) => lines[0]).sort((a, b) => a.box[0] - b.box[0]);
    const height = Math.max(label.box[3] - label.box[1], value.box[3] - value.box[1]);
    if (value.box[0] - label.box[2] < Math.max(12, height) ||
        Math.abs(label.box[1] - value.box[1]) > 1 || Math.abs(label.box[3] - value.box[3]) > 1) return null;
    return { label, value, height };
  });
  const sameColumns = (a, b) => a && b && Math.abs(a.label.box[0] - b.label.box[0]) <= 1 &&
    Math.min(Math.abs(a.value.box[0] - b.value.box[0]), Math.abs(a.value.box[2] - b.value.box[2])) <= 1 &&
    Math.abs(a.label.box[1] - b.label.box[1]) <= 4 * Math.max(a.height, b.height);
  const supported = new Set();
  pairs.forEach((pair, index) => {
    if (sameColumns(pairs[index - 1], pair) && sameColumns(pair, pairs[index + 1])) {
      supported.add(index - 1).add(index).add(index + 1);
    }
  });
  return pairs.filter((_, index) => supported.has(index)).map(({ label, value }) => ({
    label: { text: label.text, box: round(label.box) }, value: { text: value.text, box: round(value.box) },
  }));
}

function fullUprightPage(info, { page, width, height }) {
  function metrics(kind) {
    const lines = [...info.matchAll(new RegExp(`^Page[ \\t]+${page}[ \\t]+${kind}:[ \\t]+([^\\r\\n]+)$`, 'gmu'))];
    return lines.length === 1 ? lines[0][1].trim().split(/\s+/u).map(Number) : null;
  }
  return metrics('rot')?.[0] === 0 && ['MediaBox', 'CropBox'].every((kind) => {
    const box = metrics(kind);
    return box?.length === 4 && box.every((coordinate, index) => Math.abs(coordinate - [0, 0, width, height][index]) <= 0.06);
  });
}

const startupFontWarning = /^Syntax Error: No display font for '(Symbol|ArialUnicode|(?:ArialNarrow|HelveticaNarrow|BookAntiqua)(?:[,-](?:Bold|Italic|BoldItalic))?)'$/u;

function startupAliases(stderr) {
  if (!stderr.trim()) return [];
  const aliases = stderr.trim().split(/\r?\n/u).map((line) => startupFontWarning.exec(line)?.[1]);
  return aliases.every(Boolean) ? aliases : null;
}

function readFontTable(stdout, headings) {
  const [header, divider, ...rows] = stdout.trimEnd().split(/\r?\n/u);
  const columns = headings.map((heading) => header.indexOf(heading));
  if (!/^-+(?: +-+)+$/u.test(divider ?? '') || columns[0] !== 0 ||
      columns.some((start, index) => index > 0 && start <= columns[index - 1])) return null;
  return rows.map((row) => columns.map((start, index) => row.slice(start, columns[index + 1]).trim()));
}

const objectId = (text) => /^\d+ +\d+$/u.test(text) ? text.replace(/ +/gu, ' ') : null;

export function windowsPreviewFontFiles(renderWarnings, catalogue, substitutions) {
  const aliases = startupAliases(renderWarnings);
  const fonts = readFontTable(catalogue.stdout, ['name', 'type', 'encoding', 'emb', 'sub', 'uni', 'object ID']);
  const replacements = readFontTable(substitutions.stdout, ['name', 'object ID', 'substitute font', 'substitute font file']);
  if (!aliases?.length || !fonts || !replacements || [catalogue.stderr, substitutions.stderr].some((stderr) => {
    const additional = startupAliases(stderr);
    return !additional || additional.some((alias) => !aliases.includes(alias));
  })) return null;

  const normalize = (font) => font.replace(/^[A-Z]{6}\+/u, '').toLowerCase().replace(/[^a-z0-9]/gu, '');
  const families = aliases.map((alias) => normalize(alias.split(/[,-]/u)[0]));
  const affected = (font) => !normalize(font) || families.some((family) => normalize(font).startsWith(family));
  const usedFiles = [];
  for (const [name, , , embedded, , , id] of fonts) {
    if (!objectId(id) || affected(name) || !['yes', 'no'].includes(embedded)) return null;
    if (embedded === 'yes') continue;
    const matches = replacements.filter(([original, ref]) => original === name && objectId(ref) === objectId(id));
    if (matches.length !== 1 || affected(matches[0][2]) || !matches[0][3]) return null;
    usedFiles.push(matches[0][3]);
  }
  return usedFiles.length === replacements.length ? usedFiles : null;
}

export function validPdfPreview(bytes, point) {
  if (![point.width, point.height].every((dimension) => Number.isFinite(dimension) && dimension > 0) ||
      bytes.length < 45 || !bytes.subarray(0, 8).equals(pngSignature) ||
      bytes.readUInt32BE(8) !== 13 || bytes.toString('ascii', 12, 16) !== 'IHDR') return false;
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  const scale = previewSize / Math.max(point.width, point.height);
  if (width === 0 || height === 0 || Math.abs(width - point.width * scale) > 1 || Math.abs(height - point.height * scale) > 1 ||
      !bytes.subarray(24, 29).equals(Buffer.from([8, 2, 0, 0, 0]))) return false;

  const data = [];
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(offset);
    const end = offset + 8 + length;
    if (end + 4 > bytes.length || crc32(bytes.subarray(offset + 4, end)) !== bytes.readUInt32BE(end)) return false;
    const kind = bytes.toString('ascii', offset + 4, offset + 8);
    if (kind === 'IDAT') data.push(bytes.subarray(offset + 8, end));
    if (kind === 'IHDR' && offset !== 8) return false;
    if (kind === 'IEND') {
      if (length !== 0 || end + 4 !== bytes.length || !data.length) return false;
      try {
        const stride = width * 3 + 1;
        const expected = stride * height;
        const pixels = inflateSync(Buffer.concat(data), { maxOutputLength: expected });
        return pixels.length === expected && Array.from({ length: height }, (_, row) => pixels[row * stride]).every((filter) => filter <= 4);
      } catch {
        return false;
      }
    }
    offset = end + 4;
  }
  return false;
}

async function verifyPreviewFonts(source, bytes, stderr) {
  if (!stderr.trim()) return;
  if (process.platform === 'win32' && startupAliases(stderr)) {
    try {
      // Poppler's Windows setup checks global aliases, including fonts the selected page never uses.
      const [catalogue, substitutions] = await Promise.all([
        run(source.fonts, [...source.range, '-'], bytes),
        run(source.fonts, [...source.range, '-subst', '-'], bytes),
      ]);
      const files = windowsPreviewFontFiles(stderr, catalogue, substitutions);
      if (files?.every(localAbsolute)) {
        await Promise.all(files.map((file) => access(file, constants.R_OK)));
        return;
      }
    } catch {
      // A missing utility or inaccessible substitute provides no proof for this page.
    }
    throw new Error('The original PDF page uses display fonts this installation could not verify. Check the verified original.');
  }
  throw new Error('The original PDF page could not be rendered.');
}

export async function readPdfRowPage(bytes, page, render) {
  if (!Number.isSafeInteger(page) || page < 1 || page > maxPdfPages) throw new Error('Choose an original PDF page number.');
  const source = await popplerPages(bytes, page);
  if (source.warning) throw new Error(source.warning);
  const [{ point, regions, hasImage }] = source.pages;
  if (hasImage || !fullUprightPage(source.info, point)) {
    throw new Error('This page has images, rotation or cropping that requires review in the original PDF.');
  }
  const rows = isolatedPairs(regions);
  await access(source.tool, constants.X_OK).catch(() => { throw new Error('Install pdftoppm alongside the configured Poppler reader to view the page.'); });
  if (!render) return { point, rows, version: source.version };
  const { stdout, stderr } = await run(source.tool, [...source.range, '-cropbox', '-scale-to', String(previewSize), '-png', '-singlefile', '-'], bytes, true);
  if (!validPdfPreview(stdout, point)) throw new Error('The original PDF page could not be rendered.');
  await verifyPreviewFonts(source, bytes, stderr);
  return { point, rows, version: source.version, png: stdout.toString('base64') };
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
    const uncertainLines = pending || overlappingRows(lines) || lines.some(({ box, text }) =>
      !usableBox(box, width, height) || noisyText(text));
    if (lines.length && uncertainLines) {
      view.warn(`Reading order, characters, or columns could not be verified on PDF page ${point.page}.`);
    }
    addTextRegion(view, point, lines, uncertainLines);
    tables.forEach((table, i) => pdfGrid(view, table, i + 1, point, pending));
  });
  return '1/pdfplumber-' + version;
}

export async function readPdf(bytes, view) {
  if (!bytes.subarray(0, 8).toString('ascii').startsWith('%PDF-')) throw new Error('Wrong PDF signature');
  const python = process.env.ASTRA_PDF_PYTHON;
  return python ? plumber(python, bytes, view) : poppler(bytes, view);
}
