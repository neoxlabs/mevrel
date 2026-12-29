/**
 * 读各家 CLI 自己写的会话记录, 排成时间线条目 (右卡「时间线」视图用)。
 * 不管这一家是在终端里被人打字驱动、还是从 Neox 输入框发过去的, 记录都在这一份文件里 —— 时间线始终是真实的那一个会话。
 *
 *   Codex:  <CODEX_HOME>/sessions/YYYY/MM/DD/rollout-<时间>-<线程 id>.jsonl
 *           event_msg.user_message / agent_message = 对话; response_item.function_call / custom_tool_call = 工具
 *   Claude: <CLAUDE_CONFIG_DIR>/projects/<目录名非字母数字换成 ->/<会话 id>.jsonl
 *           type=user (字符串 / text 块, tool_result 跳过) / assistant (text / tool_use 块)
 * 只读, 不改对方的文件。
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { AgentId } from './types.js';

export type TranscriptItem =
  | { kind: 'user'; text: string; at?: number }
  | { kind: 'assistant'; text: string; at?: number }
  | { kind: 'tool'; title: string; detail?: string; at?: number; /** 读 / 改的文件 (绝对路径或相对工作区), 时间线上点了打开 */ path?: string; edit?: boolean };

export interface Transcript {
  items: TranscriptItem[];
  /** 文件修改时间 (渲染层据此判断有没有新内容) */
  mtime: number;
  /** 这一轮还没结束 (Codex: task_started 之后没有 task_complete) */
  running: boolean;
  /** 最近一轮以出错结束 (Codex: event_msg.error; Claude: isApiErrorMessage) —— 新一轮开始就清掉 */
  error?: string;
  file: string | null;
}

/* 12-16 会话钉了账号 (binding.configDir) 就在那个账号的目录里找; 没钉 = CLI 自己的默认目录 */
export const codexHome = (dir?: string) => dir || process.env.CODEX_HOME || join(homedir(), '.codex');
const claudeHome = (dir?: string) => dir || process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');

/* 找 Codex rollout: 文件名以线程 id 结尾。先看最近 14 天的日期目录, 命中就缓存 */
const codexPathCache = new Map<string, string>();
function findCodexRollout(threadId: string, home?: string): string | null {
  const root = join(codexHome(home), 'sessions');
  /* 缓存按 账号目录 + 线程 记: 不同账号的同一个 id 不能串 */
  const key = `${root}\n${threadId}`;
  const hit = codexPathCache.get(key);
  if (hit && existsSync(hit)) return hit;
  const now = new Date();
  for (let d = 0; d < 14; d++) {
    const t = new Date(now.getTime() - d * 86400_000);
    const dir = join(root, String(t.getFullYear()), String(t.getMonth() + 1).padStart(2, '0'), String(t.getDate()).padStart(2, '0'));
    let names: string[] = [];
    try { names = readdirSync(dir); } catch { continue; }
    const f = names.find((n) => n.endsWith(`${threadId}.jsonl`));
    if (f) { const p = join(dir, f); codexPathCache.set(key, p); return p; }
  }
  return null;
}

function findClaudeTranscript(sessionId: string, cwd?: string, home?: string): string | null {
  const root = join(claudeHome(home), 'projects');
  if (cwd) {
    const p = join(root, cwd.replace(/[^A-Za-z0-9]/g, '-'), `${sessionId}.jsonl`);
    if (existsSync(p)) return p;
  }
  try {
    for (const d of readdirSync(root)) {
      const p = join(root, d, `${sessionId}.jsonl`);
      if (existsSync(p)) return p;
    }
  } catch { /* 没有 */ }
  return null;
}

