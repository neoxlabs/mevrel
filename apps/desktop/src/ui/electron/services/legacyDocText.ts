/**
 * 老式 Word (.doc, Word 97–2003) 与常见「改了扩展名的 .doc」(RTF / HTML) 的本地文本抽取。
 *
 * 1. 先走纯 JS 解析 (OLE2 CFB WordDocument 流 / RTF / HTML), 零外部依赖、跨平台可用。
 * 2. 纯 JS 解析不了时 (极老 Word 6.0 / 边缘格式), macOS 回退系统自带的 `textutil -convert txt -stdout`。
 *
 * 供 `surface:legacy-doc-text` IPC (Word 预览 + 附件本地解析) 和移动端桥接共用。
 */

import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const ENDOFCHAIN = 0xfffffffe;
const FREESECT = 0xffffffff;

type CfbEntry = { name: string; type: number; start: number; size: number };

/** 读 OLE2 复合文件, 返回按名字取流的函数; 不是复合文件返回 null */
export function readCfb(buf: Buffer): ((name: string) => Buffer | null) | null {
  if (buf.length < 512 || buf.readUInt32LE(0) !== 0xe011cfd0 || buf.readUInt32LE(4) !== 0xe11ab1a1) return null;
  const sectorShift = buf.readUInt16LE(30);
  const miniShift = buf.readUInt16LE(32);
  if (sectorShift < 7 || sectorShift > 16 || miniShift < 4 || miniShift > sectorShift) return null;
  const sectorSize = 1 << sectorShift;
  const miniSize = 1 << miniShift;
  const firstDir = buf.readUInt32LE(48);
  const cutoff = buf.readUInt32LE(56);
  const firstMiniFat = buf.readUInt32LE(60);
  let difatNext = buf.readUInt32LE(68);
  let difatCount = buf.readUInt32LE(72);
  const sectorOffset = (id: number) => (id + 1) * sectorSize;

  const fatSectors: number[] = [];
  for (let i = 0; i < 109; i++) {
    const id = buf.readUInt32LE(76 + i * 4);
    if (id !== FREESECT && id !== ENDOFCHAIN) fatSectors.push(id);
  }
  const perSector = sectorSize / 4;
  const seenDifat = new Set<number>();
  while (difatNext !== ENDOFCHAIN && difatNext !== FREESECT && difatCount-- > 0 && !seenDifat.has(difatNext)) {
    seenDifat.add(difatNext);
    const off = sectorOffset(difatNext);
    if (off < 0 || off + sectorSize > buf.length) break;
    for (let i = 0; i < perSector - 1; i++) {
      const id = buf.readUInt32LE(off + i * 4);
      if (id !== FREESECT && id !== ENDOFCHAIN) fatSectors.push(id);
    }
    difatNext = buf.readUInt32LE(off + (perSector - 1) * 4);
  }
  const fat: number[] = [];
  for (const s of fatSectors) {
    const off = sectorOffset(s);
    if (off < 0 || off + sectorSize > buf.length) break;
    for (let i = 0; i < perSector; i++) fat.push(buf.readUInt32LE(off + i * 4));
  }
  const chain = (start: number, table: number[]): number[] => {
    const out: number[] = [];
    const seen = new Set<number>();
    for (let s = start; s !== ENDOFCHAIN && s !== FREESECT && s < table.length && !seen.has(s); s = table[s]!) {
      seen.add(s);
      out.push(s);
    }
    return out;
  };
  const readRegular = (start: number, size: number): Buffer => {
    const parts = chain(start, fat)
      .map((s) => sectorOffset(s))
      .filter((off) => off >= 0 && off + sectorSize <= buf.length)
      .map((off) => buf.subarray(off, off + sectorSize));
    return Buffer.concat(parts).subarray(0, size);
  };

  const dirBuf = readRegular(firstDir, Number.MAX_SAFE_INTEGER);
  const entries: CfbEntry[] = [];
  for (let off = 0; off + 128 <= dirBuf.length; off += 128) {
    const nameLen = dirBuf.readUInt16LE(off + 64);
    const clampedLen = Math.min(64, Math.max(0, nameLen - 2));
    const name = dirBuf.toString('utf16le', off, off + clampedLen);
    entries.push({
      name,
      type: dirBuf[off + 66]!,
      start: dirBuf.readUInt32LE(off + 116),
      size: dirBuf.readUInt32LE(off + 120),
    });
  }
  const root = entries[0];
  if (!root) return null;
  const miniStream = readRegular(root.start, root.size);
  const miniFat: number[] = [];
  for (const s of chain(firstMiniFat, fat)) {
    const off = sectorOffset(s);
    if (off < 0 || off + sectorSize > buf.length) break;
    for (let i = 0; i < perSector; i++) miniFat.push(buf.readUInt32LE(off + i * 4));
  }
  return (name: string) => {
    const e = entries.find((x) => x.type === 2 && x.name === name);
    if (!e) return null;
    if (e.size < cutoff) {
      const parts = chain(e.start, miniFat)
        .map((s) => s * miniSize)
        .filter((off) => off >= 0 && off < miniStream.length)
        .map((off) => miniStream.subarray(off, Math.min(miniStream.length, off + miniSize)));
      return Buffer.concat(parts).subarray(0, e.size);
    }
    return readRegular(e.start, e.size);
  };
}

