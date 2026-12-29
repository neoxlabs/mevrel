/**
 * ⌘K 面板里的「跳转 / 命令」(11-29, 清单 9.2): 找会话 / 项目 / 打开 Hub 某家 / 切主题和背景配色。
 *
 * 面板原来只搜消息正文; 现在先列命中的命令, 底下照旧是消息全文命中。
 * 这里只放纯数据 + 打分, 命令由 host 拼 (它手里有切会话 / 切项目 / 切主题的回调)。
 */

export type PaletteGroup = 'action' | 'port' | 'session' | 'project' | 'hub' | 'theme';

export interface PaletteCommand {
  id: string;
  group: PaletteGroup;
  title: string;
  /** 右侧的淡字 (时间 / 路径 / 快捷键) */
  hint?: string;
  /** 额外能搜到它的词 (英文名 / 别名), 不显示 */
  keywords?: string;
  /** 左侧小图 (Hub 的 logo / 主题色块) */
  icon?: string;
  /** 当前就是这个 (当前主题 / 当前项目), 打个勾 */
  current?: boolean;
  run: () => void;
}

export const GROUP_LABEL: Record<PaletteGroup, { zh: string; en: string }> = {
  action: { zh: '操作', en: 'Actions' },
  session: { zh: '会话', en: 'Chats' },
  project: { zh: '项目', en: 'Projects' },
  port: { zh: '本机端口', en: 'Local ports' },
  hub: { zh: 'Agent Hub', en: 'Agent Hub' },
  theme: { zh: '外观', en: 'Appearance' },
};

const GROUP_ORDER: PaletteGroup[] = ['action', 'port', 'session', 'project', 'hub', 'theme'];

/** 一条命令对 query 的分数; 0 = 不命中。每个词都要命中 (标题或关键词), 标题开头 > 标题包含 > 关键词 */
export function scoreCommand(c: Pick<PaletteCommand, 'title' | 'keywords' | 'hint'>, query: string): number {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return 0;
  const title = c.title.toLowerCase();
  const extra = `${c.keywords ?? ''} ${c.hint ?? ''}`.toLowerCase();
  let score = 0;
  for (const t of terms) {
    if (title.startsWith(t)) score += 30;
    else if (title.split(/[\s·/\\-]+/).some((w) => w.startsWith(t))) score += 20;
    else if (title.includes(t)) score += 12;
    else if (extra.includes(t)) score += 5;
    else return 0;
  }
  /* 短标题更像用户要的那个 */
  return score - Math.min(10, title.length / 8);
}

/**
 * 有 query: 按分数挑 (同分按组序), 最多 max 条, 会话最多占 5 条免得把命令挤掉。
 * 没 query: 给一个起手清单 —— 操作全给、本机端口 4 个、最近会话 5 条、项目 3 条、Hub 只给「打开」那一条。
 */
export function rankCommands(cmds: PaletteCommand[], query: string, max = 8, only?: PaletteGroup): PaletteCommand[] {
  const q = query.trim();
  /* 底部页签选了某一类: 只看这一类, 多给一些 */
  if (only) {
    const own = cmds.filter((c) => c.group === only);
    if (!q) return own.slice(0, 30);
    return own.map((c, i) => ({ c, i, s: scoreCommand(c, q) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s || a.i - b.i).slice(0, 30).map((x) => x.c);
  }
  if (!q) {
    const pick = (g: PaletteGroup, n: number) => cmds.filter((c) => c.group === g).slice(0, n);
    return [...pick('action', 3), ...pick('session', 5), ...pick('project', 3)];
  }
  const scored = cmds
    .map((c, i) => ({ c, i, s: scoreCommand(c, q) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || GROUP_ORDER.indexOf(a.c.group) - GROUP_ORDER.indexOf(b.c.group) || a.i - b.i);
  const out: PaletteCommand[] = [];
  let sessions = 0;
  for (const { c } of scored) {
    if (c.group === 'session' && ++sessions > 5) continue;
    out.push(c);
    if (out.length >= max) break;
  }
  return out;
}
