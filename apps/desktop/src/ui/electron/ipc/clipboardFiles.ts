/**
 * 原生系统剪贴板文件列表读取 (Cmd+C / Ctrl+C 复制文件 → 聊天框 Cmd+V / Ctrl+V 直接粘贴)。
 *
 * 为什么不能只靠浏览器 DOM ClipboardEvent.clipboardData:
 *   macOS 访达按 Cmd+C 复制文件 (如 .doc / .pdf / .ts / 文件夹) 时,
 *   Chromium 的 paste 事件往往不给真正的 File, 要么只给纯文本文件名 (没路径),
 *   要么只给一张访达图标 PNG。真正的文件路径在系统剪贴板的 NSFilenamesPboardType /
 *   public.file-url (macOS)、CF_HDROP / FileNameW (Windows)、text/uri-list (Linux)。
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isSensitiveReadPath } from '../../shared/localReadPolicy.js';

export interface ClipboardFileEntry {
  path: string;
  name: string;
  size: number;
  isDirectory: boolean;
}

export interface ClipboardReaderLike {
  has(format: string): boolean;
  read(format: string): string;
  readBuffer(format: string): Buffer;
}

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/** 解析 macOS NSFilenamesPboardType (XML plist 或 bplist00) 里的路径列表 */
export function parseMacPlistFilePaths(buf: Buffer): string[] {
  if (!buf || buf.length === 0) return [];
  let xml = '';
  if (buf.length >= 8 && buf.subarray(0, 8).toString('ascii') === 'bplist00') {
    try {
      xml = execFileSync('plutil', ['-convert', 'xml1', '-o', '-', '-'], {
        input: buf,
        timeout: 1000,
        maxBuffer: 4 * 1024 * 1024,
      }).toString('utf8');
    } catch {
      return [];
    }
  } else {
    xml = buf.toString('utf8');
  }
  const out: string[] = [];
  const re = /<string>([\s\S]*?)<\/string>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    const decoded = decodeXmlEntities(m[1]!).trim();
    if (decoded) out.push(decoded);
  }
  return out;
}

/** 解析 file:// URL 列表 (macOS public.file-url / Linux text/uri-list / gnome-copied-files) */
export function parseFileUrlList(raw: string): string[] {
  if (!raw) return [];
  const out: string[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.replace(/\0+$/g, '').trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed === 'copy' || trimmed === 'cut') continue;
    if (!/^file:\/\//i.test(trimmed)) continue;
    if (/^file:\/\/\/\.file\/id=/i.test(trimmed)) continue;
    try {
      const p = fileURLToPath(trimmed);
      if (p) out.push(p);
    } catch {
      try {
        let p = decodeURIComponent(trimmed.replace(/^file:\/\/(localhost)?/i, ''));
        if (/^\/[a-zA-Z]:[\\/]/.test(p)) p = p.slice(1);
        if (p) out.push(p);
      } catch {
        /* ignore malformed URI */
      }
    }
  }
  return out;
}

/** 解析 Windows CF_HDROP (DROPFILES 头 + UTF-16LE / ANSI 双 0 结尾路径表) */
export function parseWinDropFiles(buf: Buffer): string[] {
  if (!buf || buf.length < 20) return [];
  const offset = buf.readUInt32LE(0);
  const isWide = buf.readUInt32LE(16) !== 0;
  if (offset < 20 || offset >= buf.length) return [];
  const payload = buf.subarray(offset);
  const raw = isWide ? payload.toString('utf16le') : payload.toString('latin1');
  const out: string[] = [];
  for (const part of raw.split('\0')) {
    if (!part) break;
    out.push(part);
  }
  return out;
}

/** 解析 Windows FileNameW (单个 UTF-16LE 路径) */
export function parseWinFileNameW(buf: Buffer): string[] {
  if (!buf || buf.length < 2) return [];
  const raw = buf.toString('utf16le');
  const nul = raw.indexOf('\0');
  const first = (nul >= 0 ? raw.slice(0, nul) : raw).trim();
  return first ? [first] : [];
}

/** 从 Electron clipboard 读取当前复制的本机文件路径 (去重) */
export function readNativeClipboardFilePaths(
  clip: ClipboardReaderLike,
  platform: NodeJS.Platform = process.platform,
): string[] {
  let candidates: string[] = [];
  try {
    if (platform === 'darwin') {
      if (clip.has('NSFilenamesPboardType')) {
        candidates = parseMacPlistFilePaths(clip.readBuffer('NSFilenamesPboardType'));
      }
      if (candidates.length === 0 && clip.has('public.file-url')) {
        candidates = parseFileUrlList(clip.read('public.file-url'));
      }
    } else if (platform === 'win32') {
      if (clip.has('CF_HDROP')) {
        candidates = parseWinDropFiles(clip.readBuffer('CF_HDROP'));
      }
      if (candidates.length === 0 && clip.has('FileNameW')) {
        candidates = parseWinFileNameW(clip.readBuffer('FileNameW'));
      }
    } else {
      if (clip.has('x-special/gnome-copied-files')) {
        candidates = parseFileUrlList(clip.readBuffer('x-special/gnome-copied-files').toString('utf8'));
      }
      if (candidates.length === 0 && clip.has('text/uri-list')) {
        candidates = parseFileUrlList(clip.readBuffer('text/uri-list').toString('utf8'));
      }
    }
  } catch {
    return [];
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of candidates) {
    const norm = p.trim();
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    out.push(norm);
  }
  return out;
}

/** 校验路径存在且非凭据敏感路径, 返回可用于附件条的元信息 */
export function statLocalFilePaths(
  paths: readonly string[],
  platform: NodeJS.Platform = process.platform,
): ClipboardFileEntry[] {
  const home = homedir();
  const out: ClipboardFileEntry[] = [];
  const seen = new Set<string>();
  for (const raw of paths) {
    const trimmed = String(raw ?? '').trim();
    if (!trimmed) continue;
    const abs = path.resolve(trimmed);
    if (seen.has(abs)) continue;
    seen.add(abs);
    if (isSensitiveReadPath(abs, home, platform)) continue;
    try {
      const real = fs.realpathSync(abs);
      if (isSensitiveReadPath(real, home, platform)) continue;
      const st = fs.statSync(abs);
      if (!st.isFile() && !st.isDirectory()) continue;
      out.push({
        path: abs,
        name: path.basename(abs) || abs,
        size: st.isDirectory() ? 0 : st.size,
        isDirectory: st.isDirectory(),
      });
    } catch {
      /* path doesn't exist or inaccessible */
    }
  }
  return out;
}
