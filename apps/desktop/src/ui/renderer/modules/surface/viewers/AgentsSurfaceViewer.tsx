import React, { useEffect, useMemo, useState } from 'react';
import type { Surface } from '../../../state/surfaceStore';
import { useI18n } from '../../../hooks/useI18n';
import { useTeamBoard, type TeamBoardMember, type TeamBoardSnapshot } from '../../../state/teamBoardStore';
import { readSessionTimeline } from '../../../state/sessionTimelineReader';
import { mapTimelineEntriesToRows } from '../../agent-timeline/mapTimelineToRows';
import { entryStepTitle, formatSubAgentResultStatus } from '../../agent-timeline/mapTimeline';
import TimelineSteps from '../../agent-timeline/TimelineSteps';
import { useTimelineDensityPreference } from '../../agent-timeline/timelinePreferences';
import { Logo, dotOf, prefill, checkLabel, statusMeta, prettyModel, pauseLabel, supersedingCheck, shortTask } from '../../agent-timeline/TeamBoardPill';
import { abortSubAgent } from '../../../state/subAgentsStore';
import { ContextMenu, type ContextMenuItem } from '../../../components/ContextMenu';
import { FileTypeIcon } from '../../../components/FileTypeIcon';
import type { TimelineEntry } from '../../../utils/workspaceUtils';
import { dropDuplicatedSubStepText } from '../../agent-timeline/dropDuplicatedSubStepText';
import { dropStreamCopies } from '../../agent-timeline/dropStreamCopies';
import '../../agent-timeline/teamBoard.css';
import { SurfaceEmptyHero } from '../SurfaceEmptyHero';

type ViewMode = 'single' | 'grid' | 'list';
const MODE_KEY = 'neox:agents-surface.mode';
const COLS_KEY = 'neox:agents-surface.cols';

const isLive = (m: TeamBoardMember | undefined) => m?.status === 'running' || m?.status === 'stalled';

/* ─────────────── 数据 ─────────────── */

/** 正文: 库里放在 detail, 直播放在 content / text —— 取第一个非空的 (空串不算) */
const textOf = (e: TimelineEntry) => {
  const r = e as { detail?: string; content?: string; text?: string };
  return String([r.detail, r.content, r.text, e.title].find((v) => typeof v === 'string' && v.trim()) ?? '');
};
const msgKey = (e: TimelineEntry) => (e.type === 'user_message' || e.type === 'assistant_message'
  ? `${e.type}:${textOf(e).replace(/\s+/g, '').slice(0, 160)}` : '');

const TICK_MS = 1000;
const tickSubs = new Set<(n: number) => void>();
let tickTimer: ReturnType<typeof setInterval> | null = null;
let tickN = 0;
function subscribeTick(fn: (n: number) => void): () => void {
  tickSubs.add(fn);
  if (!tickTimer) {
    tickTimer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      tickN += 1;
      for (const f of tickSubs) { try { f(tickN); } catch { /* 一张卡出错不影响别的 */ } }
    }, TICK_MS);
  }
  return () => {
    tickSubs.delete(fn);
    if (tickSubs.size === 0 && tickTimer) { clearInterval(tickTimer); tickTimer = null; }
  };
}

/** 元素在不在视野里 (卡片滚出去就不读) */
function useInView<T extends Element>(): [React.RefObject<T | null>, boolean] {
  const ref = React.useRef<T>(null);
  const [inView, setInView] = useState(true);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((es) => setInView(es.some((e) => e.isIntersecting)), { rootMargin: '120px' });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return [ref, inView];
}

interface TimelinePace {
  /** 库里读多少条 (卡片只要尾巴, 库从最新端往回读) */
  limit: number;
  /** 每几下钟看一次直播 */
  memEveryTicks: number;
  /** 每几下钟补读一次库 (在跑时) */
  diskEveryTicks: number;
  /** false = 不在视野里, 先不读 */
  active?: boolean;
}
const PACE_SINGLE: TimelinePace = { limit: 3000, memEveryTicks: 1, diskEveryTicks: 6 };
const PACE_TILE: TimelinePace = { limit: 60, memEveryTicks: 2, diskEveryTicks: 20 };

/**
 * 库里的历史 + 内存里落库之后才到的直播。
 */
function useMemberTimeline(member: TeamBoardMember | undefined, pace: TimelinePace = PACE_SINGLE): TimelineEntry[] {
  const [disk, setDisk] = useState<TimelineEntry[]>([]);
  const [mem, setMem] = useState<TimelineEntry[]>([]);
  const id = member?.id;
  const live = isLive(member);
  const active = pace.active !== false;
  const { limit, memEveryTicks, diskEveryTicks } = pace;
  /* 成员状态一变 (交付了 / 卡住了) 就重读一次库, 不等下一个周期 */
  const status = member?.status;
  useEffect(() => {
    setDisk([]); setMem([]);
    if (!id) return;
    let cancelled = false;
    let lastMem: TimelineEntry[] | null = null;
    const readDisk = async () => {
      try {
        const page = await (window as any).neox?.timelinePage?.(id, { limit });
        const list = page?.ok && Array.isArray(page.entries) ? [...page.entries as TimelineEntry[]] : [];
        /* 只取尾巴时库按「从最新往回」给, 顺序不保证 —— 按序号 / 时间排正 (不排的话卡片最后一行成了第一句话) */
        list.sort((a, b) => (Number(a.sequence ?? NaN) - Number(b.sequence ?? NaN)) || (Number(a.timestamp ?? 0) - Number(b.timestamp ?? 0)));
        if (!cancelled) setDisk(list);
      } catch { /* 读不到就只看直播 */ }
    };
    const readMem = () => {
      const m = readSessionTimeline(id);
      if (m && m !== lastMem) { lastMem = m; if (!cancelled) setMem(m); }
    };
    void readDisk();
    readMem();
    if (!live || !active) return () => { cancelled = true; };
    const unsub = subscribeTick((n) => {
      if (n % memEveryTicks === 0) readMem();
      if (n % diskEveryTicks === 0) void readDisk();
    });
    return () => { cancelled = true; unsub(); };
  }, [id, live, active, limit, memEveryTicks, diskEveryTicks, status]);
  return useMemo(() => {
    const ts = (e: TimelineEntry) => Number(e.timestamp ?? 0);
    const diskEnd = disk.reduce((mx, e) => Math.max(mx, ts(e)), 0);
    const tail = disk.length === 0 ? mem : mem.filter((e) => ts(e) > diskEnd || e.pending);
    const seen = new Map<string, number>();
    const out: TimelineEntry[] = [];
    for (const e of [...disk, ...tail]) {
      const k = msgKey(e);
      if (k) {
        const at = seen.get(k);
        if (at !== undefined) {
          if (String(e.id ?? '').startsWith('sub-result-')) out[at] = e;
          continue;
        }
        seen.set(k, out.length);
      }
      out.push(e);
    }
    /* server 补的那份工具步骤跟直播那份重复时只留一份 (卡片的步数、最近几步也就不会翻倍);
     * 直播把几步的话并成一段的那份, 整段比对去不掉 —— 按段比对丢掉 (dropStreamCopies) */
    return dropDuplicatedSubStepText(dropStreamCopies(out));
  }, [disk, mem]);
}

