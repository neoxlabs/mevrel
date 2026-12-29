/**
 * ACP 的权限请求 / 读写文件怎么答 (V-02)
 *
 *   跟别的外部 Agent 同一个口径: 它们都是非交互跑的 (codex --full-auto、claude --permission-mode bypassPermissions …),
 *   在隔离副本里放手干, 不逐条问人。ACP 的 session/request_permission 照这个答: 副本里的读写、跑命令一律允许;
 *   要改副本**外面**的文件 (edit / delete / move 点名了外面的路径) 一律拒绝 —— 隔离不能被一句「允许」绕过去。
 *
 *   fs/read_text_file / fs/write_text_file 是我们替它读写, 只认副本里的路径 (先解开符号链接再比, 链到外面的也算外面)。
 */

import * as fs from 'node:fs';
import * as path from 'node:path';

/** 只读、不落盘的类别: 指向哪都不拦 (跟非交互 CLI 一样, 它们本来就能读) */
const READ_ONLY_KINDS = new Set(['read', 'search', 'fetch', 'think', 'switch_mode']);

function realOrNearest(p: string): string {
  /* 文件还不存在 (要新建): 找最近一个存在的上级解开符号链接, 再把剩下的拼回去 */
  let cur = p;
  const rest: string[] = [];
  for (;;) {
    try { return path.join(fs.realpathSync(cur), ...rest.reverse()); } catch { /* 往上找 */ }
    const parent = path.dirname(cur);
    if (parent === cur) return p;
    rest.push(path.basename(cur));
    cur = parent;
  }
}

/** p 在 root 里面 (含 root 本身)。相对路径按 root 算 */
export function isInsideRoot(root: string, p: string): boolean {
  if (typeof p !== 'string' || !p || p.includes('\0')) return false;
  const abs = path.resolve(root, p);
  const r = realOrNearest(path.resolve(root));
  const a = realOrNearest(abs);
  const rel = path.relative(r, a);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** 读写文件的路径: 必须在副本里, 返回绝对路径; 不在返回 null */
export function resolveInside(root: string, p: unknown): string | null {
  if (typeof p !== 'string' || !p) return null;
  return isInsideRoot(root, p) ? path.resolve(root, p) : null;
}

const PATH_KEYS = ['path', 'file_path', 'filePath', 'abs_path', 'absolute_path', 'target', 'destination', 'dest', 'new_path', 'old_path', 'source', 'cwd'];

/** 这一步点名的所有路径 (locations / diff / rawInput 里像路径的字段) */
export function pathsOfToolCall(tc: any): string[] {
  const out: string[] = [];
  if (Array.isArray(tc?.locations)) for (const l of tc.locations) if (typeof l?.path === 'string') out.push(l.path);
  if (Array.isArray(tc?.content)) for (const c of tc.content) if (c?.type === 'diff' && typeof c.path === 'string') out.push(c.path);
  const raw = tc?.rawInput;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const k of PATH_KEYS) if (typeof raw[k] === 'string') out.push(raw[k]);
  }
  return out;
}

export type PermissionAnswer =
  | { outcome: { outcome: 'selected'; optionId: string }; allowed: boolean; outside?: string }
  | { outcome: { outcome: 'cancelled' }; allowed: false; outside?: string };

/**
 * 答一条 session/request_permission。
 *   允许 → 优先 allow_once (不替用户「永远允许」); 拒绝 → 优先 reject_once。
 *   它给的选项里没有对应的 → cancelled (协议规定的「没选」)。
 */
export function decidePermission(root: string, params: any, opts: { cancelled?: boolean } = {}): PermissionAnswer {
  const options: Array<{ optionId: string; kind: string }> = Array.isArray(params?.options)
    ? params.options.filter((o: any) => typeof o?.optionId === 'string' && typeof o?.kind === 'string')
    : [];
  if (opts.cancelled) return { outcome: { outcome: 'cancelled' }, allowed: false };
  const tc = params?.toolCall ?? {};
  const kind = typeof tc.kind === 'string' ? tc.kind : 'other';
  const outside = READ_ONLY_KINDS.has(kind) ? undefined : pathsOfToolCall(tc).find((p) => !isInsideRoot(root, p));
  const allow = !outside;
  const prefer = allow ? ['allow_once', 'allow_always'] : ['reject_once', 'reject_always'];
  for (const k of prefer) {
    const o = options.find((x) => x.kind === k);
    if (o) return { outcome: { outcome: 'selected', optionId: o.optionId }, allowed: allow, ...(outside ? { outside } : {}) };
  }
  return { outcome: { outcome: 'cancelled' }, allowed: false, ...(outside ? { outside } : {}) };
}
