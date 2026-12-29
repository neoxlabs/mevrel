/**
 * visionGrounder — DeepSeek V4.1 Flash (1214) 与非原生坐标模型专项双阶段定位引擎 (CU-086, CU-096 ~ CU-115)
 *
 * 双阶段架构:
 *   Stage 1 (Planner): DeepSeek V4.1 Flash 负责规划动作步骤，可用自然语言 `targetDesc` 描述目标控件
 *   Stage 2 (Grounder 降级链):
 *     ① OpenAICompatVlmGrounder (priority 100，按需启用: UI-TARS / Qwen-VL / BYOK 专用 VLM)
 *     ② AxOcrFusionGrounder     (priority 50，零额外费用默认保底: 中英同义词 + 空间方位 + 角色亲和评分)
 *
 * 同时维护 lastClickTracker，记录每次点击的窗口比例坐标 (dx, dy)，点击失败/无变化时在下次截图
 * 上自动叠加红色十字准星回执，帮助 V4.1 Flash 1 步视觉自纠偏！
 */

import { readFileSync } from 'node:fs';
import {
  computerExtensionRegistry,
  type GroundableElement,
  type GroundingQuery,
  type GroundingResult,
  type VisionGrounder,
} from './computerExtensionRegistry.js';

// ==================== 中英双语 UI 同义词库 ====================

const BILINGUAL_SYNONYMS: ReadonlyArray<string[]> = [
  ['search', 'find', 'query', '搜索', '查找', '检索'],
  ['send', 'submit', 'post', '发送', '提交', '发出'],
  ['settings', 'preferences', 'config', 'gear', '设置', '偏好设置', '齿轮'],
  ['close', 'dismiss', '关闭', '退出'],
  ['cancel', '取消'],
  ['new', 'create', 'add', 'plus', '新建', '新增', '添加', '创建'],
  ['save', '保存'],
  ['confirm', 'ok', 'done', 'apply', '确定', '确认', '完成', '应用'],
  ['delete', 'remove', 'trash', '删除', '移除', '清空'],
  ['export', '导出'],
  ['download', '下载'],
  ['share', '分享'],
  ['import', 'upload', 'open', '导入', '上传', '打开'],
  ['edit', 'rename', 'modify', '编辑', '修改', '重命名'],
  ['back', 'previous', 'return', '返回', '后退', '上一页'],
  ['next', 'forward', 'continue', '下一步', '前进', '继续'],
  ['refresh', 'reload', 'sync', '刷新', '重载', '同步'],
  ['copy', 'duplicate', '复制', '拷贝'],
  ['paste', '粘贴'],
  ['menu', 'more', 'ellipsis', '菜单', '更多'],
  ['play', 'start', 'run', '播放', '开始', '运行'],
  ['pause', 'stop', '暂停', '停止'],
  ['file', 'document', '文件', '文档'],
  ['folder', 'directory', '文件夹', '目录'],
  ['input', 'textbox', 'field', '输入框', '文本框', '编辑框'],
  ['button', 'btn', '按钮'],
  ['tab', '标签', '标签页'],
];

function expandTokens(raw: string): string[] {
  const lower = raw.toLowerCase();
  const base = lower
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .split(/\s+/)
    .filter((t) => t.length > 0);
  const out = new Set<string>(base);
  for (const group of BILINGUAL_SYNONYMS) {
    if (group.some((syn) => lower.includes(syn))) {
      for (const syn of group) out.add(syn);
    }
  }
  return Array.from(out);
}

function detectSpatialBias(desc: string): { rx?: number; ry?: number } {
  const d = desc.toLowerCase();
  let rx: number | undefined;
  let ry: number | undefined;
  if (/top|upper|顶部|上方|上面|左上|右上/.test(d)) ry = 0.12;
  else if (/bottom|lower|footer|底部|下方|下面|左下|右下/.test(d)) ry = 0.88;
  else if (/center|middle|中间|居中/.test(d)) ry = 0.5;

  if (/left|sidebar|左侧|左边|左上|左下/.test(d)) rx = 0.14;
  else if (/right|右侧|右边|右上|右下/.test(d)) rx = 0.86;
  else if (/center|middle|中间|居中/.test(d)) rx = 0.5;
  return { rx, ry };
}

