import { createHash } from 'node:crypto';

export class StageError extends Error {
  constructor(code, message, status = 'failed') {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export function requireContract(condition, message) {
  if (!condition) throw new StageError('contract_mismatch', message);
}

export function isText(value) {
  return typeof value === 'string' && Boolean(value.trim());
}

export const comparableFieldName = name => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

export function startingDocumentFields({ documentObservation, testData }) {
  if (!documentObservation) return;
  return {
    heading: documentObservation.heading,
    subjectFields: testData.map(({ name, value }) => ({ label: name, value })),
    outcomeFields: documentObservation.outcomes,
  };
}

export function documentAdmission(authorization, document, approvedIdentity) {
  const { url, sitePolicy, allowWrites, allowedActions } = authorization ?? {};
  if (allowWrites !== false || !Array.isArray(allowedActions) || allowedActions.length || !sitePolicy) return false;
  if (!URL.canParse(url)) return false;
  const start = new URL(url);
  const login = sitePolicy.login;
  if (approvedIdentity && (sitePolicy.revision !== approvedIdentity.revision
      || login?.accountValue !== approvedIdentity.account || login?.role !== approvedIdentity.role)) return false;
  return start.origin === sitePolicy.origin && sitePolicy.startPaths?.includes(start.pathname)
    && (document.account === undefined || login?.accountValue === document.account)
    && (document.role === undefined || login?.role === document.role);
}

export function readAdmission(authorization, target) {
  const { url, sitePolicy, allowWrites } = authorization ?? {};
  if (allowWrites !== false || !URL.canParse(url) || !sitePolicy) return false;
  const start = new URL(url);
  return start.origin === sitePolicy.origin && sitePolicy.startPaths?.includes(start.pathname)
    && (target.account === undefined || sitePolicy.login?.accountValue === target.account)
    && (target.role === undefined || sitePolicy.login?.role === target.role);
}

export const checkEvidenceScopes = Object.freeze([
  'browser_observation', 'pre_submit_form', 'same_record_readback', 'record_absence',
]);

export function linkedCheckFindings(design, designReview, checkId) {
  return designReview?.designDigest === design?.digest ?
    (designReview?.findings ?? []).filter(finding => finding.checkId === checkId) : [];
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
}

export function digest(value) {
  return createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
}

export function parseModelJSON(raw) {
  let value;
  try {
    const cleaned = raw.trim();
    const fenced = /^\x60\x60\x60(?:json)?\s*([\s\S]*?)\s*\x60\x60\x60$/i.exec(cleaned);
    value = JSON.parse(fenced ? fenced[1] : cleaned);
  } catch {
    throw new StageError('invalid_model_json', 'The model returned an invalid JSON object.');
  }
  requireContract(value && typeof value === 'object' && !Array.isArray(value), 'Expected a JSON object from the model.');
  return value;
}

export function strictSources(sources) {
  const map = new Map();
  for (const source of sources ?? []) {
    const { startLine, endLine, startColumn, endColumn } = source.locator ?? {};
    requireContract(isText(source.id) && !map.has(source.id)
      && (isText(source.version) || Number.isSafeInteger(source.version))
      && /^[a-f0-9]{64}$/.test(source.sha256 ?? '') && isText(source.text)
      && Number.isSafeInteger(startLine) && Number.isSafeInteger(endLine) && startLine > 0
      && endLine - startLine + 1 === source.text.split('\n').length
      && (startColumn === undefined && endColumn === undefined || startLine === endLine
        && Number.isSafeInteger(startColumn) && startColumn >= 1 && Number.isSafeInteger(endColumn)
        && endColumn - startColumn + 1 === source.text.length),
    'The supplied source excerpt is missing a version, exact line span, or source digest.');
    map.set(source.id, source);
  }
  return map;
}

export function citations(rows, sources) {
  requireContract(Array.isArray(rows) && rows.length > 0, 'A source-grounded claim must cite the original lines.');
  return rows.map(row => {
    const source = sources.get(row.id);
    const { startLine, endLine } = row.locator ?? {};
    requireContract(source && Number.isSafeInteger(startLine) && Number.isSafeInteger(endLine)
      && startLine >= source.locator.startLine && endLine >= startLine && endLine <= source.locator.endLine
      && isText(row.quote), 'A citation does not point to an exact supplied source span.');
    const excerpt = source.text.split('\n')
      .slice(startLine - source.locator.startLine, endLine - source.locator.startLine + 1).join('\n');
    requireContract(excerpt.includes(row.quote), 'The quoted text differs from the supplied source lines.');
    if (source.evidence) {
      const first = excerpt.indexOf(row.quote);
      requireContract(source.text.indexOf(row.quote, source.text.indexOf(row.quote) + 1) === -1,
        'The external quotation repeats in the source excerpt. Include the distinguishing context.');
      // Local reader rows have distinct verified locations. An external search hit may still be ambiguous.
      if (source.upstream || !source.evidence.locations?.length) {
        const sameDocument = [...sources.values()].filter((other) => other.id !== source.id &&
          other.documentId === source.documentId && (other.locator.endLine < startLine || other.locator.startLine > endLine));
        requireContract(!sameDocument.some((other) => other.text.includes(row.quote)),
          'The external quotation appears in more than one original location. Include the distinguishing context.');
      }
      const line = startLine + excerpt.slice(0, first).split('\n').length - 1;
      requireContract(line === startLine && line + row.quote.split('\n').length - 1 === endLine,
        'The cited line range must identify the exact occurrence of the external quotation.');
    }
    const locator = { startLine, endLine };
    if (source.locator.startColumn !== undefined) {
      const start = source.locator.startColumn + excerpt.indexOf(row.quote);
      locator.startColumn = start;
      locator.endColumn = start + row.quote.length - 1;
    }
    return {
      id: source.id, version: source.version, documentId: source.documentId,
      locator, quote: row.quote, sha256: source.sha256
    };
  });
}

export function requireCurrentDesign(design) {
  requireContract(design && isText(design.digest), 'The saved design is unavailable.');
  const { digest: expected, ...content } = design;
  requireContract(digest(content) === expected, 'The saved design or expected outcomes changed.');
}

export function uniqueItems(items, map, message) {
  requireContract(Array.isArray(items) && items.length > 0, message);
  const mapped = items.map(map);
  requireContract(new Set(mapped.map(item => item.id)).size === mapped.length, message);
  return mapped;
}
