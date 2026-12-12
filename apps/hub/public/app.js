'use strict';

const $ = (selector, root = document) => root.querySelector(selector);
const main = $('#main');
const rail = $('#rail');
const logout = $('#logout');
const workspace = $('#workspace');
const notice = $('#notice');
let navigation = 0;
let poll;
let noticeTimer;
let lastSnapshot = '';

function content(children) {
  return children.flat(Infinity).filter((value) => value !== undefined && value !== null);
}

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value !== undefined && value !== null) node.setAttribute(key, value);
  }
  node.append(...content(children));
  return node;
}

const view = (...children) => main.replaceChildren(...content(children));
const p = (content, kind) => el('p', { class: kind }, content);
const link = (href, text, props) => el('a', { href, ...props }, text);
const title = (name) => el('h1', {}, name);
const section = (name, ...children) => el('section', {}, el('h2', {}, name), ...children);
const list = (items, kind) => el('ul', { class: kind }, items.map((item) => el('li', {}, item)));
const details = (caption, ...children) => el('details', {}, el('summary', {}, caption), ...children);
const date = (value) => new Date(value).toLocaleString('en', { dateStyle: 'medium', timeStyle: 'short' });

const modelActions = {
  click: 'Click', fill: 'Fill in', select: 'Select option', check: 'Check',
  uncheck: 'Uncheck', press: 'Press key', reopen: 'Reopen original URL',
};

const verdicts = {
  pass: 'Met expectations', fail: 'Difference found', inconclusive: 'Insufficient evidence',
  proceed: 'Ready to run', revise: 'Revision suggested', blocked: 'Blocked',
};

async function api(url, data) {
  const settings = await requestOptions(url);
  const response = await fetch(url, data === undefined ? { ...settings, redirect: 'error' } : {
    ...settings, redirect: 'error', method: 'POST',
    headers: { ...settings.headers, 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  });
  const body = await response.json();
  if (!response.ok) throw Object.assign(new Error(body.error), { status: response.status });
  return body;
}

function feedback(text, error = false) {
  clearTimeout(noticeTimer);
  notice.textContent = text;
  notice.hidden = false;
  notice.className = error ? 'problem' : '';
  noticeTimer = setTimeout(() => { notice.hidden = true; }, error ? 9000 : 4000);
}

function form(label, inputs, submit, quiet = false) {
  const button = el('button', { type: 'submit', class: quiet ? 'quiet' : null }, label);
  const node = el('form', {}, inputs, button);
  node.addEventListener('submit', async (event) => {
    event.preventDefault();
    const fields = new FormData(node);
    button.disabled = true;
    try {
      await submit(fields);
    } catch (error) {
      feedback(error.message, true);
    } finally {
      button.disabled = false;
    }
  });
  return node;
}

function field(label, name, props = {}, tag = 'input') {
  return el('label', {}, label, el(tag, { name, ...props }));
}

function checkbox(label, name, { value = 'yes', required = false } = {}) {
  return el('label', { class: 'check' }, el('input', {
    type: 'checkbox', name, value, required: required ? '' : null,
  }), label);
}

function displaySession(active) {
  rail.hidden = !active;
  logout.hidden = !active;
  workspace.classList.toggle('solo', !active);
}

function loginPage() {
  displaySession(false);
  view(
    title('Sign in to QA Hub'),
    form('Sign in', [
      field('Operator password', 'password', { type: 'password', required: '', autocomplete: 'current-password' }),
    ], async (fields) => {
      rememberSession(await api('/api/login', { password: fields.get('password') }));
      await navigate();
    }),
    p('If you installed the personal edition, open Start QA or Start QA Demo on your computer to sign in automatically.', 'meta login-help'),
  );
}

function projectNav(projects, currentId, modelSettings, modelPage) {
  rail.replaceChildren(...content([el('h2', {}, 'Projects'), el('nav', { 'aria-label': 'Projects' }, projects.map(({ id, name }) =>
    link(`#/projects/${id}`, name, { 'aria-current': id === currentId ? 'page' : null }))),
  currentId || modelPage ? el('nav', { 'aria-label': 'Start new work' }, link('#', 'Create a project')) : null,
  modelSettings ? el('nav', { 'aria-label': 'QA Hub settings' },
    link('#/model', 'Model settings', { 'aria-current': modelPage ? 'page' : null })) : null]));
}

function setupModel(label = 'set up a model') {
  const returnTo = location.hash.startsWith('#/projects/') ? `?return=${encodeURIComponent(location.hash)}` : '';
  return link('#/model' + returnTo, label);
}

function modelDestination(model) {
  return p(`${model.model} · ${model.endpoint}`, 'meta message');
}

function modelAgreement(status, label, name = 'allowModel') {
  return [
    status.modelSettings?.current ? modelDestination(status.modelSettings.current) : null,
    checkbox(label, name, { required: true }),
  ];
}

function modelApproval(status, approved) {
  return { allowModel: approved, modelConsent: status.modelSettings?.current?.id };
}

function modelReady(status) {
  return !status.modelSettings || Boolean(status.modelSettings.current);
}

function modelCredentialForm(label, fields, settings, returnTo) {
  const secret = field(settings.provider === 'opencode-go' ? 'OpenCode Go API key' : 'API key (if required)', 'apiKey', {
    type: 'password', autocomplete: 'off', spellcheck: 'false', maxlength: '4096',
    required: settings.provider === 'opencode-go' ? '' : null,
  });
  return form(label, [...fields, secret,
    checkbox('I have checked the destination. I will confirm what data may be sent each time.', 'approve', { required: true }),
  ], async (values) => {
    $('input', secret).value = '';
    await api('/api/model', { ...Object.fromEntries(values), ...settings, approve: values.has('approve') });
    if (returnTo) location.hash = returnTo;
    else await navigate();
    feedback('Model configured. The connection will be checked when you authorize the first request.');
  });
}

function modelRecovery({ code, httpStatus } = {}) {
  if (code === 'go_access' || [401, 403].includes(httpStatus)) {
    return 'Check that the API key is active and has access to this model. For Go, use a key from the workspace with the subscription.';
  }
  if (code === 'go_limited' || httpStatus === 429) {
    return 'Check your provider allowance. Wait for the limit to reset before you retry.';
  }
  if (code === 'go_billing_unverified') {
    return 'Check Extra Usage and your Go billing receipt before you retry. QA Hub could not verify a zero balance charge.';
  }
  if (code === 'credential_unavailable') return 'Reconnect with an active API key or check the credential set up by your administrator.';
  if (code === 'endpoint_model_mismatch' || code === 'go_model_unverified') {
    return 'Check the model name and destination. The response identified a different or unverified model.';
  }
  if (code === 'endpoint_transport' || code === 'go_transport' || httpStatus >= 500) {
    return 'Check the connection and provider status. Review your provider usage before retrying an interrupted request.';
  }
  return null;
}

function renderModelSettings(settings, returnTo) {
  const current = settings.current;
  const verified = {
    configured: 'Configured · awaiting first successful request',
    'go-subscription': 'A receipt from this session verified the Go subscription and model identity.',
    'http-response': 'A streamed text response completed in this session. Check provider billing for actual charges.',
  };
  view(title('Model settings'),
    returnTo ? p(link(returnTo, 'Back to your work'), 'meta') : null,
    current ? [modelDestination(current), p(verified[current.verification], 'status'),
      current.lastFailure ? p(['Last request failed. ', modelRecovery(current.lastFailure) ??
        'Check the error and receipts in your run before retrying.'], 'status problem') : null,
      settings.editable ? form('Disconnect model', [], async () => {
        await api('/api/model', { provider: 'disabled' });
        await navigate();
        feedback('Model disconnected. You can still open saved results.');
      }, true) : null] : p('No model connected. You can create projects, open documents and reopen saved results. Research and new case work use a connected model.', 'status'),
    current?.mode === 'pinned-cli' ? p('This session uses the OpenCode CLI sign-in configured by the maintainer.', 'meta') : null,
    settings.editable ? [
      p('Credentials entered here stay in local QA Hub memory. Reconnect after restarting.', 'meta'),
      section('OpenCode Go',
        modelDestination(settings.go),
        el('ol', {},
          el('li', {}, 'In ', link('https://opencode.ai/console', 'OpenCode Console', { target: '_blank', rel: 'noopener noreferrer' }),
            ', choose a workspace with a Go subscription.'),
          el('li', {}, 'Check Extra Usage on the Go page. To use only the subscription, turn this setting off so the provider does not charge your balance.'),
          el('li', {}, 'Create an API key in the same workspace and paste it below. QA Hub will ask what data you authorize sending before the first request.')),
        p('Connecting sends no questions or documents. After the first request, check the receipt and your billing.', 'meta'),
        modelCredentialForm('Connect OpenCode Go', [], { provider: 'opencode-go' }, returnTo)),
      details('Connect another Responses API',
        p('QA Hub supports Responses API text streaming. The generic connection was verified with an offline mock endpoint. First check the data retention and pricing terms for your provider.', 'meta'),
        modelCredentialForm('Connect this endpoint', [
          field('Full Responses API URL', 'endpoint', { type: 'url', placeholder: 'https://gateway.example/v1/responses',
            required: '', maxlength: '500', spellcheck: 'false' }),
          field('Model name returned by the endpoint', 'model', { required: '', maxlength: '160', spellcheck: 'false' }),
          p('Enter a credential only if the endpoint requires one.', 'meta'),
        ], { provider: 'http-responses' }, returnTo)),
    ] : p('An administrator manages connections for this installation.', 'meta'),
  );
}

function sourceHref(projectId, snapshotId, documentId, range) {
  const columns = range?.startColumn ? `&from=${range.startColumn}&to=${range.endColumn}` : '';
  const query = range ? `?start=${range.startLine}&end=${range.endLine}${columns}` : '';
  return `#/projects/${projectId}/snapshots/${snapshotId}/sources/${documentId}${query}`;
}

function nativeLocation(location) {
  if (!location) return '';
  if (location.kind === 'pdf-table-row') return `PDF page ${location.page} · Table ${location.table}, row ${location.row}`;
  if (location.kind === 'pdf-confirmed-row') return `PDF page ${location.page} · Operator-confirmed row`;
  if (location.kind === 'pdf-region') return `PDF page ${location.page}`;
  if (location.kind === 'docx-paragraph') return `Word paragraph ${location.paragraph}`;
  if (location.kind === 'docx-row') return `Word table ${location.table}, row ${location.row}`;
  if (location.kind === 'xlsx-cell' || location.kind === 'xlsx-row') {
    return `Excel sheet ${location.sheet} · Row ${location.row}`;
  }
  return location.kind === 'csv-row' ? `CSV record ${location.row}` : '';
}

function citations(projectId, snapshotId, sources, references) {
  return (references ?? []).map((reference) => {
    const source = sources.find((item) => item.id === reference.id);
    if (!source) return p('This source could not be verified.', 'status problem');
    const range = reference.locator ?? source.locator;
    const native = nativeLocation(source.evidence?.locations?.[range.startLine - source.locator.startLine]);
    return el('div', { class: 'context' },
      link(sourceHref(projectId, snapshotId, source.documentId, range),
        `${source.title} · v${source.version} · ${native || `Original lines ${range.startLine}–${range.endLine}`}${columnCaption(range)}`,
        evidenceTab()),
      source.git ? p(`${source.git.repository} · ${source.git.commit.slice(0, 12)}`, 'meta') : null,
      reference.quote ? p(reference.quote, 'meta message') : null);
  });
}

function columnCaption(locator) {
  return locator.startColumn ? ` · columns ${locator.startColumn}–${locator.endColumn}` : '';
}

async function encodedFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('error', () => reject(new Error(`Could not read ${file.name}.`)), { once: true });
    reader.addEventListener('load', () => resolve({ name: file.name, base64: reader.result.split(',')[1] }), { once: true });
    reader.readAsDataURL(file);
  });
}

