import { readFile } from 'node:fs/promises';

export const actionTypes = Object.freeze(['click', 'fill', 'select', 'check', 'uncheck', 'press', 'reopen']);
export const runIdPattern = /^[a-z0-9][a-z0-9_-]{0,95}$/i;

const pathPattern = /^\/(?:[a-z0-9_-][a-z0-9_.~-]*(?:\/[a-z0-9_-][a-z0-9_.~-]*)*\/?)?$/i;
const targetPathError = 'Enter web paths starting with /, separated by commas or new lines.';
const formFieldPattern = /^[a-z][a-z0-9_-]{0,63}$/i;
const safeLabel = value => typeof value === 'string' && value.length <= 100 && value.trim() === value && !/[\u0000-\u001f]/.test(value) && value.length > 0;

function boundedPath(value) {
  if (typeof value !== 'string' || !value || value === '/' || !pathPattern.test(value)) throw new Error('Enter the exact path to the form or lookup page on this site.');
  return value;
}

function formField(value) {
  if (typeof value !== 'string' || !formFieldPattern.test(value)) throw new Error('Enter the field name provided by the site.');
  return value;
}

function label(value) {
  if (!safeLabel(value)) throw new Error('Enter the field label or test workspace name as it appears on screen.');
  return value;
}

export function presetSignInPath(origin, path) {
  if (new URL(origin).hostname !== '127.0.0.1') {
    throw new Error('Preset sign-in requires a local practice site at 127.0.0.1.');
  }
  return boundedPath(path);
}

function presetLogin(item, origin, readPaths, readSubtrees, writePaths) {
  const path = presetSignInPath(origin, item.path);
  const submitPath = boundedPath(item.submitPath);
  const [identityPath] = paths([item.identityPath]);
  if (readSubtrees.length || writePaths.length || [path, submitPath].some(authPath =>
    authPath === identityPath || readPaths.includes(authPath))) {
    throw new Error('Use exact read-only pages for preset sign-in. Keep the sign-in paths separate from the identity and business pages.');
  }
  const accountValue = label(item.accountValue);
  const role = label(item.role);
  if (accountValue === role) throw new Error('Enter the distinct account name and role visible after sign-in.');
  return { mode: 'preset', path, submitPath, button: label(item.button), identityPath, accountValue, role };
}

function protectedLogin(item, origin, readPaths, readSubtrees, writePaths) {
  if (item == null) return;
  if (item.mode === 'preset') return presetLogin(item, origin, readPaths, readSubtrees, writePaths);
  if (item.mode !== undefined) throw new Error('Choose a supported sign-in method.');
  const target = new URL(origin);
  if (target.protocol !== 'https:' && target.hostname !== '127.0.0.1') {
    throw new Error('Form sign-in requires HTTPS or a local practice site at 127.0.0.1.');
  }
  if (readSubtrees.length) throw new Error('Register each page used after sign-in and limit access to the test workspace.');
  const login = {
    path: boundedPath(item.path), submitPath: boundedPath(item.submitPath),
    usernameField: formField(item.usernameField), passwordField: formField(item.passwordField),
    accountLabel: label(item.accountLabel), accountValue: label(item.accountValue),
  };
  if (login.usernameField === login.passwordField || writePaths.includes(login.submitPath)
      || readPaths.includes(login.path) || readPaths.includes(login.submitPath)) {
    throw new Error('Use distinct sign-in fields. Register the sign-in paths only in the sign-in settings.');
  }
  if (item.lookupPath || writePaths.length) {
    login.lookupPath = boundedPath(item.lookupPath);
    login.lookupParameter = formField(item.lookupParameter);
    login.referenceLabel = label(item.referenceLabel);
    if (!readPaths.includes(login.lookupPath) || writePaths.length > 1
        || writePaths.includes(login.lookupPath) || login.referenceLabel === login.accountLabel) {
      throw new Error('Register one create path for signed-in tests. Use a separate registered read-only page to look up the same record.');
    }
  }
  return login;
}

function recoveryPolicy(item, login, readPaths, writePaths) {
  if (item == null) return;
  const recovery = { path: boundedPath(item.path), parameter: formField(item.parameter), correlationLabel: label(item.correlationLabel) };
  if (!login?.lookupPath || writePaths.length !== 1 ||
      [login.path, login.submitPath, login.lookupPath, ...readPaths, ...writePaths].includes(recovery.path) ||
      [login.accountLabel, login.referenceLabel].includes(recovery.correlationLabel)) {
    throw new Error('To verify a submission, use the verified test account and create flow, plus a separate read-only lookup path on the same site.');
  }
  return recovery;
}

export function loginInput(login, input) {
  if (!login) return undefined;
  if (login.mode === 'preset') {
    if (input != null) throw new Error('Preset sign-in uses the approved button and takes no credentials.');
    return undefined;
  }
  const { username, password } = input ?? {};
  const valid = value => typeof value === 'string' && value.length > 0 && value.length <= 512 && !/[\u0000\r\n]/.test(value);
  if (!valid(username) || !valid(password) || username === login.accountValue || password === login.accountValue) {
    throw new Error('Enter a valid dedicated test account and password. The workspace name shown on screen must differ from the sign-in details.');
  }
  return { username, password };
}

const methodScopeError = 'Register the exact form save path in the site settings first.';

