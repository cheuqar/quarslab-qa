import { attr, child, children, elements, officePart, openPackage, plain, relationships } from './ooxml.mjs';

const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const strictOffice = 'http://purl.oclc.org/ooxml/officeDocument/relationships';
const word = /^http:\/\/(?:schemas\.openxmlformats\.org\/wordprocessingml\/2006\/main|purl\.oclc\.org\/ooxml\/wordprocessingml\/main)$/u;
const spreadsheet = /^http:\/\/(?:schemas\.openxmlformats\.org\/spreadsheetml\/2006\/main|purl\.oclc\.org\/ooxml\/spreadsheetml\/main)$/u;

export function inline(text) {
  return text.replace(/[\r\n\t]/gu, (char) => ({ '\r': '\\r', '\n': '\\n', '\t': '\\t' })[char]);
}

function problem(condition) {
  if (!condition) throw new Error('Unsupported native structures');
}

function hasWordMarkup(node, names, space = node.space) {
  return (node.space === space && names.includes(node.name)) ||
    elements(node).some((item) => hasWordMarkup(item, names, space));
}

const visibilityMarkup = ['vanish', 'webHidden', 'specVanish'];
const styleReferences = ['pStyle', 'rStyle', 'tblStyle'];

function readStyleVisibility(pkg, part, space) {
  const styleParts = [...relationships(pkg, part, { optional: true }).values()].filter(({ type }) =>
    type === office + '/styles' || type === strictOffice + '/styles');
  if (!styleParts.length) return { styled: true, global: false };
  problem(styleParts.length === 1 && styleParts[0].part);
  const styles = pkg.xml(styleParts[0].part);
  problem(styles?.name === 'styles' && styles.space === space);
  const styled = hasWordMarkup(styles, visibilityMarkup);
  const global = styled && elements(styles).some((item) => item.space === space && (
    (item.name === 'docDefaults' && hasWordMarkup(item, visibilityMarkup)) ||
    (item.name === 'style' && ['true', '1', 'on'].includes(attr(item, 'default', space)) &&
      hasWordMarkup(item, [...visibilityMarkup, 'basedOn']))
  ));
  return { styled, global };
}

function hasPolicyMarkup(node) {
  if (node.name === 'rPr') {
    return elements(node).some((item) => [...visibilityMarkup, 'rPrChange'].includes(item.name));
  }
  if (['ins', 'del', 'moveFrom', 'moveTo', 'pPrChange', 'txbxContent', 'object',
    'drawing', 'pict', 'sdt', 'fldSimple', 'fldChar', 'instrText', 'AlternateContent',
    'footnoteReference', 'endnoteReference', 'sym'].includes(node.name)) return true;
  return elements(node).some(hasPolicyMarkup);
}

function wordParagraph(p) {
  function pieces(node) {
    if (node.space !== p.space) return '';
    if (node.name === 't') return plain(node);
    if (node.name === 'tab') return '\t';
    if (node.name === 'br' || node.name === 'cr') return '\n';
    if (node.name === 'noBreakHyphen') return '‑';
    if (['p', 'r', 'hyperlink', 'smartTag', 'ins', 'moveTo', 'sdt', 'sdtContent', 'fldSimple'].includes(node.name)) {
      return elements(node).map(pieces).join('');
    }
    return '';
  }
  return { value: pieces(p), uncertain: hasPolicyMarkup(p) };
}

const renderedCells = (cells) => cells.map((cell) => {
  return cell.headers?.length ? `${cell.headers.map(inline).join(' / ')}: ${inline(cell.value)}` : inline(cell.value);
}).join(' | ');

