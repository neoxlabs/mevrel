/**
 * Director 建议阵容卡 (I-03) —— 谁计划 / 谁写 / 谁审, 一眼看完, 点「开始」或「改一下」。
 *
 *   一步一行: 官方 logo (裸放) · 角色 · 谁; 为什么放在悬停里 (ⓘ), 不铺解释文字。
 *   审查单独一行 (换家); 缺的 (没法换家审查) 一行淡字。小活不派人: 一行「我自己改」。
 *   开源版没有调度大脑 (lineup=null): 只排出能用的 logo, 由统筹自己分。
 */

import React from 'react';
import type { DirectorLineupCardData } from '../types';
import { hubLogo, HUB_NAME } from '../../agentHub/hubLogos';
import { useI18n } from '../../../hooks/useI18n';
import { getSessionActiveContext } from '../../../../state/sessionStore';
import { useTeamBoard } from '../../../state/teamBoardStore';
import './director-lineup.css';

const ROLE: Record<string, { zh: string; en: string }> = {
  plan: { zh: '计划', en: 'Plan' },
  implement: { zh: '实现', en: 'Build' },
  frontend: { zh: '前端', en: 'Frontend' },
  test: { zh: '测试', en: 'Tests' },
  review: { zh: '审查', en: 'Review' },
  docs: { zh: '文档', en: 'Docs' },
  fix: { zh: '修复', en: 'Fix' },
  science: { zh: '计算', en: 'Compute' },
};
const SIZE: Record<string, { zh: string; en: string }> = {
  small: { zh: '小活', en: 'Small' },
  medium: { zh: '中等', en: 'Medium' },
  large: { zh: '大活', en: 'Large' },
};
const VENDOR_HUB: Record<string, string> = { codex: 'codex', claude: 'claude_code', antigravity: 'antigravity', kimi: 'kimi_code', opencode: 'opencode', pi: 'pi' };

const nameOf = (vendor: string, dispatchAs?: string) => (HUB_NAME as Record<string, string>)[dispatchAs ?? VENDOR_HUB[vendor] ?? ''] ?? vendor;

const Logo: React.FC<{ vendor: string; dispatchAs?: string }> = ({ vendor, dispatchAs }) => {
  const src = hubLogo(dispatchAs ?? VENDOR_HUB[vendor]);
  return src ? <img className="nx-dl-logo" src={src} alt="" draggable={false} data-hub-logo={dispatchAs ?? VENDOR_HUB[vendor]} /> : <i className="nx-dl-logo is-blank" aria-hidden />;
};

const PinIcon = () => (
  <svg className="nx-dl-pin" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M9.5 2.5 13.5 6.5 10.5 8 8 10.5 6.5 13.5 2.5 9.5 5.5 8 8 5.5z" /><path d="M5 11 2.5 13.5" />
  </svg>
);
const InfoIcon = () => (
  <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden><circle cx="8" cy="8" r="6" /><path d="M8 7.2v3.6M8 5.2v.1" strokeLinecap="round" /></svg>
);

type Live = { status: string; pauseReason?: string; startedAt: number; endedAt?: number; files: number };

/**
 * I-04 计划卡: 派出去以后, 每一行跟着团队看板里那位成员的真实状态变 (成员的 model = dispatchAs)。
 *   同一家派了多次就按顺序对上 (第 n 个用这家的步骤对第 n 个这家的成员)。卡片出现之前就有的成员不算。
 */
export type Rerun = { dispatchAs: string; at: number };

export function liveFor(
  rows: Array<{ key: string; dispatchAs?: string }>,
  members: Array<{ model?: string; status: string; pauseReason?: string; startedAt: number; endedAt?: number; files?: string[] }>,
  since: number,
  /** E-09 重跑 / 换人: 这一行改看「点了之后」派出去的那位 (最近一次为准) */
  reruns: Record<string, Rerun> = {},
): Map<string, Live> {
  const sorted = [...members].filter((x) => x.startedAt >= since).sort((a, b) => a.startedAt - b.startedAt);
  const taken = new Set<(typeof members)[number]>();
  const rerunPick = new Map<string, (typeof members)[number]>();
  for (const [key, o] of Object.entries(reruns).sort((a, b) => a[1].at - b[1].at)) {
    const m = sorted.find((x) => !taken.has(x) && x.model === o.dispatchAs && x.startedAt >= o.at);
    if (m) { taken.add(m); rerunPick.set(key, m); }
  }
  const pool = new Map<string, typeof members>();
  for (const m of sorted) {
    if (!m.model || taken.has(m)) continue;
    const l = pool.get(m.model) ?? [];
    l.push(m);
    pool.set(m.model, l);
  }
  const out = new Map<string, Live>();
  const put = (key: string, m: (typeof members)[number]) =>
    out.set(key, { status: m.status, pauseReason: m.pauseReason, startedAt: m.startedAt, endedAt: m.endedAt, files: m.files?.length ?? 0 });
  for (const r of rows) {
                                     
    const orig = r.dispatchAs ? pool.get(r.dispatchAs)?.shift() : undefined;
    if (reruns[r.key]) {
      const m = rerunPick.get(r.key);
      if (m) put(r.key, m);
      else out.set(r.key, { status: 'queued', startedAt: reruns[r.key].at, files: 0 });
    } else if (orig) put(r.key, orig);
  }
  return out;
}

