import React, { useEffect, useState } from 'react';
import { getModeModule } from './modeRegistry';
import { useAgentModeVariant } from '../../hooks/useAgentModeVariant';
import { useI18n } from '../../hooks/useI18n';
import { useModeLocked } from './ModeEntitlementGuard';
import { useModeEntitlements } from './editionHooks';
import { EDITION_AGENT_MODES } from '@mevrel/platform/runtime/agentMode.js';

const KEY = (id: string) => `neox.modeNotice.${id}`;

/** 纯函数 (单测测这个): 这一版告知是否已经同意过 */
export function noticeAccepted(stored: string | null, version: string): boolean {
  return !!stored && stored === version;
}

export const ModeEntryNoticeHost: React.FC = () => {
  const { isZh } = useI18n();
  /* 外壳顶层可能不在会话 Provider 里: 模式切换只改 window.__neoxDefaultAgentMode, 听事件重渲染 */
  const [, bump] = useState(0);
  useEffect(() => {
    const on = () => bump((n) => n + 1);
    window.addEventListener('neox:agent-mode-default-changed', on);
    return () => window.removeEventListener('neox:agent-mode-default-changed', on);
  }, []);
  const mode = useAgentModeVariant().mode as string;
  const entitled = useModeEntitlements();
  /* 这个模式被撤权了 (守卫正在把人请出去) 就别再弹告知 */
  const locked = useModeLocked(mode);
  const notice = locked ? undefined : getModeModule(mode)?.entryNotice;
  const [accepted, setAccepted] = useState<string | null>(null);
  /* 不同意 = 切回办公; 切换完成前别再弹一次。离开这个模式后清掉, 下次再进还要问 */
  const [declinedFor, setDeclinedFor] = useState<string | null>(null);
  useEffect(() => { if (declinedFor && declinedFor !== mode) setDeclinedFor(null); }, [mode, declinedFor]);
  if (!notice || accepted === `${mode}@${notice.version}` || declinedFor === mode) return null;
  let stored: string | null = null;
  try { stored = localStorage.getItem(KEY(mode)); } catch { /* 无痕: 每次问 */ }
  if (noticeAccepted(stored, notice.version)) return null;

  const accept = () => {
    try { localStorage.setItem(KEY(mode), notice.version); } catch { /* 存不下下次再问 */ }
    setAccepted(`${mode}@${notice.version}`);
  };
  const decline = () => {
    setDeclinedFor(mode);
    const fallback = (['work', 'code', 'pilot'] as const).find(
      (m) => m !== mode && EDITION_AGENT_MODES.includes(m) && entitled[m] !== false,
    ) ?? (mode === 'code' ? 'work' : 'code');
    window.dispatchEvent(new CustomEvent('neox:switch-mode', { detail: { mode: fallback } }));
  };
  const C = notice.Component;
  return <C zh={isZh} onAccept={accept} onDecline={decline} />;
};

export default ModeEntryNoticeHost;
