import React from 'react';
import { useI18n } from '../../hooks/useI18n';

export type ContextProfile = 'full' | 'lean';

const EVENT = 'neox:context-profile';
let cached: ContextProfile | null = null;
let loading: Promise<ContextProfile> | null = null;

function load(): Promise<ContextProfile> {
  if (cached) return Promise.resolve(cached);
  if (loading) return loading;
  const fn = (window as any).neox?.contextGetConfig;
  const p: Promise<ContextProfile> = (typeof fn === 'function' ? Promise.resolve(fn()) : Promise.resolve(null))
    .then((c: any): ContextProfile => (cached = c?.profile === 'lean' ? 'lean' : 'full'))
    .catch((): ContextProfile => (cached = 'full'))
    .finally(() => { loading = null; });
  loading = p;
  return p;
}

export async function setContextProfile(next: ContextProfile): Promise<void> {
  const prev = cached ?? 'full';
  cached = next;
  window.dispatchEvent(new CustomEvent(EVENT, { detail: next }));
  try {
    const r = await (window as any).neox?.contextSetConfig?.({ profile: next });
    if (r && r.success === false) throw new Error(r.error || 'save failed');
  } catch (err) {
    /* 没存上就退回去 —— 界面显示的必须是真实生效的档 */
    cached = prev;
    window.dispatchEvent(new CustomEvent(EVENT, { detail: prev }));
    throw err;
  }
}

export function useContextProfile(): ContextProfile {
  const [profile, setProfile] = React.useState<ContextProfile>(cached ?? 'full');
  React.useEffect(() => {
    let alive = true;
    void load().then((p) => { if (alive) setProfile(p); });
    const on = (e: Event) => setProfile((e as CustomEvent<ContextProfile>).detail);
    window.addEventListener(EVENT, on);
    return () => { alive = false; window.removeEventListener(EVENT, on); };
  }, []);
  return profile;
}

export function requestModeName(p: ContextProfile, isZh: boolean): string {
  return p === 'lean' ? (isZh ? '节约' : 'Saver') : (isZh ? '标准' : 'Standard');
}

/** 设置页「上下文」里的同一个开关 (沿用设置页的 setting-row / mode-selector 样式) */
export const ContextModeSettingRow: React.FC = () => {
  const { isZh } = useI18n();
  const profile = useContextProfile();
  const [err, setErr] = React.useState<string | null>(null);
  const pick = (p: ContextProfile) => {
    if (p === profile) return;
    setErr(null);
    setContextProfile(p).catch((e: unknown) => setErr(e instanceof Error ? e.message : String(e)));
  };
  return (
    <div className="setting-row">
      <div className="setting-info">
        <span className="setting-label">{isZh ? '请求模式' : 'Request mode'}</span>
        <span className="setting-desc">
          {err
            ? (isZh ? `没切成: ${err}` : `Couldn't switch: ${err}`)
            : profile === 'lean'
              ? (isZh ? '节约 — 短提示词 + 6 个基础工具, 每次请求开局约 3K token; 其余工具模型按需解锁。省 token、首字更快' : 'Saver — short prompt + 6 basic tools, ~3K tokens per request; other tools unlocked on demand')
              : (isZh ? '标准 — 完整提示词 + 常用工具常驻 (每次请求开局约 17-26K token), 复杂任务最稳' : 'Standard — full guidance and common tools (~17-26K tokens per request)')}
        </span>
      </div>
      <div className="mode-selector">
        <button className={`mode-btn ${profile === 'full' ? 'active' : ''}`} onClick={() => pick('full')}>
          {requestModeName('full', isZh)}
        </button>
        <button className={`mode-btn ${profile === 'lean' ? 'active' : ''}`} onClick={() => pick('lean')}>
          {requestModeName('lean', isZh)}
        </button>
      </div>
    </div>
  );
};

/** 输入框模型按钮上的小标 —— 节约时才出现, 一眼知道当前在省模式 */
export const ContextModeBadge: React.FC = () => {
  const { isZh } = useI18n();
  const profile = useContextProfile();
  if (profile !== 'lean') return null;
  return (
    <span className="atl-composer__ctxmode-badge" title={isZh ? '节约模式: 短提示词 + 基础工具' : 'Saver mode: short prompt + basic tools'}>
      {requestModeName('lean', isZh)}
    </span>
  );
};
