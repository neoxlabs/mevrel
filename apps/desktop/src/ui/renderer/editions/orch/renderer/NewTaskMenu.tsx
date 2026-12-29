/**
 * Orch 的「新建任务」: 先选哪家来干 (只列本机装了的; 用的是客户端右键菜单那套样式)。
 * 选了 → 外壳建一个新会话 → 绑定这家 Agent → 输入框直接是这家的会话。
 */
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNeoxRuntime } from '../../../app/NeoxRuntimeContext';
import { agentLogo } from './agentLogos';
import { bindSession, listAgents, orchApi, type OrchAgent } from './orchStore';
import { openSetup } from './SetupDialog';

export const OrchNewTaskMenu: React.FC<{ anchor: DOMRect; zh: boolean; onClose: () => void }> = ({ anchor, zh, onClose }) => {
  const { createNewSession, workspacePath } = useNeoxRuntime();
  const [agents, setAgents] = useState<OrchAgent[] | null>(null);
  const [hover, setHover] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(anchor.bottom + 6);

  /* 设置里「默认交给」的那家排第一 (回车直接选它) */
  useEffect(() => {
    void Promise.all([
      listAgents(),
      (orchApi() as { orchSettings?: () => Promise<{ settings: { defaultAgent?: string } | null }> }).orchSettings?.().catch(() => null) ?? Promise.resolve(null),
    ]).then(([list, s]) => {
      const def = s?.settings?.defaultAgent;
      setAgents(def ? [...list].sort((a, b) => Number(b.id === def) - Number(a.id === def)) : list);
    });
  }, []);
  useLayoutEffect(() => {
    const h = ref.current?.getBoundingClientRect().height ?? 0;
    if (anchor.bottom + 6 + h > window.innerHeight - 12) setTop(Math.max(12, window.innerHeight - h - 12));
  }, [agents, anchor.bottom]);
  useEffect(() => {
    const down = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) onClose(); };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      const ok = (agents ?? []).filter((a) => a.installed);
      if (e.key === 'ArrowDown') { e.preventDefault(); setHover((h) => Math.min(ok.length - 1, h + 1)); }
      if (e.key === 'ArrowUp') { e.preventDefault(); setHover((h) => Math.max(0, h - 1)); }
      if (e.key === 'Enter' && ok[hover]) { e.preventDefault(); void pick(ok[hover]); }
    };
    window.addEventListener('mousedown', down);
    window.addEventListener('keydown', key);
    return () => { window.removeEventListener('mousedown', down); window.removeEventListener('keydown', key); };
  });

  const start = async (a: OrchAgent) => {
    const s = await createNewSession();
    if (s?.id) await bindSession(s.id, a.id, workspacePath || undefined);
  };
  /* 没装 → 装; 装了没登录 → 先登录, 登好了接着把任务建起来 */
  const pick = async (a: OrchAgent) => {
    onClose();
    if (!a.installed) { if (a.canInstall) openSetup('install', a.id, zh); return; }
    if (a.loggedIn === false) { openSetup('login', a.id, zh, () => { void start(a); }); return; }
    await start(a);
  };

  const installed = (agents ?? []).filter((a) => a.installed);
  const missing = (agents ?? []).filter((a) => !a.installed);
  return createPortal(
    <div ref={ref} className="neox-context-menu orch-newmenu" style={{ position: 'fixed', left: anchor.left, top, minWidth: Math.max(240, anchor.width) }} role="menu">
      <div className="neox-context-menu-header"><span className="neox-context-menu-header__text"><span className="neox-context-menu-header__title">{zh ? '新建任务' : 'New task'}</span></span></div>
      {agents === null && <div className="neox-context-menu-item disabled"><span className="neox-context-menu-label">{zh ? '检测中…' : 'Detecting…'}</span></div>}
      {installed.map((a, i) => (
        <div key={a.id} role="menuitem" className={`neox-context-menu-item${i === hover ? ' hovered' : ''}`} onMouseEnter={() => setHover(i)} onClick={() => void pick(a)}>
          <span className="neox-context-menu-icon"><img className="orch-logo" src={agentLogo(a.id)} alt="" /></span>
          <span className="neox-context-menu-label">{a.name}</span>
          {a.loggedIn === false
            ? <span className="orch-newmenu__act">{zh ? '登录' : 'Sign in'}</span>
            : i < 9 && <span className="neox-context-menu-shortcut">{i + 1}</span>}
        </div>
      ))}
      {missing.map((a) => (
        <div key={a.id} role="menuitem" className={`neox-context-menu-item${a.canInstall ? '' : ' disabled'}`} onClick={() => void pick(a)}>
          <span className="neox-context-menu-icon"><img className="orch-logo" src={agentLogo(a.id)} alt="" style={{ opacity: .55 }} /></span>
          <span className="neox-context-menu-label">{a.name}</span>
          {a.canInstall ? <span className="orch-newmenu__act">{zh ? '安装' : 'Install'}</span> : <span className="neox-context-menu-shortcut">{zh ? '未安装' : 'Missing'}</span>}
        </div>
      ))}
    </div>,
    document.body,
  );
};
