import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { access, lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const source = fileURLToPath(new URL('../', import.meta.url));
const [major, minor] = process.versions.node.split('.').map(Number);
const platform = process.platform + '-' + process.arch;
const windows = process.platform === 'win32';
const runtimeFile = 'release.json';
const userDir = windows ? process.env.LOCALAPPDATA : join(homedir(), 'Library', 'Application Support');
const profileOverride = process.env.QUARSLAB_QA_SOURCE_PROFILE;

process.umask(0o077);

async function privateDirectory(path) {
  await mkdir(path, { recursive: true, mode: 0o700 });
  const directory = await lstat(path);
  if (!directory.isDirectory() || process.getuid && (directory.uid !== process.getuid() || (directory.mode & 0o077) !== 0)) {
    throw new Error('Choose a real source profile directory that only the current user can access.');
  }
}

async function sourceFiles() {
  const root = await realpath(source);
  const paths = JSON.parse(await readFile(join(root, 'personal', 'source-files.json'), 'utf8'));
  return Promise.all(paths.map(async name => {
    if (!/^(?:[\w-]+\/)+[\w-]+(?:[.][\w-]+)+$/u.test(name)) throw new Error('The source file manifest is invalid.');
    const path = join(root, name);
    const resolved = relative(root, await realpath(path));
    if (resolved.startsWith('..' + sep) || isAbsolute(resolved) || !(await lstat(path)).isFile()) {
      throw new Error('Restore the regular source file before starting: ' + name);
    }
    return { name, bytes: await readFile(path) };
  }));
}

function dependencyEnvironment() {
  const names = /^(home|path|user|logname|lang|lc_all|tmpdir|tmp|temp|systemroot|windir|systemdrive|userprofile|localappdata|appdata|comspec|programfiles(?:\(x86\))?|pathext)$/iu;
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => names.test(key)));
}

async function run(command, args, options, failure) {
  await new Promise((resolve, reject) => {
    const child = spawn(command, args, { ...options, stdio: 'inherit', windowsHide: true });
    child.once('error', () => reject(new Error(failure)));
    child.once('exit', code => code === 0 ? resolve() : reject(new Error(failure)));
  });
}

async function installChromium(stage, browser, pins, env) {
  const { chromePlatform, chromeSha256 } = pins.platforms[platform];
  const filename = 'chrome-headless-shell-' + chromePlatform + '.zip';
  const url = 'https://cdn.playwright.dev/builds/cft/' + pins.chrome + '/' + chromePlatform + '/' + filename;
  const archive = join(stage, filename);
  const hash = createHash('sha256');
  console.log('Downloading the pinned Chromium browser from Playwright.');
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(20 * 60_000) });
    if (!response.ok || !response.body) throw new Error();
    const checksum = new Transform({ transform(bytes, _encoding, done) { hash.update(bytes); done(null, bytes); } });
    await pipeline(Readable.fromWeb(response.body), checksum, createWriteStream(archive, { flags: 'wx' }));
  } catch {
    throw new Error('Could not download the pinned Chromium. Check your connection and available disk space, then run the command again.');
  }
  if (hash.digest('hex') !== chromeSha256) throw new Error('The downloaded Chromium archive did not match its pinned SHA-256.');

  const destination = join(stage, browser);
  await mkdir(destination, { recursive: true });
  const failure = 'Could not extract the verified Chromium archive. Check the available disk space and OS extraction tools.';
  if (windows) {
    const tar = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe');
    await run(tar, ['-xf', archive, '-C', destination], { env }, failure);
  } else {
    await run('/usr/bin/unzip', ['-q', archive, '-d', destination], { env }, failure);
  }
  await rm(archive);
}

