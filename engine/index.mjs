import { randomUUID } from 'node:crypto';
import { checkEvidenceScopes, comparableFieldName, isText, citations, digest, parseModelJSON, requireContract, requireCurrentDesign,
  StageError, startingDocumentFields, strictSources, uniqueItems } from './contracts.mjs';
import { boundaryData, requireBoundaryValue } from './boundary.mjs';
import { describesRole } from './read-bindings.mjs';
import { checkedNotes, noteReference } from './tester-notes.mjs';
import { systemPrompt } from './prompts.mjs';
import { executeBrowser, reviewExecutionEvidence } from './execution.mjs';

function questions(value) {
  requireContract(Array.isArray(value) && value.every(isText), 'Expected a list of open questions.');
  return value;
}

function groundedFindings(value, sourceMap) {
  requireContract(Array.isArray(value), 'Expected a list of source-grounded findings.');
  return value.map(row => {
    requireContract(isText(row.statement), 'Each finding needs a statement.');
    return { statement: row.statement, citations: citations(row.citations, sourceMap) };
  });
}

const ROUTES = ['existing_record', 'save_and_reopen', 'other'];

function routeShape(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'string') return ROUTES.includes(value) ? 'known_string' : 'unknown_string';
  return typeof value;
}

function evidenceRoute(value) {
  requireContract(value === undefined || ROUTES.includes(value),
    `Invalid evidenceRoute (${routeShape(value)}). Use one top-level string "existing_record", "save_and_reopen" or "other". Put readTarget or sameRecordLookup alongside it as a separate field.`);
  return value;
}

function scenarioData(value) {
  requireContract(isText(value.title) && isText(value.objective), 'The scenario needs a title and objective.');
  // A preliminary scenario has no authority over the case or its evidence.
  return { title: value.title, objective: value.objective };
}

function documentObservation(value, { preconditions, testData, checks }, { approvedDocumentIdentity, task }) {
  if (value === undefined) return;
  requireContract(isText(value?.heading) && Array.isArray(value.outcomes) && !preconditions.length
    && testData.length && testData.every(({ value }) => isText(value))
    && checks.every(check => check.evidenceScope === 'browser_observation'),
  'Reading the starting document requires its heading, named subject fields and browser observations only. Keep other prerequisites outside this case.');
  const checkIds = new Set(checks.map(check => check.id));
  const labels = testData.map(({ name }) => comparableFieldName(name));
  const outcomes = value.outcomes.map(row => {
    requireContract(checkIds.delete(row?.checkId) && isText(row.label), 'Each document check needs one measured field label.');
    labels.push(comparableFieldName(row.label));
    return { checkId: row.checkId, label: row.label };
  });
  requireContract(!checkIds.size && labels.every(Boolean) && new Set(labels).size === labels.length,
    'Name all document checks and use distinct labels for the subject and measured fields.');
  const { heading, account, role } = value;
  const confirmedInputs = [task.scope, ...(task.clarifications ?? []).map(({ answer }) => answer)];
  const stated = (value, approved) => value === undefined || (isText(value) && value === approved
    && confirmedInputs.some(input => input?.includes(value)));
  requireContract(stated(account, approvedDocumentIdentity?.account) && stated(role, approvedDocumentIdentity?.role),
    'A named account or role must match both the confirmed scope and approved site sign-in. Omit generic account references, or ask the tester to resolve a specific missing or conflicting identity.');
  return { heading, outcomes, ...(account === undefined ? {} : { account }), ...(role === undefined ? {} : { role }) };
}

function readTarget(value, testData, checks, task) {
  if (value === undefined) return;
  const { subjects, heading, account, role, signInRequirement } = value ?? {};
  requireContract(Array.isArray(subjects) && subjects.length && new Set(subjects).size === subjects.length
    && subjects.every(name => isText(testData.find(row => row.name === name)?.value))
    && checks.every(check => check.evidenceScope === 'browser_observation' && isText(check.concept)),
    'For an existing record, give readTarget.subjects as distinct frozen data names and a concise business field concept for each browser observation.');
  const scope = [task.scope, ...(task.clarifications ?? []).map(({ answer }) => answer)];
  requireContract([heading, account, role].every(item => item === undefined || isText(item) && scope.some(text => text?.includes(item))),
    'Only pin a heading, sign-in account or sign-in role explicitly given in the confirmed scope. Leave unknown site details for execution.');
  if (task.designMode === 'requirements' && (account || role)) {
    requireContract(isText(signInRequirement) && scope.some(text => text?.includes(signInRequirement))
      && [account, role].every(item => !item || signInRequirement.includes(item)),
      'For an explicitly required login, quote its complete instruction from confirmed scope in readTarget.signInRequirement. For an assigned business role only, use operatorRole outside readTarget and omit account, role and signInRequirement inside it.');
  }
  return { subjects, ...(heading ? { heading } : {}), ...(account ? { account } : {}), ...(role ? { role } : {}),
    ...((account || role) && isText(signInRequirement) ? { signInRequirement } : {}) };
}