const retrievalModes = { keyword: 'Keyword', vector: 'Semantic', hybrid: 'Hybrid', original: 'Text search in verified originals' };
const isPdfSource = ({ title }) => /\.pdf$/iu.test(title);

function knowledgeSelect(label, name, options, selected) {
  return el('label', {}, label, el('select', { name, 'aria-label': label }, Object.entries(options).map(([value, text]) =>
    el('option', { value, selected: value === selected ? '' : null }, text))));
}

function renderKnowledgeSettings(project, current, base) {
  const service = project.knowledgeService;
  const connection = current?.connection;
  if (!service?.configured && !connection) return null;
  const records = project.knowledgeUploads ?? [];
  const progress = el('div', { 'aria-live': 'polite' });
  const native = service?.origin ?? connection?.origin;
  const swap = connection && project.snapshots.some((snapshot) => !snapshot.connection) ?
    form('Switch to latest local version', [], async () => {
      await api(`${base}/knowledge`, { provider: 'local' });
      await navigate();
    }, true) : null;
  return details('WeKnora document library',
    native ? p(link(native + '/platform/knowledge-bases' + (connection ? '/' + connection.kbId : ''),
      'Open WeKnora admin and documents', { target: '_blank', rel: 'noopener' })) : null,
    connection ? p(`Current method: ${retrievalModes[connection.mode]} · ${current.revoked ? 'access revoked' : 'documents pinned: ' + current.sources.length}`, 'meta') : null,
    !service?.configured ? p('WeKnora is disconnected. You can reopen saved versions authorized for offline retention.', 'meta') : null,
    service?.configured ? selectWeKnoraDocuments(project, current, base) : null,
    service?.configured ? details('Select document versions by ID', form('Pin knowledge version', [
      field('Authorized document library ID', 'kbId', { value: connection?.kbId, required: '' }),
      el('label', {}, 'Document version IDs to use (one per line)',
        el('textarea', { name: 'documentIds', required: '', rows: '3' },
          connection ? current.sources.map((item) => item.upstream.documentId).join('\n') : '')),
      knowledgeSelect('Retrieval method', 'mode', retrievalModes, connection?.mode ?? 'keyword'),
      knowledgeSelect('Permissions for reopening saved versions', 'retention', { online: 'Recheck download permission when reopening', retained: 'Allow reopening if the source is offline or deleted' }, connection?.retention ?? 'online'),
      checkbox('I authorize QA Hub to store the selected originals and reading copies and reopen them under the selected permissions.', 'retain', { required: true }),
    ], async (fields) => {
      await api(`${base}/knowledge`, { provider: 'weknora', kbId: fields.get('kbId').trim(),
        documentIds: fields.get('documentIds').trim().split(/\s+/u), mode: fields.get('mode'),
        retention: fields.get('retention'), allowRetention: fields.has('retain') });
      feedback('Knowledge version pinned.');
      await navigate();
    })) : null,
    connection && !current.revoked && service?.canUpload ? form('Upload to current document library', [
      field('Original file', 'file', { type: 'file', accept: '.txt,.md,.markdown,.csv,.docx,.xlsx,.pdf', required: '' }),
      field('Tag ID (optional)', 'tagId'),
      records.some((entry) => entry.status === 'rejected') ?
        checkbox('Retry the same file that the service explicitly rejected', 'retryRejected') : null,
      p(`Upload destination: ${connection.origin} · Library ${connection.kbId} · Knowledge version ${current.number}`, 'meta'),
      checkbox('I authorize sending this file to the library above for its configured reading and indexing services.', 'confirm', { required: true }),
    ], async (fields) => {
      const file = fields.get('file');
      if (file.size > 23 * 1024 * 1024) throw new Error('The original must be 23 MB or smaller.');
      const entry = await api(`${base}/knowledge/uploads`, { file: await encodedFile(file),
        snapshotId: current.id, tagId: fields.get('tagId').trim(), confirm: fields.has('confirm'),
        retryRejected: fields.has('retryRejected') });
      feedback(entry.documentId ? 'File sent. After processing finishes, find it by filename to pin the new version.' :
        'No new document ID was returned. Check the WeKnora admin page first.', !entry.documentId);
      await navigate();
    }) : null,
    records.length ? details('Upload history', list(records.map((entry) => form('Check progress', [
      p(`${entry.title} · ${entry.documentId ?? entry.status}`, 'meta'),
    ], async () => {
      const updated = await api(`${base}/knowledge/uploads/${entry.id}`);
      progress.replaceChildren(p(`${updated.title} · ${uploadStatus(updated.status)}${updated.documentId ? ' · ' + updated.documentId : ''}`, 'meta'));
    }, true))), progress) : null,
    swap,
    connection && !current.revoked ? details('Revoke access to the library saved in QA Hub',
      form('Revoke access', [checkbox('I understand that runs using this library and their saved materials will become unavailable in this project.', 'confirm', { required: true })],
        async (fields) => {
          await api(`${base}/knowledge/revoke`, { snapshotId: current.id, confirm: fields.has('confirm') });
          accessChanges?.postMessage('sources-revoked');
          await navigate();
        }, true)) : null);
}

function uploadStatus(status) {
  return {
    completed: 'Processing complete', pending: 'Queued', processing: 'In progress', failed: 'Processing failed',
    rejected: 'Rejected by the service', 'duplicate-at-provider': 'The same file already exists in WeKnora', 'submission-unknown': 'Upload outcome unknown. Check the WeKnora admin page first.',
  }[status] ?? status;
}

function siteOptions(pages) {
  return el('label', {}, 'Test start page', el('select', { name: 'url', required: '' },
    pages.map(({ url }) => el('option', { value: url }, url))));
}

function siteCheckMessage({ status, httpStatus, checkedPage, account }) {
  const login = checkedPage === 'login';
  const page = login ? 'the sign-in page' : 'the start page';
  return {
    reachable: account ? `Signed in as ${account.name} (${account.role}). The browser opened the start page (HTTP ${httpStatus}).`
      : login ? `The browser opened the sign-in page (HTTP ${httpStatus}). The run will check the account and the test page after sign-in.`
      : `The browser opened the start page (HTTP ${httpStatus}).`,
    authentication_failed: 'The browser could not use the selected preset. Check the sign-in page and the account button you selected.',
    account_scope_unverified: 'The identity page did not show the selected account name and role together. Check the exact words and the page URL.',
    site_http_error: `The site responded, but ${page} did not open (HTTP ${httpStatus}). Check the URL or sign-in requirements.`,
    blocked_redirect: `The site redirected ${page}. Check the destination and register a URL that opens directly.`,
    blocked_request: `The browser blocked a request for ${page}. Check the site and allowed paths.`,
    blocked_download: `The request for ${page} returned a file download. Register a page that opens in the browser.`,
    timed_out: 'The site did not respond in time. Check the site and network.',
    tls_error: 'The browser could not verify the TLS connection. Check the certificate and hostname.',
    site_unreachable: 'The browser could not reach the site. Check that the site is running and the browser host can reach its address.',
    policy_mismatch: 'The site permissions configured in QA Hub and in the browser service differ. Check the deployment settings.',
    worker_authorization: 'QA Hub could not authenticate to the browser service. Check the installation settings.',
    worker_unreachable: 'QA Hub could not reach the browser service. Check that the service is running.',
    worker_unconfigured: 'This installation has no browser service configured.',
  }[status] ?? 'The connection check could not complete.';
}

function renderSiteSettings(project) {
  const base = `/api/projects/${project.id}/site`;
  const { editable, site, pages, sample, available } = project.browserSite;
  const result = p('', 'status');
  result.setAttribute('role', 'status');
  result.hidden = true;
  return section('Test site',
    site?.login?.mode === 'preset' ? p(`Preset test account: ${site.login.accountValue} (${site.login.role}). Read-only.`, 'meta') : null,
    editable ? (site ? details('Edit site permissions', siteScopeForm(project, base, site)) : siteScopeForm(project, base, site)) :
      sample ? (available ? p('This project uses the bundled meal expense practice site.', 'meta') :
        p('The practice site is unavailable at its original address. Open it on the original port with Start QA Demo or create a new practice project.', 'status problem')) :
        p('The deployment administrator configures the available test sites.', 'meta'),
    pages.length ? form('Check connection', [siteOptions(pages), p('Open this page using the test browser.', 'meta')],
      async fields => {
        const checked = await api(base + '/check', { url: fields.get('url') });
        result.classList.toggle('problem', checked.status !== 'reachable');
        result.textContent = siteCheckMessage(checked);
        result.hidden = false;
      }, true) : null,
    result,
    editable && site ? form('Remove site settings for this project', [], async () => {
      await api(base, { remove: true });
      feedback('Site settings removed for this project.');
      await navigate();
    }, true) : null,
  );
}