function scoreElement(
  el: GroundableElement,
  desc: string,
  tokens: string[],
  bias: { rx?: number; ry?: number },
  win?: { x: number; y: number; w: number; h: number },
): number {
  const label = (el.label || '').trim().toLowerCase();
  const role = (el.role || '').toLowerCase();
  const dLower = desc.trim().toLowerCase();
  let score = 0;

  // 1. 精确文本匹配最高分
  if (label && dLower && label === dLower) score += 100;
  else if (label && dLower && (label.includes(dLower) || dLower.includes(label))) score += 62;

  // 2. 双语同义词与分词命中
  if (label) {
    let hits = 0;
    for (const tok of tokens) {
      if (tok.length >= 2 && label.includes(tok)) hits++;
    }
    score += Math.min(45, hits * 16);
  }

  // 3. 控件角色亲和度
  if (/按钮|button|btn|点/.test(dLower) && /button|menuitem|link/.test(role)) score += 10;
  if (/菜单|menu/.test(dLower) && /menuitem|menu/.test(role)) score += 12;
  if (/输入|input|search|搜索框|文本框/.test(dLower) && /textfield|textarea|edit|search|combobox/.test(role)) score += 14;
  if (/标签|tab/.test(dLower) && /tab/.test(role)) score += 12;
  if (el.actionable !== false) score += 4;

  // 4. 空间方位亲和度 (如 "右上角设置")
  if (win && win.w > 1 && win.h > 1 && el.x !== undefined && el.y !== undefined) {
    const cx = (el.x + (el.w ?? 0) / 2 - win.x) / win.w;
    const cy = (el.y + (el.h ?? 0) / 2 - win.y) / win.h;
    if (bias.rx !== undefined) score += Math.max(0, 14 - Math.abs(cx - bias.rx) * 28);
    if (bias.ry !== undefined) score += Math.max(0, 14 - Math.abs(cy - bias.ry) * 28);
  }

  return score;
}

/** 内置零成本 Stage-2 定位器：基于 AX + OCR 融合元素表进行中英语义与空间方位评分 */
export const axOcrFusionGrounder: VisionGrounder = {
  id: 'builtin-ax-ocr-fusion',
  pluginName: 'computer-use',
  priority: 50,
  isAvailable: () => true,
  async ground(query: GroundingQuery): Promise<GroundingResult | null> {
    const elements = query.elements ?? [];
    if (elements.length === 0 || !query.targetDesc.trim()) return null;
    const tokens = expandTokens(query.targetDesc);
    const bias = detectSpatialBias(query.targetDesc);

    let best: GroundableElement | null = null;
    let bestScore = 0;
    for (const el of elements) {
      const s = scoreElement(el, query.targetDesc, tokens, bias, query.windowBounds);
      if (s > bestScore) {
        bestScore = s;
        best = el;
      }
    }
    if (!best || bestScore < 22) return null;

    let dx: number | undefined;
    let dy: number | undefined;
    const win = query.windowBounds;
    if (win && win.w > 1 && win.h > 1 && best.x !== undefined && best.y !== undefined) {
      dx = Math.min(1, Math.max(0, (best.x + (best.w ?? 0) / 2 - win.x) / win.w));
      dy = Math.min(1, Math.max(0, (best.y + (best.h ?? 0) / 2 - win.y) / win.h));
    }
    return {
      ok: true,
      grounderId: 'builtin-ax-ocr-fusion',
      elementId: best.id,
      dx,
      dy,
      confidence: Math.min(0.99, bestScore / 110),
      reason: `Matched [${best.role}] "${best.label}" (id=${best.id}, score=${bestScore.toFixed(0)})`,
    };
  },
};

// ==================== 可插拔外部 VLM Grounder (UI-TARS / Qwen-VL / BYOK) ====================

export interface ExternalGrounderConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  coordScale?: 1000 | 1;
  timeoutMs?: number;
}

function readExternalGrounderConfig(): ExternalGrounderConfig | null {
  const baseUrl = (process.env.NEOX_GROUNDER_BASE_URL || '').trim();
  const model = (process.env.NEOX_GROUNDER_MODEL || '').trim();
  if (!baseUrl || !model) return null;
  return {
    baseUrl: baseUrl.replace(/\/+$/, ''),
    apiKey: (process.env.NEOX_GROUNDER_API_KEY || '').trim(),
    model,
    coordScale: process.env.NEOX_GROUNDER_SCALE === '1' ? 1 : 1000,
    timeoutMs: Math.max(2000, Number(process.env.NEOX_GROUNDER_TIMEOUT_MS || 8000)),
  };
}