const CP1252: Record<number, string> = {
  0x80: '€', 0x82: '‚', 0x83: 'ƒ', 0x84: '„', 0x85: '…', 0x86: '†', 0x87: '‡', 0x88: 'ˆ', 0x89: '‰', 0x8a: 'Š', 0x8b: '‹', 0x8c: 'Œ', 0x8e: 'Ž',
  0x91: '‘', 0x92: '’', 0x93: '“', 0x94: '”', 0x95: '•', 0x96: '–', 0x97: '—', 0x98: '˜', 0x99: '™', 0x9a: 'š', 0x9b: '›', 0x9c: 'œ', 0x9e: 'ž', 0x9f: 'Ÿ',
};

/** Word 正文里的特殊字符 → 纯文本: 段落 \r、单元格 \x07、换行 \x0b、域代码 \x13 指令 \x14 结果 \x15 */
export function cleanWordText(raw: string): string {
  let out = '';
  const fields: boolean[] = [];
  for (const ch of raw) {
    const c = ch.charCodeAt(0);
    if (c === 0x13) { fields.push(true); continue; }
    if (c === 0x14) { if (fields.length) fields[fields.length - 1] = false; continue; }
    if (c === 0x15) { fields.pop(); continue; }
    if (fields.some((inInstr) => inInstr)) continue;
    if (c === 0x0d || c === 0x0b || c === 0x0c) { out += '\n'; continue; }
    if (c === 0x07 || c === 0x09) { out += '\t'; continue; }
    if (c < 0x20 || c === 0xfffd) continue;
    out += ch;
  }
  return out.replace(/\t+\n/g, '\n').replace(/[ \t]+$/gm, '');
}

/** Word 97–2003 二进制 .doc → 正文 (+ 脚注) */
export function wordDocText(buf: Buffer): string {
  const stream = readCfb(buf);
  if (!stream) throw new Error('Not a Word 97–2003 document');
  const wd = stream('WordDocument');
  if (!wd || wd.length < 0x1aa || wd.readUInt16LE(0) !== 0xa5ec) throw new Error('Not a Word 97–2003 document');
  const flags = wd.readUInt16LE(0x0a);
  if (flags & 0x0100) throw new Error('Document is password-protected');
  const table = stream(flags & 0x0200 ? '1Table' : '0Table');
  if (!table) throw new Error('Word document missing table stream');
  const ccpText = wd.readInt32LE(0x4c);
  const ccpFtn = wd.readInt32LE(0x50);
  const fcClx = wd.readUInt32LE(0x1a2);
  const lcbClx = wd.readUInt32LE(0x1a6);
  if (!lcbClx || fcClx + lcbClx > table.length) throw new Error('Invalid Word piece table');

  let p = fcClx;
  const end = fcClx + lcbClx;
  while (p < end && table[p] === 0x01) p += 3 + table.readUInt16LE(p + 1);
  if (p >= end || table[p] !== 0x02) throw new Error('Invalid Word piece table');
  const lcb = table.readUInt32LE(p + 1);
  const plc = p + 5;
  const n = Math.floor((lcb - 4) / 12);
  if (n <= 0 || plc + (n + 1) * 4 + n * 8 > table.length) throw new Error('Invalid Word piece table bounds');
  const cps: number[] = [];
  for (let i = 0; i <= n; i++) cps.push(table.readUInt32LE(plc + i * 4));
  let text = '';
  for (let i = 0; i < n; i++) {
    const pcd = plc + (n + 1) * 4 + i * 8;
    let fc = table.readUInt32LE(pcd + 2);
    const len = cps[i + 1]! - cps[i]!;
    if (len <= 0) continue;
    if (fc & 0x40000000) {
      fc = (fc & ~0x40000000) >>> 1;
      const bytes = wd.subarray(fc, Math.min(wd.length, fc + len));
      for (const b of bytes) text += CP1252[b] ?? String.fromCharCode(b);
    } else {
      text += wd.toString('utf16le', fc, Math.min(wd.length, fc + len * 2));
    }
  }
  const body = cleanWordText(text.slice(0, Math.max(0, ccpText)));
  const notes = ccpFtn > 0 ? cleanWordText(text.slice(ccpText, ccpText + ccpFtn)).trim() : '';
  return notes ? `${body}\n\n${notes}` : body;
}

function decodeBytes(bytes: Buffer, codepage?: number): string {
  if (codepage && codepage !== 65001) {
    const label = codepage === 936 ? 'gbk' : codepage === 950 ? 'big5' : codepage === 1252 ? 'windows-1252' : '';
    if (label) { try { return new TextDecoder(label).decode(bytes); } catch { /* ignore */ } }
  }
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { /* ignore */ }
  try { return new TextDecoder('gbk').decode(bytes); } catch { return bytes.toString('latin1'); }
}