function selectableRules(sourceKnowledge, { runId, taskDigest, sourceInputDigest }) {
  const rules = sourceKnowledge.rules.map((rule, index) => {
    const fingerprint = digest([runId, taskDigest, sourceInputDigest, rule]).slice(0, 8);
    return { ref: `R${index + 1}-${fingerprint}`, ...rule };
  });
  return { rules, byRef: new Map(rules.map(rule => [rule.ref, rule.citations])) };
}

function checkCitations(row, sourceMap, ruleCitations, position, index) {
  const check = /^[A-Za-z0-9_-]{1,40}$/u.test(row.id) ? row.id : String(index + 1);
  const label = position ? `${position} case, check ${check}` : `Check ${check}`;
  try {
    const selected = row.ruleRefs === undefined ? [] : row.ruleRefs;
    requireContract(Array.isArray(selected) && selected.every(ref => ruleCitations.has(ref))
      && new Set(selected).size === selected.length, 'Use only distinct ruleRefs supplied for this draft.');
    requireContract(row.citations === undefined || Array.isArray(row.citations)
      && row.citations.every(item => item && typeof item === 'object' && !Array.isArray(item)),
    'Explicit citations must be original source citation objects.');
    const explicit = row.citations === undefined ? [] : citations(row.citations, sourceMap);
    const resolved = selected.flatMap(ref => ruleCitations.get(ref));
    const checked = resolved.length ? citations(resolved, sourceMap) : [];
    requireContract(digest(checked) === digest(resolved), 'The selected rule no longer matches the original source versions.');
    const combined = [...explicit, ...checked];
    requireContract(combined.length > 0, 'A business outcome needs an original citation or an applicable rule reference.');
    return [...new Map(combined.map(citation => [digest(citation), citation])).values()];
  } catch (error) {
    if (!(error instanceof StageError)) throw error;
    const available = [...ruleCitations.keys()].join(', ');
    throw new StageError(error.code, `${label}: ${error.message} Choose the relevant ruleRefs from sourceKnowledge.rules (${available}), or provide exact citations. For a starting document, keep identifying fields in testData and cite only the measured business outcomes in checks.`);
  }
}

function caseData(value, sourceMap, ruleCitations, context, position) {
  if (Object.hasOwn(value, 'questions')) {
    const unresolved = questions(value.questions);
    if (unresolved.length) return { questions: unresolved };
  }
  requireContract(isText(value.title) && Array.isArray(value.preconditions) && value.preconditions.every(isText)
    && Array.isArray(value.testData), 'The case needs a title, preconditions and test data.');
  const testData = value.testData.map(row => {
    requireContract(isText(row.name) && typeof row.value === 'string', 'Each test value needs a name and literal string.');
    return { name: row.name, value: row.value };
  });
  requireContract(new Set(testData.map(row => row.name)).size === testData.length, 'Use each test-data name only once.');
  const checks = uniqueItems(value.checks, (row, index) => {
    requireContract(isText(row?.id) && isText(row.title) && isText(row.expected), 'Each check needs a unique ID, title and expected outcome.');
    requireContract(row.evidenceScope === undefined || checkEvidenceScopes.includes(row.evidenceScope),
      'Each evidence scope must use a supported observation type.');
    requireContract((row.concept === undefined || isText(row.concept)) && (row.observation === undefined || isText(row.observation)),
      'Describe the business concept and the proof to collect in words.');
    requireContract(row.fieldRole === undefined || describesRole(row.concept, row.fieldRole),
      'A shorter role must be part of the stated business concept. Keep all meaning-changing qualifiers.');
    return { id: row.id, title: row.title, expected: row.expected, citations: checkCitations(row, sourceMap, ruleCitations, position, index),
      ...(row.concept ? { concept: row.concept } : {}), ...(row.fieldRole ? { fieldRole: row.fieldRole } : {}), ...(row.observation ? { observation: row.observation } : {}),
      ...(row.evidenceScope ? { evidenceScope: row.evidenceScope } : {}) };
  }, 'The case needs unique source-backed checks.');
  const { title, preconditions } = value;
  requireContract(context.task.designMode !== 'requirements' || value.documentObservation === undefined,
    'Design from requirements only. Omit documentObservation and describe the business subject, measured concept and required evidence without assuming screen labels.');
  const reading = documentObservation(value.documentObservation, { preconditions, testData, checks }, context);
  const target = readTarget(value.readTarget, testData, checks, context.task);
  const route = context.task.designMode === 'requirements' && !position
    ? evidenceRoute(value.evidenceRoute) : undefined;
  const operatorRole = value.operatorRole;
  requireContract(operatorRole === undefined || (isText(operatorRole) &&
    [context.task.scope, ...(context.task.clarifications ?? []).map(item => item.answer)].some(text => text?.includes(operatorRole))),
    'Use operatorRole only for the exact assigned role in confirmed scope. Do not infer sign-in or a tester confirmation.');
  if (route === 'existing_record' && !target) {
    requireContract(testData.some(data => isText(data.value)) && checks.every(check => isText(check.concept) &&
      check.evidenceScope === 'browser_observation'), 'Reading an existing record needs named literal subject keys, readTarget.subjects and a single field concept per browser_observation check. Do not include login or setup as measured fields.');
  }
  requireContract(!target || !route || route === 'existing_record', 'A readTarget requires evidenceRoute existing_record. Omit it on a form exercise.');
  requireContract(!reading || !target, 'Choose one read contract. Keep a registered exact-label starting document separate.');
  return { title, preconditions, testData, checks, ...(reading ? { documentObservation: reading } : {}),
    ...(target ? { readTarget: target } : {}), ...(operatorRole ? { operatorRole } : {}),
    ...(route ? { evidenceRoute: route } : {}) };
}

