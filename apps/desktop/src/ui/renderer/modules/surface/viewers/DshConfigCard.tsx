import React, { useEffect, useState } from 'react';
import type { HubAgentStatus } from './AgentHubSurfaceViewer';

/* L-09 DSH 配置一览 (主进程 agentHub/dshInfo.ts, 只读)。11-27 拆出来: 列表面板和 DSH 详情页 (概览 / 配置) 共用 */
type DshInfo = {
  home: string; profiles: string[];
  defaultModel: { provider: string | null; model: string | null; from: 'bundle' | 'user' } | null;
  userPatch: { file: string; entries: number; raw: string } | null;
  sessions: number;
};
const api = () => ((window as unknown as { neox?: { agentHubDshInfo?: () => Promise<DshInfo | null> } }).neox ?? {});

export const DshConfigCard: React.FC<{ a: HubAgentStatus; isZh: boolean; className?: string }> = ({ a, isZh, className }) => {
  const [info, setInfo] = useState<DshInfo | null>(null);
  const [raw, setRaw] = useState(false);
  useEffect(() => { void api().agentHubDshInfo?.().then((r) => setInfo(r ?? null)); }, []);
  if (!info) return null;
  const tilde = (p: string) => p.replace(/^\/Users\/[^/]+/, '~');
  /* 派活真正用的模型: Hub 里选了 (派活时叠 --patch) > 用户层 > 内置默认 */
  const effective = a.settings.model || info.defaultModel?.model || null;
  const src = a.settings.model ? (isZh ? 'Hub 里选的' : 'Set in Hub') : info.defaultModel?.from === 'user' ? (isZh ? '你的覆盖层' : 'Your patch') : (isZh ? '内置默认' : 'Built-in default');
  return (
    <section className={`nx-hub-card nx-dsh${className ? ` ${className}` : ''}`}>
      <header><b>{isZh ? 'DSH 配置' : 'DSH config'}</b><em title={info.home}>{tilde(info.home)}</em></header>
      <div className="nx-dsh-grid">
        <span>{isZh ? '派活用的模型' : 'Model for tasks'}</span>
        <b className="nx-dsh-mono">{effective ?? (isZh ? '没读到' : 'Unknown')}</b><small>{src}{!a.settings.model && info.defaultModel?.provider ? ` · ${info.defaultModel.provider}` : ''}</small>
        <span>{isZh ? '接口' : 'Endpoint'}</span>
        <b className="nx-dsh-mono">{a.settings.apiBaseUrl ? a.settings.apiBaseUrl.replace(/^https?:\/\//, '') : (isZh ? 'DeepSeek 官方' : 'DeepSeek official')}</b><small>{a.apiKeySet ? (isZh ? '密钥已保存' : 'Key saved') : (isZh ? '没填密钥 (派活会失败)' : 'No key')}</small>
        <span>{isZh ? 'Profile' : 'Profiles'}</span>
        <b>{info.profiles.length ? info.profiles.join(' · ') : '—'}</b>
        <small className={info.profiles.includes('tui') ? '' : 'is-warn'}>
          {isZh ? `派活用 headless, 控制台用 tui${info.profiles.includes('tui') ? '' : ' (本机还没有 tui)'}` : `Tasks: headless · console: tui${info.profiles.includes('tui') ? '' : ' (missing)'}`}
        </small>
        <span>{isZh ? '你的覆盖层' : 'Your patch'}</span>
        <b>{info.userPatch ? (info.userPatch.entries ? (isZh ? `${info.userPatch.entries} 条` : `${info.userPatch.entries} entries`) : (isZh ? '空的' : 'Empty')) : (isZh ? '没有' : 'None')}</b>
        <small>{info.userPatch && <button type="button" className="nx-dsh-raw-btn" onClick={() => setRaw((v) => !v)}>{raw ? (isZh ? '收起原文' : 'Hide') : (isZh ? '看原文' : 'View')}</button>}</small>
        <span>{isZh ? '会话' : 'Sessions'}</span>
        <b>{info.sessions}</b><small />
      </div>
      {raw && info.userPatch && <pre className="nx-dsh-pre" title={info.userPatch.file}>{info.userPatch.raw}</pre>}
    </section>
  );
};