function wordTable(table, number, add, warn, visibility) {
  const rows = [];
  const grid = children(child(table, 'tblGrid'), 'gridCol').length;
  const physicalRows = children(table, 'tr');
  const hasWrappedRows = elements(table).some(({ name }) => !['tblPr', 'tblGrid', 'tr'].includes(name));
  const tableVisibility = visibility.global || (visibility.styled && child(child(table, 'tblPr'), 'tblStyle'));
  for (const row of physicalRows) {
    const properties = child(row, 'trPr');
    const before = child(properties, 'gridBefore');
    const after = child(properties, 'gridAfter');
    let uncertain = hasWrappedRows || Boolean(before || after || tableVisibility) || hasPolicyMarkup(row) ||
      (visibility.styled && hasWordMarkup(row, styleReferences)) ||
      elements(row).some(({ name }) => !['trPr', 'tc', 'tblPrEx'].includes(name));
    let column = 1 + (Number(attr(before, 'val', table.space)) || 0);
    const cells = children(row, 'tc').map((cell) => {
      const properties = child(cell, 'tcPr');
      const span = child(properties, 'gridSpan');
      const width = span ? Number(attr(span, 'val', table.space)) : 1;
      problem(Number.isSafeInteger(width) && width > 0 && width <= 16384 && column > 0);
      uncertain ||= Boolean(child(properties, 'vMerge') || child(properties, 'hMerge')) ||
        elements(cell).some(({ name }) => !['p', 'tcPr'].includes(name));
      const paragraphs = children(cell, 'p').map(wordParagraph);
      const value = paragraphs.map((p) => p.value).join('\n');
      const result = { columnStart: column, columnEnd: column + width - 1, value };
      column += width;
      return result;
    });
    const marker = child(properties, 'tblHeader');
    const marked = Boolean(marker) && !['false', '0', 'off'].includes(attr(marker, 'val', table.space));
    rows.push({ marked, cells, uncertain: uncertain || (grid > 0 && column - 1 !== grid) });
  }
  if (!rows.length) {
    warn('A Word table has rows or columns that could not be verified.');
    return;
  }
  const firstData = rows.findIndex((row) => !row.marked);
  const headerCount = firstData === -1 ? rows.length : Math.max(firstData, 1);
  const headerRows = rows.slice(0, headerCount);
  const leaf = headerRows.at(-1);
  const validHeaders = !headerRows.some(({ uncertain }) => uncertain) &&
    leaf.cells.length > 1 &&
    leaf.cells.every(({ columnStart, columnEnd, value }) => columnStart === columnEnd && value.trim()) &&
    new Set(leaf.cells.map(({ value }) => value)).size === leaf.cells.length;
  rows.forEach(({ cells, uncertain }, index) => {
    if (index >= headerCount && validHeaders) {
      const headersFor = (cell) => headerRows.map((header, headerIndex) => {
        const label = header.cells.find(({ columnStart, columnEnd }) =>
          columnStart <= cell.columnStart && columnEnd >= cell.columnEnd);
        return label && { row: headerIndex + 1, ...label };
      });
      cells = cells.map((cell) => {
        const headerCells = headersFor(cell);
        uncertain ||= headerCells.some((header) => !header?.value.trim()) || leaf.cells.length !== cells.length;
        return { ...cell, headers: headerCells.filter(Boolean).map(({ value }) => value), headerCells };
      });
    } else if (index >= headerCount) {
      uncertain = true;
    }
    // Header-only rows are useful to browse. Rule excerpts cite the complete data row.
    if (uncertain) warn('Some Word tables have visibility, revisions, fields, merged cells, or headings that require checking in the original.');
    add(renderedCells(cells), uncertain || index < headerCount ? null :
      { kind: 'docx-row', table: number, row: index + 1, cells });
  });
}

export function readWord(bytes, view) {
  const pkg = openPackage(bytes);
  const part = officePart(pkg, 'word');
  const root = pkg.xml(part);
  problem(root?.name === 'document' && word.test(root.space));
  const body = child(root, 'body');
  problem(body);
  const visibility = readStyleVisibility(pkg, part, root.space);
  let paragraph = 0;
  let table = 0;
  for (const item of elements(body)) {
    if (item.space === root.space && item.name === 'p') {
      const { value, uncertain } = wordParagraph(item);
      const visibilityUncertain = visibility.global || (visibility.styled && hasWordMarkup(item, styleReferences));
      paragraph++;
      if (uncertain) view.warn('Some Word paragraphs contain revisions, fields, or images that require checking in the original.');
      if (visibilityUncertain) view.warn('Check the original to see whether paragraph styles hide any text.');
      view.add(inline(value), value.trim() && !uncertain && !visibilityUncertain ?
        { kind: 'docx-paragraph', part, paragraph } : null);
    } else if (item.space === root.space && item.name === 'tbl') {
      table++;
      wordTable(item, table, (text, loc) => view.add(text, loc && { ...loc, part }), view.warn, visibility);
    } else if (item.name !== 'sectPr' || item.space !== root.space) {
      view.warn('Check the original for unsupported structures in the Word document body.');
    }
  }
  if (children(child(body, 'sectPr'), 'headerReference').length || children(child(body, 'sectPr'), 'footerReference').length) {
    view.warn('The reading view omits Word headers and footers.');
  }
}

