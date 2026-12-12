import { randomUUID } from 'node:crypto';
import { comparableFieldName, digest, StageError } from '../../engine/contracts.mjs';
import { checkNoteFields } from '../../engine/tester-notes.mjs';
import { testerNoteMarker } from '../../knowledge/index.mjs';
import { RequestError, requiredText } from './errors.mjs';

const conflict = message => new RequestError(409, message);
const normal = text => text.normalize('NFKC').toLowerCase();
const terms = text => new Set(normal(text).match(/[\p{L}\p{N}]+/gu) ?? []);
const sameRef = (a, b) => a.id === b.id && a.version === b.version;

export function noteContext(store, project) {
  return { snapshotId: project.snapshots.at(-1)?.id ?? null, siteRevision: store.browserSite(project.id)?.revision ?? null };
}

// A retained batch rerun reuses the approved business design. It has no new
// consent to disclose notes and must collect its own evidence without hints.
export function guidanceRefs(run) {
  return run.rerun?.mode === 'frozen' ? [] : run.confirmation?.noteRefs ?? [];
}

export function noteRefs(notes) {
  return notes.map(({ id, version, digest }) => ({ id, version, digest }));
}

export function testerInputs(notes) {
  return notes.map(({ id, version, digest, text, concept, label }) => ({
    id, version, digest, text, ...(concept ? { concept, label } : {}),
  }));
}

export function guidanceConcepts(plan) {
  if (plan?.readTarget) return plan.checks.map(check => check.concept);
  return (plan?.documentObservation?.outcomes ?? []).map(outcome => outcome.label);
}

export function checkGuidance(plan, notes) {
  if (!notes.length) return;
  if ((!plan?.readTarget && !plan?.documentObservation) || plan.sameRecordLookup) {
    throw conflict('Tester notes for execution need a read-only record or document check. Start a separate case for any changes.');
  }
  try {
    checkNoteFields(plan, notes);
  } catch (error) {
    if (!(error instanceof StageError)) throw error;
    throw conflict(error.message);
  }
}

function restricted(project, snapshot) {
  const connection = snapshot?.connection;
  return connection && (project.knowledgeRevocations?.includes(JSON.stringify([connection.origin, connection.kbId])) ||
    snapshot.sources.some(({ upstream }) => upstream && project.knowledgeAccessBlocks?.includes(
      JSON.stringify([upstream.origin, upstream.kbId, upstream.documentId]))));
}

function versions(store, projectId, id) {
  const rows = store.noteVersions(projectId, id);
  const groups = new Map();
  for (const row of rows) {
    const { digest: pin, ...content } = row;
    const history = groups.get(row.id) ?? [];
    if (row.projectId !== projectId || id !== undefined && row.id !== id || row.version !== history.length + 1 ||
        row.previousDigest !== history.at(-1)?.digest || pin !== digest(content)) {
      throw conflict('A saved tester note failed its version check. Restore the original project data before using it.');
    }
    history.push(row);
    groups.set(row.id, history);
  }
  return groups;
}

function currentStatus(project, context, note) {
  if (note.action === 'withdrawn') return { status: 'withdrawn', reason: note.reason };
  if (note.snapshotId !== context.snapshotId || restricted(project, project.snapshots.at(-1))) {
    return { status: 'stale', reason: 'The knowledge or its access has changed. Review the note against the current sources.' };
  }
  if (note.siteRevision !== context.siteRevision) {
    return { status: 'stale', reason: 'The site or its permissions have changed. Review the note for the current site.' };
  }
  return { status: 'current' };
}

function usedBy(run, ref) {
  return guidanceRefs(run).some(value => sameRef(value, ref)) ||
    run.research.some(turn => !turn.inherited && turn.noteRefs?.some(value => sameRef(value, ref)));
}

function validateRefs(refs) {
  if (!Array.isArray(refs) || refs.some(ref => !ref || typeof ref.id !== 'string' || !Number.isSafeInteger(ref.version)) ||
      new Set(refs.map(ref => ref.id)).size !== refs.length) {
    throw new RequestError(400, 'Select distinct saved tester note versions.');
  }
}

export function noteSelectionKey(refs = []) {
  validateRefs(refs);
  return JSON.stringify(refs.map(({ id, version }) => [id, version]).sort(([a], [b]) => a.localeCompare(b)));
}