const STATUS: Record<string, { zh: string; en: string; tone: string }> = {
  running: { zh: '在做', en: 'Working', tone: 'run' },
  stalled: { zh: '没动静', en: 'Stalled', tone: 'warn' },
  paused: { zh: '暂停', en: 'Paused', tone: 'warn' },
  completed: { zh: '完成', en: 'Done', tone: 'ok' },
  failed: { zh: '失败', en: 'Failed', tone: 'bad' },
  aborted: { zh: '已停', en: 'Stopped', tone: 'idle' },
  interrupted: { zh: '中断', en: 'Interrupted', tone: 'warn' },
  queued: { zh: '等它开始', en: 'Queued', tone: 'wait' },
};
/** 这些状态下这一行可以重跑 / 换人 (E-09) */
const ENDED = new Set(['completed', 'failed', 'aborted', 'interrupted']);

/**
 * E-08 改计划: 新一版跟上一版按「角色 + 第几次出现」对行 → 新加的 / 换了人的 / 去掉的。
 */
export function planDiff(
  rows: Array<{ key: string; role: string; dispatchAs?: string }>,
  prev: Array<{ role: string; dispatchAs?: string }> | undefined,
): { added: Set<string>; changed: Set<string>; removed: string[] } {
  const added = new Set<string>();
  const changed = new Set<string>();
  if (!prev) return { added, changed, removed: [] };
  const slot = (list: Array<{ role: string }>) => { const n: Record<string, number> = {}; return list.map((r) => `${r.role}#${(n[r.role] = (n[r.role] ?? 0) + 1)}`); };
  const prevBy = new Map(slot(prev).map((s, i) => [s, prev[i]]));
  const cur = slot(rows);
  cur.forEach((s, i) => {
    const p = prevBy.get(s);
    if (!p) added.add(rows[i].key);
    else if (p.dispatchAs !== rows[i].dispatchAs) changed.add(rows[i].key);
  });
  const curSet = new Set(cur);
  const removed = slot(prev).map((s, i) => (curSet.has(s) ? '' : prev[i].role)).filter(Boolean);
  return { added, changed, removed };
}

                                            
const latestRev = new Map<number, number>();
const REV_EVENT = 'neox:director-plan-revised';
function useSuperseded(at: number | undefined, revision: number | undefined): boolean {
  const mine = revision ?? 1;
  const [latest, setLatest] = React.useState(() => (at ? latestRev.get(at) ?? mine : mine));
  React.useEffect(() => {
    if (!at) return;
    if ((latestRev.get(at) ?? 0) < mine) {
      latestRev.set(at, mine);
      window.dispatchEvent(new CustomEvent(REV_EVENT, { detail: at }));
    }
    const on = (e: Event) => { if ((e as CustomEvent).detail === at) setLatest(latestRev.get(at) ?? mine); };
    window.addEventListener(REV_EVENT, on);
    setLatest(latestRev.get(at) ?? mine);
    return () => window.removeEventListener(REV_EVENT, on);
  }, [at, mine]);
  return latest > mine;
}

