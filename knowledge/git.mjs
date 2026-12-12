import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { isAbsolute } from 'node:path';

const providers = { github: 'github.com', gitlab: 'gitlab.com' };
const objectId = /^[a-f0-9]{40}$/u;
const credential = /(?:gh[pousr]_|github_pat_|glpat-|glptt-|gldt-|glrt-|\bsk-|\boc-[a-z]+-|\bopencode[-_])[a-z\d_-]{10,}|-----BEGIN (?:\w+ )*PRIVATE KEY-----|\bBearer\s+[\w.+/=-]{12,}|\beyJ[\w-]{10,}\.[\w-]+\.[\w-]+/iu;
const sensitive = /(?:^|[./_ -])(?:passwords?|passwd|secrets?|credentials?|tokens?|private[-_ ]?keys?|api[-_ ]?keys?|id_rsa|id_ed25519|kubeconfig|netrc|keystore)(?:[./_ -]|$)/iu;
export const originalLimit = 23 * 1024 * 1024;
const treeLimit = 100000;

export class GitError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function incomplete() {
  return new GitError(502, 'The repository returned an incomplete or inconsistent response. No version was imported.');
}

function validPart(part) {
  return /^[a-z\d_][a-z\d._-]*$/iu.test(part) && !part.includes('..') && !part.endsWith('.');
}

function input({ provider, repository, ref = '', privateAccess = false }) {
  if (typeof provider !== 'string' || !Object.hasOwn(providers, provider) ||
      typeof repository !== 'string' || repository.length > 500 || credential.test(repository) ||
      !repository.includes('/') || (provider === 'github' && repository.split('/').length !== 2) ||
      !repository.split('/').every(validPart) || repository.endsWith('.git') || typeof privateAccess !== 'boolean') {
    throw new GitError(400, 'Choose GitHub.com or GitLab.com and enter the repository name, such as team/project. Do not enter a URL or token.');
  }
  if (typeof ref !== 'string' || ref.length > 255 || credential.test(ref) ||
      (ref && (!ref.split('/').every(validPart) || ref.endsWith('.lock')))) {
    throw new GitError(400, 'Enter a branch, tag or full commit ID, or leave the revision blank for the default branch.');
  }
  return { provider, host: providers[provider], repository, ref, privateAccess };
}

async function privateFile(file) {
  if (typeof file !== 'string' || !isAbsolute(file) || (process.platform === 'win32' && !/^[A-Za-z]:[\\/]/u.test(file))) throw new Error();
  const before = await lstat(file);
  if (!before.isFile() || before.size > 65536) throw new Error();
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.ino !== before.ino || info.dev !== before.dev || info.size > 65536 ||
        (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o077) !== 0))) throw new Error();
    return (await handle.readFile('utf8')).trim();
  } finally {
    await handle.close();
  }
}

// Both paths come from the local operator. Neither a remote response nor the browser chooses a file to open.
async function privateGrant(configFile, request) {
  if (!request.privateAccess) return {};
  try {
    const config = JSON.parse(await privateFile(configFile));
    const matches = config.repositories.filter(entry =>
      entry.provider === request.provider && entry.repository === request.repository);
    if (matches.length !== 1 || typeof matches[0].repositoryId !== 'string' || !/^[1-9]\d{0,17}$/u.test(matches[0].repositoryId)) throw new Error();
    const token = await privateFile(matches[0].tokenFile);
    if (!/^[\w.=-]{12,4096}$/u.test(token) || request.repository.includes(token) || request.ref.includes(token) ||
        /^(?:sk-|opencode[-_])/iu.test(token) || (request.provider === 'github' ? /^glpat-/u : /^(?:gh[pousr]_|github_pat_)/u).test(token)) throw new Error();
    return { token, repositoryId: String(matches[0].repositoryId) };
  } catch {
    throw new GitError(403, 'No usable read-only grant for this repository. Check the protected Git settings and token file.');
  }
}

function responseError(response) {
  const status = response.status;
  if (status === 429 || (status === 403 && (response.headers.get('x-ratelimit-remaining') === '0' ||
      response.headers.has('retry-after')))) return new GitError(429, 'The Git service reached its request limit. Try again later.');
  if ([401, 403, 404].includes(status)) return new GitError(403,
    'Repository, revision or file unavailable. Check the path and read permission. Saved versions have not changed.');
  if (status >= 300 && status < 400) return new GitError(502, 'The repository redirected this request. Check the canonical repository name.');
  return new GitError(502, 'The Git service did not return the requested document. Try again later.');
}