function planData(value, designCase, task) {
  const { designMode } = task;
  const dataByName = new Map(designCase.testData.map(({ name, value }) => [name, value]));
  const dataReference = /\{\{data:([^{}\r\n]*)\}\}/g;
  const steps = uniqueItems(value.steps, row => {
    requireContract(isText(row.id) && isText(row.instruction), 'Each step needs a unique ID and instruction.');
    requireContract(!row.instruction.replace(dataReference, '').includes('{{data:'),
      'Use a complete {{data:EXACT NAME}} reference for each case input.');
    const instruction = row.instruction.replace(dataReference, (_, name) => {
      requireContract(dataByName.has(name), `The plan references unknown test data ${JSON.stringify(name)}. Use a supplied name.`);
      return JSON.stringify(dataByName.get(name));
    });
    return { id: row.id, instruction };
  }, 'Expected executable steps with unique IDs.');
  requireContract(Array.isArray(value.checkSteps) && value.checkSteps.length === designCase.checks.length,
    'The plan must map every check to an observation step exactly once.');
  const validSteps = new Set(steps.map(step => step.id));
  const checkSteps = new Map();
  for (const { checkId, stepId } of value.checkSteps) {
    requireContract(validSteps.has(stepId) && !checkSteps.has(checkId),
      'The plan references an unknown step or repeats the same check.');
    checkSteps.set(checkId, stepId);
  }
  const checks = designCase.checks.map(check => {
    requireContract(checkSteps.has(check.id), 'The plan omitted a frozen check.');
    return { ...check, stepId: checkSteps.get(check.id) };
  });
  const lookup = value.sameRecordLookup;
  const requirements = designMode === 'requirements';
  const route = requirements ? evidenceRoute(value.evidenceRoute) ?? designCase.evidenceRoute : undefined;
  const needsReadback = checks.some(check => check.evidenceScope === 'same_record_readback');
  requireContract(!requirements || !designCase.evidenceRoute || route === designCase.evidenceRoute,
    'Preserve the evidenceRoute from the case. Complete the corresponding evidence declaration without changing the type of exercise.');
  if (lookup === undefined || lookup === null) {
    if (!requirements) return { ...designCase, steps, checks };
    requireContract(!needsReadback && route !== 'save_and_reopen' && designCase.evidenceRoute !== 'save_and_reopen',
      'Supply sameRecordLookup with saveCheckId and the later readbackCheckId for the one new record. Do not guess confirmationQuote.');
    const offered = readTarget(value.readTarget, designCase.testData, checks, task);
    requireContract(!offered || !designCase.readTarget || digest(offered) === digest(designCase.readTarget),
      'Keep the original readTarget unchanged. Do not replace subject names, heading or sign-in requirements.');
    let target = designCase.readTarget ?? offered;
    const structured = checks.every(check => check.evidenceScope === 'browser_observation' && isText(check.concept));
    const data = designCase.testData;
    // An older draft with no route and one scope-supplied literal can only be
    // proposed as a strict read. No subset selection or write permission.
    if (!target && !route && structured && data.length === 1 && isText(data[0].value)
        && task.scope.includes(data[0].value)) target = { subjects: [data[0].name], basis: 'single_scope_literal' };
    const needsTarget = route === 'existing_record' || designCase.evidenceRoute === 'existing_record'
      || (!route && structured && data.length);
    requireContract(!needsTarget || target,
      'Specify readTarget with subjects listing every applicable testData name for an existing record, including multi-page reads. For a genuinely different exercise give evidenceRoute other. A new save and lookup needs sameRecordLookup.');
    requireContract(!target || !route || route === 'existing_record', 'Do not change an existing record read to a different exercise.');
    return { ...designCase, steps, checks, ...(target ? { readTarget: target, evidenceRoute: 'existing_record' }
      : { evidenceRoute: 'other' }) };
  }
  const { saveCheckId, readbackCheckId, confirmationQuote } = lookup;
  requireContract(!designCase.documentObservation && !designCase.readTarget && (confirmationQuote === undefined ||
    isText(confirmationQuote) && confirmationQuote.length <= 160)
    && checkSteps.has(saveCheckId) && checkSteps.has(readbackCheckId)
    && steps.findIndex(step => step.id === checkSteps.get(saveCheckId)) < steps.findIndex(step => step.id === checkSteps.get(readbackCheckId)),
  'Same-record lookup needs distinct ordered save and readback checks. Omit confirmationQuote when no wording is specified.');
  if (requirements) {
    requireContract(!value.readTarget && (!route || route === 'save_and_reopen') && designCase.evidenceRoute !== 'existing_record',
      'Keep an existing-record read separate from a new save and lookup.');
    const readback = checks.find(check => check.id === readbackCheckId);
    const save = checks.find(check => check.id === saveCheckId);
    requireContract([undefined, 'browser_observation', 'same_record_readback'].includes(readback.evidenceScope)
      && [undefined, 'browser_observation'].includes(save.evidenceScope)
      && (!needsReadback || readback.evidenceScope === 'same_record_readback'),
      'Map the save to its visible response and the readback to the same_record_readback check. Do not replace another kind of evidence.');
    // The explicitly ordered lookup imposes the stronger proof requirement
    // before the design is frozen and independently reviewed.
    readback.evidenceScope = 'same_record_readback';
  }
  const discover = !confirmationQuote && designMode === 'requirements'
    && designCase.testData.some(row => isText(row.value))
    && checks.find(check => check.id === readbackCheckId).evidenceScope === 'same_record_readback';
  return { ...designCase, steps, checks, ...(requirements ? { evidenceRoute: 'save_and_reopen' } : {}), sameRecordLookup: { saveCheckId, readbackCheckId,
    ...(confirmationQuote ? { confirmationQuote } : {}), ...(discover ? { binding: 'issued_reference' } : {}) } };
}

