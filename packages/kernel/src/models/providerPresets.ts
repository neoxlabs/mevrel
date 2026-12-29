/**
 * providerPresets — 主流 provider 一键预置模板.
 *
 * 用户在设置 UI "添加 provider" → 选 preset → 自动填 baseUrl + capabilities + 常见模型列表,
 * 只需要粘贴 apiKey 即可用. 覆盖海外 (OpenAI/OpenRouter/opencode/Anthropic/Gemini/Grok/Mistral/Groq/Together)
 * + 国内 (Doubao/智谱/DeepSeek/Kimi/Dashscope/MiniMax).
 *
 * 每个 preset 声明:
 *   · id: 稳定短标识, 存进 provider.presetId
 *   · label + 简介: 显示给用户看
 *   · baseUrl: 上游 API 根
 *   · capabilities: 这个 provider 能做哪些 modality (chat / image / tts / stt / embedding / video)
 *   · commonModels: 精选常用模型列表, 用户可以直接勾选加入, 也可以点"同步" 拉真实全表
 *   · authHint: apiKey 从哪里申请 + 命名格式
 *   · docsUrl: 用户点跳去官方文档
 *
 * 增补新 preset 只需要 append 一项, 消费方 (设置 UI + provider add wizard) 零改动.
 */

import type {
  Modality,
  ProviderCapability,
  ProviderModelConfig,
  ProviderProtocol,
} from '../types/configTypes.js';

export interface ProviderPreset {
  id: string;
  label: string;
  /** 一句话介绍, 显示在 preset 卡片副标题. */
  tagline: string;
  /** 官方 base URL (可覆盖, 用户自己代理时改). */
  baseUrl: string;
  /** 全套能力声明. 用户可在 UI 里禁用其中某项. */
  capabilities: ProviderCapability[];
  /** 精选常用模型列表. 一键选中加进 provider.models. */
  commonModels: ProviderModelConfig[];
  /** apiKey 从哪里申请, 一句话说明. */
  authHint: string;
  /** 官方文档 / 控制台 URL. */
  docsUrl: string;
  /** 需要用户额外提供的 headers (如 OpenRouter 的 HTTP-Referer / X-Title). */
  extraHeadersHint?: Record<string, string>;
  /** provider 地域偏好 - 本地/海外/国内. UI 分组用. */
  region: 'global' | 'china' | 'local';
  /** 本地/免 Key 服务商标记 (Ollama / LM Studio / vLLM / llama.cpp) */
  optionalApiKey?: boolean;
  /** brand 主色 (hex), UI 卡片强调. */
  brandColor?: string;
  /** 订阅套餐 (Coding Plan / Token Plan): 专属地址 + 专属 Key, 跟同家按量付费的地址 / Key 不能混用。UI 单独一组。 */
  plan?: boolean;
  /** logo 借用哪家的素材 (套餐用母公司的 mark); 缺省 = id */
  logoId?: string;
}

// ============================================================================
// 常用 model modality 助手 (减少 duplicate 写)
// ============================================================================

const chatModel = (name: string, label?: string, ctx?: number): ProviderModelConfig => ({
  name,
  label: label ?? name,
  modalities: ['chat'],
  input: ['text', 'image'],
  output: ['text'],
  ...(ctx ? { contextWindow: ctx } : {}),
});
const chatModelTextOnly = (name: string, label?: string, ctx?: number): ProviderModelConfig => ({
  name,
  label: label ?? name,
  modalities: ['chat'],
  input: ['text'],
  output: ['text'],
  ...(ctx ? { contextWindow: ctx } : {}),
});
const imageModel = (name: string, label?: string, edit = true): ProviderModelConfig => ({
  name,
  label: label ?? name,
  modalities: edit ? ['image', 'image-edit'] : ['image'],
  input: edit ? ['text', 'image', 'mask'] : ['text'],
  output: ['image'],
});
const ttsModel = (name: string, label?: string): ProviderModelConfig => ({
  name,
  label: label ?? name,
  modalities: ['tts'],
  input: ['text'],
  output: ['audio'],
});
const sttModel = (name: string, label?: string): ProviderModelConfig => ({
  name,
  label: label ?? name,
  modalities: ['stt'],
  input: ['audio'],
  output: ['text'],
});
const embedModel = (name: string, label?: string, dim?: number): ProviderModelConfig => ({
  name,
  label: label ?? name,
  modalities: ['embedding'],
  input: ['text'],
  output: ['text'],
  ...(dim ? { contextWindow: dim } : {}),
});

const cap = (modality: Modality, protocol: ProviderProtocol, endpoint?: string): ProviderCapability => ({
  modality,
  protocol,
  ...(endpoint ? { endpoint } : {}),
  enabled: true,
});

// ============================================================================
// Preset 定义 (按热度排序)
// ============================================================================

