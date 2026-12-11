import { randomUUID } from 'node:crypto';
import { sha256 } from '../../knowledge/index.mjs';
import { digest, requireCurrentDesign } from '../../engine/contracts.mjs';
import { caseParentId, caseSourceReferences, isCase } from './cases.mjs';
import { RequestError, requiredText } from './errors.mjs';
import { assertSourceAccess } from './knowledge.mjs';
import { checkProofScope, needsReadbackJournal, observationScopeLabels, proofLimitLabels, readbackJournalId,
  readbackReviewDetails, readbackReviewText } from './review-details.mjs';
import { savedArtifacts } from './workflow.mjs';

const now = () => new Date().toISOString();
const sourceStates = new Set(['local', 'verified', 'retained', 'outdated']);
const measuredVerdicts = new Set(['pass', 'fail']);

function unknownEffect(run) {
  return run?.execution?.result?.data?.terminal === 'effect_unknown' &&
    !run.reconciliations?.some(({ status }) => status === 'record_reopened');
}

function caseLineage(store, run) {
  const visited = new Set();
  while (run && !visited.has(run.id)) {
    visited.add(run.id);
    const parentId = caseParentId(run);
    if (!parentId) break;
    run = store.run(run.projectId, parentId);
  }
  return [...visited].at(-1);
}

function itemState(project, item, run) {
  if (item.skippedAt) return 'skipped';
  if (!item.runId) return 'waiting';
  if (!run) return 'missing';
  if (run.active) return 'active';
  if (unknownEffect(run)) return 'unknown';
  if (run.execution?.result) return 'finished';
  if (run.rerun.mode === 'current' && project.snapshots.at(-1)?.id !== run.snapshotId) return 'outdated';
  if (run.design?.result && (run.design.result.status !== 'ok' || run.designReview?.result?.data?.verdict !== 'proceed')) {
    return 'design_blocked';
  }
  return 'ready';
}

const completedItem = item => ['finished', 'skipped'].includes(item.state);

