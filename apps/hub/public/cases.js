'use strict';

const boundaryLabels = { below: 'Below threshold', equal: 'At threshold', above: 'Above threshold' };

function caseLibraryLink(project) {
  return link(`#/projects/${project.id}/cases`, 'Case library');
}

function runHref(project, runId) {
  return `#/projects/${project.id}/runs/${runId}`;
}

function caseStatus(status) {
  return verdicts[status] ?? {
    active: 'In progress', draft: 'Awaiting design', ok: 'Awaiting review', failed: 'Incomplete', unavailable: 'Unavailable',
    effect_unknown: 'Check the write outcome first', source_unavailable: 'Check source permissions', not_run: 'Not run',
  }[status] ?? status;
}

function caseEntryName(entry) {
  const boundary = entry.boundary;
  if (!boundary) return entry.title;
  const position = boundaryLabels[boundary.position];
  return `${position ? `${position} · ` : ''}${boundary.field} ${boundary.value} · ${entry.title}`;
}

function caseSuccessors(project, entry) {
  const reruns = new Set(entry.rerunSuccessors);
  const revisions = entry.successors.filter(id => !reruns.has(id));
  return entry.successors.map(id => {
    const groups = reruns.has(id) ? [...reruns] : revisions;
    const label = reruns.has(id) ? 'Rerun' : 'Revision';
    return link(runHref(project, id), groups.length === 1 ? `Open ${label.toLowerCase()}` : `${label} ${groups.indexOf(id) + 1}`);
  }).flatMap((item, index) => index ? [' · ', item] : [item]);
}

function caseEntries(project, cases, selected) {
  return list(cases.map((entry) => el('div', { class: 'check-detail' },
    selected && !entry.active ? caseChoice(entry, selected) : null,
    link(runHref(project, entry.id), caseEntryName(entry)),
    p(`Knowledge version ${entry.version ?? 'unverified'} · ${entry.status === 'proceed' &&
      (!project.browserSite?.pages.length || entry.bindingStatus === 'needs_confirmation') ? 'Design reviewed' : caseStatus(entry.status)} · ${date(entry.createdAt)}`, 'meta'),
    entry.rerun ? p(link(comparisonHref(project, entry.id), 'Compare results'), 'meta') : null,
    entry.parentRunId ? p(link(runHref(project, entry.parentRunId), 'Previous version'), 'meta') : null,
    entry.successors.length ? p(caseSuccessors(project, entry), 'meta') : null)), 'entries');
}

function renderCaseLibrary(project, cases, query, groups) {
  const selection = caseSelection(project, cases);
  view(p(link(`#/projects/${project.id}`, project.name), 'meta'), title('Case library'),
    form('Search cases', [field('Case name, test scope or expected result', 'q', { type: 'search', value: query, maxlength: '400' })],
      async (fields) => {
        const url = `/projects/${project.id}/cases?q=${encodeURIComponent(fields.get('q').trim())}`;
        if (location.hash === '#' + url) await navigate();
        else location.hash = url;
      }, true),
    cases.length ? caseEntries(project, cases, selection) : p(query ? 'No cases match your search.' : 'Reopen case designs here after creating them.', 'meta'),
    selection.panel, rerunHistory(project, groups));
}

function boundaryStudy(project, run) {
  const operation = run.boundaryDesign;
  if (!operation) return null;
  const data = operation.result?.data;
  const boundary = data?.boundary;
  return section('Threshold comparison',
    operationError(operation),
    data?.sourceKnowledge?.questions?.length ? list(data.sourceKnowledge.questions) : null,
    data?.caseDataQuestions?.length ? list(data.caseDataQuestions) : null,
    boundary ? [
      p(`${boundary.field} · Threshold ${boundary.threshold} · Increment ${boundary.increment}`),
      p(boundary.basis, 'message'),
      citations(project.id, run.snapshotId, run.confirmation.sources, boundary.citations),
    ] : null,
    !run.active && operation.result && operation.result.status !== 'ok' ? form('Ask a follow-up', [], async () => {
      const successor = await api(`/api/projects/${project.id}/runs/${run.id}/continue-study`, {});
      location.hash = runHref(project, successor.id).slice(1);
    }, true) : null,
    run.caseFamily?.length ? caseEntries(project, run.caseFamily) : null);
}

function selectionOfDecisions(run, caption) {
  const choices = run.decisionOptions?.filter((decision) => !decision.retraction);
  return choices?.length ? el('fieldset', {}, el('legend', {}, caption),
    choices.map((decision) => checkbox(`${decision.question} · ${decision.reuse === 'project' ? 'Project decision for this knowledge version' : 'This research'} · ${decision.scope}`,
      'decisions', { value: decision.id }))) : null;
}

