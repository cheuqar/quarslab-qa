'use strict';

function reportLink(project, runId, beforeId) {
  return reportSelection(project, [beforeId, runId].filter(Boolean), beforeId);
}

function reportSelection(project, runIds = [], beforeId) {
  const query = new URLSearchParams();
  for (const id of runIds) query.append('run', id);
  if (beforeId) query.set('before', beforeId);
  return link(`#/projects/${project.id}/report${query.size ? '?' + query : ''}`, 'Create report');
}

function renderReport(project, { cases, evidence, pairs }, query) {
  const params = new URLSearchParams(query);
  const ids = new Set(cases.map(item => item.id));
  const names = new Map(cases.map(item => [item.id, `${item.title} · Knowledge v${item.version ?? 'unverified'} · ${date(item.createdAt)}`]));
  const initial = new Set(params.getAll('run').filter(id => ids.has(id)));
  const casesField = el('fieldset', {}, el('legend', {}, 'Choose cases'), el('div', { class: 'report-choices' },
    cases.map(item => el('label', { class: 'check' },
      el('input', { type: 'checkbox', name: 'reportRun', value: item.id, checked: initial.has(item.id) ? '' : null }),
      names.get(item.id)))));
  const comparison = el('select', { name: 'reportComparison' });
  const comparisonField = el('label', {}, 'Before-and-after comparison (optional)', comparison);
  const evidenceField = el('fieldset', {}, el('legend', {}, 'Attach observation excerpts'), p('The report starts with no attachments. Select observations that the recipient needs.', 'meta'));
  const evidenceControls = el('div', { class: 'report-choices' });
  evidenceField.append(evidenceControls);
  const result = el('div');
  const status = p('', 'status');
  status.setAttribute('role', 'status');
  const selected = new Map();
  const previewButton = el('button', { type: 'submit' }, 'Preview report');
  const choices = el('form', {}, casesField, comparisonField, evidenceField, previewButton);
  const activeView = navigation;
  let generation = 0;

  function clearPreview(message = '') {
    generation++;
    result.replaceChildren();
    status.textContent = message;
    previewButton.disabled = chosenRuns().length === 0;
  }

  function chosenRuns() {
    const checked = new Set(new FormData(choices).getAll('reportRun'));
    return [...new Set([...initial, ...checked])].filter(id => checked.has(id));
  }

  function refreshFields(initialPair = false) {
    const runIds = chosenRuns();
    const preferred = comparison.value || (initialPair ? params.getAll('run').at(-1) : null);
    const available = pairs.filter(pair => runIds.includes(pair.beforeId) && runIds.includes(pair.afterId));
    comparison.replaceChildren(el('option', { value: '' }, 'No comparison'), ...available.map(({ beforeId, afterId }) =>
      el('option', { value: afterId }, `${names.get(beforeId)} → ${names.get(afterId)}`)));
    if (available.some(pair => pair.afterId === preferred && (!initialPair || pair.beforeId === params.get('before')))) {
      comparison.value = preferred;
    }
    comparison.disabled = !available.length;
    const observations = runIds.flatMap(id => evidence[id]?.length ? [
      el('h3', {}, names.get(id)),
      evidence[id].map(item => el('label', { class: 'check' },
        el('input', { type: 'checkbox', name: 'reportEvidence', value: item.id, 'data-run': id,
          checked: selected.get(id)?.has(item.id) ? '' : null }), item.label)),
    ] : []);
    evidenceControls.replaceChildren(...content(observations.length ? observations : [p('No text observations are available to attach for the selected cases.', 'meta')]));
    previewButton.disabled = !runIds.length;
  }

  choices.addEventListener('change', ({ target }) => {
    if (target.name === 'reportRun') refreshFields();
    if (target.name === 'reportEvidence') {
      const id = target.dataset.run;
      if (!selected.has(id)) selected.set(id, new Set());
      if (target.checked) selected.get(id).add(target.value);
      else selected.get(id).delete(target.value);
    }
    clearPreview('Your selection changed. Preview what you want to share.');
  });

  const base = `/api/projects/${project.id}/reports`;
  function downloadButton(format, label, selection, previewToken, generationAtPreview) {
    const control = el('button', { type: 'button', class: format === 'json' ? 'quiet' : null }, label);
    control.addEventListener('click', async () => {
      control.disabled = true;
      try {
        const path = base + '/export';
        const options = await requestOptions(path);
        const response = await fetch(path, { ...options, redirect: 'error', method: 'POST',
          headers: { ...options.headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...selection, format, previewToken }) });
        if (!response.ok) {
          const { error } = await response.json();
          throw new Error(error);
        }
        const bytes = await response.arrayBuffer();
        if (navigation !== activeView || generation !== generationAtPreview) return;
        const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
        viewUrls.add(url);
        el('a', { href: url, download: `qa-report.${format}` }).click();
        setTimeout(() => { URL.revokeObjectURL(url); viewUrls.delete(url); }, 2000);
        status.textContent = 'Download started in your browser.';
      } catch (error) {
        if (navigation === activeView && generation === generationAtPreview) clearPreview(error.message);
      } finally {
        control.disabled = false;
      }
    });
    return control;
  }

  choices.addEventListener('submit', async event => {
    event.preventDefault();
    clearPreview();
    const started = generation;
    const runIds = chosenRuns();
    const pair = pairs.find(item => item.afterId === comparison.value);
    const selection = {
      runIds,
      evidence: runIds.flatMap(runId => [...(selected.get(runId) ?? [])].map(evidenceId => ({ runId, evidenceId }))),
      ...(pair ? { comparison: pair } : {}),
    };
    previewButton.disabled = true;
    status.textContent = 'Checking sources, results and selected evidence…';
    try {
      const { html, previewToken } = await api(base + '/preview', selection);
      if (navigation !== activeView || started !== generation) return;
      const heading = el('h2', { tabindex: '-1' }, 'Report preview');
      result.replaceChildren(heading,
        p('Review cases, excerpts and personal information before downloading. The actual HTML report is shown below. You can verify its integrity after downloading.'),
        el('iframe', { title: 'Preview of the report for sharing', sandbox: '', class: 'report-preview', srcdoc: html }),
        el('div', { class: 'report-downloads' },
          downloadButton('html', 'Download HTML report', selection, previewToken, started),
          downloadButton('json', 'Download JSON manifest', selection, previewToken, started)));
      status.textContent = 'The report is ready to download.';
      heading.focus();
    } catch (error) {
      if (navigation === activeView && started === generation) status.textContent = error.message;
    } finally {
      if (started === generation) previewButton.disabled = !chosenRuns().length;
    }
  });

  refreshFields(true);
  view(p([link(`#/projects/${project.id}`, project.name), ' · ', caseLibraryLink(project)], 'meta'), title('Create a report for sharing'),
    p('Share selected cases with colleagues who do not have QA Hub. The report leaves out original files, site settings and screenshots. Check the excerpts and sharing permissions before downloading.'),
    cases.length ? choices : p('The case library has no exportable cases yet.'),
    status, result);
}