const ts = (s: unknown): number | undefined => (typeof s === 'string' ? Date.parse(s) || undefined : undefined);
const clip = (s: string, n = 160) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** 工具调用 → 一行人话 (跟 Neox 时间线的「运行 / 改文件 / 读」同一套措辞) */
function toolTitle(name: string, args: any, zh: boolean): { title: string; detail?: string; path?: string; edit?: boolean } {
  const cmd = typeof args?.cmd === 'string' ? args.cmd : Array.isArray(args?.command) ? args.command.join(' ') : typeof args?.command === 'string' ? args.command : '';
  if (name === 'exec_command' || name === 'shell' || name === 'local_shell' || name === 'Bash') return { title: `${zh ? '运行' : 'Ran'} ${clip(cmd, 120)}` };
  /* 12-14: Codex 0.17x 的 exec 工具 —— input 是一段 JS, 里面 tools.exec_command({cmd:"..."}) 一次跑几条; 把 cmd 抠出来,
   * 原来直接显示工具名「exec」 */
  if (name === 'exec' && typeof args === 'string') {
    const cmds = [...args.matchAll(/cmd\s*:\s*"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]!.replace(/\\"/g, '"').replace(/\\\\/g, '\\'));
    return { title: cmds.length ? `${zh ? '运行' : 'Ran'} ${clip(cmds.join(' · '), 120)}` : (zh ? '运行脚本' : 'Ran a script') };
  }
  if (name === 'apply_patch') {
    const paths = [...String(args?.input ?? args ?? '').matchAll(/\*\*\* (?:Update|Add|Delete) File: (.+)/g)].map((m) => m[1]!.trim());
    const files = paths.map((p) => p.split('/').pop());
    return { title: `${zh ? '改了' : 'Edited'} ${files.join(', ') || (zh ? '文件' : 'files')}`, path: paths[0], edit: true };
  }
  if (name === 'Edit' || name === 'Write' || name === 'MultiEdit') return { title: `${zh ? '改了' : 'Edited'} ${String(args?.file_path ?? '').split('/').pop()}`, path: args?.file_path, edit: true };
  if (name === 'Read') return { title: `${zh ? '读了' : 'Read'} ${String(args?.file_path ?? '').split('/').pop()}`, path: args?.file_path };
  if (name === 'Grep' || name === 'Glob') return { title: `${zh ? '搜索' : 'Searched'} ${clip(String(args?.pattern ?? ''), 80)}` };
  if (name === 'WebSearch' || name === 'web_search') return { title: `${zh ? '搜索网页' : 'Searched web'} ${clip(String(args?.query ?? ''), 80)}` };
  return { title: name };
}

export function parseCodex(text: string, zh: boolean): { items: TranscriptItem[]; running: boolean; error?: string } {
  const items: (TranscriptItem & { fromItem?: true })[] = [];
  let legacyMessages = false;
  let running = false;
  let error: string | undefined;
  for (const line of text.split('\n')) {
    if (!line) continue;
    let o: any;
    try { o = JSON.parse(line); } catch { continue; }
    const p = o?.payload;
    if (!p) continue;
    const at = ts(o.timestamp);
    if (o.type === 'response_item' && p.type === 'message' && (p.role === 'user' || p.role === 'assistant') && Array.isArray(p.content)) {
      const t = p.content.filter((c: any) => c?.type === 'input_text' || c?.type === 'output_text').map((c: any) => String(c.text ?? '')).join('\n').trim();
      /* 用户那份里还夹着 <environment_context> / <skills_instructions> 这类注入块 —— 尖括号开头的不是人说的话 */
      if (t && !(p.role === 'user' && t.startsWith('<'))) items.push({ kind: p.role, text: t, at, fromItem: true });
      continue;
    }
    if (o.type === 'event_msg') {
      if (p.type === 'user_message' && typeof p.message === 'string' && p.message.trim()) { legacyMessages = true; items.push({ kind: 'user', text: p.message, at }); }
      else if (p.type === 'agent_message' && typeof p.message === 'string' && p.message.trim()) { legacyMessages = true; items.push({ kind: 'assistant', text: p.message, at }); }
      else if (p.type === 'task_started') { running = true; error = undefined; }
      else if (p.type === 'task_complete' || p.type === 'turn_aborted') running = false;
      else if (p.type === 'error') error = typeof p.message === 'string' && p.message ? p.message : 'error';
    } else if (o.type === 'response_item' && (p.type === 'function_call' || p.type === 'custom_tool_call' || p.type === 'local_shell_call')) {
      let args: any = p.arguments ?? p.input ?? p.action;
      if (typeof args === 'string') { try { args = JSON.parse(args); } catch { /* apply_patch 的 input 是纯文本 */ } }
      items.push({ kind: 'tool', ...toolTitle(p.name ?? 'local_shell', p.type === 'local_shell_call' ? { command: p.action?.command } : args, zh), at });
    }
  }
  const out: TranscriptItem[] = items
    .filter((i) => !(legacyMessages && i.fromItem))
    .map(({ fromItem: _f, ...i }) => i as TranscriptItem);
  return { items: out, running, error };
}

