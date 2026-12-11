'use strict';

const caseSelections = new Map();
const rerunStates = {
  waiting: 'Choose a basis', ready: 'Ready to continue', outdated: 'Choose a knowledge version again', missing: 'Run record missing',
  design_blocked: 'Design needs revision', active: 'In progress', unknown: 'Check the write outcome first', finished: 'Execution results saved', skipped: 'Skipped',
};

function rerunHref(project, id) {
  return `#/projects/${project.id}/reruns/${id}`;
}

function comparisonHref(project, id) {
  return `${runHref(project, id)}/comparison`;
}

function caseSelection(project, cases) {
  const selected = caseSelections.get(project.id) ?? new Set();
  caseSelections.set(project.id, selected);
  const names = new Map(cases.map(entry => [entry.id, caseEntryName(entry)]));
  const panel = el('div');
  function render() {
    const count = selected.size;
    panel.replaceChildren(section('Select cases', p(count ? `Cases selected: ${count}.` : 'Select cases to rerun or include in a report. Reruns follow the order you select.', 'meta'),
      count ? el('ol', {}, [...selected].map(id => el('li', {}, names.get(id) ?? 'Case selected from other search results'))) : null,
      count ? el('div', { class: 'rerun-controls' }, form('Rerun selected cases', [], async () => {
        const group = await api(`/api/projects/${project.id}/reruns`, { runIds: [...selected] });
        selected.clear();
        location.hash = rerunHref(project, group.id).slice(1);
      }), typeof reportSelection === 'function' ? reportSelection(project, [...selected]) : null,
      form('Clear selection', [], async () => { selected.clear(); await navigate(); }, true)) : null));
  }
  render();
  return { selected, panel, render };
}

function caseChoice(entry, { selected, render }) {
  const name = caseEntryName(entry);
  const choice = checkbox('Select cases', 'selection', { value: entry.id });
  const input = choice.querySelector('input');
  input.setAttribute('aria-label', `Select case · ${name} · ${date(entry.createdAt)}`);
  input.checked = selected.has(entry.id);
  input.addEventListener('change', () => {
    if (input.checked) selected.add(entry.id);
    else selected.delete(entry.id);
    render();
  });
  return choice;
}

function rerunHistory(project, groups) {
  if (!groups?.length) return null;
  return section('Earlier rerun lists', list(groups.map(group => [
    link(rerunHref(project, group.id), `${date(group.createdAt)} · Cases: ${group.count}`),
    el('span', { class: 'badge' }, group.complete ? 'Complete' : group.paused ? 'Paused' : 'Ready to resume'),
  ]), 'entries'));
}

function chooseRerunBasis(project, entry, submit) {
  const current = project.snapshots.at(-1);
  const hasCurrent = current?.sources.length > 0 && !current.revoked;
  const choose = el('select', { name: 'mode', required: '' },
    el('option', { value: '' }, 'Choose an option'),
    el('option', { value: 'frozen' }, 'Reuse the original sources and expectations'),
    el('option', { value: 'current', disabled: hasCurrent ? null : '' }, 'Research again using the current knowledge version'));
  const measurement = entry?.boundary;
  const currentDetails = el('div', { hidden: '' }, p(`Current knowledge version: ${current?.number ?? 'unavailable'}. Research the question, then select the quotes that apply to this case.`, 'meta'),
    hasCurrent ? list(current.sources.map(source => link(sourceHref(project.id, current.id, source.id), `${source.title} · v${source.version}`))) : null,
    details('Set a fixed test value', p('You can keep the same threshold value. Specify any other test data when you confirm the business scope.', 'meta'),
      field('Field to fix', 'measurementField', { maxlength: '120', placeholder: 'For example, Meal amount', value: measurement?.field }),
      field('Fixed test value', 'measurementValue', { maxlength: '120', inputmode: 'decimal', placeholder: 'For example, 300.00', value: measurement?.value })),
    p(link(`#/projects/${project.id}`, 'Change the current sources'), 'meta'));
  const frozenDetails = el('div', { hidden: '' }, p(`Knowledge version: ${entry?.version ?? 'unverified'}. Reuse verified quotes, test data and expectations from the original case.`, 'meta'),
    p('Use the current knowledge version to research again if the original design did not pass review or its sources are unavailable.', 'meta'));
  const confirm = checkbox('I confirm the selected basis and have checked any fixed test value.', 'confirm', { required: true });
  choose.addEventListener('change', () => {
    currentDetails.hidden = choose.value !== 'current';
    frozenDetails.hidden = choose.value !== 'frozen';
    if (choose.value === 'current' && measurement) currentDetails.querySelector('details').open = true;
    confirm.querySelector('input').checked = false;
  });
  return form('Create this rerun', [el('label', {}, 'Basis for this rerun', choose), frozenDetails, currentDetails, confirm], async fields => {
    const mode = fields.get('mode');
    const field = fields.get('measurementField')?.trim();
    const value = fields.get('measurementValue')?.trim();
    await submit({ mode, snapshotId: mode === 'frozen' ? entry?.snapshotId : current?.id, confirm: fields.has('confirm'),
      ...(mode === 'current' && (field || value) ? { measurement: { field, value } } : {}) });
  });
}

