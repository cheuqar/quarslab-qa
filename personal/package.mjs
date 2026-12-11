import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const source = fileURLToPath(new URL('../', import.meta.url));
const git = (...args) => execFileSync('git', args, { cwd: source, maxBuffer: 8 * 1024 * 1024 });
const [platform, output, ref = 'HEAD'] = process.argv.slice(2);
const object = git('rev-parse', '--verify', '--end-of-options', ref + '^{}').toString().trim();
const commit = git('cat-file', '-t', object).toString().trim() === 'commit' ? object : undefined;
const tree = git('rev-parse', '--verify', object + '^{tree}').toString().trim();
const sourceEntries = new Map(git('ls-tree', '-rz', tree).toString().split('\0').filter(Boolean).map(entry => {
  const [metadata, name] = entry.split('\t');
  const [mode, type, object] = metadata.split(' ');
  return [name, { mode, type, object }];
}));
function blob(relative) {
  const entry = sourceEntries.get(relative);
  if (entry?.type !== 'blob' || !['100644', '100755'].includes(entry.mode)) {
    throw new Error(`Expected a regular tracked file: ${relative}`);
  }
  return { bytes: git('cat-file', 'blob', entry.object), mode: entry.mode === '100755' ? 0o755 : 0o644 };
}
const pins = JSON.parse(blob('personal/package-pins.json').bytes);
const lock = JSON.parse(blob('workers/browser/package-lock.json').bytes);
const { productName, projectOwner } = JSON.parse(blob('package.json').bytes);
if (!Object.hasOwn(pins.platforms, platform) || !output) {
  console.error(`Usage: node personal/package.mjs <${Object.keys(pins.platforms).join('|')}> <output-directory> [git-ref-or-tree]`);
  process.exit(1);
}
if (!productName || !projectOwner) {
  throw new Error('Use the packager from the selected revision to build an earlier preview.');
}

const destination = resolve(output);
const downloads = join(destination, '.downloads');
mkdirSync(downloads, { recursive: true, mode: 0o700 });
const selected = pins.platforms[platform];
const windows = platform === 'win32-x64';
const name = `quarslab-qa-personal-p5-ab-preview-${platform}`;
const stage = mkdtempSync(join(destination, '.pack-'));
const bundle = join(stage, name);
const nodeArchive = `node-v${pins.node}-${selected.nodeFile}`;
const chromeArchive = `chrome-headless-shell-${selected.chromePlatform}.zip`;
const inventory = [];

function command(file, args, cwd = source) {
  execFileSync(file, args, { cwd, stdio: 'inherit' });
}

async function digest(file, algorithm, encoding = 'hex') {
  const hash = createHash(algorithm);
  for await (const bytes of createReadStream(file)) hash.update(bytes);
  return hash.digest(encoding);
}

async function download(url, file, expected, algorithm = 'sha256', encoding = 'hex') {
  const cached = join(downloads, file);
  if (existsSync(cached) && await digest(cached, algorithm, encoding) === expected) return cached;
  const incoming = join(stage, file);
  command('curl', ['--fail', '--silent', '--show-error', '--location', '--proto', '=https',
    '--retry', '2', '--max-time', '600', '--output', incoming, url]);
  if (await digest(incoming, algorithm, encoding) !== expected) throw new Error(`Checksum mismatch for ${file}`);
  renameSync(incoming, cached);
  return cached;
}

function copy(relative, target = relative) {
  const input = blob(relative);
  const bytes = target.endsWith('.cmd') ? Buffer.from(input.bytes.toString().replace(/\r?\n/gu, '\r\n')) : input.bytes;
  mkdirSync(dirname(join(bundle, target)), { recursive: true });
  writeFileSync(join(bundle, target), bytes, { mode: input.mode });
  inventory.push({ source: relative, path: target, sha256: createHash('sha256').update(bytes).digest('hex') });
}

