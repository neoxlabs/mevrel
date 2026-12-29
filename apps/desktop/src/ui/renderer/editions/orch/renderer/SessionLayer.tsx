/**
 * Orch 会话主区上叠的一层:
 *   左上  进程切换: 叠放头像 + 当前进程名 (codex-1 / neox-1) + 数量 ⌄ —— 这个任务里有几个进程, 主卡显示哪一个
 *   右上  时间线 / 终端 (主会话是命令行 Agent 时; Neox 自己没有终端)
 *
 *   主会话:   时间线 = Neox 时间线 (这一轮由 Orch 引擎 / Neox 自己跑); 终端 = orch 启动器直接跑 `codex resume <线程>`。
 *   拉进来的: 整张卡换成 ProcessView (它自己的时间线 / 终端 / 输入框)。
 *
 * 时间线本身不动 —— 这一层是它的兄弟节点, 显示别的东西时只把时间线藏起来 (data-orch-view 打在父节点上)。
 */
import React, { useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import TerminalPanel from '../../../modules/terminal/components/TerminalPanel';
import { useI18n } from '../../../hooks/useI18n';
import { agentLogo, procNames } from './agentLogos';
import { attachAgent, bindingOf, focusOf, listAgents, openOrchSettings, procRunning, procsOf, setCurrentTask, setFocus, subscribeBindings, subscribeTranscripts, warmSession, watchTranscript, type OrchAgent, type OrchBinding } from './orchStore';
import { ProcessView, getProcView, setProcView, subscribeProcView } from './ProcessView';
import { IconCog } from '../../../modules/shell/shellIcons';
import { useMenuKeys } from './menuKeys';
import { ProcDot } from './ProcDot';

type View = 'timeline' | 'terminal';

/* 主会话停在哪个视图 / 终端开过没有 (开过的常驻, 切来切去不重启 CLI) —— 模块级, 切走再切回来还在 */
const views = new Map<string, View>();
const leadTermOpened = new Set<string>();
const childMounted = new Set<string>();

/* 有命令行可以切的 Agent */
export const HAS_CLI = new Set(['codex', 'claude_code', 'kimi', 'grok', 'opencode']);

/** 右键「以终端打开」: 先记下这个会话要看终端, 再选中它 (SessionLayer 挂上 / 切会话时读 views) */
export function openLeadTerminal(sessionId: string): void {
  views.set(sessionId, 'terminal');
  leadTermOpened.add(sessionId);
  window.dispatchEvent(new CustomEvent('neox:select-session', { detail: { sessionId } }));
  window.dispatchEvent(new CustomEvent('orch:view-changed', { detail: { sessionId } }));
}

export const OrchSessionLayer: React.FC<{ sessionId: string }> = ({ sessionId }) => {
  const { language } = useI18n();
  const zh = language === 'zh';
  const [, bump] = useReducer((x: number) => x + 1, 0);
  useEffect(() => subscribeBindings(bump), []);
  useEffect(() => subscribeTranscripts(bump), []);
  useEffect(() => subscribeProcView(bump), []);
  const b = bindingOf(sessionId);
  const focused = focusOf(sessionId);
  /* 子进程的运行状态: 左上数字带一圈脉冲 = 有别的进程在跑 */
  const childKey = procsOf(sessionId).filter((p) => p.parentSessionId).map((p) => p.sessionId).join('|');
  useEffect(() => {
    const offs = childKey ? childKey.split('|').map((id) => watchTranscript(id, zh)) : [];
    return () => offs.forEach((f) => f());
  }, [childKey, zh]);
  const onChild = focused !== sessionId;
  const [view, setViewState] = useState<View>(() => views.get(sessionId) ?? 'timeline');
  const [menu, setMenu] = useState<DOMRect | null>(null);
  const [termGen, setTermGen] = useState(0);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => { setViewState(views.get(sessionId) ?? 'timeline'); setMenu(null); }, [sessionId]);
  /* 右键「以终端打开」点在已经开着的这个会话上: 视图要当场切 */
  useEffect(() => {
    const on = (e: Event) => { if ((e as CustomEvent<{ sessionId?: string }>).detail?.sessionId === sessionId) setViewState(views.get(sessionId) ?? 'timeline'); };
    window.addEventListener('orch:view-changed', on);
    return () => window.removeEventListener('orch:view-changed', on);
  }, [sessionId]);
  useEffect(() => { setCurrentTask(sessionId); return () => setCurrentTask(null); }, [sessionId]);

  /* 预热: 选中这个会话、或点进输入框时, 让 Agent 线程提前起好后台进程 (Codex 冷启动 + MCP 连接可能要几十秒) */
  /* 主会话开着原生终端时不预热 —— 同一个线程两边各起一个进程会互相抢 */
  useEffect(() => {
    const warm = () => { if ((views.get(sessionId) ?? 'timeline') === 'timeline') warmSession(sessionId); };
    warm();
    const onFocus = (e: FocusEvent) => {
      if ((e.target as Element | null)?.closest?.('.atl-composer')) warm();
    };
    document.addEventListener('focusin', onFocus);
    return () => document.removeEventListener('focusin', onFocus);
  }, [sessionId]);

  /* 主卡显示的不是 Neox 时间线 (主会话切到终端 / 正看着拉进来的某个进程): 父节点打标, orch.css 藏掉时间线 (不卸载) */
  const hideTimeline = onChild || view === 'terminal';
  useLayoutEffect(() => {
    const host = ref.current?.parentElement;
    if (!host) return;
    if (hideTimeline) host.setAttribute('data-orch-view', 'terminal');
    else host.removeAttribute('data-orch-view');
    return () => host.removeAttribute('data-orch-view');
  }, [hideTimeline]);

  if (!b) return null;
  const leadCli = HAS_CLI.has(b.agent);

  const setView = (v: View) => {
    if (v === view) return;
    if (v === 'terminal') leadTermOpened.add(sessionId);
    views.set(sessionId, v);
    setViewState(v);
  };
  if (onChild) childMounted.add(focused);
  /* 左上的「时间线 / 终端」: 看主会话时管主会话, 看子进程时管那个进程 (ProcessView 共用同一份状态) */
  const shownView: View = onChild ? getProcView(focused) : view;
  const pickView = (v: View) => (onChild ? setProcView(focused, v) : setView(v));

  const procs = procsOf(sessionId);
  const names = procNames(procs);
  const cur = procs.find((p) => p.sessionId === focused) ?? b;

  return (
    <div ref={ref} className="orch-layer">
      {/* 左上一组: 进程切换 + 时间线 / 终端 (放左边, 不跟顶栏右侧那排按钮抢位置) */}
      <div className="orch-topleft">
      <button type="button" className={`orch-procs${menu ? ' is-open' : ''}`} aria-haspopup="menu" aria-expanded={!!menu}
        title={zh ? '这个任务里的进程' : 'Processes in this task'}
        onClick={(e) => setMenu(menu ? null : e.currentTarget.getBoundingClientRect())}>
        <span className={`orch-lead${procs.length > 1 ? ' is-stack' : ''}`} style={{ ['--s' as string]: '18px' }}>
          {[cur, ...procs.filter((p) => p !== cur)].slice(0, 3).map((p, i) => agentLogo(p.agent) && (
            <img key={p.sessionId} src={agentLogo(p.agent)} alt="" draggable={false} style={{ zIndex: 3 - i }} />
          ))}
        </span>
        <span className="orch-procs__name">{names.get(cur.sessionId)}</span>
        {procs.length > 1 && (
          <span className={`orch-procs__count${procs.some((p) => p.parentSessionId && p !== cur && procRunning(p.sessionId)) ? ' is-busy' : ''}`}>{procs.length}</span>
        )}
        <svg className="orch-procs__caret" viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m3 4.5 3 3 3-3" /></svg>
      </button>

      {(onChild || leadCli) && (
        <div className="orch-viewseg orch-viewseg--inline" role="tablist" aria-label={zh ? '视图' : 'View'}>
          <span className={`orch-viewseg__thumb is-${shownView}`} aria-hidden />
          <button type="button" role="tab" aria-selected={shownView === 'timeline'} className={shownView === 'timeline' ? 'is-on' : ''} onClick={() => pickView('timeline')}>
            {zh ? '时间线' : 'Timeline'}
          </button>
          <button type="button" role="tab" aria-selected={shownView === 'terminal'} className={shownView === 'terminal' ? 'is-on' : ''} onClick={() => pickView('terminal')}>
            {zh ? '终端' : 'Terminal'}
          </button>
        </div>
      )}
      </div>

      {/* 主会话的终端 (开过就常驻) */}
      {leadCli && leadTermOpened.has(sessionId) && (
        <div className={`orch-term${!onChild && view === 'terminal' ? ' is-on' : ''}`} aria-hidden={onChild || view !== 'terminal'}>
          <TerminalPanel key={termGen} height="100%" theme="light" active={!onChild && view === 'terminal'}
            launcher={{ name: 'orch', arg: sessionId }} transparent className="orch-term__panel"
            exitMessage={zh ? `${names.get(sessionId)} 已退出` : `${names.get(sessionId)} exited`}
            exitActions={[{ label: zh ? '重新打开' : 'Reopen', primary: true, onClick: () => setTermGen((g) => g + 1) }]} />
        </div>
      )}

      {/* 拉进来的进程: 整张卡换成它的 ProcessView (看过的常驻) */}
      {procs.filter((p) => p.parentSessionId && childMounted.has(p.sessionId)).map((p) => (
        <div key={p.sessionId} className={`orch-childcard${p.sessionId === focused ? ' is-on' : ''}`}>
          <ProcessView proc={p} name={names.get(p.sessionId) ?? p.agent} zh={zh} visible={p.sessionId === focused}
            parentId={sessionId} peers={procs.filter((x) => x.sessionId !== p.sessionId).map((x) => ({ sessionId: x.sessionId, agent: x.agent, name: names.get(x.sessionId) ?? x.agent, lead: !x.parentSessionId }))} />
        </div>
      ))}

      {menu && (
        <ProcMenu anchor={menu} zh={zh} procs={procs} names={names} lead={sessionId} focused={focused}
          onPick={(id) => { setMenu(null); setFocus(sessionId, id); }}
          onAdd={async (agent) => { setMenu(null); const id = await attachAgent(sessionId, agent, b.cwd); if (id) setFocus(sessionId, id); }}
          onClose={() => setMenu(null)} />
      )}
    </div>
  );
};