function renderProject(project, status) {
  const base = `/api/projects/${project.id}`;
  const current = project.snapshots.at(-1);
  const knowledgeSection = section('Project knowledge',
      renderKnowledgeSettings(project, current, base),
      form('Import documents', [field('Local knowledge documents', 'files', {
        type: 'file', accept: '.txt,.md,.markdown,.csv,.docx,.xlsx,.pdf', multiple: '', required: '',
      }), p('Supported formats include UTF-8 text, Markdown, CSV, Word, Excel and PDFs with selectable text. Importing new content with the same filename creates a new version.', 'meta')], async (fields) => {
        const files = fields.getAll('files');
        if (files.reduce((sum, file) => sum + file.size, 0) > 23 * 1024 * 1024) {
          throw new Error('The originals must total 23 MB or less.');
        }
        const { changed } = await api(`${base}/sources`, { files: await Promise.all(files.map(encodedFile)) });
        feedback(changed ? 'Documents imported and knowledge version created.' : 'The documents match the current version.');
        await navigate();
      }),
      renderGitPicker(project, current, base),
      current?.sources.length ? list(current.sources.map((source) =>
        link(sourceHref(project.id, current.id, source.id),
          `${source.title} · v${source.version}${gitLabel(source)}${source.readerOutdated ? ' · Update reading copy' :
            source.availability === 'original-only' ? ' · Original download only' : ''}`)), 'entries') :
        p('There are no documents in this project yet.', 'meta'),
      project.snapshots.length > 1 ? details('Earlier knowledge versions', project.snapshots.slice(0, -1).reverse().map((snapshot) =>
        el('div', {}, el('h3', {}, `Knowledge version ${snapshot.number} · ${date(snapshot.createdAt)}`),
          snapshot.gitImport ? details('Git changes and cases to review', gitChanges(project, snapshot.gitImport)) : null,
          list(snapshot.sources.map((source) => link(sourceHref(project.id, snapshot.id, source.id),
            `${source.title} · v${source.version}${gitLabel(source)}`)), 'entries')))) : null,
    );
  const researchSection = section('Research and testing',
      !project.browserSite.pages.length ? p('Design and export tests from your documents before connecting a site. Research and design do not open the test application.', 'meta') : null,
      project.sampleOrigin && current?.sources.length && !project.runs.length ?
        p('Start research and ask when a Meal expense requires a business explanation.') : null,
      current?.sources.length ? form('Start new research', [], async () => {
        const run = await api(`${base}/runs`, {});
        location.hash = `/projects/${project.id}/runs/${run.id}`;
      }) : p('Import a business document to start research.', 'meta'),
      p([caseLibraryLink(project), ' · ', projectMemory.home(project)], 'meta'),
      project.runs.length ? p(reportLink(project), 'meta') : null,
      project.runs.length ? list(project.runs.map((run) => [
        link(`#/projects/${project.id}/runs/${run.id}`, run.question || 'Research not started'),
        el('span', { class: 'badge' }, ` · ${run.verdict ? `Original verdict: ${verdicts[run.verdict]} · Open to verify originals` : run.active ? 'In progress' : date(run.createdAt)}`),
      ]), 'entries') : null);
  view(title(project.name),
    !modelReady(status) ? p(['To send a research question, ', setupModel(), '. You can still open saved documents and results.'], 'status') : null,
    current?.sources.length ? [researchSection, knowledgeSection] : [knowledgeSection, researchSection],
    renderSiteSettings(project));
}

function pdfRowReview(base, project, source, canReview, saved) {
  const review = el('div');
  const route = `${base}?pdfRows`;
  const open = form(canReview ? 'Open original page for row review' : 'Open the cited original page', [
    canReview ? field('Original page', 'page', { type: 'number', min: '1', max: '500', value: saved?.page ?? 1, required: '' }) : null,
  ], async (fields) => {
    const page = canReview ? Number(fields.get('page')) : saved.page;
    review.replaceChildren();
    const { point, png, choices } = await api(`${route}&page=${page}`);
    const url = URL.createObjectURL(new Blob([Uint8Array.from(atob(png), (char) => char.charCodeAt(0))], { type: 'image/png' }));
    const original = new Image();
    original.src = url;
    try {
      await original.decode();
    } finally {
      URL.revokeObjectURL(url);
    }
    const canvas = el('canvas', { width: original.width, height: original.height, role: 'img',
      'aria-label': `Verified original PDF page ${page}` });
    const context = canvas.getContext('2d');
    const scaleX = canvas.width / point.width;
    const scaleY = canvas.height / point.height;
    function draw(row) {
      context.drawImage(original, 0, 0);
      if (!row) return;
      for (const [part, color, dash] of [[row.label, '#167d53', []], [row.value, '#194bb5', [8, 3]]]) {
        const [x0, y0, x1, y1] = part.box;
        context.lineWidth = 3;
        context.strokeStyle = color;
        context.setLineDash(dash);
        context.strokeRect(x0 * scaleX - 3, y0 * scaleY - 3, (x1 - x0) * scaleX + 6, (y1 - y0) * scaleY + 6);
      }
    }
    const chosen = saved?.page === page ? saved : null;
    draw(chosen);
    const originalPage = el('div', { class: 'pdf-row-page', tabindex: '0', 'aria-label': 'Scrollable original page' }, canvas);
    const prior = chosen ? p(`Saved label ${chosen.label.text} · Value ${chosen.value.text}`, 'meta') : null;
    if (!choices.length) {
      review.replaceChildren(...content([prior, originalPage, canReview ? p('No additional supported rows on this page.', 'meta') : null]));
      return;
    }
    const select = el('select', { name: 'row', id: 'pdf-row-choice', required: '' }, el('option', { value: '', selected: '', disabled: '' }, 'Choose a row'),
      choices.map((row) => el('option', { value: row.id }, `${row.label.text} → ${row.value.text}`)));
    const check = checkbox('I checked both highlighted texts and confirmed they belong to the same label and value row on the original.', 'checked',
      { required: true });
    select.addEventListener('change', () => {
      $('input', check).checked = false;
      draw(choices.find((row) => row.id === select.value));
    });
    const rowLabel = el('label', { for: 'pdf-row-choice' }, 'Label and value');
    const save = form('Save confirmed row', [rowLabel, select, originalPage, check], async (row) => {
      const { changed, project: updated, line } = await api(route, { page, rowId: row.get('row'), confirm: row.has('checked') });
      location.hash = sourceHref(project.id, updated.snapshots.at(-1).id, source.id, { startLine: line, endLine: line });
      feedback(changed ? 'Row saved in a new knowledge version. Use this version when starting research.' : 'This row is already saved.');
    });
    review.replaceChildren(...content([prior, save]));
  }, true);
  return details(canReview ? 'Confirm a PDF table row' : 'Review the confirmed PDF row', open, review);
}

function renderSource(project, data, startLine, endLine, from, to) {
  const { source, lines, snapshot, access, limitations, locations, references, canReviewPdfRows } = data;
  const configuredStart = Number(startLine);
  const configuredEnd = Number(endLine);
  const selected = Number.isInteger(configuredStart) && configuredStart > 0 && configuredStart <= lines.length;
  const focusStart = selected ? Math.max(1, configuredStart - 12) : 1;
  const focusEnd = selected ? Math.min(lines.length, Math.max(configuredStart, configuredEnd) + 12) : Math.min(240, lines.length);
  const base = `/api/projects/${project.id}/snapshots/${project.snapshots.find((item) => item.number === snapshot).id}/sources/${source.id}`;
  const chosen = selected ? locations?.[configuredStart - 1] : locations?.find((location) => location?.kind === 'pdf-confirmed-row');
  const saved = chosen?.kind === 'pdf-confirmed-row' ? chosen : null;
  view(
    p(link(`#/projects/${project.id}`, project.name), 'meta'),
    title(source.title),
    p(`Document version ${source.version} · Knowledge version ${snapshot}`, 'meta'),
    gitProvenance(source.git),
    isPdfSource(source) ? p('Compare each excerpt with the visible text and applicable conditions on the original page before using it for an expected result.', 'meta') : null,
    selected && locations?.[configuredStart - 1] ? p(nativeLocation(locations[configuredStart - 1]), 'meta') : null,
    access === 'retained' ? p('The original copy authorized for retention has been verified.', 'meta') : null,
    p(launchSession() ? saveFile(`${base}?download`, source.title.split('/').at(-1), 'Download verified original') : link(`${base}?download`, 'Download verified original')),
    canReviewPdfRows || saved ? pdfRowReview(base, project, source, canReviewPdfRows, saved) : null,
    lines.length ? p(`${locations ? 'Reading copy' : 'Original'} · Lines ${focusStart}–${focusEnd} of ${lines.length}`, 'meta') :
      p('No readable source text is available to quote.', 'status problem'),
    limitations?.length ? list(limitations) : null,
    el('div', { class: 'source' }, lines.slice(focusStart - 1, focusEnd).map((line, index) => {
      const number = focusStart + index;
      const native = locations?.[number - 1];
      const span = number === configuredStart && number === configuredEnd && from > 0 &&
        to >= from && to <= line.length && Number.isSafeInteger(from) && Number.isSafeInteger(to);
      const value = span ? [line.slice(0, from - 1), el('mark', {}, line.slice(from - 1, to)), line.slice(to)] : line || ' ';
      return el('div', { class: selected && number >= configuredStart && number <= configuredEnd ? 'line selected' : 'line' },
        el('span', { class: 'meta', title: native ? JSON.stringify(native) : null }, String(number)), el('code', {}, value));
    })),
    details('Original file integrity', p(`SHA-256 ${source.sha256}`, 'meta'),
      source.upstream ? p(`WeKnora document ID ${source.upstream.documentId}`, 'meta') : null,
      source.reader ? p(`Reader ${source.reader.tool}${source.reader.version ? ' · ' + source.reader.version : ''}`, 'meta') : null),
    references?.length ? details('Runs using this original', list(references.map(({ id, createdAt }) =>
      link(`#/projects/${project.id}/runs/${id}`, date(createdAt))))) : null,
  );
}