function decisionNotes(project, run, complete) {
  const base = `/api/projects/${project.id}/runs/${run.id}/decisions`;
  return section('Business decisions and when they apply',
    run.decisionOptions?.map((decision) => el('article', { class: 'check-detail' },
      el('h3', {}, decision.question),
      p(decision.answer, 'message'),
      p(`Applies to ${decision.scope}`, 'meta'),
      p(`${decision.reuse === 'project' ? 'Project · This knowledge version' : 'This research and its cases'} · ${date(decision.confirmedAt)}`, 'meta'),
      citations(project.id, run.snapshotId, decision.sources, decision.sources),
      decision.retraction ? p(`Withdrawn · ${date(decision.retraction.at)} · ${decision.retraction.reason}`, 'status problem') :
        details('Withdraw decision', form('Confirm withdrawal', [
          field('Reason', 'reason', { required: '', maxlength: '2000' }, 'textarea'),
        ], async (fields) => {
          await api(`${base}/${decision.id}`, { reason: fields.get('reason'), confirm: true });
          await navigate();
          feedback('Decision withdrawn. Earlier cases can still be reopened.');
        }, true)))),
    complete?.sources.length && !run.confirmation && !run.active ? details('Record a business decision',
      form('Save decision', [
        field('Question to clarify', 'question', { required: '', maxlength: '2000',
          value: complete.result?.data?.questions?.[0] ?? '' }),
        field('Confirmed business decision', 'answer', { required: '', maxlength: '3000' }, 'textarea'),
        field('When the decision applies', 'scope', { required: '', maxlength: '3000',
          placeholder: 'For example, the equipment or account this applies to, or when an exception takes effect.' }, 'textarea'),
        el('label', {}, 'Where it can be reused',
          el('select', { name: 'reuse' },
            el('option', { value: 'study' }, 'Only this research and its cases'),
            el('option', { value: 'project' }, 'Other research using this knowledge version'))),
        el('fieldset', {}, el('legend', {}, 'Sources that establish when the decision applies (select both sides if they conflict)'),
          complete.sources.map((source) => el('div', { class: 'check-detail' },
            checkbox(`${source.title} · lines ${source.locator.startLine}–${source.locator.endLine}`, 'sources', { value: source.id }),
            citations(project.id, run.snapshotId, complete.sources, [source]),
            isPdfSource(source) ? checkbox('I checked that this excerpt is visible and applies on the original PDF page', 'checkedPdfSources', { value: source.id }) : null))),
        checkbox('I confirm this decision and when it applies', 'confirm', { required: true }),
      ], async (fields) => {
        await api(base, {
          turnId: complete.id, sourceIds: fields.getAll('sources'), checkedPdfSourceIds: fields.getAll('checkedPdfSources'),
          question: fields.get('question'), scope: fields.get('scope'), answer: fields.get('answer'),
          reuse: fields.get('reuse'), confirm: fields.has('confirm'),
        });
        await navigate();
        feedback('Decision saved. You can apply it in follow-up questions or when generating cases.');
      })) : null);
}

function reviseOneStep(project, status, run, base) {
  const steps = run.design?.result?.data?.testCase?.steps;
  if (!steps?.length) return null;
  const stepSelect = el('select', { name: 'stepId' }, steps.map((step, index) =>
    el('option', { value: step.id }, `Step ${index + 1}`)));
  const instruction = el('textarea', { name: 'instruction', required: '', maxlength: '3000' }, steps[0].instruction);
  stepSelect.addEventListener('change', () => {
    instruction.value = steps.find(({ id }) => id === stepSelect.value).instruction;
  });
  return details('Edit one step',
    form('Save new version and review independently', [
      el('label', {}, 'Choose a step', stepSelect),
      el('label', {}, 'New step instruction', instruction),
      field('Reason for the change', 'change', { required: '', maxlength: '3000' }, 'textarea'),
      modelAgreement(status, 'I authorize sending the step change and original case data to this model for review.', 'confirm'),
    ], async (fields) => {
      const successor = await api(`${base}/revisions`, {
        kind: 'step', stepId: fields.get('stepId'), instruction: fields.get('instruction'), change: fields.get('change'),
        confirm: fields.has('confirm'), ...modelApproval(status, fields.has('confirm')),
      });
      location.hash = runHref(project, successor.id).slice(1);
    }));
}
