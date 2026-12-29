import React, { useState, useEffect, useRef } from 'react';
import { useSettingsContext } from '../SettingsContext';
import { useI18n } from '../../../hooks/useI18n';
import { CustomSelect } from '../../../components/CustomSelect';
import {
  PageTitle,
  Section,
  SectionTitle,
  SettingsCard,
  SettingsRow,
  NeoxInput,
} from '../../../components/settings-base';
import { ProviderPresetGallery, presetToLegacyForm, type PresetPickExtras } from './ProviderPresetGallery';
import { ProviderBrandLogo } from './ProviderBrandLogo';
import { ProviderScanImport } from './ProviderScanImport';
import { httpStatusHint } from '../utils/httpStatusHint.js';
import { findApiDocs } from '../utils/apiDocsLinks.js';
import { cleanPastedSecret, parseAuthHint } from '../utils/detectApiKey';
import { PROVIDER_PRESETS as KERNEL_PRESETS, isLocalProviderUrl, LOCAL_NO_KEY_PLACEHOLDER, type ProviderPreset } from '@mevrel/kernel/models/providerPresets.js';
import { getByokHiddenModels, setByokModelShown, useByokPickerPrefsVersion } from '../../../state/byokPickerPrefs';
import { ProviderTestPopover } from './ProviderChatProbe';
import { providerNameFromUrl } from './providerNameFromUrl';
import { friendlyKeyError } from './providerKeyErrors';
import { detectEndpoint, protocolForFormat, formatOfProtocol, planKeyMismatch, siblingEndpoint, type WireFormat } from '../utils/endpointDetect';

const PROTOCOL_OPTIONS = [
  { value: 'openai', label: 'OpenAI' },
  { value: 'openai-responses', label: 'OpenAI Responses' },
  { value: 'anthropic', label: 'Anthropic' },
  { value: 'kimi', label: 'Kimi (Moonshot)' },
  { value: 'deepseek', label: 'DeepSeek' },
  { value: 'qwen', label: 'Qwen (阿里云百炼)' },
  { value: 'minimax', label: 'MiniMax' },
  { value: 'doubao', label: '豆包 (Doubao)' },
  { value: 'gemini', label: 'Google Gemini' },
  { value: 'glm', label: 'GLM (智谱 AI)' },
];

const ACCESS_FIELD_W = 360;

const FIELD_TEXT_INSET = 12;

/* 官方 Base URL 本来就不带 /v1 这类版本段的厂商 —— 对它们报 "缺 /v1" 是误报。
 * DeepSeek 官方就是 https://api.deepseek.com + /chat/completions。 */
const VERSIONLESS_HOSTS = ['api.deepseek.com'];

const CHANNEL_PROTOCOL_OPTIONS = [
  { value: 'anthropic', label: 'Anthropic (对话)' },
  { value: 'openai', label: 'OpenAI 兼容 (对话)' },
  { value: 'openai-responses', label: 'OpenAI Responses (对话)' },
  { value: 'gemini', label: 'Gemini (对话)' },
  { value: 'openai-images', label: 'OpenAI Images (图像)' },
  { value: 'openrouter-images', label: 'OpenRouter Images (图像)' },
  { value: 'doubao-images', label: '豆包 Seedream (图像)' },
  { value: 'glm-images', label: '智谱 CogView (图像)' },
  { value: 'grok-images', label: 'Grok Image (图像)' },
  { value: 'gemini-images', label: 'Gemini Image (图像)' },
  { value: 'openai-tts', label: 'OpenAI TTS (语音)' },
  { value: 'openai-stt', label: 'OpenAI STT (转写)' },
];

/* 协议下拉的英文界面: 表里写的是中文括注 (对话 / 图像 …) */
function protocolLabelEn(label: string): string {
  const words: Record<string, string> = { 兼容: 'compatible', 对话: 'chat', 图像: 'image', 语音: 'speech', 转写: 'transcription', 豆包: 'Doubao', 智谱: 'Zhipu', 已有配置: 'existing' };
  return label.replace(/豆包|智谱|兼容|对话|图像|语音|转写|已有配置/g, (w) => words[w] ?? w);
}

/* 从协议推模态, 给渠道行显个小徽标 (对话/图像/语音…)。 */
function modalityBadge(protocol: string, zh: boolean): string {
  const p = (protocol || '').toLowerCase();
  if (p.includes('image')) return zh ? '图像' : 'image';
  if (p.includes('tts') || p.includes('speech')) return zh ? '语音' : 'tts';
  if (p.includes('stt') || p.includes('transcri')) return zh ? '转写' : 'stt';
  if (p.includes('embedding')) return zh ? '向量' : 'embed';
  return zh ? '对话' : 'chat';
}

interface LegacyPreset {
  id: string;
  label: string;
  protocol: string;
  baseUrl: string;
  urlSuffix: string;
  defaultModel: string;
  keyUrl?: string;
}
const PROVIDER_PRESETS: LegacyPreset[] = [
  {
    id: 'deepseek', label: 'DeepSeek 深度求索', protocol: 'deepseek',
    baseUrl: 'https://api.deepseek.com', urlSuffix: '/chat/completions',
    defaultModel: 'deepseek-flash',
    keyUrl: 'https://platform.deepseek.com/api_keys',
  },
  {
    id: 'qwen', label: '通义千问 Qwen', protocol: 'qwen',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', urlSuffix: '/chat/completions',
    defaultModel: 'qwen3.7-plus',
    keyUrl: 'https://bailian.console.aliyun.com/?apiKey=1',
  },
  {
    id: 'doubao', label: '豆包 Doubao', protocol: 'doubao',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', urlSuffix: '/chat/completions',
    defaultModel: 'doubao-seed-1-6-251015',
    keyUrl: 'https://console.volcengine.com/ark',
  },
  {
    id: 'kimi', label: 'Kimi 月之暗面', protocol: 'kimi',
    baseUrl: 'https://api.moonshot.cn/v1', urlSuffix: '/chat/completions',
    defaultModel: 'kimi-k2.6',
    keyUrl: 'https://platform.moonshot.cn/console/api-keys',
  },
  {
    id: 'glm', label: '智谱 GLM', protocol: 'glm',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4', urlSuffix: '/chat/completions',
    defaultModel: 'glm-5.1',
    keyUrl: 'https://open.bigmodel.cn/usercenter/apikeys',
  },
  {
    id: 'minimax', label: 'MiniMax', protocol: 'minimax',
    baseUrl: 'https://api.minimax.chat/v1', urlSuffix: '/chat/completions',
    defaultModel: 'MiniMax-M3',
    keyUrl: 'https://platform.minimaxi.com/',
  },
  {
    id: 'siliconflow', label: '硅基流动 SiliconFlow', protocol: 'openai',
    baseUrl: 'https://api.siliconflow.cn/v1', urlSuffix: '/chat/completions',
    defaultModel: 'deepseek-ai/DeepSeek-V3',
    keyUrl: 'https://cloud.siliconflow.cn/account/ak',
  },
  {
    id: 'modelscope', label: '魔搭 ModelScope', protocol: 'openai',
    baseUrl: 'https://api-inference.modelscope.cn/v1', urlSuffix: '/chat/completions',
    defaultModel: 'Qwen/Qwen3-235B-A22B-Instruct-2507',
    keyUrl: 'https://modelscope.cn/my/myaccesstoken',
  },
  {
    id: 'baidu-qianfan', label: '百度千帆 Qianfan', protocol: 'openai',
    baseUrl: 'https://qianfan.baidubce.com/v2', urlSuffix: '/chat/completions',
    defaultModel: 'ernie-4.5-turbo-128k',
    keyUrl: 'https://console.bce.baidu.com/iam/#/iam/apikey/list',
  },
  {
    id: 'tencent-hunyuan', label: '腾讯混元 Hunyuan', protocol: 'openai',
    baseUrl: 'https://api.hunyuan.cloud.tencent.com/v1', urlSuffix: '/chat/completions',
    defaultModel: 'hunyuan-turbos-latest',
    keyUrl: 'https://console.cloud.tencent.com/hunyuan/api-key',
  },
  {
    id: '302ai', label: '302.AI (聚合)', protocol: 'openai',
    baseUrl: 'https://api.302.ai/v1', urlSuffix: '/chat/completions',
    defaultModel: 'gpt-4o-mini',
    keyUrl: 'https://302.ai/apis/list',
  },
  {
    /* Azure OpenAI · 2025+ v1 endpoint 走标准 OpenAI 协议 (Bearer auth + 标准 model name),
     * 不再需要 deployment name in URL / api-version query. 用户把 <resource> 替换成自己的
     * Azure 资源名即可 (可在 Azure Portal → OpenAI resource → Endpoint 拿到). */
    id: 'azure-openai', label: 'Azure OpenAI', protocol: 'openai',
    baseUrl: 'https://YOUR-RESOURCE.openai.azure.com/openai/v1', urlSuffix: '/chat/completions',
    defaultModel: 'gpt-4o-mini',
    keyUrl: 'https://portal.azure.com/#browse/Microsoft.CognitiveServicesOpenAI%2Faccounts',
  },
  {
    id: 'openrouter', label: 'OpenRouter (聚合)', protocol: 'openai',
    baseUrl: 'https://openrouter.ai/api', urlSuffix: '/v1/chat/completions',
    defaultModel: 'openai/gpt-4o-mini',
    keyUrl: 'https://openrouter.ai/keys',
  },
  {
    id: 'groq', label: 'Groq', protocol: 'openai',
    baseUrl: 'https://api.groq.com/openai', urlSuffix: '/v1/chat/completions',
    defaultModel: 'llama-3.3-70b-versatile',
    keyUrl: 'https://console.groq.com/keys',
  },
  {
    id: 'xai', label: 'xAI (Grok)', protocol: 'openai',
    baseUrl: 'https://api.x.ai', urlSuffix: '/v1/chat/completions',
    defaultModel: 'grok-2-latest',
    keyUrl: 'https://console.x.ai/',
  },
  {
    id: 'mistral', label: 'Mistral', protocol: 'openai',
    baseUrl: 'https://api.mistral.ai', urlSuffix: '/v1/chat/completions',
    defaultModel: 'mistral-small-latest',
    keyUrl: 'https://console.mistral.ai/api-keys/',
  },
  {
    id: 'together', label: 'Together.ai', protocol: 'openai',
    baseUrl: 'https://api.together.xyz', urlSuffix: '/v1/chat/completions',
    defaultModel: 'meta-llama/Llama-3.3-70B-Instruct-Turbo',
    keyUrl: 'https://api.together.xyz/settings/api-keys',
  },
  {
    id: 'perplexity', label: 'Perplexity', protocol: 'openai',
    baseUrl: 'https://api.perplexity.ai', urlSuffix: '/chat/completions',
    defaultModel: 'sonar',
    keyUrl: 'https://www.perplexity.ai/settings/api',
  },
];
const PRESET_OPTIONS = [
  { value: '', label: '— 自定义 (Custom) —' },
  ...PROVIDER_PRESETS.map(p => ({ value: p.id, label: p.label })),
];