function operationError(operation) {
  const result = operation?.result;
  if (!result || result.status === 'ok') return null;
  const recovery = modelRecovery(result.calls?.at(-1)?.error
    ? { code: result.error?.code, httpStatus: result.calls.at(-1).httpStatus } : result.error);
  return el('div', { class: 'status problem' },
    p(result.error?.message ?? verdicts[result.status] ?? 'Work did not complete.'),
    recovery ? p([recovery, ' ', setupModel('Open model settings')]) : null);
}

function searchCoverage(project, run, coverage) {
  if (!coverage) return null;
  const { offset, total, selected, nextOffset, documents } = coverage;
  const issues = documents.filter(item => item.status !== 'searchable').length;
  const range = selected ? `${offset + 1}–${offset + selected} of ${total}` : '0';
  return [
    p(`Search matches · ${range} · ${documents.length} documents checked${issues ? ` · ${issues} with reading or matching limits` : ''}`, 'meta'),
    nextOffset ? p('More matches are available. Check for exceptions and competing rules before confirming the scope.', 'status') : null,
    details('Search coverage and limits',
      p('Matches are candidate passages. Confirm the applicable dates, role and exceptions against the originals. Earlier citations and selected decisions can add further excerpts.', 'meta'),
      documents.map(item => el('div', { class: 'check-detail' },
        link(sourceHref(project.id, run.snapshotId, item.documentId), item.title, evidenceTab()),
        p(`${item.status} · ${item.searchableLines} searchable lines · ${item.excludedLines} excluded · ${item.selected} of ${item.matches} matches on this page`, 'meta'),
        item.reason ? p(item.reason) : null, item.limitations?.length ? list(item.limitations) : null))),
  ];
}

function renderTurn(project, run, turn) {
  const data = turn.result?.data;
  return el('article', { class: 'turn' },
    turn.clarification ? p('Answer to requested details', 'meta') : null,
    turn.retryOf ? p('Retried request', 'meta') : null,
    p(turn.question, 'user message'),
    searchCoverage(project, run, turn.coverage),
    turn.sources.some(isPdfSource) ? p('This turn includes PDF text excerpts that need a visual check against the original pages.', 'status') : null,
    data?.answer ? p(data.answer, 'message') : operationError(turn),
    data?.findings?.length ? details('Research findings and citations', data.findings.map((finding) =>
      el('div', { class: 'check-detail' }, p(finding.statement, 'message'),
        citations(project.id, run.snapshotId, turn.sources, finding.citations)))) : null,
    data?.conflicts?.length ? [el('h3', {}, 'Conflicting sources'), data.conflicts.map((conflict) =>
      el('div', { class: 'check-detail' }, p(conflict.statement, 'message'),
        citations(project.id, run.snapshotId, turn.sources, conflict.citations)))] : null,
    data?.questions?.length ? [el('h3', {}, 'Open questions'), list(data.questions)] : null,
    turn.retainedResearch?.findings?.length || turn.retainedResearch?.conflicts?.length ?
      details('Earlier findings and conflicts carried forward',
        [turn.retainedResearch.findings, turn.retainedResearch.conflicts].flat().map(finding =>
          el('div', { class: 'check-detail' }, p(finding.statement, 'message'),
            citations(project.id, run.snapshotId, turn.sources, finding.citations)))) : null,
    turn.retrieval ? p(`WeKnora · ${retrievalModes[turn.retrieval.mode]} · Candidates: ${turn.retrieval.candidateCount} · Verified excerpts: ${turn.retrieval.accepted}`, 'meta') : null,
    turn.sources.length ? details('Source excerpts used in this turn', list(turn.sources.map((source) =>
      citations(project.id, run.snapshotId, turn.sources, [source])), 'entries')) : null,
  );
}

function renderDesign(project, run, status) {
  const confirmation = run.confirmation;
  const design = run.design?.result?.data;
  const review = run.designReview?.result?.data;
  const boundary = run.caseGroup;
  const documentObservation = design?.testCase?.documentObservation;
  const needsConfirmation = design?.bindingPlan?.status === 'needs_confirmation';
  const canAuthorize = !run.active && !run.authorization && !run.execution && !run.guidanceBlockedReason
    && project.browserSite.pages.length && status.capabilities.browser === 'configured' && modelReady(status) && !needsConfirmation;
  return section('Case design and independent review',
    boundary ? [p('Test value for this case', 'meta'),
      p(`${boundaryLabels[boundary.position]} · ${boundary.field} = ${boundary.value}`, 'message'),
      details('View confirmed research scope', p(confirmation.scope, 'message'))]
      : [p('Confirmed business scope', 'meta'), p(confirmation.scope, 'message')],
    confirmation.decisions?.length ? details('Business decisions used to set the expected results', confirmation.decisions.map((decision) =>
      el('article', {}, p(decision.question), p(decision.answer, 'message'), p(`Applies to ${decision.scope}`, 'meta')))) : null,
    confirmation.clarifications?.length ? details('Saved answers for this scope', confirmation.clarifications.map(({ questions, answer }) =>
      el('article', { class: 'check-detail' }, list(questions), p(answer, 'message')))) : null,
    run.revision?.kind === 'step' ? p('This version changes one step and reuses the original sources, data and expected results. It was sent for a separate independent review.', 'meta') : null,
    run.designReview?.inherited ? p('This case reuses the original expected results and independent design review.', 'meta') : null,
    run.revision && run.revision.kind !== 'clarification' && confirmation.scope === run.revision.scope ?
      [p('Revision instructions', 'meta'), p(run.revision.change, 'message')] : null,
    details('Original sources for this scope',
      citations(project.id, run.snapshotId, confirmation.sources, confirmation.sources)),
    confirmation.checkedPdfExcerpts?.length ?
      p(`PDF excerpts checked by the operator against the original pages: ${confirmation.checkedPdfExcerpts.length}.`, 'meta') : null,
    operationError(run.design),
    design?.caseDataQuestions?.length ? [el('h3', {}, 'Open questions about test data'), list(design.caseDataQuestions)] : null,
    design?.partial ? details('Saved partial design',
      design.sourceKnowledge?.rules.map((rule) => el('article', {},
        p(rule.statement, 'message'),
        citations(project.id, run.snapshotId, confirmation.sources, rule.citations))),
      design.sourceKnowledge?.questions.length ? list(design.sourceKnowledge.questions) : null,
      design.scenario ? [el('h3', {}, design.scenario.title), p(design.scenario.objective, 'message')] : null,
      design.caseData ? [
        el('h3', {}, design.caseData.title),
        list(design.caseData.checks.map((check) => el('div', {}, p(check.expected, 'message'),
          citations(project.id, run.snapshotId, confirmation.sources, check.citations)))),
      ] : null,
    ) : null,
    design?.testCase ? [
      el('h3', {}, design.testCase.title), p(design.scenario.objective, 'message'),
      details('Preconditions, test data and steps',
        documentObservation ? p(`Read the starting document headed “${documentObservation.heading}”.`, 'meta')
          : [el('h4', {}, 'Preconditions'), list(design.testCase.preconditions)],
        el('h4', {}, documentObservation ? 'Fields that identify the document' : 'Test data'), list(design.testCase.testData.map(({ name, value }) => `${name} = ${value}`)),
        el('h4', {}, 'Steps'), el('ol', {}, design.testCase.steps.map((step) => el('li', {}, step.instruction)))),
      el('h3', {}, 'Checks and expected results'),
      design.testCase.checks.map((check) => el('article', { class: 'check-detail' },
        el('h4', {}, check.title), p(check.expected, 'message'),
        check.observation ? p(`Evidence to collect · ${check.observation}`, 'meta message') : null,
        citations(project.id, run.snapshotId, confirmation.sources, check.citations))),
    ] : null,
    operationError(run.designReview),
    review ? [el('h3', {}, review.verdict === 'proceed' && !canAuthorize ? 'Design reviewed' : verdicts[review.verdict]), p(review.summary, 'message'),
      review.findings?.length ? list(review.findings.map(({ issue }) => issue)) : null,
      design?.confirmationDigest && review.reviewDigest ? [
        !run.execution ? p(needsConfirmation ? 'Automation is on hold. The approved save confirmation and same-record lookup are still needed.' :
          documentObservation ? 'The specified document and field labels must still be verified on the approved page.' :
            'The browser will locate the record and controls during authorized execution. No screen or result has been verified by this design.', 'meta') : null,
        details('Design version and checksums', p(`Design SHA-256 ${design.digest}`, 'meta message'),
          p(`Business expectations SHA-256 ${design.businessDigest}`, 'meta message')),
        p('The export contains test data, decisions and quoted source material. Keep this file private.', 'meta'),
        saveFile(`/api/projects/${project.id}/runs/${run.id}/design-export?format=html`, `qa-design-${run.id}.html`, 'Download printable design'),
        ' ', saveFile(`/api/projects/${project.id}/runs/${run.id}/design-export`, `qa-design-${run.id}.json`, 'Export design as JSON'),
      ] : null] : null);
}

