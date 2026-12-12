import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { comparableFieldName, digest, documentAdmission, isText, linkedCheckFindings, readAdmission, requireContract, requireCurrentDesign,
  StageError, startingDocumentFields } from './contracts.mjs';
import { checkReadAction, documentBindings, readBindings } from './read-bindings.mjs';
import { checkedNotes } from './tester-notes.mjs';
import { allowsRequest, canUseRecordReference } from '../workers/browser/policy.mjs';

const ACTIONS = new Set(['click', 'fill', 'select', 'check', 'uncheck', 'press', 'reopen']);
const RUN_WATCHDOG_MS = 45 * 60 * 1000;
const MAX_REPEATED_STATE = 6;
const BROWSER_ARTIFACT = /^browser\/[a-z0-9][a-z0-9_.-]*$/;

function requireAuthorizedRun(context) {
  const { authorization, design, designReview, project, run } = context;
  requireCurrentDesign(design);
  requireContract(authorization?.runId === run.id && authorization.projectId === project.id
    && design.runId === run.id && design.projectId === project.id && run.projectId === project.id
    && design.digest === authorization.designDigest && designReview?.designDigest === design.digest
    && designReview.verdict === 'proceed' && Array.isArray(authorization.allowedActions)
    && authorization.allowedActions.every(action => ACTIONS.has(action)), 'Execution requires a current design, independent review and matching authorization.');
  let url;
  try {
    url = new URL(authorization.url);
  } catch {
    throw new StageError('invalid_target', 'The authorized target URL is invalid.', 'blocked');
  }
  requireContract(['http:', 'https:'].includes(url.protocol) && !url.username && !url.password
    && !url.search && !url.hash, 'The authorized target must be an ordinary web address without a credential or query.');
  if (design.testCase.readTarget) {
    requireContract(readAdmission(authorization, design.testCase.readTarget),
      'Reading an existing record requires a registered entry page, read-only authorization and any specified sign-in.');
  }
  if (design.testCase.documentObservation) {
    requireContract(documentAdmission(authorization, design.testCase.documentObservation, design.approvedDocumentIdentity),
      'This case requires its registered starting page and any specified account, with no browser actions or saving.');
  }
  if (design.testCase.sameRecordLookup) {
    requireContract(authorization.allowSameRecordLookup === true && authorization.allowWrites === true
      && authorization.sitePolicy?.origin === url.origin && authorization.allowedActions.includes('fill')
      && authorization.allowedActions.some(action => action === 'click' || action === 'press'),
    'The reviewed same-record lookup requires explicit authorization to save once and read back the new record.');
  }
}

function observationView(snapshot) {
  return {
    id: snapshot.evidence?.id ?? snapshot.id, url: snapshot.url, title: snapshot.title,
    text: snapshot.text, controls: snapshot.controls, recordFields: snapshot.recordFields, headings: snapshot.headings, topHeadings: snapshot.topHeadings
  };
}

function stableView(snapshot) {
  return {
    url: snapshot.url, title: snapshot.title, text: snapshot.text,
    controls: snapshot.controls.map(({ ref, ...state }) => state)
  };
}

function indexCheckRows(rows, checks) {
  const known = new Set(checks.map(check => check.id));
  const byId = new Map();
  let unidentified = 0;
  for (const row of rows) {
    if (!known.has(row?.checkId)) {
      unidentified++;
      continue;
    }
    byId.set(row.checkId, byId.has(row.checkId) ? null : row);
  }
  return { byId, unidentified };
}

function observationIssue(row, snapshots) {
  if (row === undefined) return 'missing_check';
  if (row === null) return 'duplicate_check';
  if (!['observed', 'unobserved'].includes(row.status)) return 'invalid_status';
  if (!isText(row.observed)) return 'missing_description';
  if (!validEvidenceIds(row.evidenceIds, snapshots)
    || (row.status === 'observed' ? row.evidenceIds.length === 0 : row.evidenceIds.length > 0)) return 'invalid_snapshot_reference';
  return null;
}

function executionProposal(value, plan, allowed, observation, observedIds, sameRecordInputs) {
  if (value.done === true) {
    requireContract(!value.action && Array.isArray(value.checks),
      'Completion needs a checks array and cannot request another browser action.');
    const { byId, unidentified } = indexCheckRows(value.checks, plan.checks);
    const issues = [];
    const checks = plan.checks.map(({ id: checkId }) => {
      const row = byId.get(checkId);
      const code = observationIssue(row, observedIds);
      if (code) {
        issues.push({ checkId, code });
        return { checkId, status: 'unobserved', observed: 'The executor did not provide a usable observation for this check.', evidenceIds: [] };
      }
      const { status, observed, evidenceIds } = row;
      return { checkId, status, observed, evidenceIds };
    });
    if (unidentified) issues.push({ code: 'unknown_check', count: unidentified });
    if (issues.length) {
      return { checks, issues, reason: 'The executor supplied an incomplete or invalid check summary. The original evidence is available for independent review.' };
    }
    return { checks, reason: isText(value.reason) ? value.reason : undefined };
  }
  const action = value.action;
  requireContract(allowed.includes(action?.type), 'That action is outside the approved operation scope.');
  if (Object.hasOwn(action, 'issuedReference')) {
    const choice = sameRecordInputs.find(input => action.target === input.target
      && action.issuedReference?.sourceEvidenceId === input.sourceEvidenceId && action.issuedReference?.label === input.label);
    requireContract(action.type === 'fill' && !Object.hasOwn(action, 'value') && choice,
      'Select one offered sameRecordInputs entry and supply its exact target, sourceEvidenceId and label without a value.');
    const { target, sourceEvidenceId, label } = choice;
    return { action: { type: 'fill', target, value: choice.value, issuedReference: { sourceEvidenceId, label } } };
  }
  if (action.type === 'reopen') return { action: { type: 'reopen' } };
  const control = observation.controls.find(control => control.ref === action.target);
  requireContract(control && control.sensitive !== true, 'The action requires a current, visible, non-sensitive control.');
  checkReadAction(plan, observation, control, action);
  if (action.type === 'fill') {
    requireContract(typeof action.value === 'string' && (action.value === ''
      || plan.testData.some(({ value }) => value === action.value)), 'Fill values must be literal synthetic test data from the frozen case.');
  }
  if (action.type === 'select') {
    requireContract(control.options?.some(option => !option.disabled && option.name === action.value),
      'Choose a current enabled option by its exact visible label.');
  }
  if (action.type === 'press') {
    requireContract(isText(action.value), 'Press requires a key allowed by the browser worker.');
  }
  const takesValue = ['fill', 'select', 'press'].includes(action.type);
  return { action: { type: action.type, target: action.target, ...(takesValue ? { value: action.value } : {}) } };
}

function successfulSave(action, observation, spec, origin) {
  const quote = spec.confirmationQuote;
  return action?.status === 'performed' && action.afterEvidenceId === observation?.id && action.write?.rendered === true
    && action.write.state === 'responded' && action.write.httpStatus >= 200 && action.write.httpStatus < 300
    && action.write.url === observation.url && new URL(observation.url).origin === origin
    && Array.isArray(observation.recordFields)
    && (quote ? observation.text.split('\n').some(line => line.trim() === quote) : spec.binding === 'issued_reference');
}

// Without source-defined wording, corroborate one new identifier with an
// actual submitted field and its labeled echo. A response is not persistence.
function issuedProof(plan, policy, save, source, prior, lookup) {
  const candidates = source.recordFields.filter(canUseRecordReference);
  if (candidates.length !== 1 || !prior.length || !lookup || !policy.writePaths.includes(new URL(source.url).pathname)
      || !allowsRequest(policy, lookup.action, 'GET', false)
      || (policy.issuedReferencePath && lookup.action !== policy.origin + policy.issuedReferencePath)
      || (policy.login && (lookup.action !== policy.origin + policy.login.lookupPath
        || lookup.parameter !== policy.login.lookupParameter || candidates[0].label !== policy.login.referenceLabel))) return false;
  const [{ value, label }] = candidates;
  if (plan.testData.some(item => item.value === value) || prior.some(row => row.text.split(/\s+/u).includes(value)
      || row.controls.some(control => control.value === value) || row.recordFields?.some(field => field.value === value))) return false;
  const submitted = prior.find(row => row.id === save.beforeEvidenceId);
  return submitted?.controls.some(control => {
    if (control.sensitive || !isText(control.value) || !isText(control.name) || label === control.name
        || !plan.testData.some(data => data.value === control.value)
        || submitted.controls.filter(item => item.name === control.name).length !== 1) return false;
    return exactRecordField(source, control.name)?.value === control.value;
  });
}