function addressParts(ref) {
  const match = /^([A-Z]{1,3})([1-9]\d{0,6})$/u.exec(ref ?? '');
  problem(match);
  const column = [...match[1]].reduce((value, letter) => value * 26 + letter.charCodeAt(0) - 64, 0);
  const row = Number(match[2]);
  problem(column <= 16384 && row <= 1048576);
  return { column, row };
}

function richString(node) {
  const basic = children(node, 't');
  const runs = children(node, 'r');
  problem(basic.length <= 1 && !(basic.length && runs.length));
  return basic.length ? plain(basic[0]) : runs.map((run) => plain(child(run, 't'))).join('');
}

// OOXML ST_Xstring escapes are decoded once, so a literal _xNNNN_ survives _x005F_ escaping.
const unescapeCell = (value) => value.replace(/_x([0-9a-f]{4})_/giu, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)));

function cellValue(cell, type, strings) {
  const raw = child(cell, 'v');
  const value = plain(raw);
  if (type === 's') {
    problem(/^\d+$/u.test(value) && Number(value) < strings.length);
    return strings[Number(value)];
  }
  if (type === 'inlineStr') return unescapeCell(richString(child(cell, 'is')));
  if (type === 'str') return unescapeCell(value);
  return value;
}

function cellInfo(cell, strings, styles) {
  const cellAddress = attr(cell, 'r');
  const position = addressParts(cellAddress);
  const type = attr(cell, 't') ?? 'n';
  const rawFormula = child(cell, 'f');
  const value = cellValue(cell, type, strings);
  const style = attr(cell, 's') ?? '0';
  const standardNumber = styles.length ? styles[Number(style)]?.numberFormat === '0' : style === '0';
  const unsupportedValue = !['s', 'inlineStr', 'n', 'b', 'str'].includes(type) ||
    /[\x00-\x08\x0b\x0c\x0e-\x1f]|[\ud800-\udfff]/u.test(value) ||
    (type === 'n' && value && (!standardNumber || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/u.test(value))) ||
    (type === 'b' && !['0', '1'].includes(value));
  const base = { cell: cellAddress, ...position, type };
  if (!rawFormula) return { ...base, value, uncertain: Boolean(unsupportedValue) };
  const formula = plain(rawFormula);
  const formulaKind = attr(rawFormula, 't') ?? 'normal';
  const cachedValue = child(cell, 'v') && value.length ? value : null;
  const expression = formula ? '=' + formula : null;
  return {
    ...base, formula: expression, formulaKind, cachedValue, cachedType: type, uncertain: true,
    value: `${expression ?? '[' + formulaKind + ' formula not expanded]'} [${cachedValue === null ? 'no cached value' : 'saved cached value: ' + cachedValue}]`,
  };
}

function parseMerge(range) {
  const [start, end, extra] = (range ?? '').split(':');
  problem(!extra && end);
  const a = addressParts(start);
  const b = addressParts(end);
  problem(a.column <= b.column && a.row <= b.row);
  return { range, left: a.column, right: b.column, first: a.row, last: b.row };
}

