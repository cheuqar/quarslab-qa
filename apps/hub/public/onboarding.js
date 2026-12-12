'use strict';

const sessionKey = 'quarslab.qa.session';
const viewUrls = new Set();
let inMemorySession;

function activeSession() {
  try {
    return JSON.parse(sessionStorage.getItem(sessionKey)) || inMemorySession;
  } catch {
    return inMemorySession;
  }
}

function launchSession() {
  return activeSession()?.sessionToken;
}

function rememberSession(receipt) {
  const session = /^[a-f0-9]{64}$/u.test(receipt?.sessionToken) && /^[a-f0-9]{48}$/u.test(receipt?.sessionInstance)
    ? { sessionToken: receipt.sessionToken, sessionInstance: receipt.sessionInstance }
    : undefined;
  inMemorySession = session;
  try {
    if (session) sessionStorage.setItem(sessionKey, JSON.stringify(session));
    else sessionStorage.removeItem(sessionKey);
  } catch {
    // Continue in this tab when the browser blocks web storage.
  }
}

function invalidateViewUrls() {
  for (const url of viewUrls) URL.revokeObjectURL(url);
  viewUrls.clear();
}

const accessChanges = typeof BroadcastChannel === 'function' ? new BroadcastChannel('quarslab-qa-access') : null;
accessChanges?.addEventListener('message', ({ data }) => {
  invalidateViewUrls();
  if (data === 'logout') {
    ++navigation;
    clearTimeout(poll);
    rememberSession();
    caseSelections.clear();
    loginPage();
  } else if (data === 'sources-revoked') {
    caseSelections.clear();
    void navigate();
  }
});
window.addEventListener('pagehide', invalidateViewUrls);
window.addEventListener('pageshow', event => { if (event.persisted) void navigate(); });

async function requestOptions(path) {
  const target = new URL(path, location.origin);
  if (target.origin !== location.origin) throw new Error('QA Hub can open internal resources only from this same site.');
  const session = activeSession();
  if (target.pathname === '/api/login' || target.pathname === '/api/launcher-login' || !session) {
    return { credentials: 'same-origin', headers: {} };
  }
  // Check the process identity anonymously before sending any prior session after port reuse.
  const current = await fetch('/healthz', { credentials: 'omit', redirect: 'error' }).then(response => response.json()).catch(() => ({}));
  if (current.sessionInstance !== session.sessionInstance || activeSession()?.sessionToken !== session.sessionToken) {
    rememberSession();
    throw Object.assign(new Error('Local QA Hub stopped or restarted. Open Start QA again to sign in.'), { status: 401 });
  }
  return { credentials: 'omit', headers: { Authorization: 'Bearer ' + session.sessionToken } };
}

function evidenceTab() {
  // Only links into the same Hub use the opener to copy this tab's origin-scoped session.
  return { target: '_blank', rel: launchSession() ? 'opener' : 'noopener' };
}

async function secureFile(path) {
  const response = await fetch(path, { ...await requestOptions(path), redirect: 'error' });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw Object.assign(new Error(body.error ?? 'The original is currently unavailable.'), { status: response.status });
  }
  return response;
}

function saveFile(path, filename, label) {
  const control = el('button', { type: 'button', class: 'quiet' }, label);
  control.addEventListener('click', async () => {
    control.disabled = true;
    const activeView = navigation;
    try {
      const response = await secureFile(path);
      // Source bytes can be arbitrary. Give them a download-only, non-executable type.
      const bytes = await response.arrayBuffer();
      if (activeView !== navigation) return;
      const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
      viewUrls.add(url);
      const download = el('a', { href: url, download: filename });
      download.click();
      setTimeout(() => { URL.revokeObjectURL(url); viewUrls.delete(url); }, 2000);
    } catch (error) {
      feedback(error.message, true);
    } finally {
      control.disabled = false;
    }
  });
  return control;
}

