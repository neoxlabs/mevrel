
import React, { useMemo, useRef, useState } from 'react';
import {
  getPresetsInRecommendedOrder,
  type ProviderPreset,
} from '@mevrel/kernel/models/providerPresets.js';
import type { Modality } from '@mevrel/kernel/types/configTypes.js';
import { ProviderBrandLogo } from './ProviderBrandLogo';
import { defaultIsZh } from '../../../hooks/useI18n';
import { NeoxIllus } from '../../../media/illus';
import { detectPasted } from '../utils/detectApiKey';

export interface PresetPickExtras {
  /** 用户在顶部粘的 key (已清洗) —— 表单直接填上 */
  apiKey?: string;
  /** 用户粘的接口地址 */
  baseUrl?: string;
}

interface Props {
  selectedId?: string;
  onPick: (preset: ProviderPreset, extras?: PresetPickExtras) => void;
  onCustom?: (extras?: PresetPickExtras) => void;
  onImport?: () => void;
  zh?: boolean;
}

const MOD_SHORT_ZH: Record<Modality, string> = {
  'chat': '对话', 'image': '图像', 'image-edit': '', 'tts': '语音',
  'stt': '转写', 'embedding': '向量', 'video': '视频', 'rerank': '',
};
const MOD_SHORT_EN: Record<Modality, string> = {
  'chat': 'Chat', 'image': 'Image', 'image-edit': '', 'tts': 'TTS',
  'stt': 'STT', 'embedding': 'Embed', 'video': 'Video', 'rerank': '',
};

function summarizeCapabilities(preset: ProviderPreset, zh: boolean): string[] {
  const seen = new Set<Modality>();
  for (const cap of preset.capabilities) seen.add(cap.modality);
  const labels = zh ? MOD_SHORT_ZH : MOD_SHORT_EN;
  return [...seen].map((m) => labels[m]).filter(Boolean);
}

/** 像密钥: 一整串、够长、不是地址、没有空格和中文 (搜「openrouter」这种短词不算) */
export function looksLikeSecret(s: string): boolean {
  const t = s.trim();
  return t.length >= 20 && !/^https?:\/\//i.test(t) && /^[A-Za-z0-9_\-.:=+/]+$/.test(t);
}

function hostOf(url: string): string {
  try { return new URL(url).host.toLowerCase(); } catch { return ''; }
}

/** 地址 → preset: 同 host 里挑 baseUrl 路径前缀最长的那个 (智谱按量 /api/paas/v4 和 Coding Plan /api/coding/paas/v4 同一个 host) */
export function presetForUrl(presets: ProviderPreset[], url: string): ProviderPreset | undefined {
  const host = hostOf(url);
  if (!host) return undefined;
  let path = '';
  try { path = new URL(url).pathname.toLowerCase(); } catch { /* ignore */ }
  const sameHost = presets.filter((p) => hostOf(p.baseUrl) === host);
  if (sameHost.length <= 1) return sameHost[0];
  const root = (p: ProviderPreset) => {
    try { return new URL(p.baseUrl).pathname.toLowerCase().replace(/\/(v\d+|compatible-mode\/v\d+)$/, ''); } catch { return ''; }
  };
  const hits = sameHost.filter((p) => path.startsWith(root(p))).sort((a, b) => root(b).length - root(a).length);
  return hits[0] ?? sameHost[0];
}