function freezeDesign(data) {
  const { preconditions, testData, checks, documentObservation, sameRecordLookup, readTarget } = data.testCase;
  // Changing a procedure or learning a UI caption must never change the business expectation.
  const businessDigest = digest({ sourceInputDigest: data.sourceInputDigest, preconditions, testData,
    ...(data.testCase.operatorRole ? { operatorRole: data.testCase.operatorRole } : {}), ...(readTarget ? { readTarget } : {}),
    checks: checks.map(({ stepId, ...check }) => check) });
  const needsConfirmation = (sameRecordLookup || checks.some(check => check.evidenceScope === 'same_record_readback'))
    && !sameRecordLookup?.confirmationQuote && sameRecordLookup?.binding !== 'issued_reference';
  const bindingPlan = {
    kind: documentObservation ? 'starting_document' : sameRecordLookup || needsConfirmation ? 'same_record' : 'runtime',
    status: needsConfirmation ? 'needs_confirmation' : documentObservation ? 'specified' : 'unbound',
  };
  const frozen = { ...data, businessDigest, bindingPlan };
  return { ...frozen, digest: digest(frozen) };
}

function sealReview(review) {
  return { ...review, reviewDigest: digest(review) };
}

export function verifyReviewedDesign(design, review, sources) {
  requireCurrentDesign(design);
  exactVersionedSources(design, sources);
  const { reviewDigest, ...decision } = review ?? {};
  requireContract(review?.designDigest === design.digest && (!design.businessDigest || reviewDigest === digest(decision))
    && digest(review.testerNoteRefs ?? []) === digest(design.testerNoteRefs ?? []),
    'The independent review no longer matches the saved design.');
}