async function renderEvidenceFile(project, run, id, token) {
  const returnUrl = '#/projects/' + project.id + '/runs/' + run.id;
  const execution = run.execution?.result?.data ?? run.execution?.progress?.browser;
  const artifact = [...(execution?.artifacts ?? []), ...(run.reconciliations ?? []).flatMap(item => item.artifacts ?? [])]
    .find(item => item.id === id);
  if (!artifact || run.integrity?.[id] !== 'verified') throw new Error('The original is missing or failed its integrity check.');
  const path = '/api/projects/' + project.id + '/runs/' + run.id + '/artifacts/' + encodeURIComponent(id);
  const allowedMedia = new Set(['image/png', 'image/jpeg', 'video/webm', 'video/mp4']);
  const response = await secureFile(path);
  let preview;
  let heading = id;
  if (allowedMedia.has(artifact.mime) && response.headers.get('content-type') === artifact.mime) {
    const bytes = await response.blob();
    if (token !== navigation) return;
    const url = URL.createObjectURL(bytes);
    viewUrls.add(url);
    preview = artifact.mime.startsWith('image/') ? el('img', { src: url, class: 'media', alt: 'Action screenshot ' + id }) :
      el('video', { controls: '', src: url, preload: 'metadata', class: 'media' });
  } else {
    const text = artifact.mime === 'application/json' || artifact.mime === 'text/plain';
    if (text) {
      const original = await response.text();
      preview = el('pre', { class: 'message' }, original);
      if (artifact.mime === 'application/json' && execution?.observations?.some(item => item.id === id)) {
        try {
          const fields = observationDetails(JSON.parse(original), true);
          preview = el('div', { class: 'memory' }, fields, details('Original observation data', preview));
          heading = 'Saved page observation';
        } catch {
          // Leave the original readable when an older format cannot be reconstructed.
        }
      }
    } else {
      await response.body?.cancel();
    }
  }
  if (token !== navigation) return;
  view(p(link(returnUrl, 'Back to test results')), title(heading), preview ? el('div', { class: 'evidence-preview' }, preview) : null,
    p(saveFile(path, id, 'Download original evidence')));
}

async function signInFromLauncher() {
  const prefix = '#launcher-login=';
  if (!location.hash.startsWith(prefix)) return;
  const code = location.hash.slice(prefix.length);
  history.replaceState(null, '', location.pathname + location.search);
  try {
    rememberSession(await api('/api/launcher-login', { code }));
  } catch (error) {
    feedback(error.message || 'The sign-in link has expired. Open Start QA again.', true);
  }
}

function renderHome(projects, status) {
  const sample = status.sample;
  const start = form('Create a project', [field('Project name', 'name', { required: '', maxlength: '120' })], async (fields) => {
    const project = await api('/api/projects', { name: fields.get('name') });
    location.hash = '/projects/' + project.id;
  }, !!sample);
  view(title(projects.length ? 'Projects' : 'Get started with QA Hub'),
    projects.length ? section('Continue working', list(projects.map(({ id, name }) => link('#/projects/' + id, name)), 'entries')) :
      p('Research test scope from business documents, create cases and review evidence from each run.', 'onboarding-lead'),
    !modelReady(status) ? p(['You can set up a project, read documents and open saved results without an API key. To run research, design a case or use the browser agent, ', setupModel(), '.'], 'status') : null,
    sample ? section('Try the meal expense exercise', p('Use the included expense policy and local test site to check a threshold, design cases, save a draft and reopen the same record.'),
      form('Create practice project', [
        p(['Test site ', link(sample.origin + '/expenses/new', sample.origin, { target: '_blank', rel: 'noopener noreferrer' })], 'meta'),
        p('This project can read the expense form, list drafts and look up a draft by its ID. Saving a draft requires separate authorization when you run the test.', 'meta'),
        checkbox('I confirm that this local practice site can use synthetic data and the actions described above.', 'confirm', { required: true }),
      ], async (fields) => {
        const project = await api('/api/samples/expenses', { origin: sample.origin, confirm: fields.has('confirm') });
        location.hash = '/projects/' + project.id;
      })) : null,
    section('Use your own test site', p('After creating the project, add the relevant documents and the test URLs you are authorized to use.'), start,
      status.personal && !sample ? p('To try synthetic data first, stop QA Hub and open Start QA Demo.', 'meta') : null));
}

