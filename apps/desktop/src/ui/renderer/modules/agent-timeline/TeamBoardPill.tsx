import React, { useEffect, useMemo, useState } from 'react';
import { useI18n } from '../../hooks/useI18n';
import type { DockPill, DockTone } from './dock/dockTypes';
import { AgentBrandLogo } from './components/AgentBrandLogo';
import { AgentGlyph } from './dock/DockPopList';
import { abortSubAgent } from '../../state/subAgentsStore';
import { openTeamMemberSurface, useTeamBoard, dismissTeamPill, isTeamPillDismissed, useTeamPillDismissedAt, type TeamBoardMember, type TeamBoardSnapshot } from '../../state/teamBoardStore';
import { prettyModel } from './prettyModel';
import { dotOf, type Dot } from './teamBoardDot';
import { TeamPillStack } from './TeamPillStack';
import { isMemberLive, memberElapsedMs, formatElapsed } from './teamPillModel';
import './teamBoard.css';

export { dotOf, type Dot };

function checkBad(c: NonNullable<TeamBoardMember['lastCheck']>): boolean {
  return !c.ok || /\d+\s+(failed|errors?)/i.test(c.tail);
}

export function supersedingCheck(m: TeamBoardMember, lead?: TeamBoardSnapshot['leadCheck']): TeamBoardSnapshot['leadCheck'] | undefined {
  if (!lead || checkBad(lead)) return undefined;
  /* 暂停 (网络断了) 但改过文件的: 统筹之后合并、检查过了, 它的活就是做成了 */
  if (m.status === 'paused') return m.fileCount > 0 && lead.at > (m.endedAt ?? 0) ? lead : undefined;
  if (m.status !== 'completed') return undefined;
  return lead.at > (m.endedAt ?? m.lastCheck?.at ?? 0) ? lead : undefined;
}

export function pauseLabel(reason: string | undefined, isZh: boolean): string {
  if (reason === 'rate_limit') return isZh ? '被限流 · 暂停' : 'rate limited';
  if (reason === 'upstream') return isZh ? '服务繁忙 · 暂停' : 'service busy';
  return isZh ? '网络断了 · 暂停' : 'network dropped';
}

export const Logo: React.FC<{ model?: string; dot: Dot; size?: number }> = ({ model, dot, size = 16 }) => (
  <span className={`nx-tb-av is-${dot}`}>
    <AgentBrandLogo model={model} size={size} fallback={<AgentGlyph />} />
  </span>
);

export { prettyModel };

