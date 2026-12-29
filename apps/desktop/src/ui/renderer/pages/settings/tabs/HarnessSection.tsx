/**
 * HarnessSection — 设置 → 权限里的「Agent 引擎 (Harness)」切换面板
 *
 * 允许在自研 Mevrel 引擎与 Pi (`pi --mode rpc`) / OpenCode (`opencode acp`) /
 * Hermes (`hermes acp` / `stream-json`) 之间一键切换，并实时探测本机安装状态与版本号。
 * 图标严格遵守 AGENTS.md：无背景底框、主墨色极简线条 + 克制语义点缀、24×24 手绘光学矢量。
 */
import React from 'react';
import { Section, SectionTitle, SettingsCard } from '../../../components/settings-base';
import './HarnessSection.css';

export interface DetectedHarnessItem {
  id: string;
  displayName: string;
  kind: 'builtin' | 'external';
  description?: string;
  availability?: {
    available: boolean;
    binary?: string;
    version?: string;
    reason?: string;
  };
}

interface HarnessMeta {
  id: string;
  zhName: string;
  enName: string;
  protoZh: string;
  protoEn: string;
  descZh: string;
  descEn: string;
  installCmd?: string;
}

const KNOWN_HARNESSES: HarnessMeta[] = [
  {
    id: 'mevrel',
    zhName: 'Mevrel 自研引擎',
    enName: 'Mevrel Built-in',
    protoZh: '内置 · 全能力',
    protoEn: 'Built-in · Full',
    descZh: '默认引擎：多服务商 BYOK、运行中插话转向、上下文压缩、沙箱与检查点回滚全支持。',
    descEn: 'Default runtime: BYOK routing, mid-turn steer, compaction, OS sandbox, and file checkpoints.',
  },
  {
    id: 'pi',
    zhName: 'Pi Coding Agent',
    enName: 'Pi Coding Agent',
    protoZh: '可选 · RPC 插话与压缩',
    protoEn: 'Optional · RPC Steer & Compact',
    descZh: '通过持久 pi --mode rpc 接入：支持运行中 steer / follow_up 排队、原生压缩、模型切换与会话续跑。',
    descEn: 'Persistent pi --mode rpc: live steer/follow-up queue, native compaction, model switching, and resume.',
    installCmd: 'npm install -g @earendil-works/pi-coding-agent',
  },
  {
    id: 'opencode',
    zhName: 'OpenCode',
    enName: 'OpenCode',
    protoZh: '可选 · ACP 审批与 Diff',
    protoEn: 'Optional · ACP Approval & Diff',
    descZh: '通过 opencode acp 接入：复用 Mevrel 统一审批卡与 Diff 预览，自动发现 opencode models 目录。',
    descEn: 'Persistent opencode acp: native approval cards, diff streaming, and opencode models discovery.',
    installCmd: 'curl -fsSL https://opencode.ai/install | bash',
  },
  {
    id: 'hermes',
    zhName: 'Hermes Agent',
    enName: 'Hermes Agent',
    protoZh: '可选 · ACP / JSONL 回落',
    protoEn: 'Optional · ACP / stream-json',
    descZh: 'NousResearch Hermes：优先走 hermes acp 持久协议，旧版自动回落 hermes chat --format stream-json。',
    descEn: 'NousResearch Hermes: prefers persistent hermes acp with automatic stream-json fallback.',
    installCmd: 'curl -fsSL https://raw.githubusercontent.com/NousResearch/hermes-agent/main/scripts/install.sh | bash',
  },
];

const HarnessIcon: React.FC<{ id: string }> = ({ id }) => {
  switch (id) {
    case 'pi':
      return (
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M4.5 7.5h15" />
          <path d="M9.2 7.5v8.2c0 1.4-.6 2.5-1.7 3.1" />
          <path d="M15.2 7.5v8.4c0 1.6.9 2.6 2.4 2.6.6 0 1.2-.2 1.7-.5" />
        </svg>
      );
    case 'opencode':
      return (
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M8.5 7.5 4 12l4.5 4.5" />
          <path d="M15.5 7.5 20 12l-4.5 4.5" />
          <path d="M13.6 6.2 10.4 17.8" />
        </svg>
      );
    case 'hermes':
      return (
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3.5 13.5c4.2-6.2 10.8-8.3 17-7.8-2.2 3.2-5.4 5.2-9.2 6.1" />
          <path d="M6.8 16.5c3.5-2.6 7.4-3.7 12.2-3.5-1.8 2.5-4.7 4.4-8.4 5.2" />
          <path d="M4.5 18.8 9.2 18.8" />
        </svg>
      );
    default:
      return (
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M4.5 17.5V9.8c0-2.1 1.6-3.6 3.6-3.6 1.9 0 3.3 1.3 3.9 3.1.6-1.8 2-3.1 3.9-3.1 2 0 3.6 1.5 3.6 3.6v7.7" />
          <path d="M12 9.4v5.1" />
        </svg>
      );
  }
};

export interface HarnessSectionProps {
  zh: boolean;
  configuredHarness?: string;
  onPersistHarness: (harnessId: string) => void;
}