function insertSampleQuestion(project, recent) {
  if (!project.sampleOrigin || recent) return null;
  const use = el('button', { type: 'button', class: 'quiet' }, 'Use the practice question');
  use.addEventListener('click', () => {
    const input = use.form.elements.question;
    input.value = 'When is a business explanation required for a Meal expense of HK$300.00 or HK$300.01? Find the applicable rule and suggest how to reopen a saved draft.';
    input.focus();
  });
  return use;
}

function siteScopeForm(project, base, site) {
  const result = el('div', { class: 'scope-preview', 'aria-live': 'polite' });
  const readApproval = checkbox('I authorize the local browser to open the test page for the connection check.', 'inspect');
  const approve = checkbox('', 'confirm', { required: true });
  const approvalText = el('span', {});
  approve.append(approvalText);
  const preview = el('button', { type: 'button', class: 'quiet' }, 'Inspect page for forms');
  const verifyPreset = el('button', { type: 'button', class: 'quiet' }, 'Sign in and verify selected account');
  const preset = site?.login?.mode === 'preset' ? site.login : null;
  const selectMethod = knowledgeSelect('Test site sign-in', 'signInMethod', {
    none: 'No sign-in', preset: 'Preset account buttons (local practice site)', form: 'Username and password',
  }, preset ? 'preset' : site?.login ? 'form' : 'none');
  const choosePreset = el('select', { name: 'presetChoice', required: '' });
  function showPresetChoices(options = [], selected = '') {
    choosePreset.replaceChildren(el('option', { value: '' }, 'Choose an account button'), ...options.map(({ label, path, visible }) => {
      const value = JSON.stringify([label, path]);
      return el('option', { value, selected: value === selected ? '' : null }, visible === label || !visible ? label : visible);
    }));
  }
  showPresetChoices(preset ? [{ label: preset.button, path: preset.submitPath }] : [],
    preset ? JSON.stringify([preset.button, preset.submitPath]) : '');
  const manualSignIn = el('a', { target: '_blank', rel: 'noopener noreferrer', hidden: '' }, 'Open the sign-in page in a new tab');
  const presetSettings = el('fieldset', {}, el('legend', {}, 'Preset test account'),
    p('Choose a single account on a local practice site. Runs using this account can read the registered pages.', 'meta'),
    field('Preset sign-in page path', 'presetPath', { value: preset?.path ?? '', placeholder: '/sign-in', required: '' }),
    manualSignIn,
    el('label', {}, 'Authorized account button', choosePreset),
    p('Open the sign-in page in a new tab, select this account, and find the name and role shown together after sign-in. Paste that page’s address and copy the two labels exactly.', 'meta'),
    field('Page showing the signed-in account', 'presetIdentity', { value: preset?.identityPath ?? '', placeholder: 'For example, / or a full address', required: '' }),
    field('Name shown after sign-in', 'presetName', { value: preset?.accountValue ?? '', maxlength: '100', required: '' }),
    field('Role shown after sign-in', 'presetRole', { value: preset?.role ?? '', maxlength: '100', required: '' }),
  );
  const urls = (label, name, savedPaths, placeholder) => el('label', {}, label,
    el('textarea', { name, rows: '2', placeholder },
      (savedPaths ?? []).map((path) => site.origin + path).join('\n')));
  const writeField = urls('Authorized form save URLs', 'writePaths', site?.writePaths, 'For example, https://test.example.org/checkout/save');
  const writeOptions = details('Specify form save URLs', p('If QA Hub cannot find the form automatically, ask the site administrator for the full form save URL.', 'meta'), writeField);
  if (site?.writePaths.length) writeOptions.open = true;
  const credentials = protectedSiteSettings(site);
  const folders = urls('Readable folders and their subpages', 'readSubtrees', site?.readSubtrees, 'https://test.example.org/checkout/records');
  const settings = fields => ({
    ...Object.fromEntries(fields),
    ...(typeof protectedSiteInput === 'function' ? protectedSiteInput(fields) : {}),
  });
  const editor = form('Confirm and save site permissions', [
    field('Test start page URL', 'url', { type: 'url', required: '', value: site ? site.origin + site.startPaths[0] : null,
      placeholder: 'https://test.example.org/checkout/new' }),
    details('Add readable pages or resources',
      p('Paste full URLs from the same site, one per line. A folder permission includes pages beneath that folder.', 'meta'),
      urls('Other allowed start pages', 'startPaths', site?.startPaths.slice(1), 'https://test.example.org/checkout'),
      urls('Readable pages or resources', 'readPaths', site?.readPaths.filter(path =>
        !site.startPaths.includes(path) && path !== preset?.identityPath), 'https://test.example.org/style.css'),
      folders),
    selectMethod, presetSettings, credentials,
    readApproval, preview, verifyPreset, result, writeOptions,
    approve,
  ], async fields => {
    await api(base, { ...settings(fields), guided: true, confirm: fields.has('confirm') });
    await navigate();
    feedback('Site permissions updated for this project.');
  });
  editor.classList.add('site-scope');
  const approval = $('input', approve);
  function updateMode() {
    const mode = editor.elements.signInMethod.value;
    const usesPreset = mode === 'preset';
    approvalText.textContent = usesPreset ? 'I confirm the preset account and the read-only site permissions shown above.'
      : 'I confirm that this project may use the read and save permissions listed above.';
    presetSettings.hidden = !usesPreset;
    presetSettings.disabled = !usesPreset;
    credentials.hidden = mode !== 'form';
    credentials.disabled = mode !== 'form';
    verifyPreset.hidden = !usesPreset;
    writeOptions.hidden = usesPreset;
    $('textarea', writeField).disabled = usesPreset;
    folders.hidden = usesPreset;
    $('textarea', folders).disabled = usesPreset;
    preview.textContent = usesPreset ? 'Find preset accounts' : 'Inspect page for forms';
    manualSignIn.hidden = true;
    manualSignIn.removeAttribute('href');
    if (usesPreset) {
      const start = URL.parse(editor.elements.url.value);
      const path = editor.elements.presetPath.value.trim();
      if (start?.hostname === '127.0.0.1' && /^https?:$/u.test(start.protocol) &&
          /^\/[a-z0-9_-][a-z0-9_.~/\-]*$/iu.test(path) && !path.includes('//') &&
          !path.split('/').some(part => part === '.' || part === '..')) {
        manualSignIn.href = start.origin + path;
        manualSignIn.hidden = false;
      }
    }
  }
  updateMode();
  editor.addEventListener('input', event => {
    if (event.target === approval) return;
    approval.checked = false;
    if (['url', 'presetPath'].includes(event.target.name)) showPresetChoices();
    updateMode();
    if (event.target.name !== 'writePaths') result.replaceChildren();
  });
  async function checkPage(verification) {
    if (!editor.elements.url.reportValidity()) return;
    const fields = new FormData(editor);
    if (!fields.has('inspect')) {
      result.replaceChildren(p('Confirm that the browser may read this test page.', 'status problem'));
      return $('input', readApproval).focus();
    }
    const checked = settings(fields);
    const usesPreset = checked.login?.mode === 'preset';
    const inspectPresets = usesPreset && !verification;
    if (usesPreset && !(inspectPresets
      ? editor.elements.presetPath.reportValidity() : [...presetSettings.querySelectorAll('input,select')].every(input => input.reportValidity()))) return;
    preview.disabled = true;
    verifyPreset.disabled = true;
    result.replaceChildren(p(verification ? 'Verifying the selected account in a fresh browser session…'
      : checked.login ? 'Opening the sign-in page in the local browser…' : 'Opening the test page in the local browser…', 'meta'));
    try {
      const detected = await api(base + '/preview', { ...checked, inspectPresets, inspect: true });
      const current = settings(new FormData(editor));
      if (checked.url !== current.url || checked.startPaths !== current.startPaths ||
          checked.readPaths !== current.readPaths || checked.readSubtrees !== current.readSubtrees ||
          !current.inspect || JSON.stringify(checked.login) !== JSON.stringify(current.login)) return;
      const accessible = detected.status === 'reachable';
      result.replaceChildren(p(siteCheckMessage(detected), accessible ? 'status' : 'status problem'));
      if (accessible && inspectPresets) {
        const options = (detected.presets ?? []).map(({ label, url, visible }) => ({ label, path: new URL(url).pathname, visible }));
        showPresetChoices(options, fields.get('presetChoice'));
        result.replaceChildren(p(options.length ? 'Choose the account you are authorized to test.' : 'No supported preset account buttons were found on this page.', 'status'));
        if (options.length) choosePreset.focus();
      } else if (accessible && detected.forms?.length) {
        result.append(p('The page shows these form buttons. Add only the actions you are authorized to use.', 'meta'));
        for (const { label, url } of detected.forms) {
          const add = el('button', { type: 'button', class: 'quiet' }, 'Add save permission');
          add.setAttribute('aria-label', 'Add save permission for ' + label);
          add.addEventListener('click', () => {
            const paths = $('textarea', writeField);
            paths.value = [...new Set([...paths.value.split(/[\n,]/u).map(path => path.trim()).filter(Boolean), url])].join('\n');
            writeOptions.open = true;
            approval.checked = false;
            paths.focus();
          });
          result.append(el('div', { class: 'scope-action' },
            el('div', {}, el('strong', {}, label), p(url, 'meta')), add));
        }
      } else if (accessible && !usesPreset) {
        result.append(p(checked.login
          ? 'Ask the site administrator for the authorized form URL after sign-in and the approved test workspace.'
          : 'No same-site form actions were found. You can save read-only permissions or ask the site administrator for the form settings.', 'meta'));
      }
    } catch (error) {
      result.replaceChildren(p(error.message, 'status problem'));
    } finally {
      preview.disabled = false;
      verifyPreset.disabled = false;
    }
  }
  preview.addEventListener('click', () => checkPage(false));
  verifyPreset.addEventListener('click', () => checkPage(true));
  return editor;
}

