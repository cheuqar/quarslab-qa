import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { digest, requireCurrentDesign } from '../../engine/contracts.mjs';
import { verifiedNoteMeasurements } from '../../engine/execution.mjs';
import { excerptText, isCurrentSourceReader, sha256, sourceLines } from '../../knowledge/index.mjs';
import { caseSourceReferences, isCase } from './cases.mjs';
import { RequestError } from './errors.mjs';
import { guidanceRefs } from './notes.mjs';
import { reportHtml, reportLabels } from './report-html.mjs';
import { checkProofScope, needsBrowserJournal, browserJournalId, readbackReviewDetails, readbackReviewText } from './review-details.mjs';
import { savedArtifacts } from './workflow.mjs';

const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/u;
const hash = /^[\da-f]{64}$/u;
const evidenceIdentifier = /^[\w-]{1,100}$/u;
const evidencePath = /^browser\/[\w-]+(?:\.[\w-]+)+$/u;
// Keep recognizing labels from multilingual evidence, including files from older workspaces.
const secretLabel = /pass(?:word|code)|密碼|口令|(?:set[ _-]?)?cookie|authorization|(?:api[ _-]?)?token|(?:astra[ _-]?)?session(?:[ _-]?(?:id|key|token))?|(?:api|private|access)[ _-]?key|secret|credentials?|憑證|(?:login[ _-]?)?username|登入名稱/iu;
const sensitive = new RegExp(`(?:^|[\\s"'([{])(?:${secretLabel.source})(?=[\\s"']*[:=：]|[\\s"']*$).*$`, 'iu');
const sensitiveLabel = new RegExp(`^(?:${secretLabel.source})\\s*[:=：]?$`, 'iu');

