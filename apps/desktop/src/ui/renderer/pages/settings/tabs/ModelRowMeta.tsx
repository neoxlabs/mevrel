import React from 'react';
import { ProviderBrandIcon, inferProviderBrand } from '../../../modules/agent-timeline/ProviderBrandIcon';
import { PROVIDER_PRESETS } from '@mevrel/kernel/models/providerPresets.js';

export type ModelKind = 'chat' | 'image' | 'video' | 'speech' | 'embedding';

export function modelKind(id: string): ModelKind {
  const l = id.toLowerCase();
  if (/gpt-image|gpt-[\d.]+-image|dall-e|imagen|flux|stable-diffusion|sdxl|recraft|seedream|cogview|wanx|nano.?banana|grok.*image|gemini.*image|image-preview|qwen-image|hidream|kolors/.test(l)) return 'image';
  if (/veo|sora|seedance|kling|hailuo|wan2|video|cogvideo/.test(l)) return 'video';
  if (/^tts-|-tts|cosyvoice|whisper|paraformer|speech|audio|realtime|transcribe/.test(l)) return 'speech';
  if (/embedding|embed-|bge-|voyage-|rerank|jina-/.test(l)) return 'embedding';
  return 'chat';
}

const KIND_LABEL: Record<ModelKind, [string, string]> = {
  chat: ['对话', 'Chat'], image: ['图像', 'Image'], video: ['视频', 'Video'], speech: ['语音', 'Speech'], embedding: ['向量', 'Embed'],
};

const KIND_ICON: Record<ModelKind, React.ReactNode> = {
  chat: <path d="M4 5.5h16v10H9l-4 3.5v-3.5H4z" />,
  image: <><rect x="3.5" y="4.5" width="17" height="15" rx="2.5" /><circle cx="9" cy="10" r="1.6" /><path d="m4 17 5-4.5 4 3.5 3-2.5 4.5 3.5" /></>,
  video: <><rect x="3.5" y="5.5" width="12.5" height="13" rx="2.5" /><path d="m16 10 4.5-2.5v9L16 14" /></>,
  speech: <path d="M4 12h1.5M7.5 8.5v7M11 5.5v13M14.5 8.5v7M18 10.5v3M20.5 12H20" />,
  embedding: <><circle cx="6" cy="6" r="1.8" /><circle cx="18" cy="8" r="1.8" /><circle cx="9" cy="17.5" r="1.8" /><path d="m7.6 7 8.6.8M7.2 7.6l1.4 8.2M16.8 9.5l-6.4 6.8" /></>,
};

/* 上下文: 从内置 preset 的 commonModels 里查 (都是核过的数); 查不到就不写 */
const CTX = (() => {
  const m = new Map<string, number>();
  for (const p of PROVIDER_PRESETS) for (const c of p.commonModels) {
    if (c.contextWindow && (c.modalities ?? ['chat']).includes('chat')) m.set(c.name.toLowerCase(), c.contextWindow);
  }
  return m;
})();

/* 按厂商标称写: 1,050,000 / 1,048,576 都是「1M」, 262,144 是「256K」, 不按四舍五入写成 1.1M */
export function fmtCtx(n?: number): string {
  if (!n) return '';
  if (n >= 1_000_000) {
    const m = Math.floor(n / 100_000) / 10;
    return `${Number.isInteger(m) ? m : m.toFixed(1)}M`;
  }
  return n % 1024 === 0 ? `${n / 1024}K` : `${Math.round(n / 1000)}K`;
}

export const ModelBrandMark: React.FC<{ id: string }> = ({ id }) => {
  const bare = id.includes('/') ? id.slice(id.lastIndexOf('/') + 1) : id;
  const brand = inferProviderBrand({ id: bare });
  if (brand === 'generic' || brand === 'auto') {
    return (
      <span className="nx-mlist__brand is-generic" aria-hidden>
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round"><path d="m12 3 8 4.5v9L12 21l-8-4.5v-9z" /><path d="m4 7.5 8 4.5 8-4.5M12 12v9" /></svg>
      </span>
    );
  }
  return <span className="nx-mlist__brand" aria-hidden><ProviderBrandIcon brand={brand} size={16} /></span>;
};

export const ModelKindTag: React.FC<{ id: string; zh: boolean }> = ({ id, zh }) => {
  const kind = modelKind(id);
  const bare = id.includes('/') ? id.slice(id.lastIndexOf('/') + 1) : id;
  const ctx = kind === 'chat' ? fmtCtx(CTX.get(id.toLowerCase()) ?? CTX.get(bare.toLowerCase())) : '';
  return (
    <span className={`nx-mlist__kind is-${kind}`}>
      {ctx && <span className="nx-mlist__ctx">{ctx}</span>}
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>{KIND_ICON[kind]}</svg>
      {KIND_LABEL[kind][zh ? 0 : 1]}
    </span>
  );
};

/** 拉模型列表失败 / 空列表 → 一句人话; 原文给 title */
export function friendlyModelListError(raw: string, zh: boolean): { text: string; soft: boolean } {
  const s = (raw || '').toLowerCase();
  if (/empty model list|no models|没有返回可用模型/.test(s)) {
    return { text: zh ? '这个地址不给模型列表, 直接输入模型 ID 回车添加' : 'No model list here — type a model ID and press Enter', soft: true };
  }
  if (/\b404\b|not found/.test(s)) {
    return { text: zh ? '这个地址没有模型列表接口, 直接输入模型 ID' : 'No /models endpoint — type a model ID', soft: true };
  }
  if (/\b40[13]\b|unauthori|invalid.*key|api key|forbidden|authentication/.test(s)) {
    return { text: zh ? 'Key 不对, 拉不到模型' : 'Key rejected — can’t list models', soft: false };
  }
  if (/timeout|timed out|enotfound|econn|network|fetch failed|socket/.test(s)) {
    return { text: zh ? '连不上这个地址' : 'Can’t reach this URL', soft: false };
  }
  if (zh && !/[一-鿿]/.test(raw)) {
    return { text: '拉取模型失败, 可以直接输入模型 ID', soft: false };
  }
  return { text: raw, soft: false };
}
