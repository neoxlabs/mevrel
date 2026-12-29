/**
 * @mevrel/sdk — Public Pluggable Computer Use & Vision Grounder Plugin SDK (Wave 9 · CU-001 ~ CU-016)
 *
 * Clean zero-runtime-overhead TypeScript contracts enabling external developers to author:
 *  - Custom OS ComputerDrivers (Wayland, Android ADB, iOS Simulator, Remote VNC/RDP)
 *  - Custom VisionGrounders (UI-TARS, Qwen-VL, OmniParser, DeepSeek V4.1 Flash)
 *  - Domain AppSkillPacks (Photoshop, Blender, SAP, ERP, Custom Electron apps)
 *  - Safety Guardrails (enterprise DLP, payment protection, audit policies)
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
  platforms: Array<'darwin' | 'win32' | 'linux' | '*'>;
  priority?: number;
  capabilities: DriverCapabilities;
  request(req: Record<string, unknown>, timeoutMs?: number): Promise<Record<string, unknown>>;
  dispose?(): Promise<void> | void;
}

export interface GroundableElement {
  id: number;
  role: string;
  label: string;
  roleDesc?: string;
  actionable?: boolean;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
}

export interface GroundingQuery {
  targetDesc: string;
  app?: string;
  screenshotPath?: string;
  elements?: GroundableElement[];
  windowFrame?: { x: number; y: number; w: number; h: number };
}

export interface GroundingResult {
  ok: boolean;
  grounderId: string;
  elementId?: number;
  dx?: number;
  dy?: number;
  confidence: number;
  reason?: string;
}

export interface VisionGrounder {
  id: string;
  pluginName: string;
  priority?: number;
  isAvailable?(): boolean;
  ground(query: GroundingQuery): Promise<GroundingResult | null>;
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
  hint?: string;
}

export interface ComputerSafetyGuardrail {
  id: string;
  pluginName: string;
  priority?: number;
  evaluate(ctx: {
    app?: string;
    action: string;
    text?: string;
    key?: string;
    modifiers?: string[];
    dx?: number;
    dy?: number;
  }): ComputerGuardrailDecision | Promise<ComputerGuardrailDecision>;
}

export interface ComputerPluginDefinition {
  pluginName: string;
  version?: string;
  drivers?: ComputerDriver[];
  grounders?: VisionGrounder[];
  appSkillPacks?: AppSkillPack[];
  guardrails?: ComputerSafetyGuardrail[];
}

/** Declarative helper for third-party Computer Use plugin authors */
export function defineComputerPlugin(def: ComputerPluginDefinition): ComputerPluginDefinition {
  return def;
}