function shareText(secrets, redactions) {
  const variants = secrets.filter(Boolean).flatMap(secret => [secret, encodeURIComponent(secret),
    new URLSearchParams({ value: secret }).toString().slice(6), Buffer.from(secret).toString('base64')]);
  const hide = (kind) => {
    redactions.add(kind);
    return '[Redacted]';
  };
  return (input, limit = 1000) => {
    if (typeof input !== 'string') return '';
    let value = input.toWellFormed().replace(/\r\n?/gu, '\n')
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/gu, '');
    for (const secret of variants) {
      if (value.includes(secret)) value = value.replaceAll(secret, hide('Known sign-in details'));
    }
    let sensitiveNext = false;
    value = value.split('\n').map(line => {
      const followsLabel = sensitiveNext;
      sensitiveNext = sensitiveLabel.test(line.trim().replace(/^["']|["']$/gu, ''));
      if (followsLabel || sensitive.test(line)) return hide('Possible credentials or session details');
      return line.replace(/\b(?:Bearer\s+[\w.+/=-]+|sk-[\w-]{10,}|gh[pousr]_[\w]{16,}|eyJ[\w-]{10,}\.[\w-]+\.[\w-]+)\b/giu,
        () => hide('Possible credentials or session details'))
        .replace(/\b(?:[a-z][\w+.-]*:\/\/|[a-z][\w+.-]*%3a%2f%2f|file:\/|www\.)[^\s<>"']+|\b(?:localhost|\d{1,3}(?:\.\d{1,3}){3}|[\w.-]+\.(?:internal|local|corp|lan|invalid))(?::\d+)?(?:\/[^\s<>"']*)?/giu,
          () => hide('URL or hostname'))
        .replace(/(?:\b[A-Z]:[\\/]|\\\\|(?:^|(?<=[\s("']))~?\/)(?:[^\s<>"']+)/giu,
          () => hide('File or website path'));
    }).join('\n');
    if (value.length > limit) {
      redactions.add('Long text shortened');
      value = value.slice(0, limit).toWellFormed() + '[Truncated]';
    }
    return value;
  };
}

function validDate(value) {
  return typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/u.test(value) ? value : null;
}

function fixedValue(value, options) {
  return options.includes(value) ? value : null;
}

function planState(run) {
  if (run.execution?.result?.data?.terminal === 'effect_unknown') return 'effect_unknown';
  if (run.active) return 'running';
  if (!run.execution) {
    const decision = run.designReview?.result?.data?.verdict;
    if (decision === 'revise' || decision === 'blocked') return decision;
    if (run.design?.result?.status === 'blocked' || run.designReview?.result?.status === 'blocked') return 'blocked';
    if (run.design?.result?.data?.testCase) return 'planned';
    return 'undrafted';
  }
  const outcome = run.executionReview?.result?.data?.verdict;
  if (outcome === 'fail') return 'fail';
  if (run.execution.result?.data?.terminal === 'blocked' || run.execution.result?.status === 'blocked') return 'blocked';
  return fixedValue(outcome, ['pass', 'inconclusive']) ?? 'unreviewed';
}

const currentExecution = run => run.execution?.result?.data ?? run.execution?.progress?.browser;
const allCheckEvidence = (observed, reviewed) => [...new Set([
  ...(observed?.evidenceIds ?? []), ...(reviewed?.evidenceIds ?? []),
  ...(observed?.blockedBy?.evidenceIds ?? []), reviewed?.observation?.id,
].filter(id => typeof id === 'string'))];

function evidenceCatalog(run) {
  const execution = currentExecution(run);
  const reviewed = run.executionReview?.result?.data?.checks ?? [];
  const plan = run.design?.result?.data?.testCase;
  const planned = plan?.checks ?? [];
  const known = new Set([
    ...(execution?.observations ?? []).map(({ id }) => id),
    ...(execution?.checks ?? []).flatMap(check => allCheckEvidence(check)),
    ...reviewed.flatMap(check => allCheckEvidence(null, check)),
    ...(run.reconciliations ?? []).flatMap(item => item.evidenceIds ?? []),
  ]);
  if (reviewed.some(check => needsBrowserJournal(plan, check))) known.add(browserJournalId);
  const artifacts = new Map(savedArtifacts(run).map(artifact => [artifact.id, artifact]));
  return [...known].map((id, index) => {
    const artifact = artifacts.get(id);
    const selectable = evidenceIdentifier.test(id) && artifact?.mime === 'application/json' &&
      evidencePath.test(artifact.path) && hash.test(artifact.sha256 ?? '');
    const checkId = reviewed.find(item => item.observation?.id === id)?.checkId ??
      execution?.checks?.find(item => allCheckEvidence(item).includes(id))?.checkId;
    return { id, label: id === browserJournalId ? 'Browser action log for this run' : `Observation ${index + 1}`, handle: `O${index + 1}`, artifact, selectable,
      checkTitle: planned.find(({ id }) => id === checkId)?.title };
  });
}

async function limitedPathRead(base, ...parts) {
  const candidate = join(base, ...parts);
  if (await realpath(candidate) !== candidate) throw new Error('Unexpected evidence path.');
  return readFile(candidate);
}

function locatorFrom(view, lines, text) {
  const { startLine, endLine } = lines;
  const position = view.locations?.[startLine - 1];
  const native = position ? {
    kind: fixedValue(position.kind, ['pdf-table-row', 'pdf-region', 'pdf-confirmed-row', 'docx-paragraph', 'docx-row', 'xlsx-cell', 'xlsx-row', 'csv-row']),
    ...(typeof position.sheet === 'string' ? { sheet: text(position.sheet, 100) } : {}),
    ...Object.fromEntries(['page', 'paragraph', 'table', 'row'].filter(k => Number.isSafeInteger(position[k])).map(k => [k, position[k]])),
  } : undefined;
  return { startLine, endLine, ...(lines.startColumn ? { startColumn: lines.startColumn, endColumn: lines.endColumn } : {}),
    ...(native?.kind ? { native } : {}) };
}

function accessDenied(error) {
  return [401, 403].includes(error.upstreamStatus ?? error.status);
}

async function readSource({ root, snapshot, run, document, projectKnowledge }) {
  if (!snapshot || !document) return { state: 'missing' };
  if (document.git?.privateAccess) return { state: 'withheld', withhold: true };
  let access;
  try {
    access = await projectKnowledge.open(run.projectId, snapshot, document, undefined, { share: true });
  } catch (error) {
    const state = accessDenied(error) ? 'revoked' : (error.upstreamStatus === 404 ? 'missing' :
      error.status === 409 ? 'version_changed' : 'unavailable');
    return { state, withhold: Boolean(snapshot.connection) };
  }
  if (!hash.test(document.sha256 ?? '') || (document.viewSha256 && !hash.test(document.viewSha256))) {
    return { state: 'mismatch' };
  }
  try {
    const original = await limitedPathRead(root, 'originals', document.sha256);
    if (sha256(original) !== document.sha256) return { state: 'mismatch' };
    let view;
    if (document.viewSha256) {
      const reading = await limitedPathRead(root, 'originals', document.viewSha256);
      if (sha256(reading) !== document.viewSha256) return { state: 'mismatch' };
      view = JSON.parse(reading);
    } else {
      view = { lines: sourceLines(original) };
    }
    const state = !isCurrentSourceReader(document) ? 'outdated' : access === 'retained' ? 'retained' : 'verified';
    return Array.isArray(view.lines) ? { state, view } : { state: 'mismatch' };
  } catch (error) {
    return { state: error.code === 'ENOENT' ? 'missing' : 'mismatch' };
  }
}

function citationRecord(reference, anchors, sourceReads, snapshot, text) {
  const pinned = anchors.find(source => source.id === reference.id && source.documentId === reference.documentId &&
    source.version === reference.version && source.sha256 === reference.sha256);
  const { startLine, endLine } = reference.locator ?? {};
  const basis = { state: 'missing' };
  if (!pinned || !Number.isSafeInteger(startLine) || !Number.isSafeInteger(endLine) ||
      startLine < pinned.locator?.startLine || endLine > pinned.locator?.endLine || endLine < startLine) return basis;
  const entry = sourceReads.get(pinned.documentId);
  const { view } = entry;
  basis.state = entry.state;
  if (entry.withhold) return basis;
  const source = snapshot?.sources.find(({ id }) => id === pinned.documentId);
  if (!source || source.version !== pinned.version || source.sha256 !== pinned.sha256 ||
      digest(pinned.git ?? null) !== digest(source.git ?? null)) return { state: 'mismatch' };
  Object.assign(basis, {
    title: text(source.title, 180),
    version: typeof pinned.version === 'number' ? pinned.version : text(pinned.version, 100),
    originalSha256: source.sha256,
    locator: locatorFrom(view ?? {}, reference.locator, text),
  });
  if (source.git) {
    const git = source.git;
    basis.git = { provider: text(git.provider), host: text(git.host), commit: text(git.commit), blob: text(git.blob),
      importedAt: validDate(git.importedAt),
      repository: text(git.repository, 500), repositoryId: text(git.repositoryId),
      ref: text(git.ref, 255), path: text(git.path, 1024) };
    basis.reader = { tool: text(source.reader.tool), version: text(source.reader.version) };
  }
  if (!view) return basis;
  const lines = excerptText(view.lines, reference.locator);
  const anchorLines = excerptText(view.lines, pinned.locator);
  if (typeof reference.quote !== 'string' || !reference.quote.trim() || !lines?.includes(reference.quote) ||
      (pinned.locator.startColumn && !(reference.locator.startColumn >= pinned.locator.startColumn &&
        reference.locator.endColumn <= pinned.locator.endColumn && lines === reference.quote)) ||
      pinned.text !== anchorLines || (pinned.evidence?.excerptSha256 && pinned.evidence.excerptSha256 !== sha256(anchorLines))) {
    return { ...basis, state: 'mismatch' };
  }
  const quote = text(reference.quote);
  return { ...basis, quote, ...(source.git && quote === reference.quote ? { quoteSha256: sha256(quote) } : {}) };
}

async function readEvidence(root, run, row, selected, withheld, text) {
  const { id, handle, label, artifact, selectable } = row;
  const record = { handle, label, selected, state: withheld ? 'withheld' : 'missing', included: false };
  if (withheld || !artifact) return { record };
  if (evidenceIdentifier.test(id)) record.observationId = id;
  if (!evidencePath.test(artifact.path) || !hash.test(artifact.sha256 ?? '')) return { record: { ...record, state: 'mismatch' } };
  record.originalSha256 = artifact.sha256;
  let bytes;
  try {
    bytes = await limitedPathRead(root, 'runs', run.id, 'artifacts', ...artifact.path.split('/'));
  } catch (error) {
    return { record: { ...record, state: error.code === 'ENOENT' ? 'missing' : 'mismatch' } };
  }
  if (sha256(bytes) !== artifact.sha256 || (Number.isSafeInteger(artifact.bytes) && artifact.bytes !== bytes.length)) {
    return { record: { ...record, state: 'mismatch' } };
  }
  record.state = 'verified';
  if (!selectable) return { record };
  let observation;
  try {
    observation = JSON.parse(bytes);
  } catch {
    return { record: { ...record, state: 'unavailable' } };
  }
  if (typeof observation?.text !== 'string' || !Array.isArray(observation.controls)) {
    return { record: { ...record, state: 'unavailable' } };
  }
  if (!selected) return { record, observation };
  const excerpt = text(observation.text, 1600).trim();
  if (!excerpt) return { record, observation };
  const capture = run.authorization?.sitePolicy?.login ? 'reconstructed' : 'text_excerpt';
  const attachment = `${reportLabels.capture[capture]}\n\n${excerpt}`;
  return { record: { ...record, included: true, capture, exportedSha256: sha256(attachment) }, attachment, observation };
}

// Historical sharing is distinct from permission to use a note again. Reopen
// only the pinned version, even after a later correction or withdrawal.
async function sharedMeasurements(run, store, evidence, artifactDir) {
  const pins = guidanceRefs(run);
  const design = run.design.result.data;
  const designReview = run.designReview?.result?.data;
  const execution = currentExecution(run);
  const review = run.executionReview?.result?.data;
  const { reviewDigest, ...decision } = designReview ?? {};
  const unavailable = new Map();
  if (!pins.length || !review?.checks?.some(check => check.observation?.testerNote)
      || run.authorization?.allowWrites !== false || execution.terminal === 'effect_unknown'
      || designReview?.verdict !== 'proceed' || designReview.designDigest !== design.digest || reviewDigest !== digest(decision)
      || [design, designReview, execution].some(record => digest(record.testerNoteRefs ?? []) !== digest(pins))
      || [...evidence.values()].some(item => item.record.state !== 'verified')) return unavailable;
  const notes = [];
  for (const ref of pins) {
    if (!uuid.test(ref.id) || !Number.isSafeInteger(ref.version) || ref.version < 1) return unavailable;
    const row = store.noteVersions(run.projectId, ref.id)[ref.version - 1];
    const { digest: saved, ...note } = row ?? {};
    if (!row || saved !== ref.digest || saved !== digest(note) || note.projectId !== run.projectId ||
        note.id !== ref.id || note.version !== ref.version || note.action === 'withdrawn' || note.snapshotId !== run.snapshotId ||
        note.siteRevision !== (run.authorization.sitePolicy?.revision ?? null)) return unavailable;
    notes.push(row);
  }
  return verifiedNoteMeasurements({ design, execution, authorization: run.authorization, artifactDir }, review, notes);
}

function checkResult(check, { design, designReview, execution, review, evidence, basis, withheld, linked, text, reviewDetails, guided, measurements }) {
  const observed = execution?.checks?.find(item => item.checkId === check.id);
  const opinion = review?.checks?.find(item => item.checkId === check.id);
  const relevant = allCheckEvidence(observed, opinion);
  if (needsBrowserJournal(design.testCase, opinion)) relevant.push(browserJournalId);
  const refs = relevant.map(id => evidence.get(id)?.record).filter(Boolean);
  const outcome = evidence.get(opinion?.observation?.id);
  const observationRef = outcome?.record;
  const quote = opinion?.observation?.quote;
  const snapshot = outcome?.observation;
  const measured = measurements.get(check.id);
  const claimed = opinion?.observation?.testerNote || opinion?.observation?.method === 'tester_note';
  const supportsQuote = claimed ? Boolean(measured) : Boolean(quote?.trim() && snapshot && [snapshot.text, snapshot.title,
    ...snapshot.controls.filter(control => control && !control.sensitive).flatMap(control =>
      [control.name, String(control.checked ?? control.value ?? '')])].some(part => typeof part === 'string' && part.includes(quote)));
  const sources = (check.citations ?? []).map(basis);
  const missing = refs.find(ref => ref.state !== 'verified')?.state ?? sources.find(source =>
    !['verified', 'retained'].includes(source.state))?.state;
  const { findings, limit, observationScope } = checkProofScope({ design, designReview, execution, check, review: opinion, result: review });
  const proof = withheld ? 'withheld' : missing ?? (limit ? 'limited' : null) ??
    (linked && supportsQuote && refs.length && sources.length ? 'verified' : 'unavailable');
  const show = value => withheld ? '' : text(value);
  const detail = reviewDetails.get(check.id);
  const publicDetail = detail && !sensitiveLabel.test(detail.label.trim()) ? readbackReviewText({
    label: text(detail.label, 100), entered: text(detail.entered, 150), displayed: text(detail.displayed, 150),
  }) : '';
  return {
    title: show(check.title),
    expected: show(check.expected),
    observationState: observed?.blockedBy?.code === 'write_effect_unknown' ? 'effect_unknown' : observed?.blockedBy ? 'blocked' :
      observed?.status === 'observed' ? 'observed' : execution ? 'unobserved' : 'not_run',
    blocker: observed?.blockedBy ? fixedValue(observed.blockedBy.code, Object.keys(reportLabels.blocker)) ?? 'observation_unavailable' : null,
    // Free-form design and execution commentary can repeat private notes.
    // Use the independently verified quote for the public observation.
    observation: guided ? supportsQuote ? show(quote) : '' : show(observed?.observed),
    verdict: fixedValue(opinion?.verdict, ['pass', 'fail', 'inconclusive']),
    proof,
    currentVerdict: fixedValue(opinion?.verdict, ['pass', 'fail']) && proof === 'verified' ? opinion.verdict :
      opinion ? 'inconclusive' : null,
    observationScope: withheld ? null : observationScope,
    proofLimit: withheld ? null : limit,
    designNotes: guided ? [] : findings.map(({ issue }) => show(issue)).filter(Boolean),
    reason: guided ? '' : publicDetail || show(opinion?.reason),
    ...(measured && proof === 'verified' ? { testerGuidance: {
      method: 'tester_confirmed_label', version: measured.version, field: show(measured.field), label: show(measured.label),
    } } : {}),
    reviewedQuote: supportsQuote ? show(quote) : '',
    reviewedObservation: observationRef?.handle ?? null,
    source: sources,
    evidence: refs.map(({ handle }) => handle),
  };
}

function getWrite(execution, reconciliation, withheld) {
  if (!execution) return { state: 'not_run', httpStatus: null, reconciliation: null };
  const last = execution.actions?.findLast(action => action.write);
  const status = last?.write?.httpStatus;
  return {
    state: execution.terminal === 'effect_unknown' ? 'effect_unknown' :
      last ? last.write.rendered ? 'response_rendered' : 'response_not_rendered' : 'not_recorded',
    httpStatus: !withheld && Number.isSafeInteger(status) && status >= 100 && status <= 599 ? status : null,
    reconciliation: fixedValue(reconciliation?.status, ['record_reopened', 'running', 'interrupted', 'unknown']),
  };
}

async function projectRun({ run, project, base, caseNumber, selection, projectKnowledge, text }) {
  const root = join(base, 'projects', run.projectId);
  const snapshot = project.snapshots.find(({ id }) => id === run.snapshotId);
  const anchors = run.confirmation?.sources ?? [];
  // Suppress derived free text if a selected external source has lost share-time access.
  const related = caseSourceReferences(run);
  const sourceReads = new Map(await Promise.all([...new Set(related.map(({ documentId }) => documentId))].map(async documentId =>
    [documentId, await readSource({ root, snapshot, run, document: snapshot?.sources.find(({ id }) => id === documentId), projectKnowledge })])));
  const unavailableSource = [...sourceReads.values()].find(row => row.withhold) ??
    (snapshot?.connection && [...sourceReads.values()].find(row => row.state === 'missing'));
  const withdrawn = run.confirmation?.decisions?.some(decision => {
    const current = selection.store.decision(run.projectId, decision.id);
    return !current || current.retraction;
  });
  const withheld = (snapshot ? unavailableSource?.state : 'missing') ?? (withdrawn ? 'revoked' : null);
  const show = value => withheld ? '' : text(value);
  const runFiles = evidenceCatalog(run);
  const entries = await Promise.all(runFiles.map(async row => [row.id,
    await readEvidence(root, run, row, selection.evidence.has(JSON.stringify([run.id, row.id])), withheld, text)]));
  const evidence = new Map(entries);
  const design = run.design?.result?.data;
  let planIntegrity = design?.testCase ? 'verified' : 'missing';
  if (design?.testCase) {
    try {
      requireCurrentDesign(design);
      if (design.runId !== run.id || design.projectId !== run.projectId || design.sourceInputDigest !== digest(anchors)) {
        planIntegrity = 'mismatch';
      }
    } catch {
      planIntegrity = 'mismatch';
    }
  }
  const testCase = design?.testCase;
  const designReview = run.designReview?.result?.data;
  const review = run.executionReview?.result?.data;
  const execution = currentExecution(run);
  const declaredBuild = run.authorization?.targetBuild;
  const checkBasis = reference => withheld ? { state: withheld } : citationRecord(reference, anchors, sourceReads, snapshot, text);
  const adoptedBasis = new Map();
  if (!withheld && planIntegrity === 'verified') {
    for (const { citations } of design.sourceKnowledge?.rules ?? []) {
      for (const citation of citations ?? []) {
        const source = checkBasis(citation);
        if (source.quote) adoptedBasis.set(JSON.stringify([citation.documentId, citation.locator, citation.quote]), source);
      }
    }
  }
  const linked = planIntegrity === 'verified' && Boolean(run.authorization) && execution?.runId === run.id &&
    execution.projectId === run.projectId && execution.designDigest === design.digest &&
    execution.authorizationDigest === digest(run.authorization) && review?.designDigest === design.digest;
  const artifactDir = join(root, 'runs', run.id, 'artifacts');
  const reviewDetails = linked && !withheld ? await readbackReviewDetails(run, artifactDir) : new Map();
  const guided = guidanceRefs(run).length || design?.testerNoteRefs?.length ||
    review?.checks?.some(check => check.observation?.testerNote || check.observation?.method === 'tester_note');
  const measurements = guided && linked && !withheld ? await sharedMeasurements(run, selection.store, evidence, artifactDir) : new Map();
  const checks = (testCase?.checks ?? []).map(check => checkResult(check, { design, designReview, execution, review, evidence,
    basis: checkBasis, withheld, linked, text, reviewDetails, guided, measurements }));
  const guidance = checks.some(check => check.testerGuidance) ? 'measured'
    : review?.checks?.some(check => check.observation?.testerNote || check.observation?.method === 'tester_note') ? 'unverified'
    : run.execution?.result?.calls?.some(call => call.testerNoteRefs?.length) ? 'provided' : 'selected';
  const recordedStatus = planState(run);
  const verdictCurrent = recordedStatus === 'pass' ? checks.length && checks.every(check => check.verdict === 'pass' && check.proof === 'verified') :
    recordedStatus === 'fail' ? checks.some(check => check.verdict === 'fail' && check.proof === 'verified') : true;
  const value = {
    case: `Case ${caseNumber}`, title: show(testCase?.title),
    createdAt: validDate(run.createdAt),
    scope: show(run.confirmation?.scope),
    snapshot: Number.isSafeInteger(snapshot?.number) ? snapshot.number : null,
    designState: planIntegrity, sourceRestriction: withheld,
    designReview: fixedValue(designReview?.verdict, ['proceed', 'revise', 'blocked']),
    ...(guided && !withheld ? { testerGuidance: guidance } : {}),
    designReason: guided ? '' : show(designReview?.summary),
    designNotes: !guided && designReview?.designDigest === design?.digest ?
      (designReview?.findings ?? []).filter(finding => !finding.checkId).map(({ issue }) => show(issue)).filter(Boolean) : [],
    adoptedBasis: [...adoptedBasis.values()],
    targetBuild: run.authorization && declaredBuild?.provenance === 'operator_declared' ? show(declaredBuild.value) : '',
    executionStatus: verdictCurrent ? recordedStatus : 'inconclusive',
    resultVerdict: fixedValue(review?.verdict, ['pass', 'fail', 'inconclusive']),
    resultSummary: guided ? '' : show(review?.summary),
    started: Boolean(run.execution?.dispatched || execution),
    protectedView: Boolean(run.authorization?.sitePolicy?.login && execution),
    write: getWrite(execution, run.reconciliations?.at(-1), withheld),
    inputs: (testCase?.testData ?? []).map(item => ({
      name: show(item.name), value: sensitiveLabel.test(item.name?.trim() ?? '') ? text('Password: omitted') : show(item.value),
    })).filter(item => item.name),
    checks,
    evidence: entries.map(([, { record }]) => record),
  };
  const attachments = entries.flatMap(([, { record, attachment }]) => record.included ?
    [{ key: `C${caseNumber}-${record.handle}`, copy: attachment }] : []);
  return { value, attachments };
}

function reportSelection(body, store, projectId) {
  if (!Array.isArray(body.runIds) || !body.runIds.length || body.runIds.some(id => !uuid.test(id ?? '')) ||
      new Set(body.runIds).size !== body.runIds.length ||
      (body.evidence !== undefined && !Array.isArray(body.evidence))) {
    throw new RequestError(400, 'Choose cases and evidence from this project.');
  }
  const runs = body.runIds.map(id => store.run(projectId, id));
  if (runs.some(run => !run || !isCase(run))) throw new RequestError(404, 'Some selected cases are unavailable. Reopen the case library.');
  const catalogs = new Map(runs.map(run => [run.id, evidenceCatalog(run)]));
  const evidence = new Set();
  for (const choice of body.evidence ?? []) {
    if (!catalogs.get(choice?.runId)?.some(({ id, selectable }) => id === choice.evidenceId && selectable)) {
      throw new RequestError(400, 'One or more selected observations cannot be attached to this report.');
    }
    evidence.add(JSON.stringify([choice.runId, choice.evidenceId]));
  }
  const pair = body.comparison;
  if (pair != null && (!catalogs.has(pair.beforeId) || !catalogs.has(pair.afterId) ||
      runs.find(run => run.id === pair.afterId)?.rerun?.parentRunId !== pair.beforeId)) {
    throw new RequestError(400, 'Choose the rerun and its original case from the selected cases.');
  }
  return { runs, evidence, pair, store };
}

export function createReports({ store, directory, projectKnowledge, password, compare }) {
  const signingKey = randomBytes(32);

  return {
    candidates(projectId, cases) {
      const runs = store.runs(projectId).filter(isCase);
      const ids = new Set(runs.map(run => run.id));
      const visible = new Set(cases.filter(item => item.status !== 'source_unavailable').map(({ id }) => id));
      const clean = shareText([password], new Set());
      return {
        evidence: Object.fromEntries(runs.map(run => [run.id,
          evidenceCatalog(run).filter(({ selectable }) => selectable).map(({ id, label, checkTitle }) =>
            ({ id, label: visible.has(run.id) && checkTitle ? `${label} · ${clean(checkTitle, 100)}` : label }))])),
        pairs: runs.filter(run => ids.has(run.rerun?.parentRunId)).map(run => ({ beforeId: run.rerun.parentRunId, afterId: run.id })),
      };
    },
    async prepare(projectId, session, body, assertSession) {
      const project = store.project(projectId);
      const selection = reportSelection(body, store, projectId);
      const { runs, pair } = selection;
      const fingerprint = () => digest({
        project: store.project(projectId),
        site: store.browserSite(projectId),
        runs: runs.map(run => store.run(projectId, run.id)),
        decisions: runs.flatMap(run => (run.confirmation?.decisions ?? []).map(({ id }) => store.decision(projectId, id))),
      });
      const baseline = fingerprint();
      const redactions = new Set();
      const clean = shareText([password, session], redactions);
      const base = await realpath(directory);
      const records = await Promise.all(runs.map((run, index) =>
        projectRun({ run, project, base, caseNumber: index + 1, selection, projectKnowledge, text: clean })));
      let comparison;
      if (pair) {
        const first = runs.findIndex(({ id }) => id === pair.beforeId);
        const second = runs.findIndex(({ id }) => id === pair.afterId);
        const [before, after] = [records[first].value, records[second].value];
        const canCompare = !before.sourceRestriction && !after.sourceRestriction;
        const current = canCompare && compare && await compare({ project, before: runs[first], after: runs[second], store, projectKnowledge });
        const changedGuidance = canCompare && digest(guidanceRefs(runs[first])) !== digest(guidanceRefs(runs[second]));
        comparison = {
          before: first + 1, after: second + 1,
          comparable: Boolean(current?.comparable) && !changedGuidance,
          reasons: !canCompare ? ['Sharing permissions for some sources or decisions cannot be confirmed.'] :
            [...(current?.reasons ?? []).map(reason => clean(reason.text, 240)),
              ...(changedGuidance ? ['Different tester guidance was selected for the two runs.'] : [])],
        };
      }
      const manifest = {
        schema: 'quarslab-qa-share/1',
        cases: records.map(item => item.value),
        ...(comparison ? { comparison } : {}),
        redactions: [...redactions].sort(),
        labels: reportLabels,
      };
      const attachments = records.flatMap(item => item.attachments);
      assertSession();
      if (fingerprint() !== baseline) throw new RequestError(409, 'A case, source permission or project setting has changed. Preview again.');
      const token = createHmac('sha256', signingKey)
        .update(JSON.stringify([session, baseline, runs.map(run => run.id), [...selection.evidence].sort(), pair, manifest, attachments]))
        .digest();
      const html = reportHtml(manifest, attachments);
      return { manifest, html, token };
    },
    match(expected, input) {
      if (!hash.test(input ?? '') || !timingSafeEqual(expected, Buffer.from(input, 'hex'))) {
        throw new RequestError(409, 'The export has changed or has yet to be previewed. Preview it again.');
      }
    },
  };
}