// Selection and the workflow's persisted claim are synchronous under the
// store's single-instance lock. Never accept caller-supplied prose as a pin.
export function selectedNotes(store, run, refs = []) {
  validateRefs(refs);
  if (!refs.length) return [];
  const project = store.project(run.projectId);
  const context = noteContext(store, project);
  if (run.snapshotId !== context.snapshotId) throw conflict('Start new research with the current knowledge before using tester notes.');
  const concepts = new Set();
  const labels = new Set();
  let runs;
  return refs.map(ref => {
    const note = versions(store, project.id, ref.id).get(ref.id)?.at(-1);
    if (!note || note.version !== ref.version || ref.digest !== undefined && ref.digest !== note.digest) {
      throw conflict('A tester note changed or is unavailable in this project. Review the current version before using it.');
    }
    const state = currentStatus(project, context, note);
    if (state.status !== 'current') throw conflict(state.status === 'withdrawn' ? 'This tester note has been withdrawn.' : state.reason);
    if (note.scope === 'once') {
      runs ??= store.noteRuns(project.id);
      if (runs.some(other => other.id !== run.id && usedBy(other, note))) {
        throw conflict('This one-run note was already used. Review and save a new version to use it again.');
      }
    }
    if (note.concept) {
      const concept = comparableFieldName(note.concept);
      const label = comparableFieldName(note.label);
      if (concepts.has(concept) || labels.has(label)) throw conflict('Choose only one visible label for each distinct business field.');
      concepts.add(concept);
      labels.add(label);
    }
    return note;
  });
}

