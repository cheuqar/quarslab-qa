import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = realpathSync(fileURLToPath(new URL('../', import.meta.url)));
const trackedPaths = execFileSync('git', ['ls-files', '--cached', '-z'], { cwd: root, encoding: 'utf8' });
const nonLatin = /(?!\p{Script_Extensions=Latin})\p{Letter}/u;
const obsoleteDocLocale = /\.zh-Hant\.md\b/iu;
const decoder = new TextDecoder('utf-8', { fatal: true });
let findings = 0;

function inspect(location, content) {
  const reasons = [
    nonLatin.test(content) && 'non-Latin letters',
    obsoleteDocLocale.test(content) && 'obsolete localized document path',
  ].filter(Boolean);
  if (!reasons.length) return;
  console.log(`${location}: ${reasons.join(', ')}`);
  findings++;
}

for (const path of new Set(trackedPaths.split('\0').filter(Boolean))) {
  inspect(`path ${path}`, path);
  const filename = resolve(root, path);
  try {
    if (!lstatSync(filename).isFile()) continue;
  } catch (error) {
    if (error.code === 'ENOENT') continue;
    throw error;
  }
  const local = relative(root, realpathSync(filename));
  if (isAbsolute(local) || local === '..' || local.startsWith('..' + sep)) continue;
  const bytes = readFileSync(filename);
  if (bytes.includes(0)) continue;
  let content;
  try {
    content = decoder.decode(bytes);
  } catch {
    continue;
  }
  for (const [index, line] of content.split(/\r\n|\n|\r/u).entries()) {
    inspect(`${path}:${index + 1}`, line);
  }
}

console.log(`${findings} candidate locations in tracked files and paths. Review intentional multilingual matching, fixtures, and legal originals in context.`);
console.log('This inventory flags candidate text for review. It cannot determine whether Latin-script prose is English.');