const curProtocolForVerify = (tabs: Array<{ protocol?: string }>, i: number): string => tabs[i]?.protocol || 'openai';

/* 接口格式: 三个主格式平铺 + 「更多」(Gemini / 图像 / 语音)。
 * 当前协议在「更多」里时, 那一格显示它的名字并亮起。 */
const FormatPicker: React.FC<{
  protocol: string;
  zh: boolean;
  onPick: (formatOrProtocol: string) => void;
  more: Array<{ value: string; label: string }>;
}> = ({ protocol, zh, onPick, more }) => {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const cur = formatOfProtocol(protocol);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => { if (!wrapRef.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); setOpen(false); } };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    return () => { document.removeEventListener('pointerdown', onDown, true); document.removeEventListener('keydown', onKey, true); };
  }, [open]);
  const main: Array<{ id: WireFormat; label: string }> = [
    { id: 'chat', label: 'OpenAI Chat' },
    { id: 'responses', label: 'OpenAI Responses' },
    { id: 'anthropic', label: 'Anthropic' },
  ];
  const moreActive = cur === 'more' || cur === 'gemini';
  const moreLabel = moreActive
    ? (more.find((o) => o.value === protocol)?.label ?? protocol).replace(/\s*[（(].*[)）]\s*$/, '')
    : (zh ? '更多' : 'More');
  return (
    <div className="apf-format" ref={wrapRef} role="radiogroup" aria-label={zh ? '接口格式' : 'API format'}>
      {main.map((m) => (
        <button key={m.id} type="button" role="radio" aria-checked={cur === m.id}
          className={`apf-format__opt${cur === m.id ? ' is-on' : ''}`} onClick={() => { setOpen(false); onPick(m.id); }}>
          {m.label}
        </button>
      ))}
      <button type="button" className={`apf-format__opt apf-format__more${moreActive ? ' is-on' : ''}`}
        aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {moreLabel}
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m6 9 6 6 6-6" /></svg>
      </button>
      {open && (
        <div className="apf-format__menu" role="menu">
          {more.map((o) => (
            <button key={o.value} type="button" role="menuitemradio" aria-checked={o.value === protocol}
              className={`apf-format__item${o.value === protocol ? ' is-on' : ''}`}
              onClick={() => { setOpen(false); onPick(o.value); }}>
              <span>{o.label.replace(/\s*[（(](.*)[)）]\s*$/, '')}</span>
              <em>{(/[（(](.*)[)）]\s*$/.exec(o.label) || [])[1] || ''}</em>
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

type TestState =
  | { status: 'idle' }
  | { status: 'testing' }
  | { status: 'ok'; latency: number; grade: string }
  | { status: 'error'; message: string };

export const ProviderEditForm: React.FC = () => {
  const {
    t,
    showAddForm, editingProvider,
    setShowAddForm, setEditingProvider, resetForm,
    formName, setFormName,
    formProtocol, setFormProtocol,
    formApiKey, setFormApiKey,
    formBaseUrl, setFormBaseUrl,
    formUrlSuffix, setFormUrlSuffix,
    formMaxTokens, setFormMaxTokens,
    formMaxInputTokens, setFormMaxInputTokens,
    formModels, setFormModels,
    handleAddProvider, handleUpdateProvider,
    getDefaultUrlSuffix,
    getDefaultBaseUrl,
    renderModelSelector,
    formShowInModelPicker, setFormShowInModelPicker,
    formClaudeCodeMode, setFormClaudeCodeMode,
    formPresetId, setFormPresetId,
    formImageEditFormat, setFormImageEditFormat,
    formTabs, setFormTabs,
    fetchRemoteModels, remoteModelOptions, remoteModelsLoading, remoteModelsError,
  } = useSettingsContext();
  const { language } = useI18n();
  const zh = language === 'zh';

  const mode: 'add' | 'edit' = editingProvider ? 'edit' : 'add';
  /* 逐模型「在模型选择器显示」: 存 byokPickerPrefs (localStorage), 点即生效, 只在编辑已有服务商时有 id 可挂 */
  const pickerTick = useByokPickerPrefsVersion();
  const pickerProviderId: string | undefined = mode === 'edit' ? editingProvider?.id : undefined;
  const pickerHidden = React.useMemo(
    () => (pickerProviderId ? getByokHiddenModels(pickerProviderId) : new Set<string>()),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pickerProviderId, pickerTick],
  );

  const presetId: string = formPresetId;
  const setPresetId = setFormPresetId;
  const [customMode, setCustomMode] = useState<boolean>(false);
  const [addPath, setAddPath] = useState<'apikey' | 'scan'>('apikey');
  const [testState, setTestState] = useState<TestState>({ status: 'idle' });
  /* 「测试连接」用哪个模型 —— 空 = 跟着模型列表第一个走。用户在按钮旁边能看见/改。 */
  const [testModel, setTestModel] = useState<string>('');
  const [probeOpen, setProbeOpen] = useState(false);

  const tabs = (formTabs as Array<{ protocol: string; apiKey: string; models?: string[]; baseUrl?: string; label?: string }>);
  const [activeTab, setActiveTab] = useState(0);
  const active = Math.min(activeTab, tabs.length - 1);
  const syncPrimaryMirror = (i: number, next: typeof tabs) => {
    /* formProtocol/formApiKey 始终镜像"当前正在看的 Tab" —— 端点预览 + Test 用它。 */
    const t = next[i] || next[0];
    if (t) { setFormProtocol(t.protocol as any); setFormApiKey(t.apiKey); }
  };
  const patchTab = (i: number, patch: Partial<typeof tabs[number]>) => {
    const next = tabs.map((t, j) => (j === i ? { ...t, ...patch } : t));
    setFormTabs(next);
    if (i === active) syncPrimaryMirror(i, next);
  };
  /* formModels (模型 section) 是"当前 Tab 的模型"的镜像。切 Tab 载入该 Tab 的模型; 编辑 formModels
   * 自动写回当前 Tab (下面 useEffect)。每 Tab 自己的 key 拉自己的模型, 不共用。 */
  const loadTabModels = (i: number, arr: typeof tabs) => setFormModels(arr[i]?.models || []);
  const addTab = () => {
    const next = [...tabs, { protocol: 'anthropic', apiKey: '', models: [], baseUrl: '' }];
    setFormTabs(next);
    setActiveTab(next.length - 1);
    setFormModels([]); // 新 Tab 模型列表为空 —— 等它自己的 key 去拉
    syncPrimaryMirror(next.length - 1, next);
  };
  const removeTab = (i: number) => {
    if (tabs.length <= 1) return;
    const next = tabs.filter((_, j) => j !== i);
    setFormTabs(next);
    const ni = Math.max(0, i - 1);
    setActiveTab(ni);
    loadTabModels(ni, next);
    syncPrimaryMirror(ni, next);
  };
  const switchTab = (i: number) => { setActiveTab(i); loadTabModels(i, tabs); syncPrimaryMirror(i, tabs); };

  /* 协议下拉的选项 = 精简后的列表 + (当前值若已被精简掉, 原样补回)。
   * 老配置存的是 'deepseek'/'qwen' 这类 OpenAI 兼容别名, 不能因为列表瘦身就显示成空白。 */
  const curProtocol = (tabs[active]?.protocol) || 'openai';
  const protocolOptions = CHANNEL_PROTOCOL_OPTIONS.some(o => o.value === curProtocol)
    ? CHANNEL_PROTOCOL_OPTIONS
    : [...CHANNEL_PROTOCOL_OPTIONS, { value: curProtocol, label: `${curProtocol}${zh ? ' (已有配置)' : ' (existing)'}` }];

  const [showAdvanced, setShowAdvanced] = useState(false);   // 「高级」折叠
  const kernelPreset = KERNEL_PRESETS.find((p) => p.id === presetId);
  const legacyPreset = PROVIDER_PRESETS.find((p) => p.id === presetId);
  const isOptionalKey = Boolean(kernelPreset?.optionalApiKey || isLocalProviderUrl(formBaseUrl));
  /* 极简添加: 选了官方有 Key 服务商时先亮出 Key 框; 本地/免 Key 服务商 (Ollama/LM Studio/vLLM/llama.cpp)
   * 绝不能进极简态, 否则地址、拉模型和添加按钮全被隐藏导致用户卡死。 */
  const [showMore, setShowMore] = useState(false);
  const simple = mode === 'add' && !!presetId && !customMode && !showMore && !isOptionalKey;

  /* 表单页按 Escape 返回列表，不连带关掉整个设置页（输入框为空或非输入焦点时生效） */
  useEffect(() => {
    const onEsc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing || e.keyCode === 229 || e.defaultPrevented) return;
      if (probeOpen) return;
      if (document.querySelector('[role="menu"], [role="listbox"], [role="dialog"]:not(.settings-overlay)')) return;
      const t = e.target as HTMLElement | null;
      const tag = t?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || t?.isContentEditable) return;
      e.preventDefault();
      e.stopPropagation();
      handleBack();
    };
    document.addEventListener('keydown', onEsc, true);
    return () => document.removeEventListener('keydown', onEsc, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [probeOpen, mode]);

  /* Tab 智能命名: 按协议格式清晰命名（不再显示两个「未命名」让人分不清谁是 OpenAI 谁是 Anthropic）；
   * 同协议重复时自动带序号。 */
  const protoBrand = (p?: string) => {
    const f = formatOfProtocol(p);
    if (f === 'chat') return 'OpenAI Chat';
    if (f === 'responses') return 'OpenAI Responses';
    if (f === 'anthropic') return 'Anthropic';
    return (CHANNEL_PROTOCOL_OPTIONS.find(o => o.value === p)?.label || p || '').replace(/\s*[（(].*[)）]\s*$/, '');
  };
  const tabLabel = (tb: { protocol: string; apiKey: string; models?: string[]; label?: string }, i: number): string => {
    if (tb.label) return tb.label;
    const base = protoBrand(tb.protocol) || modalityBadge(tb.protocol, zh);
    const sameIdx = tabs.slice(0, i).filter((x) => !x.label && (protoBrand(x.protocol) || modalityBadge(x.protocol, zh)) === base).length;
    return sameIdx > 0 ? `${base} ${sameIdx + 1}` : base;
  };

  /* 贴 baseUrl 自动识别 (12-11 重写, 规则见 utils/endpointDetect.ts):
   *   格式看路径 (/anthropic → Anthropic, /api/coding → 方舟 Anthropic 口 …), 厂商看 host (chat 下落到 deepseek / glm / qwen …)。
   *   套餐地址 (百炼 Token / Coding Plan、智谱 Coding Plan、方舟 Coding Plan、Kimi Code、MiMo Token Plan) 全认。
   *   粘的是完整请求地址 (…/chat/completions) 就去掉尾巴。认不出格式 → 不动用户的选择。 */
  const detectProtoFromBaseUrl = (url: string): string | undefined => {
    const g = detectEndpoint(url);
    return g.format ? protocolForFormat(g.format, url) : undefined;
  };
  const onBaseUrlChange = (val: string) => {
    const g = detectEndpoint(val);
    const base = g.baseUrl ?? val;
    setFormBaseUrl(base);
    if (!g.format) return;
    const cur = tabs[active]?.protocol;
    const curFmt = formatOfProtocol(cur);
    /* 图像 / 语音这类「更多」协议是用户刻意选的, 地址只是同一家的根, 别被 chat 覆盖 */
    if (curFmt === 'more' && g.format === 'chat') return;
    /* 仅从通用 /v1 路径猜出来的 chat 绝不覆盖用户已经选好的 Anthropic / OpenAI Responses */
    if (g.inferredFromGenericVersion && (curFmt === 'anthropic' || curFmt === 'responses')) return;
    const next = protocolForFormat(g.format, base);
    if (next !== cur) {
      patchTab(active, { protocol: next });
      setFormUrlSuffix(getDefaultUrlSuffix(next as any));
    }
  };
  /* 切格式: 同一家 / 同一套餐有对应口的 (百炼 Token Plan …/compatible-mode/v1 ↔ …/apps/anthropic),
   * 地址跟着换 —— 用户只管点 Anthropic, 不用知道 Anthropic 口的地址长什么样 */
  const pickFormat = (format: WireFormat | string) => {
    const isMain = (['chat', 'responses', 'anthropic', 'gemini'] as string[]).includes(format);
    const sib = isMain ? siblingEndpoint(formBaseUrl, format as WireFormat, presetId || undefined) : undefined;
    const base = sib ?? formBaseUrl;
    if (sib) setFormBaseUrl(sib);
    const next = isMain ? protocolForFormat(format as WireFormat, base) : format;
    patchTab(active, { protocol: next });
    setFormUrlSuffix(getDefaultUrlSuffix(next as any));
  };

  /* formModels 变化 → 写回当前 Tab.models (每 Tab 独立模型列表)。相等则不写, 防循环。 */
  useEffect(() => {
    const cur = tabs[active]?.models || [];
    if (JSON.stringify(cur) !== JSON.stringify(formModels)) {
      setFormTabs(tabs.map((t, j) => (j === active ? { ...t, models: formModels } : t)));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [formModels]);

  const rawActiveKey = (tabs[active]?.apiKey || '').trim();
  const activeKey = rawActiveKey === LOCAL_NO_KEY_PLACEHOLDER ? '' : rawActiveKey;
  const effectiveBaseUrl = (tabs[active]?.baseUrl?.trim() || formBaseUrl.trim());
  const [verifyFor, setVerifyFor] = useState<string>('');
  const autoPickedRef = useRef<string>('');
  const [autoPicked, setAutoPicked] = useState<string>('');
  const [showKey, setShowKey] = useState(false);
  const initialKeyRef = useRef(mode === 'edit' ? activeKey : '');
  useEffect(() => {
    if (mode === 'edit' && activeKey === initialKeyRef.current) return;
    if (activeKey.length < 12 || !effectiveBaseUrl) return;
    const sig = `${activeKey}|${effectiveBaseUrl}|${curProtocolForVerify(tabs, active)}`;
    const timer = setTimeout(() => {
      setVerifyFor(sig);
      void fetchRemoteModels({ silent: true, openDropdown: false });
    }, 600);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeKey, effectiveBaseUrl, tabs[active]?.protocol]);
  const verifySig = `${activeKey}|${effectiveBaseUrl}|${curProtocolForVerify(tabs, active)}`;
  const verifyCurrent = verifyFor !== '' && verifyFor === verifySig;
  const remoteList: string[] = Array.isArray(remoteModelOptions) ? remoteModelOptions : [];

  const verifyTestSigRef = useRef('');
  const [testSig, setTestSig] = useState('');
  useEffect(() => {
    if (!verifyCurrent || remoteModelsLoading) return;
    if (verifyTestSigRef.current === verifySig) return;
    if (mode === 'edit' && activeKey === initialKeyRef.current) return;
    const kp = KERNEL_PRESETS.find((p) => p.id === presetId);
    const presetChat = (kp?.commonModels || []).filter((m) => (m.modalities ?? ['chat']).includes('chat')).map((m) => m.name);
    let model: string | undefined = formModels[0];
    if (!model && remoteList.length > 0) {
      const lower = new Map(remoteList.map((m) => [m.toLowerCase(), m]));
      const preferred = presetChat.map((n) => lower.get(n.toLowerCase())).find(Boolean);
      const fallback = remoteList.find((m) => !/image|dall-?e|imagen|flux|tts|whisper|embed|rerank|audio|speech|moderation|sora|veo|video/i.test(m));
      model = preferred || fallback;
      if (model && mode === 'add' && autoPickedRef.current !== verifySig) {
        autoPickedRef.current = verifySig;
        setFormModels([model]);
        setAutoPicked(model);
      }
    }
    if (!model) model = presetChat[0];
    if (!model) return;
    verifyTestSigRef.current = verifySig;
    setTestSig(verifySig);
    void handleTest(model);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [verifyCurrent, remoteModelsLoading, remoteList.length]);

  const testForCurrent = verifyCurrent && testSig === verifySig;
  const editKeyUnchanged = mode === 'edit' && activeKey === initialKeyRef.current;
  const verifyState: 'idle' | 'busy' | 'ok' | 'err' = editKeyUnchanged
    ? 'idle'
    : !verifyCurrent
      ? (activeKey.length >= 12 && effectiveBaseUrl ? 'busy' : 'idle')
      : remoteModelsLoading ? 'busy'
        : testForCurrent
          ? (testState.status === 'testing' ? 'busy' : testState.status === 'ok' ? 'ok' : testState.status === 'error' ? 'err' : 'busy')
          : remoteModelsError ? 'err' : 'idle';
  const verifyError = testForCurrent && testState.status === 'error' ? testState.message : String(remoteModelsError || '');

  const auth = parseAuthHint(kernelPreset?.authHint);
  const rawKeyUrl = auth.keyUrl || legacyPreset?.keyUrl;
  /* 编辑模式下，如果用户把地址改成了第三方中转站，不再误导显示官方「获取 Key ↗」链接 */
  const keyUrl = (() => {
    if (!rawKeyUrl) return undefined;
    if (mode !== 'edit') return rawKeyUrl;
    const presetBase = kernelPreset?.baseUrl || legacyPreset?.baseUrl;
    if (!presetBase || !formBaseUrl.trim()) return rawKeyUrl;
    try {
      const a = new URL(presetBase).host.toLowerCase();
      const b = new URL(formBaseUrl.trim()).host.toLowerCase();
      return a === b || b.endsWith(`.${a}`) ? rawKeyUrl : undefined;
    } catch {
      return undefined;
    }
  })();

  const applyPick = (patch: { protocol?: string; baseUrl?: string; urlSuffix?: string; name?: string }, extras?: PresetPickExtras) => {
    const tab0 = { ...(tabs[0] || { protocol: 'openai', apiKey: '' }) };
    if (patch.protocol) tab0.protocol = patch.protocol;
    if (extras?.apiKey) tab0.apiKey = extras.apiKey;
    const next = [tab0, ...tabs.slice(1)];
    setFormTabs(next);
    setActiveTab(0);
    setFormProtocol(tab0.protocol as any);
    setFormApiKey(tab0.apiKey);
    const base = extras?.baseUrl || patch.baseUrl;
    if (base !== undefined) setFormBaseUrl(base);
    if (patch.urlSuffix !== undefined) setFormUrlSuffix(patch.urlSuffix);
    if (patch.name && !formName?.trim()) setFormName(patch.name);
    setTestState({ status: 'idle' });
    setAutoPicked('');
    autoPickedRef.current = '';
  };

  const handleBack = () => {
    if (mode === 'edit') setEditingProvider(null);
    else setShowAddForm(false);
    resetForm();
  };

  const handlePresetChange = (nextId: string) => {
    setPresetId(nextId);
    setTestState({ status: 'idle' });
    const preset = PROVIDER_PRESETS.find(p => p.id === nextId);
    if (!preset) return;
    setFormProtocol(preset.protocol as any);
    /* 关键: 预设协议要落到 Tab0 —— 保存用 formTabs[0], 不同步会把非 openai 预设存成 openai。 */
    setFormTabs((tabs as any[]).map((t: any, i: number) => (i === 0 ? { ...t, protocol: preset.protocol as any } : t)));
    setFormBaseUrl(preset.baseUrl);
    setFormUrlSuffix(preset.urlSuffix);
    if (!formName?.trim()) setFormName(preset.label);
  };

  /** overrideModel: Key 行自动验证时传入; 手动点「测试连接」不传。 */
  const handleTest = async (overrideModel?: string) => {
    setTestState({ status: 'testing' });
    /* 手动测的结果显示在按钮旁边; 自动验证的结果只显示在 Key 那一行, 不重复两处 */
    if (!overrideModel) setTestSig('manual');

    const preset = PROVIDER_PRESETS.find(p => p.id === presetId);
    const model: string = overrideModel
      || (formModels.includes(testModel) ? testModel : '')
      || (Array.isArray(formModels) && formModels[0])
      || preset?.defaultModel
      || 'gpt-4o-mini';
    const isLocalEndpoint = isLocalProviderUrl(effectiveBaseUrl) || Boolean(kernelPreset?.optionalApiKey);
    const apiKey: string = (formApiKey && formApiKey.trim())
      || (mode === 'edit' && editingProvider?.apiKey)
      || (isLocalEndpoint ? LOCAL_NO_KEY_PLACEHOLDER : '');

    if (!apiKey) {
      setTestState({ status: 'error', message: zh ? '请先填入 API Key' : 'Please enter API Key first' });
      return;
    }
    if (!effectiveBaseUrl) {
      setTestState({ status: 'error', message: zh ? '请先填入 Base URL' : 'Please enter Base URL first' });
      return;
    }

    try {
      const request = {
        providerId: editingProvider?.id ?? `test-${Date.now()}`,
        protocol: formProtocol,
        baseUrl: effectiveBaseUrl,
        urlSuffix: formUrlSuffix || getDefaultUrlSuffix(formProtocol),
        apiKey,
        model,
        disableCaching: true,
        /* 测试连通性必须走跟真实 chat 请求相同的 Claude Code 身份策略, 否则出现"测试通过
         *   但 chat 报 400"或反之 (陷阱 4). 只对 anthropic 生效, 其它 protocol 传 undefined. */
        claudeCodeMode: formProtocol === 'anthropic' ? formClaudeCodeMode : undefined,
      };
      const result = await (window as any).neox?.checkProviderHealth?.(request);
      if (!result) {
        setTestState({ status: 'error', message: zh ? '桌面 IPC 未就绪' : 'Desktop IPC not ready' });
        return;
      }
      if (result.status === 'offline' || result.status === 'error') {
        const hint = httpStatusHint(result.httpStatus, zh);
        const keyProblem = result.httpStatus === 401 || result.httpStatus === 403;
        setTestState({
          status: 'error',
          message: keyProblem && hint
            ? (result.errorMessage ? `${hint} · ${result.errorMessage}` : hint)
            : (result.errorMessage || hint || (zh ? '连接失败' : 'Connection failed')),
        });
      } else {
        setTestState({
          status: 'ok',
          latency: Number(result.latency ?? 0),
          grade: String(result.status),
        });
      }
    } catch (err: any) {
      setTestState({
        status: 'error',
        message: err?.message || (zh ? '未知错误' : 'Unknown error'),
      });
    }
  };

  const handleSave = mode === 'edit' ? handleUpdateProvider : handleAddProvider;

  /* Cmd/Ctrl+S 快捷保存（编辑/完整添加表单） */
  useEffect(() => {
    const canSave = (mode === 'edit' || Boolean(presetId) || customMode) && !simple;
    if (!canSave) return;
    const onSaveKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's' && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        void handleSave();
      }
    };
    window.addEventListener('keydown', onSaveKey);
    return () => window.removeEventListener('keydown', onSaveKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, presetId, customMode, simple, handleSave]);

  /* 从官网拿完 Key 回来 (窗口重新聚焦) → 剪贴板里像这家的 Key 就直接填上, 不用再粘 (12-03)。
   * 只在点过「获取 API Key」之后、Key 还空着时才读, 不平白翻用户剪贴板。 */
  const [wentForKey, setWentForKey] = useState(false);
  const [keyFromClipboard, setKeyFromClipboard] = useState(false);
  useEffect(() => {
    if (!wentForKey || mode !== 'add') return;
    const prefix = /^([A-Za-z][\w-]*?[-_])\.\.\./.exec(auth.format || '')?.[1];
    const onFocus = () => {
      if ((tabs[active]?.apiKey || '').trim()) return;
      void navigator.clipboard?.readText?.().then((raw) => {
        const k = cleanPastedSecret(raw || '') || '';
        if (k.length < 16 || /\s/.test(k) || /^https?:/i.test(k)) return;
        if (prefix && !k.startsWith(prefix)) return;
        patchTab(active, { apiKey: k });
        setKeyFromClipboard(true);
      }).catch(() => { /* 读不到剪贴板就让用户自己粘 */ });
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wentForKey, mode, active, auth.format]);

  /* 极简态不再在验证通过后直接强行退出 —— 露出明确的「保存并开始使用」与「展开选更多模型」，
   * 避免仅猜选 1 个模型就踢出页面导致用户还得重新进编辑页挑模型。 */

  const testStatusBadge = () => {
    if (testState.status === 'idle') return null;
    if (testState.status === 'testing') {
      return (
        <span className="apf-verify is-busy"><span className="apf-verify__dot" />{zh ? '测试中…' : 'Testing…'}</span>
      );
    }
    if (testState.status === 'ok') {
      const gradeLabel: Record<string, string> = zh
        ? { excellent: '连接正常', good: '连接正常', poor: '能连通, 偏慢' }
        : { excellent: 'Connected', good: 'Connected', poor: 'Connected, slow' };
      return (
        <span className="apf-test is-ok">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m5 12 5 5L20 7" /></svg>
          {gradeLabel[testState.grade] ?? testState.grade} · {testState.latency}ms
        </span>
      );
    }
    const docs = findApiDocs(formBaseUrl);
    return (
      <span className="apf-test is-err">
        {testState.message.length > 300 ? testState.message.slice(0, 300) + '…' : testState.message}
        {/* 测失败时最该看的就是厂商自己的文档 (地址/鉴权/模型名都在那儿)。命中已知厂商才显。 */}
        {docs && (
          <a href={docs.url} target="_blank" rel="noreferrer">
            {zh ? `查看 ${docs.vendor} 官方接口文档 ↗` : `Open ${docs.vendor} API docs ↗`}
          </a>
        )}
      </span>
    );
  };

  return (
    <div className="settings-content apiv2 apiv2-edit">
      {/* 顶部 PageTitle + 返回 */}
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 16, marginBottom: 16 }}>
        <PageTitle
          title={mode === 'edit'
            ? (t?.settings?.providers?.editProvider ?? (zh ? '编辑服务商' : 'Edit Provider'))
            : addPath === 'scan' && !presetId && !customMode
              ? (zh ? '从本机导入' : 'Import from this computer')
              : (t?.settings?.providers?.addProvider ?? (zh ? '添加服务商' : 'Add Provider'))}
          subtitle={mode === 'edit'
            ? (zh ? '修改 API Key / 模型 / 接入参数' : 'Update API key / models / connection params')
            : addPath === 'scan' && !presetId && !customMode
              ? (zh ? '读取 Codex / Claude Code / CC Switch 里已配置的服务商' : 'Import providers already set up in Codex / Claude Code / CC Switch')
              : (zh ? '填 API Key，或从本机已有的配置导入' : 'Paste an API key, or import from this computer')}
        />
        <button
          type="button"
          className="apb apb--plain"
          onClick={() => {
            if (mode === 'add' && addPath === 'scan' && !presetId && !customMode) setAddPath('apikey');
            else handleBack();
          }}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M15 18l-6-6 6-6" />
          </svg>
          {mode === 'add' && addPath === 'scan' && !presetId && !customMode
            ? (zh ? '返回选服务商' : 'Back to providers')
            : (zh ? '返回' : 'Back')}
        </button>
      </div>

      {/* 从本机导入 —— 独占一屏（右上角返回即可回到选服务商，不再叠两颗返回按钮） */}
      {mode === 'add' && addPath === 'scan' && !presetId && !customMode && (
        <Section>
          <ProviderScanImport zh={zh} variant="page" onImported={() => handleBack()} />
        </Section>
      )}

      {/* 选服务商 (顶上可以直接粘 key) */}
      {mode === 'add' && addPath === 'apikey' && !presetId && !customMode && (
        <Section>
          <ProviderPresetGallery
            selectedId={presetId}
            zh={zh}
            onImport={() => setAddPath('scan')}
            onPick={(preset: ProviderPreset, extras?: PresetPickExtras) => {
              setPresetId(preset.id);
              setCustomMode(false);
              const legacy = presetToLegacyForm(preset);
              /* 模型不预填 —— 见 handlePresetChange 里同日的注释; Key 填好后自动拉真实清单再挑。 */
              /* 粘的是这家的 Anthropic 口 (…/anthropic) 之类: 格式跟着地址走, 不用 preset 默认的 chat */
              const g = extras?.baseUrl ? detectEndpoint(extras.baseUrl) : undefined;
              const pasted = g?.format && g.format !== 'chat' ? protocolForFormat(g.format, extras!.baseUrl!) : undefined;
              const ex = extras?.baseUrl && g?.baseUrl ? { ...extras, baseUrl: g.baseUrl } : extras;
              applyPick({
                protocol: pasted ?? legacy.protocol,
                baseUrl: preset.baseUrl,
                urlSuffix: pasted ? getDefaultUrlSuffix(pasted as any) : legacy.urlSuffix,
                name: preset.label,
              }, ex);
            }}
            onCustom={(extras?: PresetPickExtras) => {
              setPresetId('');
              setCustomMode(true);
              const g = extras?.baseUrl ? detectEndpoint(extras.baseUrl) : undefined;
              const detected = extras?.baseUrl ? detectProtoFromBaseUrl(extras.baseUrl) : undefined;
              const ex = extras?.baseUrl && g?.baseUrl ? { ...extras, baseUrl: g.baseUrl } : extras;
              applyPick({ protocol: detected, urlSuffix: detected ? getDefaultUrlSuffix(detected as any) : undefined }, ex);
            }}
          />
        </Section>
      )}
      {/* Step 2: 显 "已选 preset · 更换" chip, 下方 form 才展开. */}
      {mode === 'add' && (presetId || customMode) && (
        <div className="apf-picked">
          {kernelPreset
            ? <ProviderBrandLogo presetId={kernelPreset.id} fallbackLabel={kernelPreset.label} brandColor={kernelPreset.brandColor} size={40} variant="tile" />
            : (
              <span className="provider-logo-tile" style={{ width: 40, height: 40, borderRadius: 10, color: 'var(--neox-fg-secondary)' }} aria-hidden>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M10 14a5 5 0 0 0 7 0l3-3a5 5 0 1 0-7-7l-1 1" /><path d="M14 10a5 5 0 0 0-7 0l-3 3a5 5 0 1 0 7 7l1-1" /></svg>
              </span>
            )}
          <div className="apf-picked__meta">
            <span className="apf-picked__name">{kernelPreset?.label || legacyPreset?.label || (zh ? '自定义服务商' : 'Custom provider')}</span>
            <span className="apf-picked__tag">
              {kernelPreset?.tagline || (zh ? '中转站 / 自建网关 / 套餐地址' : 'Proxy / self-hosted / plan URL')}
            </span>
          </div>
          <div className="apf-picked__actions">
            {keyUrl && (
              <a className="apb" href={keyUrl} target="_blank" rel="noreferrer" style={{ textDecoration: 'none' }} onClick={() => setWentForKey(true)}>
                {zh ? '获取 API Key ↗' : 'Get API key ↗'}
              </a>
            )}
            <button
              type="button"
              className="apb apb--plain"
              onClick={() => {
                setPresetId('');
                setCustomMode(false);
                setAddPath('apikey');
                resetForm();
                setTestState({ status: 'idle' });
                setAutoPicked('');
              }}
            >
              {zh ? '更换' : 'Change'}
            </button>
          </div>
        </div>
      )}

      {(mode === 'edit' || presetId || customMode) && (
      <>
      <Section>
        {/* 标题行 + 右侧多协议标签栏 */}
        <div className="apf-sec-head">
          <div className="apf-sec-title">{zh ? '接入' : 'Access'}</div>
          <div className="apf-tabs" role={tabs.length > 1 ? 'tablist' : undefined}>
            {tabs.length > 1 && tabs.map((t, i) => (
              <span
                key={i}
                role="tab"
                tabIndex={0}
                aria-selected={i === active}
                onClick={() => switchTab(i)}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); switchTab(i); } }}
                className={`apf-tab${i === active ? ' is-on' : ''}`}
              >
                <span>{tabLabel(t, i)}</span>
                <button
                  type="button"
                  className="apf-tab__close"
                  onClick={(e) => { e.stopPropagation(); removeTab(i); }}
                  title={zh ? '移除该协议' : 'Remove protocol'}
                  aria-label={zh ? `移除 ${tabLabel(t, i)}` : `Remove ${tabLabel(t, i)}`}
                >
                  <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden><path d="M4 4l8 8M12 4l-8 8" /></svg>
                </button>
              </span>
            ))}
            {!simple && (
              <button
                type="button"
                onClick={addTab}
                className="apb apb--plain apf-tab-add"
                title={zh ? '同一家的另一种协议 / 另一把 Key（例如同一中转站的 Claude 口和 OpenAI 口）' : 'Another protocol or key for the same provider'}
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden><path d="M12 5v14M5 12h14" /></svg>
                {zh ? '再加一种协议' : 'Add protocol'}
              </button>
            )}
          </div>
        </div>
        <div className="apf-card">
          {/* API Key 放第一行 —— 选完厂商后唯一必须用户自己给的就是它 */}
          <div className="apf-field">
            <label className="apf-label" htmlFor="apf-key">
              <span>
                {t?.settings?.providers?.apiKey ?? 'API Key'}
                {tabs.length > 1 && <small> · {tabLabel(tabs[active], active)}</small>}
                {mode === 'edit' && <small> · {zh ? '已保存, 改了才会更新' : 'saved — only changes if you edit it'}</small>}
              </span>
              {keyUrl && mode === 'edit' && (
                <a href={keyUrl} target="_blank" rel="noreferrer" style={{ color: 'var(--neox-primary-600)' }}>{zh ? '获取 Key ↗' : 'Get key ↗'}</a>
              )}
            </label>
            <div className="apf-key">
              <NeoxInput
                id="apf-key"
                type={showKey ? 'text' : 'password'}
                value={tabs[active]?.apiKey === LOCAL_NO_KEY_PLACEHOLDER ? '' : ((tabs[active]?.apiKey) || '')}
                onChange={(e) => patchTab(active, { apiKey: e.target.value.replace(/\s+/g, '') })}
                /* 粘进来的常是整行 env / 带引号 / 带 Bearer —— 粘的那一下就洗干净 */
                onPaste={(e) => {
                  const raw = e.clipboardData.getData('text');
                  const cleaned = cleanPastedSecret(raw);
                  if (cleaned && cleaned !== raw) {
                    e.preventDefault();
                    patchTab(active, { apiKey: cleaned });
                  }
                }}
                placeholder={isOptionalKey
                  ? (zh ? '本地运行无需 Key（可选填鉴权 Token）' : 'No key needed locally (optional auth token)')
                  : (auth.format ? (zh ? `粘贴 Key (${auth.format})` : `Paste key (${auth.format})`) : (zh ? '粘贴 API Key' : 'Paste API key'))}
                autoComplete="off"
                spellCheck={false}
                autoFocus={mode === 'add' && !activeKey && !isOptionalKey}
              />
              <div className="apf-key__tools">
                <button type="button" className="apf-key__btn" onClick={() => setShowKey((v) => !v)} title={showKey ? (zh ? '隐藏' : 'Hide') : (zh ? '显示' : 'Show')} aria-label={showKey ? (zh ? '隐藏 Key' : 'Hide key') : (zh ? '显示 Key' : 'Show key')}>
                  {showKey ? (
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M3 3l18 18" /><path d="M10.6 10.6a2 2 0 0 0 2.8 2.8" /><path d="M9.9 4.2A10 10 0 0 1 12 4c5 0 9 5 10 8a13 13 0 0 1-3.2 4.3M6.6 6.6A13 13 0 0 0 2 12c1 3 5 8 10 8a9.8 9.8 0 0 0 5.4-1.6" /></svg>
                  ) : (
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M2 12s4-8 10-8 10 8 10 8-4 8-10 8S2 12 2 12Z" /><circle cx="12" cy="12" r="3" /></svg>
                  )}
                </button>
              </div>
            </div>
            <div className={`apf-verify${verifyState === 'busy' ? ' is-busy' : verifyState === 'ok' ? ' is-ok' : verifyState === 'err' ? ' is-err' : ''}`} aria-live="polite">
              {verifyState !== 'idle' && <span className="apf-verify__dot" aria-hidden />}
              <span className="apf-verify__msg">
                {verifyState === 'busy' && (zh ? '正在用这个 Key 连一下…' : 'Checking this key…')}
                {verifyState === 'ok' && testState.status === 'ok' && (
                  <>
                    {zh ? <>Key 可用 · {testState.latency}ms</> : <>Key works · {testState.latency}ms</>}
                    {remoteList.length > 0 && (zh ? <> · 找到 <b>{remoteList.length}</b> 个模型</> : <> · <b>{remoteList.length}</b> models</>)}
                    {autoPicked && formModels.includes(autoPicked) && (zh ? `, 先选了 ${autoPicked}, 下面可以增减` : `; picked ${autoPicked} to start — adjust below`)}
                  </>
                )}
                {verifyState === 'err' && (
                  /* 12-03: 先说人话 + 下一步; 上游原文 (状态码 / request_id) 只放悬停 */
                  <span title={verifyError}>{friendlyKeyError(verifyError, zh)}</span>
                )}
                {verifyState === 'idle' && !activeKey && mode === 'add' && !isOptionalKey && (
                  wentForKey
                    ? (zh ? '在官网复制 Key 后回到这里, 会自动填上' : 'Copy the key on the site and come back — it fills in by itself')
                    : (simple
                      ? (zh ? '粘贴后自动验证连接并获取模型' : 'Paste your key to verify and fetch models')
                      : (zh ? '填好地址与 Key 后，可自动拉取模型列表' : 'Enter Base URL and API key to fetch models'))
                )}
                {isOptionalKey && mode === 'add' && verifyState === 'idle' && (
                  zh ? '本地服务无需 Key，直接点下方「获取模型」或输入模型 ID 即可添加' : 'No API key required locally — fetch models or enter a model ID below to add'
                )}
                {keyFromClipboard && verifyState === 'busy' && (zh ? ' (已从剪贴板填入)' : ' (filled from clipboard)')}
              </span>
            </div>
          </div>

          {simple && (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginTop: 12, flexWrap: 'wrap' }}>
              <button type="button" className="ppg-link apf-more" style={{ marginTop: 0 }} onClick={() => setShowMore(true)}>
                {verifyState === 'ok'
                  ? (zh ? '选择更多模型 / 自定义配置' : 'Pick more models / customize')
                  : (zh ? '更多设置（改地址 / 手动选模型）' : 'More settings (URL / pick models)')}
              </button>
              <div style={{ display: 'flex', gap: 8 }}>
                {verifyState === 'err' && activeKey.length > 0 && (
                  <button type="button" className="apb apb--plain" onClick={() => setShowMore(true)}>
                    {zh ? '跳过验证，手动配置' : 'Configure manually'}
                  </button>
                )}
                <button
                  type="button"
                  className="apb apb--primary"
                  disabled={!activeKey || verifyState === 'busy' || formModels.length === 0}
                  onClick={() => void handleSave()}
                >
                  {verifyState === 'ok'
                    ? (zh ? '保存并开始使用' : 'Save & use')
                    : (zh ? '添加' : 'Add')}
                </button>
              </div>
            </div>
          )}
          {!simple && <div className="apf-row2">
          {/* 名称 */}
          <div className="apf-field">
            <label className="apf-label" htmlFor="apf-name"><span>{t?.settings?.providers?.name ?? (zh ? '名称' : 'Name')}</span></label>
            <NeoxInput id="apf-name" value={formName} onChange={(e) => setFormName(e.target.value)} placeholder={editingProvider?.name ?? (kernelPreset?.label || providerNameFromUrl(formBaseUrl) || (zh ? '服务商名称' : 'Provider name'))} />
            <span className="apf-sub">{zh ? '模型选择器里显示的名字' : 'Shown in the model picker'}</span>
          </div>
          {/* Base URL —— 贴址自动识别协议; 协议下拉; 实时请求预览。三样合一。 */}
          <div className="apf-field">
            <label className="apf-label" htmlFor="apf-base"><span>{t?.settings?.providers?.baseUrl ?? (zh ? '接口地址' : 'Base URL')}</span></label>
              <div>
                <NeoxInput
                  id="apf-base"
                  value={formBaseUrl}
                  onChange={(e) => onBaseUrlChange(e.target.value)}
                  placeholder={getDefaultBaseUrl((tabs[active]?.protocol as any) || 'openai')}
                />
                {/* 12-11: 十二项的协议下拉 → 三个主格式 + 「更多」。用户只分得清这三种, DeepSeek / 智谱 / 百炼这些
                    同属 OpenAI Chat 的细分按地址自动落, 不摆出来让人选错。 */}
                <FormatPicker
                  protocol={curProtocol}
                  zh={zh}
                  onPick={pickFormat}
                  more={(zh ? protocolOptions : protocolOptions.map((o) => ({ ...o, label: protocolLabelEn(o.label) })))
                    .filter((o) => { const f = formatOfProtocol(o.value); return f === 'more' || f === 'gemini'; })}
                />
                {/* 实时请求预览 (+ 缺 /v1 警告) */}
                {(() => {
                  const base = formBaseUrl.trim();
                  if (!base) return null;
                  let joined = ''; let origin = ''; let basePath = '';
                  try {
                    const u = new URL(base);
                    origin = u.origin;
                    basePath = u.pathname.replace(/\/+$/, '');
                    const suffix = (formUrlSuffix || getDefaultUrlSuffix(formProtocol) || '').trim();
                    joined = `${basePath}${suffix && !suffix.startsWith('/') ? '/' : ''}${suffix}`;
                  } catch { return null; }
                  const docs = findApiDocs(base);
                  const missingVersion = /^openai/i.test(formProtocol)
                    && !/\/v\d/.test(joined)
                    && !VERSIONLESS_HOSTS.some(h => origin.includes(h));
                  const guess = detectEndpoint(base);
                  const keyWarn = planKeyMismatch(base, tabs[active]?.apiKey || (mode === 'edit' ? editingProvider?.apiKey || '' : ''), zh);
                  return (
                    <div style={{ marginTop: 6, paddingLeft: FIELD_TEXT_INSET, fontSize: 11, lineHeight: 1.5, color: missingVersion ? 'var(--neox-warning-600, #b45309)' : 'var(--neox-fg-hint)' }}>
                      {guess.label && <span className="apf-endpoint-tag">{guess.label}</span>}
                      <code>{origin}{joined || '/'}</code>
                      {keyWarn && <div style={{ color: 'var(--neox-warning-600, #b45309)' }}>{keyWarn}</div>}
                      {missingVersion && (
                        <div>{zh
                          ? `⚠️ 路径里没有 /v1 — Base URL 可能应为 ${origin}${basePath}/v1`
                          : `⚠️ No /v1 in path — Base URL likely should be ${origin}${basePath}/v1`}</div>
                      )}
                      {docs && (
                        <div style={{ marginTop: 2 }}>
                          <a
                            href={docs.url}
                            target="_blank"
                            rel="noreferrer"
                            style={{ color: 'var(--neox-primary-500, #6366f1)', textDecoration: 'none' }}
                          >
                            {zh ? `${docs.vendor} 官方接口文档 ↗` : `${docs.vendor} API docs ↗`}
                          </a>
                        </div>
                      )}
                    </div>
                  );
                })()}
              </div>
          </div>
          </div>}
        </div>
      </Section>

      {!simple && (<>
      <Section>
        <div onClick={() => setShowAdvanced(v => !v)}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setShowAdvanced(v => !v); } }}
          role="button"
          tabIndex={0}
          aria-expanded={showAdvanced}
          style={{ cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 8, fontSize: 15, fontWeight: 600, padding: '4px 0' }}>
          <svg
            width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"
            aria-hidden="true"
            style={{
              flexShrink: 0,
              color: 'var(--neox-fg-secondary, #9ca3af)',
              transform: showAdvanced ? 'rotate(90deg)' : 'none',
              transition: 'transform 160ms ease',
            }}
          >
            <path d="M9 18l6-6-6-6" />
          </svg>
          {zh ? '高级' : 'Advanced'}
          <span style={{ fontSize: 12, fontWeight: 400, color: 'var(--neox-fg-secondary, #9ca3af)' }}>
            {zh ? '路径后缀 · Token 上限 · 身份策略' : 'path suffix · token limits · identity'}
          </span>
        </div>
        {showAdvanced && (
          <SettingsCard>
            <SettingsRow
              className="nx-row--top"
              title={zh ? '路径后缀' : 'Path Suffix'}
              desc={zh ? '留空按协议默认, 如 /v1/chat/completions' : 'Empty = protocol default'}
              control={<div style={{ width: ACCESS_FIELD_W }}><NeoxInput value={formUrlSuffix} onChange={(e) => setFormUrlSuffix(e.target.value)} placeholder={getDefaultUrlSuffix(formProtocol)} /></div>}
            />
            {tabs.length > 1 && (
              <SettingsRow
                className="nx-row--top"
                title={zh ? '此 Tab Base URL' : 'Tab Base URL'}
                desc={zh ? '留空 = 用上面账户地址' : 'Empty = account baseUrl'}
                control={<div style={{ width: ACCESS_FIELD_W }}><NeoxInput value={(tabs[active]?.baseUrl) || ''} onChange={(e) => patchTab(active, { baseUrl: e.target.value })} placeholder={zh ? '可选' : 'optional'} /></div>}
              />
            )}
            <SettingsRow
              className="nx-row--top"
              title={t?.settings?.providers?.maxTokens ?? (zh ? '最大输出 Tokens' : 'Max Output Tokens')}
              desc={zh ? '单次最大输出 token' : 'Max output per request'}
              control={<div style={{ width: ACCESS_FIELD_W }}><NeoxInput type="number" value={formMaxTokens} onChange={(e) => setFormMaxTokens(e.target.value)} placeholder="8192" /></div>}
            />
            <SettingsRow
              className="nx-row--top"
              title={t?.settings?.providers?.maxInputTokens ?? (zh ? '最大输入 Tokens' : 'Max Input Tokens')}
              desc={zh ? '上下文窗口 (留空自动)' : 'Context window (auto if empty)'}
              control={<div style={{ width: ACCESS_FIELD_W }}><NeoxInput type="number" value={formMaxInputTokens} onChange={(e) => setFormMaxInputTokens(e.target.value)} placeholder="120000" /></div>}
            />
            {formProtocol === 'anthropic' && (
              <SettingsRow
                className="nx-row--top"
                title={zh ? 'Claude Code 身份' : 'Claude Code Identity'}
                desc={zh ? '自动按 baseUrl 判。某些第三方代理必须收 Claude Code 头才放行。' : 'Auto by baseUrl; some proxies require Claude Code headers.'}
                control={<div style={{ width: ACCESS_FIELD_W }}>
                  <CustomSelect value={formClaudeCodeMode} onChange={(v: string) => setFormClaudeCodeMode(v as 'auto' | 'on' | 'off')}
                    options={[{ value: 'auto', label: zh ? '自动 (按 baseUrl)' : 'Auto (by baseUrl)' }, { value: 'on', label: zh ? '强制 Claude Code' : 'Force Claude Code' }, { value: 'off', label: zh ? 'Mevrel 原生' : 'Mevrel Native' }]} />
                </div>}
              />
            )}
            {/* 图生图编辑格式 (协议层) —— 不同代理载荷不一样, 这里明确选, 不靠运行时试错. */}
            <SettingsRow
              className="nx-row--top"
              title={<span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                {zh ? '图片编辑格式' : 'Image edit format'}
                <span
                  title={zh
                    ? '图生图（去背景/换装/改图）把图片发给上游的载荷格式，不同代理不一样：\n· images 数组 = 现代 gpt-image 代理——默认，绝大多数选它\n· image 字段 = 经典 OpenAI 兼容\n· OpenRouter 自动（走 input_references），不看此项\n图生图报「images[].image_url is required」这类错误时，换另一种。'
                    : 'Payload format for image-to-image edits (varies by upstream):\n· images array = modern gpt-image proxies (default)\n· image field = classic OpenAI-compatible\n· OpenRouter is automatic (input_references).\nIf edits fail with "images[].image_url is required", switch.'}
                  style={{ display: 'inline-flex', cursor: 'help', color: 'var(--neox-fg-hint, #b0b0b8)' }}>
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="9" /><path d="M12 16v-4" /><path d="M12 8h.01" /></svg>
                </span>
              </span>}
              desc={zh ? '图生图上传格式，一般用默认即可' : 'Payload format for image-to-image; default is fine for most'}
              control={<div style={{ width: ACCESS_FIELD_W }}>
                <CustomSelect value={formImageEditFormat || ''} onChange={(v: string) => setFormImageEditFormat(v as '' | 'images-array' | 'image-field')}
                  options={[
                    { value: '', label: zh ? '默认 (images 数组)' : 'Default (images array)' },
                    { value: 'images-array', label: zh ? 'images 数组 (现代代理)' : 'images array (modern)' },
                    { value: 'image-field', label: zh ? '经典 image 字段' : 'classic image field' },
                  ]} />
              </div>}
            />
          </SettingsCard>
        )}
      </Section>

      {/* 模型 — 复用 SettingsPage 的 renderModelSelector.
       *   注意: renderModelSelector 内部 CSS 用 .modal-form .xxx scope (历史包袱), 必须包
       *   <div className="modal-form"> wrapper 让 dropdown/preset-option 等 CSS 真正命中.
       *   不能放 SettingsCard 里 — SettingsCard overflow:hidden 会切 absolute dropdown. */}
      <Section className="apiv2-model-section">
        <SectionTitle
          title={tabs.length > 1 ? (zh ? `模型 · ${tabLabel(tabs[active], active)}` : `Models · ${tabLabel(tabs[active], active)}`) : (zh ? '模型' : 'Models')}
          desc={tabs.length > 1
            ? (zh ? '每个协议各自独立维护模型列表' : 'Each protocol keeps its own model list')
            : undefined} />
        <div className="modal-form apiv2-edit-host">
          {/* 12-11: 「挑选要显示的模型」原来在下面另起一排描边药丸 (勾 + 蓝边), 跟上面清单是同一批模型显示两遍。
            * 并进清单: 已选的每行尾巴一只眼睛, 点了这个模型就不进模型选择器 (配置照留)。 */}
          {renderModelSelector({
            tabKey: active,
            ...(pickerProviderId && formShowInModelPicker ? {
              selectedMuted: (id: string) => pickerHidden.has(id),
              selectedExtra: (id: string) => {
                const shown = !pickerHidden.has(id);
                return (
                  <button
                    type="button"
                    className={`nx-mlist__eye${shown ? '' : ' is-off'}`}
                    onClick={(e) => { e.stopPropagation(); setByokModelShown(pickerProviderId, id, !shown); }}
                    title={shown ? (zh ? '从模型选择器隐藏' : 'Hide from model picker') : (zh ? '显示到模型选择器' : 'Show in model picker')}
                    aria-label={shown ? (zh ? '从模型选择器隐藏' : 'Hide from model picker') : (zh ? '显示到模型选择器' : 'Show in model picker')}
                    aria-pressed={!shown}
                  >
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                      <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" /><circle cx="12" cy="12" r="3" />
                      {!shown && <path d="M4 20 20 4" />}
                    </svg>
                  </button>
                );
              },
            } : {}),
          })}
        </div>
      </Section>

      {/* 显示控制: 一行开关, 不带标题段和说明 (原来标题 + 副标题 + 卡里再一行说明 + 底注, 四层字说一件事) */}
      <Section>
        <button
          type="button"
          role="switch"
          aria-checked={formShowInModelPicker}
          className="apf-toggle-row"
          onClick={() => setFormShowInModelPicker((v: boolean) => !v)}
        >
          <span>
            {zh ? '显示到模型选择器' : 'Show in model picker'}
            {!formShowInModelPicker && <span className="apf-toggle-row__hint">{zh ? '已隐藏, 配置保留' : 'Hidden; config kept'}</span>}
          </span>
          <span className={`apf-switch${formShowInModelPicker ? ' is-on' : ''}`} aria-hidden />
        </button>
      </Section>
      </>)}

      </>
      )}

      {/* 底部测试 / 取消 / 保存（随表单自然流布局，干净无悬浮框；同时支持 ⌘S / Ctrl+S 快捷保存） */}
      {(mode === 'edit' || presetId || customMode) && !simple && (
      <div className="apf-foot">
        <div style={{ position: 'relative', display: 'flex', alignItems: 'center', minHeight: 34 }}>
          <button type="button" className="apb apb--lg" onClick={() => setProbeOpen((v) => !v)} aria-expanded={probeOpen}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z" />
            </svg>
            {zh ? '测试' : 'Test'}
          </button>
          {probeOpen && (
            <ProviderTestPopover
              zh={zh}
              models={formModels as string[]}
              model={(formModels.includes(testModel) ? testModel : formModels[0]) || ''}
              onModelChange={(v) => { setTestModel(v); setTestState({ status: 'idle' }); }}
              runConnection={() => { void handleTest(); }}
              connection={testSig === 'manual' ? testStatusBadge() : null}
              onClose={() => setProbeOpen(false)}
              getBase={(model) => {
                const isLocalEndpoint = isLocalProviderUrl(effectiveBaseUrl) || Boolean(kernelPreset?.optionalApiKey);
                const apiKey = (formApiKey && formApiKey.trim()) || (mode === 'edit' && editingProvider?.apiKey) || (isLocalEndpoint ? LOCAL_NO_KEY_PLACEHOLDER : '');
                if (!effectiveBaseUrl) return { error: zh ? '请先填入 Base URL' : 'Please enter Base URL first' };
                if (!model) return { error: zh ? '先在上面加一个模型' : 'Add a model above first' };
                if (!apiKey) return { error: zh ? '请先填入 API Key' : 'Please enter API Key first' };
                return {
                  providerId: editingProvider?.id,
                  protocol: formProtocol,
                  baseUrl: effectiveBaseUrl,
                  urlSuffix: formUrlSuffix || getDefaultUrlSuffix(formProtocol),
                  /* 编辑模式 Key 留空: 不传, 主进程按 providerId 用已存的; 本地模型免 Key 时传占位符 */
                  apiKey: (formApiKey || '').trim() || (isLocalEndpoint ? LOCAL_NO_KEY_PLACEHOLDER : undefined),
                  model,
                  claudeCodeMode: formProtocol === 'anthropic' ? formClaudeCodeMode : undefined,
                };
              }}
            />
          )}
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button type="button" className="apb apb--plain apb--lg" onClick={handleBack}>
            {t?.common?.cancel ?? (zh ? '取消' : 'Cancel')}
          </button>
          <button type="button" className="apb apb--primary apb--lg" onClick={handleSave}>
            {mode === 'edit'
              ? (t?.common?.save ?? (zh ? '保存' : 'Save'))
              : (t?.common?.add ?? (zh ? '添加' : 'Add'))}
          </button>
        </div>
      </div>
      )}
    </div>
  );
};

export default ProviderEditForm;