function plainText(value, name, limit, secrets, field = false) {
  const text = requiredText(value, name, limit);
  const checked = normal(text);
  const labelled = /(?:\b(?:password|passcode|access[ _-]?token|refresh[ _-]?token|api[ _-]?key|secret|authorization|cookie|token|session[ _-]?(?:id|token)|credentials?)\b|\u5bc6\u78bc|\u6191\u8b49)\s*["']?\s*(?:[:=]|\bis\b)/u;
  const credential = /\bbearer\s+\S+|\bbasic\s+[a-z0-9+/]{12,}={0,2}|\b(?:gh[pousr]_|github_pat_|glpat-|sk-|xox[baprs]-)[a-z0-9_-]{6,}|\b[a-f0-9]{40,}\b|\beyj[a-z0-9_-]+\.[a-z0-9_-]+\.|-----begin .*private key|\w+:\/\/\S+@/u;
  if (secrets.some(secret => secret && checked.includes(normal(secret))) || labelled.test(checked) || credential.test(checked)) {
    throw new RequestError(400, 'Remove passwords, tokens and sign-in details before saving a tester note.');
  }
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]|<\s*\/?[a-z!][^>]*>|javascript:|(?:queryselector|getelementbyid|locator|eval)\s*\(|(?:^|\s)(?:xpath|css)\s*=|\/\/[\w*]+\[|\[[\w-]+\s*[*^$|~]?=/u.test(checked) ||
      field && (!comparableFieldName(text) || /[\r\n<>]|^[.#][\w-]+|:\/\//u.test(checked))) {
    throw new RequestError(400, 'Describe the procedure and visible names in plain language. Remove code, markup and selectors.');
  }
  return text;
}

export function changeNote(store, project, id, operation, body, secrets) {
  if (body.confirm !== true) throw new RequestError(400, 'Review and confirm the tester note first.');
  const old = id && versions(store, project.id, id).get(id)?.at(-1);
  if (id && !old) throw new RequestError(404, 'This tester note could not be found.');
  if (old && (body.version !== old.version || old.action === 'withdrawn')) {
    throw conflict('This note has changed or been withdrawn. Open the latest version.');
  }
  let data;
  if (operation === 'withdraw') {
    const reason = plainText(body.reason, 'Reason for withdrawing', 1000, secrets);
    const { digest: prior, ...previous } = old;
    data = { ...previous, reason, action: 'withdrawn' };
  } else {
    const context = noteContext(store, project);
    if (!context.snapshotId || context.snapshotId !== body.snapshotId || context.siteRevision !== body.siteRevision ||
        restricted(project, project.snapshots.at(-1))) {
      throw conflict('Check the current source version and site settings before saving this note.');
    }
    if (!['once', 'project'].includes(body.scope)) throw new RequestError(400, 'Choose one run or this project.');
    const runId = body.runId ?? old?.runId;
    if (runId !== undefined && (typeof runId !== 'string' || !store.run(project.id, runId))) {
      throw new RequestError(404, 'The originating run is unavailable in this project.');
    }
    const mapping = body.concept !== undefined || body.label !== undefined;
    data = {
      projectId: project.id, id: old?.id ?? randomUUID(), ...context,
      ...(runId ? { runId } : {}), scope: body.scope, text: plainText(body.text, 'Tester note', 3000, secrets),
      ...(mapping ? { concept: plainText(body.concept, 'Business field', 160, secrets, true),
        label: plainText(body.label, 'Visible label', 160, secrets, true) } : {}),
      action: !old ? 'created' : old.scope === 'once' && body.scope === 'project' ? 'promoted' : 'revised',
    };
  }
  data.version = (old?.version ?? 0) + 1;
  data.createdAt = new Date().toISOString();
  if (old) data.previousDigest = old.digest;
  store.appendNote({ ...data, digest: digest(data) });
  return noteView(store, project).notes.find(note => note.id === data.id);
}

function runUses(run) {
  const rows = [];
  const sent = (calls, ref) => calls?.some(call => call.testerNoteRefs?.some(item =>
    sameRef(item, ref) && item.digest === ref.digest));
  const add = (ref, stage, effect, details) => rows.push({ ...ref, runId: run.id, stage, effect, ...details });
  for (const turn of run.research) {
    if (turn.inherited) continue;
    for (const ref of turn.noteRefs ?? []) {
      add(ref, 'research', sent(turn.calls, ref) ? 'Provided as a research hint, separate from source material.' :
        'Selected for research. No model receipt for this note.', { turnId: turn.id });
    }
  }
  for (const ref of guidanceRefs(run)) {
    add(ref, 'design', sent(run.designReview, ref) ?
      'Presented for independent review. The expected result comes from the approved sources.' :
      'Reserved for a read-only check. No design review receipt for this note.');
    if (run.execution) {
      add(ref, 'execution', sent(run.execution, ref) ? 'Supplied to the read-only browser model. No effect is assumed.' :
        'No browser model receipt for this note.');
    }
    if (!run.executionReview?.dispatched) continue;
    const measured = run.executionReview.checks?.filter(({ observation }) =>
      observation?.testerNote && sameRef(observation.testerNote, ref) && observation.testerNote.digest === ref.digest) ?? [];
    if (!measured.length) add(ref, 'executionReview', 'No verified use of this note to identify a field.');
    for (const { checkId, observation } of measured) {
      add(ref, 'executionReview', 'Used the visible label “' + observation.label + '” for ' + checkId + '.', {
        evidenceId: observation.id, label: observation.label, checkId,
      });
    }
  }
  return rows;
}

export function noteView(store, project, run, query = '') {
  const groups = versions(store, project.id);
  const context = noteContext(store, project);
  const noteUses = [];
  const notes = [];
  const uses = new Map();
  if (groups.size) {
    for (const item of store.noteRuns(project.id)) {
      for (const row of runUses(item)) {
        if (!uses.has(row.id)) uses.set(row.id, []);
        uses.get(row.id).push(row);
      }
    }
  }
  const wanted = terms(query || [run?.confirmation?.scope, run?.research.at(-1)?.question,
    ...guidanceConcepts(run?.design?.result?.data?.testCase)].join(' '));
  for (const [id, history] of groups) {
    const note = history.at(-1);
    const links = uses.get(id) ?? [];
    let status = currentStatus(project, context, note);
    if (status.status === 'current' && note.scope === 'once' &&
        links.some(link => link.version === note.version && (link.runId !== run?.id || run?.confirmation))) {
      status = { status: 'used', reason: 'Already used for one run. Save a new version or keep it for this project.' };
    }
    if (run) {
      for (const link of links.filter(row => row.runId === run.id)) {
        const pinned = history[link.version - 1];
        if (!pinned || pinned.digest !== link.digest) {
          noteUses.push({ ...link, status: 'stale', reason: 'The pinned note could not be verified.' });
          continue;
        }
        const freshness = note.action === 'withdrawn' ? status : pinned.version < note.version ?
          { status: 'superseded', reason: 'Version ' + note.version + ' is now available.' } : status;
        noteUses.push({ ...pinned, ...link, ...freshness });
      }
    }
    const text = normal([note.text, note.concept, note.label].join(' '));
    const matches = [...wanted].filter(term => text.includes(term)).length;
    if (query && wanted.size && !matches) continue;
    const relevance = matches + (note.runId && note.runId === run?.id ? 1 : 0);
    notes.push({ ...note, ...status, relevance, uses: links, history });
  }
  notes.sort((a, b) => b.relevance - a.relevance || b.createdAt.localeCompare(a.createdAt));
  return { notes, noteContext: context, ...(run ? { noteUses } : {}) };
}

export function noteMarkdown(store, project, id, version) {
  const note = versions(store, project.id, id).get(id)?.find(row => String(row.version) === version);
  if (!note) throw new RequestError(404, 'This tester note version could not be found.');
  // Indented blocks keep user prose inert when the file is opened as Markdown.
  const block = text => text.split(/\r\n?|\n/u).map(line => '    ' + line).join('\n');
  return [
    testerNoteMarker, '', '# Tester note · version ' + note.version, '',
    'Personal procedure guidance only. Verify the current version in QA Hub before reuse.',
    'This record grants no permissions and does not establish a business rule or result.', '',
    '- Project ID ' + note.projectId, '- Note ID ' + note.id, '- Action ' + note.action,
    '- Scope ' + (note.scope === 'once' ? 'one run' : 'this project'),
    '- Saved ' + note.createdAt, '- Source snapshot ' + note.snapshotId,
    '- Site revision ' + (note.siteRevision ?? 'no site configured'),
    '- Origin ' + (note.runId ?? 'project'), '- SHA-256 ' + note.digest,
    ...(note.previousDigest ? ['- Previous SHA-256 ' + note.previousDigest] : []),
    '', '## Tester guidance', '', block(note.text),
    ...(note.concept ? ['', '## Business field', '', block(note.concept), '', '## Visible label', '', block(note.label)] : []),
    ...(note.reason ? ['', '## Reason for withdrawal', '', block(note.reason)] : []), '',
  ].join('\n');
}