export const PROVIDER_PRESETS: ProviderPreset[] = [
  // ---------- Global ----------
  {
    id: 'openai',
    label: 'OpenAI',
    tagline: '官方 API — GPT-6 系列 · gpt-image-1 · TTS · Whisper',
    baseUrl: 'https://api.openai.com/v1',
    region: 'global',
    brandColor: '#10a37f',
    authHint: 'https://platform.openai.com/api-keys · 格式 sk-...',
    docsUrl: 'https://platform.openai.com/docs',
    capabilities: [
      cap('chat', 'openai'),
      cap('chat', 'openai-responses', '/responses'),
      cap('image', 'openai-images'),
      cap('image-edit', 'openai-images', '/images/edits'),
      cap('tts', 'openai-tts'),
      cap('stt', 'openai-stt'),
      cap('embedding', 'openai-embedding'),
    ],
    commonModels: [
      chatModel('gpt-6.3-astra', 'GPT-6.3 Astra', 1050000),
      chatModel('gpt-6.2-astra', 'GPT-6.2 Astra', 1050000),
      chatModel('gpt-6.2-sol', 'GPT-6.2 Sol', 1050000),
      chatModel('gpt-6.1-sol', 'GPT-6.1 Sol', 1050000),
      chatModel('gpt-6.1-terra', 'GPT-6.1 Terra', 1050000),
      chatModel('gpt-6-astra', 'GPT-6 Astra', 1050000),
      chatModel('gpt-6-sol', 'GPT-6 Sol', 1050000),
      chatModel('gpt-6-luna', 'GPT-6 Luna', 1050000),
      chatModel('gpt-5.6', 'GPT-5.6 Sol', 400000),
      chatModel('gpt-5.6-mini', 'GPT-5.6 mini', 400000),
      chatModel('gpt-5', 'GPT-5', 128000),
      imageModel('gpt-image-1'),
      imageModel('dall-e-3', 'DALL·E 3', false),
      ttsModel('tts-1'),
      ttsModel('tts-1-hd'),
      sttModel('whisper-1'),
      embedModel('text-embedding-3-large', 'text-embedding-3-large', 3072),
      embedModel('text-embedding-3-small', 'text-embedding-3-small', 1536),
    ],
  },

  {
    id: 'openrouter',
    label: 'OpenRouter',
    tagline: '一个 key 通 400+ 模型 (含 Claude · Gemini · Grok · 开源系)',
    baseUrl: 'https://openrouter.ai/api/v1',
    region: 'global',
    brandColor: '#6467f2',
    authHint: 'https://openrouter.ai/keys · 格式 sk-or-v1-...',
    docsUrl: 'https://openrouter.ai/docs',
    extraHeadersHint: {
      'HTTP-Referer': 'https://mevrel.com',
      'X-Title': 'Mevrel',
    },
    capabilities: [
      cap('chat', 'openai'),
      /* OpenRouter 2026 版图像 API: 统一 /api/v1/images 端点, 支持文生图 + 图生图 + 编辑 (image_references).
       * 不分 generations/edits 两个端点, 有 input_references 就是编辑. */
      cap('image', 'openrouter-images', '/images'),
      cap('image-edit', 'openrouter-images', '/images'),
    ],
    commonModels: [
      chatModel('anthropic/claude-opus-5.6', 'Claude Opus 5.6 (via OR)', 1000000),
      chatModel('anthropic/claude-sonnet-5.6', 'Claude Sonnet 5.6 (via OR)', 1000000),
      chatModel('anthropic/claude-fable-5-2', 'Claude Fable 5.2 (via OR)', 1000000),
      chatModel('anthropic/claude-haiku-5-5', 'Claude Haiku 5.5 (via OR)', 1000000),
      chatModel('openai/gpt-6.3-astra', 'GPT-6.3 Astra (via OR)', 1050000),
      chatModel('openai/gpt-6.2-sol', 'GPT-6.2 Sol (via OR)', 1050000),
      chatModel('openai/gpt-6.1-terra', 'GPT-6.1 Terra (via OR)', 1050000),
      chatModel('google/gemini-helium', 'Gemini 4 Helium (via OR)', 1048576),
      chatModel('google/gemini-4-carbon', 'Gemini 4 Carbon (via OR)', 1048576),
      chatModel('google/gemini-4-neon', 'Gemini 4 Neon (via OR)', 1000000),
      chatModel('x-ai/grok-4.7', 'Grok 4.7 (via OR)', 500000),
      chatModel('deepseek/deepseek-v4.1-flash', 'DeepSeek V4.1 Flash (via OR)', 1000000),
      chatModel('deepseek/deepseek-v4-pro-0813', 'DeepSeek V4 Pro (via OR)', 1048576),
      chatModel('moonshotai/kimi-k3.2-flash', 'Kimi K3.2 Flash (via OR)', 1048576),
      chatModel('moonshotai/kimi-k3.1-pro', 'Kimi K3.1 Pro (via OR)', 1048576),
      chatModel('minimax/minimax-m4', 'MiniMax M4 (via OR)', 1000000),
      chatModel('z-ai/glm-5.4', 'GLM-5.4 (via OR)', 1000000),
      chatModel('qwen/qwen4-max', 'Qwen4 Max (via OR)', 1000000),
      chatModel('tencent/hy4.1-flash', '混元 Hy4.1 Flash (via OR)', 1048576),
      chatModel('meta/muse-glimmer-1.5', 'Muse Glimmer 1.5 (via OR)', 1000000),
      chatModel('meta/muse-wonder', 'Muse Wonder (via OR)', 1048576),
      chatModel('xiaomi/mimo-v2.6-pro', 'MiMo v2.6 Pro (via OR)', 1048576),
      chatModel('mistralai/mistral-large-2512', 'Mistral Large 3 (via OR)', 262144),
      imageModel('openai/gpt-image-2', 'GPT Image 2 (via OR)'),
      imageModel('openai/gpt-image-1', 'GPT Image 1 (via OR)'),
      imageModel('black-forest-labs/flux-pro', 'FLUX Pro', false),
      imageModel('black-forest-labs/flux-schnell', 'FLUX Schnell', false),
      imageModel('black-forest-labs/flux-dev', 'FLUX Dev', false),
    ],
  },

  {
    id: 'anthropic',
    label: 'Anthropic Claude',
    tagline: 'Claude 5.6 系列 · Opus 5.6 · Sonnet 5.6 · Fable 5.2',
    baseUrl: 'https://api.anthropic.com/v1',
    region: 'global',
    brandColor: '#c47f5c',
    authHint: 'https://console.anthropic.com/settings/keys · 格式 sk-ant-...',
    docsUrl: 'https://docs.anthropic.com',
    capabilities: [
      cap('chat', 'anthropic'),
    ],
    commonModels: [
      chatModel('claude-opus-5-6', 'Claude Opus 5.6', 1000000),
      chatModel('claude-sonnet-5-6', 'Claude Sonnet 5.6', 1000000),
      chatModel('claude-fable-5-2', 'Claude Fable 5.2', 1000000),
      chatModel('claude-haiku-5-5', 'Claude Haiku 5.5', 1000000),
      chatModel('claude-opus-5-5', 'Claude Opus 5.5', 1000000),
      chatModel('claude-sonnet-5-5', 'Claude Sonnet 5.5', 1000000),
      chatModel('claude-opus-5', 'Claude Opus 5', 1000000),
      chatModel('claude-fable-5-1', 'Claude Fable 5.1', 1000000),
      chatModel('claude-sonnet-5', 'Claude Sonnet 5', 1000000),
      chatModel('claude-opus-4-8', 'Claude Opus 4.8', 1000000),
      chatModel('claude-haiku-4-5-20251001', 'Claude Haiku 4.5', 200000),
      chatModel('claude-opus-4-7', 'Claude Opus 4.7 (1M)', 1000000),
    ],
  },

  {
    id: 'gemini',
    label: 'Google Gemini',
    tagline: 'Gemini 4 Helium / Carbon / Neon · 1M ctx · Nano Banana 图像',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    region: 'global',
    brandColor: '#4285f4',
    authHint: 'https://aistudio.google.com/apikey · 格式 AIza...',
    docsUrl: 'https://ai.google.dev/gemini-api/docs',
    capabilities: [
      cap('chat', 'gemini'),
      cap('image', 'gemini-images'),
      cap('image-edit', 'gemini-images'),
    ],
    commonModels: [
      chatModel('gemini-helium', 'Gemini 4 Helium', 1048576),
      chatModel('gemini-4-carbon', 'Gemini 4 Carbon', 1048576),
      chatModel('gemini-4-neon', 'Gemini 4 Neon', 1000000),
      chatModel('gemini-4-argon', 'Gemini 4 Argon', 1000000),
      chatModel('gemini-4-hydrogen', 'Gemini 4 Hydrogen', 1000000),
      chatModel('gemini-3.8-flash', 'Gemini 3.8 Flash', 1048576),
      chatModel('gemini-3.7-flash', 'Gemini 3.7 Flash', 1048576),
      chatModel('gemini-3.6-flash', 'Gemini 3.6 Flash', 1048576),
      chatModel('gemini-3.1-pro-preview', 'Gemini 3.1 Pro', 1048576),
      chatModel('gemini-2.5-pro', 'Gemini 2.5 Pro', 1048576),
      chatModel('gemini-2.5-flash', 'Gemini 2.5 Flash', 1048576),
      chatModel('gemini-2.5-flash-lite', 'Gemini 2.5 Flash Lite', 1048576),
      imageModel('gemini-2.5-flash-image', 'Nano Banana (2.5 Flash Image)'),
    ],
  },

  {
    id: 'grok',
    label: 'xAI Grok',
    tagline: 'Grok 4.7 · 实时 X 数据 · xAI 官方端点',
    baseUrl: 'https://api.x.ai/v1',
    region: 'global',
    brandColor: '#000000',
    authHint: 'https://console.x.ai/team/default/api-keys · 格式 xai-...',
    docsUrl: 'https://docs.x.ai',
    capabilities: [
      cap('chat', 'openai'),
      cap('image', 'grok-images'),
    ],
    commonModels: [
      imageModel('grok-imagine-image-quality', 'Grok Imagine (高质量)', false),
      chatModel('grok-4.7', 'Grok 4.7', 500000),
      chatModel('grok-4.6', 'Grok 4.6', 500000),
      chatModel('grok-4.5', 'Grok 4.5', 500000),
      chatModel('grok-composer-2.5-fast', 'Grok Composer 2.5 Fast', 256000),
    ],
  },

  {
    id: 'mistral',
    label: 'Mistral',
    tagline: '欧洲模型 · Mistral Large · Codestral · Pixtral',
    baseUrl: 'https://api.mistral.ai/v1',
    region: 'global',
    brandColor: '#ff7000',
    authHint: 'https://console.mistral.ai/api-keys · 格式随机字符串',
    docsUrl: 'https://docs.mistral.ai',
    capabilities: [
      cap('chat', 'openai'),
      cap('embedding', 'openai-embedding', '/embeddings'),
    ],
    commonModels: [
      chatModel('mistral-large-latest', 'Mistral Large 3', 262144),
      chatModel('devstral-2512', 'Devstral 2', 262144),
      chatModel('mistral-medium-latest', 'Mistral Medium 3.5', 262144),
      chatModel('mistral-small-latest', 'Mistral Small 4', 128000),
      chatModel('codestral-latest', 'Codestral', 32000),
      embedModel('mistral-embed', 'Mistral Embed', 1024),
    ],
  },

  {
    id: 'groq',
    label: 'Groq',
    tagline: 'LPU 极速推理 · Llama · Mixtral · Whisper',
    baseUrl: 'https://api.groq.com/openai/v1',
    region: 'global',
    brandColor: '#f55036',
    authHint: 'https://console.groq.com/keys · 格式 gsk_...',
    docsUrl: 'https://console.groq.com/docs',
    capabilities: [
      cap('chat', 'openai'),
      cap('stt', 'openai-stt', '/audio/transcriptions'),
    ],
    commonModels: [
      chatModel('llama-4-scout-17b', 'Llama 4 Scout 17B', 128000),
      chatModel('llama-4-maverick-17b', 'Llama 4 Maverick 17B', 128000),
      chatModel('llama-3.3-70b-versatile', 'Llama 3.3 70B', 128000),
      chatModel('mixtral-8x7b-32768', 'Mixtral 8x7B', 32768),
      sttModel('whisper-large-v3'),
    ],
  },

  {
    id: 'together',
    label: 'Together AI',
    tagline: '开源模型托管 · 200+ 模型 · FLUX 图像',
    baseUrl: 'https://api.together.xyz/v1',
    region: 'global',
    brandColor: '#0f6fff',
    authHint: 'https://api.together.xyz/settings/api-keys',
    docsUrl: 'https://docs.together.ai',
    capabilities: [
      cap('chat', 'openai'),
      cap('image', 'openai-images'),
      cap('embedding', 'openai-embedding', '/embeddings'),
    ],
    commonModels: [
      chatModel('meta-llama/Llama-4-Scout-17B-16E', 'Llama 4 Scout', 128000),
      chatModel('deepseek-ai/DeepSeek-R2', 'DeepSeek R2', 128000),
      chatModel('Qwen/Qwen3-Coder-480B', 'Qwen3 Coder 480B', 128000),
      imageModel('black-forest-labs/FLUX.1-schnell', 'FLUX.1 Schnell', false),
      imageModel('black-forest-labs/FLUX.1-dev', 'FLUX.1 Dev', false),
    ],
  },

  // ---------- China ----------
  {
    id: 'doubao',
    label: '字节豆包 (火山方舟)',
    tagline: '豆包 Seed 2.1 · Seedream 4 图像 · CosyVoice TTS',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    region: 'china',
    brandColor: '#0057ff',
    authHint: 'https://console.volcengine.com/ark/region:ark+cn-beijing/apiKey · 格式 UUID',
    docsUrl: 'https://www.volcengine.com/docs/82379',
    capabilities: [
      cap('chat', 'doubao'),
      cap('image', 'doubao-images'),
      cap('image-edit', 'doubao-images', '/images/edits'),
      cap('tts', 'doubao-tts'),
    ],
    commonModels: [
      chatModel('doubao-seed-2-1-pro-260915', 'Doubao Seed 2.1 Pro (1M)', 1000000),
      chatModel('doubao-seed-2-1-turbo', 'Doubao Seed 2.1 Turbo', 262144),
      chatModel('doubao-seed-2-1-lite', 'Doubao Seed 2.1 Lite', 1000000),
      chatModel('doubao-seed-2-0-pro', 'Doubao Seed 2.0 Pro', 256000),
      chatModel('doubao-seed-2.0-code', 'Doubao Seed 2.0 Code', 256000),
      chatModel('doubao-seed-1.6', 'Doubao Seed 1.6', 256000),
      imageModel('doubao-seedream-4-0-250828', 'Seedream 4'),
      ttsModel('doubao-tts-v3', 'Doubao TTS'),
    ],
  },

  {
    id: 'deepseek',
    label: 'DeepSeek 深度求索',
    tagline: 'DeepSeek V4.1 Flash · V4 Pro · 极致性价比',
    baseUrl: 'https://api.deepseek.com/v1',
    region: 'china',
    brandColor: '#4d6bfe',
    authHint: 'https://platform.deepseek.com/api_keys · 格式 sk-...',
    docsUrl: 'https://api-docs.deepseek.com',
    capabilities: [
      cap('chat', 'deepseek'),
    ],
    commonModels: [
      chatModel('deepseek-flash', 'DeepSeek V4.1 Flash', 1000000),
      chatModel('deepseek-v4-pro', 'DeepSeek V4 Pro', 1000000),
      chatModel('deepseek-v4-flash', 'DeepSeek V4 Flash', 1000000),
      chatModelTextOnly('deepseek-chat', 'DeepSeek V3', 128000),
      chatModelTextOnly('deepseek-reasoner', 'DeepSeek R2', 128000),
    ],
  },

  {
    id: 'kimi',
    label: 'Moonshot Kimi',
    tagline: 'Kimi K3.2 Flash · K3.1 Pro · 1M 上下文 · 中文场景强',
    baseUrl: 'https://api.moonshot.cn/v1',
    region: 'china',
    brandColor: '#2f7cf6',
    authHint: 'https://platform.moonshot.cn/console/api-keys · 格式 sk-...',
    docsUrl: 'https://platform.moonshot.cn/docs',
    capabilities: [
      cap('chat', 'kimi'),
    ],
    commonModels: [
      chatModel('kimi-k3.2-flash', 'Kimi K3.2 Flash', 1048576),
      chatModel('kimi-k3.1-pro', 'Kimi K3.1 Pro', 1048576),
      chatModel('kimi-k3.1-pro-highspeed', 'Kimi K3.1 Pro Highspeed', 1048576),
      chatModel('kimi-k3', 'Kimi K3', 1048576),
      chatModel('kimi-k2.5', 'Kimi K2.5', 256000),
      chatModel('moonshot-v1-128k', 'Moonshot v1 128K', 128000),
    ],
  },

  {
    id: 'glm',
    label: '智谱 GLM',
    tagline: 'GLM-5.4 系列 · CogView-4 图像 · CogVideoX 视频',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    region: 'china',
    brandColor: '#3859ff',
    authHint: 'https://bigmodel.cn/usercenter/apikeys · 格式 xxxxx.xxxxx',
    docsUrl: 'https://bigmodel.cn/dev/api',
    capabilities: [
      cap('chat', 'glm'),
      cap('image', 'glm-images', '/images/generations'),
      cap('embedding', 'openai-embedding', '/embeddings'),
    ],
    commonModels: [
      chatModel('glm-5.4', 'GLM-5.4', 1000000),
      chatModel('glm-5.3', 'GLM-5.3', 1000000),
      chatModel('glm-5.3-flash', 'GLM-5.3 Flash', 1000000),
      chatModel('glm-5.2', 'GLM-5.2', 1000000),
      chatModel('glm-4.7', 'GLM-4.7', 128000),
      chatModel('glm-4.7-air', 'GLM-4.7 Air', 128000),
      chatModel('glm-4.7-flash', 'GLM-4.7 Flash', 128000),
      imageModel('cogview-4', 'CogView-4', false),
      embedModel('embedding-3', 'GLM Embedding 3', 2048),
    ],
  },

  {
    id: 'dashscope',
    label: '阿里百炼 (Dashscope)',
    tagline: '通义千问 · 通义万相 · CosyVoice v2 · 全家桶',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    region: 'china',
    brandColor: '#615ced',
    authHint: 'https://bailian.console.aliyun.com/?tab=model#/api-key · 格式 sk-...',
    docsUrl: 'https://help.aliyun.com/zh/dashscope',
    capabilities: [
      cap('chat', 'qwen', '/chat/completions'),
      cap('image', 'qwen-images', '/services/aigc/text2image/image-synthesis'),
      cap('tts', 'dashscope-tts', '/services/audio/tts'),
    ],
    commonModels: [
      chatModel('qwen4-max', 'Qwen4 Max', 1000000),
      chatModel('qwen4-35b-a3b', 'Qwen4 35B A3B', 1000000),
      chatModel('qwen3.8-max', 'Qwen 3.8 Max', 1000000),
      chatModel('qwen3.8-flash', 'Qwen 3.8 Flash', 1000000),
      chatModel('qwen3.7-max', 'Qwen 3.7 Max', 1000000),
      chatModel('qwen3-max', 'Qwen3 Max', 128000),
      chatModel('qwen3-plus', 'Qwen3 Plus', 128000),
      chatModel('qwen3-coder-plus', 'Qwen3 Coder Plus', 128000),
      chatModel('qwen3-vl-plus', 'Qwen3 VL Plus', 128000),
      imageModel('wanx2.1-t2i-turbo', 'Wanxiang 2.1 Turbo', false),
      imageModel('wanx2.1-t2i-plus', 'Wanxiang 2.1 Plus', false),
      ttsModel('cosyvoice-v2', 'CosyVoice v2'),
    ],
  },

  {
    id: 'hunyuan',
    label: '腾讯混元',
    tagline: '混元 Hy4.1 Flash / Hy4 · 1M 上下文 · 视觉 + Computer Use',
    baseUrl: 'https://api.hunyuan.cloud.tencent.com/v1',
    region: 'china',
    brandColor: '#0052D9',
    authHint: 'https://console.cloud.tencent.com/hunyuan/api-key · 格式 API Key',
    docsUrl: 'https://cloud.tencent.com/document/product/1729',
    capabilities: [
      cap('chat', 'hunyuan'),
    ],
    commonModels: [
      chatModel('hy4.1-flash', '混元 Hy4.1 Flash', 1048576),
      chatModel('hunyuan-hy4', '混元 Hy4', 960000),
    ],
  },

  {
    id: 'minimax',
    label: 'MiniMax',
    tagline: 'MiniMax M4 · M3.1 Flash · 语音克隆 · 视频生成',
    /* 12-11: api.minimax.chat 是老域名, 官方文档现在写 api.minimaxi.com (国际 api.minimax.io) */
    baseUrl: 'https://api.minimaxi.com/v1',
    region: 'china',
    brandColor: '#f8b333',
    authHint: 'https://platform.minimaxi.com/user-center/basic-information/interface-key · 格式 JWT',
    docsUrl: 'https://platform.minimaxi.com/document',
    capabilities: [
      cap('chat', 'minimax'),
      cap('tts', 'minimax-tts'),
      cap('video', 'minimax-video'),
    ],
    commonModels: [
      chatModel('MiniMax-M4', 'MiniMax M4', 1000000),
      chatModel('MiniMax-M3.1-Flash', 'MiniMax M3.1 Flash', 1000000),
      chatModel('MiniMax-M3', 'MiniMax M3', 1000000),
      chatModel('MiniMax-M2.7', 'MiniMax M2.7', 204800),
      chatModel('abab7-preview', 'abab7 Preview', 245000),
      chatModel('abab6.5s-chat', 'abab 6.5s', 245000),
      ttsModel('speech-01-turbo', 'Speech-01 Turbo'),
      ttsModel('speech-01-hd', 'Speech-01 HD'),
    ],
  },

  {
    id: 'opencode',
    label: 'opencode Zen',
    tagline: '一个 key 通 deepseek · glm · kimi · qwen · minimax 等多家模型',
    baseUrl: 'https://opencode.ai/zen/go/v1',
    region: 'global',
    /* 取自 apple-touch-icon 的底色 —— 不是从截图里那颗橙星猜的 (那颗其实是
     * anthropic 的图标, 正是这一轮修掉的"协议猜品牌"bug 的产物)。 */
    brandColor: '#141414',
    authHint: 'https://opencode.ai/auth · 格式 sk-...',
    docsUrl: 'https://opencode.ai/docs',
    capabilities: [cap('chat', 'openai')],
    commonModels: [
      chatModel('deepseek-v4-pro', 'DeepSeek V4 Pro'),
      chatModel('deepseek-v4-flash', 'DeepSeek V4 Flash'),
      chatModel('deepseek-v4-flash-vision-exp', 'DeepSeek V4 Flash Vision'),
      chatModel('glm-5.3', 'GLM-5.3'),
      chatModel('glm-5.3-flash', 'GLM-5.3 Flash'),
      chatModel('glm-5.2', 'GLM-5.2'),
      chatModel('kimi-k3', 'Kimi K3'),
      chatModel('kimi-k2.7-code', 'Kimi K2.7 Code'),
      chatModel('qwen3.8-max', 'Qwen 3.8 Max'),
      chatModel('qwen3.8-flash', 'Qwen 3.8 Flash'),
      chatModel('qwen3.7-max', 'Qwen 3.7 Max'),
      chatModel('minimax-m3', 'MiniMax M3'),
      chatModel('hy4-preview', '混元 HY4 Preview'),
      chatModel('mimo-v2.5', 'MiMo v2.5'),
      chatModel('mimo-v2.5-pro', 'MiMo v2.5 Pro'),
      chatModel('longcat-2.0', 'LongCat 2.0'),
      chatModel('omen-alpha', 'Omen Alpha'),
    ],
  },

  {
    id: 'bailian-token-plan',
    label: '百炼 Token Plan',
    tagline: '阿里云订阅套餐 · Qwen 3.8 / Qwen4 · Key 以 sk-sp- 开头',
    baseUrl: 'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1',
    region: 'china',
    plan: true,
    logoId: 'dashscope',
    brandColor: '#615ced',
    authHint: 'https://bailian.console.aliyun.com/?tab=model#/efm/token_plan · 格式 sk-sp-...',
    docsUrl: 'https://help.aliyun.com/zh/model-studio/token-plan-personal-overview',
    capabilities: [cap('chat', 'qwen')],
    commonModels: [
      chatModel('qwen3.8-max', 'Qwen 3.8 Max', 1000000),
      chatModel('qwen4-max', 'Qwen4 Max', 1000000),
      chatModel('qwen3.8-flash', 'Qwen 3.8 Flash', 1000000),
    ],
  },
  {
    id: 'bailian-coding-plan',
    label: '百炼 Coding Plan',
    tagline: '阿里云编程套餐 · Key 以 sk-sp- 开头',
    baseUrl: 'https://coding.dashscope.aliyuncs.com/v1',
    region: 'china',
    plan: true,
    logoId: 'dashscope',
    brandColor: '#615ced',
    authHint: 'https://bailian.console.aliyun.com/?tab=model#/efm/coding_plan · 格式 sk-sp-...',
    docsUrl: 'https://help.aliyun.com/zh/model-studio/coding-plan',
    capabilities: [cap('chat', 'qwen')],
    commonModels: [
      chatModel('qwen3.7-plus', 'Qwen 3.7 Plus', 1000000),
      chatModel('qwen3.8-max', 'Qwen 3.8 Max', 1000000),
    ],
  },
  {
    id: 'glm-coding-plan',
    label: '智谱 GLM Coding Plan',
    tagline: 'GLM-5.4 编程套餐 · 地址是 /api/coding/paas/v4',
    baseUrl: 'https://open.bigmodel.cn/api/coding/paas/v4',
    region: 'china',
    plan: true,
    logoId: 'glm',
    brandColor: '#3859ff',
    authHint: 'https://bigmodel.cn/usercenter/apikeys · 格式 xxxxx.xxxxx',
    docsUrl: 'https://docs.bigmodel.cn/cn/coding-plan/quick-start',
    capabilities: [cap('chat', 'glm')],
    commonModels: [
      chatModel('glm-5.4', 'GLM-5.4', 1000000),
      chatModel('glm-5.3', 'GLM-5.3', 1000000),
      chatModel('glm-5.3-flash', 'GLM-5.3 Flash', 1000000),
    ],
  },
  {
    id: 'kimi-code',
    label: 'Kimi Code',
    tagline: 'Kimi 会员编程套餐 · 专属 Key',
    baseUrl: 'https://api.kimi.com/coding/v1',
    region: 'china',
    plan: true,
    logoId: 'kimi',
    brandColor: '#2f7cf6',
    authHint: 'https://www.kimi.com/code · 专属 Key (不和开放平台 Key 通用)',
    docsUrl: 'https://www.kimi.com/code/docs/kimi-code/models.html',
    capabilities: [cap('chat', 'kimi')],
    commonModels: [
      chatModel('kimi-for-coding', 'Kimi for Coding', 1048576),
    ],
  },
  {
    id: 'ark-coding-plan',
    label: '方舟 Coding Plan',
    tagline: '火山方舟编程套餐 · GLM / Kimi / DeepSeek · 地址是 /api/coding/v3',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/coding/v3',
    region: 'china',
    plan: true,
    logoId: 'doubao',
    brandColor: '#0057ff',
    authHint: 'https://console.volcengine.com/ark/region:ark+cn-beijing/apiKey · 格式 UUID',
    docsUrl: 'https://www.volcengine.com/docs/82379',
    capabilities: [cap('chat', 'doubao')],
    commonModels: [
      /* 方舟要求模型名全小写 (GLM-5.4 会报不存在) */
      chatModel('glm-5.4', 'GLM-5.4', 1000000),
      chatModel('kimi-k3.2-flash', 'Kimi K3.2 Flash', 1048576),
      chatModel('kimi-k3.1-pro', 'Kimi K3.1 Pro', 1048576),
      chatModel('deepseek-v4.1-flash', 'DeepSeek V4.1 Flash', 1000000),
    ],
  },
  {
    id: 'ark-agent-plan',
    label: '方舟 Agent Plan',
    tagline: '火山方舟 Agent 套餐 · 地址是 /api/plan/v3',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/plan/v3',
    region: 'china',
    plan: true,
    logoId: 'doubao',
    brandColor: '#0057ff',
    authHint: 'https://console.volcengine.com/ark/region:ark+cn-beijing/apiKey · 格式 UUID',
    docsUrl: 'https://www.volcengine.com/docs/82379',
    capabilities: [cap('chat', 'doubao')],
    commonModels: [
      chatModel('glm-5.4', 'GLM-5.4', 1000000),
      chatModel('kimi-k3.2-flash', 'Kimi K3.2 Flash', 1048576),
      chatModel('kimi-k3.1-pro', 'Kimi K3.1 Pro', 1048576),
      chatModel('deepseek-v4.1-flash', 'DeepSeek V4.1 Flash', 1000000),
    ],
  },
  {
    id: 'minimax-token-plan',
    label: 'MiniMax Token Plan',
    tagline: 'MiniMax 订阅套餐 · M4 / M3.1 Flash · Key 以 sk-cp- 开头',
    baseUrl: 'https://api.minimax.cn/v1',
    region: 'china',
    plan: true,
    logoId: 'minimax',
    brandColor: '#f8b333',
    authHint: 'https://platform.minimaxi.com/user-center/payment/token-plan · 格式 sk-cp-...',
    docsUrl: 'https://platform.minimaxi.com/docs/token-plan/quickstart',
    capabilities: [cap('chat', 'minimax')],
    commonModels: [
      chatModel('MiniMax-M4', 'MiniMax M4', 1000000),
      chatModel('MiniMax-M3.1-Flash', 'MiniMax M3.1 Flash', 1000000),
      chatModel('MiniMax-M3', 'MiniMax M3', 1000000),
    ],
  },
  {
    id: 'tencent-coding-plan',
    label: '腾讯云 Coding Plan',
    tagline: '腾讯云编程套餐 · Key 以 sk-sp- 开头',
    baseUrl: 'https://api.lkeap.cloud.tencent.com/coding/v3',
    region: 'china',
    plan: true,
    logoId: 'hunyuan',
    brandColor: '#0052D9',
    authHint: 'https://console.cloud.tencent.com/tokenhub · 格式 sk-sp-...',
    docsUrl: 'https://cloud.tencent.com/document/product/1823/130092',
    capabilities: [cap('chat', 'openai')],
    commonModels: [
      chatModel('tc-code-latest', '自动 (tc-code-latest)'),
      chatModel('hy3', '混元 HY3'),
    ],
  },
  {
    id: 'tencent-token-plan',
    label: '腾讯云 Token Plan',
    tagline: '腾讯云订阅套餐 · 通用 / 混元两档共用一把 Key',
    baseUrl: 'https://api.lkeap.cloud.tencent.com/plan/v3',
    region: 'china',
    plan: true,
    logoId: 'hunyuan',
    brandColor: '#0052D9',
    authHint: 'https://console.cloud.tencent.com/tokenhub · 专属 Key (通用 / 混元两档共用)',
    docsUrl: 'https://cloud.tencent.com/document/product/1823/130060',
    capabilities: [cap('chat', 'openai')],
    commonModels: [
      chatModel('tc-code-latest', '自动 (tc-code-latest)'),
      chatModel('hy3', '混元 HY3'),
    ],
  },
  {
    id: 'qianfan-coding-plan',
    label: '千帆 Coding Plan',
    tagline: '百度千帆编程套餐 · 专属 Key',
    baseUrl: 'https://qianfan.baidubce.com/v2/coding',
    region: 'china',
    plan: true,
    logoId: 'baidu',
    brandColor: '#2468F2',
    authHint: 'https://console.bce.baidu.com/qianfan/codingplan · 专属 Key',
    docsUrl: 'https://cloud.baidu.com/doc/qianfan/s/imlg0beiu',
    capabilities: [cap('chat', 'openai')],
    commonModels: [
      chatModel('qianfan-code-latest', '自动 (qianfan-code-latest)'),
    ],
  },
  {
    id: 'zai-coding-plan',
    label: 'Z.ai GLM Coding Plan',
    tagline: '智谱国际站编程套餐 · api.z.ai',
    baseUrl: 'https://api.z.ai/api/coding/paas/v4',
    region: 'global',
    plan: true,
    logoId: 'glm',
    brandColor: '#3859ff',
    authHint: 'https://z.ai/manage-apikey/apikey-list · 格式 xxxxx.xxxxx',
    docsUrl: 'https://docs.z.ai/devpack/overview',
    capabilities: [cap('chat', 'glm')],
    commonModels: [
      chatModel('glm-5.4', 'GLM-5.4', 1000000),
      chatModel('glm-5.3', 'GLM-5.3', 1000000),
    ],
  },
  {
    id: 'minimax-m-plan',
    label: 'MiniMax M Plan',
    tagline: 'MiniMax 国际站订阅套餐 · M4 / M3.1 Flash · api.minimax.io',
    baseUrl: 'https://api.minimax.io/v1',
    region: 'global',
    plan: true,
    logoId: 'minimax',
    brandColor: '#f8b333',
    authHint: 'https://platform.minimax.io · 格式 sk-cp-...',
    docsUrl: 'https://platform.minimax.io/docs/m-plan/other-tools',
    capabilities: [cap('chat', 'minimax')],
    commonModels: [
      chatModel('MiniMax-M4', 'MiniMax M4', 1000000),
      chatModel('MiniMax-M3.1-Flash', 'MiniMax M3.1 Flash', 1000000),
      chatModel('MiniMax-M3', 'MiniMax M3', 1000000),
    ],
  },
  {
    id: 'mimo-token-plan',
    label: 'MiMo Token Plan',
    tagline: '小米 MiMo 订阅套餐 · Key 以 tp- 开头',
    baseUrl: 'https://token-plan-cn.xiaomimimo.com/v1',
    region: 'china',
    plan: true,
    logoId: 'mimo',
    brandColor: '#FF6900',
    authHint: 'https://platform.xiaomimimo.com · 格式 tp-...',
    docsUrl: 'https://mimo.mi.com/docs/zh-CN/tokenplan/Token%20Plan/subscription',
    capabilities: [cap('chat', 'openai')],
    commonModels: [
      chatModel('mimo-v2.6-pro', 'MiMo v2.6 Pro', 1048576),
      chatModel('mimo-v2.6-flash', 'MiMo v2.6 Flash', 1048576),
    ],
  },

  // ---------- Local LLM (免 API Key, 本机 / 局域网 OpenAI 兼容端点) ----------
  {
    id: 'ollama',
    label: 'Ollama (本地)',
    tagline: '本机模型运行器 · 默认 11434 端口 · 无需 API Key',
    baseUrl: 'http://127.0.0.1:11434/v1',
    region: 'local',
    optionalApiKey: true,
    brandColor: '#111827',
    authHint: '本地运行免 Key (留空即可)',
    docsUrl: 'https://ollama.com',
    capabilities: [cap('chat', 'openai'), cap('embedding', 'openai')],
    commonModels: [
      chatModel('qwen3:32b', 'Qwen3 32B', 131072),
      chatModel('deepseek-r1:32b', 'DeepSeek R1 32B', 131072),
      chatModel('qwen2.5-coder:32b', 'Qwen2.5 Coder 32B', 131072),
    ],
  },
  {
    id: 'lmstudio',
    label: 'LM Studio (本地)',
    tagline: '桌面本地模型服务 · 默认 1234 端口 · 无需 API Key',
    baseUrl: 'http://127.0.0.1:1234/v1',
    region: 'local',
    optionalApiKey: true,
    brandColor: '#4F46E5',
    authHint: '本地运行免 Key (留空即可)',
    docsUrl: 'https://lmstudio.ai/docs/app/api',
    capabilities: [cap('chat', 'openai'), cap('embedding', 'openai')],
    commonModels: [
      chatModel('local-model', '当前加载模型', 131072),
    ],
  },
  {
    id: 'vllm',
    label: 'vLLM (本地 / 内网)',
    tagline: '高性能自托管推理服务 · 默认 8000 端口 · 可选 API Key',
    baseUrl: 'http://127.0.0.1:8000/v1',
    region: 'local',
    optionalApiKey: true,
    brandColor: '#0EA5E9',
    authHint: '未配 --api-key 时留空即可',
    docsUrl: 'https://docs.vllm.ai/en/latest/serving/openai_compatible_server.html',
    capabilities: [cap('chat', 'openai')],
    commonModels: [
      chatModel('default', '服务端默认模型', 131072),
    ],
  },
  {
    id: 'llamacpp',
    label: 'llama.cpp Server (本地)',
    tagline: '轻量 GGUF 本地服务 · 默认 8080 端口 · 无需 API Key',
    baseUrl: 'http://127.0.0.1:8080/v1',
    region: 'local',
    optionalApiKey: true,
    brandColor: '#16A34A',
    authHint: '本地运行免 Key (留空即可)',
    docsUrl: 'https://github.com/ggml-org/llama.cpp/tree/master/tools/server',
    capabilities: [cap('chat', 'openai')],
    commonModels: [
      chatModel('local-model', '当前加载模型', 131072),
    ],
  },
];

