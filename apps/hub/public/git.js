'use strict';

function gitLabel(source) {
  const git = source.git;
  return git ? ' · ' + git.host + '/' + git.repository + ' @ ' + git.commit.slice(0, 10) : '';
}

function gitProvenance(git) {
  if (!git) return null;
  return el('div', { class: 'message' },
    p(link(git.link, 'Open this file at ' + git.host + '/' + git.repository, { target: '_blank', rel: 'noopener noreferrer' })),
    p('Repository ID ' + git.repositoryId + ' · ' + git.ref + ' · Imported ' + date(git.importedAt), 'meta'),
    p('Commit ' + git.commit + '\nBlob ' + git.blob, 'meta'));
}

function gitChanges(project, summary, samples = []) {
  const { changes, affected, pin } = summary;
  const example = new Map(samples.map(item => [item.path, item]));
  function line(label, item) {
    return item ? p(label + ' · Line ' + item.line + ' · ' + (item.text ?? '(no line)') + (item.clipped ? '…' : ''), 'meta message') : null;
  }
  return el('div', { class: 'message' },
    p(pin.host + '/' + pin.repository + ' · ' + pin.ref + '\nCommit ' + pin.commit, 'meta'),
    list(changes.map(item => {
      const file = example.get(item.path);
      return [
        el('strong', {}, item.kind[0].toUpperCase() + item.kind.slice(1) + ' · ' + item.path),
        item.reason ? p(item.reason + '. The earlier version stays available.', 'meta') : null,
        item.possibleMoves ? p('Same bytes at a new path. Check whether the rule moved to ' + item.possibleMoves.join(', ') + '.', 'meta') : null,
        file ? [
          p(file.reader.tool + ' v' + file.reader.version + ' · ' + file.size.toLocaleString('en') + ' bytes', 'meta'),
          file.availability === 'original-only' ? p('Original only. No searchable text.', 'status problem') : null,
          file.reader.limitations.length ? list(file.reader.limitations) : null,
          file.previousUnavailable ? p('The earlier reading copy could not be verified.', 'status problem') : null,
          line('First difference before', file.before), line(file.before ? 'After' : 'Sample', file.after),
        ] : null,
        details('File checksums', item.from ? p('Earlier SHA-256 ' + item.from, 'meta') : null,
          item.to ? p('Selected SHA-256 ' + item.to, 'meta') : null),
      ];
    }), 'entries'),
    el('h3', {}, 'Cases to review · ' + affected.length),
    p('This list uses confirmed documents that changed or left the selection. Check new rules for additional cases.', 'meta'),
    affected.length ? [
      list(affected.map(item => [link(runHref(project, item.id), item.title), p(item.paths.join(', '), 'meta')]), 'entries'),
      p(['Use the ', caseLibraryLink(project), ' to rerun a case with its original expectations or research a new design.']),
    ] : null);
}

function gitFilePicker(project, base, listing) {
  const { files, pin, ticket, excluded, missing } = listing;
  const selected = new Set(files.filter(file => file.selected).map(file => file.path));
  const filter = field('Filter paths', 'filter', { type: 'search', autocomplete: 'off' });
  const choices = el('fieldset', { class: 'message' });
  const count = p('', 'meta');
  const result = el('div', { 'aria-live': 'polite' });
  const previous = el('button', { type: 'button', class: 'quiet' }, 'Previous paths');
  const next = el('button', { type: 'button', class: 'quiet' }, 'Next paths');
  const pageSize = 40;
  let start = 0;
  let selectionVersion = 0;
  const refreshCount = () => { count.textContent = selected.size + ' selected across all pages'; };
  function showFiles() {
    const query = $('input', filter).value.trim().toLowerCase();
    const filtered = files.filter(file => file.path.toLowerCase().includes(query));
    const visible = filtered.slice(start, start + pageSize);
    previous.hidden = start === 0;
    next.hidden = start + pageSize >= filtered.length;
    choices.replaceChildren(el('legend', {}, visible.length ?
      'Paths ' + (start + 1) + '–' + (start + visible.length) + ' of ' + filtered.length : 'No matching documents'),
    ...visible.map(file => {
      const option = checkbox(file.path, 'paths', { value: file.path });
      const control = $('input', option);
      control.checked = selected.has(file.path);
      control.addEventListener('change', () => {
        if (control.checked) selected.add(file.path);
        else selected.delete(file.path);
        selectionVersion++;
        result.replaceChildren();
        refreshCount();
      });
      return option;
    }));
    refreshCount();
  }
  filter.addEventListener('input', () => { start = 0; showFiles(); });
  previous.addEventListener('click', () => { start -= pageSize; showFiles(); });
  next.addEventListener('click', () => { start += pageSize; showFiles(); });
  showFiles();
  const excludedList = Object.entries(excluded);
  const choose = form('Preview changes', [filter, choices, el('div', { class: 'context' }, previous, next), count],
    async () => {
      const generation = selectionVersion;
      result.replaceChildren(p('Reading the selected documents at this commit…', 'meta'));
      let preview;
      try {
        preview = await api(base + '/preview', { ticket, paths: [...selected] });
      } catch (error) {
        result.replaceChildren(p(error.message, 'status problem'));
        return;
      }
      if (generation !== selectionVersion) return;
      const confirm = form('Import this version', [
        checkbox('I can retain and reopen these originals and reading copies locally, including after repository access ends.', 'retain', { required: true }),
      ], async fields => {
        const { changed } = await api(base + '/import', { ticket, previewId: preview.previewId, retain: fields.has('retain') });
        feedback(changed ? 'Knowledge version saved. Earlier cases keep their original sources.' : 'The current version already matches.');
        await navigate();
      });
      const heading = el('h3', { tabindex: '-1' }, 'Review this selection');
      result.replaceChildren(heading, gitChanges(project, preview, preview.samples),
        preview.changed ? confirm : p('The selection already matches this knowledge version.', 'status'));
      heading.focus();
      heading.scrollIntoView({ block: 'start' });
    });
  return el('div', {},
    p(pin.host + '/' + pin.repository + ' · ' + pin.ref + ' · ' + pin.commit, 'status message'),
    listing.previousCommit ? p('Previously imported commit ' + listing.previousCommit, 'meta') : null,
    p('The preview and import stay on this commit even if the branch moves. Browse again to check for updates.', 'meta'),
    p('Select all the documents to keep from this repository. Unchecked documents leave the next version only. Local files and other repositories stay in place.', 'meta'),
    excludedList.length ? details('Files skipped before download', list(excludedList.map(([reason, total]) => reason + ' · ' + total))) : null,
    missing.length ? [p('Previously selected paths missing or no longer eligible. Check for renamed files.', 'status problem'), list(missing, 'message')] : null,
    files.length || missing.length ? choose : p('No supported documents found at this commit.', 'status'),
    result);
}

