/**
 * 把网页引用的本地文件 (图片 / 样式 / 脚本 / 字体) 打进同一个 HTML —— 单文件就能带走。
 *
 * 两个用处:
 *   1. 预览: iframe 是不透明源, 读不到网页旁边的 classroom-bg.png 这类相对路径, 不打包就是破图。
 *   2. 带走: 用户存到 U 盘、拷到会议室电脑双击打开 —— 只拷一个文件, 图片不能丢。
 *
 * 只动相对路径 (和本机绝对路径); http(s) / data: / # / 协议链接原样不动。读不到的保持原样, 不报错。
 */

import { filePathKey, normalizePath, resolveWorkspacePath } from '../../../utils/pathUtils';

const MIME: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  svg: 'image/svg+xml', ico: 'image/x-icon', avif: 'image/avif',
  css: 'text/css', js: 'text/javascript', mjs: 'text/javascript', json: 'application/json',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', mp4: 'video/mp4', webm: 'video/webm',
};

/** Per-file and total bounds keep malformed/generated pages from freezing the UI. */
const MAX_INLINE_BYTES = 12 * 1024 * 1024;
const MAX_TOTAL_BYTES = 24 * 1024 * 1024;
const MAX_FILES = 256;
const MAX_DEPTH = 12;

function decodeEntities(ref: string): string {
  return ref.replace(/&(?:amp|quot|apos|lt|gt|#\d+|#x[\da-f]+);/gi, entity => {
    const named: Record<string, string> = { '&amp;': '&', '&quot;': '"', '&apos;': "'", '&lt;': '<', '&gt;': '>' };
    if (named[entity.toLowerCase()]) return named[entity.toLowerCase()];
    const hex = /^&#x/i.test(entity);
    const code = parseInt(entity.slice(hex ? 3 : 2, -1), hex ? 16 : 10);
    return code <= 0x10ffff ? String.fromCodePoint(code) : entity;
  });
}

export function isLocalRef(ref: string): boolean {
  const r = decodeEntities(ref).trim();
  if (!r || r.startsWith('#') || r.startsWith('//')) return false;
  if (/^file:/i.test(r)) return true;
  return !/^[a-z][a-z0-9+.-]*:/i.test(r) || /^[a-z]:[\\/]/i.test(r);
}