const ProcMenu: React.FC<{
  anchor: DOMRect; zh: boolean; procs: OrchBinding[]; names: Map<string, string>; lead: string; focused: string;
  onPick: (id: string) => void; onAdd: (agent: string) => void; onClose: () => void;
}> = ({ anchor, zh, procs, names, lead, focused, onPick, onAdd, onClose }) => {
  const ref = useRef<HTMLDivElement>(null);
  const [agents, setAgents] = useState<OrchAgent[]>([]);
  const [adding, setAdding] = useState(false);
  useEffect(() => { void listAgents().then((l) => setAgents(l.filter((a) => a.installed && a.id !== 'neox'))); }, []);
  useEffect(() => {
    const down = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node) && !(e.target as Element).closest?.('.orch-procs')) onClose(); };
    document.addEventListener('mousedown', down, true);
    return () => document.removeEventListener('mousedown', down, true);
  }, [onClose]);
  useMenuKeys(ref, onClose);
  return createPortal(
    <div ref={ref} className="atl-model__menu orch-mm orch-procmenu" role="menu" style={{ left: anchor.left, top: anchor.bottom + 6, width: 232 }}>
      {procs.map((p) => (
        <button key={p.sessionId} type="button" role="menuitemradio" aria-checked={p.sessionId === focused}
          className={`orch-mm__row${p.sessionId === focused ? ' is-on' : ''}`} onClick={() => onPick(p.sessionId)}>
          {agentLogo(p.agent) && <img className="orch-procmenu__logo" src={agentLogo(p.agent)} alt="" draggable={false} />}
          <span className="orch-mm__label">{names.get(p.sessionId)}</span>
          {p.parentSessionId && <ProcDot id={p.sessionId} zh={zh} />}
          {p.sessionId === lead && <span className="orch-procmenu__tag">{zh ? '主' : 'Lead'}</span>}
          {p.sessionId === focused && (
            <svg className="orch-mm__check" viewBox="0 0 12 12" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m2.5 6.2 2.3 2.3 4.7-5" /></svg>
          )}
        </button>
      ))}
      <div className="orch-mm__sep" />
      {!adding ? (
        <button type="button" className="orch-mm__row orch-mm__row--older" onClick={() => setAdding(true)}>
          <svg viewBox="0 0 12 12" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden><path d="M6 2v8M2 6h8" /></svg>
          <span className="orch-mm__label">{zh ? '再拉一家' : 'Add agent'}</span>
        </button>
      ) : agents.map((a) => (
        <button key={a.id} type="button" className="orch-mm__row" onClick={() => onAdd(a.id)}>
          {agentLogo(a.id) && <img className="orch-procmenu__logo" src={agentLogo(a.id)} alt="" draggable={false} />}
          <span className="orch-mm__label">{a.name}</span>
        </button>
      ))}
      <button type="button" className="orch-mm__row orch-mm__row--older" onClick={() => { onClose(); openOrchSettings(); }}>
        <IconCog size={13} />
        <span className="orch-mm__label">{zh ? 'Orch 设置' : 'Orch settings'}</span>
      </button>
    </div>,
    document.body,
  );
};