export function createReruns({ store, workflow }) {
  const requiredGroup = (projectId, id) => {
    const group = store.rerun(projectId, id);
    if (!group) throw new RequestError(404, 'This batch of reruns could not be found.');
    return group;
  };
  function withStates(project, group) {
    return group.items.map(item => ({ ...item, state: itemState(project, item, store.run(project.id, item.runId ?? '')) }));
  }
  function next(project, group) {
    return withStates(project, group).find(item => !completedItem(item));
  }
  function currentItem(project, group, parentRunId) {
    const item = next(project, group);
    if (group.pausedAt || !item || item.parentRunId !== parentRunId) {
      throw new RequestError(409, 'The order or status of the reruns has changed. Reopen the rerun list.');
    }
    return item;
  }
  function assertVersion(group, body) {
    if (body.version !== group.version) throw new RequestError(409, 'The rerun list has changed. Reopen it and confirm again.');
  }
  function change(group) {
    group.version++;
    store.replaceRerun(group);
  }
  return {
    list(project) {
      return store.reruns(project.id).map(group => ({ id: group.id, createdAt: group.createdAt,
        count: group.items.length, paused: Boolean(group.pausedAt), complete: !next(project, group) }));
    },
    view(project, id) {
      const group = requiredGroup(project.id, id);
      const items = withStates(project, group);
      return { ...group, items, currentParentRunId: items.find(item => !completedItem(item))?.parentRunId };
    },
    create(project, body) {
      const ids = body.runIds;
      if (!Array.isArray(ids) || !ids.length || ids.some(id => typeof id !== 'string') || new Set(ids).size !== ids.length) {
        throw new RequestError(400, 'Select distinct cases in the order you want to rerun them.');
      }
      for (const id of ids) {
        const run = store.run(project.id, id);
        if (!run || !isCase(run) || run.active || (run.rerun && !run.design?.result)) {
          throw new RequestError(409, 'A selected case has changed, is still in progress or belongs to another project. Select the cases again.');
        }
      }
      const group = { id: randomUUID(), projectId: project.id, createdAt: now(), version: 1,
        items: ids.map(parentRunId => ({ parentRunId })) };
      store.insertRerun(group);
      return group;
    },
    async start(project, id, body) {
      const { mode, parentRunId, snapshotId } = body;
      if (body.confirm !== true || !['frozen', 'current'].includes(mode)) {
        throw new RequestError(400, 'Choose and confirm the basis for this rerun.');
      }
      function validate(latest, group) {
        assertVersion(group, body);
        const item = currentItem(latest, group, parentRunId);
        if (item.state !== 'waiting') throw new RequestError(409, 'This case already has a rerun. Open it from the rerun list.');
        const parent = store.run(latest.id, parentRunId);
        const snapshot = mode === 'current' ? latest.snapshots.at(-1) : latest.snapshots.find(({ id }) => id === parent?.snapshotId);
        if (!parent || !snapshot?.sources.length || snapshot.id !== snapshotId) {
          throw new RequestError(409, 'The selected knowledge version has changed or has no available originals. Choose again.');
        }
        if (mode === 'current' && snapshot.connection) {
          for (const source of snapshot.sources) assertSourceAccess(latest, snapshot, source);
        }
        return parent;
      }
      const measurement = mode === 'current' && body.measurement ? {
        field: requiredText(body.measurement.field, 'Field to fix for this rerun', 120),
        value: requiredText(body.measurement.value, 'Fixed test value', 120),
        provenance: 'operator_declared',
      } : undefined;
      if (measurement && !/^-?\d{1,15}(?:\.\d{1,9})?$/u.test(measurement.value)) {
        throw new RequestError(400, 'Enter a number as the fixed test value. You can keep decimal places.');
      }
      const parent = validate(project, requiredGroup(project.id, id));
      const child = await workflow.prepareRerun(project, parent, id, mode, snapshotId, measurement);
      const latest = store.project(project.id);
      const group = requiredGroup(project.id, id);
      validate(latest, group);
      if (mode === 'frozen') {
        const snapshot = latest.snapshots.find(({ id }) => id === snapshotId);
        for (const anchor of caseSourceReferences(child)) {
          const source = snapshot.sources.find(({ id }) => id === anchor.documentId);
          if (!source || sourceBlocked(latest, source)) throw new RequestError(403, 'A source from the original case is currently unavailable.');
          assertSourceAccess(latest, snapshot, source);
        }
        if (child.confirmation.decisions?.some(({ id }) => store.decision(project.id, id)?.retraction)) {
          throw new RequestError(409, 'A business decision used in the original case has been withdrawn. Start new research using the current knowledge version.');
        }
      }
      group.items.find(item => item.parentRunId === parentRunId).runId = child.id;
      group.version++;
      store.insertRerunChild(group, child);
      return child;
    },
    update(project, id, operation, body) {
      const group = requiredGroup(project.id, id);
      assertVersion(group, body);
      if (operation === 'pause') {
        const item = next(project, group);
        if (!item || group.pausedAt) throw new RequestError(409, 'This rerun list has no work to stop.');
        group.pausedAt = now();
        change(group);
        if (item.state === 'active') workflow.requestStop(store.run(project.id, item.runId));
      } else if (operation === 'resume') {
        if (!group.pausedAt || next(project, group)?.state === 'active') {
          throw new RequestError(409, 'Wait for the stop result to be saved before resuming reruns.');
        }
        delete group.pausedAt;
        change(group);
      } else {
        const item = currentItem(project, group, body.parentRunId);
        if (['active', 'unknown'].includes(item.state)) {
          throw new RequestError(409, 'Wait for the work to finish or check the result in read-only mode first.');
        }
        const stored = group.items.find(({ parentRunId }) => parentRunId === item.parentRunId);
        if (operation === 'reset') {
          if (!['ready', 'outdated', 'design_blocked', 'missing'].includes(item.state)) {
            throw new RequestError(409, 'This case has execution history. Start a separate batch of reruns from the case library.');
          }
          (stored.previousRunIds ??= []).push(stored.runId);
          delete stored.runId;
        } else {
          stored.skippedAt = now();
        }
        change(group);
      }
      return this.view(project, id);
    },
    assertWork(project, run, { writing = false, executing = false } = {}) {
      if (run.rerun) {
        const group = requiredGroup(project.id, run.rerun.groupId);
        const item = currentItem(project, group, run.rerun.parentRunId);
        if (item.runId !== run.id) throw new RequestError(409, 'A new run exists for this rerun. Open the current case from the rerun list.');
        if (run.rerun.mode === 'current' && project.snapshots.at(-1)?.id !== run.snapshotId) {
          throw new RequestError(409, 'The current knowledge version has changed. Return to the rerun list and choose the basis again.');
        }
      }
      if (!executing) return;
      const rootId = caseLineage(store, run);
      for (const other of store.runs(project.id)) {
        if (other.id === run.id || !other.execution || (!run.rerun && !other.rerun) || caseLineage(store, other) !== rootId) continue;
        if (writing && unknownEffect(other)) {
          throw new RequestError(409, 'A related case has an unconfirmed write. Reopen that run and check it in read-only mode first.');
        }
        if (other.active === 'execution' && (writing || other.authorization?.allowWrites)) {
          throw new RequestError(409, 'A related case is still running. Wait for its results to be saved before starting this run.');
        }
      }
    },
  };
}

