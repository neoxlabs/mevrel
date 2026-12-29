import React, { useEffect, useReducer, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '../../../hooks/useI18n';
import { AGENT_NAME, agentLogo, procNames } from './agentLogos';
import { attachAgent, bindingOf, detachAgent, focusOf, listAgents, openOrchSettings, procRunning, procsOf, subscribeBindings, subscribeTranscripts, takeRightTabRequest, watchTranscript, type OrchAgent } from './orchStore';
import { ProcessView, queueToProc } from './ProcessView';
import { ProcDot } from './ProcDot';
import { openSetup } from './SetupDialog';
import { IconCog } from '../../../modules/shell/shellIcons';

/* 每个主会话停在哪个页签 / 哪些进程开过 (开过的常驻, 切页签不重启 CLI) */
const tabOf = new Map<string, string>();
const mounted = new Set<string>();

export const OrchRightPanel: React.FC<{ sessionId: string | null; workspacePath: string | null }> = ({ sessionId, workspacePath }) => {
  const { language } = useI18n();
  const zh = language === 'zh';
  const [, bump] = useReducer((x: number) => x + 1, 0);
  useEffect(() => subscribeBindings(bump), []);
  const [agents, setAgents] = useState<OrchAgent[]>([]);
  useEffect(() => { void listAgents().then((l) => setAgents(l.filter((a) => a.installed && a.id !== 'neox'))); }, []);
  const [addMenu, setAddMenu] = useState<DOMRect | null>(null);

  const parent = bindingOf(sessionId);
  const procs = procsOf(sessionId);
  const names = procNames(procs);
  const focused = sessionId ? focusOf(sessionId) : null;
  /* 右卡放: 拉进来的各家, 去掉主卡正在显示的那个 */
  const tabs = procs.filter((p) => p.parentSessionId && p.sessionId !== focused);
  const cwd = parent?.cwd ?? workspacePath ?? undefined;
  /* 交接 / 新拉一家时别处请求切到某个进程 */
  const req = sessionId ? takeRightTabRequest(sessionId) : undefined;
  if (req && sessionId) tabOf.set(sessionId, req);
  const stored = sessionId ? tabOf.get(sessionId) : undefined;
  const tab = stored && tabs.some((k) => k.sessionId === stored) ? stored : tabs[0]?.sessionId;
  if (tab) mounted.add(tab);
  /* 每个页签的运行点: 页签没打开过也要跟着 (轮询是共享的, 很便宜) */
  const tabKey = tabs.map((t) => t.sessionId).join('|');
  useEffect(() => {
    const offs = tabKey ? tabKey.split('|').map((id) => watchTranscript(id, zh)) : [];
    return () => offs.forEach((f) => f());
  }, [tabKey, zh]);
  useEffect(() => subscribeTranscripts(bump), []);

  const pick = (id: string) => { if (sessionId) tabOf.set(sessionId, id); bump(); };
  /* 起手话: 拉进来就发出去 (CLI 还在启动就排队, 看到输入提示符再送) */
  const add = async (agent: string, kickoff?: string) => {
    setAddMenu(null);
    if (!sessionId) return;
    /* 装了没登录: 先登录, 登好了再拉进来 */
    if (agents.find((a) => a.id === agent)?.loggedIn === false) {
      openSetup('login', agent, zh, () => { void listAgents().then((l) => setAgents(l.filter((a) => a.installed && a.id !== 'neox'))); void add(agent, kickoff); });
      return;
    }
    const id = await attachAgent(sessionId, agent, cwd);
    if (!id) return;
    pick(id);
    if (kickoff?.trim()) queueToProc(id, kickoff);
  };

  if (!sessionId || !parent) return <div className="orch-rp orch-rp--idle" />;

  return (
    <div className="orch-rp">
      <div className="orch-rp__tabs" role="tablist">
        {tabs.map((k) => (
          <button key={k.sessionId} type="button" role="tab" aria-selected={tab === k.sessionId}
            className={`orch-rp__tab${tab === k.sessionId ? ' is-on' : ''}`} onClick={() => pick(k.sessionId)}
            title={`${AGENT_NAME[k.agent] ?? k.agent} · ${names.get(k.sessionId)}`}>
            {agentLogo(k.agent) && <img src={agentLogo(k.agent)} alt="" draggable={false} />}
            <span className="orch-rp__tab-name">{names.get(k.sessionId)}</span>
            <ProcDot id={k.sessionId} zh={zh} />
            <span className="orch-rp__close" role="button" aria-label={zh ? '移出' : 'Remove'}
              onClick={(e) => { e.stopPropagation(); mounted.delete(k.sessionId); void detachAgent(k.sessionId); }}>
              <svg viewBox="0 0 12 12" width="9" height="9" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden><path d="m3 3 6 6M9 3 3 9" /></svg>
            </span>
          </button>
        ))}
        <button type="button" className="orch-rp__add" aria-label={zh ? '再拉一家' : 'Add agent'} title={zh ? '再拉一家' : 'Add agent'}
          onClick={(e) => setAddMenu(addMenu ? null : e.currentTarget.getBoundingClientRect())}>
          <svg viewBox="0 0 12 12" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden><path d="M6 2v8M2 6h8" /></svg>
        </button>
        <span className="orch-rp__spacer" />
        <button type="button" className="orch-rp__add orch-rp__gear" aria-label={zh ? 'Orch 设置' : 'Orch settings'} title={zh ? 'Orch 设置' : 'Orch settings'} onClick={openOrchSettings}>
          <IconCog size={15} />
        </button>
      </div>

      <div className="orch-rp__body">
        {tabs.filter((k) => mounted.has(k.sessionId)).map((k) => (
          <ProcessView key={k.sessionId} proc={k} name={names.get(k.sessionId) ?? k.agent} zh={zh} visible={tab === k.sessionId}
            parentId={sessionId} peers={procs.filter((p) => p.sessionId !== k.sessionId).map((p) => ({ sessionId: p.sessionId, agent: p.agent, name: names.get(p.sessionId) ?? p.agent, lead: !p.parentSessionId }))} />
        ))}
        {tabs.length === 0 && (
          <div className="orch-rp__invite">
            {agents.map((a) => (
              <button key={a.id} type="button" className="orch-rp__invite-btn" onClick={() => void add(a.id)}>
                {agentLogo(a.id) && <img src={agentLogo(a.id)} alt="" draggable={false} />}
                <span>{a.name}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      {addMenu && (
        <AddMenu anchor={addMenu} zh={zh} agents={agents}
          /* 现成的起手话: 审查主卡正在看的那一家 */
          suggest={focused && names.get(focused) ? (zh ? `审查 ${names.get(focused)} 刚才的改动` : `Review ${names.get(focused)}'s latest changes`) : undefined}
          onPick={(id, kick) => void add(id, kick)} onClose={() => setAddMenu(null)} />
      )}
    </div>
  );
};

/**
 * 「再拉一家」: 上面一行起手话 (可空, 拉进来就发出去), 下面选哪家。
 * 键盘: ↑↓ 选家、回车拉进来 (连同起手话)、Esc 关; 有可审的上一家时给一个现成的起手话 (点一下填进去)。
 */
export const AddMenu: React.FC<{ anchor: DOMRect; zh: boolean; agents: OrchAgent[]; suggest?: string; onPick: (id: string, kickoff?: string) => void; onClose: () => void }> = ({ anchor, zh, agents, suggest, onPick, onClose }) => {
  const ref = useRef<HTMLDivElement>(null);
  const [text, setText] = useState('');
  const [active, setActive] = useState(0);
  useEffect(() => {
    const down = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node) && !(e.target as Element).closest?.('.orch-rp__add')) onClose(); };
    document.addEventListener('mousedown', down, true);
    return () => document.removeEventListener('mousedown', down, true);
  }, [onClose]);
  const onKey = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Escape') { e.preventDefault(); onClose(); return; }
    if (!agents.length) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((i) => (i + 1) % agents.length); }
    if (e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => (i - 1 + agents.length) % agents.length); }
    if (e.key === 'Enter') { e.preventDefault(); onPick(agents[active]!.id, text); }
  };
  const width = 280;
  return createPortal(
    <div ref={ref} className="atl-model__menu orch-mm orch-procmenu orch-addmenu" role="menu" onKeyDown={onKey}
      style={{ left: Math.max(12, Math.min(anchor.left, window.innerWidth - width - 12)), top: anchor.bottom + 6, width }}>
      <div className="orch-addmenu__kick">
        <input autoFocus value={text} onChange={(e) => setText(e.target.value)}
          placeholder={zh ? '起手话，拉进来就发' : 'First message (optional)'} aria-label={zh ? '起手话' : 'First message'} />
      </div>
      {suggest && !text && (
        <button type="button" className="orch-addmenu__suggest" onClick={() => setText(suggest)}>{suggest}</button>
      )}
      <div className="orch-mm__sep" />
      {agents.map((a, i) => (
        <button key={a.id} type="button" className={`orch-mm__row${i === active ? ' is-hover' : ''}`}
          onMouseEnter={() => setActive(i)} onClick={() => onPick(a.id, text)}>
          {agentLogo(a.id) && <img className="orch-procmenu__logo" src={agentLogo(a.id)} alt="" draggable={false} />}
          <span className="orch-mm__label">{a.name}</span>
          {i === active && <kbd className="orch-addmenu__enter" aria-hidden>↵</kbd>}
        </button>
      ))}
    </div>,
    document.body,
  );
};