async function recordInputs(context, execution, before) {
  const lookup = context.design.testCase.sameRecordLookup;
  if (!lookup || execution.actions.some(row => row.issuedReference || row.action.issuedReference)) return [];
  const writes = execution.actions.filter(row => row.write);
  if (writes.length !== 1) return [];
  const [save] = writes;
  const source = execution.observations.find(row => row.id === save.afterEvidenceId);
  const current = execution.observations.at(-1);
  const origin = context.authorization.sitePolicy.origin;
  if (!source || source.sequence >= current.sequence || before.url === source.url || new URL(before.url).origin !== origin
      || !allowsRequest(context.authorization.sitePolicy, before.url, 'GET', false)) return [];
  const options = before.controls.filter(control => control.lookup && control.sensitive === false && control.value === ''
    && allowsRequest(context.authorization.sitePolicy, control.lookup.action, 'GET', false));
  if (!options.length) return [];
  const [confirmed, lookupPage] = await Promise.all([
    verifiedObservation(context.artifactDir, source, source.evidence),
    verifiedObservation(context.artifactDir, current, current.evidence)
  ]);
  if (!confirmed || !successfulSave(save, confirmed, lookup, origin)) return [];
  if (!lookupPage || lookupPage.url !== before.url || digest(lookupPage.controls) !== digest(before.controls)) return [];
  const prior = execution.observations.slice(0, source.sequence - 1);
  const originals = lookup.binding === 'issued_reference'
    ? await Promise.all(prior.map(row => verifiedObservation(context.artifactDir, row, row.evidence))) : [];
  if (originals.some(row => !row)) return [];
  const choices = options.flatMap(control => {
    if (lookup.binding === 'issued_reference'
        && !issuedProof(context.design.testCase, context.authorization.sitePolicy, save, confirmed, originals, control.lookup)) return [];
    if (before.controls.filter(item => item.name === control.name).length !== 1) return [];
    const fields = confirmed.recordFields.filter(field => field.label === control.name);
    if (fields.length !== 1 || !canUseRecordReference(fields[0])) return [];
    const { label, value } = fields[0];
    if (context.design.testCase.testData.some(data => data.value === value)
        || prior.some(observation => observation.text.split(/\s+/).includes(value) || observation.controls.some(item => item.value === value)
          || observation.recordFields?.some(item => item.value === value))) return [];
    return [{ target: control.ref, sourceEvidenceId: confirmed.id, label, value }];
  });
  return choices.length === 1 ? choices : [];
}

function validEvidenceIds(value, references) {
  return Array.isArray(value) && new Set(value).size === value.length && value.every(id => isText(id) && references.has(id));
}

export async function executeBrowser(context, browser, ask) {
  requireAuthorizedRun(context);
  const { authorization, design, run, artifactDir } = context;
  // A caption note proposes only the label pair. Keep its free prose away
  // from the measurement. Procedural hints can inform read-only navigation.
  const testerNotes = checkedNotes(context, { execution: true }).map(({ text, ...note }) =>
    note.concept ? note : { ...note, text });
  requireContract(isAbsolute(artifactDir ?? ''), 'Execution requires the run-owned artifact directory.');
  const watchdog = AbortSignal.timeout(RUN_WATCHDOG_MS);
  const signal = context.signal ? AbortSignal.any([context.signal, watchdog]) : watchdog;
  const execution = {
    schema: 'astra-qa/execution/1', designDigest: design.digest, projectId: design.projectId,
    runId: run.id, authorizationDigest: digest(authorization), terminal: 'blocked',
    ...(testerNotes.length ? { testerNoteRefs: design.testerNoteRefs } : {}),
    checks: design.testCase.checks.map(check => ({
      checkId: check.id, status: 'unobserved', observed: 'Execution did not collect a named observation.', evidenceIds: []
    })),
    observations: [], actions: [], artifacts: []
  };
  const artifacts = new Map();
  const snapshots = new Set();
  function preserveArtifact(artifact) {
    if (!artifact) return;
    const existing = artifacts.get(artifact.id);
    if (existing?.sha256 === artifact.sha256 && existing?.path === artifact.path && existing) return;
    requireContract(!existing, 'A browser artifact identity referred to different originals.');
    artifacts.set(artifact.id, artifact);
    context.onProgress?.({ artifact });
  }
  let session;
  let failure;
  try {
    context.checkAuthority?.();
    session = await browser.open({
      url: authorization.url, runId: run.id, allowedActions: authorization.allowedActions,
      allowWrites: authorization.allowWrites === true, allowSameRecordLookup: Boolean(design.testCase.sameRecordLookup)
        || Boolean(authorization.sitePolicy?.login && authorization.allowWrites),
      policy: authorization.sitePolicy, artifactDir, signal, credentials: context.credentials,
      checkAuthority: context.checkAuthority,
      onArtifact: preserveArtifact
    });
    execution.browserSession = session.id;
    context.onProgress?.({ sessionId: session.id });
    let repeats = 0;
    let previousState;
    let lookupPending = false;
    while (true) {
      signal.throwIfAborted();
      const snapshot = await session.observe();
      const before = observationView(snapshot);
      snapshots.add(before.id);
      const priorAction = execution.actions.at(-1);
      if (priorAction && !priorAction.afterEvidenceId) priorAction.afterEvidenceId = before.id;
      execution.observations.push({
        ...before, sequence: execution.observations.length + 1, evidence: snapshot.evidence, screenshot: snapshot.screenshot
      });
      preserveArtifact(snapshot.evidence);
      preserveArtifact(snapshot.screenshot);
      context.onProgress?.({
        observation: { id: before.id, sequence: execution.observations.length, url: before.url, evidence: snapshot.evidence, screenshot: snapshot.screenshot },
        ...(priorAction ? { lastAction: priorAction } : {})
      });
      if (execution.terminal === 'effect_unknown') {
        // Preserve this read-only state without inviting the agent to repeat the mutation.
        break;
      }
      const state = digest(stableView(snapshot));
      repeats = state === previousState ? repeats + 1 : 0;
      previousState = state;
      if (repeats >= MAX_REPEATED_STATE) {
        execution.reason = 'Browser execution stopped after the same state persisted across actions. Review recorded actions and observations.';
        break;
      }
      const earlier = execution.observations.slice(0, -1);
      const sameRecordInputs = await recordInputs(context, execution, before);
      const decision = await ask('browser-execution', {
        scenario: design.scenario, plan: design.testCase,
        ...(testerNotes.length ? { testerNotes } : {}),
        ...(design.boundary ? { boundaryCase: design.boundary } : {}),
        authorized: { target: authorization.url, actions: authorization.allowedActions, writes: authorization.allowWrites === true, rationale: authorization.rationale },
        current: before, recentObservations: earlier.slice(-8).map(observationView),
        snapshotIndex: execution.observations.map(({ id, sequence }) => ({ id, sequence })),
        actionHistory: execution.actions,
        ...(design.testCase.sameRecordLookup ? {
          sameRecordInputs: sameRecordInputs.map(({ target, sourceEvidenceId, label }) => ({ target, sourceEvidenceId, label })),
          lookupPending
        } : {})
      }, value => executionProposal(value, design.testCase, authorization.allowedActions, snapshot, snapshots, sameRecordInputs), signal);
      context.checkAuthority?.();
      if (decision.checks) {
        execution.checks = decision.checks;
        if (decision.issues) execution.closeoutIssues = decision.issues;
        else if (decision.checks.some(check => check.status === 'observed')) execution.terminal = 'complete';
        execution.reason = decision.reason;
        break;
      }
      const pendingAction = { action: decision.action, beforeEvidenceId: before.id, status: 'pending',
        mayWrite: authorization.allowWrites === true && ['click', 'press'].includes(decision.action.type) };
      context.onProgress?.({ pendingAction });
      let receipt;
      try {
        receipt = await session.act(decision.action);
      } catch {
        receipt = { status: pendingAction.mayWrite ? 'effect_unknown' : 'interrupted', message: 'Browser action response interrupted.' };
      }
      const recordedAction = {
        ...pendingAction, status: receipt.status, message: receipt.message, write: receipt.write,
        ...(receipt.issuedReference ? { issuedReference: receipt.issuedReference } : {}),
        ...(receipt.lookup ? { lookup: receipt.lookup } : {}),
        control: before.controls.find(control => control.ref === decision.action.target)?.name,
        workerSequence: receipt.sequence, at: receipt.at
      };
      if (receipt.issuedReference && receipt.status === 'performed') lookupPending = true;
      if (receipt.lookupAttempted) lookupPending = false;
      execution.actions.push(recordedAction);
      context.onProgress?.({ action: recordedAction, pendingAction: null });
      if (receipt.status === 'effect_unknown') {
        execution.terminal = 'effect_unknown';
        execution.reason = receipt.message ?? 'The browser worker could not establish the effect of the last action.';
      }
      if (receipt.status === 'scope_blocked' || receipt.status === 'interrupted') {
        execution.reason = receipt.message;
        execution.diagnostic = receipt.status === 'scope_blocked' ? receipt.code ?? 'record_scope_unverified' : 'browser_interrupted';
        break;
      }
    }
  } catch (error) {
    failure = error;
    execution.diagnostic ??= context.signal?.aborted ? 'stopped'
      : error.code === 'decision_unavailable' ? error.code
      : ['authentication_failed', 'account_scope_unverified', 'sensitive_page', 'blocked_request', 'blocked_redirect', 'tls_error', 'timed_out', 'site_unreachable']
        .find(code => typeof error?.message === 'string' && error.message.endsWith(`(${code}).`));
    execution.reason ??= context.signal?.aborted ? 'The run was cancelled.'
      : error instanceof StageError || error.receipt ? error.message : 'The browser execution stopped before completion.';
  } finally {
    if (session) {
      try {
        const closure = await session.close();
        execution.closure = { status: closure.status, media: closure.media ?? [] };
        for (const artifact of closure.artifacts) preserveArtifact(artifact);
        if (closure.status === 'effect_unknown') execution.terminal = 'effect_unknown';
        // Stop may interrupt a successful POST before its intended readback. Preserve the
        // original action and let read-only reconciliation establish the record separately.
        if (execution.terminal !== 'complete' && (context.signal?.aborted || failure?.code === 'decision_unavailable')
            && !execution.actions.some(action => action.lookup?.state === 'responded')
            && execution.actions.some(action => action.write && action.write.httpStatus >= 200 && action.write.httpStatus < 300)) {
          execution.terminal = 'effect_unknown';
        }
        if (closure.status !== 'closed' && closure.status !== 'effect_unknown') execution.terminal = 'blocked';
      } catch {
        execution.closure = { status: 'unverified' };
        if (execution.terminal !== 'effect_unknown') execution.terminal = 'blocked';
        execution.reason ??= 'Browser worker closure or final artifact transfer could not be verified.';
      }
    }
    execution.artifacts = [...artifacts.values()];
  }
  if (execution.terminal === 'complete') return execution;
  for (const check of execution.checks) {
    if (check.status !== 'unobserved') continue;
    const lookup = design.testCase.sameRecordLookup;
    const saveOrReadback = [lookup?.saveCheckId, lookup?.readbackCheckId].includes(check.checkId);
    const write = execution.actions.findLast(action => action.write || action.status === 'effect_unknown');
    const last = execution.actions.at(-1);
    const blocker = execution.terminal === 'effect_unknown' && (saveOrReadback || !lookup)
      ? { code: 'write_effect_unknown', evidenceIds: [write?.beforeEvidenceId, write?.afterEvidenceId].filter(Boolean) }
      : ['record_scope_unverified', 'record_lookup_missing'].includes(execution.diagnostic) && (!lookup || check.checkId === lookup.readbackCheckId)
        ? { code: execution.diagnostic, evidenceIds: [last?.beforeEvidenceId].filter(Boolean) }
        : { code: execution.diagnostic ?? 'observation_unavailable', evidenceIds: [] };
    check.blockedBy = blocker;
  }
  const code = execution.terminal === 'effect_unknown' ? 'effect_unknown'
    : failure?.receipt || failure?.code === 'decision_unavailable' ? failure.code : 'execution_blocked';
  const err = new StageError(code, execution.reason ?? 'The browser workflow could not complete.', 'blocked');
  err.data = execution;
  throw err;
}