// ============================================================================
// Helpers
// ============================================================================

export const LOCAL_NO_KEY_PLACEHOLDER = 'local-no-key';

/** 判断是否为本机/局域网端点（Ollama / LM Studio / vLLM / llama.cpp 等允许免 API Key） */
export function isLocalProviderUrl(url?: string | null): boolean {
  if (!url || !url.trim()) return false;
  try {
    const raw = /^https?:\/\//i.test(url.trim()) ? url.trim() : `http://${url.trim()}`;
    const host = new URL(raw).hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '0.0.0.0' || host.endsWith('.local')) {
      return true;
    }
    if (/^10\.\d+\.\d+\.\d+$/.test(host) || /^192\.168\.\d+\.\d+$/.test(host)) return true;
    const m172 = /^172\.(\d+)\.\d+\.\d+$/.exec(host);
    if (m172 && Number(m172[1]) >= 16 && Number(m172[1]) <= 31) return true;
    return false;
  } catch {
    return false;
  }
}

export function getPresetById(id: string): ProviderPreset | undefined {
  return PROVIDER_PRESETS.find(p => p.id === id);
}

export function getPresetsByRegion(region: 'global' | 'china' | 'local'): ProviderPreset[] {
  return PROVIDER_PRESETS.filter(p => p.region === region);
}

/** 建议 preset 排序 (推荐 provider 靠前). UI 卡片列表用. */
export const RECOMMENDED_PRESET_ORDER: string[] = [
  'openrouter', /* 一个 key 通吃, 推荐首选 */
  'opencode',   /* 同为聚合网关, 紧随其后 */
  'openai',
  'anthropic',
  'gemini',
  'grok',
  'doubao',
  'deepseek',
  'glm',
  'kimi',
  'dashscope',
  'mistral',
  'groq',
  'together',
  'minimax',
];

export function getPresetsInRecommendedOrder(): ProviderPreset[] {
  const byId = new Map(PROVIDER_PRESETS.map(p => [p.id, p]));
  const seen = new Set<string>();
  const out: ProviderPreset[] = [];
  for (const id of RECOMMENDED_PRESET_ORDER) {
    const p = byId.get(id);
    if (p) { out.push(p); seen.add(id); }
  }
  for (const p of PROVIDER_PRESETS) {
    if (!seen.has(p.id)) out.push(p);
  }
  return out;
}