function worksheet(root, name, sheetIndex, part, strings, styles, hidden, view) {
  problem(root?.name === 'worksheet' && spreadsheet.test(root.space));
  const merges = children(child(root, 'mergeCells'), 'mergeCell').map((node) => parseMerge(attr(node, 'ref')));
  problem(merges.length <= 5000);
  const rawRows = children(child(root, 'sheetData'), 'row');
  const hasExplicitRange = Boolean(child(root, 'tableParts') || child(root, 'autoFilter'));
  const hiddenColumns = children(child(root, 'cols'), 'col')
    .filter((col) => ['true', '1'].includes(attr(col, 'hidden')))
    .map((col) => [Number(attr(col, 'min')), Number(attr(col, 'max'))]);
  const seen = new Set();
  let previousNumber = 0;
  let totalCells = 0;
  const rows = rawRows.map((row) => {
    const number = Number(attr(row, 'r'));
    problem(Number.isSafeInteger(number) && number > previousNumber && number <= 1048576);
    previousNumber = number;
    const rowStyles = new Map();
    const cells = children(row, 'c').map((cell) => {
      problem(++totalCells <= 40000);
      const info = cellInfo(cell, strings, styles);
      problem(info.row === number && !seen.has(info.cell));
      seen.add(info.cell);
      rowStyles.set(info.column, styles[Number(attr(cell, 's') ?? '0')]);
      return info;
    }).sort((a, b) => a.column - b.column).filter(({ value }) => value.length);
    const hiddenRow = hidden || ['1', 'true'].includes(attr(row, 'hidden')) ||
      cells.some((cell) => hiddenColumns.some(([a, b]) => cell.column >= a && cell.column <= b));
    return { number, cells, styles: rowStyles, hidden: hiddenRow };
  });

  const headerLike = (row) => row && !row.hidden && row.cells.length > 1 &&
    row.cells.every(({ type, uncertain, value }) => !uncertain && ['s', 'str', 'inlineStr'].includes(type) &&
      /\p{L}/u.test(value)) && new Set(row.cells.map(({ value }) => value)).size === row.cells.length;
  const sameColumns = (one, two) => one?.cells.length === two?.cells.length &&
    one.cells.every((cell, index) => cell.column === two.cells[index].column);
  function sparseHeading(candidate, row) {
    if (hasExplicitRange || !candidate.startsBlock || row.hidden || row.cells.length < 2 ||
        merges.some(({ first, last }) => candidate.number >= first && candidate.number <= last)) return false;
    const headingColumns = new Set(candidate.cells.map(({ column }) => column));
    const style = candidate.styles.get(row.cells[0].column)?.headingStyle;
    return Boolean(style) && row.cells.every(({ column, uncertain }) => !uncertain && headingColumns.has(column) &&
      candidate.styles.get(column)?.headingStyle === style && row.styles.get(column)?.bold === false);
  }
  let header;
  let headerColumns = new Map();
  let sparse = false;
  let ambiguousWidth = false;
  let group;
  let previous;
  for (const row of rows) {
    if (!row.cells.length) continue;
    const adjacent = previous && row.number === previous.number + 1;
    row.startsBlock = !adjacent;
    if (!adjacent) ambiguousWidth = false;
    const covered = sparse && row.cells.every(({ column }) => headerColumns.has(column));
    if (!adjacent || !(covered || sameColumns(header, row))) {
      if (adjacent && sparse) ambiguousWidth = true;
      header = undefined;
      group = undefined;
      sparse = false;
      if (adjacent && !ambiguousWidth && headerLike(previous)) {
        sparse = !sameColumns(previous, row) && sparseHeading(previous, row);
        if (sparse || sameColumns(previous, row)) {
          [header, group] = [previous, previous.groupCandidate];
        } else if (previous.startsBlock) {
          // A width change without reliable headings cannot turn the next data row into a header.
          ambiguousWidth = true;
        }
      }
      headerColumns = new Map(header?.cells.map((cell) => [cell.column, cell]));
    }
    const relevantMerges = merges.filter(({ first, last }) => row.number >= first && row.number <= last);
    const possibleGroup = previous && row.number === previous.number + 1 &&
      merges.some(({ first, last, left, right }) => previous.number === first && first === last && right > left) &&
      !previous.hidden && previous.cells.length > 1 && previous.cells.every((cell) => !cell.uncertain);
    row.groupCandidate = possibleGroup ? previous : undefined;
    const labels = (cell) => {
      const member = headerColumns.get(cell.column);
      const parent = group?.cells.find((entry) => entry.column === cell.column ||
        merges.some(({ first, last, left, right }) =>
          first === group.number && last === first && entry.column === left && cell.column >= left && cell.column <= right));
      return [parent, member].filter(Boolean).map(({ cell, value }) => ({ cell, value }));
    };
    const mapped = row.cells.map((cell) => {
      const headerCells = labels(cell);
      const mergedRange = relevantMerges.find(({ left, right }) => cell.column >= left && cell.column <= right);
      return { ...cell, ...(mergedRange ? { mergedRange: mergedRange.range } : {}),
        ...(headerCells.length ? { headers: headerCells.map(({ value }) => value), headerCells } : {}) };
    });
    const pending = row.hidden || relevantMerges.some(({ first, last }) => first !== last) ||
      mapped.some(({ uncertain }) => uncertain);
    const displayed = mapped.map((entry) => {
      const heading = entry.headers?.map(inline).join(' / ');
      return `${entry.cell}${heading ? ' ' + heading : ''}: ${inline(entry.value)}`;
    }).join(' | ');
    if (pending) view.warn('Some Excel rows require checking in the original for hidden content, merged rows, formatting, or formula values. They are excluded from automatic citations. Formulas and cached values are read from the file as saved.');
    if (!header && mapped.length > 1) view.warn('Some Excel rows lack matching column headings. Check the listed cell references in the original.');
    const located = !pending && (mapped.length === 1 || Boolean(header));
    view.add(`${name} ${displayed}`, located ?
      { kind: mapped.length === 1 ? 'xlsx-cell' : 'xlsx-row', sheet: name, sheetIndex, part, row: row.number,
        ...(mapped.length === 1 ? { cell: mapped[0].cell } : {}), cells: mapped } : null);
    previous = row;
  }
}

