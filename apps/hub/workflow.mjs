import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { excerptText, isCurrentSourceReader, isPdfSource, readSourceView, researchPageSize, searchExcerpts, sha256 } from '../../knowledge/index.mjs';
import { actionTypes as browserActions, loginInput } from '../../workers/browser/policy.mjs';

import { retainReviewedDesign, reviseStep, verifyReviewedDesign } from '../../engine/index.mjs';
import { designExport } from './design-export.mjs';
import { digest, documentAdmission, readAdmission, StageError } from '../../engine/contracts.mjs';
import { addDecisionSources, caseLineage, caseResearchSources, decisionInputs, decisionOptions, makeDecision,
  selectedDecisions, sourceKey, studyId, unknownEffect } from './cases.mjs';
import { checkGuidance, guidanceConcepts, guidanceRefs, noteRefs, noteSelectionKey, selectedNotes, testerInputs } from './notes.mjs';
import { RequestError, requiredText } from './errors.mjs';

export { RequestError, requiredText } from './errors.mjs';

export function designClarificationQuestions(run) {
  const data = run.design?.result?.data;
  const review = run.designReview?.result?.data;
  return [
    ...(data?.sourceKnowledge?.questions ?? []),
    ...(data?.caseDataQuestions ?? []),
    ...(review?.verdict === 'revise' || review?.verdict === 'blocked'
      ? (review.findings ?? []).filter(finding => finding.severity === 'blocking').map(({ issue }) => issue) : []),
  ];
}

function reviewedQuestion(run) {
  return ['revise', 'blocked'].includes(run.designReview?.result?.data?.verdict) &&
    designClarificationQuestions(run).length > 0;
}

const answerNeedsContext = run => reviewedQuestion(run) && guidanceRefs(run).length > 0;

const timestamp = () => new Date().toISOString();
const confirmationDigest = ({ snapshotId, confirmation }) => digest({ snapshotId, confirmation });
const safeFailure = (message) => ({
  status: 'failed', data: null, calls: [], error: { code: 'hub_failure', message },
});
const blockedSource = (message) => ({
  status: 'blocked', data: null, calls: [], error: { code: 'source_unavailable', message },
});

function beginOperation(stage, modelConsent) {
  return { id: randomUUID(), stage, startedAt: timestamp(), completedAt: null, result: null, modelConsent };
}

function endOperation(operation, result) {
  operation.result = result;
  operation.completedAt = timestamp();
  delete operation.progress;
}

function interruptedOperation(operation, message, run) {
  const failure = safeFailure(message);
  const progress = operation.progress;
  failure.calls = [...(progress?.calls ?? [])];
  if (progress?.pendingCall) failure.calls.push({ ...progress.pendingCall, status: 'interrupted' });
  failure.usageUnknown = Boolean(progress?.pendingCall || (operation.dispatched && !progress));
  if (operation.stage === 'execution' && operation.dispatched) {
    const { pendingAction, ...browser } = progress?.browser ?? {};
    const actions = [...(browser.actions ?? [])];
    const lastWrite = actions.findLast(action => action.write || action.status === 'effect_unknown');
    const pendingWrite = Boolean(pendingAction && (pendingAction.mayWrite ?? (run.authorization?.allowWrites
      && ['click', 'press'].includes(pendingAction.action?.type))));
    const possibleWrite = pendingWrite || lastWrite && !actions.some(action => action.lookup?.state === 'responded')
      && (lastWrite.status === 'effect_unknown' || lastWrite.write?.httpStatus < 300);
    if (pendingAction) actions.push({ ...pendingAction, status: pendingWrite ? 'effect_unknown' : 'interrupted' });
    const lastPossibleWrite = pendingWrite ? pendingAction : lastWrite;
    const lookup = run.design?.result?.data?.testCase?.sameRecordLookup;
    const checks = (run.design?.result?.data?.testCase?.checks ?? []).map(check => ({
      checkId: check.id, status: 'unobserved', observed: 'QA Hub stopped before recording an observation for this check.',
      evidenceIds: [], blockedBy: possibleWrite && (!lookup || [lookup.saveCheckId, lookup.readbackCheckId].includes(check.id))
        ? { code: 'write_effect_unknown', evidenceIds: [lastPossibleWrite?.beforeEvidenceId, lastPossibleWrite?.afterEvidenceId].filter(Boolean) }
        : { code: 'hub_interrupted', evidenceIds: [] },
    }));
    failure.data = {
      artifacts: [], observations: [], ...browser, actions, checks,
      terminal: possibleWrite ? 'effect_unknown' : 'blocked',
      diagnostic: 'hub_interrupted', reason: 'QA Hub stopped. The available observations were kept.'
    };
  }
  endOperation(operation, failure);
}

export function savedArtifacts(run) {
  const original = run.execution?.result?.data?.artifacts ?? run.execution?.progress?.browser?.artifacts ?? [];
  return [...original, ...(run.reconciliations ?? []).flatMap(item => item.artifacts ?? [])];
}

function publicEngineContext(project, run) {
  return {
    project: { id: project.id, name: project.name },
    run: { id: run.id, projectId: project.id },
  };
}

function researchTask(question, history, sources, decisions, clarification) {
  const pdfTextLayerCandidates = sources.filter(isPdfSource).map(({ id }) => id);
  return { question, history, clarification, decisions: decisionInputs(decisions, sources), ...(pdfTextLayerCandidates.length ? {
    pdfTextLayerCandidates,
    pdfEvidenceNote: 'Treat these PDF extracts as provisional until a human compares the page and visible rule in the original.',
  } : {}) };
}

function carryResearch(base, sources, { citedOnly = false } = {}) {
  const prior = base.result.data;
  const used = new Map();
  const seen = new Set();
  const byId = new Map(base.sources.map(source => [source.id, source]));
  const accumulated = {};
  for (const type of ['findings', 'conflicts']) {
    accumulated[type] = [...(prior[type] ?? []), ...(base.retainedResearch?.[type] ?? [])].filter(({ statement, citations }) => {
      const key = JSON.stringify([type, statement, citations.map(({ documentId, sha256, version, locator, quote }) =>
        [documentId, sha256, version, locator, quote])]);
      if (seen.has(key)) return false;
      seen.add(key);
      for (const { id } of citations) {
        const source = byId.get(id);
        if (!source) throw new RequestError(409, 'An earlier citation is missing. Open its research response and check the original.');
        used.set(id, source);
      }
      return true;
    });
  }
  // Even an unanswered question may have retrieved material worth checking against the operator's answer.
  const originals = used.size || citedOnly ? [...used.values()] : base.sources;
  addDecisionSources(sources, [{ sources: originals }]);
  const byKey = new Map(sources.map(source => [sourceKey(source), source.id]));
  for (const type of ['findings', 'conflicts']) {
    accumulated[type] = accumulated[type].map(({ statement, citations }) => ({
      statement, citations: citations.map(cite => ({ ...cite, id: byKey.get(sourceKey(byId.get(cite.id))) })),
    }));
  }
  return accumulated;
}