function protectedSiteSettings(site) {
  const login = site?.login?.mode === 'preset' ? null : site?.login;
  const recovery = site?.recovery;
  return el('fieldset', {}, el('legend', {}, 'Form sign-in and test workspace (optional)'),
    p('Use a dedicated test account. Ask the site owner for these settings and confirm the account is limited to the specified test workspace. This form saves settings only.', 'meta'),
    field('Sign-in page path', 'loginPath', { value: login?.path ?? '', placeholder: '/sign-in' }),
    field('Sign-in form submission path', 'loginSubmitPath', { value: login?.submitPath ?? '', placeholder: '/sign-in/session' }),
    field('Username field name', 'loginUsernameField', { value: login?.usernameField ?? '', placeholder: 'username' }),
    field('Password field name', 'loginPasswordField', { value: login?.passwordField ?? '', placeholder: 'password' }),
    field('Test workspace label shown after sign-in', 'loginAccountLabel', { value: login?.accountLabel ?? '', placeholder: 'Test workspace' }),
    field('Display name of the authorized test workspace', 'loginAccountValue', { value: login?.accountValue ?? '' }),
    details('Reopen the same record and check interrupted writes',
      p('If the case can create records, configure how to reopen the same record. If the site can search by a test tracking reference, you can also configure a read-only check for interrupted writes.', 'meta'),
      field('Page path for reopening the same record', 'loginLookupPath', { value: login?.lookupPath ?? '', placeholder: '/loans/find' }),
      field('Reference field name for reopening', 'loginLookupParameter', { value: login?.lookupParameter ?? '', placeholder: 'reference' }),
      field('Record reference label shown on the page', 'loginReferenceLabel', { value: login?.referenceLabel ?? '', placeholder: 'Reservation reference' }),
      field('Search page path for checking an interrupted write', 'recoveryPath', { value: recovery?.path ?? '', placeholder: '/loans/reconcile' }),
      field('Tracking reference field name on the create and search forms', 'recoveryParameter', { value: recovery?.parameter ?? '', placeholder: 'requestRef' }),
      field('Tracking reference label on the search and readback pages', 'recoveryCorrelationLabel', { value: recovery?.correlationLabel ?? '' })));
}

function protectedSiteInput(fields) {
  const value = name => String(fields.get(name) ?? '').trim();
  if (value('signInMethod') === 'preset') {
    const [button, submitPath] = JSON.parse(value('presetChoice') || '[]');
    return { login: { mode: 'preset', path: value('presetPath'), button, submitPath, identityPath: value('presetIdentity'),
      accountValue: value('presetName'), role: value('presetRole') } };
  }
  if (value('signInMethod') !== 'form') return {};
  const login = {
    path: value('loginPath'), submitPath: value('loginSubmitPath'), usernameField: value('loginUsernameField'),
    passwordField: value('loginPasswordField'), accountLabel: value('loginAccountLabel'), accountValue: value('loginAccountValue'),
    lookupPath: value('loginLookupPath'), lookupParameter: value('loginLookupParameter'), referenceLabel: value('loginReferenceLabel'),
  };
  const path = value('recoveryPath');
  return { login, ...(path ? { recovery: { path, parameter: value('recoveryParameter'), correlationLabel: value('recoveryCorrelationLabel') } } : {}) };
}

function protectedInputs() {
  return [
    field('Test site username', 'siteUsername', { type: 'text', autocomplete: 'off', maxlength: '512' }),
    field('Test site password', 'sitePassword', { type: 'password', autocomplete: 'off', maxlength: '512' }),
  ];
}

function readProtectedInputs(fields, controls) {
  const credentials = { username: fields.get('siteUsername'), password: fields.get('sitePassword') };
  fields.delete('siteUsername');
  fields.delete('sitePassword');
  for (const input of controls.querySelectorAll('input')) input.value = '';
  return credentials;
}

const executionBlockers = {
  account_scope_unverified: 'The required test workspace could not be verified. Check the site settings and sign-in account.',
  authentication_failed: 'Sign-in did not finish. Check the test account, sign-in page and same-site form settings.',
  sensitive_page: 'Capture stopped because the page might show sign-in details.',
  record_scope_unverified: 'The returned record reference does not match the one authorized for this run.',
  record_lookup_missing: 'The site could not find the page or record for this run’s authorized reference (HTTP 404).',
  write_effect_unknown: 'Check whether this submission was saved and can be reopened using the new reference.',
  browser_interrupted: 'The browser connection dropped before the action result could be verified.',
  hub_interrupted: 'QA Hub stopped before completing this observation.',
  stopped: 'Work stopped before this observation could be verified.',
  observation_unavailable: 'The required observations for this check were unavailable.',
};

function renderAuthorization(base, status, run, project) {
  if (run.design.result.data.bindingPlan?.status === 'needs_confirmation') return null;
  if (!project.browserSite.pages.length) return section('Connect a site when ready',
    p(['You can keep this design without a site. To run it, ', link(`#/projects/${project.id}`, 'open the project'),
      ', set the test site permissions, then reopen this case.']));
  if (!modelReady(status)) return section('Controlled execution', p(['To run this test, ', setupModel(), '.']));
  if (status.capabilities.browser !== 'configured') return section('Controlled execution', p('No test browser is configured.', 'status problem'));
  const { pages } = project.browserSite;
  const selection = siteOptions(pages);
  const documentObservation = run.design.result.data.testCase.documentObservation;
  const purpose = field('Authorized actions and data', 'purpose', { required: '', maxlength: '3000',
    placeholder: documentObservation || run.guidanceReadOnly ? 'For example, read only the selected record' : 'For example, work only on a new draft created during this run' }, 'textarea');
  const actions = $('textarea', purpose);
  const scope = run.confirmation.scope;
  let copyScope;
  if (run.guidanceReadOnly && run.revision && scope && scope.length <= actions.maxLength) {
    copyScope = el('button', { type: 'button', class: 'quiet' }, 'Copy confirmed scope');
    actions.addEventListener('input', () => { copyScope.hidden = Boolean(actions.value); });
    copyScope.addEventListener('click', () => {
      if (actions.value) return;
      actions.value = scope;
      copyScope.hidden = true;
      actions.focus();
    });
  }
  const input = selection.querySelector('select');
  const writeScope = p('', 'meta');
  const enableWrites = checkbox('Allow saving test data within the scope above.', 'allowWrites');
  const writeOption = enableWrites.querySelector('input');
  const loginNote = p('', 'meta');
  const loginControls = el('fieldset', {}, el('legend', {}, 'Sign in to the test site'), loginNote, protectedInputs());
  function showWriteScope() {
    const page = pages.find(page => page.url === input.value);
    const paths = run.guidanceReadOnly ? [] : page.writePaths;
    loginControls.hidden = !page.loginAccount && !page.presetAccount;
    loginNote.textContent = page.presetAccount
      ? `The browser will sign in as ${page.presetAccount.name} (${page.presetAccount.role}) and verify this account before collecting evidence.`
      : page.loginAccount ? `This run allows only the “${page.loginAccount}” test workspace. Credentials are used only to sign in through the local browser.` : '';
    for (const field of loginControls.querySelectorAll('input')) {
      field.value = '';
      field.required = Boolean(page.loginAccount);
      field.disabled = !page.loginAccount;
      field.closest('label').hidden = !page.loginAccount;
    }
    writeScope.textContent = paths.length ? `Allowed form save paths: ${paths.join(', ')}` : 'This start page is read-only.';
    writeOption.disabled = !paths.length;
    if (writeOption.disabled) writeOption.checked = false;
  }
  input.addEventListener('change', () => {
    writeOption.checked = false;
    showWriteScope();
  });
  showWriteScope();
  return section('Controlled execution',
    form('Authorize and run', [
      selection,
      loginControls,
      field('Target version or build number (optional)', 'targetBuild', { maxlength: '120', placeholder: 'For example, beta-12' }),
      purpose, copyScope,
      documentObservation ? p(`Choose the page headed “${documentObservation.heading}”. This case only reads that page.`, 'meta')
        : [el('fieldset', {}, el('legend', {}, 'Allowed browser actions'),
          Object.entries(modelActions).map(([action, label]) => checkbox(label, 'actions', { value: action }))), writeScope, run.guidanceReadOnly ? null : enableWrites],
      run.design.result.data.testCase.sameRecordLookup
        ? checkbox('After saving once, use the reference issued during this run to reopen only the same record.', 'allowSameRecordLookup', { required: true }) : null,
      run.rerun?.mode === 'current' ? checkbox('I have checked the quotes, test data and expected results above.', 'confirmExpectation', { required: true }) : null,
      projectMemory.forExecution(run),
      checkbox('I authorize running this case in the test environment within the scope above.', 'confirm', { required: true }),
      modelAgreement(status, 'I authorize sending the case, selected notes, required test data, site observations and evidence records to this model for execution and review.'),
    ], async (fields) => {
      await api(`${base}/execute`, {
        url: fields.get('url'), purpose: fields.get('purpose'), allowedActions: fields.getAll('actions'),
        targetBuild: fields.get('targetBuild').trim(), confirmExpectation: fields.has('confirmExpectation'),
        allowWrites: fields.has('allowWrites'), confirm: fields.has('confirm'), designDigest: run.design.result.data.digest,
        allowSameRecordLookup: fields.has('allowSameRecordLookup'),
        siteRevision: pages.find(page => page.url === fields.get('url')).siteRevision,
        ...(fields.has('siteUsername') ? { credentials: readProtectedInputs(fields, loginControls) } : {}),
        ...modelApproval(status, fields.has('allowModel')),
      });
      await navigate();
    }),
  );
}

function observationDetails(observation, fullPage = false) {
  if (!Array.isArray(observation.recordFields) || !Array.isArray(observation.controls) || typeof observation.text !== 'string') {
    throw new Error('This original has no observation content that can be displayed.');
  }
  return content([
    el(fullPage ? 'h2' : 'h4', {}, observation.title || 'Page observation'),
    p('Reconstructed from verified browser text and fields.', 'meta'),
    observation.account ? p(`Verified account: ${observation.account.name} (${observation.account.role}).`, 'meta') : null,
    p(observation.url, 'meta'),
    observation.recordFields.length ? el('dl', { class: 'note-fields' }, observation.recordFields.map(({ label, value, section }) =>
      [el('dt', {}, section ? section + ' · ' : '', label), el('dd', { class: 'message' }, value)])) : null,
    fullPage && observation.recordFields.length ? details('Full page text', p(observation.text, 'message')) : p(observation.text, 'message'),
    observation.controls.length ? details('Form controls visible at the time', list(observation.controls.map(control =>
      `${control.name}${control.value !== undefined ? ` · ${control.value}` : ''}${control.checked !== undefined ? ` · ${control.checked ? 'selected' : 'not selected'}` : ''}`))) : null,
  ]);
}