function targetFor(run) {
  const authorization = run.authorization;
  const url = authorization?.url ? new URL(authorization.url) : null;
  const declared = authorization?.targetBuild;
  return { origin: url?.origin ?? null, path: url?.pathname ?? null, siteRevision: authorization?.sitePolicy?.revision ?? null,
    build: declared?.provenance === 'operator_declared' ? declared.value : null,
    declaredBy: declared?.provenance === 'operator_declared' ? 'operator_declared' : null };
}

function sourceBlocked(project, source) {
  return source.upstream && project.knowledgeAccessBlocks?.includes(JSON.stringify([
    source.upstream.origin, source.upstream.kbId, source.upstream.documentId,
  ]));
}

async function comparisonSide(project, run, store, projectKnowledge) {
  const snapshot = project.snapshots.find(({ id }) => id === run.snapshotId);
  const anchors = run.confirmation?.sources ?? [];
  const identity = { runId: run.id, createdAt: run.createdAt, version: snapshot?.number ?? null };
  const withheld = { ...identity, authority: 'unavailable', status: 'source_unavailable', target: {}, sources: [], checks: [] };
  let integrity;
  try {
    integrity = await projectKnowledge.openRun(project.id, run, snapshot);
  } catch (error) {
    if (!error.status) throw error;
    return withheld;
  }
  const base = { ...identity, target: targetFor(run), authority: 'available', mode: run.rerun?.mode ?? null,
    authorization: Boolean(run.authorization) };

  const design = run.design?.result?.data;
  const execution = run.execution?.result?.data;
  const review = run.executionReview?.result?.data;
  const designReview = run.designReview?.result?.data;
  const artifacts = new Map(savedArtifacts(run).map(item => [item.id, item]));
  const artifactStates = new Map();
  const citedIds = new Set([...(execution?.checks ?? []), ...(review?.checks ?? [])].flatMap(item =>
    [...(item.evidenceIds ?? []), ...(item.blockedBy?.evidenceIds ?? [])]));
  if (review?.checks?.some(check => needsReadbackJournal(design?.testCase, check))) citedIds.add(readbackJournalId);
  await Promise.all([...citedIds].map(async id => {
    const artifact = artifacts.get(id);
    let state = 'missing';
    if (artifact) {
      try {
        state = sha256(await store.readArtifact(project.id, run.id, artifact.path)) === artifact.sha256 ? 'verified' : 'mismatch';
      } catch { /* The original is missing or unavailable. */ }
    }
    artifactStates.set(id, state);
  }));
  let designVerified = false;
  try {
    requireCurrentDesign(design);
    designVerified = design.runId === run.id && design.projectId === project.id && design.sourceInputDigest === digest(anchors);
  } catch { /* Legacy or incomplete records remain visible, without a verified comparison. */ }
  const reviewLinked = Boolean(designVerified && execution?.runId === run.id && execution?.projectId === project.id
    && execution?.designDigest === design.digest && execution.authorizationDigest === digest(run.authorization)
    && review?.designDigest === design.digest);
  const reviewDetails = reviewLinked ? await readbackReviewDetails(run, store.artifactDir(project.id, run.id)) : new Map();
  const latest = store.project(project.id);
  if (run.confirmation?.decisions?.some(({ id }) => {
    const decision = store.decision(project.id, id);
    return !decision || decision.retraction;
  })) return withheld;
  if (snapshot?.connection) {
    try {
      for (const reference of caseSourceReferences(run)) {
        const source = snapshot.sources.find(({ id }) => id === reference.documentId);
        if (!source || sourceBlocked(latest, source)) return withheld;
        assertSourceAccess(latest, snapshot, source);
      }
    } catch (error) {
      if (!error.status) throw error;
      return withheld;
    }
  }
  const checks = (design?.testCase?.checks ?? []).map(check => {
    const observed = execution?.checks?.find(({ checkId }) => checkId === check.id);
    const reviewed = review?.checks?.find(({ checkId }) => checkId === check.id);
    const evidenceIds = [...new Set([...(observed?.evidenceIds ?? []), ...(reviewed?.evidenceIds ?? []),
      ...(observed?.blockedBy?.evidenceIds ?? [])])];
    if (needsReadbackJournal(design.testCase, reviewed)) evidenceIds.push(readbackJournalId);
    const evidence = evidenceIds.map(id => ({ id, state: artifactStates.get(id) ?? 'missing' }));
    const detail = reviewDetails.get(check.id);
    const { findings, limit, observationScope } = checkProofScope({ design, designReview, execution, check, review: reviewed, result: review });
    const verified = reviewLinked && !limit && measuredVerdicts.has(reviewed?.verdict) && reviewed.evidenceIds?.length > 0
      && evidenceIds.every(id => artifactStates.get(id) === 'verified');
    return { id: check.id, title: check.title, expected: check.expected, observed: observed?.observed ?? null,
      observationStatus: observed?.status ?? null, verdict: reviewed?.verdict ?? null,
      reviewReason: detail ? readbackReviewText(detail) : reviewed?.reason ?? null,
      currentVerdict: verified ? reviewed.verdict : reviewed ? 'inconclusive' : null,
      proofLimit: proofLimitLabels[limit] ?? null, observationScope: observationScopeLabels[observationScope] ?? null,
      designNotes: findings.map(({ issue }) => issue),
      reviewedQuote: reviewed?.observation?.quote ?? null, evidenceIds, evidence,
      verified };
  });
  const pinnedById = new Map(anchors.map(item => [item.id, item]));
  const rules = new Map();
  for (const cite of (design?.sourceKnowledge?.rules ?? []).flatMap(({ citations }) => citations ?? [])) {
    const anchor = pinnedById.get(cite.id);
    if (!anchor || !cite.locator || !sourceStates.has(integrity[anchor.documentId])) continue;
    const { startLine, endLine } = cite.locator;
    const citedText = anchor.text.split('\n').slice(startLine - anchor.locator.startLine,
      endLine - anchor.locator.startLine + 1).join('\n');
    if (cite.documentId !== anchor.documentId || cite.sha256 !== anchor.sha256 || cite.version !== anchor.version
      || startLine < anchor.locator.startLine || endLine > anchor.locator.endLine || !citedText.includes(cite.quote)) continue;
    rules.set(JSON.stringify([cite.documentId, startLine, endLine, cite.quote]), {
      documentId: anchor.documentId, title: anchor.title, version: anchor.version, locator: cite.locator, quote: cite.quote,
    });
  }
  const status = run.active ? 'active' : execution?.terminal === 'effect_unknown' ? 'effect_unknown' :
    review?.verdict ?? (run.execution ? 'inconclusive' : 'not_run');
  const currentStatus = status === 'pass' && checks.some(check => !check.verified) ||
    status === 'fail' && !checks.some(check => check.currentVerdict === 'fail') ? 'inconclusive' : status;
  return { ...base, title: design?.testCase?.title ?? null, boundary: run.caseGroup ? {
    field: run.caseGroup.field, value: run.caseGroup.value, position: run.caseGroup.position,
    threshold: run.caseGroup.threshold, increment: run.caseGroup.increment,
  } : run.rerun?.measurement ?? null,
  snapshotId: snapshot?.id ?? null, rules: [...rules.values()],
  sourcesVerified: caseSourceReferences(run).every(({ documentId }) => sourceStates.has(integrity[documentId])),
  sources: anchors.map(({ documentId, title, version, sha256, locator, evidence }) =>
    ({ documentId, title, version, sha256, locator, locations: evidence?.locations, access: integrity[documentId] ?? 'missing' })),
  status, currentStatus,
  designStatus: run.designReview?.result?.data?.verdict ?? run.design?.result?.status ?? null,
  executionStatus: execution?.terminal ?? run.execution?.result?.status ?? null,
  executionReason: execution?.reason ?? run.execution?.result?.error?.message ?? null,
  manualExpectationConfirmation: run.authorization?.expectedConfirmedAt ?? null,
  testData: design?.testCase?.testData ?? [], preconditions: design?.testCase?.preconditions ?? [], checks,
  reviewLinked, writeEffectReconciled: execution?.terminal === 'effect_unknown' && !unknownEffect(run),
  policyDigest: run.authorization ? digest(run.authorization.sitePolicy ?? null) : null,
  decisionIds: (run.confirmation?.decisions ?? []).map(({ id }) => id).sort() };
}

