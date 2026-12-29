
export type WireFormat = 'chat' | 'responses' | 'anthropic' | 'gemini';

interface EndpointEntry {
  /** 对应的预设卡 id (kernel providerPresets) */
  presetId?: string;
  /** 套餐 / 服务名; 按量付费的官方口不写 (不值得多一枚标签) */
  label?: string;
  /** 套餐专属 Key 前缀 */
  keyPrefix?: string;
  chat?: string;
  anthropic?: string;
}

const ENDPOINTS: EndpointEntry[] = [
  /* ── 订阅套餐 ── */
  { presetId: 'bailian-token-plan', label: '百炼 Token Plan', keyPrefix: 'sk-sp-',
    chat: 'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1',
    anthropic: 'https://token-plan.cn-beijing.maas.aliyuncs.com/apps/anthropic' },
  { presetId: 'bailian-coding-plan', label: '百炼 Coding Plan', keyPrefix: 'sk-sp-',
    chat: 'https://coding.dashscope.aliyuncs.com/v1',
    anthropic: 'https://coding.dashscope.aliyuncs.com/apps/anthropic' },
  { presetId: 'glm-coding-plan', label: '智谱 Coding Plan',
    chat: 'https://open.bigmodel.cn/api/coding/paas/v4',
    anthropic: 'https://open.bigmodel.cn/api/anthropic' },
  { presetId: 'zai-coding-plan', label: 'Z.ai Coding Plan',
    chat: 'https://api.z.ai/api/coding/paas/v4',
    anthropic: 'https://api.z.ai/api/anthropic' },
  { presetId: 'kimi-code', label: 'Kimi Code',
    chat: 'https://api.kimi.com/coding/v1',
    anthropic: 'https://api.kimi.com/coding' },
  { presetId: 'ark-coding-plan', label: '方舟 Coding Plan',
    chat: 'https://ark.cn-beijing.volces.com/api/coding/v3',
    anthropic: 'https://ark.cn-beijing.volces.com/api/coding' },
  { presetId: 'ark-agent-plan', label: '方舟 Agent Plan',
    chat: 'https://ark.cn-beijing.volces.com/api/plan/v3',
    anthropic: 'https://ark.cn-beijing.volces.com/api/plan' },
  { presetId: 'minimax-token-plan', label: 'MiniMax Token Plan', keyPrefix: 'sk-cp-',
    chat: 'https://api.minimax.cn/v1',
    anthropic: 'https://api.minimax.cn/anthropic' },
  { presetId: 'minimax-m-plan', label: 'MiniMax M Plan', keyPrefix: 'sk-cp-',
    chat: 'https://api.minimax.io/v1',
    anthropic: 'https://api.minimax.io/anthropic' },
  { presetId: 'tencent-coding-plan', label: '腾讯云 Coding Plan', keyPrefix: 'sk-sp-',
    chat: 'https://api.lkeap.cloud.tencent.com/coding/v3',
    anthropic: 'https://api.lkeap.cloud.tencent.com/coding/anthropic' },
  { presetId: 'tencent-token-plan', label: '腾讯云 Token Plan',
    chat: 'https://api.lkeap.cloud.tencent.com/plan/v3',
    anthropic: 'https://api.lkeap.cloud.tencent.com/plan/anthropic' },
  { presetId: 'qianfan-coding-plan', label: '千帆 Coding Plan',
    chat: 'https://qianfan.baidubce.com/v2/coding',
    anthropic: 'https://qianfan.baidubce.com/anthropic/coding' },
  { presetId: 'mimo-token-plan', label: 'MiMo Token Plan', keyPrefix: 'tp-',
    chat: 'https://token-plan-cn.xiaomimimo.com/v1',
    anthropic: 'https://token-plan-cn.xiaomimimo.com/anthropic' },
  { label: 'MiMo Token Plan', keyPrefix: 'tp-',
    chat: 'https://token-plan-sgp.xiaomimimo.com/v1', anthropic: 'https://token-plan-sgp.xiaomimimo.com/anthropic' },
  { label: 'MiMo Token Plan', keyPrefix: 'tp-',
    chat: 'https://token-plan-ams.xiaomimimo.com/v1', anthropic: 'https://token-plan-ams.xiaomimimo.com/anthropic' },

  /* ── 按量付费官方口 (有 Anthropic 口的才写成一对) ── */
  { presetId: 'deepseek', chat: 'https://api.deepseek.com', anthropic: 'https://api.deepseek.com/anthropic' },
  { presetId: 'kimi', chat: 'https://api.moonshot.cn/v1', anthropic: 'https://api.moonshot.cn/anthropic' },
  { chat: 'https://api.moonshot.ai/v1', anthropic: 'https://api.moonshot.ai/anthropic' },
  { presetId: 'glm', chat: 'https://open.bigmodel.cn/api/paas/v4', anthropic: 'https://open.bigmodel.cn/api/anthropic' },
  { chat: 'https://api.z.ai/api/paas/v4', anthropic: 'https://api.z.ai/api/anthropic' },
  { label: '百炼按量付费', chat: 'https://dashscope.aliyuncs.com/compatible-mode/v1', anthropic: 'https://dashscope.aliyuncs.com/apps/anthropic' },
  { label: '百炼按量付费', chat: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1', anthropic: 'https://dashscope-intl.aliyuncs.com/apps/anthropic' },
  { presetId: 'minimax', chat: 'https://api.minimaxi.com/v1', anthropic: 'https://api.minimaxi.com/anthropic' },
  { label: '千帆按量付费', chat: 'https://qianfan.baidubce.com/v2', anthropic: 'https://qianfan.baidubce.com/anthropic' },
  { presetId: 'doubao', chat: 'https://ark.cn-beijing.volces.com/api/v3' },
];

/** 线协议 → 归到哪种格式 */
export function formatOfProtocol(protocol: string | undefined): WireFormat | 'more' {
  const p = (protocol || 'openai').toLowerCase();
  if (p === 'openai-responses') return 'responses';
  if (p === 'anthropic' || p === 'glm-claude' || p === 'kimi-claude' || p === 'anthropic-openai') return 'anthropic';
  if (p === 'gemini') return 'gemini';
  if (['openai', 'deepseek', 'qwen', 'glm', 'kimi', 'minimax', 'doubao', 'grok', 'hunyuan'].includes(p)) return 'chat';
  return 'more';
}

const SUFFIXES: Array<{ re: RegExp; format: WireFormat }> = [
  { re: /\/chat\/completions\/?$/i, format: 'chat' },
  { re: /\/responses\/?$/i, format: 'responses' },
  { re: /\/v1\/messages\/?$/i, format: 'anthropic' },
  { re: /\/messages\/?$/i, format: 'anthropic' },
];

/** host 关键字 → chat 线协议。按出现顺序匹配。 */
const CHAT_VENDORS: Array<{ test: RegExp; protocol: string }> = [
  { test: /deepseek\.com/, protocol: 'deepseek' },
  { test: /bigmodel\.cn|(^|\.)z\.ai$/, protocol: 'glm' },
  { test: /moonshot\.(cn|ai)|(^|\.)kimi\.(com|ai)$/, protocol: 'kimi' },
  { test: /dashscope|maas\.aliyuncs\.com/, protocol: 'qwen' },
  { test: /volces\.com|volcengine/, protocol: 'doubao' },
  { test: /minimaxi?\.(com|chat|io|cn)$/, protocol: 'minimax' },
];

const norm = (u: string) => u.trim().replace(/\/+$/, '').toLowerCase();

/** 地址落在表里哪几条上 (按前缀, 路径边界对齐), 最长的在前 */
function matchEntries(url: string): Array<{ entry: EndpointEntry; side: 'chat' | 'anthropic'; len: number }> {
  const u = norm(url);
  const hits: Array<{ entry: EndpointEntry; side: 'chat' | 'anthropic'; len: number }> = [];
  for (const entry of ENDPOINTS) {
    for (const side of ['chat', 'anthropic'] as const) {
      const base = entry[side];
      if (!base) continue;
      const b = norm(base);
      if (u === b || u.startsWith(`${b}/`)) hits.push({ entry, side, len: b.length });
    }
  }
  return hits.sort((a, b) => b.len - a.len);
}

export interface EndpointGuess {
  /** 接口格式; undefined = 看不出来, 别动用户的选择 */
  format?: WireFormat;
  /** chat 格式下该用的线协议 (deepseek / glm / …); 认不出厂商时 'openai' */
  chatProtocol: string;
  /** 用户粘的是完整请求地址 (…/chat/completions) 时, 去掉尾巴后的 Base URL */
  baseUrl?: string;
  /** 认出来的套餐 / 服务名 */
  label?: string;
  /** 这个地址只收哪种 Key 前缀 (套餐专属 Key) */
  keyPrefix?: string;
  /** 仅从通用 /v1 等版本路径推测出 chat —— 绝不能覆盖用户已选的 anthropic / responses */
  inferredFromGenericVersion?: boolean;
}

export function detectEndpoint(raw: string): EndpointGuess {
  const input = (raw || '').trim();
  let url: URL;
  try { url = new URL(input); } catch { return { chatProtocol: 'openai' }; }
  const host = url.hostname.toLowerCase();
  let path = url.pathname.replace(/\/+$/, '');

  /* 粘的是完整请求地址: 去掉尾巴, 尾巴本身就说明了格式 */
  let format: WireFormat | undefined;
  let baseUrl: string | undefined;
  for (const s of SUFFIXES) {
    if (s.re.test(path)) {
      format = s.format;
      path = path.replace(s.re, '');
      baseUrl = `${url.origin}${path}`;
      break;
    }
  }
  const effective = baseUrl ?? `${url.origin}${path}`;
  const hits = matchEntries(effective);
  const hit = hits[0];
  /* 多条并列 (智谱按量 / Coding Plan 共用 /api/anthropic) 时名字说不准, 就不报名字 */
  const tied = hits.filter((h) => h.len === hit?.len);
  const sameLabel = tied.every((h) => h.entry.label === hit?.entry.label);
  const lowerPath = path.toLowerCase();

  let inferredFromGenericVersion = false;
  if (!format) {
    if (hit && norm(effective) === norm(hit.entry[hit.side]!)) format = hit.side === 'anthropic' ? 'anthropic' : 'chat';
    else if (host === 'api.anthropic.com' || /\/anthropic(\/|$)/.test(lowerPath)) format = 'anthropic';
    else if (host.includes('generativelanguage.googleapis.com')) format = 'gemini';
    else if (host === 'api.openai.com') format = 'responses';
    else if (hit) format = hit.side === 'anthropic' ? 'anthropic' : 'chat';
    else if (CHAT_VENDORS.some((v) => v.test.test(host))) format = 'chat';
    else if (/\/(v\d+|compatible-mode\/v\d+|paas\/v\d+)$/.test(lowerPath)) {
      format = 'chat';
      inferredFromGenericVersion = true;
    }
  }

  const vendor = CHAT_VENDORS.find((v) => v.test.test(host));
  return {
    format,
    chatProtocol: vendor?.protocol ?? 'openai',
    baseUrl,
    label: sameLabel ? hit?.entry.label : undefined,
    keyPrefix: sameLabel ? hit?.entry.keyPrefix : undefined,
    inferredFromGenericVersion,
  };
}

/**
 * 切到另一种格式时, 同一家 / 同一套餐对应的那个口。没有 (或认不准) → undefined, 地址不动。
 * presetId: 编辑 / 添加时已知是哪张卡, 用它消歧 —— 智谱按量和 Coding Plan 共用 /api/anthropic,
 * 光看地址分不出切回 OpenAI 该去 /api/paas/v4 还是 /api/coding/paas/v4。
 */
export function siblingEndpoint(url: string, format: WireFormat, presetId?: string): string | undefined {
  if (format !== 'chat' && format !== 'anthropic') return undefined;
  const target: 'chat' | 'anthropic' = format;
  if (presetId) {
    const byPreset = ENDPOINTS.find((e) => e.presetId === presetId);
    if (byPreset?.[target]) return byPreset[target];
  }
  const hits = matchEntries(url);
  if (hits.length === 0) return undefined;
  const top = hits.filter((h) => h.len === hits[0]!.len);
  const candidates = new Set(top.map((h) => h.entry[target]).filter(Boolean));
  if (candidates.size !== 1) return undefined;
  const next = [...candidates][0]!;
  return norm(next) === norm(url) ? undefined : next;
}

/** 选了某种格式 → 实际存哪个线协议。chat 按地址认厂商, 认不出就是通用 openai。 */
export function protocolForFormat(format: WireFormat, baseUrl: string): string {
  if (format === 'responses') return 'openai-responses';
  if (format === 'anthropic') return 'anthropic';
  if (format === 'gemini') return 'gemini';
  return detectEndpoint(baseUrl).chatProtocol;
}

/** 套餐地址配了别的 Key / 套餐 Key 配了按量地址 —— 返回一句提醒; 没问题返回 null。 */
export function planKeyMismatch(baseUrl: string, apiKey: string, zh: boolean): string | null {
  const key = (apiKey || '').trim();
  if (!key) return null;
  const g = detectEndpoint(baseUrl);
  if (g.keyPrefix && !key.startsWith(g.keyPrefix)) {
    return zh ? `${g.label} 要用套餐专属 Key (${g.keyPrefix} 开头)` : `${g.label} needs its plan key (${g.keyPrefix}…)`;
  }
  if (/^sk-(sp|cp)-|^tp-/.test(key) && !g.keyPrefix && g.label?.includes('按量付费')) {
    return zh ? '这是套餐 Key, 地址要换成套餐的' : 'This is a plan key — use the plan URL';
  }
  return null;
}
