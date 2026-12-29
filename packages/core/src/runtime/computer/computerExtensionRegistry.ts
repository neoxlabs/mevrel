/**
 * computerExtensionRegistry — 插件化 Computer Use 中心扩展注册表与 SDK 契约 (CU-001 ~ CU-003, CU-016, CU-071)
 *
 * 允许核心包、内置模块与第三方插件按统一强类型契约注册并热替换:
 *   1. ComputerDriver       — 跨平台 OS 操控驱动 (macOS Swift / Win Rust / Linux / Virtual)
 *   2. VisionGrounder       — 双阶段视觉定位器 (AX+OCR 融合 / UI-TARS / Qwen-VL / OmniParser)
 *   3. AppSkillPack         — 应用级快捷键、焦点策略与操作经验包
 *   4. ComputerGuardrail    — 自定义点击/输入前安全护栏 (PII/财务/系统保护)
 */

export interface DriverCapabilities {
  axTree: boolean;
  ocr: boolean;
  setOfMarks: boolean;
  regionZoom: boolean;
  visualHash: boolean;
  pointerStream: boolean;
  inputLock: boolean;
}

export interface ComputerDriver {
  id: string;
  pluginName: string;
  platforms: NodeJS.Platform[];
  priority: number;
  capabilities: DriverCapabilities;
  request: (req: Record<string, unknown>) => Promise<Record<string, unknown>>;
  dispose?: () => void;
}

export interface GroundableElement {
  id: number;
  role: string;
  label: string;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  actionable?: boolean;
}

export interface GroundingQuery {
  targetDesc: string;
  app?: string;
  screenshotPath?: string;
  windowBounds?: { x: number; y: number; w: number; h: number };
  elements?: GroundableElement[];
  hintRole?: string;
}

export interface GroundingResult {
  ok: boolean;
  grounderId: string;
  /** 若定位命中已知 AX/OCR 元素，直接返回编号（最高精度、可后台执行） */
  elementId?: number;
  /** 窗口内归一化坐标 0..1 */
  dx?: number;
  dy?: number;
  confidence: number;
  reason?: string;
}

export interface VisionGrounder {
  id: string;
  pluginName: string;
  priority: number;
  isAvailable: () => boolean | Promise<boolean>;
  ground: (query: GroundingQuery) => Promise<GroundingResult | null>;
}

export interface AppSkillPack {
  id: string;
  pluginName: string;
  name: string;
  appMatch: RegExp;
  shortcuts: Record<string, string>;
  note: string;
  priority?: number;
}

export interface ComputerGuardrailDecision {
  allow: boolean;
  reason?: string;
  code?: string;
}

export interface ComputerSafetyGuardrail {
  id: string;
  pluginName: string;
  priority: number;
  evaluate: (input: { app?: string; step: Record<string, unknown> }) => ComputerGuardrailDecision | Promise<ComputerGuardrailDecision>;
}

export interface ComputerPluginDefinition {
  pluginName: string;
  drivers?: ComputerDriver[];
  grounders?: VisionGrounder[];
  appPacks?: AppSkillPack[];
  guardrails?: ComputerSafetyGuardrail[];
}

export class ComputerExtensionRegistry {
  private drivers: ComputerDriver[] = [];
  private grounders: VisionGrounder[] = [];
  private appPacks: AppSkillPack[] = [];
  private guardrails: ComputerSafetyGuardrail[] = [];

  registerDriver(driver: ComputerDriver): () => void {
    this.drivers = [...this.drivers.filter(d => d.id !== driver.id), driver]
      .sort((a, b) => b.priority - a.priority);
    return () => { this.drivers = this.drivers.filter(d => d.id !== driver.id); };
  }

  registerGrounder(grounder: VisionGrounder): () => void {
    this.grounders = [...this.grounders.filter(g => g.id !== grounder.id), grounder]
      .sort((a, b) => b.priority - a.priority);
    return () => { this.grounders = this.grounders.filter(g => g.id !== grounder.id); };
  }

