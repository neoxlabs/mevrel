/** ⌘K 命令打分 / 挑选 (11-29 清单 9.2) */
import { describe, it, expect } from 'vitest';
import { rankCommands, scoreCommand, type PaletteCommand } from '../paletteCommands';

const c = (id: string, group: PaletteCommand['group'], title: string, keywords?: string): PaletteCommand => ({ id, group, title, keywords, run: () => {} });

describe('scoreCommand', () => {
  it('每个词都要命中; 标题开头 > 词首 > 包含 > 关键词', () => {
    expect(scoreCommand({ title: '黑玻璃' }, '白')).toBe(0);
    expect(scoreCommand({ title: 'Claude Code' }, 'cl')).toBeGreaterThan(scoreCommand({ title: 'Open Claude' }, 'cl'));
    expect(scoreCommand({ title: 'Open Claude' }, 'cl')).toBeGreaterThan(scoreCommand({ title: 'xclaude' }, 'cl'));
    expect(scoreCommand({ title: '黑玻璃', keywords: 'obsidian dark theme' }, 'dark')).toBeGreaterThan(0);
    expect(scoreCommand({ title: 'Claude Code' }, 'claude x')).toBe(0);
  });
});

describe('rankCommands', () => {
  const cmds = [
    c('new', 'action', '新建对话', 'new chat'),
    ...Array.from({ length: 8 }, (_, i) => c(`s${i}`, 'session', `主题调研 ${i}`)),
    c('p1', 'project', 'Neox'),
    c('h0', 'hub', '打开 Agent Hub', 'hub'),
    c('h1', 'hub', 'Claude Code', 'agent hub'),
    c('t1', 'theme', '主题 · 黑玻璃', 'theme obsidian dark'),
  ];
  it('空查询: 操作 + 最近会话 5 + 项目 (Hub / 端口打字才出, 12-04 对标 Codex)', () => {
    const r = rankCommands(cmds, '');
    expect(r.map((x) => x.id)).toEqual(['new', 's0', 's1', 's2', 's3', 's4', 'p1']);
  });
  it('底部页签只看一类: 会话页签列出全部会话', () => {
    expect(rankCommands(cmds, '', 8, 'session')).toHaveLength(8);
    expect(rankCommands(cmds, '3', 8, 'session').map((x) => x.id)).toEqual(['s3']);
  });
  it('有查询: 会话最多 5 条, 不把命令挤掉', () => {
    const r = rankCommands(cmds, '主题');
    expect(r.filter((x) => x.group === 'session')).toHaveLength(5);
    expect(r.some((x) => x.id === 't1')).toBe(true);
  });
  it('英文别名也能搜到', () => {
    expect(rankCommands(cmds, 'obsidian').map((x) => x.id)).toEqual(['t1']);
    expect(rankCommands(cmds, 'claude')[0].id).toBe('h1');
  });
});
