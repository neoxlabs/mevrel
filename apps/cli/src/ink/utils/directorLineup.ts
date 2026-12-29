/**
 * director_lineup 的结果 → CLI 里紧凑的几行 (K-04)。
 *
 *   桌面把它画成「建议阵容卡」; 终端里一步一行: 角色 · 谁 · 一句理由。审查单独一行, 缺的一行淡字,
 *   小活一行「我自己改」。开源版没有调度大脑 (lineup=null): 列出本机能派的, 由统筹自己分。
 *   pin / clear 回的是一句话, 不归这里管 (parseLineupCard 返回 null)。
 *
 *   只认卡片里画得出来的字段 (跟 apps/desktop/src/director/lineupTool.ts 的 LineupCard 同形), 不 import 它:
 *   这是渲染层, 结果是从 runtime 线程传过来的一段 JSON。
 */

export type LineupCardLike = {
  kind: 'director-lineup';
  task: string;
  lineup: {
    size: string;
    selfHandle: boolean;
    steps: Array<{ role: string; accountId: string; vendor: string; why?: string[]; pinned?: boolean; dispatchAs?: string }>;
    reviewer: { accountId: string; vendor: string; why?: string[]; dispatchAs?: string } | null;
    missing?: Array<{ role: string; reason: string }>;
  } | null;
  available: Array<{ accountId: string; vendor: string; dispatchAs?: string; plan?: string; quota?: string; reason?: string; usedPercent?: number | null }>;
  unavailable: Array<{ vendor: string; reason: string }>;
  pins?: { project?: Record<string, string>; once?: Record<string, string> };
  revision?: number;
  revisedFrom?: Array<{ role: string; dispatchAs?: string }>;
};

/** 一行: 角色 · 谁 · 理由; mark = 这一行的特别之处 (用户钉的 / 改计划时换了人 / 新加的) */
export type LineupRow = {
  role: string;
  agent: string;
  why?: string;
  mark?: 'pinned' | 'changed' | 'added';
  /** 缺的 / 用不了的: 整行淡 */
  muted?: boolean;
};

export type LineupView = { size?: string; task: string; revision?: number; rows: LineupRow[] };

const ROLE: Record<string, [string, string]> = {
  plan: ['计划', 'Plan'], implement: ['实现', 'Build'], frontend: ['前端', 'Frontend'], test: ['测试', 'Tests'],
  review: ['审查', 'Review'], docs: ['文档', 'Docs'], fix: ['修复', 'Fix'], science: ['计算', 'Compute'],
};
const SIZE: Record<string, [string, string]> = { small: ['小活', 'Small'], medium: ['中等', 'Medium'], large: ['大活', 'Large'] };
const AGENT: Record<string, string> = {
  codex: 'Codex', claude: 'Claude Code', claude_code: 'Claude Code', antigravity: 'Antigravity',
  kimi: 'Kimi Code', kimi_code: 'Kimi Code', opencode: 'OpenCode', pi: 'Pi', cline: 'Cline', droid: 'Droid',
};

export const agentName = (vendor: string, dispatchAs?: string): string => AGENT[dispatchAs ?? ''] ?? AGENT[vendor] ?? vendor;
export const roleName = (role: string, zh: boolean): string => ROLE[role]?.[zh ? 0 : 1] ?? role;

/** 工具结果里的阵容卡; 不是卡 (pin / clear 的一句话、半截 JSON) → null */
export function parseLineupCard(text: string | undefined): LineupCardLike | null {
  const s = (text ?? '').trim();
  const at = s.indexOf('{');
  if (at < 0) return null;
  try {
    const card = JSON.parse(s.slice(at));
    return card && card.kind === 'director-lineup' && Array.isArray(card.available) ? card as LineupCardLike : null;
  } catch {
    return null;
  }
}

/** 同一角色第几次出现 → 上一版那一行 (改计划时标出换了人 / 新加的, 同桌面 planDiff) */
function slotKeys(list: Array<{ role: string }>): string[] {
  const n: Record<string, number> = {};
  return list.map((r) => `${r.role}#${(n[r.role] = (n[r.role] ?? 0) + 1)}`);
}

export function lineupView(card: LineupCardLike, zh: boolean): LineupView {
  const view: LineupView = { task: card.task, revision: card.revision, rows: [] };
  const l = card.lineup;
  if (l) {
    view.size = SIZE[l.size]?.[zh ? 0 : 1];
    if (l.selfHandle) {
      view.rows.push({ role: zh ? '自己' : 'Self', agent: zh ? '我自己改' : 'I\'ll do it myself', why: zh ? '小活, 不派人' : 'small task, no dispatch' });
      return view;
    }
    const steps = [
      ...l.steps.map((s) => ({ role: s.role, vendor: s.vendor, dispatchAs: s.dispatchAs, why: s.why, pinned: s.pinned })),
      ...(l.reviewer ? [{ role: 'review', vendor: l.reviewer.vendor, dispatchAs: l.reviewer.dispatchAs, why: l.reviewer.why, pinned: false }] : []),
    ];
    const prev = card.revisedFrom ? new Map(slotKeys(card.revisedFrom).map((k, i) => [k, card.revisedFrom![i]!])) : null;
    slotKeys(steps).forEach((key, i) => {
      const s = steps[i]!;
      const before = prev?.get(key);
      const mark: LineupRow['mark'] = prev && !before ? 'added'
        : before && before.dispatchAs !== s.dispatchAs ? 'changed'
          : s.pinned ? 'pinned' : undefined;
      view.rows.push({ role: roleName(s.role, zh), agent: agentName(s.vendor, s.dispatchAs), why: s.why?.[0], mark });
    });
    for (const m of l.missing ?? []) view.rows.push({ role: roleName(m.role, zh), agent: zh ? '缺' : 'none', why: m.reason, muted: true });
    return view;
  }
  /* 开源版: 没人排, 列出本机能派的 (档位 / 额度), 用不了的一行淡字 */
  const pinned = new Set(Object.values({ ...(card.pins?.project ?? {}), ...(card.pins?.once ?? {}) }));
  for (const a of card.available) {
    const quota = a.usedPercent != null ? (zh ? `已用 ${Math.round(a.usedPercent)}%` : `${Math.round(a.usedPercent)}% used`) : a.quota;
    view.rows.push({
      role: zh ? '可派' : 'Ready',
      agent: agentName(a.vendor, a.dispatchAs),
      why: [a.plan, quota].filter(Boolean).join(' · ') || a.reason,
      mark: pinned.has(a.accountId) ? 'pinned' : undefined,
    });
  }
  for (const u of card.unavailable) view.rows.push({ role: zh ? '用不了' : 'Unavailable', agent: agentName(u.vendor), why: u.reason, muted: true });
  return view;
}