export function createWorkflow({ store, engine, projectKnowledge, modelSettings, browserWorker }) {
  const active = new Map();
  const interrupted = 'QA Hub stopped while work was in progress. You can still open saved results.';
  for (const project of store.projects()) {
    for (const run of store.runs(project.id)) {
      if (!run.active) continue;
      const operation = run.active === 'research' ? run.research.at(-1) : run[run.active];
      if (operation && !operation.result) interruptedOperation(operation, interrupted, run);
      if (run.active === 'reconciliation') {
        const item = run.reconciliations?.at(-1);
        if (item?.status === 'running') item.status = 'interrupted';
      }
      run.active = null;
      store.replaceRun(run);
    }
  }

  function assertIdle(run) {
    if (run.active) throw new RequestError(409, 'This run already has work in progress.');
  }

  function launch(run, task) {
    const controller = new AbortController();
    const pending = Promise.resolve().then(() => task(controller.signal)).catch((error) => {
      const operation = run.active === 'research' ? run.research.at(-1) : run[run.active];
      if (operation && !operation.result) interruptedOperation(operation, 'Work was interrupted. Check the saved data.', run);
      console.error('Run operation failed', run.id, error?.name ?? 'Error', error?.code ?? '');
    }).finally(() => {
      run.active = null;
      active.delete(run.id);
      store.replaceRun(run);
    }).catch((error) => {
      console.error('Run state could not be saved', run.id, error?.name ?? 'Error', error?.code ?? '');
    });
    active.set(run.id, { controller, pending });
  }

  async function runEngine(run, operation, method, context) {
    const decisionIds = method === 'research' ? operation.decisionIds : run.confirmation?.decisions?.map(({ id }) => id);
    const refs = method === 'research' ? operation.noteRefs : guidanceRefs(run);
    const checkAuthority = () => {
      if (decisionIds?.length) checkDecisionAuthority(run, decisionIds);
      try {
        return selectedNotes(store, run, refs);
      } catch (error) {
        if (!(error instanceof RequestError)) throw error;
        throw new StageError('note_unavailable', error.message, 'blocked');
      }
    };
    const noteFailure = (error, result) => {
      if (!['decision_unavailable', 'note_unavailable'].includes(error.code)) throw error;
      // A change during dispatch cannot turn a provisional response into
      // an approved finding. Retain call accounting and browser evidence.
      const failure = { status: 'blocked', data: method === 'execute' ? result?.data ?? null : null,
        calls: result?.calls ?? [], error: { code: error.code, message: error.message } };
      endOperation(operation, failure);
      store.replaceRun(run);
      return failure;
    };
    if (refs?.length) {
      let selected;
      try { selected = checkAuthority(); } catch (error) { return noteFailure(error); }
      context.testerNoteRefs = noteRefs(selected);
      if (['research', 'reviewDesign', 'execute', 'reviewExecution'].includes(method)) {
        context.testerNotes = testerInputs(selected);
        if (method === 'research') context.task.testerNotes = context.testerNotes;
      }
    }
    operation.dispatched = true;
    store.replaceRun(run);
    const outcome = await engine[method]({
      ...context,
      ...(decisionIds?.length || refs?.length ? { checkAuthority } : {}),
      onProgress(update) {
        const progress = operation.progress ??= {};
        if (update.calls) {
          progress.calls = update.calls;
          progress.pendingCall = update.pendingCall;
        } else if (method === 'execute') {
          const browser = progress.browser ??= { artifacts: [], actions: [], observations: [] };
          if (update.artifact) browser.artifacts.push(update.artifact);
          if (update.sessionId) browser.browserSession = update.sessionId;
          if (update.action) browser.actions.push(update.action);
          if (update.observation) browser.observations.push(update.observation);
          if (update.lastAction && browser.actions.length) browser.actions[browser.actions.length - 1] = update.lastAction;
          if (Object.hasOwn(update, 'pendingAction')) browser.pendingAction = update.pendingAction;
        }
        store.replaceRun(run);
      },
    });
    if (refs?.length) {
      try { checkAuthority(); } catch (error) { return noteFailure(error, outcome); }
    }
    endOperation(operation, outcome);
    store.replaceRun(run);
    return outcome;
  }

  function newRun(project, snapshotId, revision = null) {
    return {
      id: randomUUID(), projectId: project.id, snapshotId, createdAt: timestamp(),
      research: [], confirmation: null, design: null, designReview: null,
      execution: null, executionReview: null, authorization: null, revision, active: null,
    };
  }

  function createRun(project, snapshotId, revision = null) {
    const run = newRun(project, snapshotId, revision);
    store.insertRun(run);
    return run;
  }

  async function verifySources(project, run, sources, signal, { research = false, checkedPdfExcerpts = run.confirmation?.checkedPdfExcerpts } = {}) {
    const snapshot = project.snapshots.find((item) => item.id === run.snapshotId);
    const root = store.projectRoot(project.id);
    for (const source of sources) {
      const pinned = snapshot?.sources.find((item) => item.id === source.documentId && item.sha256 === source.sha256 &&
        item.version === source.version);
      if (!pinned || pinned.title !== source.title || digest(pinned.git ?? null) !== digest(source.git ?? null)) {
        throw new RequestError(409, 'The original does not match the pinned knowledge version.');
      }
      if (!isCurrentSourceReader(pinned)) {
        throw new RequestError(409, 'The reading copy needs an update. Import or select the same original again, then start a new run.');
      }
      if (!research && isPdfSource(pinned) && !checkedPdfExcerpts?.some((checked) =>
        checked.id === source.id && checked.sha256 === source.sha256 &&
        checked.startLine === source.locator?.startLine && checked.endLine === source.locator?.endLine)) {
        throw new RequestError(409, 'This PDF quote needs a visual check against the original page. Select and verify the excerpt in new research before designing a case.');
      }
      const view = await readSourceView(root, pinned);
      const { startLine, endLine } = source.locator ?? {};
      if (!Number.isSafeInteger(startLine) || !Number.isSafeInteger(endLine) ||
          startLine < 1 || endLine < startLine || endLine > view.lines.length) {
        throw new RequestError(409, 'The pinned quote does not match the verified original.');
      }
      const excerpt = excerptText(view.lines, source.locator);
      if (!excerpt || excerpt !== source.text) throw new RequestError(409, 'The pinned quote does not match the verified original.');
      if (snapshot?.connection || source.evidence || view.locations || source.locator.startColumn) {
        const locations = view.locations?.slice(startLine - 1, endLine);
        if (sha256(excerpt) !== source.evidence?.excerptSha256 ||
            JSON.stringify(locations) !== JSON.stringify(source.evidence?.locations)) {
          throw new RequestError(409, 'The pinned quote does not match the verified original.');
        }
        if (snapshot.connection) {
          if (run.rerun?.mode === 'frozen' && snapshot.connection.retention === 'retained') {
            // Compare the saved bytes and exact excerpts above. A retained version can differ from the live one.
            await projectKnowledge.open(project.id, snapshot, pinned, signal);
          } else {
            await projectKnowledge.reverify(project.id, snapshot, source, signal);
          }
        }
      }
    }
  }

  async function checkRunSources(project, run, operation, sources, signal) {
    try {
      await verifySources(project, run, sources, signal);
      if (run.rerun?.inheritedResearchSources?.length) await verifyInheritedResearch(project, run);
      return true;
    } catch (error) {
      if (![401, 403].includes(error.upstreamStatus)) signal?.throwIfAborted();
      endOperation(operation, blockedSource(error.status ? error.message : 'The original or its saved quote could not be verified.'));
      store.replaceRun(run);
      return false;
    }
  }

  async function verifyInheritedResearch(project, run) {
    const snapshot = project.snapshots.find(({ id }) => id === run.snapshotId);
    const consulted = await projectKnowledge.openRun(project.id, { rerun: run.rerun }, snapshot);
    if (Object.values(consulted).some(state => ['missing', 'mismatch'].includes(state))) {
      throw new RequestError(409, 'A source from the original case can no longer be verified. Start new research using the current knowledge version.');
    }
  }

  function confirmedDecisions(run) {
    return selectedDecisions(store, run, run.confirmation?.decisions?.map(({ id }) => id), run.confirmation?.sources);
  }

  function checkDecisionAuthority(run, ids) {
    for (const id of ids) {
      const decision = store.decision(run.projectId, id);
      if (!decision || decision.retraction) {
        throw new StageError('decision_unavailable', 'A business decision has been withdrawn or does not apply to this research and knowledge version.', 'blocked');
      }
    }
  }

  function currentDecisionGate(run, operation) {
    try {
      confirmedDecisions(run);
      return true;
    } catch (error) {
      if (!error.status) throw error;
      const prior = operation.result;
      endOperation(operation, {
        ...blockedSource(error.message), calls: prior?.calls ?? [],
        data: prior?.data ? { ...prior.data, partial: true } : null,
        error: { code: 'decision_unavailable', message: error.message },
      });
      store.replaceRun(run);
      return false;
    }
  }

  function designContext(project, run, signal, extra) {
    const { sources, question, scope, decisions } = run.confirmation;
    const decisionData = decisionInputs(decisions, sources);
    const steering = decisionData || extra ? { ...extra, decisions: decisionData } : undefined;
    const task = { question, scope,
      ...(run.confirmation.designMode ? { designMode: run.confirmation.designMode } : {}),
      ...(run.confirmation.clarifications?.length ? { clarifications: run.confirmation.clarifications } : {}),
    };
    if (run.caseGroup) {
      const { field, position, threshold, value } = run.caseGroup;
      task.confirmedStudyScope = scope;
      const relation = position === 'equal' ? 'at' : position;
      task.scope = `Evaluate this case only: ${field} = ${value} (${relation} the threshold of ${threshold}) under the study's applicable business conditions.`;
    } else if (run.rerun?.measurement) {
      const { field, value } = run.rerun.measurement;
      task.scope = `${scope}\nEvaluate only the selected test input ${JSON.stringify(field)} = ${JSON.stringify(value)}. Derive the expectation from the newly confirmed sources.`;
    }
    const site = task.designMode === 'requirements' ? undefined : store.browserSite(project.id);
    const login = site?.login;
    const approvedDocumentIdentity = login ? { account: login.accountValue, role: login.role, revision: site.revision } : undefined;
    return { ...publicEngineContext(project, run), task, sources, steering, signal, approvedDocumentIdentity,
      ...(guidanceRefs(run).length ? { testerNoteRefs: guidanceRefs(run) } : {}),
      confirmationDigest: confirmationDigest(run) };
  }

  function checkedReview(run) {
    const design = run.design?.result?.data;
    const review = run.designReview?.result?.data;
    if (run.design?.result?.status !== 'ok' || run.designReview?.result?.status !== 'ok' ||
        !design?.confirmationDigest || !review?.reviewDigest || design.runId !== run.id || design.projectId !== run.projectId ||
        confirmationDigest(run) !== design.confirmationDigest ||
        digest(guidanceRefs(run)) !== digest(design.testerNoteRefs ?? []) ||
        digest(guidanceRefs(run)) !== digest(review.testerNoteRefs ?? [])) {
      throw new RequestError(409, 'This case needs a verified design, confirmed scope and independent review.');
    }
    try {
      verifyReviewedDesign(design, review, run.confirmation.sources);
    } catch {
      throw new RequestError(409, 'The design, review or selected excerpts failed an integrity check.');
    }
  }

  function checkGuidanceParent(project, parent, { clarification = false } = {}) {
    assertIdle(parent);
    if (parent.rerun) throw new RequestError(409, 'Open a reviewed case outside the rerun list.');
    if (parent.snapshotId !== project.snapshots.at(-1)?.id) {
      throw new RequestError(409, 'Use current research to confirm the changed business sources first.');
    }
    if (clarification) {
      if (!reviewedQuestion(parent) || parent.execution || parent.authorization || parent.executionReview ||
          parent.caseGroup || parent.caseIds?.length || parent.design.result.data?.boundary) {
        throw new RequestError(409, 'Choose a single unexecuted read-only case with an open design review question.');
      }
    } else if (parent.designReview?.result?.data?.verdict !== 'proceed') {
      throw new RequestError(409, 'Resolve the open questions and complete the independent design review first.');
    }
    checkedReview(parent);
    confirmedDecisions(parent);
    const { testCase, approvedDocumentIdentity } = parent.design.result.data;
    if (!guidanceConcepts(testCase).length || testCase.sameRecordLookup ||
        testCase.checks.some(check => check.evidenceScope !== 'browser_observation')) {
      throw new RequestError(409, 'Guided attempts are available for read-only record and document checks.');
    }
    if (approvedDocumentIdentity && approvedDocumentIdentity.revision !== store.browserSite(project.id)?.revision) {
      throw new RequestError(409, 'The registered document account has changed. Confirm it in a new design.');
    }
    const root = caseLineage(store, parent);
    if (store.possibleUnknownWrites(project.id).some(run => unknownEffect(run) && caseLineage(store, run) === root)) {
      throw new RequestError(409, 'A related case has an unconfirmed write. Reopen that run in read-only mode first.');
    }
  }

  function guidanceState(project, run, sourceIntegrity) {
    const plan = run.design?.result?.data?.testCase;
    let guidanceReason = null;
    let guidanceBlockedReason = null;
    const refs = guidanceRefs(run);
    const clarification = reviewedQuestion(run);
    if (run.confirmation) {
      try {
        checkGuidanceParent(project, run, { clarification });
        if (Object.values(sourceIntegrity).some(value => ['missing', 'mismatch', 'outdated'].includes(value))) {
          guidanceReason = 'Check the saved originals and reading copies before starting another attempt.';
        }
      } catch (error) {
        if (!(error instanceof RequestError)) throw error;
        guidanceReason = error.message;
      }
    }
    if (refs.length) {
      try {
        const notes = selectedNotes(store, run, refs);
        if (plan) checkGuidance(plan, notes);
      } catch (error) {
        if (!(error instanceof RequestError)) throw error;
        guidanceBlockedReason = error.message;
      }
    }
    const eligible = Boolean(run.confirmation && !guidanceReason);
    return { canStartGuidance: eligible && !clarification, canClarifyWithNotes: eligible && clarification,
      answerNeedsContext: answerNeedsContext(run), guidanceReason,
      guidanceConcepts: guidanceConcepts(plan), guidanceReadOnly: refs.length > 0, guidanceBlockedReason };
  }

  function guidedRevision(project, parent, body) {
    checkGuidanceParent(project, parent);
    const prior = parent.design.result.data;
    if (body.designDigest !== prior.digest || body.allowModel !== true ||
        ['scope', 'change', 'stepId', 'instruction', 'allowWrites', 'expected'].some(key => Object.hasOwn(body, key))) {
      throw new RequestError(409, 'Review the original case and confirm a new independent review without changing the business test.');
    }
    const run = newRun(project, parent.snapshotId, {
      kind: 'guidance', parentRunId: parent.id, scope: parent.confirmation.scope,
      change: 'Use the selected tester notes to locate the approved fields.', priorDesignDigest: prior.digest,
    });
    const notes = selectedNotes(store, run, body.noteRefs);
    if (!notes.length) throw new RequestError(400, 'Choose a tester note for this attempt.');
    checkGuidance(prior.testCase, notes);
    const modelConsent = modelSettings?.authorize(body);
    run.confirmation = { ...parent.confirmation, confirmedAt: timestamp(), noteRefs: noteRefs(notes) };
    run.decisionStudyId = studyId(parent);
    if (parent.caseGroup) run.caseGroup = parent.caseGroup;
    const steering = run.caseGroup ? { boundaryCase: run.caseGroup } : {};
    const context = designContext(project, run, undefined, steering);
    // Rebind the identity and consent. No authoring call or observed answer
    // can replace the approved test data, checks, steps or expectations.
    const { digest: previousDigest, ...retained } = prior;
    const design = { ...retained, runId: run.id, testerNoteRefs: context.testerNoteRefs,
      confirmationDigest: context.confirmationDigest, taskDigest: digest({ task: context.task, steering: context.steering }) };
    run.design = beginOperation('design', modelConsent);
    run.design.steering = steering;
    endOperation(run.design, { status: 'ok', data: { ...design, digest: digest(design) }, calls: [] });
    run.designReview = beginOperation('designReview', modelConsent);
    run.active = 'designReview';
    store.insertRun(run);
    launch(run, signal => reviewDesign(project, run, { ...context, signal }, signal, run.designReview));
    return run;
  }

  async function authoringReady(project, run, operation, signal) {
    if (!await checkRunSources(project, run, operation, run.confirmation.sources, signal)) return false;
    const contextTurn = run.research.find(turn => turn.id === run.confirmation.researchTurnId && turn.clarification);
    if (contextTurn) {
      try {
        await verifySources(project, run, contextTurn.sources, signal, { research: true });
      } catch (error) {
        if (![401, 403].includes(error.upstreamStatus)) signal?.throwIfAborted();
        endOperation(operation, blockedSource(error.status ? error.message : 'The sources behind the saved answers could not be verified.'));
        store.replaceRun(run);
        return false;
      }
    }
    return currentDecisionGate(run, operation);
  }

  function startDesignReview(run, modelConsent) {
    const operation = run.designReview = beginOperation('designReview', modelConsent);
    run.active = 'designReview';
    store.replaceRun(run);
    return operation;
  }

  async function reviewDesign(project, run, context, signal, operation = startDesignReview(run, run.design.modelConsent)) {
    if (!await authoringReady(project, run, operation, signal)) return;
    await runEngine(run, operation, 'reviewDesign', { ...context, design: run.design.result.data });
  }

  function generateDesign(project, run, modelConsent, steering) {
    const operation = run.design = beginOperation('design', modelConsent);
    if (steering) operation.steering = steering;
    run.active = 'design';
    store.replaceRun(run);
    launch(run, async (signal) => {
      if (!await authoringReady(project, run, operation, signal)) return;
      const context = designContext(project, run, signal, steering);
      const design = await runEngine(run, operation, 'design', context);
      if (design.status === 'ok') await reviewDesign(project, run, context, signal);
    });
  }

  function generateBoundary(project, study, modelConsent) {
    const operation = study.boundaryDesign = beginOperation('boundaryDesign', modelConsent);
    study.active = 'boundaryDesign';
    store.replaceRun(study);
    launch(study, async (signal) => {
      if (!await authoringReady(project, study, operation, signal)) return;
      const result = await runEngine(study, operation, 'designBoundary', designContext(project, study, signal));
      if (result.status !== 'ok') return;
      signal.throwIfAborted();
      if (!currentDecisionGate(study, operation)) return;
      const prepared = result.data;
      const members = prepared.boundary.cases.map(({ position, value }) => {
        const run = newRun(project, study.snapshotId);
        const { field, threshold, increment, basis, citations } = prepared.boundary;
        run.decisionStudyId = studyId(study);
        run.caseGroup = { studyRunId: study.id, position, value, field, threshold, increment, basis, citations };
        run.confirmation = study.confirmation;
        run.design = beginOperation('design', modelConsent);
        run.active = 'design';
        return run;
      });
      study.caseIds = members.map(({ id }) => id);
      store.insertCaseFamily(study, members);
      for (const run of members) {
        launch(run, async (childSignal) => {
          if (!await authoringReady(project, run, run.design, childSignal)) return;
          const context = designContext(project, run, childSignal, { boundaryCase: run.caseGroup });
          const { caseData } = prepared.cases.find(({ position }) => position === run.caseGroup.position);
          const result = await runEngine(run, run.design, 'planBoundaryCase', {
            ...context, prepared: { sourceKnowledge: prepared.sourceKnowledge, caseData },
          });
          if (result.status === 'ok') await reviewDesign(project, run, context, childSignal);
        });
      }
    });
  }

  function excerpts(turn, ids) {
    if (!turn || !Array.isArray(ids) || !ids.length || ids.some((id) => !turn.sources.some((source) => source.id === id))) {
      throw new RequestError(400, 'Select at least one source excerpt from the same research response.');
    }
    return turn.sources.filter((source) => ids.includes(source.id));
  }

  function checkedPdfExcerpts(sources, body) {
    const pdf = sources.filter(isPdfSource);
    if (pdf.length && (!Array.isArray(body.checkedPdfSourceIds) ||
        pdf.some(({ id }) => !body.checkedPdfSourceIds.includes(id)))) {
      throw new RequestError(400, 'Check the visible content and conditions for each selected PDF excerpt against the original page before confirming.');
    }
    return pdf.map(({ id, sha256, locator }) => ({
      id, sha256, ...locator,
    }));
  }

  return {
    guidanceState,
    capabilities() {
      const capabilities = engine.capabilities();
      if (modelSettings) capabilities.model = modelSettings.view().current ? 'configured' : 'unavailable';
      return capabilities;
    },
    assertNoActiveModelWork() {
      if (active.size) throw new RequestError(409, 'Stop in-progress runs and wait for their results to be saved before changing the model connection.');
    },
    create(project) {
      const snapshot = project.snapshots.at(-1);
      if (!snapshot?.sources.length) throw new RequestError(409, 'Import or connect a business source first.');
      return createRun(project, snapshot.id);
    },
    async exportDesign(project, run) {
      checkedReview(run);
      const snapshot = project.snapshots.find(item => item.id === run.snapshotId);
      try {
        const sources = run.confirmation.sources;
        if (snapshot?.connection) {
          for (const id of new Set(sources.map(item => item.documentId))) {
            const source = snapshot.sources.find(item => item.id === id);
            if (!source) throw new RequestError(409, 'An original document is missing.');
            await projectKnowledge.open(project.id, snapshot, source, undefined, { share: true });
          }
        }
        await verifySources(project, run, sources);
        confirmedDecisions(run);
        return designExport(run, snapshot);
      } catch (error) {
        if (error instanceof RequestError) throw error;
        throw new RequestError(409, 'The design could not be exported. Check the original files, reading copies and permissions.');
      }
    },
    async prepareRerun(project, parent, groupId, mode, snapshotId, measurement) {
      assertIdle(parent);
      const run = newRun(project, snapshotId);
      run.rerun = { groupId, parentRunId: parent.id, mode, basisConfirmedAt: timestamp() };
      if (mode === 'current') {
        if (measurement) run.rerun.measurement = measurement;
        return run;
      }

      const previousDesign = parent.design?.result;
      const previousReview = parent.designReview?.result;
      if (previousDesign?.data?.businessDigest) checkedReview(parent);
      if (previousDesign?.status !== 'ok' || previousReview?.status !== 'ok' || !parent.confirmation?.sources.length) {
        throw new RequestError(409, 'The original case needs a reusable independent review and pinned sources. Start new research using the current knowledge version.');
      }
      run.confirmation = parent.confirmation;
      run.decisionStudyId = studyId(parent);
      const selected = new Set(run.confirmation.sources.map(source => JSON.stringify([source.documentId, source.sha256])));
      const consulted = new Map(caseResearchSources(parent).map(({ documentId, sha256 }) =>
        [JSON.stringify([documentId, sha256]), { documentId, sha256 }]));
      run.rerun.inheritedResearchSources = [...consulted].filter(([key]) => !selected.has(key)).map(([, source]) => source);
      if (parent.caseGroup) run.caseGroup = parent.caseGroup;
      if (parent.rerun?.measurement) run.rerun.measurement = parent.rerun.measurement;
      let retained;
      try {
        retained = retainReviewedDesign(previousDesign.data, previousReview.data, parent, run, run.confirmation.sources);
        await verifySources(project, run, run.confirmation.sources, undefined);
        if (run.rerun.inheritedResearchSources.length) await verifyInheritedResearch(project, run);
      } catch (error) {
        throw new RequestError(error.status === 403 ? 403 : 409, error.status && !(error instanceof StageError) ? error.message :
          'The original design or its pinned sources could not be verified. Start new research using the current knowledge version.');
      }
      confirmedDecisions(run);
      run.rerun.priorDesignDigest = retained.previousDigest;
      run.design = beginOperation('design');
      endOperation(run.design, { status: 'ok', data: retained.design, calls: [] });
      run.designReview = beginOperation('designReview');
      run.designReview.inherited = { runId: parent.id, designDigest: retained.previousDigest };
      endOperation(run.designReview, { status: 'ok', data: retained.review, calls: [] });
      return run;
    },
    research(project, run, body) {
      assertIdle(run);
      if (run.confirmation) throw new RequestError(409, 'The scope for this run is fixed. Start a new run to research another question.');
      if (body.allowModel !== true) throw new RequestError(400, 'Confirm that you may send the source excerpts to the configured model.');
      const modelConsent = modelSettings?.authorize(body);
      const recent = run.research.at(-1);
      if (Object.hasOwn(body, 'previousTurnId') && (recent?.id ?? null) !== body.previousTurnId) {
        throw new RequestError(409, 'Research has changed. Reopen the run before sending another question or answer.');
      }
      const retry = body.retryTurnId !== undefined;
      if (retry && (recent?.id !== body.retryTurnId || !recent.result || recent.result.status === 'ok')) {
        throw new RequestError(409, 'Only the latest unfinished research request can be retried. Reopen the run to check its result.');
      }
      const baseId = retry ? recent.clarification?.turnId : body.answerToTurnId;
      const latestAnswer = run.research.findLast(({ result }) => result?.status === 'ok');
      const moreId = retry ? recent.moreFrom : body.moreFrom;
      const more = moreId !== undefined ? latestAnswer : null;
      if (moreId !== undefined && (more?.id !== moreId || !more.coverage?.nextOffset || baseId !== undefined ||
          (!retry && recent !== more))) {
        throw new RequestError(409, 'Reopen the latest search before requesting more matches.');
      }
      const base = baseId === undefined ? null : latestAnswer;
      if (baseId !== undefined && (base?.id !== baseId || !base?.result.data.questions?.length)) {
        throw new RequestError(409, 'These questions no longer match the current research. Reopen the run to read the latest response.');
      }
      const question = retry ? recent.question : more ? more.question : requiredText(body.question, base ? 'Your answer' : 'Research question', 5000);
      const refs = noteRefs(selectedNotes(store, run, retry ? recent.noteRefs : more ? more.noteRefs : body.noteRefs));
      const includesNotes = turn => (turn?.noteRefs ?? []).every(pin =>
        refs.some(ref => ref.id === pin.id && ref.version === pin.version && ref.digest === pin.digest));
      if (!includesNotes(base)) {
        throw new RequestError(409, 'Select the notes behind this response or ask a new question with the current notes.');
      }
      const decisions = selectedDecisions(store, run, retry ? recent.decisionIds : more ? more.decisionIds : body.decisionIds);
      const chosenIds = new Set(decisions.map(({ id }) => id));
      if (base?.decisionIds?.some(id => !chosenIds.has(id))) {
        throw new RequestError(409, 'Select the business decisions used in this response. If a decision has changed, send a new follow-up using the current decisions.');
      }
      const earlier = run.research.filter((turn) => turn.result?.status === 'ok' && includesNotes(turn)
        && (turn.decisionIds ?? []).every((id) => chosenIds.has(id)));
      const history = earlier.slice(-6);
      const clarification = base ? {
        turnId: base.id, originalQuestion: base.clarification?.originalQuestion ?? base.question,
        answers: [...(base.clarification?.answers ?? []), { questions: base.result.data.questions, answer: question }],
      } : undefined;
      const turn = {
        ...beginOperation('research', modelConsent), question, sources: [], decisionIds: [...chosenIds],
        ...(refs.length ? { noteRefs: refs } : {}),
        ...(more ? { moreFrom: more.id } : {}),
        ...(retry ? { retryOf: recent.id } : {}), ...(clarification ? { clarification } : {}),
      };
      run.research.push(turn);
      run.active = 'research';
      store.replaceRun(run);
      launch(run, async (signal) => {
        const snapshot = project.snapshots.find((item) => item.id === run.snapshotId);
        try {
          if (base) {
            const sources = [];
            const retained = carryResearch(base, sources);
            await verifySources(project, run, sources, signal, { research: true });
            turn.sources = sources;
            turn.retainedResearch = retained;
          } else if (snapshot.connection) {
            const result = await projectKnowledge.search(project.id, snapshot, question, signal);
            turn.sources = result.sources;
            turn.retrieval = result.receipt;
          } else {
            const result = await searchExcerpts(store.projectRoot(project.id), snapshot, question, { offset: more?.coverage.nextOffset });
            turn.sources = result.sources;
            turn.coverage = result.coverage;
            const last = earlier.at(-1);
            if (more) {
              turn.retainedResearch = carryResearch(more, turn.sources, { citedOnly: true });
              await verifySources(project, run, turn.sources, signal, { research: true });
            } else if (last && turn.sources.length < researchPageSize) {
              const linked = new Set(last.result.data.findings.flatMap((finding) => finding.citations.map((cite) => cite.id)));
              const anchors = last.sources.filter((source) => linked.has(source.id)).slice(0, researchPageSize - turn.sources.length);
              addDecisionSources(turn.sources, [{ sources: anchors }]);
            }
          }
          if (decisions.length) {
            await verifySources(project, run, decisions.flatMap((decision) => decision.sources), signal, { research: true });
            selectedDecisions(store, run, turn.decisionIds);
            addDecisionSources(turn.sources, decisions);
          }
          if (!base && !snapshot.connection && history.length) {
            const historicalSources = [];
            addDecisionSources(historicalSources, history);
            await verifySources(project, run, historicalSources, signal, { research: true });
          }
        } catch (error) {
          if (![401, 403].includes(error.upstreamStatus)) signal.throwIfAborted();
          endOperation(turn, blockedSource(error.status ? error.message : 'The original or reading copy could not be verified from the pinned knowledge version.'));
          store.replaceRun(run);
          return;
        }
        if (!turn.sources.length && (snapshot.connection || snapshot.sources.some((source) => source.viewSha256))) {
          endOperation(turn, blockedSource('The search found no verifiable source excerpts. Check the wording, document selection, text extraction and source permissions.'));
          store.replaceRun(run);
          return;
        }
        await runEngine(run, turn, 'research', {
          ...publicEngineContext(project, run),
          task: researchTask(clarification?.originalQuestion ?? question, base || snapshot.connection ? [] :
            history.map((turn) => ({ question: turn.question, answer: turn.result.data.answer })), turn.sources,
            decisions, clarification && { answers: clarification.answers, ...turn.retainedResearch }),
          sources: turn.sources, signal,
        });
      });
    },
    continueStudy(project, prior) {
      assertIdle(prior);
      if (prior.caseIds?.length || !prior.boundaryDesign?.result || prior.boundaryDesign.result.status === 'ok') {
        throw new RequestError(409, 'This threshold research already has usable cases or needs no further input.');
      }
      const existing = store.runs(project.id).find((run) => run.previousStudyId === prior.id);
      if (existing) return existing;
      const run = newRun(project, prior.snapshotId);
      run.previousStudyId = prior.id;
      run.decisionStudyId = studyId(prior);
      run.research = prior.research.map((turn) => ({ ...turn, inherited: true }));
      store.insertRun(run);
      return run;
    },
    async saveDecision(project, run, body) {
      assertIdle(run);
      const turn = run.research.find((item) => item.id === body.turnId && item.result?.status === 'ok');
      const sources = excerpts(turn, body.sourceIds);
      const decision = makeDecision(run, turn, sources, body);
      const checked = checkedPdfExcerpts(sources, body);
      await verifySources(project, run, sources, undefined, { checkedPdfExcerpts: checked });
      const latest = store.run(project.id, run.id);
      assertIdle(latest);
      if (latest.confirmation) throw new RequestError(409, 'The test scope is fixed. Record the decision in new research.');
      store.insertDecision(project.id, decision);
      return decision;
    },
    retractDecision(run, id, body) {
      if (body.confirm !== true) throw new RequestError(400, 'Confirm that you want to withdraw the business decision.');
      const reason = requiredText(body.reason, 'Reason for withdrawing', 2000);
      const decision = decisionOptions(store, run).find((item) => item.id === id);
      if (!decision) throw new RequestError(404, 'No applicable business decision was found for this research.');
      if (!decision.retraction) {
        decision.retraction = { at: timestamp(), reason };
        store.replaceDecision(run.projectId, decision);
      }
    },
    design(project, run, body) {
      assertIdle(run);
      if (run.confirmation) throw new RequestError(409, 'This run has a saved design attempt. Start a new run or revise the case.');
      if (body.confirm !== true) throw new RequestError(400, 'Confirm the business scope first.');
      const modelConsent = modelSettings?.authorize(body);
      const scope = requiredText(body.scope, 'Confirmed scope', 5000);
      if (Object.hasOwn(body, 'previousTurnId') && run.research.at(-1)?.id !== body.previousTurnId) {
        throw new RequestError(409, 'Research has changed. Reopen the run and check which response supports the scope.');
      }
      const turn = run.research.find((item) => item.id === body.turnId && item.result?.status === 'ok');
      const sources = excerpts(turn, body.sourceIds);
      const decisions = selectedDecisions(store, run, body.decisionIds, sources);
      if (turn.decisionIds?.some((id) => !decisions.some((decision) => decision.id === id))) {
        throw new RequestError(409, 'This response used an unselected or withdrawn business decision. Ask a follow-up using the current decision.');
      }
      if (!turn.result.data.findings?.length && !turn.retainedResearch?.findings?.length && turn.result.data.questions?.length && !decisions.length) {
        throw new RequestError(409, 'The sources have yet to yield a usable answer. Ask a follow-up, add relevant sources or record a decision with a defined scope.');
      }
      if ([...(turn.result.data.conflicts ?? []), ...(turn.retainedResearch?.conflicts ?? [])].some(({ citations }) =>
        citations.some((cite) => sources.some((source) => source.id === cite.id))
        && !decisions.some((decision) => {
          return citations.every((cite) => decision.sources.some((source) =>
            source.documentId === cite.documentId && source.sha256 === cite.sha256
            && source.locator.startLine <= cite.locator.startLine && source.locator.endLine >= cite.locator.endLine
            && (!source.locator.startColumn || source.locator.startColumn <= cite.locator.startColumn
              && source.locator.endColumn >= cite.locator.endColumn)));
        }))) {
        throw new RequestError(409, 'The selected quotes conflict on when the rules apply. Record a decision and select the quotes on each side before continuing.');
      }
      const checked = checkedPdfExcerpts(sources, body);
      if (body.coverage !== undefined && (!['single', 'boundary'].includes(body.coverage)
        || (run.rerun && body.coverage !== 'single'))) {
        throw new RequestError(400, 'Choose a single case or a threshold comparison.');
      }
      const designMode = body.designMode ?? (store.browserSite(project.id)?.login ? 'registered' : 'requirements');
      if (!['requirements', 'registered'].includes(designMode)) throw new RequestError(400, 'Choose a supported design mode.');
      const refs = noteRefs(selectedNotes(store, run, body.noteRefs));
      if (refs.length && (body.coverage === 'boundary' || body.allowModel !== true)) {
        throw new RequestError(400, 'Confirm model use and choose a single read-only case to use these notes.');
      }
      run.confirmation = {
        designMode,
        ...(refs.length ? { noteRefs: refs } : {}),
        question: turn.clarification?.originalQuestion ?? turn.question, scope, sources, researchTurnId: turn.id, confirmedAt: timestamp(),
        ...(turn.clarification?.answers.length ? { clarifications: turn.clarification.answers } : {}),
        ...(checked.length ? { checkedPdfExcerpts: checked } : {}),
        ...(decisions.length ? { decisions } : {}),
      };
      if (body.coverage === 'boundary') return generateBoundary(project, run, modelConsent);
      generateDesign(project, run, modelConsent, run.rerun?.measurement ? { fixedTestInput: run.rerun.measurement } : undefined);
    },
    retryAuthoring(project, run, body) {
      assertIdle(run);
      if (body.allowModel !== true) throw new RequestError(400, 'Confirm that you may send the saved inputs to the configured model.');
      const stage = body.stage;
      const operation = ['design', 'designReview', 'boundaryDesign'].includes(stage) ? run[stage] : null;
      if (run.execution || !operation?.result || operation.result.status === 'ok'
        || (operation.id ?? operation.startedAt) !== body.attempt || run.caseIds?.length
        || stage === 'design' && (run.caseGroup || designClarificationQuestions(run).length)
        || run.revision && !run.design?.steering) {
        throw new RequestError(409, 'This attempt cannot be retried. Reopen the run to check its latest result and available actions.');
      }
      const modelConsent = modelSettings?.authorize(body);
      confirmedDecisions(run);
      selectedNotes(store, run, guidanceRefs(run));
      (run.priorOperations ??= []).push(operation);
      if (stage === 'design') {
        generateDesign(project, run, modelConsent, run.design.steering
          ?? (run.rerun?.measurement && { fixedTestInput: run.rerun.measurement }));
      } else if (stage === 'boundaryDesign') {
        generateBoundary(project, run, modelConsent);
      } else {
        const retry = startDesignReview(run, modelConsent);
        const steering = run.design.steering ?? (run.caseGroup ? { boundaryCase: run.caseGroup }
          : run.rerun?.measurement && { fixedTestInput: run.rerun.measurement });
        launch(run, (signal) => reviewDesign(project, run, designContext(project, run, signal, steering), signal, retry));
      }
    },
    revise(project, parent, body) {
      assertIdle(parent);
      if (!parent.design?.result || !parent.confirmation) {
        throw new RequestError(409, 'This run has no case design to revise.');
      }
      if (body.confirm !== true) {
        throw new RequestError(400, 'Confirm the revised scope and that the sources still apply.');
      }
      confirmedDecisions(parent);
      if (body.kind === 'guidance') return guidedRevision(project, parent, body);
      const selection = noteSelectionKey(body.noteRefs);
      const withNotes = Boolean(body.noteRefs?.length);
      if (withNotes && body.kind !== 'clarification') {
        throw new RequestError(400, 'Use the guided attempt action to select notes for a reviewed case.');
      }
      const modelConsent = modelSettings?.authorize(body);
      const prior = parent.design.result.data;
      const stepOnly = body.kind === 'step';
      const clarificationOnly = body.kind === 'clarification';
      if (body.kind !== undefined && !['step', 'expectation', 'clarification'].includes(body.kind)) {
        throw new RequestError(400, 'Choose whether to answer open questions, revise a step or redesign the expected results.');
      }
      const questions = clarificationOnly ? designClarificationQuestions(parent) : [];
      if (clarificationOnly && (!questions.length || parent.execution || body.scope !== undefined)) {
        throw new RequestError(409, 'This case has no open design questions to answer under the same scope. Reopen the run to check its latest result.');
      }
      const basis = parent.designReview ?? parent.design;
      if (clarificationOnly && body.attempt !== (basis.id ?? basis.startedAt)) {
        throw new RequestError(409, 'These design questions have changed. Reopen the case to read the latest result.');
      }
      if (withNotes) {
        if (body.allowModel !== true || ['allowWrites', 'authorization', 'expected', 'coverage', 'instruction', 'stepId']
          .some(key => Object.hasOwn(body, key))) {
          throw new RequestError(400, 'Confirm only the answer, the selected notes and permission for design and review.');
        }
        checkGuidanceParent(project, parent, { clarification: true });
      }
      const change = requiredText(body.change, clarificationOnly ? 'Your answer' : 'What should change and why', 3000);
      const scope = stepOnly || clarificationOnly ? parent.confirmation.scope : requiredText(body.scope, 'Revised business scope', 5000);
      const revision = { parentRunId: parent.id, scope, change };
      if (stepOnly) {
        const step = prior?.testCase?.steps.find(({ id }) => id === body.stepId);
        const instruction = requiredText(body.instruction, 'New step instruction', 3000);
        if (!step || step.instruction === instruction) throw new RequestError(400, 'Choose a saved step and edit it.');
        revision.kind = 'step';
        revision.stepId = step.id;
        revision.instruction = instruction;
        revision.priorDesignDigest = prior.digest;
      } else if (body.kind) {
        revision.kind = body.kind;
        if (clarificationOnly) revision.attempt = body.attempt;
      }
      const existing = store.runs(project.id).find((run) => run.revision?.parentRunId === parent.id
        && run.revision.scope === scope && run.revision.change === change && run.revision.kind === revision.kind
        && run.revision.stepId === revision.stepId && run.revision.instruction === revision.instruction
        && (!clarificationOnly || (!run.revision.attempt || run.revision.attempt === revision.attempt)
          && noteSelectionKey(guidanceRefs(run)) === selection));
      // An identical retry can reopen the original child, including a one-run
      // selection. A different answer or selection must claim its own versions.
      const run = existing ?? newRun(project, parent.snapshotId, revision);
      const notes = selectedNotes(store, run, body.noteRefs);
      if (withNotes) checkGuidance(prior.testCase, notes);
      if (existing) return existing;

      run.confirmation = { ...parent.confirmation, scope, confirmedAt: timestamp() };
      delete run.confirmation.noteRefs;
      if (clarificationOnly) {
        if (withNotes) run.confirmation.noteRefs = noteRefs(notes);
        // A reviewer may quote a private note in a blocking question. The
        // original stays on the parent. Only the tester can restate it.
        const prompts = answerNeedsContext(parent) ? ['Clarify the prior design review under the confirmed scope.'] : questions;
        run.confirmation.clarifications = [...(parent.confirmation.clarifications ?? []), { questions: prompts, answer: change }];
        run.research = parent.research.map(turn => ({ ...turn, inherited: true }));
      }
      run.decisionStudyId = studyId(parent);
      if (parent.caseGroup) run.caseGroup = parent.caseGroup;
      const steering = {
        ...(run.caseGroup ? { boundaryCase: run.caseGroup } : {}),
        revision: { request: change, priorTestData: (prior?.testCase ?? prior?.caseData)?.testData },
      };
      if (stepOnly) {
        steering.stepRevision = { stepId: revision.stepId, formerInstruction: prior.testCase.steps.find(({ id }) => id === revision.stepId).instruction };
        const context = designContext(project, run, undefined, steering);
        let data;
        try {
          data = reviseStep(prior, context, revision.stepId, revision.instruction);
        } catch {
          throw new RequestError(409, 'The original design failed its integrity check.');
        }
        run.design = beginOperation('design', modelConsent);
        run.design.steering = steering;
        endOperation(run.design, { status: 'ok', data, calls: [] });
        run.designReview = beginOperation('designReview', modelConsent);
        run.active = 'designReview';
        store.insertRun(run);
        launch(run, (signal) => reviewDesign(project, run, { ...context, signal }, signal, run.designReview));
      } else {
        store.insertRun(run);
        generateDesign(project, run, modelConsent, steering);
      }
      return run;
    },
    execute(project, run, body, sites, checkDispatch = () => {}) {
      assertIdle(run);
      if (run.execution) throw new RequestError(409, 'This run has already started. Check its results and verify any unknown write outcomes.');
      if (run.design?.result?.status !== 'ok' || run.designReview?.result?.data?.verdict !== 'proceed') {
        throw new RequestError(409, 'Wait for an independent design review that clears this case to run.');
      }
      const design = run.design.result.data;
      if (design.businessDigest || design.confirmationDigest) checkedReview(run);
      const refs = guidanceRefs(run);
      if (refs.length) {
        checkGuidance(design.testCase, selectedNotes(store, run, refs));
        if (body.allowWrites !== false || body.designDigest !== design.digest || body.allowModel !== true) {
          throw new RequestError(409, 'Confirm the reviewed design and authorize read-only access for this guided attempt.');
        }
      }
      if (design.bindingPlan?.status === 'needs_confirmation') {
        throw new RequestError(409, 'This design can be exported. Automated saving needs a verified confirmation and same-record lookup first.');
      }
      if ((run.rerun || body.designDigest !== undefined) && body.designDigest !== design.digest) {
        throw new RequestError(409, 'This authorization does not match the reviewed design. Reopen the run and confirm again.');
      }
      confirmedDecisions(run);
      const modelConsent = modelSettings?.authorize(body);
      const { url, policy } = sites.admit(project.id, body);
      if (refs.length && (!policy.revision || policy.revision !== body.siteRevision)) {
        throw new RequestError(409, 'Guided execution requires a reviewed project site and its current permissions.');
      }
      let credentials;
      try {
        credentials = loginInput(policy.login, body.credentials);
      } catch (error) {
        throw new RequestError(400, error.message);
      }
      if (!Array.isArray(body.allowedActions) || body.allowedActions.some((action) => !browserActions.includes(action))) {
        throw new RequestError(400, 'One or more browser actions are unsupported.');
      }
      const rationale = requiredText(body.purpose, 'Authorized actions and data', 3000);
      const targetBuild = body.targetBuild === undefined || body.targetBuild === '' ? null : {
        value: requiredText(body.targetBuild, 'Target version or build number', 120), provenance: 'operator_declared',
      };
      if (run.rerun?.mode === 'current' && body.confirmExpectation !== true) {
        throw new RequestError(400, 'Check and confirm the expected results for this rerun.');
      }
      const singleRecord = Boolean(design.testCase?.sameRecordLookup);
      if (singleRecord && !(body.allowSameRecordLookup === true && body.allowWrites === true
        && body.allowedActions.includes('fill') && body.allowedActions.some(action => action === 'click' || action === 'press'))) {
        throw new RequestError(400, 'This case requires permission to save once and reopen the same record using the reference issued during this run.');
      }
      const authorization = {
        runId: run.id, projectId: project.id, designDigest: design.digest,
        url: url.href, allowedActions: [...new Set(body.allowedActions)], allowWrites: body.allowWrites === true,
        ...(singleRecord ? { allowSameRecordLookup: true } : {}),
        targetBuild,
        ...(run.rerun?.mode === 'current' ? { expectedConfirmedAt: timestamp() } : {}),
        sitePolicy: policy, rationale, authorizedAt: timestamp(),
      };
      if (design.testCase.readTarget && !readAdmission(authorization, design.testCase.readTarget)) {
        throw new RequestError(400, 'This reviewed case requires read-only access to an approved entry page and any sign-in identity specified in the case.');
      }
      if (design.testCase.documentObservation && !documentAdmission(authorization, design.testCase.documentObservation, design.approvedDocumentIdentity)) {
        throw new RequestError(400, 'Choose the registered document page and account with read-only permissions. If site permissions changed, review a new design before running the case.');
      }
      run.authorization = authorization;
      run.active = 'execution';
      run.execution = beginOperation('execution', modelConsent);
      store.replaceRun(run);
      launch(run, async (signal) => {
        if (!await checkRunSources(project, run, run.execution, run.confirmation.sources, signal)) return;
        const context = {
          ...publicEngineContext(project, run), design, designReview: run.designReview.result.data,
          authorization, signal,
        };
        const artifactDir = store.artifactDir(project.id, run.id);
        await mkdir(artifactDir, { recursive: true, mode: 0o700 });
        signal.throwIfAborted();
        if (!currentDecisionGate(run, run.execution)) return;
        if (run.rerun || refs.length) {
          try {
            checkDispatch();
            sites.admit(project.id, body);
          } catch (error) {
            endOperation(run.execution, { ...blockedSource(error.message), error: { code: 'rerun_admission_changed', message: error.message } });
            store.replaceRun(run);
            return;
          }
        }
        const outcome = await runEngine(run, run.execution, 'execute', { ...context, artifactDir, credentials });
        if (!outcome.data || !Array.isArray(outcome.data.artifacts)) return;
        const byId = new Map();
        await Promise.all(outcome.data.artifacts.map(async (artifact) => {
          let status = 'verified';
          try {
            const bytes = await store.readArtifact(project.id, run.id, artifact.path);
            if (sha256(bytes) !== artifact.sha256) status = 'mismatch';
          } catch {
            status = 'missing';
          }
          byId.set(artifact.id, status);
        }));
        run.execution.artifactIntegrity = Object.fromEntries(byId);
        if (signal.aborted || !(outcome.data.observations?.length || outcome.status === 'ok')) return;
        run.executionReview = beginOperation('executionReview', modelConsent);
        run.active = 'executionReview';
        store.replaceRun(run);
        if (!await authoringReady(project, run, run.executionReview, signal)) return;
        const verified = new Set([...byId].filter(([, status]) => status === 'verified').map(([id]) => id));
        const execution = {
          ...outcome.data,
          artifacts: outcome.data.artifacts.filter((artifact) => verified.has(artifact.id)),
          checks: outcome.data.checks.map((check) => ({
            ...check, evidenceIds: check.evidenceIds.filter((id) => verified.has(id)),
          })),
        };
        await runEngine(run, run.executionReview, 'reviewExecution', { ...context, execution, artifactDir });
      });
    },
    reconcile(project, run, body, sites) {
      assertIdle(run);
      const authorization = run.authorization;
      if (!browserWorker || !authorization?.sitePolicy?.recovery || run.execution?.result?.data?.terminal !== 'effect_unknown') {
        throw new RequestError(409, 'This run has no configured scope for an automatic readback. Check the original test workspace in read-only mode.');
      }
      if (run.reconciliations?.some(item => item.status === 'record_reopened')) {
        throw new RequestError(409, 'The same record has already been found and reopened for this write.');
      }
      const { policy } = sites.admit(project.id, { ...body, url: authorization.url, allowWrites: false });
      if (JSON.stringify(policy) !== JSON.stringify(authorization.sitePolicy)) {
        throw new RequestError(409, 'The test site, account or search scope has changed. Check the original authorized data manually in read-only mode.');
      }
      let credentials;
      try {
        credentials = loginInput(policy.login, body.credentials);
      } catch (error) {
        throw new RequestError(400, error.message);
      }
      const item = { status: 'running', startedAt: timestamp(), artifacts: [] };
      (run.reconciliations ??= []).push(item);
      run.active = 'reconciliation';
      store.replaceRun(run);
      launch(run, async signal => {
        let session;
        try {
          session = await browserWorker.open({
            url: authorization.url, runId: run.id, policy, reconcile: true, allowWrites: false,
            artifactDir: store.artifactDir(project.id, run.id), credentials, signal,
            onArtifact(artifact) {
              item.artifacts.push(artifact);
              store.replaceRun(run);
            },
          });
          Object.assign(item, await session.reconcile());
        } catch (error) {
          Object.assign(item, { status: signal.aborted ? 'interrupted' : 'unknown',
            code: error.status === 409 ? 'no_matching_claim' : 'readback_unavailable' });
        } finally {
          if (session) {
            try {
              const closure = await session.close();
              if (closure.status !== 'closed' || item.evidenceIds?.some(id => !item.artifacts.some(artifact => artifact.id === id))) {
                item.status = 'unknown';
                item.code = 'reconciliation_evidence_unavailable';
              }
            } catch {
              item.status = 'unknown';
              item.code = 'reconciliation_evidence_unavailable';
            }
          }
          if (item.status !== 'record_reopened') delete item.record;
          item.completedAt = timestamp();
        }
      });
    },
    requestStop(run) {
      const operation = active.get(run.id);
      if (!operation) throw new RequestError(409, 'This run has no work in progress.');
      operation.controller.abort(new Error('The operator requested a stop.'));
    },
    async shutdown() {
      const tasks = [...active.values()];
      for (const { controller } of tasks) controller.abort(new Error('QA Hub is shutting down.'));
      await Promise.allSettled(tasks.map(({ pending }) => pending));
    },
  };
}
