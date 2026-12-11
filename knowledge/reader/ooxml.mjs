import { posix } from 'node:path';
import { crc32, inflateRawSync } from 'node:zlib';

const utf8 = new TextDecoder('utf-8', { fatal: true });
const MiB = 1024 * 1024;
const packageRelationships = 'http://schemas.openxmlformats.org/package/2006/relationships';
const asciiLower = (value) => value.replace(/[A-Z]/gu, (char) => char.toLowerCase());
const unsafeTarget = /[%?#:\x00-\x1f\\]/u;
const isAbsolutePartName = (name) => name.startsWith('/') && !unsafeTarget.test(name) &&
  name.slice(1).split('/').every((segment) => segment && segment !== '.' && segment !== '..');

function requirePackage(condition) {
  if (!condition) throw new Error('Unsupported or invalid Office package');
}

// Read the exact, bounded XML parts we need in memory. Never extract a file or follow a link.
export function openPackage(bytes) {
  const u16 = (offset) => bytes.readUInt16LE(offset);
  const u32 = (offset) => bytes.readUInt32LE(offset);
  let end = bytes.length - 22;
  const earliestEnd = Math.max(0, end - 65535);
  while (end >= earliestEnd && (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== bytes.length)) end--;
  requirePackage(end >= earliestEnd && u16(end + 4) === 0 && u16(end + 6) === 0);
  const count = u16(end + 10);
  const start = u32(end + 16);
  requirePackage(count > 0 && count <= 10000 && count === u16(end + 8) && start + u32(end + 12) === end);
  const entries = new Map();
  const equivalentNames = new Set();
  let cursor = start;
  for (let n = 0; n < count; n++) {
    requirePackage(cursor + 46 <= end && u32(cursor) === 0x02014b50);
    const nameStart = cursor + 46;
    const nameEnd = nameStart + u16(cursor + 28);
    const next = nameEnd + u16(cursor + 30) + u16(cursor + 32);
    requirePackage(next <= end && u16(cursor + 34) === 0);
    const name = utf8.decode(bytes.subarray(nameStart, nameEnd));
    const logicalName = asciiLower(name);
    requirePackage(name.length > 0 && !/[\\:\x00-\x1f]/u.test(name) && !name.startsWith('/') &&
      !name.split('/').some((part) => part === '.' || part === '..') && !equivalentNames.has(logicalName));
    equivalentNames.add(logicalName);
    entries.set(name, {
      nameBytes: bytes.subarray(nameStart, nameEnd),
      flags: u16(cursor + 8), method: u16(cursor + 10), crc: u32(cursor + 16),
      packed: u32(cursor + 20), size: u32(cursor + 24), local: u32(cursor + 42),
    });
    cursor = next;
  }
  requirePackage(cursor === end && entries.has('[Content_Types].xml'));
  let sizeRead = 0;
  const parsed = new Map();

  return {
    xml(name) {
      if (parsed.has(name)) return parsed.get(name);
      const entry = entries.get(name);
      if (!entry) return null;
      const { local, flags, method, packed, size, crc, nameBytes } = entry;
      requirePackage((flags & ~(0x0800 | 0x000e)) === 0 && [0, 8].includes(method) &&
        size > 0 && size <= 8 * MiB && sizeRead + size <= 32 * MiB &&
        local + 30 <= start && u32(local) === 0x04034b50 &&
        u16(local + 6) === flags && u16(local + 8) === method);
      const nameEnd = local + 30 + u16(local + 26);
      const dataStart = nameEnd + u16(local + 28);
      const dataEnd = dataStart + packed;
      requirePackage(dataEnd <= start && bytes.subarray(local + 30, nameEnd).equals(nameBytes));
      if (!(flags & 8)) {
        requirePackage(u32(local + 14) === crc && [packed, 0xffffffff].includes(u32(local + 18)) &&
          [size, 0xffffffff].includes(u32(local + 22)));
      }
      sizeRead += size;
      const data = bytes.subarray(dataStart, dataEnd);
      const xml = method === 8 ? inflateRawSync(data, { maxOutputLength: size }) : data;
      requirePackage(xml.length === size && crc32(xml) === crc);
      const root = parseXml(utf8.decode(xml));
      parsed.set(name, root);
      return root;
    },
  };
}

const standardEntities = new Map([['amp', '&'], ['lt', '<'], ['gt', '>'], ['apos', "'"], ['quot', '"']]);

function xmlValue(text) {
  return text.replace(/&(?:amp|lt|gt|apos|quot|#\d+|#x[\da-f]+);|&/giu, (match) => {
    const value = match.slice(1, -1);
    if (standardEntities.has(value)) return standardEntities.get(value);
    requirePackage(/^#(?:\d+|x[\da-f]+)$/u.test(value));
    const code = value.startsWith('#x') ? Number.parseInt(value.slice(2), 16) : Number(value.slice(1));
    requirePackage(code === 9 || code === 10 || code === 13 ||
      (code >= 32 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) && code !== 0xfffe && code !== 0xffff));
    return String.fromCodePoint(code);
  });
}

// Restricted XML syntax for OOXML. DTDs and entities defined by the file are refused.
export function parseXml(input) {
  const xml = input.replace(/\r\n?/gu, '\n');
  requirePackage(!/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/u.test(xml));
  const token = /<!--[^]*?-->|<\?xml\s+[^]*?\?>|<\/?[a-z_][\w.:-]*(?:[^<>"']|"[^"]*"|'[^']*')*>|[^<]+/giy;
  const qualifiedName = /^[a-z_][\w.-]*(?::[a-z_][\w.-]*)?$/iu;
  const nameParts = (name) => {
    requirePackage(qualifiedName.test(name));
    const parts = name.split(':');
    return parts.length === 2 ? parts : ['', name];
  };
  const document = { ns: new Map([['xml', 'http://www.w3.org/XML/1998/namespace']]), children: [] };
  const stack = [document];
  let offset = 0;
  let nodes = 0;
  while (offset < xml.length) {
    const match = token.exec(xml)?.[0];
    requirePackage(match);
    const parent = stack.at(-1);
    const tokenStart = offset;
    offset = token.lastIndex;
    if (match.startsWith('<!--')) continue;
    if (match.startsWith('<?xml')) {
      requirePackage(tokenStart === 0 && !/encoding\s*=\s*["'](?!UTF-8["'])/iu.test(match));
      continue;
    }
    if (!match.startsWith('<')) {
      requirePackage(parent !== document || !match.trim());
      if (parent !== document) parent.children.push(xmlValue(match));
      continue;
    }
    if (match.startsWith('</')) {
      requirePackage(stack.length > 1 && parent.rawName === match.slice(2, -1).trim());
      stack.pop();
      continue;
    }
    const empty = match.endsWith('/>');
    const element = match.slice(1, empty ? -2 : -1);
    const rawName = /^\S+/u.exec(element)?.[0];
    const [prefix, name] = nameParts(rawName);
    const attribs = new Map();
    const ns = new Map(parent.ns);
    const attr = /\s+([a-z_][\w.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/giy;
    attr.lastIndex = rawName.length;
    while (element.slice(attr.lastIndex).trim()) {
      const pair = attr.exec(element);
      requirePackage(pair && attribs.size < 256 && !attribs.has(pair[1]) && !/[<]/u.test(pair[2] ?? pair[3]));
      const value = xmlValue((pair[2] ?? pair[3]).replace(/[\n\t]/gu, ' '));
      attribs.set(pair[1], value);
      if (pair[1] === 'xmlns') ns.set('', value);
      if (pair[1].startsWith('xmlns:')) ns.set(pair[1].slice(6), value);
    }
    requirePackage(ns.size <= 128 && (!prefix || ns.has(prefix)));
    const values = new Map();
    for (const [key, value] of attribs) {
      if (key === 'xmlns' || key.startsWith('xmlns:')) continue;
      const [qualifier, local] = nameParts(key);
      requirePackage(!qualifier || ns.has(qualifier));
      const expanded = (qualifier ? ns.get(qualifier) : '') + '|' + local;
      requirePackage(!values.has(expanded));
      values.set(expanded, value);
    }
    const node = { name, rawName, space: ns.get(prefix) ?? '', ns, values, children: [] };
    requirePackage(++nodes <= 150000 && stack.length < 128);
    parent.children.push(node);
    if (!empty) stack.push(node);
  }
  requirePackage(stack.length === 1 && document.children.length === 1);
  return document.children[0];
}

export const elements = (node) => node?.children.filter((value) => typeof value !== 'string') ?? [];
export const children = (node, name, space = node?.space) =>
  elements(node).filter((item) => item.name === name && item.space === space);
export const child = (node, name, space = node?.space) => children(node, name, space)[0];
export const attr = (node, name, space = '') => node?.values.get(space + '|' + name);
export const plain = (node) => {
  requirePackage(!elements(node).length);
  return node?.children.join('') ?? '';
};

export function relationships(pkg, part = '', { optional = false } = {}) {
  const dir = part ? posix.dirname(part) : '';
  const path = part ? posix.join(dir, '_rels', posix.basename(part) + '.rels') : '_rels/.rels';
  const root = pkg.xml(path);
  if (!root && optional) return new Map();
  requirePackage(root?.name === 'Relationships' && root.space === packageRelationships);
  const list = new Map();
  for (const rel of children(root, 'Relationship')) {
    const id = attr(rel, 'Id');
    const target = attr(rel, 'Target');
    const type = attr(rel, 'Type');
    requirePackage(id && type && target && !list.has(id));
    if (attr(rel, 'TargetMode') === 'External') {
      list.set(id, { type, part: null });
      continue;
    }
    const absolute = target.startsWith('/');
    const internal = absolute ? target.slice(1) : posix.join(dir, target);
    const safe = absolute ? isAbsolutePartName(target) :
      !unsafeTarget.test(target) && internal !== '..' && !internal.startsWith('../');
    list.set(id, { type, part: safe ? internal : null });
  }
  return list;
}

function mediaTypeDeclarations(root, element, attribute) {
  const declarations = new Map();
  for (const item of children(root, element)) {
    const label = attr(item, attribute);
    const type = attr(item, 'ContentType');
    requirePackage(label && type && (element !== 'Override' || isAbsolutePartName(label)));
    const name = asciiLower(label);
    requirePackage(!declarations.has(name));
    declarations.set(name, type);
  }
  return declarations;
}

export function officePart(pkg, format) {
  const candidates = [...relationships(pkg).values()].filter(({ type }) =>
    /^http:\/\/(?:schemas\.openxmlformats\.org\/officeDocument\/2006|purl\.oclc\.org\/ooxml\/officeDocument)\/relationships\/officeDocument$/u.test(type));
  requirePackage(candidates.length === 1 && candidates[0].part);
  const { part } = candidates[0];
  const types = pkg.xml('[Content_Types].xml');
  const space = 'http://schemas.openxmlformats.org/package/2006/content-types';
  requirePackage(types?.name === 'Types' && types.space === space);
  const overrides = mediaTypeDeclarations(types, 'Override', 'PartName');
  const defaults = mediaTypeDeclarations(types, 'Default', 'Extension');
  const extension = /\.([^.]+)$/u.exec(posix.basename(part))?.[1] ?? '';
  const mediaType = overrides.get('/' + asciiLower(part)) ?? defaults.get(asciiLower(extension));
  const standard = format === 'word' ? 'wordprocessingml.document' : 'spreadsheetml.sheet';
  requirePackage(mediaType === 'application/vnd.openxmlformats-officedocument.' + standard + '.main+xml');
  return part;
}
