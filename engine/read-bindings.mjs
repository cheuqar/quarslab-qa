import { comparableFieldName, isText, requireContract } from './contracts.mjs';
import { noteReference } from './tester-notes.mjs';

// Only presentation words and identifier spelling can change. Never compare a
// candidate outcome value to the expected answer, even to break a tie.
function words(label) {
  return label.replace(/([\p{Ll}\d])([\p{Lu}])/gu, '$1 $2').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

function key(label) {
  const parts = words(label);
  if (parts.length && /^(id|identifier|number|no|ref|reference)$/u.test(parts.at(-1))) parts[parts.length - 1] = 'id';
  return parts.join(' ');
}

// A column can omit the identifier suffix. Preserve the entire entity name,
// including qualifiers. Count all candidate labels before testing any value.
function entity(label) {
  return key(label).replace(/ id$/u, '');
}

function fieldKeys(fields, name) {
  const wanted = entity(name);
  return fields.filter(item => wanted && isText(item?.label) && entity(item.label) === wanted);
}

function exactSubject(field, { name, value }) {
  if (field.value !== value) return false;
  if (key(field.label) === key(name)) return true;
  // Short labels alone cannot identify an ordinary name or description.
  return /\p{N}/u.test(value) && /^[\p{L}\p{N}][\p{L}\p{N}._:/-]*$/u.test(value);
}

function subjectData(plan) {
  const names = plan.readTarget.subjects.map(entity);
  if (names.includes('') || new Set(names).size !== names.length) return [];
  return plan.readTarget.subjects.map(name => plan.testData.find(data => data.name === name));
}

function rowMatch(control, subjects) {
  let matched = false;
  for (const subject of subjects) {
    const fields = fieldKeys(control.rowFields ?? [], subject.name);
    if (!fields.length) continue;
    if (fields.length !== 1) return 'ambiguous';
    if (!exactSubject(fields[0], subject)) return 'conflict';
    matched = true;
  }
  return matched ? 'match' : 'unknown';
}

export function checkReadAction(plan, observation, control, action) {
  if (!plan.readTarget) return;
  const subjects = subjectData(plan);
  requireContract(subjects.length, 'Subject identifiers must name distinct entities.');
  if (action.type === 'fill') {
    requireContract(!action.value || subjects.some(item => item.value === action.value),
      'Search only with one of the approved subject identifiers.');
  }
  if (action.type !== 'click' && action.type !== 'press') return;
  const peers = observation.controls.filter(item => item.role === control.role && comparableFieldName(item.name) === comparableFieldName(control.name));
  const result = rowMatch(control, subjects);
  requireContract(result !== 'conflict' && result !== 'ambiguous', 'This row conflicts with the frozen subject. Choose the correct visible row or stop.');
  if (peers.length > 1) {
    const candidates = peers.map(item => rowMatch(item, subjects));
    requireContract(result === 'match' && !candidates.includes('ambiguous') && candidates.filter(item => item === 'match').length === 1,
      'Repeated controls require exactly one row matching the frozen subject. Stop if that row is ambiguous.');
  }
}

const caption = value => words(value).filter(word => !['the', 'shown', 'displayed', 'visible'].includes(word)).join(' ');

export function describesRole(concept, fieldRole) {
  return isText(concept) && isText(fieldRole) && isText(caption(fieldRole))
    && (' ' + caption(concept) + ' ').includes(' ' + caption(fieldRole) + ' ');
}

function captionCandidates(concept, fields, fieldRole) {
  if (!isText(concept)) return [];
  const wanted = caption(concept);
  if (!wanted) return [];
  // A shorter role may be supplied by the independently reviewed design.
  // A runtime label may never introduce or silently remove a business qualifier.
  const short = describesRole(concept, fieldRole) ? caption(fieldRole) : undefined;
  return fields.filter(field => {
    if (!isText(field.label)) return false;
    const name = caption(field.label);
    return name === wanted || name === short || (field.section && caption(field.section + ' ' + field.label) === wanted);
  });
}

export function captionBinding(concept, fields, fieldRole) {
  const matches = captionCandidates(concept, fields, fieldRole);
  if (matches.length !== 1) return;
  const [match] = matches;
  const wanted = caption(concept);
  const short = describesRole(concept, fieldRole) ? caption(fieldRole) : undefined;
  const shortened = caption(match.label) === short && short !== wanted;
  if (shortened && fields.some(field => field !== match && isText(field.label) &&
      (' ' + caption(field.label) + ' ').includes(' ' + short + ' '))) return;
  return { label: match.label, ...(match.section ? { section: match.section } : {}),
    method: match.label === concept ? 'literal' : shortened ? 'reviewed_role' : 'unique_caption' };
}

// A note can supply a missing name, never a choice between competing fields.
// Resolve labels first. No expected result, observed value or model verdict
// participates in this choice, even when a different field contains a match.
function measuredCaption(concept, fields, fieldRole, notes, exact = false) {
  const equivalent = (a, b) => isText(a) && comparableFieldName(a) === comparableFieldName(b);
  const original = exact ? fields.filter(field => equivalent(field.label, concept)) : undefined;
  const native = exact ? original.length === 1 && original[0].label === concept && { label: concept, method: 'literal' }
    : captionBinding(concept, fields, fieldRole);
  const proposed = notes.filter(note => equivalent(note.concept, concept));
  if (!proposed.length) return native;
  if (proposed.length !== 1) return;
  const [note] = proposed;
  const aliases = fields.filter(field => equivalent(field.label, note.label) ||
    isText(field.label) && caption(field.label) === caption(note.label));
  if (!aliases.length) return native;
  if (aliases.length !== 1 || aliases[0].label !== note.label) return;
  const [field] = aliases;
  const direct = original ?? captionCandidates(concept, fields, fieldRole);
  if (direct.length) return direct.length === 1 && direct[0] === field ? native : undefined;
  return { label: field.label, ...(field.section ? { section: field.section } : {}),
    method: 'tester_note', testerNote: noteReference(note) };
}

function inSection(field, evidence, heading, subjects, concept) {
  return !field.section || [heading, ...(evidence.topHeadings ?? [])].includes(field.section)
    || subjects.some(item => fieldKeys(evidence.recordFields, item.name).some(key => key.section === field.section))
    || caption(field.section + ' ' + field.label) === caption(concept);
}

// The caller first checks the original journal, single page, heading, sign-in
// and every exact subject field. Allow aliases only on the measured outcomes.
export function documentBindings(plan, evidence, notes) {
  const { heading, outcomes } = plan.documentObservation;
  const fields = evidence.recordFields ?? [];
  return outcomes.flatMap(({ checkId, label: concept }) => {
    const match = measuredCaption(concept, fields, undefined, notes, true);
    if (!match) return [];
    const field = fields.find(item => item.label === match.label);
    if (match.testerNote && (plan.testData.some(item => entity(item.name) === entity(match.label))
        || !inSection(field, evidence, heading, plan.testData, concept))) return [];
    if (typeof field.value !== 'string') return [];
    return [{ checkId, concept, source: 'labeled_field', ...match, quote: field.label + '\n' + field.value }];
  });
}

function verifySubject({ name, value }, steps) {
  const selected = [];
  for (const { evidence, control } of steps) {
    const row = fieldKeys(control?.rowFields ?? [], name);
    const candidates = row.length ? row : fieldKeys(evidence.recordFields ?? [], name);
    if (candidates.length > 1 || candidates.length && !exactSubject(candidates[0], { name, value })) return;
    if (row.length) selected.push({ evidenceId: evidence.id, label: row[0].label, control: control.name });
    // An earlier row cannot identify a later detail page on its own.
    if (!control && candidates.length && evidence.id === steps.at(-1).evidence.id) {
      return { name, evidenceId: evidence.id, source: 'labeled_field', label: candidates[0].label, value,
        ...(selected.length ? { selected } : {}) };
    }
  }
}

// Routes are reconstructed from checked originals and the worker journal. An
// untrusted review can choose a binding but cannot supply its record or value.
export function readBindings(plan, navigation, observations, notes = []) {
  const available = new Map();
  if (!plan.readTarget) return available;
  const { heading } = plan.readTarget;
  const subjects = subjectData(plan);
  for (const [outcome, earlier] of navigation) {
    const evidence = observations.get(outcome);
    if (heading && evidence.title !== heading && (evidence.topHeadings ?? evidence.headings)?.filter(text => text === heading).length !== 1) continue;
    const steps = [...earlier.map(({ evidenceId, target }) => {
      const page = observations.get(evidenceId);
      return { evidence: page, control: page.controls.find(item => item.ref === target) };
    }), { evidence }];
    const readContext = subjects.map(item => verifySubject(item, steps));
    if (!readContext.length || readContext.some(item => !item)) continue;
    const fields = evidence.recordFields ?? [];
    for (const check of plan.checks) {
      const match = measuredCaption(check.concept, fields, check.fieldRole, notes);
      if (!match || subjects.some(item => entity(item.name) === entity(match.label))) continue;
      const field = fields.find(item => item.label === match.label && item.section === match.section);
      if (match.testerNote && plan.checks.some(other => other.id !== check.id &&
        captionCandidates(other.concept, [field], other.fieldRole).length)) continue;
      if (!inSection(field, evidence, heading, subjects, check.concept)) continue;
      if (typeof field.value !== 'string') continue;
      available.set('B' + (available.size + 1), { checkId: check.id, readContext,
        navigationEvidenceIds: earlier.map(item => item.evidenceId),
        observation: { id: evidence.id, source: 'labeled_field', label: field.label, quote: field.label + '\n' + field.value,
          concept: check.concept, ...match,
          ...(check.fieldRole ? { fieldRole: check.fieldRole } : {}), ...(heading ? { heading } : {}) } });
    }
  }
  // If two eligible pages disagree, withhold all alternatives for the guided
  // check. A reviewer cannot choose the page that supports a preferred result.
  const guided = new Set([...available.values()].filter(row => row.observation.testerNote).map(row => row.checkId));
  for (const checkId of guided) {
    const options = [...available].filter(([, row]) => row.checkId === checkId);
    const first = options[0][1].observation;
    if (options.some(([, { observation }]) => observation.quote !== first.quote || observation.section !== first.section)) {
      for (const [handle] of options) available.delete(handle);
    }
  }
  return available;
}