function renderObservationView(href) {
  const display = el('div');
  const button = el('button', { type: 'button', class: 'quiet' }, 'Show verified observation');
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      const observation = await api(href);
      display.replaceChildren(...observationDetails(observation));
    } catch (error) {
      button.disabled = false;
      feedback(error.message, true);
    }
  });
  display.append(button);
  return display;
}

function renderConsole(base, run, project, help) {
  const execution = run.execution.result?.data ?? run.execution.progress?.browser;
  const review = run.executionReview?.result?.data;
  const design = run.design.result.data;
  const recoveries = run.reconciliations ?? [];
  const recovered = recoveries.some(item => item.status === 'record_reopened');
  const sourcePage = project.browserSite.pages.find(page => page.url === run.authorization.url
    && page.siteRevision === run.authorization.sitePolicy?.revision);
  const recoveryCredentials = el('div', {}, protectedInputs());
  for (const input of recoveryCredentials.querySelectorAll('input')) input.required = true;
  const artifacts = [...(execution?.artifacts ?? []), ...recoveries.flatMap(item => item.artifacts ?? [])];
  const byId = new Map(artifacts.map(artifact => [artifact.id, artifact]));
  const integrityIssue = artifacts.some((item) => run.integrity[item.id] !== 'verified');
  function artifactLink(artifact) {
    const href = launchSession() ? `#/projects/${run.projectId}/runs/${run.id}/evidence/${encodeURIComponent(artifact.id)}`
      : `${base}/artifacts/${encodeURIComponent(artifact.id)}`;
    return run.integrity[artifact.id] === 'verified'
      ? link(href, artifact.id, evidenceTab())
      : el('span', { class: 'badge' }, `${artifact.id} · Original missing or failed integrity check`);
  }
  function snapshotLink(id) {
    const artifact = byId.get(id);
    return artifact ? artifactLink(artifact) : `${id} · No readable original`;
  }
  return section('Run Console',
    p(`${run.authorization.url} · ${run.authorization.rationale}`, 'context'),
    p(run.authorization.targetBuild?.provenance === 'operator_declared' ?
      `Target version: ${run.authorization.targetBuild.value} · Tester-reported` : 'No target version was recorded.', 'meta'),
    p(`Authorized actions: ${run.authorization.allowedActions.map((name) => modelActions[name]).join(', ') || 'observe'} · ${run.authorization.allowWrites ? 'Saving allowed' : 'Read-only'}`, 'meta'),
    execution?.terminal === 'effect_unknown' ? null : executionBlockers[execution?.diagnostic]
      ? p(executionBlockers[execution.diagnostic], 'status problem') : operationError(run.execution),
    execution?.terminal === 'effect_unknown' ? el('div', {},
      p(execution.diagnostic === 'hub_interrupted' ? 'QA Hub stopped before the outcome of this submission could be confirmed.'
        : execution.diagnostic === 'stopped' ? 'The submission outcome was still unknown when the run stopped.'
        : 'The original run could not confirm the submission outcome.', 'status problem'),
      recovered ? null : p('Use read-only history or the tracking reference in the original test workspace. Reopen the record only after finding a unique match. If you are unsure, ask the test site administrator to verify it first.', 'message'),
      !recovered && !run.active && run.authorization.sitePolicy?.recovery && sourcePage
        ? form('Check this submission and reopen the record', [
          p(`Search only for this submission in the “${sourcePage.loginAccount}” test workspace.`, 'meta'),
          recoveryCredentials,
          checkbox('I authorize one read-only check in the same test workspace.', 'confirm', { required: true }),
        ], async fields => {
          await api(`${base}/reconcile`, {
            siteRevision: sourcePage.siteRevision, confirm: fields.has('confirm'),
            credentials: readProtectedInputs(fields, recoveryCredentials),
          });
          await navigate();
        }) : null,
      recoveries.map(item => el('article', { class: 'check-detail' }, el('h3', {}, 'Read-only check'),
        p(item.status === 'record_reopened' ? `Found and reopened the same record, ${item.record}. The original verdict remains based on the evidence available at the time.`
          : item.status === 'running' ? 'Checking the submission reference.'
          : 'This read-only search did not confirm the record. Check the transaction history in the original test workspace or ask the site owner to verify it.', 'message'),
        item.evidenceIds?.length ? list(item.evidenceIds.map(snapshotLink), 'entries') : null))) : null,
    execution?.terminal !== 'effect_unknown' && execution?.terminal !== 'complete' && !executionBlockers[execution?.diagnostic]
      && execution?.reason && execution.reason !== run.execution.result?.error?.message ? p(execution.reason, 'message') : null,
    operationError(run.executionReview),
    integrityIssue ? p('Some evidence cannot be verified now. The review shown below is the original saved record.', 'status problem') : null,
    review ? [p(verdicts[review.verdict], 'status' + (review.verdict === 'pass' ? '' : ' problem')), p(review.summary, 'message')] : null,
    execution?.terminal === 'complete' && execution.reason ?
      details('Provisional browser model summary', p(execution.reason, 'message')) : null,
    design.testCase.checks.map((check) => {
      const observed = execution?.checks?.find((item) => item.checkId === check.id);
      const reviewed = review?.checks?.find((item) => item.checkId === check.id);
      const evidence = [...new Set([...(observed?.evidenceIds ?? []), ...(reviewed?.evidenceIds ?? []), ...(observed?.blockedBy?.evidenceIds ?? [])])];
      const verified = reviewed?.evidenceIds?.includes(reviewed.observation?.id)
        && reviewed.evidenceIds.every(id => run.integrity[id] === 'verified');
      let guidance;
      if (help && reviewed?.verdict === 'inconclusive' && !reviewed.observation && !run.authorization.allowWrites
          && execution?.terminal !== 'effect_unknown' && (design.testCase.readTarget || design.testCase.documentObservation)) {
        const open = el('button', { type: 'button', class: 'quiet' }, 'Open Help QA Hub');
        open.addEventListener('click', () => {
          help.open = true;
          $('summary', help).focus();
          help.scrollIntoView({ block: 'start' });
        });
        guidance = [p('The review could not verify this field. Check the saved page, the record and the visible label. Share a clue only if the evidence supports it.'), open];
      }
      return el('article', { class: 'check-detail' },
        el('h3', {}, check.title),
        p(`${check.id} · ${check.stepId}`, 'meta'),
        p('Expected result', 'meta'), p(check.expected, 'message'),
        reviewed ? el('strong', {}, `Independent review · ${verdicts[reviewed.verdict]}`) : null,
        reviewed?.observation?.quote ? [p(verified ? 'Verified evidence excerpt' : 'Saved evidence excerpt', 'meta'), p(reviewed.observation.quote, 'message')] : null,
        observed?.blockedBy ? p(executionBlockers[observed.blockedBy.code] ?? executionBlockers.observation_unavailable, 'message') : null,
        guidance,
        reviewed ? details('Review rationale', p(reviewed.reason, 'message')) : null,
        observed?.observed ? details(observed.status === 'observed' ? 'Provisional browser model observation' : 'Observation unavailable', p(observed.observed, 'message'))
          : p('There is no observation for this check yet.', 'meta'),
        evidence.length ? list(evidence.map(snapshotLink), 'entries') : null,
        citations(run.projectId, run.snapshotId, run.confirmation.sources, check.citations));
    }),
    artifacts.length ? details('Original evidence for this run', list(artifacts.map((artifact) => {
      const source = `${base}/artifacts/${encodeURIComponent(artifact.id)}`;
      const video = !launchSession() && run.integrity[artifact.id] === 'verified' && artifact.mime?.startsWith('video/');
      const viewable = run.authorization.sitePolicy?.login && artifact.mime === 'application/json'
        && run.integrity[artifact.id] === 'verified';
      return [artifactLink(artifact), video ? el('video', { class: 'media', controls: '', preload: 'none', src: source }) : null,
        viewable ? renderObservationView(source) : null];
    }), 'entries')) : null,
    execution?.actions?.length ? details('Browser action log', list(execution.actions.map((entry, index) => {
      const operation = entry.action?.type ?? entry.type;
      const control = entry.control ? ` · ${entry.control}` : '';
      return [p(`${index + 1}. ${modelActions[operation] ?? operation ?? 'Action'}${control} · ${entry.status}`, 'message'),
        entry.beforeEvidenceId ? el('p', { class: 'meta' }, 'Before action ', snapshotLink(entry.beforeEvidenceId)) : null,
        entry.afterEvidenceId ? el('p', { class: 'meta' }, 'After action ', snapshotLink(entry.afterEvidenceId)) : null,
        entry.issuedReference ? el('p', { class: 'meta' }, `Evidence that ${entry.issuedReference.label} was issued `,
          snapshotLink(entry.issuedReference.sourceEvidenceId)) : null,
        entry.message ? p(entry.message, 'meta message') : null];
    }))) : null,
  );
}