function renderRerunGroup(project, group) {
  const endpoint = `/api/projects/${project.id}/reruns/${group.id}`;
  const post = async (action, body = {}) => api(`${endpoint}/${action}`, { ...body, version: group.version });
  const update = async (action, body) => { await post(action, body); await navigate(); };
  const cases = new Map(group.cases.map(entry => [entry.id, entry]));
  const current = group.items.find(item => item.parentRunId === group.currentParentRunId);
  const entry = current && cases.get(current.parentRunId);
  view(p([caseLibraryLink(project), ' · ', project.name], 'meta'), title('Selected case reruns'),
    group.pausedAt ? p('The list is paused. Resume after the current results have been saved.', 'status problem') :
      current ? p('Choose the basis and authorize execution for each case. After finishing a case, return to the list for the next one.', 'meta') : p('This batch of reruns is complete.', 'status'),
    el('ol', { class: 'rerun-cases' }, group.items.map(item => el('li', {
      class: current?.parentRunId === item.parentRunId ? 'rerun-current' : null,
    }, link(runHref(project, item.parentRunId), cases.has(item.parentRunId) ? caseEntryName(cases.get(item.parentRunId)) : 'Original case'),
    p([rerunStates[item.state], item.runId ? [' · ', link(runHref(project, item.runId), 'Open this rerun'),
      ' · ', link(comparisonHref(project, item.runId), 'Compare results')] : null], 'meta'),
    item.previousRunIds?.length ? details('Previous rerun attempts', list(item.previousRunIds.map(id => link(runHref(project, id), 'Open saved rerun attempt')))) : null))),
    !group.pausedAt && current?.state === 'waiting' ? section('Current case',
      chooseRerunBasis(project, entry, async body => {
        const child = await post('start', { ...body, parentRunId: current.parentRunId });
        location.hash = runHref(project, child.id).slice(1);
      })) : null,
    current?.state === 'unknown' ? p('The write outcome is unknown. Open this rerun and check it in read-only mode first.', 'status problem') : null,
    group.pausedAt ? (current?.state === 'active' ? p('Saving the current results.', 'meta') :
      form('Resume reruns', [], async () => update('resume'), true)) : current ? el('div', { class: 'rerun-controls' },
      current.state === 'active' || current.state === 'unknown' ? null :
        form('Skip this case', [], async () => update('skip', { parentRunId: current.parentRunId }), true),
      ['outdated', 'design_blocked', 'ready', 'missing'].includes(current.state) ?
        form('Choose the basis again', [], async () => update('reset', { parentRunId: current.parentRunId }), true) : null,
      form('Pause these reruns', [], async () => update('pause'), true)) : null);
}