/** RTF → 纯文本 */
export function rtfText(src: string): string {
  const cpMatch = /\\ansicpg(\d+)/.exec(src);
  const codepage = cpMatch ? Number(cpMatch[1]) : 1252;
  const SKIP_DEST = /^(fonttbl|colortbl|stylesheet|info|pict|object|themedata|colorschememapping|latentstyles|datastore|xmlnstbl|listtable|listoverridetable|rsidtbl|generator|header|footer|headerl|headerr|footerl|footerr|bkmkstart|bkmkend|fldinst|filetbl|revtbl|pgdsctbl|mmathPr|wgrffmtfilter|panose|falt)$/;
  let out = '';
  let pending: number[] = [];
  const flush = () => {
    if (pending.length) { out += decodeBytes(Buffer.from(pending), codepage); pending = []; }
  };
  const stack: Array<{ skip: boolean; uc: number }> = [];
  let skip = false;
  let uc = 1;
  let skipChars = 0;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (ch === '{') { flush(); stack.push({ skip, uc }); continue; }
    if (ch === '}') { flush(); const s = stack.pop(); if (s) { skip = s.skip; uc = s.uc; } continue; }
    if (ch === '\\') {
      const next = src[i + 1];
      if (next === "'") {
        const hex = src.slice(i + 2, i + 4);
        i += 3;
        if (skipChars > 0) { skipChars--; continue; }
        if (!skip) pending.push(parseInt(hex, 16));
        continue;
      }
      if (next === '\\' || next === '{' || next === '}') { i++; if (!skip) { flush(); out += next; } continue; }
      if (next === '*') { i++; skip = true; continue; }
      if (next === '\n' || next === '\r') { i++; if (!skip) { flush(); out += '\n'; } continue; }
      if (next === '~') { i++; if (!skip) { flush(); out += ' '; } continue; }
      const m = /^([a-zA-Z]+)(-?\d+)? ?/.exec(src.slice(i + 1));
      if (!m) { i++; continue; }
      i += m[0].length;
      const word = m[1]!;
      const arg = m[2] !== undefined ? Number(m[2]) : undefined;
      if (SKIP_DEST.test(word)) { skip = true; continue; }
      if (skip) continue;
      if (word === 'uc' && arg !== undefined) { uc = arg; continue; }
      if (word === 'u' && arg !== undefined) {
        flush();
        out += String.fromCharCode(arg < 0 ? arg + 65536 : arg);
        skipChars = uc;
        continue;
      }
      if (word === 'par' || word === 'line' || word === 'row' || word === 'sect' || word === 'page') { flush(); out += '\n'; continue; }
      if (word === 'tab' || word === 'cell') { flush(); out += '\t'; continue; }
      continue;
    }
    if (ch === '\r' || ch === '\n') continue;
    if (skip) continue;
    if (skipChars > 0) { skipChars--; continue; }
    flush();
    out += ch;
  }
  flush();
  return out.replace(/\t+\n/g, '\n');
}

/** HTML (Word「另存为网页」后改名 .doc 的那种) → 纯文本 */
export function htmlText(src: string): string {
  return src
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h[1-6])>/gi, '\n')
    .replace(/<\/t[dh]>/gi, '\t')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&amp;/g, '&');
}

/** 同步纯 JS 抽取: .doc / .rtf / HTML-as-.doc → 纯文本; 认不出返回 null */
export function legacyDocText(buf: Buffer): string | null {
  if (buf.length >= 8 && buf.readUInt32LE(0) === 0xe011cfd0) return wordDocText(buf);
  const head = buf.subarray(0, 512).toString('latin1').replace(/^\uFEFF|^ï»¿/, '').trimStart();
  if (head.startsWith('{\\rtf')) return rtfText(buf.toString('latin1'));
  if (/^<(?:!doctype html|html|\?xml)/i.test(head) && /<html|<body/i.test(buf.subarray(0, 4096).toString('latin1'))) {
    const charset = /charset=["']?([\w-]+)/i.exec(buf.subarray(0, 4096).toString('latin1'))?.[1]?.toLowerCase();
    const text = charset && charset !== 'utf-8'
      ? (() => { try { return new TextDecoder(charset).decode(buf); } catch { return decodeBytes(buf); } })()
      : decodeBytes(buf);
    return htmlText(text);
  }
  return null;
}

/** 异步抽取: 先纯 JS, 失败或空时 macOS 回退系统 textutil */
export async function extractLegacyDocText(buf: Buffer): Promise<string | null> {
  try {
    const direct = legacyDocText(buf);
    if (direct && direct.trim()) return direct;
  } catch {
    /* fall through to platform fallback */
  }
  if (process.platform === 'darwin') {
    const tmp = path.join(os.tmpdir(), `neox-legacy-doc-${randomUUID()}.doc`);
    try {
      await fs.writeFile(tmp, buf);
      const { stdout } = await execFileAsync('textutil', ['-convert', 'txt', '-stdout', tmp], {
        timeout: 15_000,
        maxBuffer: 16 * 1024 * 1024,
      });
      if (stdout && stdout.trim()) return stdout;
    } catch {
      /* textutil unavailable or unreadable */
    } finally {
      await fs.unlink(tmp).catch(() => {});
    }
  }
  return null;
}