/** 重跑记录跟着卡片走 (刷新后还对得上) */
function useReruns(sessionId: string | null, at?: number): [Record<string, Rerun>, (key: string, r: Rerun) => void] {
  const k = sessionId && at ? `nx-dl-rerun:${sessionId}:${at}` : '';
  const [v, setV] = React.useState<Record<string, Rerun>>(() => {
    try { return k ? JSON.parse(localStorage.getItem(k) || '{}') : {}; } catch { return {}; }
  });
  const set = React.useCallback((key: string, r: Rerun) => {
    setV((cur) => {
      const next = { ...cur, [key]: r };
      try { if (k) localStorage.setItem(k, JSON.stringify(next)); } catch {                  }
      return next;
    });
  }, [k]);
  return [v, set];
}
const PAUSE: Record<string, { zh: string; en: string }> = {
  rate_limit: { zh: '额度到线', en: 'Quota hit' },
  network: { zh: '断网', en: 'Offline' },
  upstream: { zh: '对方出错', en: 'Upstream error' },
};
const dur = (ms: number) => (ms >= 3_600_000 ? `${Math.floor(ms / 3_600_000)}h${Math.round((ms % 3_600_000) / 60_000)}m` : ms >= 60_000 ? `${Math.round(ms / 60_000)}m` : `${Math.max(1, Math.round(ms / 1000))}s`);