function comparisonSideView(project, heading, side) {
  const target = side.target;
  return el('article', { class: 'check-detail' }, el('h2', {}, heading),
    p(link(runHref(project, side.runId), side.title || 'Open case and evidence'), 'meta'),
    p(`${date(side.createdAt)} · ${caseStatus(side.currentStatus ?? side.status)}`, 'status'),
    side.currentStatus && side.currentStatus !== side.status ? p(`Originally saved result · ${caseStatus(side.status)}`, 'meta') : null,
    p(target.origin ? `Test target: ${target.origin}${target.path}` : 'No test target was recorded.', 'meta'),
    p(target.build ? `Target version: ${target.build} · Tester-reported` : 'No target version was recorded.', 'meta'),
    side.boundary ? p(`Test value: ${side.boundary.field} = ${side.boundary.value}${side.boundary.position ? ` · ${boundaryLabels[side.boundary.position]}` : ''}`, 'message') : null,
    side.mode === 'frozen' ? p('Reuses the original case design and independent design review.', 'meta') : null,
    side.manualExpectationConfirmation ? p(`The tester confirmed the expected results on ${date(side.manualExpectationConfirmation)}.`, 'meta') : null,
    el('h3', {}, `Sources · Knowledge version ${side.version ?? 'unverified'}`),
    side.rules?.length ? list(side.rules.map(rule => [p(rule.quote, 'message'), p(link(
      sourceHref(project.id, side.snapshotId, rule.documentId, rule.locator),
      `${rule.title} · v${rule.version} · lines ${rule.locator.startLine}–${rule.locator.endLine}`), 'meta')
    ]), 'entries') : null,
    side.sources.length ? details('Original versions and checksums', list(side.sources.map(source => [
      `${source.title} · v${source.version} · lines ${source.locator.startLine}–${source.locator.endLine}`,
      p(`${source.sha256} · ${({ retained: 'Authorized retained version', local: 'Local original', verified: 'Original verified',
        outdated: 'Previous reading copy', missing: 'Original missing', mismatch: 'Checksum mismatch' })[source.access] ?? 'Unverified'}`, 'meta'),
    ]), 'entries')) : p(side.authority === 'unavailable' ? 'The sources or related content for this run are unavailable.' : 'No pinned sources.', 'meta'),
    side.testData?.length ? details('Test data and preconditions', list(side.testData.map(({ name, value }) => `${name} = ${value === '' ? '(blank)' : value}`)),
      side.preconditions.length ? list(side.preconditions) : null) : null,
    el('h3', {}, 'Expected results, observations and review'), side.executionReason ? p(side.executionReason, 'message') : null,
    side.checks.length ? side.checks.map(check => el('div', { class: 'check-detail' }, el('h4', {}, check.title),
      p('Expected result', 'meta'), p(check.expected, 'message'), p('Tester observation', 'meta'),
      p(check.observed || 'This observation is unavailable.', 'message'),
      check.observationScope ? p(check.observationScope, 'meta') : null,
      check.verdict ? [p(`${check.currentVerdict === check.verdict ? 'Independent results review' : 'Originally saved independent review'} · ${caseStatus(check.verdict)}`,
        'meta'), p(check.reviewReason, 'message')] : null,
      check.proofLimit ? p(check.proofLimit, 'message') : null,
      check.designNotes.length ? details('Original design review notes', list(check.designNotes)) : null,
      check.reviewedQuote ? p(`Observation quoted in the review: ${check.reviewedQuote}`, 'message') : null,
      check.verified ? null : p('Available evidence is insufficient to verify this check.', 'meta'),
      check.evidence.length ? list(check.evidence.map(({ id, state }) => state === 'verified'
        ? link(`${runHref(project, side.runId)}/evidence/${encodeURIComponent(id)}`, id, evidenceTab())
        : `${id} · ${state === 'mismatch' ? 'Checksum mismatch' : 'Original missing'}`)) : null)) : p('There are no comparable checks.', 'meta'));
}

function renderRerunComparison(project, comparison) {
  const { before, after, reasons, comparable } = comparison;
  view(p([caseLibraryLink(project), ' · ', link(runHref(project, after.runId), 'Back to this rerun')], 'meta'), title('Compare results'),
    comparable ? p('The recorded comparison conditions match. Check the expectations and observations for each run.', 'status') :
      section('Differences affecting the comparison', list(reasons.map(({ text }) => text)), p('Interpret each result using the conditions recorded for that run.', 'meta')),
    typeof reportLink === 'function' ? p(reportLink(project, after.runId, before.runId), 'meta') : null,
    el('div', { class: 'rerun-sides' }, comparisonSideView(project, 'Original case', before), comparisonSideView(project, 'This rerun', after)));
}