function reviewData(value, design) {
  requireContract(['proceed', 'revise', 'blocked'].includes(value.verdict) && Array.isArray(value.findings)
    && isText(value.summary), 'The review needs a decision, findings and an explanation.');
  const checks = new Set(design.testCase.checks.map(check => check.id));
  const steps = new Set(design.testCase.steps.map(step => step.id));
  const findings = value.findings.map(row => {
    requireContract((row.checkId === undefined || checks.has(row.checkId)) && isText(row.issue)
      && (row.stepId === undefined || steps.has(row.stepId)) && ['blocking', 'advisory'].includes(row.severity), 'A review finding does not match the supplied check or severity contract.');
    requireContract(row.kind === undefined || ['unproven_expectation', 'unproven_precondition'].includes(row.kind), 'Unknown design review finding type.');
    return { ...(row.checkId === undefined ? {} : { checkId: row.checkId }), issue: row.issue,
      ...(row.stepId === undefined ? {} : { stepId: row.stepId }),
      ...(row.kind ? { kind: row.kind } : {}), severity: row.kind ? 'blocking' : row.severity };
  });
  for (const { id, evidenceScope } of design.testCase.checks) {
    if (evidenceScope === 'record_absence' && !findings.some(row => row.checkId === id && row.kind === 'unproven_expectation')) {
      findings.push({ checkId: id, issue: 'Confirming that no record was stored requires an authoritative observation outside the current browser evidence.',
        kind: 'unproven_expectation', severity: 'blocking' });
    }
  }
  const scopeBlocked = findings.some(row => row.kind);
  const verdict = value.verdict === 'proceed' && scopeBlocked ? 'revise' : value.verdict;
  requireContract(verdict !== 'proceed' || findings.every(row => row.severity !== 'blocking'),
    'A review with unresolved blocking findings cannot proceed.');
  const summary = verdict !== value.verdict ? 'Revise this case before running it. A required condition or expected result lacks evidence for the approved scope.' : value.summary;
  return sealReview({ designDigest: design.digest, verdict, findings, summary,
    ...(design.testerNoteRefs?.length ? { testerNoteRefs: design.testerNoteRefs } : {}) });
}

function exactVersionedSources(design, supplied) {
  const sourceMap = strictSources(supplied);
  requireContract(digest([...sourceMap.values()]) === design.sourceInputDigest,
    'The source excerpts provided for review differ from the frozen design inputs.');
  return [...sourceMap.values()];
}

function sourceInputs(sources) {
  return sources.map(({ upstream, evidence, git, ...input }) =>
    git ? { ...input, title: input.title.split('/').at(-1) } : input);
}

function fixedDesign(context, sources) {
  return {
    schema: 'astra-qa/design/1',
    sourceInputDigest: digest(sources),
    ...(context.testerNoteRefs?.length ? { testerNoteRefs: context.testerNoteRefs.map(noteReference) } : {}),
    ...(context.confirmationDigest ? { confirmationDigest: context.confirmationDigest } : {}),
    taskDigest: digest({ task: context.task, steering: context.steering ?? null }),
    runId: context.run.id,
    projectId: context.project.id,
  };
}

function planCase(ask, designCase, task, boundaryCase) {
  const proof = designCase.readTarget ? 'Preserve the named subject keys. Verify them again on the measured page.'
    : designCase.evidenceRoute === 'existing_record' ? 'Required output: readTarget with subjects listing the exact names of the subject keys. The route may span pages.'
    : designCase.evidenceRoute === 'save_and_reopen' || designCase.checks.some(check => check.evidenceScope === 'same_record_readback')
      ? 'Required output: sameRecordLookup with two ordered check IDs. The readback check uses the issued identifier.'
      : 'Choose readTarget for existing record fields, sameRecordLookup for a new issued-reference lookup or evidenceRoute other for a different exercise.';
  return ask('plan', {
    ...(task.designMode === 'requirements' ? { evidenceDecision: proof } : {}),
    scope: task.scope, clarifications: task.clarifications, designMode: task.designMode,
    ...(boundaryCase ? { boundaryCase } : {}),
    designCase: {
      ...designCase, testData: designCase.testData.map(({ name }) => ({ name })),
      checks: designCase.checks.map(({ id, title, expected, concept, fieldRole, observation, evidenceScope }) =>
        ({ id, title, expected, concept, fieldRole, observation, evidenceScope })),
    },
  }, value => planData(value, designCase, task));
}

function caseScenario(context, testCase, scenario) {
  return context.steering?.boundaryCase ? { title: testCase.title, objective: context.task.scope } : scenario;
}