export function safeUrl(input) {
  if (typeof input !== 'string' || !/^https?:\/\/[^\s\\]+$/i.test(input) ||
      /[?#]$/.test(input)) return null;
  try {
    const url = new URL(input);
    const originalPath = /^https?:\/\/[^/?#]+([^?#]*)/i.exec(input)?.[1] || '/';
    if (url.username || url.password || originalPath !== url.pathname || !pathPattern.test(url.pathname)) return null;
    return url;
  } catch {
    return null;
  }
}

function prefixMatch(pathname, prefix) {
  const folder = prefix.replace(/\/$/, '');
  return pathname === folder || pathname.startsWith(folder + '/');
}

function paths(value) {
  if (!Array.isArray(value) || value.some(path => typeof path !== 'string' || !pathPattern.test(path))) {
    throw new Error(targetPathError);
  }
  return [...new Set(value)];
}

export function sitePolicy(item, { legacy = false } = {}) {
  const url = safeUrl(item?.origin);
  if (!url || item.origin !== url.origin) throw new Error('Enter the HTTP or HTTPS site origin without a path, parameters, or credentials.');
  const startPaths = paths(item.startPaths);
  const readPaths = paths(item.readPaths ?? []);
  const readSubtrees = paths(item.readSubtrees ?? (legacy ? readPaths.filter(path => path !== '/') : []));
  const writePaths = paths(item.writePaths ?? []);
  if (!startPaths.length) throw new Error('Set at least one start page.');
  if (readSubtrees.includes('/')) throw new Error('Enter a directory path to allow reading a group of pages.');
  const admittedReads = paths([...startPaths, ...readPaths]);
  const login = protectedLogin(item.login, url.origin, admittedReads, readSubtrees, writePaths);
  const recovery = recoveryPolicy(item.recovery, login, admittedReads, writePaths);
  const issuedReferencePath = item.issuedReferencePath == null ? undefined : boundedPath(item.issuedReferencePath);
  if (issuedReferencePath && (login || !readPaths.includes(issuedReferencePath) || startPaths.includes(issuedReferencePath)
      || writePaths.includes(issuedReferencePath))) {
    throw new Error('Register the issued-reference lookup as a separate read-only path.');
  }
  return {
    origin: url.origin, startPaths,
    readPaths: login?.mode === 'preset' ? paths([...admittedReads, login.identityPath]) : admittedReads,
    readSubtrees, writePaths,
    ...(login ? { login } : {}), ...(recovery ? { recovery } : {}),
    ...(issuedReferencePath ? { issuedReferencePath } : {}),
    ...(item.recordVideo === true ? { recordVideo: true } : {}),
  };
}

export async function loadPolicy(filename) {
  const { targets: items } = JSON.parse(await readFile(filename, 'utf8'));
  if (!Array.isArray(items)) throw new Error('Configure a browser policy with a targets list.');
  const targets = new Map();
  for (const item of items) {
    const policy = sitePolicy(item, { legacy: item?.readSubtrees === undefined });
    if (targets.has(policy.origin)) throw new Error('Configure each browser origin only once.');
    targets.set(policy.origin, policy);
  }
  return targets;
}

export function chooseTarget(targets, input) {
  const url = safeUrl(input);
  const policy = url && targets.get(url.origin);
  if (!policy || !policy.startPaths.includes(url.pathname) || /[?#]/.test(input)) return null;
  return { url, policy };
}

export function chooseSite({ targets, personal, current, protectedOrigins }, input) {
  const policies = personal ? new Map(current ? [[current.origin, current]] : []) : targets;
  const result = chooseTarget(policies, input);
  if (!result || isControlOrigin(result.url, protectedOrigins)) return null;
  return result;
}

export function isControlOrigin(candidate, protectedOrigins = []) {
  function host(url) {
    const value = url.hostname.replace(/\.$/, '');
    return /^(?:localhost$|127\.|0\.0\.0\.0$|\[::1?\]$|\[::ffff:7f[0-9a-f]{2}:)/i.test(value) ? 'loopback' : value;
  }
  const port = url => url.port || (url.protocol === 'https:' ? '443' : '80');
  for (const origin of protectedOrigins) {
    if (!origin) continue;
    const control = new URL(origin);
    if (host(candidate) === host(control) && port(candidate) === port(control)) return true;
  }
  return false;
}

export function allowsRequest(policy, input, method, allowWrite) {
  const url = safeUrl(input);
  if (!url || url.origin !== policy.origin) return false;
  if (method === 'GET' || method === 'HEAD') {
    return policy.readPaths.includes(url.pathname) || policy.readSubtrees.some(path => prefixMatch(url.pathname, path));
  }
  return method === 'POST' && allowWrite && !/[?#]/.test(input) && policy.writePaths.includes(url.pathname);
}

export function validateWriteScope(policy, allowWrites) {
  if (allowWrites && policy && !policy.writePaths.length) throw new Error(methodScopeError);
}

// Site field labels can be English, Traditional Chinese or Japanese, independent of the Hub language.
export function canUseRecordReference({ label, value } = {}) {
  return typeof label === 'string'
    && /\b(reference|identifier|id|number|no\.?)\s*$|(?:編號|識別碼|識別號|番号)$/iu.test(label)
    && !/\b(password|secret|token|authentication|credential|verification|one.time|otp|api|pin|session|borrower|customer|user|account|personal)\b|密碼|憑證|驗證|用戶|帳戶|個人/iu.test(label)
    && typeof value === 'string' && /^[a-z0-9][a-z0-9._-]{0,127}$/i.test(value);
}