async function readJson(response, maxBytes) {
  if (response.status !== 200 || response.redirected) {
    await response.body?.cancel();
    throw responseError(response);
  }
  if (!response.body || Number(response.headers.get('content-length')) > maxBytes) {
    await response.body?.cancel();
    throw incomplete();
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > maxBytes) throw incomplete();
    chunks.push(chunk);
  }
  const json = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size));
  return { data: JSON.parse(json), headers: response.headers };
}

async function client(request, { configFile, transport = fetch, signal } = {}) {
  const github = request.provider === 'github';
  const { token, repositoryId } = await privateGrant(configFile, request);
  const headers = github ? {
    Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28',
    ...(token ? { Authorization: 'Bearer ' + token } : {}),
  } : { Accept: 'application/json', ...(token ? { 'PRIVATE-TOKEN': token } : {}) };
  const base = github ? 'https://api.github.com/repos/' + request.repository :
    'https://gitlab.com/api/v4/projects/' + encodeURIComponent(request.repository);
  async function get(suffix, maxBytes = 8 * 1024 * 1024) {
    try {
      const timeout = AbortSignal.timeout(90000);
      const response = await transport(base + suffix, {
        method: 'GET', credentials: 'omit', redirect: 'manual', cache: 'no-store', headers,
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      return await readJson(response, maxBytes);
    } catch (error) {
      if (error instanceof GitError) throw error;
      throw new GitError(502, 'Could not read a complete response from the Git service. Check connectivity and try again.');
    }
  }

  const { data: info } = await get('');
  const name = github ? info?.full_name : info?.path_with_namespace;
  if (!Number.isSafeInteger(info?.id) || info.id < 1 || typeof name !== 'string' ||
      name.toLowerCase() !== request.repository.toLowerCase() ||
      (repositoryId && String(info.id) !== repositoryId) ||
      (request.repositoryId && String(info.id) !== request.repositoryId)) {
    throw new GitError(409, 'The repository identity changed or could not be verified. Check the repository and its read grant.');
  }
  const ref = request.ref || info.default_branch;
  if (typeof ref !== 'string' || !ref || (token && ref.includes(token))) throw incomplete();
  input({ ...request, ref });
  return { github, get, ref, token, repositoryId: String(info.id) };
}

async function gitlabTree(get, commit) {
  const entries = [];
  const seen = new Set();
  let total;
  for (let page = 1; ; page++) {
    // Never follow a Link URL. Only advance one page at a time at the approved host, path and immutable commit.
    const { data, headers } = await get('/repository/tree?ref=' + commit + '&recursive=true&per_page=100&page=' + page);
    const next = headers.get('x-next-page');
    const pages = headers.get('x-total-pages');
    const more = /;\s*rel="?next"?/iu.test(headers.get('link') ?? '');
    const count = headers.get('x-total');
    if (!Array.isArray(data) || data.length > 100 ||
        (headers.has('x-page') && headers.get('x-page') !== String(page)) ||
        (next && next !== String(page + 1)) || (pages && (!/^\d+$/u.test(pages) || Number(pages) < page)) ||
        (count && (!/^\d+$/u.test(count) || (total !== undefined && total !== Number(count))))) throw incomplete();
    if (count) total = Number(count);
    for (const entry of data) {
      if (typeof entry?.path !== 'string' || seen.has(entry.path)) throw incomplete();
      seen.add(entry.path);
      entries.push(entry);
    }
    if (entries.length > treeLimit) throw new GitError(413, 'The repository is too large to list completely. Import approved local files instead.');
    if (next || more || Number(pages) > page || (data.length === 100 && next === null && !pages && total !== entries.length)) {
      if (!data.length || (pages && Number(pages) === page)) throw incomplete();
      continue;
    }
    if (total !== undefined && total !== entries.length) throw incomplete();
    return entries;
  }
}

function fileList(entries, github, token) {
  const seen = new Set();
  const files = [];
  const excluded = new Map();
  for (const entry of entries) {
    const path = entry?.path;
    const blob = github ? entry?.sha : entry?.id;
    if (typeof path !== 'string' || !path || seen.has(path) || typeof blob !== 'string' || !objectId.test(blob)) throw incomplete();
    seen.add(path);
    if (entry.type === 'tree' && entry.mode === '040000') continue;
    let reason;
    if (path.length > 1024 || /[\\\p{Cc}\p{Cf}\p{Cs}\ufffd]/u.test(path) ||
        path.split('/').some(part => !part || part.startsWith('.') || part.trim() !== part || part.length > 240) ||
        sensitive.test(path) || credential.test(path) || (token && path.includes(token))) reason = 'Hidden, sensitive or unsafe path';
    else if (entry.mode === '120000') reason = 'Symbolic link';
    else if (entry.mode === '160000' || entry.type === 'commit') reason = 'Submodule';
    else if (entry.mode !== '100644' || entry.type !== 'blob') reason = 'Executable or unsupported entry';
    else if (!/\.(?:md|markdown|txt|csv|docx|xlsx|pdf)$/iu.test(path)) reason = 'Unsupported format';
    else if (entry.size === 0 || entry.size > originalLimit) reason = 'Empty or too large';
    else if (entry.size !== undefined && (!Number.isSafeInteger(entry.size) || entry.size < 0)) throw incomplete();
    if (reason) excluded.set(reason, (excluded.get(reason) ?? 0) + 1);
    else files.push({ path, blob, size: entry.size });
  }
  return { files, excluded: Object.fromEntries(excluded) };
}

export async function browseGit(settings, options) {
  const requested = input(settings);
  const { github, get, ref, token, repositoryId } = await client(requested, options);
  const encoded = encodeURIComponent(ref);
  // The GitHub list endpoint returns commit metadata without downloading unrelated file patches.
  const { data } = await get(github ? '/commits?sha=' + encoded + '&per_page=1' : '/repository/commits/' + encoded + '?stats=false');
  const commit = github ? data?.[0]?.sha : data?.id;
  if (typeof commit !== 'string' || !objectId.test(commit) ||
      (/^[a-f0-9]{40}$/iu.test(ref) && ref.toLowerCase() !== commit)) throw incomplete();
  let entries;
  if (github) {
    const tree = data[0]?.commit?.tree?.sha;
    if (typeof tree !== 'string' || !objectId.test(tree)) throw incomplete();
    const { data: listing } = await get('/git/trees/' + tree + '?recursive=1');
    if (listing?.truncated !== false || listing.sha !== tree || !Array.isArray(listing.tree) || listing.tree.length > treeLimit) {
      throw new GitError(409, 'The GitHub file list is incomplete or mismatched. Import approved local files instead.');
    }
    entries = listing.tree;
  } else {
    entries = await gitlabTree(get, commit);
  }
  return { pin: { ...requested, ref, repositoryId, commit }, ...fileList(entries, github, token) };
}

export function gitLink(pin, path) {
  const folder = pin.provider === 'gitlab' ? '/-/blob/' : '/blob/';
  return 'https://' + pin.host + '/' + pin.repository + folder + pin.commit + '/' + path.split('/').map(encodeURIComponent).join('/');
}

export async function readGitFiles(pin, selected, options) {
  const { get, github, token } = await client(pin, options);
  const originals = new Map();
  function checkContent(text) {
    if ((token && text.includes(token)) || credential.test(text)) {
      throw new GitError(422, 'A selected file appears to contain credentials. Remove it from the selection and check the source.');
    }
  }
  let used = 0;
  for (const { path, blob, size } of selected) {
    if (originals.has(blob)) continue;
    const { data } = await get((github ? '/git/blobs/' : '/repository/blobs/') + blob, 34 * 1024 * 1024);
    if (data?.sha !== blob || data.truncated || data.encoding !== 'base64' || typeof data.content !== 'string' ||
        !Number.isSafeInteger(data.size) || data.size < 1 || (size !== undefined && data.size !== size)) throw incomplete();
    used += data.size;
    if (used > originalLimit) throw new GitError(413, 'Select up to 23 MB of documents for one import.');
    const content = data.content.replace(/[\r\n]/gu, '');
    const bytes = Buffer.from(content, 'base64');
    if (bytes.length !== data.size || bytes.toString('base64') !== content ||
        createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex') !== blob) throw incomplete();
    if (/^version https:\/\/(?:git-lfs\.github\.com|hawser\.github\.com)\/spec\//u.test(bytes.subarray(0, 100).toString().trimStart())) {
      throw new GitError(422, 'Git LFS pointers are not documents. Deselect ' + path + ' and import the authorized original locally.');
    }
    checkContent(bytes.toString('latin1'));
    originals.set(blob, bytes);
  }
  return { originals, checkContent };
}