export function reviseStep(design, context, stepId, instruction) {
  requireCurrentDesign(design);
  const testCase = {
    ...design.testCase,
    steps: design.testCase.steps.map(step => step.id === stepId ? { ...step, instruction } : step),
  };
  const data = {
    ...fixedDesign(context, context.sources), sourceKnowledge: design.sourceKnowledge,
    scenario: caseScenario(context, testCase, design.scenario),
    ...(design.boundary ? { boundary: design.boundary } : {}), testCase,
    ...(testCase.documentObservation && design.approvedDocumentIdentity ? { approvedDocumentIdentity: design.approvedDocumentIdentity } : {}),
  };
  return freezeDesign(data);
}

export function retainReviewedDesign(design, review, parent, run, sources) {
  requireCurrentDesign(design);
  requireContract(design.schema === 'astra-qa/design/1' && design.runId === parent.id
    && design.projectId === parent.projectId && run.projectId === parent.projectId
    && review?.designDigest === design.digest && review.verdict === 'proceed'
    && Array.isArray(review.findings) && review.findings.every(({ severity }) => severity !== 'blocking')
    && design.testCase?.checks.length, 'Only the original independently reviewed design can be retained.');
  verifyReviewedDesign(design, review, sources);
  // A frozen rerun retains business review. It has no consent to reuse or
  // disclose personal guidance from the original execution.
  const { digest: previousDigest, testerNoteRefs: oldNotes, ...previous } = design;
  const rebound = { ...previous, runId: run.id };
  const data = { ...rebound, digest: digest(rebound) };
  const { reviewDigest, testerNoteRefs: oldReviewNotes, ...decision } = review;
  return { design: data, review: sealReview({ ...decision, designDigest: data.digest }), previousDigest };
}

