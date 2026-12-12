'use strict';

// Notes are local until selected. The server rechecks every selected version.
const projectMemory = (() => {
  const stages = { research: 'Research', design: 'Case design', execution: 'Execution', executionReview: 'Results review' };
  const states = { current: 'Available', used: 'Already selected', stale: 'Needs review', withdrawn: 'Withdrawn', superseded: 'Replaced' };
  const actions = { created: 'Saved', revised: 'Revised', promoted: 'Saved for this project', withdrawn: 'Withdrawn' };
  const base = project => '/api/projects/' + project.id + '/notes';
  const href = (project, note) => '#/projects/' + project.id + '/memory' + (note ? '/' + note.id : '');
  const home = (project, run) => link(href(project) + (run ? '?from=' + run.id : ''), 'Project memory');
  const scopeName = note => note.scope === 'project' ? 'Remember for this project' : 'Use once';
  const caption = note => note.concept ? '“' + note.concept + '” appears as “' + note.label + '”' : note.text;
  const labelText = (concept, label) => 'The page calls “' + concept + '” “' + label + '”.';
  const meta = body => p(body, 'meta');
  const heading = text => el('h3', {}, text);
  const paragraph = text => p(text, 'message');
  const version = note => 'v' + note.version;
  const same = (left, right) => left.id === right.id && left.version === right.version;
  const phase = note => el('span', { class: 'note-state' + (note.status === 'current' ? '' : ' limited') }, states[note.status] ?? note.status);
  const download = (project, note) => saveFile(base(project) + '/' + note.id + '/' + note.version,
    'project-note-' + note.id + '-' + version(note) + '.md', 'Download Markdown ' + version(note));
  const runName = (project, id) => {
    const item = project.runs.find(run => run.id === id);
    return item ? (item.question || 'Research') + ' · ' + date(item.createdAt) : 'Saved case';
  };
  const runLink = (project, id, text) => link(runHref(project, id), text ?? runName(project, id));
  const memoryDetails = (caption, ...children) => el('details', { class: 'memory' }, el('summary', {}, caption), children);

  function sourceVersion(project, note) {
    const snapshot = project.snapshots.find(item => item.id === note.snapshotId);
    return snapshot?.sources.length ? details('Check the source version', list(snapshot.sources.map(source =>
      link(sourceHref(project.id, snapshot.id, source.id), source.title + ' · v' + source.version, evidenceTab())))) : null;
  }

  function context(project, note) {
    const snapshot = project.snapshots.find(item => item.id === note.snapshotId);
    const pages = project.browserSite.pages;
    const site = note.siteRevision !== project.noteContext.siteRevision ? (note.siteRevision ? 'Previous site permissions' : 'No test site')
      : pages.length ? [...new Set(pages.map(page => new URL(page.url).origin))].join(', ') : 'No test site';
    return meta([project.name, ' · Knowledge version ', String(snapshot?.number ?? 'unavailable'), ' · ', site]);
  }

  function noteBody(note) {
    return [note.concept ? paragraph(el('strong', {}, caption(note))) : null,
      !note.concept || note.text !== labelText(note.concept, note.label) ? paragraph(note.text) : null];
  }

  function noteRows(project, note) {
    const uses = new Map();
    for (const use of note.uses ?? []) {
      if (!uses.has(use.runId)) uses.set(use.runId, []);
      const events = uses.get(use.runId);
      const event = version(use) + ' · ' + (stages[use.stage] ?? use.stage) + (use.effect ? ' · ' + use.effect : '');
      if (!events.includes(event)) events.push(event);
    }
    return uses.size ? details('Affected cases and research (' + uses.size + ')',
      [...uses].map(([id, events]) => el('div', { class: 'note-event note-impact' },
        runLink(project, id), events.map(meta)))) : meta('No cases or research have used this note.');
  }

  function history(project, note) {
    return details('Version history (' + note.history.length + ')', el('ol', { class: 'note-history' },
      note.history.map(item => el('li', {}, el('strong', {}, version(item) + ' · ' + actions[item.action]),
        meta(date(item.createdAt) + ' · ' + scopeName(item)), context(project, item), sourceVersion(project, item),
        item.runId ? meta(runLink(project, item.runId, 'Open the originating run')) : null,
        noteBody(item), item.reason ? meta(item.reason) : null, download(project, { ...item, id: note.id })))));
  }

  // Offer captions only. A previous field value can never become the new answer.
  function observedPages(run) {
    const data = run?.execution?.result?.data;
    return (data?.observations ?? []).filter(page => run.integrity?.[page.id] === 'verified'
      && page.evidence?.id === page.id && page.recordFields?.length
      && data.artifacts.some(item => item.id === page.id && item.sha256 === page.evidence.sha256)).reverse();
  }

  function priorFields(project, run, pages) {
    if (!pages.length) return null;
    return details('Check the fields on the saved page',
      meta('Earlier values are shown for context only. Only the names you choose go into the field match.'),
      pages.map(page => el('div', { class: 'note-event' },
        el('strong', {}, page.title || page.topHeadings?.[0] || 'Saved page'),
        meta(link(runHref(project, run.id) + '/evidence/' + encodeURIComponent(page.id),
          'Open original observation ' + page.sequence, evidenceTab())),
        el('dl', { class: 'note-fields' }, page.recordFields.map(item => [
          el('dt', {}, item.section ? item.section + ' · ' : '', item.label),
          el('dd', { class: 'message' }, item.value || '(blank)'),
        ])))));
  }

  function captionField(title, name, choices, existing, placeholder) {
    const input = el('input', { name, maxlength: '160', value: existing ?? '', placeholder, required: '', autocomplete: 'off' });
    if (!choices.length) return el('label', {}, title, input);
    const select = el('select', { name, required: '', 'aria-label': title },
      el('option', { value: '', disabled: '' }, 'Choose a label'),
      choices.map(value => el('option', { value }, value)),
      el('option', { value: '' }, 'Type another label'));
    select.selectedIndex = existing ? (choices.includes(existing) ? choices.indexOf(existing) + 1 : choices.length + 1)
      : name === 'concept' && choices.length === 1 ? 1 : 0;
    const custom = el('label', {}, 'Type ' + title.toLowerCase(), input);
    function change() {
      const typing = select.selectedIndex === choices.length + 1;
      input.disabled = custom.hidden = !typing;
      select.required = !typing;
      // Keep only the chosen input in FormData.
      if (typing) select.removeAttribute('name');
      else select.name = name;
    }
    select.addEventListener('change', change);
    change();
    return el('div', {}, el('label', {}, title, select), custom);
  }

  function noteEditor(project, run, old, saved) {
    const current = project.noteContext;
    const concepts = run?.guidanceConcepts ?? [];
    const pages = observedPages(run);
    const labels = [...new Set(pages.flatMap(page => page.recordFields.map(field => field.label))
      .filter(label => typeof label === 'string' && label.trim() && label.length <= 160))];
    const kind = knowledgeSelect('What would help?', 'kind',
      { background: 'An answer, a step or background', label: 'How a field is labelled' },
      old?.concept || !old && concepts.length ? 'label' : 'background');
    const note = el('textarea', { name: 'text', maxlength: '3000', autocomplete: 'off', rows: '3' },
      old && (!old.concept || old.text !== labelText(old.concept, old.label)) ? old.text : '');
    const pair = el('fieldset', {}, el('legend', {}, 'Match the field by name'),
      el('div', { class: 'note-pair' },
        captionField('Business field', 'concept', concepts, old?.concept, 'Registered payee'),
        captionField('Label on the page', 'label', labels, old?.label, 'Payment recipient')),
      meta((labels.length ? 'Choose from the saved page or enter the exact label. ' : '') + 'Leave out the field value.'),
      priorFields(project, run, pages));
    const noteLabel = el('span');
    const scope = knowledgeSelect('Where can I use it?', 'scope',
      { once: 'Use once', project: 'Remember for this project' }, old?.scope ?? (run ? 'once' : 'project'));
    const textKind = $('select', kind);
    function change() {
      const mapping = textKind.value === 'label';
      pair.disabled = pair.hidden = !mapping;
      note.required = !mapping;
      noteLabel.textContent = mapping ? 'Context for review (optional)' : 'What should QA Hub know?';
      note.placeholder = mapping ? 'Where you saw these labels or when to select this note.' : 'Open the decision letter under Documents to find the payee.';
    }
    textKind.addEventListener('change', change);
    change();
    const host = el('div', { class: 'memory' });
    const editor = form('Preview note', [
      kind, pair, el('label', {}, noteLabel, note), scope,
      meta('Keep passwords, personal data and expected answers out of notes. Confirm business rules separately with supporting sources.'),
    ], async fields => {
      const concept = fields.get('concept')?.trim();
      const label = fields.get('label')?.trim();
      const mapping = fields.get('kind') === 'label';
      const text = fields.get('text').trim();
      if (mapping ? !concept || !label : !text) throw new Error(mapping ? 'Enter both field names.' : 'Enter your note.');
      const draft = { ...current, scope: fields.get('scope'), text: text || labelText(concept, label),
        ...(mapping ? { concept, label } : {}), ...(run ? { runId: run.id } : {}), ...(old ? { version: old.version } : {}) };
      const back = el('button', { type: 'button', class: 'quiet' }, 'Change note');
      const observed = mapping && pages.find(page => page.recordFields.some(item => item.label === label));
      const preview = el('div', { class: 'note-preview', tabindex: '-1' },
        heading('Preview note'), noteBody(draft), context(project, draft),
        sourceVersion(project, draft),
        mapping && text ? meta('The browser gets the field names only. Check when the note applies before selecting it.') : null,
        meta([el('strong', {}, scopeName(draft)), draft.scope === 'once' ? ' · Choose it for one run only.' : ' · Select it on future runs when it applies.']),
        run ? meta('From this run · ' + (run.design?.result?.data?.testCase?.title ?? run.research.at(-1)?.question ?? date(run.createdAt))) : null,
        observed ? meta(link(runHref(project, run.id) + '/evidence/' + encodeURIComponent(observed.id),
          'Check the label on the saved page', evidenceTab())) : null,
        old ? meta('This replaces ' + version(old) + ' for future use. Earlier cases keep the version they selected.') : null,
        meta('This saves a local note. It will not send anything to the model or open the site.'));
      const problem = el('p', { class: 'status problem', role: 'alert', hidden: '' });
      const approval = form(old ? 'Approve new version' : 'Approve note', [preview, problem], async () => {
        back.disabled = true;
        try {
          const result = await api(base(project) + (old ? '/' + old.id + '/revise' : ''), { ...draft, confirm: true });
          if (host.isConnected) await saved(result);
        } catch (error) {
          problem.textContent = error.message;
          problem.hidden = false;
        } finally {
          back.disabled = false;
        }
      });
      back.addEventListener('click', () => { host.replaceChildren(editor); textKind.focus(); });
      approval.append(el('div', { class: 'note-actions' }, $('button[type=submit]', approval), back));
      host.replaceChildren(approval);
      preview.focus();
    });
    host.append(editor);
    return host;
  }

  function record(project, note, saved) {
    const canChange = note.status !== 'withdrawn';
    return el('article', { class: 'note-event' },
      heading([phase(note), ' · ', version(note), ' · ', scopeName(note)]),
      noteBody(note), context(project, note),
      note.reason ? p(note.reason, note.status === 'stale' ? 'status problem' : 'meta') : null,
      note.runId ? meta(runLink(project, note.runId, 'Open the originating run')) : null,
      noteRows(project, note), history(project, note),
      canChange ? details(note.status === 'stale' ? 'Review for the current version' : 'Edit or change reuse',
        noteEditor(project, null, note, saved)) : null,
      canChange ? details('Withdraw note',
        form('Confirm withdrawal', [meta('This stops future use. Earlier versions and results remain available.'),
          field('Reason for withdrawal', 'reason', { required: '', maxlength: '1000' }, 'textarea')],
        async fields => {
          await saved(await api(base(project) + '/' + note.id + '/withdraw',
            { version: note.version, reason: fields.get('reason'), confirm: true }));
        }, true)) : null,
      download(project, note));
  }

  function render(project, noteId, from) {
    const notes = project.notes ?? [];
    const origin = project.runs.find(item => item.id === from);
    const back = origin ? '?from=' + origin.id : '';
    async function saved(note) {
      const destination = href(project, note) + back;
      if (location.hash === destination) await navigate();
      else location.hash = destination;
    }
    const q = field('Search notes', 'q', { type: 'search', autocomplete: 'off', placeholder: 'Search by wording or field name' });
    q.classList.add('note-filter');
    const count = el('p', { role: 'status', class: 'meta' });
    const results = el('div', { class: 'memory' });
    const input = $('input', q);
    function filter() {
      const query = input.value.trim().toLowerCase();
      const entries = notes.filter(item => noteId ? item.id === noteId :
        [item.concept, item.label, item.text, item.reason, states[item.status]].join(' ').toLowerCase().includes(query));
      count.textContent = entries.length ? entries.length + (entries.length === 1 ? ' note' : ' notes') :
        notes.length ? 'No notes found.' : 'Save the first note here or use Help QA Hub in a run.';
      results.replaceChildren(...entries.map(note => record(project, note, saved)));
    }
    input.addEventListener('input', filter);
    filter();
    view(meta([link('#/projects/' + project.id, project.name), origin ? [' · ', runLink(project, origin.id, 'Back to run')] : null]),
      title('Project memory'), p('Save a field label or a useful step. You choose which notes to share each time.'),
      noteId ? p(link(href(project) + back, 'All project notes')) :
        [project.noteContext?.snapshotId ? memoryDetails('Add a note', noteEditor(project, null, null, saved))
          : meta('Import a document before adding a note.'), notes.length ? q : null],
      noteId && notes.some(item => item.id === noteId) ? null : count, results);
  }

  const refs = fields => fields.getAll('noteRefs').map(value => JSON.parse(value));
  const repeat = turn => (turn?.noteRefs ?? []).map(({ id, version }) => ({ id, version }));
  const selected = (run, ref) => run.noteUses?.find(item => same(item, ref));
  const canReuse = (run, turn) => repeat(turn).every(ref => selected(run, ref)?.status === 'current');
  function reused(run, turn) {
    const previous = repeat(turn);
    if (!previous.length) return null;
    return [meta('This request includes the same notes as the earlier question.'), list(previous.map(ref => {
      const note = selected(run, ref);
      return note ? [caption(note), ' · ', version(note), ' · ', phase(note)] : 'Note unavailable. Start a new question.';
    }))];
  }

  const spent = note => note.scope === 'once' && note.uses.some(item => item.version === note.version);
  function available(run, stage) {
    if (run.snapshotId !== run.noteContext?.snapshotId) return [];
    const key = name => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
    return (run.notes ?? []).filter(note => {
      if (note.status !== 'current') return false;
      if (stage !== 'guidance' && stage !== 'clarification') return true;
      if (spent(note)) return false;
      return !note.concept || run.guidanceConcepts.filter(value => key(value) === key(note.concept)).length === 1;
    });
  }

  function picker(run, stage) {
    const host = el('div', { class: 'memory', 'data-note-picker': stage });
    function refresh() {
      const choices = available(run, stage);
      const answering = stage === 'clarification';
      host.hidden = !choices.length && !answering;
      const legend = answering ? 'Notes for the new case (optional)' : stage === 'research' ? 'Notes for this question' : 'Notes for read-only execution';
      const explanation = answering ?
        'Choose notes again for this read-only check. They stay separate from your answer and cannot authorize a site visit.' : stage === 'research' ?
        'Select notes to share as background. Earlier replies that used an omitted note stay out of this request.' :
        'Choose notes for one read-only record or document check. The reviewer sees them separately from the sources that set the expected result.';
      const box = el('fieldset', {}, el('legend', {}, legend), meta(explanation),
        answering && run.notes.some(note => spent(note) && selected(run, note)) ?
          meta('A one-time note has already been used. In Project memory, choose Edit or change reuse to approve a new version or remember it for the project.') : null,
        answering && !choices.length ? meta('No matching notes are available. You can answer without notes or add one in Help QA Hub.') : null,
        choices.map(note => el('div', { class: 'note-choice' },
          checkbox(el('span', {}, caption(note),
            note.concept && note.text !== labelText(note.concept, note.label) ? el('span', { class: 'meta' }, note.text) : null,
            el('span', { class: 'meta' }, version(note) + ' · ' + scopeName(note))),
          'noteRefs', { value: JSON.stringify({ id: note.id, version: note.version }) }))));
      host.replaceChildren(box);
    }
    host.addEventListener('change', () => {
      const consent = $('input[name=allowModel], input[name=confirm]', host.closest('form'));
      if (consent) consent.checked = false;
    });
    host.addEventListener('refresh-notes', refresh);
    refresh();
    return host;
  }

  function designMode(node) {
    const coverage = $('select[name=coverage]', node);
    const area = $('[data-note-picker=design]', node);
    if (!area || !coverage) return;
    const warning = meta('Notes apply to single cases only. Choose one case to include notes.');
    warning.hidden = true;
    area.after(warning);
    function change() {
      const grouped = coverage.value === 'boundary';
      const box = $('fieldset', area);
      box.hidden = box.disabled = grouped;
      warning.hidden = !grouped || area.hidden;
    }
    coverage.addEventListener('change', () => {
      if (!area.hidden) $('input[name=confirm]', area.closest('form')).checked = false;
      change();
    });
    area.addEventListener('refresh-notes', change);
    change();
  }

  function openQuestion(run) {
    const review = run.executionReview?.result?.data;
    const execution = run.execution?.result?.data;
    if (execution?.terminal === 'effect_unknown') {
      return p('Check the unknown save outcome first. A note cannot authorize another attempt.', 'status problem');
    }
    const checks = run.design?.result?.data?.testCase?.checks ?? [];
    const gaps = checks.flatMap(check => {
      const outcome = review?.checks?.find(item => item.checkId === check.id);
      const observation = execution?.checks?.find(item => item.checkId === check.id);
      if (!execution || outcome?.verdict === 'pass') return [];
      return [el('div', { class: 'check-detail' }, el('strong', {}, check.title),
        outcome ? [meta(verdicts[outcome.verdict]), details('Review rationale', paragraph(outcome.reason))] : meta('No conclusion for this check.'),
        observation?.observed ? details(observation.status === 'observed' ? 'Provisional browser model observation' : 'Observation unavailable', paragraph(observation.observed)) : null)];
    });
    const questions = run.designQuestions?.length ? run.designQuestions : !run.confirmation ? run.research.at(-1)?.result?.data?.questions : null;
    const answer = $('#answer-request');
    const jump = el('button', { type: 'button', class: 'quiet' }, 'Answer in this run');
    jump.addEventListener('click', () => answer?.focus());
    return [run.confirmation ? meta(['Confirmed scope · ', run.confirmation.scope]) : null,
      questions?.length ? [list(questions), answer ? jump : null,
        meta('Give required answers in the run. Save a note separately for background or a procedure.')] : null, gaps];
  }

  function help(project, status, run) {
    if (run.active || !project.noteContext?.snapshotId || run.caseFamily?.some(item => item.active)) return null;
    const body = el('div');
    const box = memoryDetails('Help QA Hub', body);
    box.classList.add('note-help');
    function refresh(added) {
      const choices = available(run, 'guidance');
      const selectable = run.canStartGuidance && choices.length && modelReady(status);
      const notice = added ? p('Note saved. Select it when you want to use it.', 'status') : null;
      const editor = noteEditor(project, run, null, async note => {
        if (!box.isConnected) return;
        // Preserve typed questions. A changed note list clears prior selections and consent.
        run.notes = [note, ...(run.notes ?? [])];
        const impactPanel = $('.note-basis');
        if (impactPanel) impactPanel.replaceWith(impact(project, run));
        for (const control of document.querySelectorAll('[data-note-picker]')) {
          control.dispatchEvent(new Event('refresh-notes'));
          const agreement = $('input[name=allowModel], input[name=confirm]', control.closest('form'));
          if (agreement) agreement.checked = false;
        }
        refresh(note);
      });
      const apply = selectable ? form('Review a linked case', [
        picker(run, 'guidance'),
        meta('The new case keeps the same scope, test data and expected results. A separate design review comes first. The original result stays available.'),
        modelAgreement(status, 'I authorize sending the selected notes, case and sources to the model for a new design review. This does not open the site.', 'confirm'),
      ], async fields => {
        const noteRefs = refs(fields);
        if (!noteRefs.length) throw new Error('Choose a note for this new case.');
        const successor = await api('/api/projects/' + project.id + '/runs/' + run.id + '/revisions', {
          kind: 'guidance', designDigest: run.design.result.data.digest, noteRefs, confirm: fields.has('confirm'),
          ...modelApproval(status, fields.has('confirm')),
        });
        location.hash = runHref(project, successor.id);
      }) : null;
      body.replaceChildren(...content([openQuestion(run), notice,
        !run.canStartGuidance && run.confirmation && run.guidanceReason ? meta(run.guidanceReason) : null,
        run.canStartGuidance && !modelReady(status) ? meta(['To review a linked case, ', setupModel(), '.']) : null,
        run.canStartGuidance && added && !choices.some(item => same(item, added))
          ? p('This label does not match a single business field in this case. Review it in Project memory.', 'status problem') : null,
        run.canStartGuidance && !choices.length ? meta('Save a clue to try a linked, read-only version. You will approve any site visit separately.') : null,
        apply, selectable || added ? details('Add a note', editor) : editor]));
      if (notice) { notice.tabIndex = -1; notice.focus(); }
    }
    box.addEventListener('toggle', () => {
      if (box.open && !body.hasChildNodes()) refresh();
    });
    return box;
  }

  function timeline(project, run) {
    const entries = new Map(project.runs.map(item => [item.id, item]));
    const family = new Set([run.id]);
    let first = entries.get(run.id);
    while (entries.has(first?.parentRunId) && !family.has(first.parentRunId)) {
      first = entries.get(first.parentRunId);
      family.add(first.id);
    }
    for (const id of family) for (const item of project.runs) if (item.parentRunId === id) family.add(item.id);
    if (family.size < 2) return null;
    const rows = [...family].map(id => entries.get(id)).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return [heading('Linked versions'), el('ol', { class: 'note-history' }, rows.map((item, index) => {
      const text = (index === 0 ? 'Original' : index === rows.length - 1 ? 'Latest version' : 'Revision ' + index)
        + ' · ' + date(item.createdAt) + (item.verdict ? ' · ' + verdicts[item.verdict] : '');
      return el('li', {}, item.id === run.id ? el('strong', {}, text + ' · This run') : runLink(project, item.id, text));
    }))];
  }

  function impact(project, run) {
    const uses = run.noteUses ?? [];
    const notes = run.notes ?? [];
    const versions = uses.filter((note, index) => uses.findIndex(item => same(item, note)) === index);
    const excluded = notes.filter(note => !versions.some(item => same(item, note)));
    const changes = timeline(project, run);
    const sources = run.confirmation?.sources ?? run.research.findLast(turn => turn.result?.status === 'ok')?.sources ?? [];
    if (!uses.length && !notes.length && !changes && !sources.length) return null;
    const body = el('div');
    const panel = memoryDetails('What shaped this result?', body);
    panel.classList.add('note-basis');
    panel.addEventListener('toggle', () => {
      if (!panel.open || body.hasChildNodes()) return;
      body.replaceChildren(...content([changes,
      sources.length ? details(run.confirmation ? 'Confirmed sources and decisions' : 'Latest research sources',
        citations(project.id, run.snapshotId, sources, sources),
        run.confirmation?.decisions?.map(item => paragraph(item.question + ' · ' + item.answer))) : null,
      versions.length ? [heading('Selected notes'), versions.map(note => el('article', { class: 'note-event' },
        noteBody(note), meta([version(note), ' · ', scopeName(note), ' · ', phase(note)]),
        note.reason ? meta(note.reason) : null,
        uses.filter(item => same(item, note)).map(use => meta((stages[use.stage] ?? use.stage) + ' · ' + use.effect)),
        measurement(project, run, note),
        link(href(project, note) + '?from=' + run.id, 'Origin and version history')))] : meta('No tester notes were selected for this run.'),
      excluded.length ? details('Other notes now in the project (' + excluded.length + ')',
        meta('These versions were not selected for this run. Some may have been added later.'),
        excluded.map(note => el('div', { class: 'note-event' }, paragraph(caption(note)), meta([version(note), ' · ', phase(note)]),
          note.reason ? meta(note.reason) : null))) : null]));
    });
    return panel;
  }

  function measurement(project, run, note) {
    const checks = run.executionReview?.result?.data?.checks ?? [];
    const used = checks.filter(item => item.observation?.testerNote && same(item.observation.testerNote, note)
      && item.observation.testerNote.digest === note.digest);
    if (!used.length) return meta(note.concept && run.executionReview?.result ?
      'No field match was verified from this note.' : 'Sharing a note alone cannot show whether it changed a model response.');
    return used.map(item => {
      const observation = item.observation;
      const expected = run.design?.result?.data?.testCase?.checks?.find(check => check.id === item.checkId)?.expected;
      const verified = item.evidenceIds?.includes(observation.id)
        && item.evidenceIds.every(id => run.integrity?.[id] === 'verified');
      return el('div', { class: 'note-preview' }, el('strong', {}, 'Field used in the review'),
        meta([observation.concept, ' · ', verdicts[item.verdict]]),
        expected ? meta(['Expected · ', expected]) : null,
        observation.section ? meta(observation.section) : null, paragraph(observation.quote),
        item.conditions?.readContext?.map(field => meta([field.label, ' · ', field.value])),
        verified ? link(runHref(project, run.id) + '/evidence/' + encodeURIComponent(observation.id),
          'Open the saved observation', evidenceTab()) : p('Some original evidence cannot be verified now. This view shows the saved review.', 'status problem'));
    });
  }

  function forExecution(run) {
    if (!run.guidanceReadOnly) return null;
    const notes = run.noteUses.filter(item => item.stage === 'design');
    return el('div', { class: 'memory' }, el('strong', {}, 'Approved notes for this read-only run'),
      notes.map(note => el('div', { class: 'note-event' }, noteBody(note), meta(version(note) + ' · ' + scopeName(note)))),
      meta('The browser must find the record and collect new evidence. These notes cannot authorize a save.'));
  }

  return { home, render, picker, refs, repeat, reused, canReuse, help, impact, designMode, forExecution };
})();