async function verifiedArtifact(artifactDir, artifact) {
  if (!artifact || !BROWSER_ARTIFACT.test(artifact.path)) return;
  try {
    const original = await readFile(join(artifactDir, artifact.path));
    if (createHash('sha256').update(original).digest('hex') === artifact.sha256
        && (!Number.isSafeInteger(artifact.bytes) || original.length === artifact.bytes)) return original;
  } catch {
    // Missing and altered evidence remain unavailable to the reviewer.
  }
}

async function verifiedObservation(artifactDir, observation, artifact) {
  if (artifact?.mime !== 'application/json' || artifact.id !== observation.id
      || observation.evidence?.id !== artifact.id || observation.evidence.sha256 !== artifact.sha256) return;
  const original = await verifiedArtifact(artifactDir, artifact);
  if (!original) return;
  try {
    const value = JSON.parse(original);
    if (!Array.isArray(value.controls) || typeof value.text !== 'string' || typeof value.url !== 'string'
        || !Number.isSafeInteger(observation.sequence) || observation.sequence < 1) return;
    return { ...observationView({ ...value, id: artifact.id }), sequence: observation.sequence, sha256: artifact.sha256 };
  } catch {
    // Malformed evidence remains unavailable to the reviewer.
  }
}

async function verifiedObservations(context) {
  const byId = new Map(context.execution.artifacts.map(artifact => [artifact.id, artifact]));
  const rows = await Promise.all(context.execution.observations.map(observation =>
    verifiedObservation(context.artifactDir, observation, byId.get(observation.id))));
  return rows.filter(Boolean);
}

function evidenceTimeline(execution, observations) {
  const byId = new Map(observations.map(row => [row.id, row]));
  return execution.actions.flatMap(({ action, status, write, issuedReference, lookup, beforeEvidenceId, afterEvidenceId, workerSequence, at }) => {
    const before = byId.get(beforeEvidenceId);
    const after = byId.get(afterEvidenceId);
    if (!before || !after || after.sequence !== before.sequence + 1) return [];
    const control = before.controls.find(item => item.ref === action.target);
    if (!control && action.type !== 'reopen') return [];
    return [{
      type: action.type, control: control?.name, controlRole: control?.role, target: action.target, input: action.value,
      ...(issuedReference ? { issuedReference } : {}), ...(lookup ? { lookup } : {}),
      status, write, beforeEvidenceId, afterEvidenceId, workerSequence, at
    }];
  });
}

async function executionEvents({ artifactDir, execution }) {
  const journal = await verifiedArtifact(artifactDir, execution.artifacts.find(artifact => artifact.id === 'execution-events'));
  if (!journal) return null;
  try {
    const events = journal.toString('utf8').trimEnd().split('\n').map(line => JSON.parse(line));
    return events.every(event => event && typeof event.kind === 'string') ? events : null;
  } catch {
    return null;
  }
}

function recordedAction(events, action) {
  const event = events[action.workerSequence - 1];
  const before = events.slice(0, action.workerSequence - 1).findLast(entry => entry.kind === 'observation');
  const after = events.slice(action.workerSequence).find(entry => entry.kind === 'observation' || entry.kind === 'action');
  return event?.sequence === action.workerSequence && event.kind === 'action' && event.type === action.type
    && event.target === action.target && event.status === 'performed' && action.status === event.status
    && before?.evidenceId === action.beforeEvidenceId && after?.evidenceId === action.afterEvidenceId
    && digest([event.write, event.issuedReference, event.lookup]) === digest([action.write, action.issuedReference, action.lookup]);
}

