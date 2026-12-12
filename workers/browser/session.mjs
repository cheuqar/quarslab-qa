import { randomUUID, createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { actionTypes, allowsRequest, canUseRecordReference, safeUrl } from './policy.mjs';
import { selectPresetForm } from './site-preview.mjs';

const actionTimeout = 45_000;
const requestTimeout = 90_000;
const controlSelector = 'a[href],button,input:not([type=file]):not([type=hidden]),select,textarea';
const interactiveSelector = controlSelector + ',[role="button"],[role="tab"],[role="menuitem"],[role="option"],[role="switch"],[role="link"]';
const keys = new Set(['Enter', 'Escape', 'Space', 'Tab']);
const secretSelector = 'form:has(input[type=password]),input[type=password],[autocomplete~="username" i],[autocomplete~="one-time-code" i],[autocomplete~="current-password" i],[autocomplete~="new-password" i]';

// Runs inside the page. Keep binding details (URLs, form names and position)
// in the worker only. The evidence describes what a tester could actually see.
function inspectVisible(node) {
  const visible = item => item instanceof HTMLElement &&
    item.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
    !item.closest('[aria-hidden="true"],[hidden],[inert]');
  const text = item => item.innerText.trim().replace(/\s+/gu, ' ');
  const heading = 'h1,h2,h3,h4,h5,h6,[role="heading"]';
  function sectionOf(item) {
    const group = item.closest('section,article,fieldset,dialog,[role="region"],[role="group"],[role="dialog"],[role="alertdialog"]');
    if (!group) return;
    const labeled = group.getAttribute('aria-labelledby')?.split(/\s+/u).map(id => document.getElementById(id)).filter(visible);
    if (labeled?.length) return labeled.map(text).join(' ');
    const title = [...group.children].find(child => child.matches(heading + ',legend') && visible(child));
    return title ? text(title) : group.getAttribute('aria-label')?.trim();
  }
  function fieldsOf(root, withSection = false) {
    return [...root.querySelectorAll('dl dt,tr th[scope="row"]')].flatMap(label => {
      const value = label.nextElementSibling;
      const expectedTag = label.tagName === 'DT' ? 'DD' : 'TD';
      if (value?.tagName !== expectedTag || value.nextElementSibling?.tagName === expectedTag
          || label.previousElementSibling?.tagName === label.tagName || !visible(label) || !visible(value)
          || !text(label) || value.querySelector('input,select,textarea,button')) return [];
      const section = withSection && sectionOf(label);
      return [{ label: text(label), value: value.innerText, ...(section ? { section } : {}) }];
    });
  }
  if (!node) {
    const headings = [...document.querySelectorAll(heading)].filter(visible);
    return {
      recordFields: fieldsOf(document, true), headings: headings.map(text).filter(Boolean),
      topHeadings: headings.filter(item => item.matches('h1,[role="heading"][aria-level="1"]')).map(text).filter(Boolean),
    };
  }

  // Bind only an unambiguous, aligned header row. Never flatten all rows
  // into the record's own fields or infer keys from screen coordinates.
  function rowFieldsOf(row) {
    const gridSelector = 'table,[role="table"],[role="grid"],[role="treegrid"]';
    const grid = row.closest(gridSelector);
    if (!grid) return fieldsOf(row);
    const headers = [...grid.querySelectorAll('tr,[role="row"]')].filter(item =>
      item.closest(gridSelector) === grid && visible(item) &&
      [...item.children].some(child => child.matches('th:not([scope="row"]),[role="columnheader"]')));
    if (headers.length !== 1 || headers[0] === row) return [];
    const labels = [...headers[0].children];
    const cells = [...row.children];
    if (labels.length !== cells.length || [...labels, ...cells].some(cell =>
      ['colspan','rowspan','aria-colspan','aria-rowspan','aria-colindex'].some(key => cell.hasAttribute(key)))) return [];
    return labels.flatMap((label, index) => {
      const cell = cells[index];
      if (!label.matches('th,[role="columnheader"]') || !cell.matches('td,th,[role="cell"],[role="gridcell"],[role="rowheader"]')
          || cell.contains(node) || !visible(label) || !visible(cell) || !text(label) || !text(cell)
          || cell.querySelector('input,select,textarea,button,[role="button"],table,[role="grid"]')) return [];
      return [{ label: text(label), value: text(cell) }];
    });
  }
  if (!visible(node) || node.matches(':disabled') || node.closest('[aria-disabled="true"]')) return null;

  if (!node.isConnected) return null;
  if (node instanceof HTMLInputElement && ['file', 'hidden', 'image', 'reset'].includes(node.type)) return null;
  if (node instanceof HTMLButtonElement && node.type === 'reset') return null;
  if (node.closest('input[type="file"],input[type="hidden"],[contenteditable="true"]')) return null;
  const modal = document.querySelector('dialog:modal');
  if (modal && !modal.contains(node)) return null;
  const ariaName = (node.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean)
    .map(id => document.getElementById(id)?.innerText ?? '').join(' ').trim();
  const label = Array.from(node.labels ?? [], item => item.innerText).join(' ').trim();
  const name = (ariaName || node.getAttribute('aria-label') || label || node.innerText ||
    (node instanceof HTMLInputElement && ['button', 'submit'].includes(node.type) ? node.value : '') ||
    node.getAttribute('title') || node.getAttribute('placeholder') || '').trim();
  if (!name) return null;
  const tag = node.tagName.toLowerCase();
  const inputType = tag === 'input' ? node.type : '';
  const privateField = item => item?.matches('input[type="password"]') ||
    /(?:^|\s)(?:username|one-time-code|current-password|new-password)(?:$|\s)/i.test(item?.getAttribute('autocomplete') || '');
  const form = node.form ?? node.closest('form');
  const sensitive = privateField(node) || Boolean(form && Array.from(form.elements).some(privateField));
  const nativeRole = tag === 'a' ? 'link' : tag === 'input' ? inputType : tag;
  const widget = node.getAttribute('role');
  const role = ['button','tab','menuitem','option','switch','link'].includes(widget)
    && !['input','textarea','select'].includes(tag) && !(node instanceof HTMLAnchorElement) ? widget : nativeRole;
  const control = { role, name, sensitive };
  for (const state of ['expanded', 'pressed', 'selected', 'checked']) {
    const value = node.getAttribute('aria-' + state);
    if (value === 'true' || value === 'false') control[state] = value === 'true';
  }
  if (sensitive) return { control, binding: [] };
  if (tag === 'select') {
    control.options = Array.from(node.options, option => ({ name: option.label, disabled: option.disabled }));
    control.value = node.selectedOptions[0]?.label ?? '';
  } else if (inputType === 'checkbox' || inputType === 'radio') {
    control.checked = node.checked;
  } else if (!sensitive && (tag === 'textarea' || tag === 'input') && 'value' in node) {
    control.value = node.value;
  }
  if (!sensitive && ['text', 'search'].includes(inputType) && !node.readOnly && form?.method === 'get'
      && (!form.target || form.target === '_self') && node.name
      && Array.from(form.elements).filter(element => element.name === node.name).length === 1) {
    const action = new URL(form.action);
    if (!action.search && !action.hash && !action.username && !action.password) {
      control.lookup = { action: action.href, parameter: node.name };
    }
  }

  const section = sectionOf(node);
  const row = node.closest('tr,[role="row"],li,[role="listitem"]');
  if (section) control.section = section;
  if (row) control.rowFields = rowFieldsOf(row);
  const binding = [document.URL, node.href, node.target, node.name, node.formAction, node.formMethod, node.formTarget,
    form?.action, form?.method, form?.target, row && text(row)];
  return { control, binding };
}

function visiblePresetIdentity({ accountValue, role }) {
  const normalize = text => text.trim().replace(/\s+/gu, ' ');
  const visible = node => node instanceof HTMLElement &&
    !node.closest('form, button, a, [role="button"], [hidden], [aria-hidden="true"], [inert]') &&
    node.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  const matches = [...document.body.querySelectorAll('*')].flatMap(name => {
    if (normalize(name.textContent) !== accountValue || !visible(name) || normalize(name.innerText) !== accountValue) return [];
    return [...name.parentElement.children].filter(item =>
      normalize(item.textContent) === role && visible(item) && normalize(item.innerText) === role)
      .map(item => ({ name: normalize(name.innerText), role: normalize(item.innerText) }));
  });
  return matches.length === 1 ? matches[0] : null;
}

function videoConvert(source, destination) {
  return new Promise((resolve, reject) => {
    const process = spawn('ffmpeg', [
      '-v', 'error', '-y', '-i', source, '-an', '-c:v', 'libx264',
      '-pix_fmt', 'yuv420p', '-movflags', '+faststart', destination,
    ], { stdio: ['ignore', 'ignore', 'ignore'] });
    process.once('error', reject);
    process.once('exit', code => code === 0 ? resolve() : reject(new Error('MP4 conversion failed')));
  });
}

export class BrowserSession {
  constructor({ browser, target, runId, directory, allowedActions, allowWrites, allowSameRecordLookup, recordVideo, credentials, claimWrite, recoverySession, inspectPresets }) {
    this.browser = browser;
    this.startUrl = target.url.href;
    this.policy = target.policy;
    this.runId = runId;
    this.directory = directory;
    this.allowedActions = new Set(allowedActions ?? actionTypes);
    this.allowWrites = allowWrites === true;
    this.allowSameRecordLookup = allowSameRecordLookup === true;
    this.singleWriteDispatched = false;
    this.lookupUsed = false;
    this.lookupPending = null;
    this.login = target.policy.login;
    this.preset = this.login?.mode === 'preset';
    this.inspectPresets = inspectPresets;
    this.credentials = credentials;
    this.sessionSecrets = new Set(Object.values(credentials ?? {}));
    this.claimWrite = claimWrite;
    this.eventId = recoverySession ? 'reconciliation-events-' + randomUUID() : 'execution-events';
    this.recordVideo = recordVideo && !this.login;
    this.events = [];
    this.artifacts = [];
    this.controls = new Map();
    this.queue = Promise.resolve();
    this.videos = [];
    this.action = null;
    this.unknownWrite = false;
    this.lastAccess = Date.now();
  }

  async artifact(id, filename, mime, bytes) {
    await writeFile(join(this.directory, filename), bytes, { mode: 0o600, flag: 'wx' });
    const artifact = {
      id, filename, path: `browser/${filename}`, mime, bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    };
    this.artifacts.push(artifact);
    return artifact;
  }

  async log(event) {
    const entry = { sequence: this.events.length + 1, at: new Date().toISOString(), ...event };
    await appendFile(join(this.directory, 'event-journal.jsonl'), JSON.stringify(entry) + '\n', { mode: 0o600 });
    this.events.push(entry);
    return entry;
  }

  serial(operation) {
    this.lastAccess = Date.now();
    const task = this.queue.then(operation);
    this.queue = task.catch(() => {});
    return task;
  }

  async start({ timeout = requestTimeout, probe = false } = {}) {
    await mkdir(this.directory, { mode: 0o700 });
    await this.log({ kind: 'open', runId: this.runId, url: this.startUrl, allowWrites: this.allowWrites,
      ...(this.allowSameRecordLookup ? { allowSameRecordLookup: true } : {}) });
    this.context = await this.browser.newContext({
      acceptDownloads: false,
      javaScriptEnabled: !this.login && !this.inspectPresets,
      serviceWorkers: 'block',
      viewport: { width: 1280, height: 800 },
      // General project sessions avoid recording secrets in a continuous stream.
      ...(this.recordVideo ? { recordVideo: { dir: this.directory, size: { width: 1280, height: 800 } } } : {}),
    });
    this.context.setDefaultTimeout(actionTimeout);
    this.context.setDefaultNavigationTimeout(requestTimeout);
    await this.context.routeWebSocket('**/*', socket => socket.close({ code: 1008, reason: 'WebSockets are outside the browser execution profile' }));
    await this.context.route('**/*', async route => {
      const request = route.request();
      const method = request.method();
      const url = request.url();
      const action = this.action;
      const navigation = request.isNavigationRequest();
      let mainFrame = false;
      let identityFrame = false;
      try {
        mainFrame = Boolean(this.page && request.frame() === this.page.mainFrame());
        identityFrame = Boolean(this.identityPage && request.frame() === this.identityPage.mainFrame());
      } catch {
        // An early popup or another request without a known frame has no authority.
      }
      if (this.authenticating) return this.routeAuthentication(route, mainFrame, timeout);
      if (identityFrame && !(this.presetStylesheet(request) || navigation && method === 'GET'
          && url === this.policy.origin + this.login.identityPath)) return route.abort('blockedbyclient');
      const restricted = this.lookupPending;
      const requestUrl = new URL(url);
      const lookupRequest = mainFrame && navigation && method === 'GET' && action?.submitLookup && !action.lookup
        && publicUrl(url) === restricted?.action && requestUrl.searchParams.size === 1
        && requestUrl.searchParams.get(restricted.parameter) === restricted.value;
      const recoveryRequest = this.recoveryUrl === url && method === 'GET' && mainFrame && navigation;
      const wrongLookupRequest = restricted && !lookupRequest;
      const scopedLookup = requestUrl.pathname === this.policy.issuedReferencePath;
      const unknownRecordRead = !lookupRequest && !recoveryRequest && (scopedLookup || (this.login && requestUrl.search));
      const permittedWrite = this.allowWrites && !this.unknownWrite && !this.singleWriteDispatched
        && action?.canWrite && !action.write &&
        navigation && mainFrame && (!this.login || (this.verifiedUrl === this.page.url() && this.allowSameRecordLookup));
      if ((!mainFrame && !identityFrame) || wrongLookupRequest || unknownRecordRead || (!recoveryRequest && !allowsRequest(this.policy, url, method, permittedWrite))) {
        if (navigation || method !== 'GET') {
          await this.log({ kind: 'request-blocked', method, ...(this.login ? {} : { url: publicUrl(url) }) });
          if (action) action.blocked = true;
          if (navigation && mainFrame) this.navigationIssue = 'blocked_request';
        }
        return route.abort('blockedbyclient');
      }
      const write = method === 'POST';
      let writeOptions;
      if (write) {
        if (this.policy.recovery) {
          const form = new URLSearchParams(request.postData() ?? '');
          const field = this.policy.recovery.parameter;
          if (request.headers()['content-type']?.split(';')[0] !== 'application/x-www-form-urlencoded'
              || form.getAll(field).length !== 1 || form.get(field) !== '') {
            action.blocked = true;
            await this.log({ kind: 'write-blocked', code: 'missing_correlation_field' });
            return route.abort('blockedbyclient');
          }
          form.set(field, this.runId);
          writeOptions = { postData: form.toString() };
        }
        if (this.allowSameRecordLookup) {
          this.singleWriteDispatched = true;
          if (this.claimWrite && !await this.claimWrite()) {
            action.blocked = true;
            await this.log({ kind: 'write-blocked', code: 'write_already_claimed' });
            return route.abort('blockedbyclient');
          }
        }
        action.write = { url: publicUrl(url), state: 'dispatched' };
        await this.log({ kind: 'write-intent', ...action.write });
      }
      if (lookupRequest) action.lookup = { ...restricted.binding, url: publicUrl(url), state: 'dispatched', ...(this.login ? { value: restricted.value } : {}) };
      let response;
      try {
        response = await route.fetch({ ...writeOptions, maxRedirects: 0, maxRetries: 0, timeout });
        if (write) {
          action.write.httpStatus = response.status();
          action.write.state = response.status() >= 500 ||
            (response.status() >= 300 && response.status() < 400) ? 'unknown' : 'responded';
        }
        if (response.status() >= 300 && response.status() < 400) {
          await this.log({ kind: 'redirect-blocked', method, url: publicUrl(url), httpStatus: response.status() });
          if (action) action.blocked = true;
          if (navigation && mainFrame) this.navigationIssue = 'blocked_redirect';
          return await route.abort('blockedbyclient');
        }
        if ((response.headers()['content-disposition'] || '').toLowerCase().includes('attachment')) {
          if (action) action.blocked = true;
          if (navigation && mainFrame) this.navigationIssue = 'blocked_download';
          return await route.abort('blockedbyclient');
        }
        await route.fulfill({ response });
        if (write && this.allowSameRecordLookup) action.write.rendered = true;
        if (lookupRequest) Object.assign(action.lookup, { httpStatus: response.status(), state: 'responded' });
      } catch (error) {
        if (write) action.write.state = 'unknown';
        if (navigation && mainFrame && !this.navigationIssue) {
          const message = error?.message ?? '';
          this.navigationIssue = /CERT_|certificate|ssl/i.test(message) ? 'tls_error'
            : /timeout/i.test(message) ? 'timed_out' : 'site_unreachable';
        }
        await route.abort('failed').catch(() => {});
      } finally {
        await response?.dispose().catch(() => {});
      }
    });
    if (this.login) {
      if (probe) {
        this.authenticating = true;
        await this.openPage(timeout, this.policy.origin + this.login.path);
        return this.authPageStatus;
      }
      await this.authenticate(timeout);
      if (this.preset) {
        const identityUrl = this.policy.origin + this.login.identityPath;
        const status = await this.openPage(timeout, identityUrl);
        if (identityUrl === this.startUrl) return status;
      }
    }
    return this.openPage(timeout);
  }

  presetStylesheet(request) {
    const url = safeUrl(request.url());
    return this.preset && request.resourceType() === 'stylesheet' && request.method() === 'GET' &&
      url && !url.search && !url.hash && allowsRequest(this.policy, url.href, 'GET', false);
  }

  async routeAuthentication(route, mainFrame, timeout) {
    const request = route.request();
    const method = request.method();
    const url = safeUrl(request.url());
    const get = method === 'GET' && url?.pathname === this.login.path;
    const post = method === 'POST' && url?.pathname === this.login.submitPath && this.submittingLogin && !this.loginAttempted;
    const styles = mainFrame && this.presetStylesheet(request);
    if (!styles && (!mainFrame || !request.isNavigationRequest() || (!get && !post) || url.origin !== this.policy.origin || url.search || url.hash)) {
      return route.abort('blockedbyclient');
    }
    if (post && this.preset && (request.headers()['content-type']?.split(';')[0] !== 'application/x-www-form-urlencoded'
        || request.postData() !== this.presetSubmission)) return route.abort('blockedbyclient');
    if (post) this.loginAttempted = true;
    let response;
    try {
      response = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout });
      const status = response.status();
      if (styles) {
        if (status === 200 && /^text\/css\b/i.test(response.headers()['content-type'] ?? '')) return await route.fulfill({ response });
      } else if (get) {
        this.authPageStatus = status;
        if (status === 200 && /^text\/html\b/i.test(response.headers()['content-type'] ?? '')) {
          const stylePolicy = this.preset ? "; style-src 'self' 'unsafe-inline'" : '';
          return await route.fulfill({ response, headers: { ...response.headers(), 'content-security-policy': "default-src 'none'; form-action 'self'; base-uri 'none'" + stylePolicy } });
        }
      } else {
        const location = response.headers().location;
        const destination = location && safeUrl(new URL(location, this.policy.origin).href);
        this.loginResponded = this.preset
          ? [302, 303].includes(status) && destination?.href === this.policy.origin + this.login.identityPath
          : status === 200 || status === 204 ||
            ([302, 303].includes(status) && destination?.origin === this.policy.origin
              && !destination.search && !destination.hash && this.policy.startPaths.includes(destination.pathname));
        if (this.loginResponded) {
          if (this.preset) await this.log({ kind: 'preset-sign-in', httpStatus: status });
          // route.fetch attaches the response cookies to the isolated context. The
          // browser receives a neutral page, never the authentication response body.
          return await route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>Sign-in completed</title>' });
        }
      }
    } catch {
      // No authentication response, path details or exception may leave this context.
    } finally {
      await response?.dispose().catch(() => {});
    }
    return route.abort('failed').catch(() => {});
  }

  async authenticate(timeout) {
    this.authenticating = true;
    try {
      await this.openPage(timeout, this.policy.origin + this.login.path);
      if (this.preset) {
        const form = await selectPresetForm(this.page, this.login, this.policy.origin);
        if (!form) throw new Error('The approved preset is unavailable.');
        this.presetSubmission = form.body;
        this.submittingLogin = true;
        const submitUrl = this.policy.origin + this.login.submitPath;
        // The sign-in page blocks scripts. Submit the verified native form without a pointer action.
        await Promise.all([
          this.page.waitForResponse(response => response.url() === submitUrl && response.request().method() === 'POST', { timeout }),
          form.selected.evaluate(button => HTMLFormElement.prototype.requestSubmit.call(button.form, button)),
        ]);
        if (!this.loginResponded) throw new Error('The preset did not establish a session.');
        return;
      }
      const spec = { ...this.login, origin: this.policy.origin };
      const verifiedForm = await this.page.evaluate(({ usernameField, passwordField, origin, submitPath }) => {
        const matches = [...document.forms].filter(form => {
          const required = (name, types) => [...form.elements].filter(node =>
            node instanceof HTMLInputElement && node.name === name && types.includes(node.type)
              && !node.disabled && !node.readOnly && node.checkVisibility());
          return form.getAttribute('method')?.toLowerCase() === 'post'
            && Element.prototype.getAttribute.call(form, 'action')?.startsWith('/')
            && new URL(Element.prototype.getAttribute.call(form, 'action'), document.URL).href === origin + submitPath
            && (!form.getAttribute('target') || form.getAttribute('target') === '_self')
            && (!form.getAttribute('enctype') || form.getAttribute('enctype') === 'application/x-www-form-urlencoded')
            && required(usernameField, ['text', 'email']).length === 1 && required(passwordField, ['password']).length === 1;
        });
        if (matches.length !== 1) return false;
        matches[0].setAttribute('data-quarslab-verified-login', '');
        return true;
      }, spec);
      if (!verifiedForm) throw new Error('Matching native form not found.');
      const form = this.page.locator('form[data-quarslab-verified-login]');
      await form.locator(`input[name="${this.login.usernameField}"]:visible`).fill(this.credentials.username);
      await form.locator(`input[name="${this.login.passwordField}"]:visible`).fill(this.credentials.password);
      this.submittingLogin = true;
      await Promise.all([
        this.page.waitForURL(this.policy.origin + this.login.submitPath, { waitUntil: 'domcontentloaded', timeout }),
        form.evaluate(node => HTMLFormElement.prototype.requestSubmit.call(node)),
      ]);
      if (!this.loginResponded) throw new Error('The admitted form did not establish a session.');
    } catch {
      this.navigationIssue = 'authentication_failed';
      throw new Error('The admitted sign-in did not complete.');
    } finally {
      this.authenticating = false;
      this.submittingLogin = false;
      this.presetSubmission = undefined;
    }
  }

  async verifyAccount() {
    if (!this.login) return;
    const { accountLabel, accountValue } = this.login;
    for (const cookie of await this.context.cookies(this.policy.origin)) {
      if (cookie.value) this.sessionSecrets.add(cookie.value);
    }
    if (this.preset) return this.verifyPresetAccount();
    const fields = (await this.page.evaluate(inspectVisible)).recordFields;
    const matches = fields.filter(field => field.label === accountLabel);
    if (matches.length !== 1 || matches[0].value !== accountValue) {
      this.navigationIssue = 'account_scope_unverified';
      throw new Error('The admitted test account could not be verified.');
    }
    this.verifiedUrl = this.page.url();
    if (!this.identityRecorded) {
      await this.log({ kind: 'identity-verified', label: accountLabel, workspace: accountValue });
      this.identityRecorded = true;
    }
  }

  async verifyPresetAccount() {
    const url = this.policy.origin + this.login.identityPath;
    let identity;
    try {
      if (!allowsRequest(this.policy, this.page.url(), 'GET', false)) throw new Error('The business page left its allowed path.');
      let page = this.page;
      if (page.url() !== url) {
        this.identityPage = await this.context.newPage();
        page = this.identityPage;
        const response = await page.goto(url, { waitUntil: 'load' });
        if (!response?.ok() || page.url() !== url) throw new Error('The approved identity page did not open.');
      }
      identity = await page.evaluate(visiblePresetIdentity, this.login);
      // The identity check may refresh the session. Inspect all current cookies
      // before allowing the observed name and role into evidence.
      for (const cookie of await this.context.cookies(this.policy.origin)) {
        if (cookie.value) this.sessionSecrets.add(cookie.value);
      }
      if (!identity || this.containsCredential(identity)) throw new Error('The observed identity does not match the admitted account.');
    } catch {
      this.navigationIssue = 'account_scope_unverified';
      throw new Error('The admitted preset account could not be verified.');
    } finally {
      await this.identityPage?.close().catch(() => {});
      this.identityPage = undefined;
    }
    this.observedIdentity = identity;
    if (!this.identityRecorded) {
      await this.log({ kind: 'identity-verified', account: identity.name, role: identity.role, url });
      this.identityRecorded = true;
    }
  }

  async openPage(timeout = requestTimeout, address = this.startUrl) {
    this.verifiedUrl = undefined;
    await this.page?.close();
    this.page = await this.context.newPage();
    this.page.on('dialog', dialog => dialog.dismiss().catch(() => {}));
    this.page.on('popup', popup => popup.close().catch(() => {}));
    if (this.page.video()) this.videos.push(this.page.video());
    this.navigationIssue = null;
    let response;
    try {
      response = await this.page.goto(address, { waitUntil: this.preset || this.inspectPresets ? 'load' : 'domcontentloaded', timeout });
    } catch (error) {
      if (!this.navigationIssue && error?.name === 'TimeoutError') this.navigationIssue = 'timed_out';
      throw error;
    }
    if (this.authenticating) return response?.status() ?? 0;
    if (!allowsRequest(this.policy, this.page.url(), 'GET', false)) {
      this.navigationIssue = 'blocked_request';
      throw new Error('Initial page is outside the admitted target.');
    }
    if (this.preset && !response?.ok()) {
      this.navigationIssue = 'site_http_error';
      throw new Error('The approved page did not open.');
    }
    await this.verifyAccount();
    return response?.status() ?? 0;
  }

  async forgetControls() {
    await Promise.allSettled([...this.controls.values()].map(({ handle }) => handle.dispose()));
    this.controls.clear();
  }

  async observe() {
    if (this.closed || this.failedRecordBoundary) throw new Error('Browser session is closed or outside the record boundary.');
    await this.verifyAccount();
    await this.forgetControls();
    const id = randomUUID();
    const url = publicUrl(this.page.url());
    const controls = [];
    for (const handle of await this.page.$$(this.allowWrites ? controlSelector : interactiveSelector)) {
      const details = (await handle.isVisible()) && await handle.evaluate(inspectVisible);
      if (!details) {
        await handle.dispose().catch(() => {});
        continue;
      }
      const ref = `${id}:${controls.length + 1}`;
      this.controls.set(ref, { handle, state: details.control, binding: details.binding });
      controls.push({ ref, ...details.control });
    }
    const documentFields = await this.page.evaluate(inspectVisible);
    const observed = { url, title: await this.page.title(), text: await this.page.locator('body').innerText(), controls,
      ...(this.preset ? { account: this.observedIdentity } : {}), ...documentFields };
    if (this.login && this.containsCredential(observed)) {
      this.navigationIssue = 'sensitive_page';
      await this.forgetControls();
      throw new Error('Potential sign-in material appeared on the target page.');
    }
    const screenshot = this.login ? undefined : await this.artifact(`${id}-image`, `${id}.png`, 'image/png',
      await this.page.screenshot({ animations: 'disabled', mask: [this.page.locator(secretSelector)] }));
    const lastAction = this.events.findLast(event => event.kind === 'action' && !event.staleTarget);
    if (this.allowSameRecordLookup && !this.referenceSource && lastAction?.kind === 'action' && lastAction.status === 'performed'
        && lastAction.write?.rendered === true && lastAction.write.state === 'responded' && lastAction.write.httpStatus >= 200
        && lastAction.write.httpStatus < 300 && lastAction.write.url === url) {
      this.referenceSource = { id, url, fields: observed.recordFields };
    }
    const evidence = await this.artifact(id, `${id}.json`, 'application/json',
      Buffer.from(JSON.stringify({ ...observed, screenshot }, null, 2) + '\n'));
    // The journal records adjacent visible changes. It makes no claim that
    // the requested record matched or that an application saved anything.
    const previous = this.previousView;
    const event = this.events.at(-1);
    const view = { headings: observed.headings, recordFields: observed.recordFields,
      controls: observed.controls.map(({ ref, ...state }) => state), text: observed.text, title: observed.title };
    const changes = previous && previous.url === url && event?.kind === 'action' && event.status === 'performed'
      && event.sequence === previous.sequence + 1 && ['click','press'].includes(event.type)
      ? Object.keys(view).filter(key => JSON.stringify(previous.view[key]) !== JSON.stringify(view[key])) : [];
    const logged = await this.log({ kind: 'observation', url, evidenceId: evidence.id, ...(screenshot ? { screenshotId: screenshot.id } : {}),
      ...(changes.length ? { samePageChange: { beforeEvidenceId: previous.id, actionSequence: event.sequence, changes } } : {}) });
    if (!this.allowWrites) this.previousView = { id, sequence: logged.sequence, url, view };
    return { ...observed, evidence, ...(screenshot ? { screenshot } : {}) };
  }

  containsCredential(value) {
    const strings = object => typeof object === 'string' ? [object]
      : object && typeof object === 'object' ? Object.values(object).flatMap(strings) : [];
    const variants = new Set([...this.sessionSecrets].flatMap(secret => [
      secret, encodeURIComponent(secret), new URLSearchParams({ value: secret }).toString().slice(6),
      Buffer.from(secret).toString('base64'),
    ]));
    return strings(value).some(text => [...variants].some(secret => text.includes(secret)));
  }

  async reconcile(reference) {
    if (!this.login || !this.policy.recovery || this.allowWrites) throw new Error('No admitted read-only recovery profile.');
    const { recovery, origin } = this.policy;
    const lookup = async (path, parameter, value) => {
      const address = new URL(path, origin);
      address.searchParams.set(parameter, value);
      this.recoveryUrl = address.href;
      try {
        const response = await this.page.goto(address.href, { waitUntil: 'domcontentloaded' });
        await this.verifyAccount();
        await this.log({ kind: 'reconciliation-read', url: publicUrl(address.href), httpStatus: response?.status() });
        if (response?.status() === 200) return (await this.page.evaluate(inspectVisible)).recordFields;
      } finally {
        this.recoveryUrl = undefined;
      }
    };
    const field = (fields, label) => {
      const matches = fields?.filter(item => item.label === label);
      return matches?.length === 1 ? matches[0] : undefined;
    };
    const found = await lookup(recovery.path, recovery.parameter, reference);
    const issued = field(found, this.login.referenceLabel);
    if (!canUseRecordReference(issued) || field(found, recovery.correlationLabel)?.value !== reference) return { status: 'unknown' };
    const matched = await this.observe();
    await this.openPage();
    const foundById = await lookup(this.login.lookupPath, this.login.lookupParameter, issued.value);
    if (field(foundById, this.login.referenceLabel)?.value !== issued.value
        || field(foundById, recovery.correlationLabel)?.value !== reference) return { status: 'unknown', evidenceIds: [matched.evidence.id] };
    const reopened = await this.observe();
    return { status: 'record_reopened', record: issued.value, evidenceIds: [matched.evidence.id, reopened.evidence.id] };
  }

  async act(input) {
    if (this.closed || this.failedRecordBoundary) throw new Error('Browser session is closed or outside the record boundary.');
    const type = input?.type;
    const action = { canWrite: type === 'click' || type === 'press', write: null, blocked: false };
    const control = this.controls.get(input?.target);
    const receipt = { kind: 'action', type, target: input?.target, status: 'blocked' };
    if (!actionTypes.includes(type) || !this.allowedActions.has(type) || (type !== 'reopen' && !control)) {
      return this.log({ ...receipt, staleTarget: true, message: 'Action or current visible control is unavailable.' });
    }
    try {
      if (type !== 'reopen') await this.verifyAccount();
      this.action = action;
      if (this.lookupPending) {
        const pending = this.lookupPending;
        const matches = [...this.controls.values()].filter(({ state }) => state.name === pending.binding.label
          && state.lookup?.action === pending.action && state.lookup.parameter === pending.parameter);
        const lookupControl = matches.length === 1 ? matches[0] : null;
        if (!lookupControl || !control || publicUrl(this.page.url()) !== pending.page || input.issuedReference
            || !await lookupControl.handle.isVisible() || await lookupControl.handle.evaluate(node => node.value) !== pending.value
            || !(type === 'press' && input.value === 'Enter' && control === lookupControl
              || type === 'click' && await lookupControl.handle.evaluate((field, button) => button.form === field.form
                && button.type === 'submit' && !['formmethod', 'formaction', 'formtarget'].some(name => button.hasAttribute(name)), control.handle))) {
          return await this.log({ ...receipt, message: 'Submit the pending reference through its current read-only lookup form.' });
        }
        action.submitLookup = true;
      }
      if (type === 'reopen') {
        await this.openPage();
      } else {
        const { handle, state } = control;
        const fresh = (await handle.isVisible()) && await handle.evaluate(inspectVisible);
        const latest = fresh?.control;
        const changed = !latest || JSON.stringify(latest) !== JSON.stringify(state)
          || JSON.stringify(fresh.binding) !== JSON.stringify(control.binding);
        const current = !this.allowWrites && this.previousView && await this.page.evaluate(inspectVisible);
        const changedRecord = current && ['recordFields','headings'].some(
          key => JSON.stringify(current[key]) !== JSON.stringify(this.previousView.view[key]));
        if (changed || changedRecord || latest.sensitive) {
          return await this.log({ ...receipt, ...(changed || changedRecord ? { staleTarget: true } : {}), message: 'The visible control changed or needs manual authentication.' });
        }
        if (!this.allowWrites && !['click', 'press'].includes(type) && ['button','tab','menuitem','option','switch','link'].includes(latest.role)) {
          return await this.log({ ...receipt, message: 'Use a permitted click or key for this control.' });
        }
        if (type === 'click') await handle.click();
        if (type === 'fill') {
          if (!['textarea', 'text', 'search', 'email', 'tel', 'url', 'date', 'number', 'time', 'month', 'datetime-local'].includes(state.role) ||
              typeof input.value !== 'string') {
            return await this.log({ ...receipt, message: 'Fill requires a supported text or numeric input.' });
          }
          if (this.login && (this.containsCredential(input.value) || (latest.lookup && !input.issuedReference))) {
            return await this.log({ ...receipt, message: 'This test field requires its authorized new-record binding and cannot receive sign-in data.' });
          }
          const scopedLookup = this.policy.issuedReferencePath && this.policy.origin + this.policy.issuedReferencePath;
          if (scopedLookup && scopedLookup === latest.lookup?.action && !input.issuedReference) {
            return await this.log({ ...receipt, message: 'Use the authorized reference issued by the save in this run.' });
          }
          if (input.issuedReference) {
            const source = this.referenceSource;
            const binding = input.issuedReference;
            const candidates = source?.fields.filter(field => field.label === binding.label);
            const matchingControls = [...this.controls.values()].filter(({ state }) => state.name === binding.label);
            if (!this.allowSameRecordLookup || this.lookupUsed || source?.id !== binding.sourceEvidenceId
                || candidates?.length !== 1 || candidates[0].value !== input.value || !canUseRecordReference(candidates[0])
                || matchingControls.length !== 1 || latest.name !== binding.label || latest.value !== '' || !latest.lookup
                || (scopedLookup && latest.lookup.action !== scopedLookup)
                || (this.login && (binding.label !== this.login.referenceLabel ||
                  latest.lookup.action !== this.policy.origin + this.login.lookupPath ||
                  latest.lookup.parameter !== this.login.lookupParameter))
                || !allowsRequest(this.policy, latest.lookup.action, 'GET', false) || publicUrl(this.page.url()) === source.url) {
              return await this.log({ ...receipt, message: 'The issued reference requires its confirmed save and a distinct current read-only lookup field.' });
            }
            this.lookupUsed = true;
            this.lookupPending = { ...latest.lookup, page: publicUrl(this.page.url()), binding: { sourceEvidenceId: source.id, label: binding.label }, value: input.value };
            receipt.issuedReference = this.lookupPending.binding;
          }
          await handle.fill(input.value);
        }
        if (type === 'select') {
          if (state.role !== 'select' || latest.options.filter(option => !option.disabled && option.name === input.value).length !== 1) {
            return await this.log({ ...receipt, message: 'Select requires one visible option with that label.' });
          }
          await handle.selectOption({ label: input.value });
        }
        if (type === 'check') await handle.check();
        if (type === 'uncheck') await handle.uncheck();
        if (type === 'press') {
          if (!keys.has(input.value)) return await this.log({ ...receipt, message: 'This key is outside the permitted action set.' });
          await handle.press(input.value);
        }
      }
      if (!action.blocked) await this.verifyAccount();
      receipt.status = action.blocked ? 'blocked' : 'performed';
    } catch {
      receipt.message = 'The browser could not complete the action on the observed control.';
    } finally {
      this.action = null;
      await this.forgetControls();
    }
    if (action.submitLookup) {
      const pending = this.lookupPending;
      this.lookupPending = null;
      receipt.lookupAttempted = true;
      receipt.lookup = action.lookup;
      if ((this.login || this.policy.issuedReferencePath) && action.lookup?.state === 'responded') {
        const fields = await this.page.evaluate(inspectVisible).then(page => page.recordFields).catch(() => []);
        const matching = fields.filter(field => field.label === pending.binding.label);
        if (receipt.status !== 'performed' || matching.length !== 1 || matching[0].value !== pending.value) {
          // Never expose an unidentified returned page as a record observation.
          this.failedRecordBoundary = true;
          receipt.status = 'scope_blocked';
          receipt.code = action.lookup.httpStatus === 404 && matching.length === 0
            ? 'record_lookup_missing' : 'record_scope_unverified';
          receipt.message = receipt.code === 'record_lookup_missing' ? 'The admitted record lookup returned HTTP 404.'
            : 'The returned record did not match the admitted newly issued identifier.';
        }
      }
      if (action.lookup?.state !== 'responded') {
        receipt.status = 'blocked';
        receipt.message = 'The same-record lookup did not produce a verified read response.';
      }
    }
    if (action.write) {
      receipt.write = action.write;
      if (action.write.state !== 'responded' || (this.login && receipt.status !== 'performed')) {
        this.unknownWrite = true;
        receipt.status = 'effect_unknown';
        receipt.message = 'The write may have taken effect. Use read-only evidence to reconcile before retrying.';
      }
    }
    return this.log(receipt);
  }

  async finish() {
    if (this.closed) return this.closed;
    await this.context?.close();
    this.credentials = undefined;
    this.previousView = undefined;
    this.sessionSecrets.clear();
    const media = [];
    for (const [index, video] of this.videos.entries()) {
      try {
        const raw = await video.path();
        const filename = `page-${index + 1}.mp4`;
        const converted = join(this.directory, `converted-${filename}`);
        const source = await this.artifact(`page-${index + 1}-source`,
          `page-${index + 1}.webm`, 'video/webm', await readFile(raw));
        await videoConvert(raw, converted);
        const artifact = await this.artifact(`page-${index + 1}-video`, filename, 'video/mp4', await readFile(converted));
        media.push({ ...artifact, source });
      } catch {
        await this.log({ kind: 'recording-unavailable', page: index + 1 });
      }
    }
    await this.log({ kind: 'close', unknownWrite: this.unknownWrite, recordings: media.length });
    const eventFile = this.eventId === 'execution-events' ? 'events.jsonl' : this.eventId + '.jsonl';
    await this.artifact(this.eventId, eventFile, 'text/plain', await readFile(join(this.directory, 'event-journal.jsonl')));
    this.closed = { status: this.unknownWrite ? 'effect_unknown' : 'closed', artifacts: this.artifacts, events: this.events, media };
    return this.closed;
  }
}

function publicUrl(value) {
  const url = new URL(value);
  url.username = '';
  url.password = '';
  url.search = '';
  url.hash = '';
  return url.href;
}