export function readWorkbook(bytes, view) {
  const pkg = openPackage(bytes);
  const part = officePart(pkg, 'excel');
  const root = pkg.xml(part);
  problem(root?.name === 'workbook' && spreadsheet.test(root.space));
  const related = relationships(pkg, part);
  function resource(type) {
    const parts = [...related.values()].filter((entry) => [office, strictOffice].some((ns) => entry.type === ns + '/' + type));
    problem(parts.length <= 1 && (!parts.length || parts[0].part));
    return parts.length ? pkg.xml(parts[0].part) : undefined;
  }
  const strings = children(resource('sharedStrings'), 'si').map((entry) => unescapeCell(richString(entry)));
  const styleSheet = resource('styles');
  const fonts = children(child(styleSheet, 'fonts'), 'font');
  const fills = children(child(styleSheet, 'fills'), 'fill');
  const styles = children(child(styleSheet, 'cellXfs'), 'xf').map((entry) => {
    const fontId = attr(entry, 'fontId');
    const fillId = attr(entry, 'fillId');
    const fontBold = child(fonts[Number(fontId)], 'b');
    const bold = ['1', 'true'].includes(attr(entry, 'applyFont')) && Boolean(fontBold) &&
      !['0', 'false', 'off'].includes(attr(fontBold, 'val'));
    const solid = attr(child(fills[Number(fillId)], 'patternFill'), 'patternType') === 'solid';
    const headingStyle = bold && solid && ['1', 'true'].includes(attr(entry, 'applyFill')) ? `${fontId}:${fillId}` : undefined;
    return { numberFormat: attr(entry, 'numFmtId') ?? '0', bold, headingStyle };
  });
  const sheets = children(child(root, 'sheets'), 'sheet');
  problem(sheets.length > 0 && sheets.length <= 256);
  const names = new Set();
  const usedParts = new Set();
  for (const [index, sheet] of sheets.entries()) {
    const name = attr(sheet, 'name');
    const id = attr(sheet, 'id', office) ?? attr(sheet, 'id', strictOffice);
    const target = related.get(id);
    problem(name && !names.has(name));
    names.add(name);
    if (!target?.part || ![office, strictOffice].some((ns) => target.type === ns + '/worksheet')) {
      view.warn('Some Excel sheet types or relationships could not be verified.');
      continue;
    }
    problem(!usedParts.has(target.part));
    usedParts.add(target.part);
    const state = attr(sheet, 'state') ?? 'visible';
    worksheet(pkg.xml(target.part), name, index + 1, target.part, strings, styles, state !== 'visible', view);
  }
}