async function prepare(cache, tree, files, pins) {
  const target = join(cache, tree);
  const manifest = join('runtime', runtimeFile);
  const browser = join('runtime', 'browsers', 'chromium_headless_shell-' + pins.chromeRevision);
  async function ready() {
    const saved = await readFile(join(target, manifest), 'utf8').then(JSON.parse, () => null);
    if (saved?.tree !== tree || saved.platform !== platform || saved.node !== process.versions.node) return false;
    return access(join(target, browser)).then(() => true, () => false);
  }
  if (await ready()) return target;

  const stage = await mkdtemp(join(cache, 'setup-'));
  try {
    for (const { name, bytes } of files) {
      const destination = join(stage, name);
      await mkdir(dirname(destination), { recursive: true });
      await writeFile(destination, bytes, { flag: 'wx' });
    }

    const cwd = join(stage, 'workers', 'browser');
    const runtime = join(stage, 'runtime');
    await mkdir(runtime);
    const npmConfig = join(runtime, 'npmrc');
    const npmGlobalConfig = join(runtime, 'npmrc-global');
    await writeFile(npmConfig, '');
    await writeFile(npmGlobalConfig, '');
    const npmArgs = ['ci', '--ignore-scripts', '--omit=dev', '--no-audit', '--no-fund', '--no-update-notifier',
      '--registry=https://registry.npmjs.org/', '--cache=' + join(cache, 'npm'),
      '--userconfig=' + npmConfig, '--globalconfig=' + npmGlobalConfig];
    const env = dependencyEnvironment();
    const npmError = 'Could not install pinned dependencies. Check that npm is installed with Node.js and the public npm registry is reachable, then run the command again.';
    console.log('Installing the pinned browser tools for this checkout.');
    if (windows) {
      const npm = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
      await run(process.execPath, [npm, ...npmArgs], { cwd, env }, npmError);
    } else {
      await run('npm', npmArgs, { cwd, env }, npmError);
    }
    const installed = JSON.parse(await readFile(join(cwd, 'node_modules', 'playwright-core', 'browsers.json'), 'utf8'));
    const chromium = installed.browsers.find(browser => browser.name === 'chromium-headless-shell');
    if (chromium?.revision !== pins.chromeRevision || chromium.browserVersion !== pins.chrome) {
      throw new Error('The locked Playwright browser does not match the revision pinned by this checkout.');
    }
    await installChromium(stage, browser, pins, env);
    await writeFile(join(stage, manifest), JSON.stringify({ tree, platform, node: process.versions.node,
      chromeRevision: pins.chromeRevision }), { flag: 'wx' });

    try {
      await rename(stage, target);
    } catch (error) {
      if (!await ready()) throw error;
    }
    return target;
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

async function launch(args, profile) {
  const command = args[0] === 'stop' ? args.shift() : 'start';
  const goOptions = args.filter(value => value.startsWith('--go-config='));
  const gitOptions = args.filter(value => value.startsWith('--git-config='));
  if (args.some(value => value !== '--no-open' && !/^--(?:demo-)?port=\d{1,5}$/u.test(value)
      && !value.startsWith('--go-config=') && !value.startsWith('--git-config=')) ||
      goOptions.length > 1 || gitOptions.length > 1 || (command === 'stop' && args.length)) {
    throw new Error('Run node personal/start-source.mjs [--no-open] [--port=3080] [--demo-port=3082] [--go-config=<absolute path>] [--git-config=<absolute path>], or add stop with no options.');
  }
  if (gitOptions.length && !isAbsolute(gitOptions[0].slice('--git-config='.length))) {
    throw new Error('Use an absolute path to your private Git settings with --git-config.');
  }
  if (goOptions.length && !isAbsolute(goOptions[0].slice('--go-config='.length))) {
    throw new Error('Use an absolute path to your private OpenCode CLI settings with --go-config.');
  }
  process.env.QUARSLAB_QA_PROFILE = profile;
  delete process.env.QUARSLAB_QA_OPENCODE_CONFIG;
  delete process.env.QUARSLAB_QA_WEKNORA_CONFIG;
  if (command === 'stop') {
    const launcher = join(source, 'personal', 'launcher.mjs');
    process.argv = [process.execPath, launcher, command];
    await import(pathToFileURL(launcher));
    return;
  }

  const pins = JSON.parse(await readFile(join(source, 'personal', 'package-pins.json'), 'utf8'));
  if (!Object.hasOwn(pins.platforms, platform)) throw new Error('Use a supported Apple silicon or Intel Mac, or Windows x64.');
  await privateDirectory(profile);
  const cache = join(profile, 'source-runtime');
  await privateDirectory(cache);
  const files = await sourceFiles();
  const hash = createHash('sha256').update(JSON.stringify([platform, process.versions.node]));
  for (const { name, bytes } of files) hash.update(name).update('\0').update(String(bytes.length)).update('\0').update(bytes);
  const runtime = await prepare(cache, hash.digest('hex'), files, pins);
  const launcher = join(runtime, 'personal', 'launcher.mjs');
  process.argv = [process.execPath, launcher, command, '--demo', ...args];
  await import(pathToFileURL(launcher));
}

try {
  if (major < 22 || major === 22 && minor < 13) throw new Error('Install Node.js 22.13 or newer with npm to start from source.');
  if ((!profileOverride && !userDir) || !isAbsolute(profileOverride ?? userDir)) {
    throw new Error('Use an absolute path for the local quarslab QA source profile.');
  }
  await launch(process.argv.slice(2), profileOverride || join(userDir, 'quarslab QA Source'));
} catch (error) {
  console.error('quarslab QA: ' + (error.code === 'ENOENT' ? 'Run from a complete checkout or unpacked source archive.' : error.message));
  process.exitCode = 1;
}
