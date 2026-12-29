import { mevrelWorkspacePath } from '@mevrel/kernel/platform/neoxHome.js';
import fs from 'node:fs';
import path from 'node:path';
import { cliLogger } from '@mevrel/kernel/platform/cliLogger.js';
import type { HostAttachment } from './runtimeTypes.js';
import { getModeHomeDir } from './modeHome.js';

const MAX_COPY_BYTES = 200 * 1024 * 1024;
const MIME_EXT: Record<string, string> = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif',
  'image/heic': 'heic', 'image/bmp': 'bmp', 'image/svg+xml': 'svg',
};

function inside(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** 这一轮的附件该落在哪个目录。 */
export function attachmentDirFor(workDir: string, workHome = getModeHomeDir('work')): { dir: string; inProject: boolean } {
  const inWork = inside(path.resolve(workDir), path.resolve(workHome));
  return inWork
    ? { dir: path.join(workDir, '附件'), inProject: false }
    : { dir: mevrelWorkspacePath(workDir, 'attachments'), inProject: true };
}

function safeName(name: string | undefined, fallback: string): string {
  const base = path.basename(String(name || '')).replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').trim();
  return base && !/^\.+$/.test(base) ? base : fallback;
}

/** 同名已存在且内容不同就加 (2) (3); 内容相同 (同一张图重复附) 直接复用。 */
function freePath(dir: string, name: string, sameAs?: Buffer): string {
  const ext = path.extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let i = 1; ; i++) {
    const p = path.join(dir, i === 1 ? name : `${stem} (${i})${ext}`);
    if (!fs.existsSync(p)) return p;
    if (sameAs) {
      try { if (fs.readFileSync(p).equals(sameAs)) return p; } catch { /* 读不了就换个名 */ }
    }
  }
}

function decodeDataUrl(data: string): { bytes: Buffer; mime: string } | null {
  const m = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(data);
  if (!m) return null;
  const mime = (m[1] || 'application/octet-stream').toLowerCase();
  const bytes = m[2] ? Buffer.from(m[3]!, 'base64') : Buffer.from(decodeURIComponent(m[3]!), 'utf8');
  return { bytes, mime };
}

/**
 * 把还没落盘的附件写进任务目录并补上 path (原地改 attachments)。失败只记日志, 不挡这一轮。
 * 返回写进去的路径 (测试 / 诊断用)。
 */
export function materializeAttachments(attachments: HostAttachment[] | undefined, workDir: string | undefined, workHome?: string): string[] {
  if (!attachments?.length || !workDir) return [];
  const { dir, inProject } = attachmentDirFor(workDir, workHome);
  const written: string[] = [];
  let index = 0;
  for (const att of attachments) {
    index += 1;
    if (att.type === 'url') continue;
    try {
      const existing = typeof att.path === 'string' && att.path ? att.path : '';
      if (existing && inside(path.resolve(existing), dir)) continue;   // 已经在附件目录里
      let bytes: Buffer | null = null;
      let name = safeName(att.name, '');
      if (existing && fs.existsSync(existing) && fs.statSync(existing).isFile()) {
        if (fs.statSync(existing).size > MAX_COPY_BYTES) continue;      // 太大: 用原路径
        bytes = fs.readFileSync(existing);
        name = name || path.basename(existing);
      } else if (att.type === 'image' && typeof att.data === 'string' && att.data.startsWith('data:')) {
        const decoded = decodeDataUrl(att.data);
        if (!decoded) continue;
        bytes = decoded.bytes;
        const ext = MIME_EXT[(att.mediaType || decoded.mime).toLowerCase()] ?? 'png';
        name = name || `图片-${index}.${ext}`;
        if (!path.extname(name)) name = `${name}.${ext}`;
      } else if (att.type === 'file' && typeof att.original === 'string' && att.original.startsWith('data:')) {
        /* 粘贴 / 网页拖入的文档: 渲染端带来的原始字节 (Word / PDF / 表格原件, 不是解析出的文字) */
        const decoded = decodeDataUrl(att.original);
        if (decoded) {
          bytes = decoded.bytes;
          name = name || `附件-${index}`;
        }
      } else if (att.type === 'file' && typeof att.data === 'string' && att.data.length > 0 && !(att as { fileId?: string }).fileId) {
        /* 读成文字的文档 (txt / csv / md …): 正文就是原文 */
        bytes = Buffer.from(att.data, 'utf8');
        name = name || `附件-${index}.txt`;
      }
      if (!bytes) continue;
      fs.mkdirSync(dir, { recursive: true });
      if (inProject) {
        const ignore = path.join(dir, '.gitignore');
        if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, '*\n');
      }
      const target = freePath(dir, safeName(name, `附件-${index}`), bytes);
      if (!fs.existsSync(target)) fs.writeFileSync(target, bytes);
      att.path = target;
      written.push(target);
    } catch (err) {
      cliLogger.warn('ATTACHMENTS', `attachment ${index} not saved: ${(err as Error)?.message ?? err}`);
    } finally {
      /* 原始字节只为落盘而来, 写没写成都不再往下带 (几十 MB 的 base64 别进会话记录和提示词) */
      if (att.original) delete att.original;
    }
  }
  if (written.length) cliLogger.info('ATTACHMENTS', `saved ${written.length} attachment(s) to ${dir}`);
  return written;
}
