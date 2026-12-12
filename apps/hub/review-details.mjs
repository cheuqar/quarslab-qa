import { rejectedReadbackInputs } from '../../engine/execution.mjs';
import { linkedCheckFindings } from '../../engine/contracts.mjs';

export const browserJournalId = 'execution-events';

export const proofLimitLabels = Object.freeze({
  record_state_unproven: 'The available screens do not establish whether the record was saved. No authorized storage evidence is available.',
  legacy_response_limit: 'The original design review flagged an unresolved limitation. The response establishes what appeared on screen. Whether the record was saved remains unknown.',
  trigger_inputs_unproven: 'The field was visible, but the input that led to this result was not verified. Use a separate check for pre-submit values and compare screens from before and after submission to verify the result.',
  read_context_unproven: 'The review could not verify which existing record was selected or whether the required context applied to the opened page. Check the earlier pages and recorded navigation.',
  start_document_unproven: 'The original observation and log did not verify the authorized starting document and its required identifying fields.',
  read_outcome_unproven: 'The measured page did not establish the title or the exact labeled field used in the review.',
});

export const observationScopeLabels = Object.freeze({
  browser_response: 'Submission response shown in the browser. Confirm separately whether the record was saved.',
  browser_observation: 'Page or field shown in the browser.',
  pre_submit_form: 'Field values shown before submission.',
  same_record_readback: 'Reopen the same record using the reference issued during this run.',
});

export function needsBrowserJournal(plan, review) {
  return Boolean(review?.conditions?.readContext?.length || (plan?.sameRecordLookup && review &&
    (review.readbackFields?.length || (review.verdict === 'pass' && (plan.sameRecordLookup.readbackCheckId === review.checkId
      || plan.sameRecordLookup.binding === 'issued_reference' && plan.sameRecordLookup.saveCheckId === review.checkId)))));
}

export function checkProofScope({ design, designReview, execution, check, review, result }) {
  const findings = linkedCheckFindings(design, designReview, check.id);
  const response = review?.observation?.id && execution?.actions?.some(action => action.status === 'performed' && action.write &&
    review?.observation?.id === action.afterEvidenceId);
  const issue = result?.issues?.find(item => item.checkId === check.id)?.code;
  let limit = null;
  if (issue === 'input_requires_trigger_snapshot') limit = 'trigger_inputs_unproven';
  if (['missing_read_context', 'unverified_read_context', 'read_context_outside_navigation'].includes(issue)) {
    limit = 'read_context_unproven';
  }
  if (issue === 'unverified_start_document') limit = 'start_document_unproven';
  if (issue === 'unverified_read_outcome') limit = 'read_outcome_unproven';
  if (issue === 'unproven_legacy_response_expectation' || response && !check.evidenceScope && review?.verdict === 'pass'
      && findings.some(finding => finding.severity === 'advisory')) limit = 'legacy_response_limit';
  if (check.evidenceScope === 'record_absence' || findings.some(finding => finding.kind === 'unproven_expectation')) {
    limit = 'record_state_unproven';
  }
  return { findings, limit, observationScope: response ? 'browser_response' : check.evidenceScope ?? null };
}

export function readbackReviewDetails(run, artifactDir) {
  return rejectedReadbackInputs({ design: run.design?.result?.data, execution: run.execution?.result?.data,
    authorization: run.authorization, artifactDir }, run.executionReview?.result?.data);
}

export function readbackReviewText({ label, entered, displayed }) {
  const visible = value => value === '' ? '(blank)' : `"${value}"`;
  return `Before submission, ${visible(label)} was ${visible(entered)}. The confirmation and reopened record show ${visible(displayed)}. The independent review could not verify that the two values are equivalent. Ask the site owner for authorized access to the field display rules or stored value before reviewing again.`;
}
