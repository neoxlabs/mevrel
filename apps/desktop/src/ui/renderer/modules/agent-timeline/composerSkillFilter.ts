/**
 * composerSkillFilter — 输入框技能面板 / 斜杠菜单的按模式筛选
 *
 * - 列出用户 / 项目 / 插件技能与内置技能; 再按当前模式的可见类别过滤
 * - 清洗混入中文描述里的双语英文尾巴 (如 "。Use for ...")
 */
import { defaultIsZh } from '../../hooks/useI18n';

export interface MiniSkillRow {
  id: string;
  name: string;
  description: string;
  category?: string;
  source: string;
}

const SKILL_CATEGORY_ZH: Record<string, string> = {
  content: '内容',
  code: '编码',
  data: '数据',
  design: '设计',
  office: '办公',
  research: '调研',
  creative: '创作',
  knowledge: '知识',
  custom: '自定义',
  agent: 'Agent',
  browser: '浏览器',
};

const SKILL_CATEGORY_EN: Record<string, string> = {
  content: 'Content', code: 'Code', data: 'Data', design: 'Design', office: 'Office', research: 'Research',
  creative: 'Creative', knowledge: 'Knowledge', custom: 'Custom', agent: 'Agent', browser: 'Browser',
};

export function skillCategoryLabel(category: string | null | undefined, isZh = defaultIsZh()): string | undefined {
  if (!category) return undefined;
  const key = String(category).trim().toLowerCase();
  return (isZh ? SKILL_CATEGORY_ZH : SKILL_CATEGORY_EN)[key] ?? key;
}

export function cleanSkillDescription(raw: string, isZh: boolean): string {
  const text = (raw ?? '').trim();
  if (!text) return '';
  if (!isZh) return text;
  /* 去掉混入的双语英文提示词尾巴 (如 "。Use for reporting to a manager...") */
  return text.replace(/[。.!]\s*Use\s+(?:for|when|to)\b[\s\S]*$/i, '').trim();
}

export function filterComposerSkills(
  list: any[],
  opts: {
    isZh: boolean;
    isSkillVisibleForMode: (category: string | null | undefined) => boolean;
  },
): MiniSkillRow[] {
  const { isZh, isSkillVisibleForMode } = opts;
  return (list ?? [])
    .filter((s: any) => {
      const cat = String(s.metadata?.neox?.category ?? '').toLowerCase();
      return isSkillVisibleForMode(cat);
    })
    .map((s: any) => ({
      id: s.id,
      name: s.metadata?.name ?? s.id,
      description: cleanSkillDescription(
        isZh
          ? (s.metadata?.description ?? s.metadata?.description_en ?? '')
          : (s.metadata?.description_en ?? s.metadata?.description ?? ''),
        isZh,
      ),
      category: skillCategoryLabel(s.metadata?.neox?.category, isZh),
      source: s.source ?? 'builtin',
    }));
}
