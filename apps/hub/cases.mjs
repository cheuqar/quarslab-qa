import { randomUUID } from 'node:crypto';
import { RequestError, requiredText } from './errors.mjs';

export const sourceKey = ({ documentId, sha256, version, locator }) =>
  JSON.stringify([documentId, sha256, version, locator.startLine, locator.endLine, locator.startColumn, locator.endColumn]);

export function caseResearchSources(run) {
  return [...(run.rerun?.inheritedResearchSources ?? []), ...(run.research ?? []).flatMap(({ sources }) => sources ?? [])];
}

export function caseSourceReferences(run) {
  return [...caseResearchSources(run), ...(run.confirmation?.sources ?? [])];
}

export function studyId(run) {
  return run.decisionStudyId ?? run.caseGroup?.studyRunId ?? run.id;
}

export function decisionOptions(store, run) {
  const root = studyId(run);
  // A case from an older continued study may only have its direct study link.
  const linked = root !== run.id && store.run(run.projectId, root);
  const study = linked ? studyId(linked) : root;
  return store.decisions(run.projectId).filter((decision) => decision.snapshotId === run.snapshotId &&
    (decision.reuse === 'project' || decision.studyRunId === study ||
      store.run(run.projectId, decision.studyRunId)?.decisionStudyId === study));
}

export function selectedDecisions(store, run, ids, sources) {
  if (ids === undefined) return [];
  if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string')) {
    throw new RequestError(400, 'Choose the applicable business decisions.');
  }
  const choices = new Map(decisionOptions(store, run).map((decision) => [decision.id, decision]));
  const selectedLines = sources && new Set(sources.map(sourceKey));
  return [...new Set(ids)].map((id) => {
    const decision = choices.get(id);
    if (!decision || decision.retraction) {
      throw new RequestError(409, 'A business decision has been withdrawn or does not apply to this research and knowledge version.');
    }
    if (selectedLines && !decision.sources.every((source) => selectedLines.has(sourceKey(source)))) {
      throw new RequestError(409, 'Select all the source excerpts behind the business decision. You can apply the decision in a follow-up question first.');
    }
    return decision;
  });
}

export function decisionInputs(decisions, sources) {
  const byKey = new Map(sources.map((source) => [sourceKey(source), source.id]));
  return decisions?.length ? decisions.map(({ id, question, answer, scope, reuse, sources: anchors }) => ({
    id, question, answer, scope, reuse, sourceIds: anchors.map((source) => byKey.get(sourceKey(source))),
  })) : undefined;
}

export function addDecisionSources(sources, decisions) {
  const used = new Set(sources.map(sourceKey));
  for (const source of decisions.flatMap((decision) => decision.sources)) {
    const key = sourceKey(source);
    if (used.has(key)) continue;
    used.add(key);
    sources.push({ ...source, id: `S${sources.length + 1}` });
  }
}

export function makeDecision(run, turn, sources, body) {
  if (run.confirmation || !turn || body.confirm !== true || !['project', 'study'].includes(body.reuse)) {
    throw new RequestError(400, 'Use research with an open scope, check the sources and choose how long the decision applies before confirming it.');
  }
  return {
    id: randomUUID(), snapshotId: run.snapshotId, studyRunId: studyId(run), turnId: turn.id,
    reuse: body.reuse, sources,
    question: requiredText(body.question, 'Question to resolve', 2000),
    answer: requiredText(body.answer, 'Confirmed business decision', 3000),
    scope: requiredText(body.scope, 'When the decision applies', 3000),
    confirmedAt: new Date().toISOString(),
  };
}

export function caseStatus(run) {
  return run.execution?.result?.data?.terminal === 'effect_unknown' ? 'effect_unknown' :
    run.executionReview?.result?.data?.verdict ?? run.executionReview?.result?.status ?? run.execution?.result?.status ??
    run.designReview?.result?.data?.verdict ?? run.designReview?.result?.status ?? (run.active ? 'active' : run.design?.result?.status ?? 'draft');
}

export const caseParentId = (run) => run.rerun?.parentRunId ?? run.revision?.parentRunId;

export function unknownEffect(run) {
  return run?.execution?.result?.data?.terminal === 'effect_unknown' &&
    !run.reconciliations?.some(({ status }) => status === 'record_reopened');
}

export function caseLineage(store, run) {
  const visited = new Set();
  while (run && !visited.has(run.id)) {
    visited.add(run.id);
    const parentId = caseParentId(run);
    if (!parentId) break;
    run = store.run(run.projectId, parentId);
  }
  return [...visited].at(-1);
}

export const isCase = (run) => Boolean(run.caseGroup || run.design?.result?.data?.testCase || run.revision?.kind === 'step' || run.rerun);

export function listCases(project, runs, query = '', authorized = new Set(), restricted = new Set()) {
  const rows = runs.filter(isCase);
  const children = new Map();
  const reruns = new Set();
  for (const run of rows) {
    const parent = caseParentId(run);
    if (parent) children.set(parent, [...(children.get(parent) ?? []), run.id]);
    if (run.rerun) reruns.add(run.id);
  }
  const tokens = query.trim().normalize('NFKC').toLowerCase().split(/\s+/u).filter(Boolean);
  return rows.flatMap((run) => {
    const snapshot = project.snapshots.find(({ id }) => id === run.snapshotId);
    const unavailable = restricted.has(run.id) || Boolean(snapshot?.connection && !authorized.has(run.id));
    const testCase = unavailable ? undefined : run.design?.result?.data?.testCase;
    const boundary = unavailable ? undefined : (run.caseGroup ?? run.rerun?.measurement);
    const version = snapshot?.number;
    const status = unavailable ? 'source_unavailable' : caseStatus(run);
    const title = testCase?.title ?? (unavailable ? (snapshot?.connection ? 'WeKnora case' : 'Case with unavailable sources') :
      run.rerun ? 'Rerun case' : 'Case design');
    const topic = unavailable ? '' : run.confirmation?.scope;
    const text = [run.id, title, topic, status, boundary?.field, boundary?.value,
      ...((testCase?.checks ?? []).map(({ title, expected }) => `${title} ${expected}`))].join(' ').normalize('NFKC').toLowerCase();
    if (tokens.some((token) => !text.includes(token))) return [];
    const successors = children.get(run.id) ?? [];
    return [{
      id: run.id, title, topic, version, status, active: Boolean(run.active), createdAt: run.createdAt, snapshotId: run.snapshotId,
      ...(unavailable ? {} : { bindingStatus: run.design?.result?.data?.bindingPlan?.status }),
      boundary, parentRunId: caseParentId(run), successors, rerunSuccessors: successors.filter(id => reruns.has(id)),
      rerun: Boolean(run.rerun),
    }];
  });
}