function renderGitPicker(project, current, base) {
  const endpoint = base + '/git';
  const result = el('div', { 'aria-live': 'polite' });
  const latest = project.snapshots.findLast(snapshot => !snapshot.connection);
  const repos = new Map((latest?.sources ?? []).filter(source => source.git)
    .map(({ git }) => [git.provider + '/' + git.repositoryId, git]));
  const provider = knowledgeSelect('Git service', 'provider', { github: 'GitHub.com', gitlab: 'GitLab.com' }, 'github');
  const repository = field('Repository name', 'repository', { required: '', placeholder: 'team/project', autocomplete: 'off', spellcheck: 'false', maxlength: 500 });
  const ref = field('Branch, tag or commit (blank for default branch)', 'ref', { autocomplete: 'off', spellcheck: 'false', maxlength: 255 });
  const grant = project.knowledgeService?.gitPrivate ?
    checkbox('Use the configured read-only grant for this repository', 'privateAccess') : null;
  let generation = 0;
  const reset = () => { generation++; result.replaceChildren(); };
  const browse = form('Browse repository', [
    provider, repository, ref, grant,
    p('Use only approved repositories. Browsing reads file names and revision details. Preview downloads selected files only. Do not enter credentials here.', 'meta'),
    grant ? p('Cases using a private grant stay available for local review. Shareable reports withhold their content.', 'meta') : null,
    current?.connection ? p('Importing switches from WeKnora to your last local documents plus this selection.', 'status') : null,
  ], async fields => {
    const currentGeneration = ++generation;
    result.replaceChildren(p('Reading the repository file list…', 'meta'));
    try {
      const listing = await api(endpoint + '/browse', { provider: fields.get('provider'), repository: fields.get('repository').trim(),
        ref: fields.get('ref').trim(), privateAccess: fields.has('privateAccess'), snapshotId: current?.id ?? null });
      if (currentGeneration === generation) result.replaceChildren(gitFilePicker(project, endpoint, listing));
    } catch (error) {
      if (currentGeneration === generation) result.replaceChildren(p(error.message, 'status problem'));
    }
  });
  browse.addEventListener('input', reset);
  const presets = [...repos.values()].map(git => {
    const button = el('button', { type: 'button', class: 'quiet message' }, 'Refresh ' + git.host + '/' + git.repository);
    button.addEventListener('click', () => {
      reset();
      $('select', provider).value = git.provider;
      $('input', repository).value = git.repository;
      $('input', ref).value = git.ref;
      if (grant) $('input', grant).checked = false;
      $('input', ref).focus();
    });
    return button;
  });
  return [details('Import or refresh from GitHub or GitLab',
    presets.length ? [p('Choose an imported repository to fill in its details, then browse the revision to compare.', 'meta'),
      el('div', { class: 'context' }, presets)] : null, browse, result),
    current?.gitImport ? details('Git changes and cases to review · version ' + current.number, gitChanges(project, current.gitImport)) : null];
}