async function recordEvidence(context, observations, actions) {
  const spec = context.design.testCase.sameRecordLookup;
  if (!spec) return null;
  const { authorization, execution } = context;
  if (authorization?.allowSameRecordLookup !== true || !authorization.sitePolicy
      || digest(authorization) !== execution.authorizationDigest) return null;
  const events = await executionEvents(context);
  if (!events) return null;
  if (events[0]?.kind !== 'open' || events[0].runId !== execution.runId || events[0].url !== authorization.url
      || events[0].allowSameRecordLookup !== true || events.filter(event => event.kind === 'write-intent').length !== 1) return null;
  const writes = actions.filter(action => action.write);
  const fills = actions.filter(action => action.issuedReference);
  const reads = actions.filter(action => action.lookup);
  if (writes.length !== 1 || fills.length !== 1 || reads.length !== 1) return null;
  const [save] = writes;
  const [fill] = fills;
  const [read] = reads;
  const source = observations.get(fill.issuedReference.sourceEvidenceId);
  const filled = observations.get(fill.afterEvidenceId);
  const outcome = observations.get(read.afterEvidenceId);
  if (!source || !filled || !outcome || ![save, fill, read].every(action => recordedAction(events, action))
      || !successfulSave(save, source, spec, authorization.sitePolicy.origin)
      || source.sequence >= observations.get(fill.beforeEvidenceId).sequence || filled.id !== read.beforeEvidenceId
      || read.lookup.state !== 'responded' || read.lookup.url !== outcome.url
      || !allowsRequest(authorization.sitePolicy, outcome.url, 'GET', false)
      || read.lookup.label !== fill.issuedReference.label || read.lookup.sourceEvidenceId !== source.id) return null;
  const { label } = fill.issuedReference;
  const from = source.recordFields.filter(field => field.label === label);
  const input = filled.controls.filter(control => control.name === label && !control.sensitive && control.lookup?.action === outcome.url);
  if (from.length !== 1 || !canUseRecordReference(from[0]) || input.length !== 1 || input[0].value !== from[0].value
      || fill.input !== from[0].value) return null;
  if (spec.binding === 'issued_reference') {
    const prior = [...observations.values()].filter(row => row.sequence < source.sequence);
    if (prior.length !== source.sequence - 1 || authorization.allowWrites !== true || events[0].allowWrites !== true
        || !issuedProof(context.design.testCase, authorization.sitePolicy, save, source, prior, input[0].lookup)) return null;
  }
  const result = outcome.recordFields?.filter(field => field.label === label);
  const matches = read.lookup.httpStatus >= 200 && read.lookup.httpStatus < 300 && result?.length === 1 && result[0].value === from[0].value;
  return { sourceEvidenceId: source.id, saveInputsEvidenceId: save.beforeEvidenceId, filledEvidenceId: filled.id,
    readbackEvidenceId: outcome.id, label, value: from[0].value, matches: Boolean(matches) };
}

async function readOnlyNavigation(context, observations, actions) {
  const result = new Map();
  const { authorization, design, execution } = context;
  const plan = design.testCase;
  const target = plan.readTarget;
  if (authorization?.allowWrites !== false || !(target ? readAdmission(authorization, target) : authorization.allowedActions?.includes('click'))
      || !authorization.sitePolicy || plan.sameRecordLookup
      || !plan.testData.length || !plan.checks.some(check => check.evidenceScope === 'browser_observation')
      || digest(authorization) !== execution.authorizationDigest || actions.some(action => action.write)) return result;
  const events = await executionEvents(context);
  const open = events?.[0];
  if (open?.kind !== 'open' || open.runId !== execution.runId || open.url !== authorization.url
      || open.allowWrites !== false || events.some(event => event.kind === 'write-intent')) return result;
  const start = observations.get(events.find(event => event.kind === 'observation')?.evidenceId);
  if (start?.sequence !== 1 || start.url !== authorization.url) return result;
  if (target && (events.at(-1)?.kind !== 'close' || events.at(-1).unknownWrite !== false
      || events.some((event, index) => event.sequence !== index + 1)
      || !verifiedIdentity(authorization.sitePolicy.login, events, events.find(event => event.kind === 'observation'), authorization.sitePolicy.origin)
      || events.filter(event => event.kind === 'observation').some(event => observations.get(event.evidenceId)?.url !== event.url))) return result;
  result.set(start.id, []);
  for (const action of actions) {
    const before = observations.get(action.beforeEvidenceId);
    const after = observations.get(action.afterEvidenceId);
    if (target) {
      if (!authorization.allowedActions.includes(action.type)) continue;
      if (action.type === 'reopen') {
        if (after.url === authorization.url && recordedAction(events, action)) result.set(after.id, []);
        continue;
      }
      if (!['click', 'press', 'fill', 'select', 'check', 'uncheck'].includes(action.type)) continue;
      if (before.url === after.url) {
        if (['click', 'press'].includes(action.type)) {
          const change = events[action.workerSequence]?.samePageChange;
          if (change?.beforeEvidenceId !== before.id || change.actionSequence !== action.workerSequence
              || !change.changes?.some(key => ['headings', 'recordFields', 'title'].includes(key)
                && digest([before[key]]) !== digest([after[key]]))) continue;
        } else if (digest(stableView(before)) === digest(stableView(after))) continue;
      }
      const control = before.controls.find(item => item.ref === action.target);
      try { checkReadAction(plan, before, control, { type: action.type, value: action.input }); } catch { continue; }
    } else if (before.url === after.url || action.type !== 'click' || action.controlRole !== 'link') continue;
    if (!result.has(before.id)
        || !allowsRequest(authorization.sitePolicy, before.url, 'GET', false)
        || !allowsRequest(authorization.sitePolicy, after.url, 'GET', false) || !recordedAction(events, action)) continue;
    result.set(after.id, [...result.get(before.id), { evidenceId: before.id, link: action.control, target: action.target }]);
  }
  if (!target) result.delete(start.id);
  return result;
}

function exactRecordField(evidence, label) {
  const comparable = comparableFieldName(label);
  const matches = (evidence.recordFields ?? []).filter(field => isText(field?.label) && comparableFieldName(field.label) === comparable);
  if (matches.length === 1 && matches[0].label === label && typeof matches[0].value === 'string') return matches[0];
}

function verifiedIdentity(login, events, observed, origin) {
  if (!login) return true;
  const identity = events.find(entry => entry.kind === 'identity-verified');
  if (!identity || identity.sequence >= observed.sequence) return false;
  return login.mode === 'preset' ? identity.account === login.accountValue && identity.role === login.role
    && identity.url === origin + login.identityPath : identity.label === login.accountLabel && identity.workspace === login.accountValue;
}

async function documentEvidence(context, observations, notes) {
  const { authorization, design, execution } = context;
  const { documentObservation, preconditions, sameRecordLookup } = design.testCase;
  if (!documentObservation) return;
  if (preconditions.length || sameRecordLookup || !documentAdmission(authorization, documentObservation, design.approvedDocumentIdentity)
      || digest(authorization) !== execution.authorizationDigest || execution.actions.length || execution.observations.length !== 1
      || observations.size !== 1) return null;
  const events = await executionEvents(context);
  const open = events?.[0];
  if (open?.kind !== 'open' || open.runId !== execution.runId || open.url !== authorization.url || open.allowWrites !== false
      || events.at(-1)?.kind !== 'close' || events.at(-1).unknownWrite !== false
      || events.some((event, index) => event.sequence !== index + 1 || ['action', 'write-intent'].includes(event.kind))) return null;
  const observed = events.filter(event => event.kind === 'observation');
  if (observed.length !== 1 || observed[0].url !== authorization.url
      || !verifiedIdentity(authorization.sitePolicy.login, events, observed[0], authorization.sitePolicy.origin)) return null;
  const evidence = observations.get(observed[0].evidenceId);
  if (evidence?.sequence !== 1 || evidence.url !== authorization.url) return null;
  const { heading, subjectFields } = startingDocumentFields(design.testCase);
  if (evidence.title !== heading && (evidence.topHeadings ?? evidence.headings)?.filter(value => value === heading).length !== 1) return null;
  if (!subjectFields.length || subjectFields.some(({ label, value }) => exactRecordField(evidence, label)?.value !== value)) return null;
  return { id: evidence.id,
    ...(notes.length ? { outcomes: documentBindings(design.testCase, evidence, notes) } : {}),
    readContext: subjectFields.map(({ label, value }) => ({
      name: label, evidenceId: evidence.id, source: 'labeled_field', label, value,
    })) };
}

