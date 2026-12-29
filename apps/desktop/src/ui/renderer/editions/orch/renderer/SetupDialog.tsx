/**
 * 「安装 / 登录」快捷通道: 一张小卡片里开一个 Neox 终端, 跑这家的官方命令
 *   安装 = npm install -g <官方包>;  登录 = codex login / claude auth login (会开浏览器)
 * 命令跑完 (终端退出) → 重新探测, 装好 / 登好了卡片自己收起; 没成就留着, 可以再来一次。
 * 任何地方 openSetup('install', 'codex') 就弹出来 (挂在 body 上, 不依赖谁在显示)。
 */
import React, { useEffect, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import TerminalPanel from '../../../modules/terminal/components/TerminalPanel';
import { AGENT_NAME, agentLogo } from './agentLogos';
import { redetectAgents } from './orchStore';

type Action = 'install' | 'login';
let root: Root | null = null;
let host: HTMLDivElement | null = null;

export function openSetup(action: Action, agent: string, zh: boolean, onDone?: () => void): void {
  if (!host) {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  }
  root!.render(<SetupDialog key={`${action}:${agent}:${Date.now()}`} action={action} agent={agent} zh={zh} onClose={(ok) => { root!.render(<></>); if (ok) onDone?.(); }} />);
}

const SetupDialog: React.FC<{ action: Action; agent: string; zh: boolean; onClose: (ok: boolean) => void }> = ({ action, agent, zh, onClose }) => {
  const [gen, setGen] = useState(0);
  const [state, setState] = useState<'running' | 'ok' | 'failed'>('running');
  const name = AGENT_NAME[agent] ?? agent;
  const title = action === 'install' ? (zh ? `安装 ${name}` : `Install ${name}`) : (zh ? `登录 ${name}` : `Sign in to ${name}`);

  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && state !== 'running') onClose(state === 'ok'); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [state, onClose]);

  /* 命令跑完: 重新看装没装 / 登没登录 */
  const onExit = async () => {
    const list = await redetectAgents();
    const a = list.find((x) => x.id === agent);
    const ok = action === 'install' ? !!a?.installed : a?.loggedIn !== false;
    setState(ok ? 'ok' : 'failed');
    if (ok) window.setTimeout(() => onClose(true), 900);
  };

  return (
    <div className="orch-setup__scrim" onMouseDown={(e) => { if (e.target === e.currentTarget && state !== 'running') onClose(state === 'ok'); }}>
      <div className="orch-setup" role="dialog" aria-label={title}>
        <div className="orch-setup__head">
          {agentLogo(agent) && <img src={agentLogo(agent)} alt="" draggable={false} />}
          <span className="orch-setup__title">{title}</span>
          <span className={`orch-setup__state is-${state}`}>
            {state === 'running' ? (zh ? '进行中' : 'Running') : state === 'ok' ? (zh ? '好了' : 'Done') : (zh ? '没成功' : 'Did not finish')}
          </span>
          <span className="orch-setup__spacer" />
          {state === 'failed' && (
            <button type="button" className="orch-setup__btn" onClick={() => { setState('running'); setGen((g) => g + 1); }}>{zh ? '再试一次' : 'Try again'}</button>
          )}
          <button type="button" className="orch-setup__close" aria-label={zh ? '关闭' : 'Close'} onClick={() => onClose(state === 'ok')}>
            <svg viewBox="0 0 12 12" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden><path d="m3 3 6 6M9 3 3 9" /></svg>
          </button>
        </div>
        <div className="orch-setup__term">
          <TerminalPanel key={gen} height="100%" theme="light" transparent active
            launcher={{ name: 'orch-setup', arg: `${action}:${agent}` }}
            onSessionDestroyed={() => { void onExit(); }}
            exitMessage={state === 'ok' ? (zh ? '完成' : 'Done') : (zh ? '已结束' : 'Finished')}
            exitActions={[]} />
        </div>
      </div>
    </div>
  );
};