function selectWeKnoraDocuments(project, current, base) {
  const connection = current?.connection;
  const service = project.knowledgeService;
  const browser = el('div', { class: 'knowledge-picker' });
  const browse = base + '/knowledge/browse';
  const load = el('button', { type: 'button', class: 'quiet' }, 'Choose a library and documents');
  const body = el('div', {});
  browser.append(load, body);
  load.addEventListener('click', async () => {
    load.disabled = true;
    body.replaceChildren(p('Loading authorized document libraries…', 'meta'));
    try {
      const { bases } = await api(browse);
      if (!bases.length) {
        body.replaceChildren(p('No document libraries are available. Ask the administrator to check the key permissions.', 'status problem'));
        return;
      }
      const picker = knowledgeSelect('Document library', 'kbId', { '': 'Choose a document library',
        ...Object.fromEntries(bases.map(({ id, name, description }) => [id,
          bases.some(other => other.id !== id && other.name === name) ? name + ' · ' + (description ? description + ' · ' : '') + id : name])),
      }, connection?.kbId ?? '');
      const selection = $('select', picker);
      const documents = el('div', {});
      body.replaceChildren(p('Document source ' + service.origin, 'meta'), picker, documents);
      const update = () => {
        const kbId = selection.value;
        const saved = new Map(kbId === connection?.kbId && !current?.revoked ? current.sources.map(source =>
          [source.upstream.documentId, { name: source.title, updatedAt: source.upstream.updatedAt }]) : []);
        documents.replaceChildren();
        if (!kbId) return;
        let page = 1;
        let keyword = '';
        let requestNumber = 0;
        const choices = el('fieldset', {}, el('legend', {}, 'Documents on this page'));
        const chosen = el('div', { 'aria-live': 'polite' });
        const message = el('div', { 'aria-live': 'polite' });
        const previous = el('button', { type: 'button', class: 'quiet' }, 'Previous page');
        const next = el('button', { type: 'button', class: 'quiet' }, 'Next page');
        const save = form('Pin selected document versions', [
          chosen,
          knowledgeSelect('Permissions for reopening saved versions', 'retention', { online: 'Recheck download permission when reopening', retained: 'Allow reopening if the source is offline or deleted' }, connection?.retention ?? 'online'),
          details('Choose a retrieval method', knowledgeSelect('Retrieval method', 'mode', retrievalModes, connection?.mode ?? 'original')),
          checkbox('I authorize QA Hub to store the selected originals and reading copies and reopen them under the selected permissions.', 'retain', { required: true }),
        ], async (fields) => {
          await api(base + '/knowledge', { provider: 'weknora', kbId, documentIds: [...saved.keys()], mode: fields.get('mode'),
            documentVersions: [...saved].map(([id, item]) => ({ id, updatedAt: item.updatedAt })),
            retention: fields.get('retention'), allowRetention: fields.has('retain') });
          await navigate();
          feedback('Selected document versions pinned.');
        });
        const syncChosen = () => {
          chosen.replaceChildren(p('Documents selected: ' + saved.size, 'meta'), saved.size ? list([...saved].map(([id, item]) => {
            const remove = el('button', { type: 'button', class: 'quiet' }, 'Remove');
            remove.setAttribute('aria-label', 'Remove ' + item.name);
            remove.addEventListener('click', () => {
              saved.delete(id);
              const toggle = Array.from(choices.querySelectorAll('input')).find(input => input.value === id);
              if (toggle) toggle.checked = false;
              syncChosen();
            });
            return el('div', { class: 'picker-selection' }, el('span', { title: id }, item.display ?? item.name), remove);
          }), 'entries') : null);
          $('button[type="submit"]', save).disabled = saved.size === 0;
          $('input[name="retain"]', save).checked = false;
        };
        const fetchPage = async (targetPage) => {
          const request = ++requestNumber;
          previous.disabled = next.disabled = true;
          choices.hidden = true;
          message.replaceChildren(p('Loading documents…', 'meta'));
          try {
            const query = new URLSearchParams({ page: targetPage, q: keyword });
            const result = await api(browse + '/' + encodeURIComponent(kbId) + '?' + query);
            if (request !== requestNumber) return;
            page = result.page;
            choices.replaceChildren(el('legend', {}, 'Documents on this page'), ...result.documents.map(({ id, name, folder, updatedAt, status }) => {
              const when = updatedAt && Number.isFinite(Date.parse(updatedAt)) ? date(updatedAt) : '';
              const text = [name, folder, when, uploadStatus(status)].filter(Boolean).join(' · ');
              const toggle = checkbox(text, 'candidate', { value: id });
              toggle.title = 'Document ID ' + id;
              const input = $('input', toggle);
              input.checked = saved.has(id);
              input.addEventListener('change', () => {
                if (input.checked) saved.set(id, { name, updatedAt, display: text });
                else saved.delete(id);
                syncChosen();
              });
              // A version ID is only a fallback to distinguish otherwise identical labels.
              const duplicate = result.documents.some(other => other.id !== id && other.name === name &&
                other.folder === folder && other.updatedAt === updatedAt && other.status === status);
              return duplicate ? el('div', {}, toggle, p(id, 'meta')) : toggle;
            }));
            choices.hidden = !result.documents.length;
            message.replaceChildren(p(result.documents.length ? 'Page ' + page : 'There are no selectable documents on this page.', 'meta'));
            next.disabled = !result.next;
          } catch (error) {
            if (request === requestNumber) message.replaceChildren(p(error.message, 'status problem'));
          } finally {
            if (request === requestNumber) previous.disabled = page <= 1;
          }
        };
        previous.addEventListener('click', () => fetchPage(page - 1));
        next.addEventListener('click', () => fetchPage(page + 1));
        documents.replaceChildren(
          form('Search documents', [field('Search by filename', 'keyword', { maxlength: '160', type: 'search' })], async fields => {
            keyword = fields.get('keyword').trim();
            await fetchPage(1);
          }, true),
          message, choices, el('div', { class: 'picker-pagination' }, previous, next), save);
        syncChosen();
        void fetchPage(1);
      };
      selection.addEventListener('change', update);
      update();
      load.hidden = true;
      selection.focus();
    } catch (error) {
      body.replaceChildren(p(error.message, 'status problem'));
    } finally {
      load.disabled = false;
    }
  });
  return browser;
}