export function shortTask(task?: string, max = 26): string {
  if (!task) return '';
  /* 背景句跟任务写在同一句里 (「仓库路径：/tmp/x（git 仓库，worktree 隔离），修复 …」): 先把这段前缀连括号一起去掉 */
  task = task.replace(/^\s*(?:(?:仓库|项目|工作)?(?:路径|目录|位置|仓库)|repo(?:sitory)?|cwd|path)\s*[：:]\s*\S+?(?:\s*(?:（[^）]*）|\([^)]*\)))?\s*[，,。；;\n]+/i, '');
  const parts = task.split(/[\n。；;]+/).map((s) => s.trim()).filter(Boolean);
  const isContext = (s: string) => /^(仓库|项目|工作)?(路径|目录|位置|仓库)\s*[：:]/.test(s) || /^(repo(sitory)?|cwd|working dir(ectory)?|path)\s*:/i.test(s)
    || s.replace(/(?:~|\/)[^\s，,（）()]+/g, '').replace(/[\s（）()，,：:]/g, '').length < 4;
  const pick = parts.find((s) => !isContext(s)) ?? parts[0] ?? '';
  const t = pick.replace(/(?:~|\/)[^\s，,（）()`'"]+/g, (p) => p.split('/').filter(Boolean).pop() ?? p).replace(/^[#>*\-\d.、\s]+/, '').replace(/^(任务|目标|task|goal)\s*[：:]\s*/i, '');
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

export function prefill(text: string): void {
  window.dispatchEvent(new CustomEvent('neox:composer:prefill', { detail: { text } }));
}

function minutes(ms: number): number {
  return Math.max(0, Math.round(ms / 60_000));
}

/** 「pytest · 16 passed」—— 命令取第一个词组, 结果取输出里最像结论的那段 */
/** 检查结果只写结论 (「187 通过」「2 失败 · 15 通过」), 命令放悬停里 —— 命令很长, 放进来就挤爆一行 */
export function checkLabel(c: NonNullable<TeamBoardMember['lastCheck']>, isZh: boolean): string {
  const num = (re: RegExp) => { const m = re.exec(c.tail); return m ? Number(m[1]) : 0; };
  const passed = num(/(\d+)\s+passed/i);
  const failed = num(/(\d+)\s+failed/i) + num(/(\d+)\s+errors?/i);
  if (passed || failed) {
    const parts = [failed ? (isZh ? `${failed} 失败` : `${failed} failed`) : '', passed ? (isZh ? `${passed} 通过` : `${passed} passed`) : ''].filter(Boolean);
    return parts.join(' · ');
  }
  const collected = num(/(\d+)\s+tests?\s+collected/i);
  if (collected) return isZh ? `收集到 ${collected} 条测试` : `${collected} tests collected`;
  return c.ok ? (isZh ? '检查通过' : 'check passed') : (isZh ? '检查没过' : 'check failed');
}

function groupRolesByModel(roles: TeamBoardSnapshot['roles']): Array<{ model: string; roles: string[] }> {
  const out: Array<{ model: string; roles: string[] }> = [];
  for (const r of roles) {
    const g = out.find((x) => x.model === r.model);
    if (g) g.roles.push(r.role); else out.push({ model: r.model, roles: [r.role] });
  }
  return out;
}

export function statusMeta(m: TeamBoardMember, now: number, isZh: boolean): string {
  switch (m.status) {
    /* G-01 在等调用上限的空位: 写「排队中」, 不让计时看着像卡住 */
    case 'running': return m.waitingSlot ? (isZh ? '排队中' : 'queued') : isZh ? `${Math.max(1, minutes(now - m.startedAt))} 分钟` : `${Math.max(1, minutes(now - m.startedAt))} min`;
    case 'stalled': return isZh ? `${minutes(now - m.lastActivityAt)} 分钟没动静` : `idle ${minutes(now - m.lastActivityAt)} min`;
    case 'completed': return isZh ? '已交付' : 'delivered';
    case 'failed': return isZh ? '没做成' : 'failed';
    case 'interrupted': return isZh ? '重启时中断' : 'interrupted';
    case 'paused': return pauseLabel(m.pauseReason, isZh);
    case 'aborted': return isZh ? '已停下' : 'stopped';
    default: return '';
  }
}

const MemberRow: React.FC<{ m: TeamBoardMember; isZh: boolean; now: number; leadCheck?: TeamBoardSnapshot['leadCheck']; onOpen: () => void }> = ({ m, isZh, now, leadCheck, onOpen }) => {
  const dot = dotOf(m.status);
  const later = supersedingCheck(m, leadCheck);
  /* 暂停了但统筹已经合并检查过它的改动: 不再算暂停 */
  const paused = m.status === 'paused' && !later;
  const name = m.role || m.id;
  /* 预填给统筹的话: 编号要带 (统筹靠它找人), 有角色再补一个角色名 —— 没角色时别写成「Agent-1#13（Agent-1#13）」 */
  const who = m.role ? (isZh ? `${m.id}（${m.role}）` : `${m.id} (${m.role})`) : m.id;
  const stalled = m.status === 'stalled';
  const running = m.status === 'running';
  const more = m.fileCount - m.files.length;
  const claim = m.claim && /(\d+)\s*(passed|通过)/i.exec(m.claim);
  const real = m.lastCheck && /(\d+)\s*passed/i.exec(m.lastCheck.tail);
  const claimDiffers = !!(claim && real && claim[1] !== real[1]);
  const result = m.lastCheck ? checkLabel(m.lastCheck, isZh) : '';
  const right = stalled ? statusMeta(m, now, isZh)
    : running ? statusMeta(m, now, isZh)
    : later ? (isZh ? `合并后 ${checkLabel(later, isZh)}` : `merged · ${checkLabel(later, isZh)}`)
    : m.status === 'completed' ? (result || (m.canExec === false ? (isZh ? '未验证' : 'unverified') : (isZh ? '没跑检查' : 'no checks')))
    : statusMeta(m, now, isZh);
  const tone = stalled || paused ? 'warn'
    : running ? 'run'
    : later ? 'ok'
    /* 只有真跑出「N 通过」才是绿的; 只收集了测试 / 只跑了个构建, 是灰的 */
    : m.status === 'completed' ? (m.lastCheck ? (checkBad(m.lastCheck) ? 'bad' : /\d+\s+passed/i.test(m.lastCheck.tail) ? 'ok' : 'muted') : 'muted')
    : m.status === 'aborted' ? 'muted' : 'bad';
  const tip = [
    `${name}${m.model ? ` · ${prettyModel(m.model, isZh, true)}` : ''}`,
    m.task,
    running && m.waitingSlot ? (isZh ? `在等空位 (${m.waitingSlot.replace(/running/, '在跑').replace(/(\d+) ahead/, '前面 $1 个')}), 前面的跑完一个就开始` : `Waiting for a free slot (${m.waitingSlot})`) : '',
    paused ? (isZh ? '外因停下, 不是没做成; 已做的改动都留着, 点「继续」接着干' : 'Stopped by an outside cause, not a failure; its work is kept — Continue picks it up') : '',
    m.lastCheck ? `${later ? (isZh ? '它在自己副本里 (合并前) 的检查' : 'Its own check (before merge)') : (isZh ? '最后一次检查' : 'Last check')}: ${m.lastCheck.command}\n→ ${m.lastCheck.tail}` : '',
    later ? `${isZh ? '合并后统筹的检查' : 'Lead check after merge'}: ${later.command}\n→ ${later.tail}` : '',
    claimDiffers ? (isZh ? `它自己说 ${claim![1]} 通过, 实际跑出来是 ${real![1]}` : `It claimed ${claim![1]} passed; the real run says ${real![1]}`) : '',
    m.fileCount ? `${isZh ? '写过' : 'Wrote'}: ${m.files.map((f) => f.split('/').pop()).join(', ')}${more > 0 ? ` +${more}` : ''}` : '',
    isZh ? '点开在右侧看它的完整过程' : 'Click to open its timeline on the right',
  ].filter(Boolean).join('\n');
  return (
    <div
      className={`nx-tb-row is-${tone}`}
      title={tip}
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(); } }}
    >
      <Logo model={m.model} dot={dot} size={20} />
      <span className="nx-tb-line">
        <span className="nx-tb-task">{shortTask(m.task) || name}</span>
        {/* 没分角色时不摆内部编号 (「Agent-1#13」对用户没意义) */}
        {m.role && <span className="nx-tb-role-tag">{m.role}</span>}
      </span>
      {claimDiffers && <span className="nx-tb-flag" aria-label={isZh ? '自述跟实际不符' : 'claim differs'} />}
      {/* 收尾了的写用了多久 (在跑的右边那个数就是用时) */}
      {!isMemberLive(m) && <span className="nx-tb-time" title={isZh ? '用时' : 'Duration'}>{formatElapsed(memberElapsedMs(m, now), isZh)}</span>}
      {stalled ? (
        <span className="nx-tb-acts" onClick={(e) => e.stopPropagation()}>
          <button type="button" className="nx-tb-act" onClick={() => prefill(isZh ? `问问 ${who}现在进度怎样、卡在哪了` : `Ask ${who} where it is stuck`)}>{isZh ? '问问' : 'Ask'}</button>
          <button type="button" className="nx-tb-act" onClick={() => prefill(isZh ? `${who}卡住了，停掉它，换个模型重派同一个任务` : `${who} is stuck — stop it and re-dispatch the same task with another model`)}>{isZh ? '换模型' : 'Swap'}</button>
          <button type="button" className="nx-tb-act" onClick={() => { void abortSubAgent(m.id); }}>{isZh ? '停' : 'Stop'}</button>
        </span>
      ) : m.status === 'failed' || m.status === 'interrupted' || paused ? (
        <span className="nx-tb-acts" onClick={(e) => e.stopPropagation()}>
          <button
            type="button"
            className={`nx-tb-go is-${m.status === 'failed' ? 'bad' : 'warn'}`}
            title={`${right} · ${isZh ? '点一下让它接着干' : 'click to continue'}`}
            aria-label={isZh ? '继续' : 'Continue'}
            onClick={() => prefill(isZh ? `让 ${who}接着干：` : `Have ${who} continue: `)}
          >
            {m.status === 'failed'
              ? <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M13 8a5 5 0 1 1-1.5-3.6M13 2.8v3h-3" /></svg>
              : <svg width="11" height="11" viewBox="0 0 16 16" fill="currentColor" aria-hidden><path d="M5 3.2v9.6a.7.7 0 0 0 1.05.6l7.6-4.8a.7.7 0 0 0 0-1.2l-7.6-4.8A.7.7 0 0 0 5 3.2Z" /></svg>}
          </button>
        </span>
      ) : m.status === 'completed' ? (
        /* 交付了: 有真实通过 / 失败数才写一个数 (✓23 / ✗21); 没跑检查不写字 —— 绿点已经说了交付了 */
        (() => {
          const c = later ?? m.lastCheck;
          const pass = c && /(\d+)\s+passed/i.exec(c.tail)?.[1];
          const fail = c && /(\d+)\s+(failed|errors?)/i.exec(c.tail)?.[1];
          if (!c || (!pass && !fail)) return null;
          return <span className={`nx-tb-res is-${tone}`} title={right}>{fail && !later ? `✗${fail}` : `✓${pass ?? ''}`}</span>;
        })()
      ) : (
        <span className={`nx-tb-res is-${tone}`}>{right}</span>
      )}
    </div>
  );
};

export const TeamBoardPanel: React.FC<{ board: TeamBoardSnapshot; isZh: boolean; now: number; workDir?: string }> = ({ board, isZh, now, workDir }) => {
  const order: Record<string, number> = { stalled: 0, running: 1, paused: 2, failed: 2, interrupted: 3, completed: 4, aborted: 5 };
  const all = [...board.members].sort((a, b) => (order[a.status] ?? 9) - (order[b.status] ?? 9) || b.startedAt - a.startedAt);
  const members = all.slice(0, 12);
  const hidden = all.length - members.length;
  const live = board.members.filter((m) => m.status === 'running' || m.status === 'stalled');
  return (
    <div className="nx-tb-pop">
      {board.roles.length > 0 && (
        <div className="nx-tb-roles">
          {/* 同一个模型的角色并成一枚 (「规划 · 写代码 · 验收  V4.1 Flash 特惠」), 不再一个角色占一行 */}
          {groupRolesByModel(board.roles).map((g) => (
            <span key={g.model} className="nx-tb-role" title={g.model}>
              <AgentBrandLogo model={g.model} size={14} fallback={<AgentGlyph />} />
              <span className="nx-tb-role-names">{g.roles.join(' · ')}</span>
              <span className="nx-tb-role-model">{prettyModel(g.model, isZh)}</span>
            </span>
          ))}
          <button type="button" className="nx-tb-role is-add" onClick={() => prefill(isZh ? '分工改一下：' : 'Change the roles: ')}>＋ {isZh ? '角色' : 'role'}</button>
        </div>
      )}
      <div className="nx-tb-list">
        {members.map((m) => <MemberRow key={m.id} m={m} isZh={isZh} now={now} leadCheck={board.leadCheck} onOpen={() => openTeamMemberSurface(board.teamId, m.id, workDir)} />)}
      </div>
      {board.queued.length > 0 && (
        <>
          <div className="nx-tb-sep" />
          {board.queued.slice(0, 6).map((q) => (
            <div key={q.key} className="nx-tb-q"><span className="nx-tb-av is-q" /><span>{isZh ? '排队' : 'Queued'} · {q.role ? `${q.role} · ` : ''}{q.task}</span></div>
          ))}
        </>
      )}
      {(hidden > 0 || live.length > 0) && (
        <div className="nx-tb-foot">
          {hidden > 0 && (
            <button type="button" className="nx-tb-more" onClick={() => openTeamMemberSurface(board.teamId, '', workDir)}>
              {isZh ? `还有 ${hidden} 个 · 在右侧看全部` : `${hidden} more · see all`}
            </button>
          )}
          {live.length > 0 && (
            <button type="button" className="nx-tb-act is-danger" onClick={() => { for (const m of live) void abortSubAgent(m.id); }}>
              {isZh ? `全部停止 (${live.length})` : `Stop All (${live.length})`}
            </button>
          )}
        </div>
      )}
    </div>
  );
};

/** 会话有团队看板时返回「团队」药丸, 没有返回 null (调用方据此决定要不要显示老的「子 Agent」药丸) */
export function useTeamBoardPill(sessionId: string | null | undefined, workDir?: string, leadBusy = false): DockPill | null {
  const board = useTeamBoard(sessionId, workDir);
  const { isZh } = useI18n();
  const live = !!board && board.members.some((m) => m.status === 'running' || m.status === 'stalled');
  const dismissedAt = useTeamPillDismissedAt(sessionId);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!live) return;
    const t = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(t);
  }, [live]);

  return useMemo(() => {
    if (!board || (board.members.length === 0 && board.roles.length === 0 && board.queued.length === 0)) return null;
    /* 用户收起过、之后也没派新成员 → 不挂了 (派出新成员自动回来) */
    if (isTeamPillDismissed(sessionId, board)) return null;
    const ms = board.members;
    const running = ms.filter((m) => m.status === 'running').length;
    const stalled = ms.filter((m) => m.status === 'stalled').length;
    const failed = ms.filter((m) => m.status === 'failed' || (m.lastCheck && checkBad(m.lastCheck) && m.status === 'completed' && !supersedingCheck(m, board.leadCheck))).length;
    const interrupted = ms.filter((m) => m.status === 'interrupted').length;
    /* 外因暂停 (网络 / 限流): 黄不红, 能接着干 */
    const paused = ms.filter((m) => m.status === 'paused' && !supersedingCheck(m, board.leadCheck)).length;
    /* 用户自己停掉的不算出事 —— 不标红 */
    const aborted = ms.filter((m) => m.status === 'aborted').length;
    const delivered = ms.filter((m) => m.status === 'completed' || (m.status === 'paused' && supersedingCheck(m, board.leadCheck))).length;
    const tone: DockTone = stalled ? 'attention' : failed || interrupted ? 'err' : paused ? 'attention' : running ? 'running' : delivered ? 'ok' : 'muted';
    /* 统筹这一轮已经停了、成员还在干 (默认异步): 药丸要说清「活还在干」, 不然整屏看着像做完了 */
    const teamOnly = !leadBusy && (running > 0 || board.queued.length > 0) && !stalled;
    /* 药丸变红时文字要说出为什么红: 「1 人 · 2 个没做成」, 不再只写「有人没过」让人自己去翻 */
    const trouble = [
      failed ? (isZh ? `${failed} 个没做成` : `${failed} failed`) : '',
      interrupted ? (isZh ? `${interrupted} 个中断` : `${interrupted} interrupted`) : '',
      paused ? (isZh ? `${paused} 个暂停` : `${paused} paused`) : '',
    ].filter(Boolean);
    const queue = board.queued.length ? (isZh ? `排队 ${board.queued.length}` : `${board.queued.length} queued`) : '';
    const meta = stalled ? [isZh ? `${stalled} 人卡住` : `${stalled} stuck`, ...trouble].join(' · ')
      : running || board.queued.length ? [running ? (isZh ? `${running} 人` : `${running} working`) : '', queue, ...trouble].filter(Boolean).join(' · ')
      : trouble.length ? trouble.join(' · ')
      : delivered === ms.length && ms.length ? (isZh ? `${ms.length} 人都交付了` : `all ${ms.length} delivered`)
      : delivered ? (isZh ? `${delivered} 人交付 · ${aborted} 个停下` : `${delivered} delivered · ${aborted} stopped`)
      : aborted ? (isZh ? '都停下了' : 'all stopped')
      : (isZh ? '分工已定' : 'roles set');
    /* 都收尾了 (没有在跑 / 排队的): 给一个「×」收起 —— 活干完了药丸还一直占着输入框上方 */
    const settled = running === 0 && stalled === 0 && board.queued.length === 0 && ms.length > 0;
    /* 药丸上: 一摞 logo + 在跑人数 (I-12, TeamPillStack) —— 人数已经在 logo 旁边, 药丸右边的小字就不再写「N 人」, 浮层标题行照写 */
    const pillMeta = !stalled && (running || board.queued.length) ? [queue, ...trouble].filter(Boolean).join(' · ') : meta;
    return {
      id: 'team-board',
      tone,
      icon: <TeamPillStack board={board} isZh={isZh} />,
      label: teamOnly ? (isZh ? '团队在干活' : 'Team working') : (isZh ? '团队' : 'Team'),
      meta: pillMeta || undefined,
      detail: teamOnly ? (isZh ? '交付了会自动接着处理, 有事随时直接说' : 'Deliveries are picked up automatically — talk any time') : undefined,
      weight: running || stalled ? 21 : 45,
      attention: stalled > 0,
      expandDetail: false,
      updatedAt: board.updatedAt,
      ariaLabel: isZh ? '团队' : 'Team',
      popTitle: isZh ? '团队' : 'Team',
      popMeta: meta,
      panel: <TeamBoardPanel board={board} isZh={isZh} now={now} workDir={workDir} />,
      ...(settled && sessionId ? {
        actions: [{
          id: 'dismiss',
          icon: <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden><path d="M2 2l6 6M8 2l-6 6" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>,
          title: isZh ? '收起团队 (再派成员时会回来)' : 'Hide team (comes back when members are dispatched)',
          onClick: () => dismissTeamPill(sessionId),
        }],
      } : {}),
    } satisfies DockPill;
  }, [board, isZh, now, workDir, leadBusy, sessionId, dismissedAt]);
}
