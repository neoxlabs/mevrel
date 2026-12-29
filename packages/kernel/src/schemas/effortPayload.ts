
import { getSchemaRegistry } from './loader.js';

const META_KEYS = new Set(['upstream_slug_override', 'billing_multiplier']);

export interface ResolveEffortPayloadResult {
  /** spread 进 payload 的字段; 没找到 model / level 时为空对象 */
  payload: Record<string, unknown>;
  /** 该 model 在指定 provider 下的 upstream slug override (e.g. claude-opus-4.8-fast).
   *  null = 没有 override, 调用方继续用 model.upstream_slugs[providerId]. */
  upstreamSlugOverride: string | null;
  /** 计费倍率 — 仅供 UI 显示和 telemetry, payload 不带 (网关侧负责扣点). */
  billingMultiplier: number | null;
}

/**
 * 主入口. effortLevel 为 falsy / model 不在 schema 中 / level 不存在 → 返回空 payload (无副作用).
 * providerId 用来挑 upstream_slug_override 桶, 不传则跳过 override 解析.
 */
export function resolveEffortPayload(
  modelId: string,
  effortLevel: string | undefined,
  providerId?: string,
): ResolveEffortPayloadResult {
  const empty: ResolveEffortPayloadResult = {
    payload: {},
    upstreamSlugOverride: null,
    billingMultiplier: null,
  };
  if (!effortLevel) return empty;
  const schema = getSchemaRegistry().resolveModel(modelId);
  let resolvedLevel = effortLevel;
  let entry: any = schema?.effort_map?.[effortLevel];

  if (schema?.effort_map && !entry) {
    const ORDER = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
    const want = ORDER.indexOf(effortLevel);
    const available = Object.keys(schema.effort_map)
      .map((k) => ({ key: k, idx: ORDER.indexOf(k) }))
      .filter((x) => x.idx >= 0);

    if (want >= 0 && available.length > 0) {
      const nearest = available.reduce((best, cur) =>
        Math.abs(cur.idx - want) < Math.abs(best.idx - want) ? cur : best);
      resolvedLevel = nearest.key;
      entry = schema.effort_map[nearest.key];
    }

    if (!entry) {
      // eslint-disable-next-line no-console
      console.warn(`[schemas] effortLevel "${effortLevel}" not in effort_map of "${modelId}" (levels: ${Object.keys(schema.effort_map).join('/')}) — ignored`);
    }
  }
  void resolvedLevel;
  if (!entry && !schema?.effort_map) {
    const familyPayload = familyEffortPayload(modelId, effortLevel);
    if (familyPayload) return { payload: familyPayload, upstreamSlugOverride: null, billingMultiplier: null };
  }
  if (!entry || typeof entry !== 'object') return empty;

  const payload: Record<string, unknown> = {};
  let billingMultiplier: number | null = null;
  let upstreamSlugOverride: string | null = null;

  for (const [k, v] of Object.entries(entry)) {
    if (k === 'billing_multiplier') {
      if (typeof v === 'number') billingMultiplier = v;
      continue;
    }
    if (k === 'upstream_slug_override') {
      /* 优先级:
         (a) 传了 providerId → 按 providerId 桶选
         (b) 没传 providerId, 但 override 只有 1 个桶 → 用唯一那个 (跟 openai.ts 旧 inline 行为兼容)
         (c) 没传 providerId 且 multi-bucket → 无法确定, 保留 null (调用方自己 resolveUpstreamSlug) */
      if (v && typeof v === 'object') {
        const overrides = v as Record<string, unknown>;
        if (providerId) {
          const slug = overrides[providerId];
          if (typeof slug === 'string') upstreamSlugOverride = slug;
        } else {
          const values = Object.values(overrides);
          if (values.length === 1 && typeof values[0] === 'string') {
            upstreamSlugOverride = values[0] as string;
          }
        }
      }
      continue;
    }
    if (META_KEYS.has(k)) continue;
    payload[k] = v;
  }

  return { payload, upstreamSlugOverride, billingMultiplier };
}

