/**
 * 导入已有会话接着干 (V-20 · W-08): 用户在 Codex / Claude Code 里自己开过的会话, 列出来让 Neox 派它接着做。
 *
 *   只读本机会话文件的开头 (会话 id / 目录 / 时间 / 第一句话), 不读全文、不上传。
 *   Codex:  <CODEX_HOME>/sessions/YYYY/MM/DD/rollout-*.jsonl, 第一行 session_meta
 *   Claude: <CLAUDE_CONFIG_DIR>/projects/<目录名把非字母数字换成 ->/<session_id>.jsonl
 *   接着干 = agent(model: codex|claude_code, resume_session: id, prompt: 跟进的话)。
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Tool } from '@mevrel/kernel/types/index.js';
import { ToolCategory, ToolPermission } from '@mevrel/kernel/types/permissions.js';
import { defaultConfigDir } from './vendors.js';

export const SESSIONS_TOOL_NAME = 'director_sessions';

export type ImportableSession = { agent: 'codex' | 'claude_code'; id: string; cwd: string | null; at: number; title: string };

const HEAD_BYTES = 96 * 1024;

function head(file: string): string {
  let fd: number | null = null;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(HEAD_BYTES);
    const n = fs.readSync(fd, buf, 0, HEAD_BYTES, 0);
    return buf.subarray(0, n).toString('utf8');
  } catch { return ''; } finally { if (fd !== null) try { fs.closeSync(fd); } catch { /* ignore */ } }
}

const clip = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, 80);
const sameOrUnder = (cwd: string | null, root: string) => !!cwd && (cwd === root || cwd.startsWith(`${root}${path.sep}`));
const real = (p: string) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };

/** 第一句用户自己说的话 (跳过 <environment_context> 这种系统注入) */
function firstUserText(content: unknown): string | null {
  if (typeof content === 'string') return content.trim().startsWith('<') ? null : content;
  if (Array.isArray(content)) {
    for (const c of content) {
      const t = typeof c?.text === 'string' ? c.text : null;
      if (t && !t.trim().startsWith('<')) return t;
    }
  }
  return null;
}

export function parseCodexHead(text: string): Omit<ImportableSession, 'agent'> | null {
  let id = ''; let cwd: string | null = null; let at = 0; let title = '';
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let j: any; try { j = JSON.parse(line); } catch { continue; }
    if (j.type === 'session_meta' && j.payload) {
      id = j.payload.id ?? j.payload.session_id ?? '';
      cwd = typeof j.payload.cwd === 'string' ? j.payload.cwd : null;
      at = Date.parse(j.payload.timestamp ?? j.timestamp ?? '') || 0;
    } else if (!title && j.type === 'response_item' && j.payload?.type === 'message' && j.payload.role === 'user') {
      const t = firstUserText(j.payload.content);
      if (t) title = clip(t);
    }
    if (id && title) break;
  }
  return id ? { id, cwd, at, title: title || '(没有文字)' } : null;
}

export function listCodexSessions(opts: { codexHome?: string; cwd?: string; limit?: number } = {}): ImportableSession[] {
  const root = path.join(opts.codexHome ?? defaultConfigDir('codex'), 'sessions');
  const want = opts.cwd ? real(opts.cwd) : null;
  const limit = opts.limit ?? 20;
  const out: ImportableSession[] = [];
  const desc = (d: string) => { try { return fs.readdirSync(d).sort().reverse(); } catch { return []; } };
  for (const y of desc(root)) for (const m of desc(path.join(root, y))) for (const d of desc(path.join(root, y, m))) {
    for (const f of desc(path.join(root, y, m, d)).filter((x) => x.endsWith('.jsonl'))) {
      const s = parseCodexHead(head(path.join(root, y, m, d, f)));
      if (!s || (want && !sameOrUnder(s.cwd && real(s.cwd), want))) continue;
      out.push({ agent: 'codex', ...s });
      if (out.length >= limit) return out;
    }
  }
  return out;
}

/** Claude Code 的项目目录名: 绝对路径里非字母数字一律换成 - */
export const claudeProjectDirName = (cwd: string) => cwd.replace(/[^A-Za-z0-9]/g, '-');

export function listClaudeSessions(opts: { configDir?: string; cwd: string; limit?: number }): ImportableSession[] {
  const dir = path.join(opts.configDir ?? defaultConfigDir('claude'), 'projects', claudeProjectDirName(real(opts.cwd)));
  let files: string[] = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')); } catch { return []; }
  const rows = files.map((f) => {
    const file = path.join(dir, f);
    let at = 0; try { at = fs.statSync(file).mtimeMs; } catch { /* ignore */ }
    let title = ''; let cwd: string | null = null;
    for (const line of head(file).split('\n')) {
      let j: any; try { j = JSON.parse(line); } catch { continue; }
      if (!cwd && typeof j.cwd === 'string') cwd = j.cwd;
      if (j.type === 'user' && j.message?.role === 'user') { const t = firstUserText(j.message.content); if (t) { title = clip(t); break; } }
    }
    return { agent: 'claude_code' as const, id: f.replace(/\.jsonl$/, ''), cwd, at, title: title || '(没有文字)' };
  });
  return rows.sort((a, b) => b.at - a.at).slice(0, opts.limit ?? 20);
}

export function createSessionsTool(getCwd: () => string): Tool {
  return {
    name: SESSIONS_TOOL_NAME,
    description:
      'List the user\'s own recent Codex / Claude Code sessions for this project (id, when, first message) so one can be continued: '
      + 'then dispatch agent(model: "codex" | "claude_code", resume_session: <id>, prompt: <the follow-up>). '
      + 'Use when the user says things like "接着我在 Codex 里那个会话做" / "continue my Claude Code session". Reads only local session file headers.',
    parameters: {
      type: 'object',
      properties: {
        agent: { type: 'string', enum: ['codex', 'claude_code', 'all'] },
        all_projects: { type: 'boolean', description: 'Codex only: include sessions from other folders.' },
      },
      additionalProperties: false,
    },
    group: 'agent',
    isReadOnly: true,
    parallelSafety: 'safe',
    resultType: 'contextual',
    timeoutMs: 10_000,
    permission: { category: ToolCategory.SYSTEM, defaultPermission: ToolPermission.ALLOW, permissionReason: '读本机 Codex / Claude Code 会话文件的开头 (id / 时间 / 第一句)', allowInAskMode: true },
    function: (args: { agent?: string; all_projects?: boolean }) => {
      const cwd = getCwd();
      const which = args?.agent ?? 'all';
      const rows = [
        ...(which === 'claude_code' ? [] : listCodexSessions({ cwd: args?.all_projects ? undefined : cwd, limit: 10 })),
        ...(which === 'codex' ? [] : listClaudeSessions({ cwd, limit: 10 })),
      ].sort((a, b) => b.at - a.at);
      if (!rows.length) return '这个项目下没找到 Codex / Claude Code 的会话。';
      return JSON.stringify(rows.map((r) => ({ ...r, at: new Date(r.at).toISOString() })));
    },
  };
}