export const ProviderPresetGallery: React.FC<Props> = ({ selectedId, onPick, onCustom, onImport, zh = defaultIsZh() }) => {
  const presets = useMemo(() => getPresetsInRecommendedOrder(), []);
  const [input, setInput] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const text = (cn: string, en: string) => (zh ? cn : en);

  const detection = useMemo(() => detectPasted(input), [input]);
  const pendingKey = detection.kind === 'key' ? detection.value : undefined;
  const candidates = detection.kind === 'key' ? detection.candidates : [];

  const query = detection.kind === 'text' ? input.trim().toLowerCase() : '';
  const matches = (p: ProviderPreset) =>
    !query
    || p.label.toLowerCase().includes(query)
    || p.id.includes(query)
    || p.tagline.toLowerCase().includes(query);
  const visible = presets.filter(matches);
  const local = visible.filter((p) => !p.plan && p.region === 'local');
  const plans = visible.filter((p) => p.plan);
  const global = visible.filter((p) => !p.plan && p.region === 'global');
  const china = visible.filter((p) => !p.plan && p.region === 'china');

  /* 粘进来的那一下就处理 —— 等用户再点一次"识别"是多余的一步。
   * 只在 paste 时自动跳: 打字过程中的半截字符串会被误判。 */
  const handlePaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    const raw = e.clipboardData.getData('text');
    const d = detectPasted(raw);
    if (d.kind === 'key' && d.confident) {
      const preset = presets.find((p) => p.id === d.candidates[0]);
      if (preset) {
        e.preventDefault();
        onPick(preset, { apiKey: d.value });
        return;
      }
    }
    if (d.kind === 'url') {
      e.preventDefault();
      const preset = presetForUrl(presets, d.value);
      if (preset) onPick(preset, { baseUrl: d.value });
      else onCustom?.({ baseUrl: d.value });
    }
    /* 其余 (候选多家 / 认不出 / 普通文字) 照常落进输入框, 下面的提示行接手 */
  };

  const pick = (preset: ProviderPreset) => onPick(preset, pendingKey ? { apiKey: pendingKey } : undefined);

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === 'Escape') {
      if (input) { e.preventDefault(); e.stopPropagation(); setInput(''); }
      return;
    }
    if (e.key !== 'Enter') return;
    if (detection.kind === 'url') {
      const preset = presetForUrl(presets, detection.value);
      if (preset) onPick(preset, { baseUrl: detection.value });
      else onCustom?.({ baseUrl: detection.value });
    } else if (candidates.length > 0) {
      const first = presets.find((p) => p.id === candidates[0]);
      if (first) pick(first);
    } else if (detection.kind === 'text' && visible.length === 1) {
      pick(visible[0]!);
    }
  };

  const hint = (() => {
    if (!input.trim()) return null;
    if (detection.kind === 'url') {
      return <>{text('按回车用这个地址添加自定义服务商', 'Press Enter to add a custom provider with this URL')}</>;
    }
    if (detection.kind === 'key') {
      if (candidates.length === 0) {
        return <>{text('认不出是哪家的 Key —— 点一下对应的服务商, Key 会自动填进去', 'Can’t tell which provider this key is for — pick one below and the key goes with it')}</>;
      }
      const names = candidates
        .map((id) => presets.find((p) => p.id === id)?.label)
        .filter(Boolean)
        .join(text('、', ', '));
      if (detection.confident) {
        return <>{text(`认出来了, 是 ${names} 的 Key —— 回车或点它继续`, `That’s a ${names} key — press Enter or click it to continue`)}</>;
      }
      return <>{text(`这种格式几家都在用, 可能是 ${names} —— 点选后 Key 自动填入`, `Several providers use this format — likely ${names}. Pick one and the key goes with it`)}</>;
    }
    if (visible.length === 0) {
      return <>{text('没有匹配的服务商, 可以用最后一张「自定义」手动接入', 'No match — use the Custom card to connect manually')}</>;
    }
    return null;
  })();

  const renderCard = (preset: ProviderPreset) => {
    const caps = summarizeCapabilities(preset, zh);
    const isCandidate = candidates.includes(preset.id);
    const dimmed = candidates.length > 0 && !isCandidate;
    /* authHint 形如 "… · 格式 sk-sp-..." → "sk-sp-" (只有带前缀的套餐才有) */
    const planKey = preset.plan ? /格式\s*([\w]+(?:-[\w]+)*-)\.\.\./.exec(preset.authHint)?.[1] : undefined;
    return (
      <button
        key={preset.id}
        type="button"
        onClick={() => pick(preset)}
        className="ppg-card"
        data-selected={selectedId === preset.id ? 'true' : undefined}
        data-candidate={isCandidate ? 'true' : undefined}
        data-dimmed={dimmed ? 'true' : undefined}
        title={preset.tagline}
      >
        <ProviderBrandLogo presetId={preset.id} fallbackLabel={preset.label} brandColor={preset.brandColor} size={36} variant="tile" />
        <span className="ppg-card__body">
          <span className="ppg-card__title">
            <span className="ppg-card__name">{preset.label}</span>
            {preset.id === 'openrouter' && <span className="ppg-card__badge">{text('推荐', 'Pick')}</span>}
          </span>
          {/* 套餐卡: 「对话」对谁都一样, 写 Key 长什么样 —— 用户手里那串 Key 一眼对得上是哪张卡 */}
          <span className="ppg-card__caps">
            {preset.plan
              ? (planKey ? text(`${planKey} 开头的专属 Key`, `Plan key ${planKey}…`) : text('专属 Key', 'Plan key'))
              : caps.join(' · ')}
          </span>
        </span>
      </button>
    );
  };

  return (
    <div className="ppg">
      <div className="ppg-hero">
        <img className="ppg-hero__art" src={NeoxIllus.routing} alt="" aria-hidden draggable={false} />
        <div className="ppg-hero__main">
          <div className="ppg-hero__title">{text('粘贴 API Key, 自动认出是哪家', 'Paste an API key — we’ll recognise the provider')}</div>
          <div className="ppg-search">
            <svg className="ppg-search__icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" />
            </svg>
            <input
              ref={inputRef}
              className="ppg-search__input"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onPaste={handlePaste}
              onKeyDown={onKeyDown}
              placeholder={text('粘贴 Key / 接口地址, 或搜索服务商', 'Paste a key / API URL, or search providers')}
              style={looksLikeSecret(input) ? ({ WebkitTextSecurity: 'disc' } as React.CSSProperties) : undefined}
              spellCheck={false}
              autoComplete="off"
              autoFocus
            />
            {input && (
              <button type="button" className="ppg-search__clear" onClick={() => { setInput(''); inputRef.current?.focus(); }} aria-label={text('清空', 'Clear')}>
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden><path d="M6 6l12 12M18 6 6 18" /></svg>
              </button>
            )}
          </div>
          <div className={`ppg-hero__hint${hint ? ' is-active' : ''}`}>
            {hint ?? (
              <div className="ppg-hero__quick">
                {onImport && (
                  <button type="button" className="ppg-quick-btn" onClick={onImport}>
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><polyline points="7 10 12 15 17 10" /><line x1="12" y1="15" x2="12" y2="3" /></svg>
                    {text('从本机导入（Codex / Claude Code）', 'Import from computer (Codex / Claude Code)')}
                  </button>
                )}
                {onCustom && (
                  <button
                    type="button"
                    className="ppg-quick-btn"
                    onClick={() => onCustom(detection.kind === 'url' ? { baseUrl: detection.value } : pendingKey ? { apiKey: pendingKey } : undefined)}
                  >
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" /><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" /></svg>
                    {text('自定义 / 中转站', 'Custom / Proxy')}
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* 常用官方 API & 中转放最前，避免被 17 张本地/套餐卡挤出首屏 */}
      {global.length > 0 && (
        <section className="ppg-group">
          <h4 className="ppg-group__head">{text('海外常用', 'Global')}</h4>
          <div className="ppg-grid">{global.map(renderCard)}</div>
        </section>
      )}

      <section className="ppg-group">
        {china.length > 0 && <h4 className="ppg-group__head">{text('国内常用', 'China')}</h4>}
        <div className="ppg-grid">
          {china.map(renderCard)}
          {onCustom && (
            <button
              type="button"
              onClick={() => onCustom(detection.kind === 'url' ? { baseUrl: detection.value } : pendingKey ? { apiKey: pendingKey } : undefined)}
              className="ppg-card ppg-card--custom"
              data-dimmed={candidates.length > 0 ? 'true' : undefined}
            >
              <span className="provider-logo-tile ppg-card__plus" style={{ width: 36, height: 36, borderRadius: 9 }} aria-hidden>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M12 5v14M5 12h14" /></svg>
              </span>
              <span className="ppg-card__body">
                <span className="ppg-card__title"><span className="ppg-card__name">{text('自定义', 'Custom')}</span></span>
                <span className="ppg-card__caps">{text('中转站 / 自建网关 · 手填地址', 'Proxy / self-hosted · enter URL')}</span>
              </span>
            </button>
          )}
        </div>
      </section>

      {plans.length > 0 && (
        <section className="ppg-group">
          <h4 className="ppg-group__head">{text('订阅套餐', 'Coding / Token plans')}</h4>
          <div className="ppg-grid">{plans.map(renderCard)}</div>
        </section>
      )}

      {local.length > 0 && (
        <section className="ppg-group">
          <h4 className="ppg-group__head">{text('本地 / 自托管 (免 Key)', 'Local / Self-hosted (No Key)')}</h4>
          <div className="ppg-grid">{local.map(renderCard)}</div>
        </section>
      )}
    </div>
  );
};

/** 从 preset 转成老 form 需要的字段. chat 模型优先, 图像模型排后 (不污染 chat 首选). */
export function presetToLegacyForm(preset: ProviderPreset): {
  protocol: string;
  baseUrl: string;
  urlSuffix: string;
  defaultModel: string;
  models: string[];
  keyUrl: string;
} {
  const chatCap = preset.capabilities.find(c => c.modality === 'chat');
  const firstCap = chatCap ?? preset.capabilities[0];
  const protocol = firstCap?.protocol ?? 'openai';
  const urlSuffix = firstCap?.endpoint ?? (protocol === 'gemini' ? '' : '/chat/completions');
  /* chat 模型排在前, 图像/tts/等在后. chat 是默认 protocol 的匹配, 其他 modality 由 capability 系统按需选. */
  const chatModels = preset.commonModels.filter(m => (m.modalities ?? ['chat']).includes('chat'));
  const otherModels = preset.commonModels.filter(m => !(m.modalities ?? ['chat']).includes('chat'));
  const models = [...chatModels, ...otherModels].map(m => m.name);
  const defaultModel = chatModels[0]?.name ?? preset.commonModels[0]?.name ?? '';
  return {
    protocol,
    baseUrl: preset.baseUrl,
    urlSuffix,
    defaultModel,
    models,
    keyUrl: preset.docsUrl,
  };
}