  registerAppPack(pack: AppSkillPack): () => void {
    this.appPacks = [...this.appPacks.filter(p => p.id !== pack.id), pack]
      .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
    return () => { this.appPacks = this.appPacks.filter(p => p.id !== pack.id); };
  }

  registerGuardrail(guardrail: ComputerSafetyGuardrail): () => void {
    this.guardrails = [...this.guardrails.filter(g => g.id !== guardrail.id), guardrail]
      .sort((a, b) => b.priority - a.priority);
    return () => { this.guardrails = this.guardrails.filter(g => g.id !== guardrail.id); };
  }

  registerPlugin(def: ComputerPluginDefinition): () => void {
    const cleanups: Array<() => void> = [];
    for (const d of def.drivers ?? []) cleanups.push(this.registerDriver(d));
    for (const g of def.grounders ?? []) cleanups.push(this.registerGrounder(g));
    for (const p of def.appPacks ?? []) cleanups.push(this.registerAppPack(p));
    for (const r of def.guardrails ?? []) cleanups.push(this.registerGuardrail(r));
    return () => { for (const fn of cleanups) fn(); };
  }

  unregisterPlugin(pluginName: string): void {
    for (const d of this.drivers) {
      if (d.pluginName === pluginName) d.dispose?.();
    }
    this.drivers = this.drivers.filter(d => d.pluginName !== pluginName);
    this.grounders = this.grounders.filter(g => g.pluginName !== pluginName);
    this.appPacks = this.appPacks.filter(p => p.pluginName !== pluginName);
    this.guardrails = this.guardrails.filter(g => g.pluginName !== pluginName);
  }

  resolveDriver(platform: NodeJS.Platform = process.platform): ComputerDriver | null {
    return this.drivers.find(d => d.platforms.includes(platform)) ?? null;
  }

  listGrounders(): ReadonlyArray<VisionGrounder> {
    return this.grounders;
  }

  /** 按优先级依次尝试已注册的 VisionGrounder，自动执行降级链 (CU-016) */
  async groundWithFallback(query: GroundingQuery): Promise<GroundingResult | null> {
    for (const grounder of this.grounders) {
      try {
        const available = await grounder.isAvailable();
        if (!available) continue;
        const result = await grounder.ground(query);
        if (result && result.ok && (result.elementId !== undefined || (result.dx !== undefined && result.dy !== undefined))) {
          return result;
        }
      } catch {
        /* 单个定位器失败自动无缝降级到下一个 */
      }
    }
    return null;
  }

  matchAppPacks(...appNames: Array<string | undefined>): AppSkillPack[] {
    const joined = appNames.filter(Boolean).join(' ').trim();
    if (!joined) return [];
    return this.appPacks.filter(p => p.appMatch.test(joined));
  }

  async evaluateGuardrails(input: { app?: string; step: Record<string, unknown> }): Promise<ComputerGuardrailDecision> {
    for (const g of this.guardrails) {
      try {
        const res = await g.evaluate(input);
        if (!res.allow) return res;
      } catch { /* ignore faulty guardrail */ }
    }
    return { allow: true };
  }

  getDiagnostics(): {
    drivers: Array<{ id: string; pluginName: string; platforms: NodeJS.Platform[]; priority: number }>;
    grounders: Array<{ id: string; pluginName: string; priority: number }>;
    appPacks: Array<{ id: string; name: string; pluginName: string }>;
    guardrails: Array<{ id: string; pluginName: string }>;
  } {
    return {
      drivers: this.drivers.map(d => ({ id: d.id, pluginName: d.pluginName, platforms: d.platforms, priority: d.priority })),
      grounders: this.grounders.map(g => ({ id: g.id, pluginName: g.pluginName, priority: g.priority })),
      appPacks: this.appPacks.map(p => ({ id: p.id, name: p.name, pluginName: p.pluginName })),
      guardrails: this.guardrails.map(g => ({ id: g.id, pluginName: g.pluginName })),
    };
  }
}

export const computerExtensionRegistry = new ComputerExtensionRegistry();

export function defineComputerPlugin(def: ComputerPluginDefinition): ComputerPluginDefinition {
  return def;
}