function copyProduct() {
  // Top-level runtime allowlist. Tests, data, CI, docs and Git metadata are outside it.
  // Explicitly review new source-directory entries before a public release.
  for (const relative of sourceEntries.keys()) {
    if (!/^(?:apps\/hub|engine|adapters|knowledge|examples\/(?:expenses|loans)|workers\/browser)\/(?:[\w-]+\/)*[\w.-]+\.(?:mjs|js|html|css|json|md)$/u.test(relative) ||
      /(?:\/test(?:s)?\/|\.test\.)/u.test(relative)) continue;
    copy(relative);
  }
  for (const file of ['launcher.mjs', 'managed.mjs']) copy(`personal/${file}`);
  copy('personal/README.md', 'README.md');
  if (sourceEntries.has('LICENSE')) {
    for (const file of ['LICENSE', 'NOTICE.md', 'deploy/third-party/Apache-2.0-Playwright.txt',
      'deploy/third-party/NOTICE-Playwright.txt', 'deploy/third-party/playwright-seccomp.json']) copy(file);
  }
  for (const action of ['Start QA', 'Stop QA', 'Start QA Demo']) {
    const filename = `${action}.${windows ? 'cmd' : 'command'}`;
    copy(`personal/${filename}`, filename);
  }
}

try {
  copyProduct();
  const nodeFile = await download(`https://nodejs.org/dist/v${pins.node}/${nodeArchive}`, nodeArchive, selected.nodeSha256);
  const runtime = join(bundle, 'runtime');
  mkdirSync(runtime);
  if (windows) {
    const prefix = nodeArchive.slice(0, -4);
    const unpacked = join(stage, 'node');
    mkdirSync(unpacked);
    command('unzip', ['-q', nodeFile, `${prefix}/node.exe`, `${prefix}/LICENSE`, '-d', unpacked]);
    for (const file of ['node.exe', 'LICENSE']) renameSync(join(unpacked, prefix, file), join(runtime, file));
  } else {
    const prefix = nodeArchive.slice(0, -7);
    command('tar', ['-xJf', nodeFile, '--strip-components', '1', '-C', runtime, `${prefix}/bin/node`, `${prefix}/LICENSE`]);
    renameSync(join(runtime, 'bin/node'), join(runtime, 'node'));
    rmSync(join(runtime, 'bin'), { recursive: true });
  }

  for (const dependency of ['playwright', 'playwright-core']) {
    const pinned = lock.packages[`node_modules/${dependency}`];
    const file = await download(pinned.resolved, basename(pinned.resolved), pinned.integrity.replace(/^sha512-/, ''), 'sha512', 'base64');
    const directory = join(bundle, 'workers/browser/node_modules', dependency);
    mkdirSync(directory, { recursive: true });
    command('tar', ['-xzf', file, '--strip-components', '1', '-C', directory]);
  }
  const browserDescriptor = JSON.parse(readFileSync(join(bundle, 'workers/browser/node_modules/playwright-core/browsers.json')))
    .browsers.find(browser => browser.name === 'chromium-headless-shell');
  if (browserDescriptor.revision !== pins.chromeRevision || browserDescriptor.browserVersion !== pins.chrome) {
    throw new Error('Update the browser archive pins for the version declared by Playwright.');
  }
  const chromeURL = `https://cdn.playwright.dev/builds/cft/${pins.chrome}/${selected.chromePlatform}/${chromeArchive}`;
  const chrome = await download(chromeURL, chromeArchive, selected.chromeSha256);
  const directory = join(runtime, 'browsers', `chromium_headless_shell-${pins.chromeRevision}`);
  mkdirSync(directory, { recursive: true });
  command('unzip', ['-q', chrome, '-d', directory]);

  const release = {
    product: productName, projectOwner, channel: 'private-p5-ab-preview', commit, tree, platform,
    node: pins.node, chrome: pins.chrome, chromeRevision: pins.chromeRevision,
    playwright: lock.packages['node_modules/playwright'].version, nodeSha256: selected.nodeSha256,
    chromeSha256: selected.chromeSha256, chromiumSource: chromeURL, inventory,
  };
  writeFileSync(join(bundle, 'runtime/release.json'), JSON.stringify(release, null, 2) + '\n');
  const archive = `${name}.zip`;
  command('zip', ['-qyr', join(stage, archive), name], stage);
  const checksum = await digest(join(stage, archive), 'sha256');
  if (existsSync(join(destination, archive)) || existsSync(join(destination, `${archive}.sha256`))) {
    throw new Error(`Archive already exists. Move ${archive} and its checksum before building another candidate.`);
  }
  renameSync(join(stage, archive), join(destination, archive));
  writeFileSync(join(destination, `${archive}.sha256`), `${checksum}  ${archive}\n`, { flag: 'wx' });
  console.log(join(destination, archive));
} finally {
  rmSync(stage, { recursive: true, force: true });
}
