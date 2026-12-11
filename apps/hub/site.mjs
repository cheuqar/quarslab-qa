import { randomUUID } from 'node:crypto';
import { chooseSite, isControlOrigin, presetSignInPath, safeUrl, sitePolicy, validateWriteScope } from '../../workers/browser/policy.mjs';
import { RequestError } from './workflow.mjs';

const splitPaths = value => typeof value === 'string' ? value.split(/[\n,]/).map(path => path.trim()).filter(Boolean) : [];
function ownedPaths(value, origin) {
  return splitPaths(value).map((entry) => {
    if (entry.startsWith('/')) return entry;
    const url = safeUrl(entry);
    if (!url || url.origin !== origin || /[?#]/u.test(entry)) {
      throw new Error('Additional pages and actions must use URLs from the same test site. Remove any query strings, fragments and credentials.');
    }
    return url.pathname;
  });
}
const pageList = policy => policy.startPaths.map(path => ({
  url: policy.origin + path, siteRevision: policy.revision, writePaths: policy.writePaths,
  ...(policy.login?.mode === 'preset' ? { presetAccount: { name: policy.login.accountValue, role: policy.login.role } }
    : policy.login ? { loginAccount: policy.login.accountValue, loginLabel: policy.login.accountLabel } : {}),
}));

function parseSettings(body, protectedOrigins, { issuedReferencePath } = {}) {
  const input = typeof body.url === 'string' ? body.url.trim() : '';
  const start = safeUrl(input);
  if (!start || /[?#]/.test(input)) {
    throw new RequestError(400, 'Enter the full starting URL. Remove any credentials, query strings and fragments.');
  }
  if (isControlOrigin(start, protectedOrigins)) throw new RequestError(400, 'Choose a test site separate from QA Hub and the browser service.');
  try {
    let login = body.login;
    if (login?.mode === 'preset') {
      const [identityPath, ...others] = ownedPaths(login.identityPath, start.origin);
      if (others.length) throw new Error('Enter the one page that shows the signed-in account name and role.');
      login = { ...login, identityPath };
    }
    return sitePolicy({
      origin: start.origin, startPaths: [start.pathname, ...ownedPaths(body.startPaths, start.origin)],
      readPaths: ownedPaths(body.readPaths, start.origin), readSubtrees: ownedPaths(body.readSubtrees, start.origin),
      writePaths: ownedPaths(body.writePaths, start.origin), login, recovery: body.recovery,
      issuedReferencePath,
    });
  } catch (error) {
    throw new RequestError(400, error.message);
  }
}

export function createSiteManager({ store, targets, personal, origins, browser, sampleOrigin }) {
  const protectedOrigins = [...origins, browser?.origin];
  const sampleUnavailable = projectId => {
    const saved = store.project(projectId)?.sampleOrigin;
    return !!saved && saved !== sampleOrigin;
  };
  function target(projectId, url) {
    if (sampleUnavailable(projectId)) throw new RequestError(409, 'Open the practice site on its original port with Start QA Demo.');
    const current = personal ? store.browserSite(projectId) : null;
    return chooseSite({ targets, personal, current, protectedOrigins }, url);
  }
  return {
    preview(body, options) {
      if (!personal) throw new RequestError(403, 'Ask the deployment administrator to register the site in the deployment policy.');
      return parseSettings(body, protectedOrigins, options);
    },
    view(projectId) {
      const site = personal ? store.browserSite(projectId) : null;
      const sample = !!store.project(projectId)?.sampleOrigin;
      const available = !sampleUnavailable(projectId);
      return {
        editable: personal && !sample, site, ...(sample ? { sample: true, available } : {}),
        pages: personal ? (site && available ? pageList(site) : []) : [...targets.values()].flatMap(pageList),
      };
    },
    save(projectId, body) {
      if (!personal) throw new RequestError(403, 'Ask the deployment administrator to register the site in the deployment policy.');
      if (store.project(projectId)?.sampleOrigin) throw new RequestError(403, 'The practice project uses the bundled test site only.');
      if ((body.guided === true || body.login?.mode === 'preset') && body.confirm !== true) {
        throw new RequestError(403, 'Confirm the site permissions you want to save.');
      }
      const site = body.remove === true ? null : { ...parseSettings(body, protectedOrigins), revision: randomUUID() };
      store.saveBrowserSite(projectId, site);
      return site;
    },
    admit(projectId, body) {
      if (body.confirm !== true) throw new RequestError(400, 'Confirm the test URL and authorized browser actions for this run.');
      const selected = target(projectId, body.url);
      if (!selected) throw new RequestError(400, 'Choose a start page registered for this project.');
      if (personal && selected.policy.revision !== body.siteRevision) {
        throw new RequestError(409, 'The site settings have changed. Reload the run and confirm which actions are permitted.');
      }
      try {
        validateWriteScope(selected.policy, body.allowWrites === true);
      } catch (error) {
        throw new RequestError(400, error.message);
      }
      return selected;
    },
    async check(projectId, url) {
      const selected = target(projectId, url);
      if (!selected) throw new RequestError(400, 'Register a start page for this project and select it.');
      if (!browser) return { status: 'worker_unconfigured' };
      return browser.check({ url: selected.url.href, policy: selected.policy });
    },
    async probe(projectId, body) {
      if (!personal || store.project(projectId)?.sampleOrigin || body.inspect !== true) {
        throw new RequestError(403, 'Confirm that you may open this test page in the local browser.');
      }
      if (body.inspectPresets === true) {
        const start = parseSettings({ url: body.url }, protectedOrigins);
        let path;
        try {
          path = presetSignInPath(start.origin, body.presetPath);
        } catch (error) {
          throw new RequestError(400, error.message);
        }
        const url = start.origin + path;
        const policy = parseSettings({ url, readPaths: body.readPaths }, protectedOrigins);
        if (!browser) return { status: 'worker_unconfigured' };
        return browser.check({ url, policy, inspectPresets: true });
      }
      const policy = parseSettings({ ...body, writePaths: '', recovery: undefined }, protectedOrigins);
      const url = policy.origin + policy.startPaths[0];
      if (!browser) return { status: 'worker_unconfigured' };
      return browser.check({ url, policy, inspectForms: !policy.login });
    },
  };
}