function consistentMapping(observation, proof) {
  if (!proof.testerNote && observation.testerNote === undefined) return true;
  return (observation.testerNote === undefined || digest(observation.testerNote) === digest(proof.testerNote ?? null))
    && (observation.concept === undefined || observation.concept === proof.concept)
    && (observation.method === undefined || observation.method === proof.method)
    && (observation.section === undefined || observation.section === proof.section);
}

function documentOutcome(id, proof, heading) {
  return { id, quote: proof.quote, source: proof.source, label: proof.label, concept: proof.concept,
    method: proof.method, testerNote: proof.testerNote, heading, ...(proof.section ? { section: proof.section } : {}) };
}

function measuredDocument(row, evidence, plan, document) {
  if (!document || document.id !== evidence.id) return { code: 'unverified_start_document' };
  const proof = (document.outcomes ?? plan.documentObservation.outcomes).find(outcome => outcome.checkId === row.checkId);
  const label = proof?.label;
  const { observation, conditions } = row;
  if (!label || observation.source !== 'labeled_field' || observation.label !== label || !readOutcomeSource(observation, evidence)
      || !consistentMapping(observation, proof)) {
    return { code: 'unverified_read_outcome' };
  }
  if (conditions?.status !== 'confirmed' || !isText(conditions.reason) || !Array.isArray(conditions.data)
      || conditions.data.length || conditions.readContext !== undefined || row.readbackFields !== undefined) {
    return { code: 'conditions_not_confirmed' };
  }
  return { data: [], readContext: document.readContext, navigationEvidenceIds: [],
    observation: proof.testerNote ? documentOutcome(evidence.id, proof, plan.documentObservation.heading)
      : { id: evidence.id, quote: observation.quote, source: observation.source, label } };
}

// Historical verification only. Rebuild the exact measured field and subject
// from saved originals without asking a model or granting a new use of a note.
export async function verifiedNoteMeasurements(context, review, notes) {
  const result = new Map();
  const { design, execution } = context;
  const plan = design.testCase;
  const verified = await verifiedObservations(context);
  const byId = new Map(verified.map(row => [row.id, row]));
  const navigation = await readOnlyNavigation(context, byId, evidenceTimeline(execution, verified));
  const document = await documentEvidence(context, byId, notes);
  const proofs = document ? document.outcomes.map(outcome => ({
    checkId: outcome.checkId, readContext: document.readContext,
    observation: documentOutcome(document.id, outcome, plan.documentObservation.heading),
  })) : readBindings(plan, navigation, byId, notes).values();
  for (const { checkId, readContext, observation } of proofs) {
    if (!observation.testerNote) continue;
    const recorded = review.checks.find(item => item.checkId === checkId);
    if (recorded?.observation && digest(recorded.observation) === digest(observation)
        && digest(recorded.conditions?.readContext ?? []) === digest(readContext)) {
      result.set(checkId, { version: observation.testerNote.version, field: observation.concept, label: observation.label });
    }
  }
  return result;
}

function verifiedReadContext(bindings, earlier, plan, refs, observations) {
  if (!Array.isArray(bindings) || !bindings.length) return null;
  const result = [];
  const names = new Set();
  for (const binding of bindings) {
    const evidenceId = refs.snapshots.get(binding?.snapshot);
    const context = earlier.find(entry => entry.evidenceId === evidenceId);
    const value = plan.testData.find(item => item.name === binding?.name)?.value;
    if (!context || !isText(value) || names.has(binding.name)) return null;
    const { name, source, label } = binding;
    if (source === 'selected_link' && context.link === value) {
      result.push({ name, evidenceId, source, value });
    } else if (source === 'labeled_field' && isText(label) && comparableFieldName(label) === comparableFieldName(name)) {
      if (exactRecordField(observations.get(evidenceId), label)?.value !== value) return null;
      result.push({ name, evidenceId, source, label, value });
    } else {
      return null;
    }
    names.add(binding.name);
  }
  return result;
}

function readOutcomeSource({ source, label, quote }, evidence) {
  if (source === 'page_title' && quote === evidence.title) return { source };
  if (source !== 'labeled_field' || !isText(label)) return null;
  const field = exactRecordField(evidence, label);
  if (!field || quote !== `${label}\n${field.value}`) return null;
  return { source, label };
}

function visibleValue(control) {
  if (control.role === 'checkbox') return typeof control.checked === 'boolean' ? control.checked : undefined;
  return typeof control.value === 'string' ? control.value : undefined;
}

function matchesInput(value, expected) {
  if (typeof value === 'string') return value === expected;
  if (value === true) return /^(?:yes|true|checked)$/iu.test(expected);
  if (value === false) return /^(?:no|false|unchecked)$/iu.test(expected);
  return false;
}

function reviewReferences(observations, plan, sameRecord) {
  const snapshots = new Map();
  const inputs = new Map();
  const readbackFields = new Map();
  for (const observation of observations.values()) {
    const { id, controls, sequence } = observation;
    snapshots.set(`S${sequence}`, id);
    for (const control of controls) {
      if (control.sensitive || !isText(control.ref) || !isText(control.name)
          || controls.filter(item => item.name === control.name && item.role === control.role).length !== 1) continue;
      const value = visibleValue(control);
      const names = plan.testData.filter(data => matchesInput(value, data.value)).map(data => data.name);
      if (names.length) inputs.set(`I${inputs.size + 1}`, { names, evidenceId: id, control: control.name, role: control.role, ref: control.ref, value });
    }
  }
  if (sameRecord) {
    const before = observations.get(sameRecord.sourceEvidenceId).recordFields;
    const readback = observations.get(sameRecord.readbackEvidenceId).recordFields ?? [];
    for (const { label, value } of before) {
      if (label === sameRecord.label || before.filter(field => field.label === label).length !== 1) continue;
      const matches = readback.filter(field => field.label === label);
      readbackFields.set(`F${readbackFields.size + 1}`, {
        label, confirmationValue: value, readbackValue: matches.length === 1 ? matches[0].value : null
      });
    }
  }
  const saveControls = sameRecord ? observations.get(sameRecord.saveInputsEvidenceId).controls : [];
  const affirmativeData = plan.testData.filter(data => typeof data.value === 'string'
    && (matchesInput(true, data.value) || matchesInput(false, data.value)));
  const checkboxData = saveControls.filter(control => control.role === 'checkbox').length === 1 && affirmativeData.length === 1
    ? affirmativeData[0].name : undefined;
  return { snapshots, inputs, readbackFields, saveControls, checkboxData };
}

export async function rejectedReadbackInputs(context, review) {
  const issues = review?.issues?.filter(({ code, checkId }) => code === 'readback_input_not_established'
    && review.checks.some(check => check.checkId === checkId && check.verdict === 'inconclusive')) ?? [];
  if (!issues.length || !context.design?.testCase.sameRecordLookup || !context.execution) return new Map();
  const verified = await verifiedObservations(context);
  const observations = new Map(verified.map(row => [row.id, row]));
  const sameRecord = await recordEvidence(context, observations, evidenceTimeline(context.execution, verified));
  if (!sameRecord?.matches) return new Map();
  const refs = reviewReferences(observations, context.design.testCase, sameRecord);
  const details = new Map();
  for (const issue of issues) {
    const field = refs.readbackFields.get(issue.field);
    const inputs = [...refs.inputs.values()].filter(input => input.evidenceId === sameRecord.saveInputsEvidenceId
      && input.names.includes(issue.name));
    if (inputs.length !== 1 || typeof inputs[0].value !== 'string' || !field
      || field.confirmationValue !== field.readbackValue || field.readbackValue === inputs[0].value) continue;
    details.set(issue.checkId, { label: field.label, entered: inputs[0].value, displayed: field.readbackValue });
  }
  return details;
}

