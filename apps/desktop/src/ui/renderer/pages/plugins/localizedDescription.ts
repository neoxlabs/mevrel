
export interface LocalizablePlugin {
  description?: string;
  descriptionZh?: string | null;
  displayName?: string;
  i18n?: Record<string, { description?: string; displayName?: string } | undefined>;
}

function normalizeLegacyBrandText(text: string): string {
  return text
    .replace(/@neox\b/gi, '@mevrel')
    .replace(/\bNeox\b/g, 'Mevrel');
}

export function localizedDescription(p: LocalizablePlugin, language: string): string {
  const lang = String(language || '').trim();
  const base = lang.split('-')[0]!.toLowerCase();
  const i18n = p.i18n ?? {};
  const hit = i18n[lang]?.description ?? i18n[base]?.description;
  if (hit) return normalizeLegacyBrandText(hit);
  if (base === 'zh' && p.descriptionZh) return normalizeLegacyBrandText(p.descriptionZh);
  return normalizeLegacyBrandText(p.description ?? '');
}

/** 插件显示名: 顶层 displayName → i18n[语言].displayName, 取不到返回空 (调用方退回包名) */
export function localizedDisplayName(p: LocalizablePlugin, language: string): string {
  const lang = String(language || '').trim();
  const base = lang.split('-')[0]!.toLowerCase();
  const i18n = p.i18n ?? {};
  const hit = p.displayName ?? i18n[lang]?.displayName ?? i18n[base]?.displayName;
  return typeof hit === 'string' ? hit.trim() : '';
}

/** 所有语言的描述 —— 搜索要中英文都能搜到, 不能只搜当前界面语言那一份 */
export function allDescriptions(p: LocalizablePlugin): string[] {
  const out = [p.description, p.descriptionZh ?? undefined, ...Object.values(p.i18n ?? {}).map((v) => v?.description)];
  return out.filter((s): s is string => typeof s === 'string' && s.length > 0);
}

const BRAND_CASE: Record<string, string> = { github: 'GitHub', gitlab: 'GitLab', arxiv: 'arXiv', openai: 'OpenAI', pdf: 'PDF', mcp: 'MCP', api: 'API' };

/** 界面上显示的插件名: 有本地化显示名用它; 没有就把包名 image-tools 排成 Image Tools, 不露 kebab 包名 */
export function pluginShownName(p: LocalizablePlugin & { name: string; title?: string }, language: string): string {
  const hit = localizedDisplayName(p, language) || (p.title ?? '').trim();
  if (hit) return hit;
  return p.name.split(/[-_]+/).filter(Boolean)
    .map((w) => BRAND_CASE[w.toLowerCase()] ?? (w.charAt(0).toUpperCase() + w.slice(1)))
    .join(' ');
}