export function parseClaude(text: string, zh: boolean): { items: TranscriptItem[]; running: boolean; error?: string } {
  const items: TranscriptItem[] = [];
  let lastRole: string | null = null;
  let error: string | undefined;
  for (const line of text.split('\n')) {
    if (!line) continue;
    let o: any;
    try { o = JSON.parse(line); } catch { continue; }
    if (o?.isSidechain || o?.isMeta) continue;
    const at = ts(o.timestamp);
    const content = o?.message?.content;
    if (o.type === 'user') {
      const t = typeof content === 'string' ? content : Array.isArray(content) ? content.filter((c: any) => c?.type === 'text').map((c: any) => c.text).join('\n') : '';
      if (t && !t.trimStart().startsWith('<')) { items.push({ kind: 'user', text: t, at }); lastRole = 'user'; error = undefined; }
    } else if (o.type === 'assistant' && o.isApiErrorMessage) {
      /* 上游报错 (额度 / 网络 / 过载): 不当回复显示, 进程状态标「出错」 */
      const t = Array.isArray(content) ? content.filter((c: any) => c?.type === 'text').map((c: any) => c.text).join(' ') : '';
      error = t || 'API error';
      lastRole = 'done';
    } else if (o.type === 'assistant' && Array.isArray(content)) {
      for (const c of content) {
        if (c?.type === 'text' && c.text?.trim()) items.push({ kind: 'assistant', text: c.text, at });
        else if (c?.type === 'tool_use') items.push({ kind: 'tool', ...toolTitle(String(c.name), c.input, zh), at });
      }
      lastRole = o?.message?.stop_reason === 'end_turn' ? 'done' : 'assistant';
    }
  }
  return { items, running: lastRole === 'user' || lastRole === 'assistant', error };
}

/** 读一家的会话记录; 没有对方会话 id / 文件还没写出来 → 空 */
export function readTranscript(agent: AgentId, agentSessionId: string | undefined, cwd: string | undefined, opts: { zh?: boolean; since?: number; configDir?: string } = {}): Transcript {
  const empty: Transcript = { items: [], mtime: 0, running: false, file: null };
  if (!agentSessionId) return empty;
  const file = agent === 'codex' ? findCodexRollout(agentSessionId, opts.configDir) : agent === 'claude_code' ? findClaudeTranscript(agentSessionId, cwd, opts.configDir) : null;
  if (!file) return empty;
  let mtime = 0;
  try { mtime = statSync(file).mtimeMs; } catch { return empty; }
  if (opts.since && mtime <= opts.since) return { items: [], mtime, running: false, file };
  const text = readFileSync(file, 'utf8');
  const zh = opts.zh ?? true;
  const r = agent === 'codex' ? parseCodex(text, zh) : parseClaude(text, zh);
  /* 只留最近 400 条: 长会话一次全给渲染层没必要 */
  return { items: r.items.slice(-400), mtime, running: r.running, file, ...(r.error ? { error: r.error } : {}) };
}