function inputIssue(input, evidence, action, fromReadback) {
  if (!input) return 'unknown_input_handle';
  const beforeId = fromReadback?.saveInputsEvidenceId ?? action?.beforeEvidenceId;
  if (input.evidenceId === evidence.id) {
    if (!action) return null;
    // A control in a response cannot on its own establish what was submitted.
    const changesTarget = ['fill', 'select', 'check', 'uncheck'].includes(action.type)
      && action.control === input.control && action.controlRole === input.role;
    if (changesTarget) return null;
    return 'input_requires_trigger_snapshot';
  }
  if (input.evidenceId !== beforeId) return 'input_outside_measured_action';
  if (fromReadback) return null;
  const carried = evidence.controls.filter(item => item.name === input.control && item.role === input.role);
  return carried.length > 1 || carried.some(item => item.sensitive || visibleValue(item) !== input.value)
    ? 'input_changed_in_outcome' : null;
}

function readbackPassIssue(comparison, field, input, refs) {
  if (field.readbackValue === null || field.readbackValue !== field.confirmationValue) {
    return { code: 'readback_field_mismatch', field: comparison.field };
  }
  // Preserve literal equality for ordinary fields. Checkbox wording needs the reviewer's explanation.
  if (typeof input.value === 'string' ? field.confirmationValue !== input.value : !isText(comparison.reason)) {
    return { code: 'readback_input_not_established', field: comparison.field, name: comparison.name };
  }
  const namedSourceControl = refs.saveControls.find(control => control.name === field.label
    && !control.sensitive && visibleValue(control) !== undefined);
  const sameLabelField = [...refs.readbackFields.values()].find(item => item.label === input.control);
  if ((namedSourceControl && input.ref !== namedSourceControl.ref) || (sameLabelField && field !== sameLabelField)) {
    return { code: 'readback_field_label_mismatch', field: comparison.field, name: comparison.name };
  }
  return null;
}

function readbackIssue(row, data, refs, sameRecord) {
  if (row.verdict === 'pass' && !sameRecord.matches) return { code: 'readback_identity_mismatch' };
  if ((!refs.readbackFields.size && !data.length) || (row.verdict === 'fail' && !sameRecord.matches)) return null;
  const fields = row.readbackFields;
  if (!Array.isArray(fields) || !fields.length) return { code: 'missing_readback_fields' };
  const compared = new Set();
  const mapped = new Set();
  for (const comparison of fields) {
    const field = refs.readbackFields.get(comparison?.field);
    const input = data.find(input => input.name === comparison?.name);
    if (!field || !input || compared.has(comparison.field) || mapped.has(comparison.name)) return { code: 'invalid_readback_field' };
    compared.add(comparison.field);
    mapped.add(comparison.name);
    if (row.verdict === 'pass') {
      const issue = readbackPassIssue(comparison, field, input, refs);
      if (issue) return issue;
    }
  }
  if (row.verdict !== 'pass') return null;
  if (refs.checkboxData && !mapped.has(refs.checkboxData)) return { code: 'missing_readback_input', name: refs.checkboxData };
  const missed = [...refs.inputs.values()].find(input => input.evidenceId === sameRecord.saveInputsEvidenceId
    && input.names.length === 1 && (typeof input.value === 'boolean'
      || [...refs.readbackFields.values()].some(field => field.label === input.control || field.confirmationValue === input.value))
    && !mapped.has(input.names[0]));
  return missed ? { code: 'missing_readback_input', name: missed.names[0] } : null;
}

function missingReadbackCorrection(name, row, data, refs, sameRecord) {
  const occupied = new Map(data.map(binding => [binding.ref, binding.name]));
  const preSaveInputs = [...refs.inputs].filter(([, input]) => input.evidenceId === sameRecord.saveInputsEvidenceId);
  const retainedInputs = preSaveInputs.filter(([, input]) => occupied.has(input.ref))
    .map(([handle, input]) => ({ name: occupied.get(input.ref), handle }));
  const retainedFields = row.readbackFields.map(({ name, field }) => ({ name, field }));
  const usedFields = new Set(retainedFields.map(({ field }) => field));
  const existing = retainedInputs.find(binding => binding.name === name);
  const eligiblePairs = [];
  let checkboxNeedsInterpretation = false;
  for (const [handle, input] of preSaveInputs) {
    if (!input.names.includes(name) || (existing ? existing.handle !== handle : occupied.has(input.ref))
        || (name === refs.checkboxData && input.role !== 'checkbox')) continue;
    if (typeof input.value === 'boolean') {
      checkboxNeedsInterpretation = true;
      continue;
    }
    for (const [field, values] of refs.readbackFields) {
      if (!usedFields.has(field) && !readbackPassIssue({ name, field }, values, input, refs)) {
        eligiblePairs.push({ handle, field });
      }
    }
  }
  return { retainedInputs, retainedFields, eligiblePairs, ...(checkboxNeedsInterpretation ? { checkboxNeedsInterpretation } : {}) };
}