export function createEngine({ model, browser } = {}) {
  function stage(context, work) {
    const calls = [];
    const sessionIds = new Map();
    function accountModel(pendingCall) {
      context.onProgress?.({ calls: [...calls], pendingCall });
    }
    async function ask(role, input, validate, signal = context.signal, attempts = 2) {
      const sessionId = sessionIds.get(role) ?? randomUUID();
      sessionIds.set(role, sessionId);
      const prompt = systemPrompt(role, Boolean(context.steering?.boundaryCase || context.design?.boundary), context.task?.designMode, input);
      const promptSha256 = digest(prompt);
      const supplied = input.testerNotes?.length ? { testerNoteRefs: input.testerNotes.map(noteReference) } : {};
      const messages = [
        { role: 'system', content: prompt },
        { role: 'user', content: JSON.stringify(input) }
      ];
      let failure;
      for (let attempt = 0; attempt < attempts; attempt++) {
        signal?.throwIfAborted();
        context.checkAuthority?.();
        let result;
        const pending = { role, sessionId, promptSha256, ...supplied, usageStatus: 'unknown', status: 'in_progress', startedAt: new Date().toISOString() };
        accountModel(pending);
        try {
          result = await model.complete({ role, sessionId, messages, signal, checkAuthority: context.checkAuthority });
        } catch (error) {
          calls.push(error.receipt ? { ...error.receipt, promptSha256, ...supplied } : { ...pending, status: 'interrupted' });
          accountModel(null);
          throw error;
        }
        const receipt = { ...result.receipt, promptSha256, ...supplied, outputSha256: digest(result.text) };
        calls.push(receipt);
        accountModel(null);
        if (context.testerNotes?.length) context.checkAuthority();
        try {
          const parsed = parseModelJSON(result.text);
          if (role === 'scenario' && Object.hasOwn(parsed, 'evidenceRoute')) {
            // Only retain the type. Model-provided keys and values can contain private data.
            receipt.outputNotice = { code: 'ignored_scenario_route', shape: routeShape(parsed.evidenceRoute) };
          }
          return validate(parsed);
        } catch (error) {
          if (!(error instanceof StageError)) throw error;
          failure = error;
          receipt.outputError = { code: error.code, message: error.message };
          messages.push(
            { role: 'assistant', content: result.text },
            { role: 'user', content: 'Correct the output using the original inputs and return the full JSON object. ' + error.message }
          );
        }
      }
      throw failure;
    }
    return (async () => {
      try {
        if (!model) throw new StageError('model_unavailable', 'No model is configured.', 'unavailable');
        const result = await work(ask);
        return { status: 'ok', data: result, calls };
      } catch (error) {
        const status = error.status ?? (error.receipt?.status === 'unavailable' ? 'unavailable' : 'failed');
        return {
          status, data: error.data ?? null, calls,
          error: {
            code: error.code ?? (context.signal?.aborted ? 'cancelled' : 'stage_failed'),
            message: error.code ? error.message : context.signal?.aborted ? 'The run was cancelled.' : 'The stage could not complete.'
          }
        };
      }
    })();
  }

  return {
    capabilities: () => ({ model: model ? 'configured' : 'unavailable', browser: browser ? 'configured' : 'unavailable' }),

    research(context) {
      return stage(context, async ask => {
        const sourceMap = strictSources(context.sources);
        const notes = checkedNotes(context, { research: true });
        const { testerNotes, ...task } = context.task;
        return ask('research', {
          ...task, ...(notes.length ? { testerNotes: notes } : {}), sources: sourceInputs([...sourceMap.values()])
        }, value => {
          requireContract(isText(value.answer), 'The research answer is missing.');
          const findings = groundedFindings(value.findings, sourceMap);
          const conflicts = value.conflicts === undefined ? [] : groundedFindings(value.conflicts, sourceMap);
          requireContract(conflicts.every(({ citations: refs }) => new Set(refs.map(ref => ref.documentId)).size > 1),
            'Each source conflict must cite both distinct documents.');
          return { answer: value.answer, findings, questions: questions(value.questions), ...(conflicts.length ? { conflicts } : {}) };
        });
      });
    },

    design(context) {
      return stage(context, async ask => {
        requireContract(!context.task.testerNotes, 'Design the expected outcomes from approved sources without tester notes.');
        const sourceMap = strictSources(context.sources);
        if (!sourceMap.size) {
          throw new StageError('missing_sources', 'Select original source excerpts for the confirmed QA scope.', 'blocked');
        }
        const sources = [...sourceMap.values()];
        const revision = context.steering?.revision;
        const input = {
          task: context.task, revisionRequest: revision?.request, sources: sourceInputs(sources),
          decisions: context.steering?.decisions, boundaryCase: context.steering?.boundaryCase,
          fixedTestInput: context.steering?.fixedTestInput,
        };
        const data = fixedDesign(context, sources);
        try {
          const sourceKnowledge = await ask('source-knowledge', input, value => ({
            rules: groundedFindings(value.rules, sourceMap), questions: questions(value.questions)
          }));
          data.sourceKnowledge = sourceKnowledge;
          if (!sourceKnowledge.rules.length || sourceKnowledge.questions.length) {
            throw new StageError('unresolved_rule', 'The selected sources do not establish an expected outcome.', 'blocked');
          }
          const scenario = await ask('scenario', {
            scope: context.task.scope, ruleStatements: sourceKnowledge.rules.map(rule => rule.statement),
            ...(input.boundaryCase ? { boundaryCase: input.boundaryCase, confirmedStudyScope: context.task.confirmedStudyScope } : {}),
          }, scenarioData);
          data.scenario = scenario;
          const { rules, byRef } = selectableRules(sourceKnowledge, data);
          const designCase = await ask('case-data', {
            ...input, sourceKnowledge: { ...sourceKnowledge, rules }, scenario, priorTestData: revision?.priorTestData,
            ...(context.task.designMode === 'requirements' ? {} :
              { registeredSignInAvailable: Boolean(context.approvedDocumentIdentity) }),
          }, value => caseData(value, sourceMap, byRef, context));
          if (designCase.questions) {
            data.caseDataQuestions = designCase.questions;
            throw new StageError('unresolved_test_data', 'The case needs clarification on its required test data.', 'blocked');
          }
          data.caseData = designCase;
          if (input.fixedTestInput) requireBoundaryValue(designCase, input.fixedTestInput);
          if (input.boundaryCase) {
            requireBoundaryValue(designCase, input.boundaryCase);
            data.boundary = input.boundaryCase;
            data.scenario = caseScenario(context, designCase, scenario);
          }
          data.testCase = await planCase(ask, designCase, context.task, input.boundaryCase);
          if (data.testCase.documentObservation && context.approvedDocumentIdentity) {
            data.approvedDocumentIdentity = context.approvedDocumentIdentity;
          }
        } catch (error) {
          error.data = { ...data, partial: true };
          throw error;
        }
        delete data.caseData;
        return freezeDesign(data);
      });
    },

    designBoundary(context) {
      return stage(context, async ask => {
        const sourceMap = strictSources(context.sources);
        const input = {
          task: context.task, decisions: context.steering?.decisions,
          sources: sourceInputs([...sourceMap.values()]),
        };
        const data = {};
        try {
          data.sourceKnowledge = await ask('source-knowledge', input, value => ({
            rules: groundedFindings(value.rules, sourceMap), questions: questions(value.questions),
          }));
          if (!data.sourceKnowledge.rules.length || data.sourceKnowledge.questions.length) {
            throw new StageError('unresolved_rule', 'The selected sources do not establish the applicable expectation.', 'blocked');
          }
          data.scenario = await ask('scenario', {
            scope: context.task.scope, ruleStatements: data.sourceKnowledge.rules.map(rule => rule.statement),
          }, scenarioData);
          const { rules, byRef } = selectableRules(data.sourceKnowledge, fixedDesign(context, [...sourceMap.values()]));
          const prepared = await ask('boundary-cases', { ...input, ...data, sourceKnowledge: { ...data.sourceKnowledge, rules } }, value => {
            const unresolved = value.questions === undefined ? [] : questions(value.questions);
            if (unresolved.length) return { questions: unresolved };
            const boundary = boundaryData(value.boundary ?? {}, sourceMap);
            requireContract(Array.isArray(value.cases) && value.cases.length === boundary.cases.length,
              'Return three separate designs for below, equal and above.');
            const cases = boundary.cases.map(({ position, value: fixed }) => {
              const row = value.cases.find(entry => entry.position === position);
              requireContract(row, `The ${position} case is missing.`);
              const preparedCase = caseData(row, sourceMap, byRef, context, position);
              requireContract(!preparedCase.questions, 'Return unresolved questions at the top level.');
              requireBoundaryValue(preparedCase, { field: boundary.field, value: fixed });
              return { position, caseData: preparedCase };
            });
            return { boundary, cases };
          });
          if (prepared.questions) {
            data.caseDataQuestions = prepared.questions;
            throw new StageError('unresolved_boundary', 'Clarify the threshold, admissible increment or applicable rule.', 'blocked');
          }
          return { ...data, ...prepared };
        } catch (error) {
          error.data = { ...data, partial: true };
          throw error;
        }
      });
    },

    planBoundaryCase(context) {
      return stage(context, async ask => {
        const sources = [...strictSources(context.sources).values()];
        const { sourceKnowledge, caseData } = context.prepared;
        const boundary = context.steering.boundaryCase;
        requireBoundaryValue(caseData, boundary);
        const data = {
          ...fixedDesign(context, sources), sourceKnowledge, scenario: caseScenario(context, caseData), boundary,
          testCase: await planCase(ask, caseData, context.task, boundary),
        };
        if (data.testCase.documentObservation && context.approvedDocumentIdentity) {
          data.approvedDocumentIdentity = context.approvedDocumentIdentity;
        }
        return freezeDesign(data);
      });
    },

    reviewDesign(context) {
      return stage(context, async ask => {
        const { design } = context;
        requireCurrentDesign(design);
        requireContract(context.run.id === design.runId && context.project.id === design.projectId
          && digest({ task: context.task, steering: context.steering ?? null }) === design.taskDigest,
        'The saved design differs from the current approved run or scope.');
        if (context.steering?.boundaryCase) requireBoundaryValue(design.testCase, context.steering.boundaryCase);
        if (context.steering?.fixedTestInput) requireBoundaryValue(design.testCase, context.steering.fixedTestInput);
        const revision = context.steering?.revision;
        const documentFields = startingDocumentFields(design.testCase);
        const testerNotes = checkedNotes(context);
        return ask('design-review', {
          ...(testerNotes.length ? { testerNotes } : {}),
          task: context.task, revisionRequest: revision?.request, priorTestData: revision?.priorTestData,
          decisions: context.steering?.decisions, boundaryCase: context.steering?.boundaryCase,
          fixedTestInput: context.steering?.fixedTestInput,
          stepRevision: context.steering?.stepRevision,
          sources: sourceInputs(exactVersionedSources(design, context.sources)), scenario: design.scenario, testCase: design.testCase,
          ...(documentFields ? { startingDocumentEvidence: {
            ...documentFields, registeredSignInPinned: Boolean(design.approvedDocumentIdentity),
          } } : {}),
        }, value => reviewData(value, design));
      });
    },

    execute(context) {
      return stage(context, async ask => {
        if (context.design?.bindingPlan?.status === 'needs_confirmation') {
          throw new StageError('binding_unavailable', 'This case needs a verified save confirmation before an automated write.', 'blocked');
        }
        if (!browser) throw new StageError('browser_unavailable', 'The browser worker is not configured.', 'unavailable');
        return executeBrowser(context, browser, ask);
      });
    },

    reviewExecution(context) {
      return stage(context, async ask => reviewExecutionEvidence(context, ask));
    }
  };
}