/**
 * family 级 effort payload —— 只在这个模型自己没有 effort_map 时用.
 *
 * 形态按 family yaml 的声明分两类:
 *   · reasoning_effort.field (OpenAI 系)  → { <field>: <level> }
 *   · thinking.field + builder_hint       → 各家的 thinking 开关形状:
 *       anthropic / toggle → { <field>: { type: 'enabled' | 'disabled' } }
 *       gemini_thinking_budget → { <field>: { thinking_budget: 0 | -1 } }  (-1 = 自动)
 *       裸布尔字段 (qwen 的 enable_thinking) → { <field>: true | false }
 *
 * 只认 off/on 这两种意图 + OpenAI 系的具体档位; 拿不准一律返回 null
 * (返回 null = 不注入任何字段, 交给上游默认 —— 比发一个它不认的字段安全)。
 */
function familyEffortPayload(modelId: string, level: string): Record<string, unknown> | null {
  const registry = getSchemaRegistry();
  const bare = modelId.includes(':') ? modelId.slice(modelId.indexOf(':') + 1) : modelId;
  const family = registry.detectFamily({ model: bare }) ?? registry.detectFamily({ model: modelId });
  if (!family) return null;
  const caps = family.capabilities as
    | {
        reasoning_effort?: { supported?: boolean; field?: string; values?: string[] };
        thinking?: { native?: boolean; field?: string; builder_hint?: string };
      }
    | undefined;
  const off = level === 'off';

  const re = caps?.reasoning_effort;
  if (re?.supported && re.field) {
    /* off 在 OpenAI 系没有对应值 (没有"不思考"的 reasoning_effort) —— 用最低档表达 */
    if (off) {
      const lowest = (re.values ?? []).find((v) => v === 'minimal') ?? (re.values ?? []).find((v) => v === 'low');
      return lowest ? { [re.field]: lowest } : null;
    }
    if ((re.values ?? []).includes(level)) return { [re.field]: level };
    /* 界面给的档位这一家没声明 → 不发, 别让上游 400 */
    return null;
  }

  const th = caps?.thinking;
  if (th?.native && th.field) {
    if (/^(enable|disable|use)_/.test(th.field)) {
      return { [th.field]: /^disable/.test(th.field) ? off : !off };
    }
    switch (th.builder_hint) {
      case 'gemini_thinking_budget':
        /* 0 = 不思考; -1 = 让模型自己定预算 (Gemini 的"自动") */
        return { [th.field]: { thinking_budget: off ? 0 : -1 } };
      case 'anthropic':
      case 'toggle':
      case undefined:
        /* Anthropic 系 / 豆包 / GLM / Kimi 都是 { type: enabled|disabled } 这个形状 */
        return { [th.field]: { type: off ? 'disabled' : 'enabled' } };
      default:
        return null;
    }
  }
  return null;
}

export function lightestEffortWhenNoOff(modelId: string): Record<string, unknown> | null {
  const map = getSchemaRegistry().resolveModel(modelId)?.effort_map;
  if (!map || Object.keys(map).length === 0 || map.off) return null;
  const ORDER = ['minimal', 'low', 'fast', 'medium', 'standard', 'on', 'auto', 'high', 'deep', 'xhigh', 'max', 'ultra'];
  const lightest = Object.keys(map).sort((a, b) => {
    const ia = ORDER.indexOf(a); const ib = ORDER.indexOf(b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  })[0];
  const entry = lightest ? map[lightest] : undefined;
  if (!entry || typeof entry !== 'object') return null;
  const payload: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(entry)) if (!META_KEYS.has(k)) payload[k] = v;
  return Object.keys(payload).length > 0 ? payload : null;
}

export function resolveDefaultThinkingLevel(modelId: string): string | null {
  const schema = getSchemaRegistry().resolveModel(modelId);
  const caps = schema?.capabilities;
  const thinkingCap = caps?.thinking?.supported ? caps.thinking : undefined;
  const reasoningCap = caps?.reasoning_effort?.supported ? caps.reasoning_effort : undefined;
  // thinking(anthropic 风格) 或 reasoning_effort(openai 风格) 任一支持即可
  if (!thinkingCap && !reasoningCap) return null;
  const map = schema?.effort_map ?? {};
  const hasPayload = (lvl: string) => {
    const entry = map[lvl];
    return !!entry && Object.keys(entry).some((k) => !META_KEYS.has(k));
  };
  const declared = thinkingCap?.default_level ?? reasoningCap?.default;
  if (declared && hasPayload(declared)) return declared;
  for (const candidate of ['medium', 'on', 'standard', 'high']) {
    if (hasPayload(candidate)) return candidate;
  }
  return null;
}
