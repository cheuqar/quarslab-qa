import { comparableFieldName, digest, isText, requireContract } from './contracts.mjs';

export const noteReference = ({ id, version, digest }) => ({ id, version, digest });

function projection({ id, version, digest, text, concept, label }) {
  return { id, version, digest, text, ...(concept !== undefined ? { concept, label } : {}) };
}

// Only the Hub can establish project, site, version history and remaining
// authority. Match its current selection against the frozen pins and the
// reduced disclosure before using any of the submitted guidance.
export function checkedNotes(context, { research = false, execution = false } = {}) {
  const { design, designReview, testerNotes = [], testerNoteRefs, checkAuthority } = context;
  const refs = design?.testerNoteRefs ?? testerNoteRefs ?? [];
  if (!refs.length && !testerNotes.length && !testerNoteRefs?.length && !designReview?.testerNoteRefs?.length
      && !context.execution?.testerNoteRefs?.length) return [];
  requireContract(Array.isArray(testerNotes) && testerNotes.length && typeof checkAuthority === 'function'
    && testerNotes.every(note => isText(note?.id) && Number.isSafeInteger(note.version) && note.version > 0
      && /^[0-9a-f]{64}$/u.test(note.digest) && isText(note.text)
      && (note.concept === undefined && note.label === undefined || isText(note.concept) && isText(note.label)))
    && new Set(testerNotes.map(note => note.id)).size === testerNotes.length,
  'Select distinct current tester notes from the project before using guidance.');
  const notes = testerNotes.map(projection);
  const pins = digest(notes.map(noteReference));
  const current = checkAuthority();
  requireContract(pins === digest(refs) && (!testerNoteRefs || pins === digest(testerNoteRefs))
    && Array.isArray(current) && digest(current.map(projection)) === digest(notes),
  'The selected tester notes no longer match the saved versions. Review the current project notes.');
  if (research) return notes;
  const plan = design?.testCase;
  requireContract(pins === digest(design?.testerNoteRefs ?? []) && (plan?.readTarget || plan?.documentObservation)
    && !plan.sameRecordLookup && plan.checks.every(check => check.evidenceScope === 'browser_observation'),
  'Tester guidance requires a pinned read-only record or starting document.');
  if (execution) {
    const { reviewDigest, ...decision } = designReview ?? {};
    requireContract(designReview?.verdict === 'proceed' && designReview.designDigest === design.digest
      && reviewDigest === digest(decision) && pins === digest(designReview.testerNoteRefs ?? [])
      && context.authorization?.allowWrites === false && !context.authorization.allowSameRecordLookup
      && (!context.execution || pins === digest(context.execution.testerNoteRefs ?? [])
        && context.execution.terminal !== 'effect_unknown'),
    'Execution and review require the same independently reviewed guidance and read-only permission.');
  }
  checkNoteFields(plan, notes);
  return notes;
}

// The Hub can reject an incompatible choice against an existing case before
// authoring starts. The engine still checks the freshly generated plan.
export function checkNoteFields(plan, notes) {
  const fields = plan.readTarget ? plan.checks.map(({ concept, fieldRole }) => ({ concept, fieldRole }))
    : plan.documentObservation.outcomes.map(({ label }) => ({ concept: label }));
  const subjects = plan.readTarget?.subjects ?? plan.testData.map(data => data.name);
  const mapped = notes.filter(note => note.concept);
  for (const key of ['concept', 'label']) {
    const names = mapped.map(note => comparableFieldName(note[key]));
    requireContract(names.every(Boolean) && new Set(names).size === mapped.length,
      'Each business field needs one distinct approved caption.');
  }
  for (const { concept, label } of mapped) {
    const named = name => comparableFieldName(name) === comparableFieldName(concept);
    const matches = name => name && comparableFieldName(name) === comparableFieldName(label);
    requireContract(fields.filter(field => named(field.concept)).length === 1 && !subjects.some(matches)
      && !fields.some(field => !named(field.concept) && (matches(field.concept) || matches(field.fieldRole))),
    'A tester note must identify a single measured field without replacing an identifier or another check.');
  }
}