function renderUsage(run) {
  const operations = [...run.research.filter((turn) => !turn.inherited), ...(run.priorOperations ?? []),
    run.boundaryDesign, run.design, run.designReview, run.execution, run.executionReview].filter(Boolean)
    .sort((left, right) => (left.startedAt ?? '').localeCompare(right.startedAt ?? ''));
  const stageLabel = {
    research: 'Research', boundaryDesign: 'Threshold case preparation', design: 'Design', designReview: 'Design review', execution: 'Execution', executionReview: 'Results review',
  };
  const operationCalls = (operation) => operation.result?.calls ?? [
    ...(operation.progress?.calls ?? []), ...(operation.progress?.pendingCall ? [operation.progress.pendingCall] : []),
  ];
  const receipts = operations.flatMap(operationCalls);
  const rows = operations.flatMap((operation) => {
    const calls = operationCalls(operation);
    if (calls.length) return calls.map((entry) => {
      const unreported = entry.usageStatus === 'not_sent' ? 'Not sent' : 'Unknown';
      const costLabels = {
        verified_subscription: 'Go subscription usage. The receipt shows no charge to the balance.',
        reported_balance_charge: `Go receipt balance charge: USD ${entry.cost}`,
        not_reported: 'Check provider billing',
      };
      const cost = costLabels[entry.costStatus] ?? unreported;
      return [
        stageLabel[operation.stage], entry.model ?? entry.provider, entry.usage?.inputTokens ?? unreported,
        entry.usage?.outputTokens ?? unreported, entry.usage?.totalTokens ?? unreported, cost, entry.status,
      ];
    });
    return operation.result?.usageUnknown ? [[stageLabel[operation.stage], 'Unknown', 'Unknown', 'Unknown', 'Unknown', 'Unknown', 'Interrupted']] : [];
  });
  return section('Model usage', rows.length ? el('div', { class: 'table-scroll' }, el('table', {},
    el('thead', {}, el('tr', {}, ['Stage', 'Model', 'Input', 'Output', 'Total', 'Billing status', 'Request status'].map((text) => el('th', { scope: 'col' }, text)))),
    el('tbody', {}, rows.map((row) => el('tr', {}, row.map((text) => el('td', {}, String(text ?? 'Unknown')))))))) :
    p('No model usage has been recorded yet.', 'meta'),
    receipts.length ? details('Model request receipts', list(receipts.map((receipt) =>
      p(JSON.stringify(receipt, null, 2), 'meta message')))) : null);
}

function researchControls(project, status, run, pinned, base, recent, latestAnswer) {
  const previousTurnId = recent?.id ?? null;
  const agreements = modelAgreement(status, 'I authorize sending the question, relevant conversation, selected notes, decisions and source excerpts to this model.');
  const questionForm = form(recent ? 'Send follow-up' : 'Research question', [
    field('Business question', 'question', { required: '', maxlength: '5000', placeholder: 'According to the imported documents, when is manager approval required?' }, 'textarea'),
    insertSampleQuestion(project, recent),
    pinned?.connection && pinned.connection.mode !== 'original' ?
      p(`The question will be sent to WeKnora at ${pinned.connection.origin} to search for sources.`, 'meta') : null,
    selectionOfDecisions(run, 'Business decisions to use in this follow-up'),
    projectMemory.picker(run, 'research'),
    agreements,
  ], async (fields) => {
    await api(`${base}/research`, { question: fields.get('question'), previousTurnId, decisionIds: fields.getAll('decisions'), noteRefs: projectMemory.refs(fields),
      ...modelApproval(status, fields.has('allowModel')) });
    await navigate();
  });
  const context = latestAnswer?.result.data;
  const decisions = (latestAnswer?.decisionIds ?? []).map(id => run.decisionOptions?.find(choice => choice.id === id));
  const currentDecisions = decisions.every(decision => decision && !decision.retraction);
  const activeNotes = projectMemory.canReuse(run, latestAnswer);
  const moreForm = recent === latestAnswer && recent?.coverage?.nextOffset && currentDecisions && activeNotes ?
    form('Research more matches', [
      projectMemory.reused(run, recent),
      modelAgreement(status, 'I authorize sending the next page of matches, previous citations, selected notes, decisions and relevant conversation to this model.'),
    ], async fields => {
      await api(`${base}/research`, { previousTurnId, moreFrom: recent.id, ...modelApproval(status, fields.has('allowModel')) });
      await navigate();
    }, true) : null;
  const answerForm = context?.questions?.length && latestAnswer.sources.length && currentDecisions && activeNotes
    ? form('Research with this answer', [
      list(context.questions),
      decisions.length ? p(`The same confirmed business decisions will apply: ${decisions.map(decision => decision.question).join(', ')}.`, 'meta') : null,
      p('QA Hub will reuse verified citations from this conversation. For a new topic or to search again, send a follow-up question.', 'meta'),
      field('Answer requested details', 'question', { id: 'answer-request', required: '', maxlength: '5000' }, 'textarea'),
      projectMemory.reused(run, latestAnswer),
      modelAgreement(status, 'I authorize sending my answers, the cited research, selected notes and business decisions to this model.'),
    ], async (fields) => {
      await api(`${base}/research`, { question: fields.get('question'), previousTurnId, answerToTurnId: latestAnswer.id,
        decisionIds: latestAnswer.decisionIds, noteRefs: projectMemory.repeat(latestAnswer), ...modelApproval(status, fields.has('allowModel')) });
      await navigate();
    }) : null;
  const retryForm = recent?.result && recent.result.status !== 'ok' && projectMemory.canReuse(run, recent)
    ? form('Retry research', [
      p('Retry the saved question or answer after correcting the issue. The earlier attempt and any usage shown in its receipt stay in the conversation.', 'meta'),
      projectMemory.reused(run, recent),
      modelAgreement(status, 'I authorize sending the saved request, its selected notes and supporting research to this model.'),
    ], async (fields) => {
      await api(`${base}/research`, { previousTurnId, retryTurnId: recent.id, ...modelApproval(status, fields.has('allowModel')) });
      await navigate();
    }, true) : null;
  return [!activeNotes || !projectMemory.canReuse(run, recent) ?
    p('Earlier notes are no longer available. Ask a new question using current information.', 'status problem') : null,
    retryForm, moreForm, answerForm,
    retryForm || answerForm ? details('Ask a new follow-up question', questionForm) : questionForm];
}

function repairDesign(project, status, run, base) {
  const withdrawn = run.confirmation?.decisions?.some(decision =>
    !run.decisionOptions?.some(choice => choice.id === decision.id && !choice.retraction));
  if (run.execution || withdrawn) return null;
  const questions = run.designQuestions ?? [];
  const operation = run.designReview ?? run.design ?? run.boundaryDesign;
  if (questions.length && !run.rerun) {
    const notes = run.canClarifyWithNotes === true && !run.caseGroup && !run.boundaryDesign;
    return section('Answer requested details', form('Save answer and generate cases', [
      list(questions),
      p('This creates a new case version with the same confirmed scope, original sources and business decisions.', 'meta'),
      run.answerNeedsContext ? p('Describe the change in your own words. The designer receives your answer and the saved scope. The original review wording stays here to keep notes separate.', 'meta') : null,
      field('Your answer', 'change', { id: 'answer-request', required: '', maxlength: '3000' }, 'textarea'),
      notes ? projectMemory.picker(run, 'clarification') : null,
      modelAgreement(status, notes ? 'I confirm the saved scope and authorize sending my answer, any selected notes and these sources for design and review.'
        : 'I confirm the saved scope and authorize sending my answer and these sources for design and review.', 'confirm'),
    ], async (fields) => {
      const noteRefs = notes ? projectMemory.refs(fields) : [];
      const successor = await api(`${base}/revisions`, { kind: 'clarification', attempt: operation.id ?? operation.startedAt, change: fields.get('change'),
        ...(noteRefs.length ? { noteRefs } : {}),
        confirm: fields.has('confirm'), ...modelApproval(status, fields.has('confirm')),
      });
      location.hash = runHref(project, successor.id);
    }));
  }
  if (!operation?.result || operation.result.status === 'ok' || run.caseIds?.length
      || run.revision && !run.design?.steering || operation.stage === 'design' && (run.caseGroup || questions.length)) return null;
  const label = { design: 'Retry case design', designReview: 'Retry independent review', boundaryDesign: 'Retry threshold cases' };
  return form(label[operation.stage], [
    p('The confirmed scope and sources will be checked again. This step does not open the test site.', 'meta'),
    modelAgreement(status, 'I authorize sending the saved scope, sources, selected notes and required case context to this model.'),
  ], async (fields) => {
    await api(`${base}/retry-authoring`, { stage: operation.stage, attempt: operation.id ?? operation.startedAt,
      ...modelApproval(status, fields.has('allowModel')) });
    await navigate();
  }, true);
}