function useNow(active: boolean): number {
  const [now, setNow] = React.useState(Date.now());
  React.useEffect(() => {
    if (!active) return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [active]);
  return now;
}

function send(text: string, sendNow: boolean) {
  try { window.dispatchEvent(new CustomEvent('neox:composer-fill', { detail: sendNow ? { text, send: true } : { text, focus: true } })); } catch { /* 输入框不在 */ }
}

export const DirectorLineupCard: React.FC<{ card: DirectorLineupCardData }> = ({ card }) => {
  const { isZh: zh } = useI18n();
  const L = (x: { zh: string; en: string } | undefined, fallback: string) => (x ? (zh ? x.zh : x.en) : fallback);
  const [chosen, setChosen] = React.useState<'go' | 'edit' | null>(null);
  const [remembered, setRemembered] = React.useState(false);
  const l = card.lineup;
  /* C-05: 这个仓库还没记过分工 (卡上没有项目级 pin), 第一次「开始」就记下来 */
  const remember = async () => {
    if (!card.repo || !l || Object.keys(card.pins?.project ?? {}).length) return;
    const roles: Record<string, string> = {};
    for (const s of l.steps) roles[s.role] = s.accountId;
    if (l.reviewer) roles.review = l.reviewer.accountId;
    const api = (window as unknown as { neox?: { directorRememberLineup?: (r: { repo: string; roles: Record<string, string> }) => Promise<{ remembered: boolean }> } }).neox;
    try { const r = await api?.directorRememberLineup?.({ repo: card.repo, roles }); setRemembered(!!r?.remembered); } catch { /* 记不住不影响开工 */ }
  };

  const rows: Array<{ key: string; role: string; vendor: string; dispatchAs?: string; why: string[]; pinned?: boolean }> = l
    ? [
      ...l.steps.map((s, i) => ({ key: `s${i}`, role: s.role, vendor: s.vendor, dispatchAs: s.dispatchAs, why: s.why, pinned: s.pinned })),
      ...(l.reviewer ? [{ key: 'rv', role: 'review', vendor: l.reviewer.vendor, dispatchAs: l.reviewer.dispatchAs, why: l.reviewer.why }] : []),
    ]
    : [];

  /* 派出去以后跟着团队看板走 (没有 at 的老卡不跟) */
  const sessionId = (React.useContext(getSessionActiveContext()) as { id?: string } | null)?.id ?? null;
  const board = useTeamBoard(card.at ? sessionId : null);
  const [reruns, setRerun] = useReruns(sessionId, card.at);
  const [swapFor, setSwapFor] = React.useState<string | null>(null);
  const live = React.useMemo(() => (card.at && board ? liveFor(rows, board.members, card.at, reruns) : new Map<string, Live>()), [board, card.at, rows.length, reruns]); // eslint-disable-line react-hooks/exhaustive-deps
  /* E-09: 一行重跑 (同一家) / 换人重跑 —— 跟别的按钮一样, 只是替用户在对话里说一句, 派活还是统筹来 */
  const rerun = (r: (typeof rows)[number], idx: number, target: { vendor: string; dispatchAs?: string }, swap: boolean) => {
    if (!target.dispatchAs) return;
    setRerun(r.key, { dispatchAs: target.dispatchAs, at: Date.now() });
    setSwapFor(null);
    const step = `${zh ? `第 ${idx + 1} 步` : `Step ${idx + 1}`}「${L(ROLE[r.role], r.role)}」`;
    const who = nameOf(target.vendor, target.dispatchAs);
    send(swap ? (zh ? `${step}换 ${who} 重跑。` : `Re-run ${step} with ${who} instead.`) : (zh ? `${step}让 ${who} 重跑一遍。` : `Re-run ${step} with ${who}.`), true);
  };
  const shown = rows.map((r) => (reruns[r.key] ? { ...r, dispatchAs: reruns[r.key].dispatchAs, vendor: card.available.find((a) => a.dispatchAs === reruns[r.key].dispatchAs)?.vendor ?? r.vendor } : r));
  const anyRunning = [...live.values()].some((x) => x.status === 'running' || x.status === 'stalled');
  const now = useNow(anyRunning);
  const started = live.size > 0;
  const superseded = useSuperseded(card.at, card.revision);
  const diff = React.useMemo(() => planDiff(rows, card.revisedFrom), [card.revisedFrom, rows.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const dispatchable = React.useMemo(() => {
    const m = new Map<string, { key: string; vendor: string; dispatchAs?: string; n: number; titles: string[] }>();
    for (const a of card.available) {
      if (!a.dispatchAs) continue;
      const g = m.get(a.dispatchAs) ?? { key: a.dispatchAs, vendor: a.vendor, dispatchAs: a.dispatchAs, n: 0, titles: [] };
      g.n += 1;
      const t = [a.plan, a.reason].filter(Boolean).join(' · ');
      if (t) g.titles.push(t);
      m.set(a.dispatchAs, g);
    }
    return [...m.values()];
  }, [card.available]);

  if (superseded) {
    return (
      <div className="nx-dl is-old">
        <span className="nx-dl-size">{zh ? '计划已更新' : 'Plan updated'}</span>
        <span className="nx-dl-task" title={card.task}>{card.task}</span>
        <span className="nx-dl-down" aria-hidden>↓</span>
      </div>
    );
  }

  return (
    <div className="nx-dl" data-size={l?.size}>
      {l && (
        <div className="nx-dl-hd">
          <span className="nx-dl-size">{L(SIZE[l.size], l.size)}</span>
          {card.revision && card.revision > 1 && (
            <span className="nx-dl-rev" title={card.revisedAt ? new Date(card.revisedAt).toLocaleTimeString() : undefined}>{zh ? `第 ${card.revision} 版` : `Rev. ${card.revision}`}</span>
          )}
          <span className="nx-dl-task" title={card.task}>{card.task}</span>
        </div>
      )}

      {l?.selfHandle && <div className="nx-dl-self">{zh ? '由 Mevrel 直接完成' : 'Handled by Mevrel'}</div>}

      {rows.length > 0 && (
        <ol className="nx-dl-rows">
          {shown.map((r, i) => (
            <React.Fragment key={r.key}>
            <li className={`nx-dl-row${r.role === 'review' ? ' is-review' : ''}${diff.added.has(r.key) ? ' is-added' : diff.changed.has(r.key) ? ' is-changed' : ''}`} style={{ animationDelay: `${i * 40}ms` }}>
              <span className="nx-dl-role">{L(ROLE[r.role], r.role)}</span>
              <Logo vendor={r.vendor} dispatchAs={r.dispatchAs} />
              <b className="nx-dl-who">{nameOf(r.vendor, r.dispatchAs)}</b>
              {r.pinned && <PinIcon />}
              {r.why.length > 0 && <span className="nx-dl-why" title={r.why.join(' · ')}><InfoIcon /></span>}
              {(() => {
                const s = live.get(r.key);
                if (!s && !started) {
                                                                     
                  const acc = card.available.find((a) => a.accountId === (l?.steps.find((_, i) => `s${i}` === r.key)?.accountId ?? l?.reviewer?.accountId));
                  const used = acc?.usedPercent ?? null;
                  const est = acc?.estPercent ?? null;
                  if (used == null && est == null) return null;
                  const tip = `${zh ? '已用' : 'Used'} ${used == null ? '—' : `${Math.round(used)}%`} · ${zh ? '这次约' : 'This run ≈'} ${est == null ? '—' : `+${est < 1 ? est.toFixed(1) : Math.round(est)}%`}`;
                  return (
                    <span className="nx-dl-quota" title={tip} aria-label={tip}>
                      <i className="is-used" style={{ width: `${Math.min(100, used ?? 0)}%` }} />
                      <i className="is-est" style={{ width: `${Math.min(100 - Math.min(100, used ?? 0), Math.max(est ? 3 : 0, est ?? 0))}%` }} />
                    </span>
                  );
                }
                if (!s) return <span key="wait" className="nx-dl-st is-wait">{zh ? '排队中' : 'Queued'}</span>;
                const st = STATUS[s.status] ?? { zh: s.status, en: s.status, tone: 'idle' };
                const label = s.status === 'paused' && s.pauseReason && PAUSE[s.pauseReason] ? L(PAUSE[s.pauseReason], s.pauseReason) : L(st, s.status);
                const t = dur((s.endedAt ?? now) - s.startedAt);
                return (
                  <span key={`${s.status}:${s.pauseReason ?? ''}`} className={`nx-dl-st is-${st.tone}`} title={s.files ? `${s.files} ${zh ? '个文件' : 'files'}` : undefined}>
                    <i aria-hidden />{label}<em>{t}</em>
                  </span>
                );
              })()}
              {ENDED.has(live.get(r.key)?.status ?? '') && r.dispatchAs && (
                <span className="nx-dl-acts">
                  <button type="button" className="nx-dl-mini" title={zh ? '同一成员重新运行' : 'Run again with the same agent'} onClick={() => rerun(rows[i], i, r, false)}>{zh ? '重跑' : 'Re-run'}</button>
                  {card.available.some((a) => a.dispatchAs && a.dispatchAs !== r.dispatchAs) && (
                    <button type="button" className="nx-dl-mini" aria-expanded={swapFor === r.key} onClick={() => setSwapFor((v) => (v === r.key ? null : r.key))}>{zh ? '更换' : 'Swap'}</button>
                  )}
                </span>
              )}
            </li>
            {swapFor === r.key && (
              <li className="nx-dl-swap">
                {card.available.filter((a, j, all) => a.dispatchAs && a.dispatchAs !== r.dispatchAs && all.findIndex((b) => b.dispatchAs === a.dispatchAs) === j).map((a) => (
                  <button key={a.accountId} type="button" className="nx-dl-chip" onClick={() => rerun(rows[i], i, { vendor: a.vendor, dispatchAs: a.dispatchAs }, true)}>
                    <Logo vendor={a.vendor} dispatchAs={a.dispatchAs} />{nameOf(a.vendor, a.dispatchAs)}
                  </button>
                ))}
              </li>
            )}
            </React.Fragment>
          ))}
        </ol>
      )}

      {/* 开源版: 没有调度大脑, 只列能用的 */}
      {/* 11-29: 没有调度大脑时一行任务 + 能派的几家 —— 同一家多个账号并成一枚 (×N), 派不了的 (没接进 Hub 的 cline / droid) 不列 */}
      {!l && <div className="nx-dl-hd"><span className="nx-dl-task" title={card.task}>{card.task}</span></div>}
      {!l && dispatchable.length > 0 && (
        <div className="nx-dl-avail">
          {dispatchable.map((g) => (
            <span key={g.key} className="nx-dl-chip" title={g.titles.join(' · ') || undefined}>
              <Logo vendor={g.vendor} dispatchAs={g.dispatchAs} />{nameOf(g.vendor, g.dispatchAs)}{g.n > 1 && <em className="nx-dl-n">×{g.n}</em>}
            </span>
          ))}
        </div>
      )}
      {!l && dispatchable.length === 0 && <div className="nx-dl-self">{zh ? '无可用编码 Agent' : 'No coding agent available'}</div>}

      {diff.removed.length > 0 && (
        <div className="nx-dl-removed">{diff.removed.map((role) => L(ROLE[role], role)).join(' · ')}{zh ? ' 已取消' : ' dropped'}</div>
      )}

      {l && l.missing.length > 0 && (
        <div className="nx-dl-miss" title={l.missing.map((m) => m.reason).join(' · ')}>
          {l.missing.map((m) => L(ROLE[m.role], m.role)).join(' · ')}{zh ? ' 未分配' : ' unassigned'}
        </div>
      )}

      {l && !l.selfHandle && rows.length > 0 && !started && (
        <div className="nx-dl-act">
          {chosen === null ? (
            <>
              <button type="button" className="nx-dl-btn is-pri" onClick={() => { setChosen('go'); void remember(); send(zh ? '按这个阵容开始。' : 'Go with this lineup.', true); }}>{zh ? '开始' : 'Start'}</button>
              <button type="button" className="nx-dl-btn" onClick={() => { setChosen('edit'); send(zh ? '调整阵容：' : 'Change the lineup: ', false); }}>{zh ? '调整' : 'Change'}</button>
            </>
          ) : (
            <span className="nx-dl-done">
              {chosen === 'go'
                ? (remembered ? (zh ? '已开始 · 已记为本项目分工' : 'Started · remembered for this repo') : (zh ? '已开始' : 'Started'))
                : (zh ? '在输入框中说明' : 'Describe in the composer')}
            </span>
          )}
        </div>
      )}
    </div>
  );
};

export default DirectorLineupCard;