export async function buildComparison({ project, before, after, store, projectKnowledge }) {
  if (!before || !after || before.projectId !== project.id || after.projectId !== project.id || after.rerun?.parentRunId !== before.id) {
    throw new RequestError(404, 'This rerun could not be matched to its original case.');
  }
  const [oldResult, newResult] = await Promise.all([before, after].map(run => comparisonSide(project, run, store, projectKnowledge)));
  const reasons = [];
  const reason = (code, text) => reasons.push({ code, text });
  const different = (left, right) => digest(left ?? null) !== digest(right ?? null);
  if (oldResult.authority !== 'available' || newResult.authority !== 'available') {
    reason('source_unavailable', 'Sources or business decisions are unavailable for at least one run.');
  } else {
    const pins = side => [...new Set(side.sources.map(source => JSON.stringify([source.documentId, source.version, source.sha256])))].sort();
    if ([oldResult, newResult].some(side => !side.sources.length || !side.sourcesVerified)) {
      reason('source_proof_missing', 'An original is missing, has changed or cannot be verified for at least one run.');
    }
    if (different(pins(oldResult), pins(newResult))) reason('source_changed', 'The originals or their versions differ. Check the rules used for each run.');
    if (different(oldResult.decisionIds, newResult.decisionIds)) reason('decision_changed', 'The business decisions used in the two runs differ.');
    const inputs = side => [...side.testData].map(({ name, value }) => [name, value]).sort();
    if (different(inputs(oldResult), inputs(newResult))) reason('input_changed', 'The fixed test data differs or the fields could not be matched across the two runs.');
    if (different(oldResult.preconditions, newResult.preconditions)) reason('conditions_changed', 'The recorded preconditions or conditions differ between the runs.');
    if (oldResult.boundary && newResult.boundary && different([oldResult.boundary.field, oldResult.boundary.value],
      [newResult.boundary.field, newResult.boundary.value])) reason('boundary_changed', 'The threshold test value or field differs.');
    const expectations = side => side.checks.map(({ expected }) => expected).sort();
    if (different(expectations(oldResult), expectations(newResult))) reason('expectation_changed', 'The expected results or checks differ. The same site behavior can lead to different verdicts.');
  }
  if (!oldResult.target.build || !newResult.target.build) reason('build_unknown', 'At least one run is missing a target version. The deployment may have differed.');
  else if (oldResult.target.build !== newResult.target.build) reason('build_changed', 'The testers recorded different target versions.');
  if (!oldResult.target.origin || !newResult.target.origin) reason('target_unknown', 'At least one run has no verifiable test target.');
  else if (oldResult.target.origin !== newResult.target.origin || oldResult.target.path !== newResult.target.path ||
    different(oldResult.policyDigest, newResult.policyDigest)) reason('environment_changed', 'The test site, start page or registered permissions differ.');
  if ([oldResult, newResult].some(side => !side.reviewLinked || !side.checks.length || side.checks.some(check => !check.verified))) {
    reason('proof_incomplete', 'At least one run was not executed or independently reviewed, or has observations or originals that could not be verified.');
  }
  if ([oldResult, newResult].some(side => side.executionStatus === 'effect_unknown')) {
    reason('unknown_effect', 'At least one run initially had an unconfirmed write. The run record keeps any separate read-only verification.');
  }
  return { before: oldResult, after: newResult, reasons, comparable: reasons.length === 0 };
}
