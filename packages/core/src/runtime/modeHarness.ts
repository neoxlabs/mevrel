import type { Tool } from '@mevrel/kernel/types/index.js';
import { clearSectionCache } from './prompts/sectionRegistry.js';

export interface ModePromptSection {
  /** 段名, 调试和去重用 */
  name: string;
  /** 按语言出文本; 返回空串 / null 不注入 */
  compute: (language: 'zh' | 'en') => string | null;
}

export interface ModeHarness {
  /** 追加到系统提示词的段 (办公正文之后; 所有提示词风格都带, 极简模式也带) */
  promptSections?: ModePromptSection[];
  /** 这个模式多出来的工具 (在模式过滤之后追加, 别的模式看不到) */
  tools?: () => Tool[];
  /** 模块自带的技能目录 (SKILL.md 同内置格式); 技能加载器把它们当内置技能加载, category 由技能自己声明 */
  skillDirs?: string[];
  /** 发行版: 模块技能的烘焙快照 ({ 技能 id: { 相对路径: 内容 } }, 同 core 内置技能快照格式) ——
   *  安装包里不放 SKILL.md 明文 (afterPack 源码泄漏闸)。返回 null = 没有快照 (dev 走 skillDirs) */
  skillSnapshot?: () => Record<string, Record<string, string>> | null;
}

/** 所有报了名的模块技能目录 (skills/registry.ts 加载内置技能时一并加载) */
export function listModeSkillDirs(): string[] {
  return [...HARNESSES.values()].flatMap((h) => h.skillDirs ?? []);
}

/** 所有报了名的模块技能快照 (发行版) */
export function listModeSkillSnapshots(): Array<Record<string, Record<string, string>>> {
  const out: Array<Record<string, Record<string, string>>> = [];
  for (const h of HARNESSES.values()) {
    const snap = h.skillSnapshot?.();
    if (snap && Object.keys(snap).length) out.push(snap);
  }
  return out;
}

const HARNESSES = new Map<string, ModeHarness>();

export function registerModeHarness(mode: string, harness: ModeHarness): void {
  HARNESSES.set(mode, harness);
  /* 报名可能晚于第一次拼提示词, 清掉缓存免得旧段被命中 */
  clearSectionCache();
}

export function getModeHarness(mode: string | null | undefined): ModeHarness | undefined {
  return mode ? HARNESSES.get(mode) : undefined;
}

/** 拼好的模式提示词段 (sections.ts 的 mode-harness 段调用) */
export function buildModeHarnessPrompt(mode: string | null | undefined, language: 'zh' | 'en'): string | null {
  const harness = getModeHarness(mode);
  if (!harness?.promptSections?.length) return null;
  const parts = harness.promptSections
    .map((s) => s.compute(language)?.trim())
    .filter((t): t is string => !!t);
  return parts.length ? parts.join('\n\n') : null;
}

/** 这个模式额外的工具; 名字跟已有工具撞了就不加 (已有的优先, 模块不能顶掉内置工具) */
export function appendModeTools(mode: string | null | undefined, tools: Tool[]): Tool[] {
  const extra = getModeHarness(mode)?.tools?.() ?? [];
  if (!extra.length) return tools;
  const names = new Set(tools.map((t) => t.name));
  return [...tools, ...extra.filter((t) => !names.has(t.name))];
}

/** 测试用 */
export function resetModeHarnesses(): void {
  HARNESSES.clear();
  clearSectionCache();
}