const STEP_TYPES = new Set(['tool_call', 'edit_file', 'file_stream', 'tool_error']);

/** 消息正文的第一句, 去掉 markdown 记号 (卡片上不该出现 `## | **` 这些) */
function plainFirstLine(s: string): string {
  const rows = s.split('\n').map((l) => ({ heading: /^\s*(#|\|)/.test(l), text: l.replace(/^[#>*\-\s|]+/, '').replace(/[*`|]+/g, '').trim() }))
    .filter((r) => r.text && !/^[-:| ]+$/.test(r.text));
  /* 标题 (「## 交付」「完成情况」) 不是一句话 —— 取第一句正文, 实在没有才用标题 */
  const line = rows.find((r) => !r.heading && r.text.length >= 4) ?? rows[0];
  return (line?.text ?? '').replace(/\s+/g, ' ');
}

/** 卡片窄: 绝对路径只留文件名 (`/tmp/collab-viz/test_stack.py` → `test_stack.py`) */
function shortPaths(s: string): string {
  return s.replace(/(?:~|\.{0,2})?(?:\/[\w.@+-]+){2,}\/([\w.@+-]+)/g, '$1');
}

export function friendlyError(s: string, isZh: boolean): string {
  const t = s.replace(/^[\s❌✗✘×!]+/u, '').trim();
  const R: Array<[RegExp, string, string]> = [
    [/content truncated|TOOL_MISSING_CONTENT|without `?content`?/i, '写文件失败：模型没有给出文件内容', 'Write failed: the model sent no file content'],
    [/TOOL_MISSING_EDIT_PAYLOAD|without the replacement|missing new_string/i, '修改文件失败：模型没有给出替换内容', 'Edit failed: the model sent no replacement'],
    [/TOOL_ARGS_TRUNCATED|arguments were truncated/i, '工具调用不完整：模型输出被截断', 'Tool call incomplete: model output was cut off'],
    [/\b429\b|rate.?limit|too many requests/i, '模型繁忙，被限流', 'Model busy (rate limited)'],
    [/timed? ?out|timeout|ETIMEDOUT/i, '模型响应超时', 'Model timed out'],
    [/ECONNRESET|ENOTFOUND|network|fetch failed|socket hang up/i, '网络中断', 'Network error'],
    [/用户从界面停止|stopped by user|user aborted/i, '已停止', 'Stopped'],
    [/quota|额度|insufficient/i, '额度不足', 'Out of quota'],
  ];
  for (const [re, zh, en] of R) if (re.test(t)) return isZh ? zh : en;
  return t.replace(/^(?:Tool\s+)?[\w.-]+\s*:\s*/i, '').replace(/^Error:\s*/i, '') || t;
}
const looksLikeError = (s: string) => /^[\s]*[❌✗✘]|^\s*(?:Tool\s+[\w.-]+:|Error:)|TOOL_[A-Z_]+/u.test(s);

/** 一条条目的一行说法 —— 工具行跟主区时间线同一个标题 */
function stepLine(e: TimelineEntry, isZh: boolean): string {
  if (e.type === 'thinking') return isZh ? '思考' : 'Thinking';
  if (e.type === 'assistant_message' || e.type === 'assistant_prefix') {
    /* 子 agent 收尾那条 (库里原文是 `[原因 · 123s · 12 工具]`) 翻成一行状态, 卡片不再露原文 */
    if (e.type === 'assistant_message' && String(e.id ?? '').startsWith('sub-result-')) {
      const status = formatSubAgentResultStatus(textOf(e), isZh);
      if (status) return status;
    }
    return plainFirstLine(textOf(e));
  }
  if (STEP_TYPES.has(e.type)) {
    /* 「执行命令 · pytest -q」每行都带同一个前缀, 看着像噪音 —— 命令写成 `$ pytest -q` */
    return shortPaths((entryStepTitle(e) || e.title || '').replace(/\s+/g, ' ').trim()).replace(/^(执行命令|运行命令|Run(?:ning)? command)\s*[·:：]\s*/i, '$ ');
  }
  return '';
}

/** 卡片要的东西: 现在在干什么、最近几步、走了几步 */
function digest(entries: TimelineEntry[], member: TeamBoardMember, isZh: boolean) {
  const lines: Array<{ id: string; text: string; pending: boolean; isText: boolean }> = [];
  /* 暂停的: 时间线尾巴那条网络报错原文不进卡片 (角标已经说了「网络断了」) */
  const pauseErr = member.status === 'paused' && member.claim ? plainFirstLine(member.claim).slice(0, 40) : '';
  for (const e of entries) {
    if (e.type === 'user_message') continue;
    const raw = stepLine(e, isZh);
    if (!raw) continue;
    if (pauseErr && plainFirstLine(raw).includes(pauseErr.replace(/^[^:]+:\s*/, '').slice(0, 24))) continue;
    const text = looksLikeError(raw) || e.type === 'tool_error' ? friendlyError(raw, isZh) : raw;
    /* 同一句连着出现 (流式那条 + 落库那条 / 思考连着几段) 只算一次 */
    if (lines.length && lines[lines.length - 1].text === text) { lines[lines.length - 1].pending = !!e.pending; continue; }
    lines.push({ id: e.id, text, pending: !!e.pending, isText: e.type === 'assistant_message' });
  }
  const steps = entries.filter((e) => STEP_TYPES.has(e.type)).length;
  const live = isLive(member);
  /* 交付了的: 最后一行是它交付时说的第一句 (右上角已经写了结果, 这里不再写「已交付」) */
  const last = lines[lines.length - 1];
  /* 暂停的: claim 是网络报错原文, 角标已经说了「网络断了」—— 正文放它断之前最后说的话 / 做的事 */
  const claimRaw = !live && member.claim && member.status !== 'paused' ? plainFirstLine(member.claim) : '';
  /* 没做成的成员, 账本里的 claim 是程序报错原文 —— 翻成人话 */
  const claimLine = claimRaw && looksLikeError(claimRaw) ? friendlyError(claimRaw, isZh) : claimRaw;
  const now = claimLine || (last?.text ?? (live ? (isZh ? '准备中' : 'Starting') : statusMeta(member, Date.now(), isZh)));
  const recent = (claimLine ? lines.slice(-1) : lines.slice(-2, -1)).filter((l) => l.text !== now);
  return { steps, recent: recent.map((l) => ({ ...l, text: shortPaths(l.text) })), now: shortPaths(now), nowPending: live && !!last?.pending, nowIsText: !!last?.isText, live };
}

/** 派活那句: 第一条用户消息 */
function splitTask(entries: TimelineEntry[]): { task: string; rest: TimelineEntry[] } {
  const i = entries.findIndex((e) => e.type === 'user_message');
  if (i < 0) return { task: '', rest: entries };
  return { task: textOf(entries[i]), rest: [...entries.slice(0, i), ...entries.slice(i + 1)] };
}

/** 标签 / 卡片名: 角色唯一就写角色; 同角色好几个人就带上在干什么 */
function memberLabel(m: TeamBoardMember, all: TeamBoardMember[]): string {
  const role = m.role || '';
  const dup = !role || all.filter((x) => x.role === m.role).length > 1;
  if (!dup) return role;
  /* 跟团队药丸同一套: 跳过「仓库路径：…」背景句、路径只留文件名、去「任务：」 */
  const what = (shortTask(m.task, 16) || m.id).replace(/^(写|实现|负责)\s*/, '').split(/[，,]/)[0].trim();
  return role ? `${role} · ${what}` : what;
}

/** 右侧一个数: 在跑 → 跑了多久; 交付了 → 真实检查; 其他 → 状态 */
function resultOf(m: TeamBoardMember, isZh: boolean): { text: string; tone: string } {
  if (isLive(m)) return { text: statusMeta(m, Date.now(), isZh), tone: m.status === 'stalled' ? 'warn' : 'run' };
  if (m.status === 'completed') {
    if (!m.lastCheck) return { text: isZh ? '没跑检查' : 'no checks', tone: 'muted' };
    const bad = !m.lastCheck.ok || /\d+\s+(failed|errors?)/i.test(m.lastCheck.tail);
    return { text: checkLabel(m.lastCheck, isZh), tone: bad ? 'bad' : /\d+\s+passed/i.test(m.lastCheck.tail) ? 'ok' : 'muted' };
  }
  return { text: statusMeta(m, Date.now(), isZh), tone: m.status === 'aborted' ? 'muted' : 'bad' };
}

/* ─────────────── 视图 ─────────────── */

const ModeIcon: React.FC<{ mode: ViewMode }> = ({ mode }) => (
  <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden>
    {mode === 'single' && <rect x="2" y="2" width="10" height="10" rx="2" />}
    {mode === 'grid' && <><rect x="1.8" y="1.8" width="4.4" height="4.4" rx="1" /><rect x="7.8" y="1.8" width="4.4" height="4.4" rx="1" /><rect x="1.8" y="7.8" width="4.4" height="4.4" rx="1" /><rect x="7.8" y="7.8" width="4.4" height="4.4" rx="1" /></>}
    {mode === 'list' && <><path d="M2 3.5h10M2 7h10M2 10.5h10" /></>}
  </svg>
);


const fmtClock = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` : `${m}:${String(s % 60).padStart(2, '0')}`;
};
const fmtTok = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 100) / 10}k` : String(n));
const tokTotal = (m: TeamBoardMember) => (m.tokens ? m.tokens.input + m.tokens.output + m.tokens.cacheRead : 0);

/** logo 外一圈进度: 有参照 (同角色已交付的中位用时) 就画到「用时 / 预计」, 没有就转; 交付了一整圈绿 */
const ProgressLogo: React.FC<{ m: TeamBoardMember; now: number; size?: number }> = ({ m, now, size = 30 }) => {
  const r = size / 2 - 1.5;
  const c = 2 * Math.PI * r;
  const live = isLive(m);
  /* 交付了 = 一整圈绿; 没做成 / 中断 = 一整圈红 (一眼看得出谁出事了) */
  const ratio = live && m.expectedMs ? Math.min(0.95, (now - m.startedAt) / m.expectedMs)
    : m.status === 'completed' || m.status === 'failed' || m.status === 'interrupted' || m.status === 'paused' ? 1 : 0;
  const merged = !!supersedingCheck(m, React.useContext(LeadCheckCtx));
  const tone = merged ? 'ok' : m.status === 'stalled' || m.status === 'paused' ? 'warn' : live ? 'run' : m.status === 'completed' ? 'ok' : m.status === 'aborted' ? 'muted' : 'bad';
  return (
    <span className={`nx-ag-plogo is-${tone}${live && !m.expectedMs ? ' is-spin' : ''}`} style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden>
        <circle cx={size / 2} cy={size / 2} r={r} className="nx-ag-plogo-track" />
        <circle
          cx={size / 2} cy={size / 2} r={r} className="nx-ag-plogo-arc"
          strokeDasharray={live && !m.expectedMs ? `${c * 0.28} ${c}` : `${c * ratio} ${c}`}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
      </svg>
      <span className="nx-ag-plogo-in"><Logo model={m.model} dot="idle" size={Math.round(size * 0.56)} /></span>
    </span>
  );
};


/** 写过的文件: 文件类型图标叠一摞, 名字在悬停里 */
const FileStack: React.FC<{ files: string[]; count: number }> = ({ files, count }) => {
  if (count === 0) return null;
  /* 同类型只摆一个图标 (三个一样的 Python 图标不带信息), 最多三种; 总数写在最后 */
  const byExt = new Map<string, string>();
  for (const f of files) {
    const ext = (/\.([\w]+)$/.exec(f)?.[1] ?? f).toLowerCase();
    if (!byExt.has(ext)) byExt.set(ext, f);
  }
  const shown = [...byExt.values()].slice(0, 3);
  return (
    <span className="nx-ag-files" title={files.join('\n') + (count > files.length ? `\n+${count - files.length}` : '')}>
      {shown.map((f) => <span key={f} className="nx-ag-file"><FileTypeIcon path={f} size={14} /></span>)}
      {count > 1 && <span className="nx-ag-files-n">{count}</span>}
    </span>
  );
};

/** 真实检查: 勾 / 叉 + 通过数 (命令和原文在悬停里) */
/** 统筹合并后的检查 —— 成员自己副本里的失败被它取代时, 卡片以它为准 (跟团队药丸同一条规则) */
const LeadCheckCtx = React.createContext<TeamBoardSnapshot['leadCheck']>(undefined);

const CheckBadge: React.FC<{ m: TeamBoardMember; isZh: boolean }> = ({ m, isZh }) => {
  const later = supersedingCheck(m, React.useContext(LeadCheckCtx));
  const c = later ?? m.lastCheck;
  /* 外因暂停 (网络 / 限流): 黄色, 不是没做成 */
  if (m.status === 'paused' && !later) {
    return (
      <span className="nx-ag-chk is-warn" title={isZh ? '外因停下, 已做的改动都留着, 可以接着干' : 'Stopped by an outside cause; its work is kept and it can continue'}>
        <svg width="11" height="11" viewBox="0 0 12 12" aria-hidden><path d="M4.5 3.5v5M7.5 3.5v5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
        <span className="nx-ag-chk-k">{pauseLabel(m.pauseReason, isZh)}</span>
      </span>
    );
  }
  /* 没做成 / 被打断: 不管跑没跑过检查, 先说这个 —— 一眼要看得出它出事了 */
  if (m.status === 'failed' || m.status === 'interrupted') {
    return (
      <span className="nx-ag-chk is-bad" title={m.claim ? (looksLikeError(m.claim) ? friendlyError(m.claim, isZh) : m.claim) : ''}>
        <svg width="11" height="11" viewBox="0 0 12 12" aria-hidden><path d="M3.5 3.5l5 5M8.5 3.5l-5 5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
        <span className="nx-ag-chk-k">{m.status === 'failed' ? (isZh ? '没做成' : 'failed') : (isZh ? '中断' : 'interrupted')}</span>
      </span>
    );
  }
  if (!c) return null;
  /* 跑过检查、过了、但输出里没有通过数: 一个灰色「✓ 检查」不带任何信息 —— 不画 (详情在右键里) */
  if (c.ok && !/\d+\s+(passed|failed|errors?)/i.test(c.tail)) return null;
  const passed = Number(/(\d+)\s+passed/i.exec(c.tail)?.[1] ?? 0);
  const failed = Number(/(\d+)\s+failed/i.exec(c.tail)?.[1] ?? 0) + Number(/(\d+)\s+errors?/i.exec(c.tail)?.[1] ?? 0);
  const bad = !c.ok || failed > 0;
  const tone = bad ? 'bad' : passed ? 'ok' : 'muted';
  return (
    <span className={`nx-ag-chk is-${tone}`} title={`${later ? (isZh ? '合并后统筹的检查: ' : 'Lead check after merge: ') : ''}${c.command}\n→ ${c.tail}${later && m.lastCheck ? `\n${isZh ? '它在自己副本里 (合并前)' : 'Its own copy (before merge)'}: ${m.lastCheck.tail}` : ''}`}>
      <svg width="11" height="11" viewBox="0 0 12 12" aria-hidden>
        {bad ? <path d="M3.5 3.5l5 5M8.5 3.5l-5 5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          : <path d="M2.8 6.3l2.2 2.2 4.4-4.6" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />}
      </svg>
      {bad && failed ? <b>{failed}</b> : passed ? <b>{passed}</b> : null}
      {!passed && !failed && !bad ? <span className="nx-ag-chk-k">{isZh ? '检查' : 'check'}</span> : null}
    </span>
  );
};

/** 每秒刷新一次的「现在」(只给在跑的计时用, 跟读数据的钟是同一个) */
function useNow(enabled: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => (enabled ? subscribeTick(() => setNow(Date.now())) : undefined), [enabled]);
  return now;
}

/** 团队一条: 并发槽位 (几个在跑 / 上限多少 / 几个排队) · 全队进度 (每人一段, 按状态上色) · 总用量 · 总用时 */
const TeamStrip: React.FC<{ members: TeamBoardMember[]; queued: number; maxConcurrent?: number; isZh: boolean }> = ({ members, queued, maxConcurrent, isZh }) => {
  const live = members.filter(isLive);
  const now = useNow(live.length > 0);
  /* 外部成员 (本机 Codex / Claude Code) 不占并发名额: 槽位只算自家的, 外部的另画在后面 */
  const liveOwn = live.filter((m) => !m.external);
  const liveExt = live.filter((m) => m.external);
  const slots = Math.max(maxConcurrent ?? 0, liveOwn.length);
  const start = Math.min(...members.map((m) => m.startedAt));
  const end = live.length ? now : Math.max(...members.map((m) => m.endedAt ?? m.lastActivityAt));
  const tokens = members.reduce((s, m) => s + tokTotal(m), 0);
  const order: Record<string, number> = { completed: 0, running: 1, stalled: 2, failed: 3, interrupted: 3, aborted: 4 };
  const segs = [...members].sort((a, b) => (order[a.status] ?? 5) - (order[b.status] ?? 5));
  const delivered = members.filter((m) => m.status === 'completed').length;
  return (
    <div className="nx-ag-strip">
      {/* 并发槽位只在有人在跑 / 排队时出现 —— 都收尾了还摆一排灰格子, 读不出任何东西 */}
      {(live.length > 0 || queued > 0) && (
        <span className="nx-ag-slots" title={isZh
          ? `同时最多 ${slots} 个 · 在跑 ${liveOwn.length}${queued ? ` · 排队 ${queued}` : ''}${liveExt.length ? ` · 另有 ${liveExt.length} 个在本机外部工具上跑 (不占名额)` : ''}`
          : `${liveOwn.length}/${slots} running${queued ? `, ${queued} queued` : ''}${liveExt.length ? `, +${liveExt.length} on local agents` : ''}`}>
          {Array.from({ length: slots }, (_, i) => <i key={i} className={i < liveOwn.length ? 'is-on' : ''} />)}
          {Array.from({ length: Math.min(queued, 6) }, (_, i) => <i key={`q${i}`} className="is-q" />)}
          {liveExt.length > 0 && <span className="nx-ag-slots-ext">{liveExt.map((m) => <i key={m.id} className="is-ext" />)}</span>}
        </span>
      )}
      <span className="nx-ag-progress" title={isZh ? `${delivered}/${members.length + queued} 已交付` : `${delivered}/${members.length + queued} delivered`}>
        {segs.map((m) => <i key={m.id} className={`is-${m.status}`} />)}
        {Array.from({ length: queued }, (_, i) => <i key={`q${i}`} className="is-queued" />)}
      </span>
      {tokens > 0 && (
        <span className="nx-ag-tok is-team" title={isZh ? '全队用量 (含本机外部工具用你自己账号的部分)' : 'Team usage'}>{fmtTok(tokens)} tokens</span>
      )}
      {Number.isFinite(start) && <span className="nx-ag-clock" title={isZh ? '全队用时' : 'Team elapsed'}>{fmtClock(end - start)}</span>}
    </div>
  );
};

/** 一张卡: 只读尾巴, 现在在干什么最醒目 */
const MemberTile: React.FC<{
  m: TeamBoardMember; all: TeamBoardMember[]; isZh: boolean;
  onOpen: () => void; onMenu: (e: React.MouseEvent) => void;
}> = ({ m, all, isZh, onOpen, onMenu }) => {
  const [ref, inView] = useInView<HTMLDivElement>();
  const entries = useMemberTimeline(m, { ...PACE_TILE, active: inView });
  const d = useMemo(() => digest(entries, m, isZh), [entries, m, isZh]);
  const live = isLive(m);
  const now = useNow(live && inView);
  const elapsed = (m.endedAt ?? (live ? now : m.lastActivityAt)) - m.startedAt;
  const left = live && m.expectedMs ? m.expectedMs - (now - m.startedAt) : undefined;
  const steps = m.steps ?? d.steps;
  const tok = tokTotal(m);
  return (
    <div
      ref={ref}
      className={`nx-ag-tile is-${m.status}${m.external ? ' is-external' : ''}`}
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onContextMenu={onMenu}
      onKeyDown={(e) => { if (e.key === 'Enter') onOpen(); }}
      title={m.task}
    >
      <div className="nx-ag-tile-head">
        <ProgressLogo m={m} now={now} />
        <span className="nx-ag-tile-who">
          <span className="nx-ag-tile-name">{memberLabel(m, all)}</span>
          {/* 第二行: 谁在干 —— 本机外部工具 (Codex · 本机) 还是我们的模型 (V4.1 Flash 特惠), 用时 / 预计剩余跟在后面 */}
          <span className="nx-ag-tile-time">
            <span className={`nx-ag-exec${m.external ? ' is-external' : ''}`}>{executorLabel(m, isZh)}</span>
            <span className="nx-ag-clock">{fmtClock(elapsed)}</span>
            {left !== undefined && (
              <span className="nx-ag-eta" title={isZh ? '按同角色已交付成员的用时估的' : 'Estimated from teammates in the same role'}>
                {left > 0 ? (isZh ? `约剩 ${Math.max(1, Math.round(left / 60_000))} 分` : `~${Math.max(1, Math.round(left / 60_000))}m left`) : (isZh ? '超出预计' : 'over estimate')}
              </span>
            )}
          </span>
        </span>
        <TileStatus m={m} isZh={isZh} />
      </div>
      <ol className="nx-ag-tile-log">
        {d.recent.map((l, i) => <li key={`${l.id}-${i}`} style={{ ['--i' as string]: d.recent.length - i }}>{l.text}</li>)}
        <li className={`is-now${d.nowPending ? ' is-pending' : ''}${d.nowIsText ? ' is-text' : ''}${d.live ? '' : ' is-done'}`}>{d.now}</li>
      </ol>
      <div className="nx-ag-tile-foot">
        <FileStack files={m.files} count={m.fileCount} />
        {tok > 0 && <span title={tokenTip(m, isZh)}>{fmtTok(tok)} tokens</span>}
      </div>
    </div>
  );
};

/** 谁在干: 本机外部工具写「Codex · 本机」, 我们的模型写好读的模型名 */
function executorLabel(m: TeamBoardMember, isZh: boolean): string {
  /* logo 已经说了是哪家 —— 我们的模型不再重复品牌名 (「DeepSeek V4.1 Fl…」被截断), 写「V4.1 Flash 特惠」;
   * 外部工具的名字本身就是品牌 (Codex), 保留 */
  const name = prettyModel(m.model, isZh, !!m.external) || (isZh ? '同主 Agent' : 'lead model');
  return name;
}

/** 顶部标签名: 子 Agent 的名字 / 引擎 + 同名序号 (「Codex 1」「Antigravity」); 任务见悬停 */
function tabLabel(m: TeamBoardMember, all: TeamBoardMember[], isZh: boolean): string {
  const base = executorLabel(m, isZh);
  const same = all.filter((x) => executorLabel(x, isZh) === base);
  return same.length > 1 ? `${base} ${same.indexOf(m) + 1}` : base;
}

function tokenTip(m: TeamBoardMember, isZh: boolean): string {
  if (!m.tokens) return '';
  const own = m.external ? (isZh ? '\n用的是你自己的账号, 不算 Mevrel 的额度' : '\nYour own account, not Mevrel quota') : '';
  return (isZh
    ? `输入 ${fmtTok(m.tokens.input)} · 输出 ${fmtTok(m.tokens.output)} · 缓存命中 ${fmtTok(m.tokens.cacheRead)}`
    : `in ${fmtTok(m.tokens.input)} · out ${fmtTok(m.tokens.output)} · cache ${fmtTok(m.tokens.cacheRead)}`) + own;
}

/** 列表里的状态: 一个图标 —— 没做成红叉、中断 / 暂停黄色暂停符、交付了有真实数就 ✓N; 原因在悬停 */
const StatusMark: React.FC<{ m: TeamBoardMember; isZh: boolean }> = ({ m, isZh }) => {
  const later = supersedingCheck(m, React.useContext(LeadCheckCtx));
  const tip = statusMeta(m, Date.now(), isZh);
  if (m.status === 'failed') {
    return <span className="nx-ag-mark is-bad" title={m.claim ? (looksLikeError(m.claim) ? friendlyError(m.claim, isZh) : m.claim) : tip}><svg width="10" height="10" viewBox="0 0 12 12" aria-hidden><path d="M3.5 3.5l5 5M8.5 3.5l-5 5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg></span>;
  }
  if ((m.status === 'interrupted' || m.status === 'paused') && !later) {
    return <span className="nx-ag-mark is-warn" title={tip}><svg width="10" height="10" viewBox="0 0 12 12" aria-hidden><path d="M4.2 3v6M7.8 3v6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg></span>;
  }
  const c = later ?? m.lastCheck;
  const pass = c && /(\d+)\s+passed/i.exec(c.tail)?.[1];
  const fail = c && !later && /(\d+)\s+(failed|errors?)/i.exec(c.tail)?.[1];
  if (m.status === 'completed' && (pass || fail)) {
    return <span className={`nx-ag-mark is-num ${fail ? 'is-bad' : 'is-ok'}`} title={`${c!.command}\n→ ${c!.tail}`}>{fail ? `✗${fail}` : `✓${pass}`}</span>;
  }
  return <span className="nx-ag-mark" />;
};

/** 卡片右上角: 没做成 / 中断 / 暂停 → 一颗能点的圆按钮 (颜色即状态, 点了让它接着干); 其余同列表的图标 */
const TileStatus: React.FC<{ m: TeamBoardMember; isZh: boolean }> = ({ m, isZh }) => {
  const later = supersedingCheck(m, React.useContext(LeadCheckCtx));
  const stuck = m.status === 'failed' || ((m.status === 'interrupted' || m.status === 'paused') && !later);
  if (!stuck) return <StatusMark m={m} isZh={isZh} />;
  const why = m.status === 'failed' && m.claim ? (looksLikeError(m.claim) ? friendlyError(m.claim, isZh) : m.claim) : statusMeta(m, Date.now(), isZh);
  return (
    <button
      type="button"
      className={`nx-tb-go is-${m.status === 'failed' ? 'bad' : 'warn'}`}
      title={`${why}\n${isZh ? '点一下让它接着干' : 'Click to continue'}`}
      aria-label={isZh ? '继续' : 'Continue'}
      onClick={(e) => { e.stopPropagation(); prefill(isZh ? `让 ${m.id} 接着干：` : `Have ${m.id} continue: `); }}
    >
      {m.status === 'failed'
        ? <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M13 8a5 5 0 1 1-1.5-3.6M13 2.8v3h-3" /></svg>
        : <svg width="11" height="11" viewBox="0 0 16 16" fill="currentColor" aria-hidden><path d="M5 3.2v9.6a.7.7 0 0 0 1.05.6l7.6-4.8a.7.7 0 0 0 0-1.2l-7.6-4.8A.7.7 0 0 0 5 3.2Z" /></svg>}
    </button>
  );
};

/** 列表一行: 人多时用 */
const MemberLine: React.FC<{
  m: TeamBoardMember; all: TeamBoardMember[]; isZh: boolean;
  onOpen: () => void; onMenu: (e: React.MouseEvent) => void;
}> = ({ m, all, isZh, onOpen, onMenu }) => {
  const [ref, inView] = useInView<HTMLDivElement>();
  const entries = useMemberTimeline(m, { ...PACE_TILE, limit: 30, active: inView });
  const d = useMemo(() => digest(entries, m, isZh), [entries, m, isZh]);
  const live = isLive(m);
  const now = useNow(live && inView);
  const elapsed = (m.endedAt ?? (live ? now : m.lastActivityAt)) - m.startedAt;
  return (
    <div ref={ref} className="nx-ag-line" role="button" tabIndex={0} onClick={onOpen} onContextMenu={onMenu} title={m.task}>
      <ProgressLogo m={m} now={now} size={24} />
      <span className="nx-ag-line-name">{memberLabel(m, all)}</span>
      <span className={`nx-ag-line-now${d.nowPending ? ' is-pending' : ''}${live ? '' : ' is-done'}`}>{d.now}</span>
      <StatusMark m={m} isZh={isZh} />
      <span className="nx-ag-clock">{fmtClock(elapsed)}</span>
    </div>
  );
};

/** 单个: 派活那句折成一行 + 完整时间线 */
const MemberSingle: React.FC<{ m: TeamBoardMember; workDir?: string; isZh: boolean }> = ({ m, workDir, isZh }) => {
  const [density] = useTimelineDensityPreference();
  const entries = useMemberTimeline(m);
  const { task, rest } = useMemo(() => splitTask(entries), [entries]);
  const [taskOpen, setTaskOpen] = useState(false);
  useEffect(() => setTaskOpen(false), [m.id]);
  const items = useMemo(
    () => mapTimelineEntriesToRows(rest, workDir, { sessionId: m.id, agentMode: 'code' }),
    [rest, workDir, m.id],
  );
  return (
    <>
      {task && (
        <button type="button" className={`nx-ag-task${taskOpen ? ' is-open' : ''}`} onClick={() => setTaskOpen((v) => !v)} title={isZh ? '派给它的任务' : 'Its task'}>
          <span className="nx-ag-task-k">{isZh ? '任务' : 'Task'}</span>
          <span className="nx-ag-task-v">{task}</span>
        </button>
      )}
      {/* 套主区时间线的同一个外壳 (.agent-timeline): 那套样式全挂在它下面 */}
      <div className={`nx-agents-body agent-timeline is-density-${density} agent-timeline--code`}>
        {items.length > 0 ? (
          <TimelineSteps key={m.id} items={items} sessionId={m.id} sessionStreaming={m.status === 'running'} scrollScope={`agents-surface:${m.id}`} />
        ) : (
          <div className="nx-agents-empty">{isZh ? '这个成员还没有动静' : 'Nothing from this member yet'}</div>
        )}
      </div>
    </>
  );
};

export const AgentsSurfaceViewer: React.FC<{ surface: Surface }> = ({ surface }) => {
  const { isZh } = useI18n();
  const meta = (surface.metadata ?? {}) as { teamId?: string; memberId?: string; workDir?: string; focusAt?: number };
  const board = useTeamBoard(meta.teamId, meta.workDir);
  const members = board?.members ?? [];
  const [selected, setSelected] = useState<string | undefined>(meta.memberId || undefined);
  const [picked, setPicked] = useState<ViewMode | null>(() => {
    try { const v = localStorage.getItem(MODE_KEY); return v === 'single' || v === 'grid' || v === 'list' ? v : null; } catch { return null; }
  });
  const [menu, setMenu] = useState<{ x: number; y: number; member?: TeamBoardMember } | null>(null);
  /* 并排时每行几张: 0 = 自动 (按右栏宽度), 2~5 = 用户定死 */
  const [cols, setColsState] = useState<number>(() => {
    try { const v = Number(localStorage.getItem(COLS_KEY)); return v >= 2 && v <= 5 ? v : 0; } catch { return 0; }
  });
  const setCols = (n: number) => { setColsState(n); try { localStorage.setItem(COLS_KEY, String(n)); } catch { /* 记不住也照样切 */ } };
  /* 从团队面板点某个成员 = 进「单个」看它。只认刚点的那一下 (focusAt 是新的): 重新挂载 / 热更新时
   * 不能因为 metadata 里还留着 memberId 就把用户选的「并排」打回「单个」 */
  useEffect(() => {
    if (!meta.memberId) return;
    setSelected(meta.memberId);
    if (meta.focusAt && Date.now() - meta.focusAt < 3000) setPicked('single');
  }, [meta.memberId, meta.focusAt]);

  const autoMode: ViewMode = members.length <= 1 ? 'single' : members.length <= 8 ? 'grid' : 'list';
  const mode: ViewMode = members.length <= 1 ? 'single' : (picked ?? autoMode);
  function setMode(next: ViewMode, remember = true) {
    setPicked(next);
    if (remember) { try { localStorage.setItem(MODE_KEY, next); } catch { /* 记不住也照样切 */ } }
  }
  const current = members.find((m) => m.id === selected) ?? members.find(isLive) ?? members[0];
  const openOne = (id: string) => { setSelected(id); setMode('single', false); };

  const detailItems = (m: TeamBoardMember): ContextMenuItem[] => {
    const elapsed = (m.endedAt ?? (isLive(m) ? Date.now() : m.lastActivityAt)) - m.startedAt;
    const info = (id: string, label: string, subtitle?: string): ContextMenuItem => ({ id, label, subtitle, disabled: true });
    return [
      { id: 'who', header: true, label: memberLabel(m, members), subtitle: `${executorLabel(m, isZh)}${m.external ? (isZh ? ' · 用你自己的账号' : ' · your own account') : ''}`, icon: <Logo model={m.model} dot={dotOf(m.status)} size={18} /> },
      ...(m.task ? [info('task', m.task.split('\n')[0].slice(0, 80))] : []),
      info('time', isZh ? `用时 ${fmtClock(elapsed)} · ${m.steps ?? 0} 步` : `${fmtClock(elapsed)} · ${m.steps ?? 0} steps`),
      ...(tokTotal(m) ? [info('tok', `${fmtTok(tokTotal(m))} tokens`, tokenTip(m, isZh).split('\n')[0])] : []),
      ...(m.lastCheck ? [info('chk', `${m.lastCheck.ok ? '✓' : '✗'} ${checkLabel(m.lastCheck, isZh)}`, m.lastCheck.command.slice(0, 60))] : []),
      ...(m.fileCount ? [{
        id: 'files', label: isZh ? `写过 ${m.fileCount} 个文件` : `${m.fileCount} files written`,
        submenu: m.files.map((f) => ({ id: `f:${f}`, label: f, icon: <FileTypeIcon path={f} size={14} />, disabled: true })),
      }] : []),
      { separator: true },
    ];
  };

  const menuItems = (m?: TeamBoardMember): ContextMenuItem[] => [
    ...(m ? detailItems(m) : []),
    ...(m ? [{ id: 'one', label: isZh ? '单独看它' : 'View this one', onClick: () => openOne(m.id) }] : []),
    { id: 'grid', label: isZh ? '并排看全部' : 'Side by side', onClick: () => setMode('grid') },
    { id: 'list', label: isZh ? '列表看全部' : 'As a list', onClick: () => setMode('list') },
    {
      id: 'cols', label: isZh ? '并排时每行' : 'Per row',
      submenu: [0, 2, 3, 4, 5].map((n) => ({
        id: `cols-${n}`,
        label: `${cols === n ? '✓ ' : ' '}${n === 0 ? (isZh ? '自动 (按宽度)' : 'Auto (fit width)') : (isZh ? `${n} 个` : `${n}`)}`,
        onClick: () => { setCols(n); setMode('grid'); },
      })),
    },
    ...(m ? [
      { separator: true },
      { id: 'msg', label: isZh ? '让它接着干 / 返工…' : 'Ask it to continue…', onClick: () => prefill(isZh ? `让 ${m.id} ` : `Ask ${m.id} to `) },
      ...(isLive(m) ? [{ id: 'stop', label: isZh ? '停掉它' : 'Stop it', destructive: true, onClick: () => { void abortSubAgent(m.id); } }] : []),
    ] : []),
  ];
  const openMenu = (e: React.MouseEvent, m?: TeamBoardMember) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY, member: m }); };

  if (!board || members.length === 0) {
    return <SurfaceEmptyHero kind="agents" title={isZh ? '暂无成员' : 'No members yet'} sub={isZh ? '派出的成员和进度会显示在这里' : 'Dispatched members and progress show up here'} />;
  }
  const live = members.filter(isLive).length;
  return (
    <div className={`nx-agents is-${mode}`}>
      <div className="nx-agents-bar">
        {mode === 'single' ? (
          <div className="nx-agents-tabs" role="tablist">
            {members.map((m) => (
              <button
                key={m.id}
                type="button"
                role="tab"
                aria-selected={m.id === current?.id}
                className={`nx-agents-tab${m.id === current?.id ? ' is-on' : ''}`}
                onClick={() => setSelected(m.id)}
                onContextMenu={(e) => openMenu(e, m)}
                title={m.task}
              >
                <Logo model={m.model} dot={dotOf(m.status)} size={14} />
                <span className="nx-agents-tab-name">{tabLabel(m, members, isZh)}</span>
              </button>
            ))}
          </div>
        ) : (
          <TeamStrip members={members} queued={board.queued.length} maxConcurrent={board.maxConcurrent} isZh={isZh} />
        )}
        {members.length > 1 && (
          <div className="nx-agents-modes" role="radiogroup" aria-label={isZh ? '看法' : 'View'}>
            {(['single', 'grid', 'list'] as ViewMode[]).map((v) => (
              <button
                key={v}
                type="button"
                role="radio"
                aria-checked={mode === v}
                className={`nx-agents-mode${mode === v ? ' is-on' : ''}`}
                onClick={() => setMode(v)}
                title={v === 'single' ? (isZh ? '单个' : 'One') : v === 'grid' ? (isZh ? '并排' : 'Side by side') : (isZh ? '列表' : 'List')}
              >
                <ModeIcon mode={v} />
              </button>
            ))}
          </div>
        )}
      </div>

      <LeadCheckCtx.Provider value={board.leadCheck}>
      {mode === 'single' && current && <MemberSingle m={current} workDir={meta.workDir} isZh={isZh} />}
      {mode === 'grid' && (
        <div
          className="nx-ag-grid"
          style={cols ? { gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` } : undefined}
          onContextMenu={(e) => { if (e.target === e.currentTarget) openMenu(e); }}
        >
          {members.map((m) => <MemberTile key={m.id} m={m} all={members} isZh={isZh} onOpen={() => openOne(m.id)} onMenu={(e) => openMenu(e, m)} />)}
        </div>
      )}
      {mode === 'list' && (
        <div className="nx-ag-list">
          {members.map((m) => <MemberLine key={m.id} m={m} all={members} isZh={isZh} onOpen={() => openOne(m.id)} onMenu={(e) => openMenu(e, m)} />)}
        </div>
      )}
      </LeadCheckCtx.Provider>
      {menu && <ContextMenu position={{ x: menu.x, y: menu.y }} items={menuItems(menu.member)} onClose={() => setMenu(null)} />}
    </div>
  );
};

export default AgentsSurfaceViewer;