export const HarnessSection: React.FC<HarnessSectionProps> = ({
  zh,
  configuredHarness,
  onPersistHarness,
}) => {
  const [selected, setSelected] = React.useState<string>(configuredHarness || 'mevrel');
  const [detected, setDetected] = React.useState<Record<string, DetectedHarnessItem['availability']>>({});
  const [probing, setProbing] = React.useState(false);
  const [copiedId, setCopiedId] = React.useState<string | null>(null);
  const mountedRef = React.useRef(true);

  React.useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  React.useEffect(() => {
    if (configuredHarness) setSelected(configuredHarness);
  }, [configuredHarness]);

  const probe = React.useCallback(async () => {
    const api = (window as any)?.neox;
    if (!api?.detectHarnesses) return;
    setProbing(true);
    try {
      const [list, def] = await Promise.all([
        api.detectHarnesses().catch(() => []),
        api.getDefaultHarness?.().catch(() => undefined),
      ]);
      if (!mountedRef.current) return;
      if (Array.isArray(list)) {
        const next: Record<string, DetectedHarnessItem['availability']> = {};
        for (const item of list as DetectedHarnessItem[]) {
          if (item?.id) next[item.id] = item.availability;
        }
        setDetected(next);
      }
      if (typeof def === 'string' && def) setSelected(def);
    } finally {
      if (mountedRef.current) setProbing(false);
    }
  }, []);

  React.useEffect(() => {
    void probe();
  }, [probe]);

  const choose = async (id: string) => {
    setSelected(id);
    onPersistHarness(id);
    const api = (window as any)?.neox;
    try {
      await api?.setDefaultHarness?.(id);
    } catch { /* fallback persisted via agentRuntime config */ }
  };

  const copyInstallCmd = (e: React.MouseEvent, id: string, cmd: string) => {
    e.stopPropagation();
    void navigator.clipboard?.writeText(cmd).catch(() => {});
    setCopiedId(id);
    window.setTimeout(() => {
      if (mountedRef.current) setCopiedId((cur) => (cur === id ? null : cur));
    }, 1800);
  };

  return (
    <Section id="setting-agent-harness">
      <div className="harness-sec__head">
        <SectionTitle title={zh ? 'Agent 引擎（可替换 Harness）' : 'Agent engine (Swappable harness)'} />
        <button
          type="button"
          className="harness-sec__refresh"
          onClick={() => void probe()}
          disabled={probing}
        >
          <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M20 12a8 8 0 1 1-2.3-5.6" />
            <path d="M20 4.5v4.2h-4.2" />
          </svg>
          <span>{probing ? (zh ? '检测中…' : 'Probing…') : (zh ? '重新检测' : 'Re-detect')}</span>
        </button>
      </div>
      <p className="harness-sec__note">
        {zh
          ? '外部引擎全部按需调用本机 CLI（不内置第三方二进制，零安装包体积负担）；未安装时不影响默认 Mevrel 自研引擎。'
          : 'External engines invoke your local CLIs on demand with zero bundled binaries; built-in Mevrel remains the default.'}
      </p>
      <SettingsCard>
        <div className="harness-sec__list" role="radiogroup" aria-label={zh ? 'Agent 引擎' : 'Agent engine'}>
          {KNOWN_HARNESSES.map((item) => {
            const isActive = selected === item.id;
            const avail = detected[item.id];
            const missing = item.id !== 'mevrel' && avail !== undefined && !avail.available;
            const statusText = item.id === 'mevrel'
              ? (zh ? '内置就绪' : 'Built-in')
              : avail === undefined
                ? (zh ? '待检测' : 'Not checked')
                : avail.available
                  ? `${avail.version ? `v${avail.version.replace(/^v/i, '')} · ` : ''}${zh ? '已安装' : 'Ready'}`
                  : (zh ? '未安装' : 'Not installed');
            return (
              <div
                key={item.id}
                role="radio"
                tabIndex={0}
                aria-checked={isActive}
                className={`harness-sec__row${isActive ? ' is-active' : ''}`}
                onClick={() => { void choose(item.id); }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    void choose(item.id);
                  }
                }}
              >
                <span className="harness-sec__icon">
                  <HarnessIcon id={item.id} />
                </span>
                <span className="harness-sec__body">
                  <span className="harness-sec__title-line">
                    <span className="harness-sec__name">{zh ? item.zhName : item.enName}</span>
                    <span className="harness-sec__proto">{zh ? item.protoZh : item.protoEn}</span>
                  </span>
                  <span className="harness-sec__desc">{zh ? item.descZh : item.descEn}</span>
                  {missing && item.installCmd && (
                    <span className="harness-sec__install">
                      <code>{item.installCmd}</code>
                      <button
                        type="button"
                        className="harness-sec__copy"
                        onClick={(e) => copyInstallCmd(e, item.id, item.installCmd!)}
                      >
                        {copiedId === item.id ? (zh ? '已复制' : 'Copied') : (zh ? '复制安装命令' : 'Copy install')}
                      </button>
                    </span>
                  )}
                </span>
                <span className="harness-sec__right">
                  <span
                    className={`harness-sec__status${item.id === 'mevrel' || avail?.available ? ' is-ready' : ''}`}
                    title={avail?.binary || avail?.reason}
                  >
                    {statusText}
                  </span>
                  <span className={`harness-sec__check${isActive ? '' : ' is-idle'}`} aria-hidden="true">
                    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M5 12.5 9.8 17.2 19 8" />
                    </svg>
                  </span>
                </span>
              </div>
            );
          })}
        </div>
      </SettingsCard>
    </Section>
  );
};