function renderRun(project, status, run) {
  const base = `/api/projects/${project.id}/runs/${run.id}`;
  const pinned = project.snapshots.find((snapshot) => snapshot.id === run.snapshotId);
  const recent = run.research.at(-1);
  const latestAnswer = run.research.findLast(turn => turn.result?.status === 'ok');
  const complete = latestAnswer?.sources.length ? latestAnswer : null;
  const mayUseModel = modelReady(status);
  const help = projectMemory.help(project, status, run);
  const stageText = {
    research: 'Reading sources and preparing the research response.',
    boundaryDesign: 'Checking the threshold, exceptions and test values for three cases.',
    design: 'Creating the case design.',
    designReview: 'Reviewing the design independently.',
    execution: 'Using the test browser and saving evidence.',
    executionReview: 'Reviewing execution results independently.',
    reconciliation: 'Checking this submission in read-only mode.',
  };
  view(
    p(link(`#/projects/${project.id}`, project.name), 'meta'),
    title(run.design?.result?.data?.testCase?.title ?? (run.caseGroup ? `${boundaryLabels[run.caseGroup.position]} · ${run.caseGroup.value}` :
      run.revision ? 'Revised test run' : recent ? 'Research and test run' : 'New research')),
    p([caseLibraryLink(project), ' · ', projectMemory.home(project, run), run.caseGroup ? [' · ', link(runHref(project, run.caseGroup.studyRunId), 'Back to research and the three-case comparison')] : null], 'meta'),
    run.rerun ? p([link(rerunHref(project, run.rerun.groupId), 'Back to selected case reruns'), ' · ',
      link(runHref(project, run.rerun.parentRunId), 'Original case'), ' · ', link(comparisonHref(project, run.id), 'Compare results')], 'meta') : null,
    run.design?.result?.data?.testCase || run.caseGroup ? p(reportLink(project, run.id), 'meta') : null,
    run.previousStudyId ? p(link(runHref(project, run.previousStudyId), 'Original research and confirmed threshold'), 'meta') : null,
    run.revision ? p(link(`#/projects/${project.id}/runs/${run.revision.parentRunId}`, 'Open original design and review'), 'meta') : null,
    p(`Knowledge version ${pinned?.number ?? 'unverified'} · ${date(run.createdAt)}`, 'meta'),
    run.rerun?.mode === 'current' && run.rerun.measurement ?
      p(`Fixed test value: ${run.rerun.measurement.field} = ${run.rerun.measurement.value}`, 'message') : null,
    Object.values(run.sourceIntegrity ?? {}).some((value) => value === 'missing' || value === 'mismatch') ?
      p('An original source or reading copy is missing or has a checksum mismatch. Some historical citations for this run cannot be verified right now.', 'status problem') : null,
    Object.values(run.sourceIntegrity ?? {}).includes('outdated') ?
      p('This run includes an older reading copy. Import or select the original again before starting new work.', 'status problem') : null,
    !mayUseModel && !run.active && !run.execution ? p(['To continue research, design or execution, ', setupModel(), '.'], 'meta') : null,
    run.active ? el('div', {}, p(stageText[run.active] ?? 'Work in progress.', 'status'),
      form('Request stop', [], async () => {
        await api(`${base}/stop`, {});
        feedback('Stop requested. Wait for the current action result.');
      }, true)) : null,
    projectMemory.impact(project, run),
    help,
    !run.revision && !run.caseGroup ? section('Research conversation', run.research.map((turn) => renderTurn(project, run, turn)),
      mayUseModel && !run.active && !run.confirmation ? researchControls(project, status, run, pinned, base, recent, latestAnswer) : null) : null,
    complete || run.decisionOptions?.length ? decisionNotes(project, run, complete) : null,
    mayUseModel && !run.active && !run.confirmation && complete ? section('Confirm test scope',
      recent !== complete ? p('The latest request did not complete. Retry it above, or explicitly confirm a scope using the last completed response.', 'status') : null,
      form('Confirm and generate cases', [
        project.browserSite.site?.login ? el('label', {}, 'Design basis', el('select', { name: 'designMode' },
          el('option', { value: 'requirements' }, 'Business requirements only'),
          el('option', { value: 'registered' }, 'Read a registered starting document with known labels and sign-in'))) : null,
        field('Scope to verify', 'scope', { required: '', maxlength: '5000', placeholder: 'Describe the conditions, test data and basis for the expected results.' }, 'textarea'),
        !run.rerun ? el('label', {}, 'Case coverage', el('select', { name: 'coverage' },
          el('option', { value: 'single' }, 'One case'),
          el('option', { value: 'boundary' }, 'Three threshold cases (below, at and above)'))) : null,
        selectionOfDecisions(run, 'Business decisions to use in the design'),
        !run.rerun ? projectMemory.picker(run, 'design') : null,
        el('fieldset', {}, el('legend', {}, 'Select sources that support this scope'),
          complete.sources.map((source) => el('div', { class: 'check-detail' },
            checkbox(`${source.title} · v${source.version} · lines ${source.locator.startLine}–${source.locator.endLine}${columnCaption(source.locator)}`,
              'sources', { value: source.id }),
            p(source.text, 'meta message'),
            isPdfSource(source) ? [
              p(link(sourceHref(project.id, run.snapshotId, source.documentId, source.locator), 'Open PDF location and download original',
                evidenceTab()), 'meta'),
              checkbox('I checked the visible text and applicable conditions on the original PDF page', 'checkedPdfSources', { value: source.id }),
            ] : null))),
        modelAgreement(status, 'I confirm the business scope and authorize sending the relevant conversation, sources and design to this model. Any selected notes will go to the independent reviewer.', 'confirm'),
      ], async (fields) => {
        await api(`${base}/design`, {
          turnId: complete.id, previousTurnId: recent.id, sourceIds: fields.getAll('sources'), scope: fields.get('scope'), confirm: fields.has('confirm'),
          checkedPdfSourceIds: fields.getAll('checkedPdfSources'),
          designMode: fields.get('designMode') ?? 'requirements',
          decisionIds: fields.getAll('decisions'), coverage: fields.get('coverage') ?? 'single', noteRefs: projectMemory.refs(fields),
          ...modelApproval(status, fields.has('confirm')),
        });
        await navigate();
      })) : null,
    run.boundaryDesign ? boundaryStudy(project, run) : run.confirmation ? renderDesign(project, run, status) : null,
    run.guidanceBlockedReason && !run.execution ? p(run.guidanceBlockedReason, 'status problem') : null,
    mayUseModel && !run.active && run.confirmation && (!run.guidanceBlockedReason || run.canClarifyWithNotes)
      ? repairDesign(project, status, run, base) : null,
    mayUseModel && !run.active && run.design?.result && !run.rerun ?
      section('Revise case',
        reviseOneStep(project, status, run, base),
        details('Change expected results or scope', form('Redesign and review independently', [
          el('label', {}, 'Revised business scope', el('textarea', {
            name: 'scope', required: '', maxlength: '5000',
          }, run.revision?.scope ?? run.confirmation.scope)),
          field('What should change and why', 'change', { required: '', maxlength: '3000' }, 'textarea'),
          modelAgreement(status, 'I authorize sending the revised scope, original sources and previous test data to this model for design and review.', 'confirm'),
        ], async (fields) => {
          const successor = await api(`${base}/revisions`, {
            kind: 'expectation', scope: fields.get('scope'), change: fields.get('change'), confirm: fields.has('confirm'),
            ...modelApproval(status, fields.has('confirm')),
          });
          location.hash = `/projects/${project.id}/runs/${successor.id}`;
        }))) : null,
    run.confirmation?.decisions?.some((decision) => run.decisionOptions?.find(({ id }) => id === decision.id)?.retraction) ?
      p('This design used a withdrawn business decision. Research the applicable rules again before starting new work.', 'status problem') : null,
    !run.active && !run.execution && !run.guidanceBlockedReason && run.designReview?.result?.data?.verdict === 'proceed'
      && !run.confirmation?.decisions?.some((decision) => run.decisionOptions?.find(({ id }) => id === decision.id)?.retraction) ?
      renderAuthorization(base, status, run, project) : null,
    run.execution ? renderConsole(base, run, project, help) : null,
    renderUsage(run),
  );
  projectMemory.designMode(main);
}

async function navigate({ polling = false } = {}) {
  clearTimeout(poll);
  if (!polling) invalidateViewUrls();
  const token = ++navigation;
  const [path, query] = location.hash.slice(1).split('?');
  const [, group, projectId, page, recordId, sourcePart, documentId] = path.split('/');
  try {
    const [status, { projects }] = await Promise.all([api('/api/status'), api('/api/projects')]);
    if (token !== navigation) return;
    displaySession(true);
    if (!polling) projectNav(projects, projectId, status.modelSettings, group === 'model');
    if (group === 'model' && status.modelSettings) {
      const back = new URLSearchParams(query).get('return');
      renderModelSettings(status.modelSettings, back?.startsWith('#/projects/') ? back : null);
      main.focus();
      return;
    }
    if (group !== 'projects' || !projectId) {
      renderHome(projects, status);
      if (!polling) main.focus();
      return;
    }
    const base = `/api/projects/${projectId}`;
    const project = await api(base);
    if (token !== navigation) return;
    if (page === 'runs' && recordId) {
      if (sourcePart === 'comparison' && !documentId) {
        const comparison = await api(`${base}/runs/${recordId}/comparison`);
        if (token !== navigation) return;
        renderRerunComparison(project, comparison);
        main.focus();
        return;
      }
      const run = await api(`${base}/runs/${recordId}`);
      if (token !== navigation) return;
      if (sourcePart === 'evidence' && documentId) {
        await renderEvidenceFile(project, run, decodeURIComponent(documentId), token);
        if (token === navigation) main.focus();
        return;
      }
      const snapshot = JSON.stringify(run);
      if (!polling || snapshot !== lastSnapshot) renderRun(project, status, run);
      lastSnapshot = snapshot;
      if (run.active || run.caseFamily?.some(({ active }) => active)) poll = setTimeout(() => navigate({ polling: true }), 2000);
    } else if (page === 'memory') {
      projectMemory.render(project, recordId, new URLSearchParams(query).get('from'));
    } else if (page === 'report') {
      const options = await api(`${base}/reports/options`);
      if (token !== navigation) return;
      renderReport(project, options, query);
    } else if (page === 'cases') {
      const search = new URLSearchParams(query).get('q') ?? '';
      const { cases, reruns } = await api(`${base}/cases?q=${encodeURIComponent(search)}`);
      if (token !== navigation) return;
      renderCaseLibrary(project, cases, search, reruns);
    } else if (page === 'reruns' && recordId) {
      const group = await api(`${base}/reruns/${recordId}`);
      if (token !== navigation) return;
      const snapshot = JSON.stringify(group);
      if (!polling || snapshot !== lastSnapshot) renderRerunGroup(project, group);
      lastSnapshot = snapshot;
      if (group.items.some(item => item.state === 'active')) poll = setTimeout(() => navigate({ polling: true }), 2000);
    } else if (page === 'snapshots' && sourcePart === 'sources' && documentId) {
      const data = await api(`${base}/snapshots/${recordId}/sources/${documentId}`);
      if (token !== navigation) return;
      const params = new URLSearchParams(query);
      renderSource(project, data, params.get('start'), params.get('end'), Number(params.get('from')), Number(params.get('to')));
    } else {
      renderProject(project, status);
    }
    if (!polling) main.focus();
  } catch (error) {
    if (token !== navigation) return;
    if (error.status === 401) { rememberSession(); caseSelections.clear(); loginPage(); }
    else view(title('Unable to open'), p(error.message, 'status problem'), link('#', 'Back to projects'));
  }
}

logout.addEventListener('click', async () => {
  try {
    await api('/api/logout', {});
    rememberSession();
    caseSelections.clear();
    accessChanges?.postMessage('logout');
    await navigate();
  } catch (error) {
    feedback(error.message, true);
  }
});
$('.skip').addEventListener('click', (event) => { event.preventDefault(); main.focus(); });
window.addEventListener('hashchange', () => {
  notice.hidden = true;
  navigate();
});
signInFromLauncher().then(() => navigate());
