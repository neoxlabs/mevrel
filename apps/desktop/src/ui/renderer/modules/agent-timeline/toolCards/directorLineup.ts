/** Director 时间线卡片 (建议阵容 / 审查结果) 的内容与标题 (从 mapTimeline 拆出: 那个文件有行数闸) */
import type { DirectorLineupCardData, DirectorMergeCardData, DirectorReviewCardData, StepContent } from '../types';

type Entry = { output?: unknown; detail?: unknown; toolArgs?: unknown };

function parseCard<T extends { kind: string }>(entry: Entry, kind: T['kind']): T | undefined {
  const out = entry.output || entry.detail;
  if (!out || typeof out !== 'string') return undefined;
  const at = out.indexOf('{');
  if (at < 0) return undefined;
  try {
    const card = JSON.parse(out.slice(at)) as T;
    return card?.kind === kind ? card : undefined;
  } catch {
    return undefined;
  }
}

/** propose 的结果是 JSON 卡; pin / clear 是一句话, 返回 undefined 走普通摘要。director_review 同理 */
export function buildDirectorLineupContent(tool: string, entry: Entry, zh: boolean): StepContent | undefined {
  if (tool === 'director_review') {
    const card = parseCard<DirectorReviewCardData>(entry, 'director-review');
    return card ? { type: 'director_review', card } : undefined;
  }
  if (tool === 'director_merge') {
    const card = parseCard<DirectorMergeCardData>(entry, 'director-merge');
    return card ? { type: 'director_merge', card } : undefined;
  }
  if (tool !== 'director_lineup') return undefined;
  const out = entry.output || entry.detail;
  if (!out || typeof out !== 'string') {
    const action = (entry.toolArgs as { action?: string } | undefined)?.action ?? 'propose';
    return action === 'propose' ? { type: 'log', level: 'info', message: zh ? '排阵容中…' : 'Planning the lineup…' } : undefined;
  }
  const card = parseCard<DirectorLineupCardData>(entry, 'director-lineup');
  return card ? { type: 'director_lineup', card } : undefined;
}

export function directorLineupTitle(args: { action?: unknown; reviewer?: unknown } | undefined, zh: boolean, tool = 'director_lineup'): string {
  if (tool === 'director_review') {
    const who = typeof args?.reviewer === 'string' ? ` · ${args.reviewer}` : '';
    return (zh ? '审查结果' : 'Review') + who;
  }
  if (tool === 'director_merge') {
    return args?.action === 'merge' ? (zh ? '合并' : 'Merge') : (zh ? '合并预演' : 'Merge preview');
  }
  const a = typeof args?.action === 'string' ? args.action : 'propose';
  if (a === 'pin') return zh ? '改阵容' : 'Change lineup';
  if (a === 'clear') return zh ? '忘掉记住的阵容' : 'Forget lineup';
  return zh ? '建议阵容' : 'Suggested lineup';
}
