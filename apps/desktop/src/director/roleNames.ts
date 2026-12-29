
const ROLE_ALIAS: Record<string, string> = {
  计划: 'plan', 规划: 'plan', 方案: 'plan', planning: 'plan', planner: 'plan',
  实现: 'implement', 编码: 'implement', 开发: 'implement', 写代码: 'implement', code: 'implement', coding: 'implement', build: 'implement', impl: 'implement', 执行: 'implement',
  前端: 'frontend', ui: 'frontend',
  测试: 'test', 补测试: 'test', 写测试: 'test', tests: 'test', testing: 'test',
  审查: 'review', 评审: 'review', 代码审查: 'review', reviewer: 'review', 'code review': 'review', 审核: 'review',
  文档: 'docs', doc: 'docs', documentation: 'docs',
  修复: 'fix', 修bug: 'fix', bugfix: 'fix', 改错: 'fix',
  科研: 'science', 研究: 'science', research: 'science',
  全部: 'all', 所有: 'all', 全都: 'all',
};

export const roleKey = (r: string): string => {
  const t = r.trim().toLowerCase();
  return ROLE_ALIAS[t] ?? t;
};

/** 两个角色名是不是同一个角色 (「实现」=「写代码」=「implement」) */
export const sameRole = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase() || roleKey(a) === roleKey(b);