function measuredOpinion(row, observations, timeline, plan, sameRecord, refs, findings, navigation, document) {
  const check = plan.checks.find(check => check.id === row.checkId);
  if (check.evidenceScope === 'record_absence' || findings.some(finding => finding.kind === 'unproven_expectation')) {
    return { code: 'unproven_expectation' };
  }
  const outcome = refs.snapshots.get(row.observation?.snapshot) ?? row.observation?.id;
  const evidence = observations.get(outcome);
  const quote = row.observation?.quote;
  if (!evidence) return { code: 'unverified_outcome_snapshot' };
  if (!row.evidenceIds.includes(evidence.id)) return { code: 'outcome_not_listed' };
  if (plan.documentObservation) return measuredDocument(row, evidence, plan, document);
  if (plan.readTarget) {
    const selected = row.observation?.binding;
    const match = [...refs.readBindings].find(([handle, proof]) =>
      (!selected || handle === selected) && proof.checkId === row.checkId && proof.observation.id === evidence.id
      && (!row.observation.label || row.observation.label === proof.observation.label)
      && (!row.observation.source || row.observation.source === 'labeled_field')
      && consistentMapping(row.observation, proof.observation)
      && quote === proof.observation.quote);
    if (!match) return { code: 'unverified_read_outcome' };
    if (row.conditions?.status !== 'confirmed' || !isText(row.conditions.reason) || !Array.isArray(row.conditions.data)
        || row.conditions.data.length || row.conditions.readContext !== undefined || row.readbackFields !== undefined) {
      return { code: 'conditions_not_confirmed' };
    }
    return { ...match[1], data: [] };
  }
  if (!isText(quote) || ![evidence.text, evidence.title, ...evidence.controls.filter(control => !control.sensitive)
    .flatMap(control => [control.name, String(visibleValue(control) ?? '')])]
    .some(value => typeof value === 'string' && value.includes(quote))) return { code: 'outcome_quote_not_visible' };
  const { conditions } = row;
  if (conditions?.status !== 'confirmed' || !isText(conditions.reason) || !Array.isArray(conditions.data)) {
    return { code: 'conditions_not_confirmed' };
  }
  const action = timeline.find(item => item.afterEvidenceId === evidence.id);
  if (evidence.sequence > 1 && action?.status !== 'performed') return { code: 'outcome_action_not_performed' };
  if (action?.write && !check.evidenceScope && row.verdict === 'pass' && findings.some(({ severity }) => severity === 'advisory')) {
    return { code: 'unproven_legacy_response_expectation' };
  }
  const preSubmit = check.evidenceScope === 'pre_submit_form';
  const submission = preSubmit && timeline.find(item => item.status === 'performed' && item.write && item.beforeEvidenceId === evidence.id);
  if (preSubmit && (!submission || action?.write)) return { code: 'pre_submit_form_not_established' };
  const readbackCheckId = plan.sameRecordLookup?.readbackCheckId;
  const readbackStep = plan.checks.find(check => check.id === readbackCheckId)?.stepId;
  const thisStep = check.stepId;
  const readbackIndex = plan.steps?.findIndex(step => step.id === readbackStep) ?? -1;
  const declaredReadback = check.evidenceScope === 'same_record_readback' || row.checkId === readbackCheckId
    || (readbackIndex >= 0 && plan.steps.findIndex(step => step.id === thisStep) >= readbackIndex);
  const fromReadback = sameRecord?.readbackEvidenceId === evidence.id ? sameRecord : null;
  const claimsReadbackFields = Array.isArray(row.readbackFields) && row.readbackFields.length > 0;
  if ((declaredReadback || claimsReadbackFields) && !fromReadback) {
    return { code: sameRecord ? 'wrong_readback_snapshot' : 'no_verified_readback_chain' };
  }
  const earlier = check.evidenceScope === 'browser_observation' && navigation.get(evidence.id);
  let readContext;
  let readSource;
  if (conditions.readContext !== undefined) {
    if (!earlier || conditions.data.length) return { code: 'read_context_outside_navigation' };
    readContext = verifiedReadContext(conditions.readContext, earlier, plan, refs, observations);
    if (!readContext) return { code: 'unverified_read_context' };
    readSource = readOutcomeSource(row.observation, evidence);
    if (!readSource) return { code: 'unverified_read_outcome' };
  }
  if (plan.preconditions.length && !action && !conditions.data.length) return { code: 'preconditions_without_observed_exercise' };
  if ((plan.testData.length || preSubmit) && !conditions.data.length && !readContext) {
    return { code: earlier ? 'missing_read_context' : 'missing_input_bindings' };
  }
  const data = [];
  const used = new Set();
  for (const binding of conditions.data) {
    const legacy = binding?.handle === undefined && binding?.evidenceId && binding?.ref;
    const input = legacy
      ? [...refs.inputs.values()].find(input => input.evidenceId === binding.evidenceId && input.ref === binding.ref)
      : refs.inputs.get(binding?.handle);
    const code = preSubmit ? (input?.evidenceId === evidence.id ? null : 'input_outside_pre_submit_form') :
      inputIssue(input, evidence, action, fromReadback);
    if (code) return { code, name: isText(binding?.name) && plan.testData.some(item => item.name === binding.name) ? binding.name : undefined };
    if (!input.names.includes(binding.name)) return { code: 'input_does_not_match_frozen_name' };
    if (binding.name === refs.checkboxData && (fromReadback || evidence.id === sameRecord?.sourceEvidenceId)
        && input.role !== 'checkbox') return { code: 'checkbox_input_requires_checked_state', name: binding.name };
    if (used.has(input) || data.some(item => item.name === binding.name)) return { code: 'duplicate_input_binding', name: binding.name };
    used.add(input);
    data.push({ ...input, name: binding.name });
  }
  const measuredSave = evidence.id === sameRecord?.sourceEvidenceId;
  if (plan.sameRecordLookup?.binding === 'issued_reference' && row.checkId === plan.sameRecordLookup.saveCheckId
      && row.verdict === 'pass' && (!measuredSave || !sameRecord?.matches)) return { code: 'no_verified_readback_chain' };
  if (measuredSave && refs.checkboxData && !data.some(input => input.name === refs.checkboxData)) {
    return { code: 'missing_checkbox_input', name: refs.checkboxData };
  }
  const comparisonIssue = fromReadback && readbackIssue(row, data, refs, fromReadback);
  if (comparisonIssue) {
    return comparisonIssue.code === 'missing_readback_input'
      ? { ...comparisonIssue, exactCorroboration: missingReadbackCorrection(comparisonIssue.name, row, data, refs, fromReadback) }
      : comparisonIssue;
  }
  return { data, readContext, navigationEvidenceIds: readContext ? earlier.map(entry => entry.evidenceId) : [],
    observation: { id: evidence.id, quote, ...readSource }, fromReadback, submission };
}

function opinionIssue(row, observations) {
  if (row === undefined) return 'missing_check';
  if (row === null) return 'duplicate_check';
  if (!['pass', 'fail', 'inconclusive'].includes(row.verdict)) return 'invalid_verdict';
  if (!isText(row.reason)) return 'missing_reason';
  if (!validEvidenceIds(row.evidenceIds, observations)) return 'invalid_snapshot_reference';
  return null;
}

const RETAINED_PROPOSAL_BYTES = 12_000;

function resultOpinion(value, design, designReview, observations, timeline, sameRecord, refs, navigation, document, requested = design.testCase.checks) {
  const plan = design.testCase;
  requireContract(Array.isArray(value.checks), 'Result review needs a checks array.');
  const rows = value.checks.map(row => row && typeof row === 'object'
    ? { ...row, evidenceIds: Array.isArray(row.evidenceIds) ? row.evidenceIds.map(id => refs.snapshots.get(id) ?? id) : row.evidenceIds }
    : row);
  const { byId, unidentified } = indexCheckRows(rows, requested);
  const issues = [];
  const rejected = [];
  const exactCorroborations = new Map();
  const checks = requested.map(({ id: checkId }) => {
    const row = byId.get(checkId);
    const basicIssue = opinionIssue(row, observations);
    const findings = linkedCheckFindings(design, designReview, checkId);
    const measured = basicIssue ? { code: basicIssue } : row.verdict === 'inconclusive' ? {} :
      measuredOpinion(row, observations, timeline, plan, sameRecord, refs, findings, navigation, document);
    if (measured.code) {
      const { exactCorroboration, ...details } = measured;
      if (exactCorroboration) exactCorroborations.set(checkId, exactCorroboration);
      const issue = { checkId, ...details };
      issues.push(issue);
      for (const proposal of value.checks.filter(proposal => proposal?.checkId === checkId)) {
        const json = JSON.stringify(proposal);
        rejected.push({ ...issue, proposalSha256: digest(proposal), proposal: Buffer.from(json).subarray(0, RETAINED_PROPOSAL_BYTES).toString(),
          truncated: Buffer.byteLength(json) > RETAINED_PROPOSAL_BYTES });
      }
      const relevant = Array.isArray(row?.evidenceIds) ? row.evidenceIds.filter(id => observations.has(id)) : [];
      return { checkId, verdict: 'inconclusive', evidenceIds: [...new Set(relevant)], reason: `Review evidence could not be verified (${measured.code}).` };
    }
    const { verdict, reason, evidenceIds, conditions } = row;
    if (verdict === 'inconclusive') return { checkId, verdict, reason, evidenceIds };
    const data = measured.data.map(({ name, evidenceId, ref, value }) => ({ name, evidenceId, ref, ...(typeof value === 'boolean' ? { checked: value } : {}) }));
    const cited = new Set([...evidenceIds, ...data.map(binding => binding.evidenceId)]);
    for (const evidenceId of measured.navigationEvidenceIds) cited.add(evidenceId);
    if (measured.submission) cited.add(measured.submission.afterEvidenceId);
    const readbackFields = measured.fromReadback && Array.isArray(row.readbackFields)
      ? row.readbackFields.map(({ name, field, reason }) => ({ name, ...refs.readbackFields.get(field), ...(isText(reason) ? { reason } : {}) }))
      : undefined;
    if (verdict === 'pass' && plan.sameRecordLookup?.binding === 'issued_reference' && checkId === plan.sameRecordLookup.saveCheckId) {
      cited.add(sameRecord.filledEvidenceId);
      cited.add(sameRecord.readbackEvidenceId);
    }
    if (measured.fromReadback) {
      cited.add(sameRecord.sourceEvidenceId);
      cited.add(sameRecord.filledEvidenceId);
    }
    return {
      checkId, verdict, reason, evidenceIds: [...cited], observation: measured.observation,
      conditions: { status: conditions.status, reason: conditions.reason, data,
        ...(measured.readContext ? { readContext: measured.readContext } : {}) },
      ...(measured.fromReadback && readbackFields ? { readbackFields } : {})
    };
  });
  if (unidentified) issues.push({ code: 'unknown_check', count: unidentified });
  return { summary: value.summary, checks, issues, rejected, exactCorroborations };
}