export function mimeOf(ref: string): string | null {
  const ext = decodeEntities(ref).split(/[?#]/)[0].split('.').pop()?.toLowerCase() || '';
  return MIME[ext] ?? null;
}

export function resolveRef(baseDir: string, ref: string): string {
  let clean = decodeEntities(ref).trim().split(/[?#]/)[0];
  if (/^file:/i.test(clean)) {
    const url = new URL(clean);
    clean = (url.hostname && url.hostname !== 'localhost' ? '//' + url.hostname : '') + url.pathname;
    clean = clean.replace(/^\/([a-z]:\/)/i, '$1');
  }
  try { clean = decodeURIComponent(clean); } catch { /* A literal '%' in a local filename is legal. */ }
  if (/^\/(?!\/)/.test(clean) && /^[a-z]:[\\/]/i.test(baseDir)) clean = baseDir.slice(0, 2) + clean;
  const resolved = resolveWorkspacePath(clean, baseDir);
  return baseDir.includes('\\') && !baseDir.includes('/') ? resolved.replace(/\//g, '\\') : resolved;
}

const ATTR = /\b(src|href|poster)(\s*=\s*)(["'])(.*?)\3/gi;
const CSS_URL = /url\(\s*(["']?)([^"')]+)\1\s*\)/gi;
const CSS_IMPORT = /(@import\s+)(["'])(.*?)\2/gi;
const SRCSET = /\b(srcset)(\s*=\s*)(["'])(.*?)\3/gi;

function mapSrcset(value: string, map: (ref: string) => string): string {
  return value.replace(/(^|,\s*)(data:[^\s]+|[^,\s]+)(\s+[\d.]+[wx])?/g,
    (all, prefix, ref, descriptor) => prefix + map(ref) + (descriptor || ''));
}

/** Shared by HTML attributes, inline CSS, linked CSS and quoted CSS @imports. */
export function collectLocalRefs(html: string): string[] {
  const out = new Set<string>();
  const add = (ref: string) => { if (isLocalRef(ref) && mimeOf(ref)) out.add(ref); return ref; };
  for (const m of html.matchAll(ATTR)) add(m[4]);
  for (const m of html.matchAll(CSS_URL)) add(m[2]);
  for (const m of html.matchAll(CSS_IMPORT)) add(m[3]);
  for (const m of html.matchAll(SRCSET)) mapSrcset(m[4], add);
  return [...out];
}

export function replaceRefs(html: string, map: Map<string, string>): string {
  const value = (ref: string) => map.get(ref) ?? ref;
  return html
    .replace(ATTR, (all, a, eq, q, ref) => a + eq + q + value(ref) + q)
    .replace(CSS_URL, (all, q, ref) => 'url(' + q + value(ref) + q + ')')
    .replace(CSS_IMPORT, (all, prefix, q, ref) => prefix + q + value(ref) + q)
    .replace(SRCSET, (all, a, eq, q, refs) => a + eq + q + mapSrcset(refs, value) + q);
}

type ReadBase64 = (absPath: string) => Promise<string | null>;
export interface InlineAssetsResult { html: string; inlined: number; missing: string[] }

function decodeBase64(text: string): string {
  return new TextDecoder().decode(Uint8Array.from(atob(text), ch => ch.charCodeAt(0)));
}

function encodeBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}

/** Every read still goes through the host's existing read capability/sensitive-path checks. */
export async function inlineLocalAssets(html: string, baseDir: string, readBase64: ReadBase64): Promise<InlineAssetsResult> {
  const missing = new Set<string>();
  const cache = new Map<string, string | null>();
  let bytes = 0;
  let inlined = 0;
  const rewrite = async (source: string, directory: string, ancestors: Set<string>): Promise<string> => {
    const replacements = new Map<string, string>();
    for (const ref of collectLocalRefs(source)) {
      try {
        const absolute = resolveRef(directory, ref);
        const key = filePathKey(absolute);
        if (ancestors.has(key) || ancestors.size >= MAX_DEPTH) { missing.add(ref); continue; }
        if (!cache.has(key)) {
          if (cache.size >= MAX_FILES || bytes >= MAX_TOTAL_BYTES) { missing.add(ref); continue; }
          cache.set(key, null);
          let b64 = await readBase64(absolute);
          if (!b64 || b64.length * 0.75 > MAX_INLINE_BYTES || bytes + b64.length * 0.75 > MAX_TOTAL_BYTES) {
            missing.add(ref); continue;
          }
          bytes += b64.length * 0.75;
          const mime = mimeOf(ref);
          if (mime === 'text/css') {
            const parents = new Set(ancestors).add(key);
            b64 = encodeBase64(await rewrite(decodeBase64(b64), dirOf(absolute), parents));
            if (b64.length * 0.75 > MAX_INLINE_BYTES) { missing.add(ref); continue; }
          }
          cache.set(key, 'data:' + mime + ';base64,' + b64);
          inlined++;
        }
        const data = cache.get(key);
        if (data) {
          const hash = ref.indexOf('#');
          replacements.set(ref, data + (hash >= 0 ? ref.slice(hash) : ''));
        } else missing.add(ref);
      } catch { missing.add(ref); }
    }
    return replaceRefs(source, replacements);
  };
  if (!baseDir) return { html, inlined: 0, missing: [] };
  return { html: await rewrite(html, baseDir, new Set()), inlined, missing: [...missing] };
}

export function dirOf(filePath: string): string {
  return resolveWorkspacePath('..', normalizePath(filePath));
}