/** 解析 UI-TARS / Qwen-VL / JSON 等常见视觉定位输出格式 → 归一化 (dx, dy) */
export function parseVlmGroundingPoint(text: string, scale: 1000 | 1 = 1000): { dx: number; dy: number } | null {
  const s = text.trim();
  // 1) JSON {"x": 512, "y": 320}
  const jsonM = /\{\s*"x"\s*:\s*([0-9.]+)\s*,\s*"y"\s*:\s*([0-9.]+)\s*\}/i.exec(s);
  // 2) <point>512 320</point> or (512, 320) or [512, 320]
  const pairM = jsonM
    ?? /<point>\s*([0-9.]+)[,\s]+([0-9.]+)\s*<\/point>/i.exec(s)
    ?? /[\[(]\s*([0-9.]+)\s*,\s*([0-9.]+)\s*[\])]/.exec(s);
  if (!pairM) return null;
  const rx = Number(pairM[1]);
  const ry = Number(pairM[2]);
  if (!Number.isFinite(rx) || !Number.isFinite(ry)) return null;
  const denom = rx <= 1 && ry <= 1 ? 1 : scale;
  return {
    dx: Math.min(1, Math.max(0, rx / denom)),
    dy: Math.min(1, Math.max(0, ry / denom)),
  };
}

export function createOpenAICompatVlmGrounder(
  configProvider: () => ExternalGrounderConfig | null = readExternalGrounderConfig,
): VisionGrounder {
  return {
    id: 'openai-compat-vlm-grounder',
    pluginName: 'computer-use',
    priority: 100,
    isAvailable: () => configProvider() !== null,
    async ground(query: GroundingQuery): Promise<GroundingResult | null> {
      const cfg = configProvider();
      if (!cfg || !query.screenshotPath) return null;
      const b64 = readFileSync(query.screenshotPath).toString('base64');
      const mime = query.screenshotPath.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg';
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), cfg.timeoutMs ?? 8000);
      try {
        const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
          method: 'POST',
          signal: ctrl.signal,
          headers: {
            'Content-Type': 'application/json',
            ...(cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {}),
          },
          body: JSON.stringify({
            model: cfg.model,
            temperature: 0,
            max_tokens: 1024,
            messages: [
              {
                role: 'user',
                content: [
                  {
                    type: 'text',
                    text: `Locate the center of UI element: "${query.targetDesc}". Reply ONLY with JSON {"x": <0-1000>, "y": <0-1000>}.`,
                  },
                  {
                    type: 'image_url',
                    image_url: { url: `data:${mime};base64,${b64}`, detail: 'high' },
                  },
                ],
              },
            ],
          }),
        });
        if (!res.ok) return null;
        const json = await res.json() as {
          choices?: Array<{ message?: { content?: string; reasoning_content?: string } }>;
        };
        const msg = json.choices?.[0]?.message;
        const content = (msg?.content || '').trim() || (msg?.reasoning_content || '').trim();
        const pt = parseVlmGroundingPoint(content, cfg.coordScale ?? 1000);
        if (!pt) return null;
        return {
          ok: true,
          grounderId: `vlm:${cfg.model}`,
          dx: pt.dx,
          dy: pt.dy,
          confidence: 0.9,
          reason: `VLM grounder (${cfg.model}) located "${query.targetDesc}"`,
        };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

// ==================== 点击落点视觉回执追踪器 (CU-086) ====================

export interface LastClickRecord {
  dx: number;
  dy: number;
  at: number;
  succeeded: boolean;
}

const lastClickByApp = new Map<string, LastClickRecord>();

export function recordLastClick(app: string | undefined, dx: number, dy: number, succeeded: boolean): void {
  const key = String(app ?? '__front__').toLowerCase();
  lastClickByApp.set(key, { dx, dy, at: Date.now(), succeeded });
}

/** 仅在最近 30s 内有点击记录（特别是未生效点击）时返回供截图绘制红圈十字回执 */
export function getRecentClickFeedback(app: string | undefined): LastClickRecord | undefined {
  const key = String(app ?? '__front__').toLowerCase();
  const rec = lastClickByApp.get(key);
  if (!rec) return undefined;
  if (Date.now() - rec.at > 30_000) {
    lastClickByApp.delete(key);
    return undefined;
  }
  return rec;
}

export function clearLastClickFeedback(app?: string): void {
  if (!app) lastClickByApp.clear();
  else lastClickByApp.delete(app.toLowerCase());
}

// 默认注册两个内建定位器 (高优外部 VLM 按需激活 → 零成本 AX+OCR 融合保底)
computerExtensionRegistry.registerGrounder(createOpenAICompatVlmGrounder());
computerExtensionRegistry.registerGrounder(axOcrFusionGrounder);