export async function reviewExecutionEvidence(context, ask) {
  const { design, designReview, execution, run, project } = context;
  requireCurrentDesign(design);
  requireContract(execution?.designDigest === design.digest && execution.runId === run.id && execution.projectId === project.id
    && design.runId === run.id && design.projectId === project.id && isAbsolute(context.artifactDir ?? ''),
  'Result review needs the same frozen run and the original evidence location.');
  const testerNotes = checkedNotes(context, { execution: true });
  if (testerNotes.length) requireAuthorizedRun(context);
  const observations = await verifiedObservations(context);
  const byId = new Map(observations.map(row => [row.id, row]));
  const actions = evidenceTimeline(execution, observations);
  const sameRecord = await recordEvidence(context, byId, actions);
  const navigation = await readOnlyNavigation(context, byId, actions);
  const document = await documentEvidence(context, byId, testerNotes);
  const checkEvidence = new Map(execution.checks.map(check => [check.checkId,
    new Set(check.status === 'observed' ? check.evidenceIds.filter(id => byId.has(id)) : [])]));
  const plan = design.testCase;
  const refs = reviewReferences(byId, plan, sameRecord);
  refs.readBindings = readBindings(plan, navigation, byId, testerNotes);
  const handles = new Map([...refs.snapshots].map(([handle, id]) => [id, handle]));
  const sameRecordProof = sameRecord ? {
    preSaveSnapshot: handles.get(sameRecord.saveInputsEvidenceId),
    issuedReferenceSnapshot: handles.get(sameRecord.sourceEvidenceId),
    lookupInputSnapshot: handles.get(sameRecord.filledEvidenceId),
    reopenedSnapshot: handles.get(sameRecord.readbackEvidenceId),
    preSaveInputHandles: [...refs.inputs].filter(([, binding]) => binding.evidenceId === sameRecord.saveInputsEvidenceId)
      .map(([handle]) => handle),
  } : null;
  const submissions = actions.filter(item => item.status === 'performed' && item.write).map(item => ({
    before: handles.get(item.beforeEvidenceId), response: handles.get(item.afterEvidenceId),
  }));
  const input = {
    scenario: design.scenario, plan, executionStatus: execution.terminal, closureStatus: execution.closure?.status ?? 'unavailable',
    ...(design.boundary ? { boundaryCase: design.boundary } : {}),
    reviewData: {
      observations: observations.map(observation => ({ ...observation, handle: handles.get(observation.id) })),
      actions: actions.map(({ target, controlRole, ...action }) => action),
      submissions,
      ...(plan.documentObservation ? { documentObservation: document
        ? { verified: true, snapshot: handles.get(document.id),
          ...(document.outcomes ? { outcomes: document.outcomes.map(outcome => ({ ...outcome, snapshot: handles.get(document.id) })) } : {}) }
        : { verified: false } } : {}),
      ...(plan.readTarget ? { readBindings: [...refs.readBindings].map(([binding, proof]) => ({
        binding, checkId: proof.checkId, snapshot: handles.get(proof.observation.id), label: proof.observation.label,
        quote: proof.observation.quote, concept: proof.observation.concept, method: proof.observation.method,
        ...(proof.observation.testerNote ? { testerNote: proof.observation.testerNote } : {}),
        section: proof.observation.section, fieldRole: proof.observation.fieldRole,
        subjects: proof.readContext.map(({ evidenceId, ...subject }) => ({ ...subject, snapshot: handles.get(evidenceId) })),
      })) } : {}),
      ...(navigation.size && !plan.readTarget ? { readOnlyNavigation: [...navigation].map(([outcome, earlier]) => ({
        outcome: handles.get(outcome), earlier: earlier.map(({ evidenceId, link }) => ({ snapshot: handles.get(evidenceId), link })),
      })) } : {}),
      inputs: [...refs.inputs].map(([handle, { evidenceId, ref, ...entry }]) => ({ handle, snapshot: handles.get(evidenceId), ...entry })),
      checkEvidence: Object.fromEntries([...checkEvidence].map(([id, ids]) => [id, [...ids].map(id => handles.get(id))])),
      ...(plan.sameRecordLookup ? { sameRecord, sameRecordProof, readbackFields: [...refs.readbackFields].map(([handle, field]) => ({ handle, ...field })) } : {})
    }
  };
  const validate = (value, requested) => resultOpinion(value, design, designReview, byId, actions, sameRecord, refs, navigation, document, requested);
  const review = await ask('execution-review', input, validate);
  const definitive = new Set(['no_verified_readback_chain', 'unverified_start_document', 'unproven_expectation', 'unproven_legacy_response_expectation']);
  const retryable = review.issues.filter(issue => issue.checkId && !definitive.has(issue.code));
  let repaired;
  if (observations.length && retryable.length) {
    const requested = plan.checks.filter(check => retryable.some(issue => issue.checkId === check.id));
    const correction = retryable.map(issue => {
      const exactCorroboration = review.exactCorroborations.get(issue.checkId);
      if (exactCorroboration) {
        return { ...issue, exactCorroboration,
          evidenceToCheck: 'Keep retainedInputs and retainedFields. Add only the missing name using one eligible I and F pair if the original supports it. Reuse an existing input binding for that name. If a checkbox needs interpretation, use only its observed checked state and explain the exact matching display wording. If the missing corroboration is unsupported, return inconclusive. Do not add unrelated fields or infer equivalence from formatted text or blank-value labels.' };
      }
      if (sameRecordProof && ['missing_input_bindings', 'missing_readback_fields'].includes(issue.code)) {
        return { ...issue, evidenceToCheck: 'Corroborate the original save with verified preSaveInputHandles and readbackFields. The issued reference is separate. Use only matched evidence and judge this check independently.' };
      }
      const check = plan.checks.find(check => check.id === issue.checkId);
      if (plan.readTarget) return { ...issue, evidenceToCheck: 'Select one verified readBindings entry for this check, copy its binding, snapshot and exact quote to observation and cite that snapshot. Leave conditions.data empty and omit readContext. Explain each applicable condition. If no binding proves this check, return inconclusive.' };
      if (document) return { ...issue, evidenceToCheck: 'Use the verified starting document and exact assigned measured field label and value. Leave conditions.data empty and omit conditions.readContext. Return inconclusive if the measured field cannot be verified.' };
      if (navigation.size && check.evidenceScope === 'browser_observation'
          && ['missing_read_context', 'unverified_read_context', 'unverified_read_outcome', 'read_context_outside_navigation', 'input_requires_trigger_snapshot'].includes(issue.code)) {
        return { ...issue, evidenceToCheck: 'For an outcome in reviewData.readOnlyNavigation, use the selected link or an exact labeled field from its earlier snapshots in conditions.readContext. Leave conditions.data empty and give the measured page title or the exact outcome field label and value. For an actual input or submission, use its input handles. Return inconclusive if the originals do not establish the required context or outcome.' };
      }
      if (['input_requires_trigger_snapshot', 'pre_submit_form_not_established', 'input_outside_pre_submit_form'].includes(issue.code)) {
        return { ...issue, evidenceToCheck: 'Review the separate before and response handles in reviewData.submissions. For an explicitly frozen pre_submit_form check, use its verified before snapshot and I handles on that same snapshot. For a response check, bind the inputs on the snapshot before the triggering action. If neither supports the frozen expectation, return inconclusive.' };
      }
      return issue;
    });
    try {
      repaired = await ask('execution-review', { ...input, correction },
        value => validate(value, requested), context.signal, 1);
    } catch (error) {
      context.signal?.throwIfAborted();
      review.issues.push({ code: 'correction_unavailable', cause: error.code ?? 'stage_failed' });
    }
  }
  const checks = review.checks.map(check => repaired?.checks.find(row => row.checkId === check.checkId) ?? check);
  const issues = repaired ? [...review.issues.filter(issue => !retryable.includes(issue)), ...repaired.issues] : review.issues;
  const rejected = [...review.rejected, ...(repaired?.rejected ?? [])];
  const verdict = checks.some(check => check.verdict === 'fail') ? 'fail'
    : execution.terminal === 'complete' && execution.closure?.status === 'closed'
      && checks.every(check => check.verdict === 'pass') ? 'pass' : 'inconclusive';
  const summary = review.issues.length || !isText(review.summary)
    ? 'See the check-level review for the supported conclusions and remaining evidence gaps.' : review.summary;
  return { schema: 'astra-qa/execution-review/1', designDigest: design.digest, verdict, summary, checks,
    ...(issues.length ? { issues } : {}),
    ...(rejected.length ? { diagnostics: { rejectedProposals: rejected, authoritative: false } } : {}) };
}
