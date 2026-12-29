import { describe, expect, it } from 'vitest';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { isEffectivelyEmptyDir, isInsideDir, pickFreeDir, taskFolderTitle } from '../workTaskDir';

describe('isEffectivelyEmptyDir', () => {
  it('只有 .DS_Store 算空; 有任何别的文件 / 子文件夹不算; 不存在不算', () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'wtd-'));
    expect(isEffectivelyEmptyDir(d)).toBe(true);
    fs.writeFileSync(path.join(d, '.DS_Store'), '');
    expect(isEffectivelyEmptyDir(d)).toBe(true);
    fs.mkdirSync(path.join(d, '附件'));
    expect(isEffectivelyEmptyDir(d)).toBe(false);
    fs.rmSync(d, { recursive: true });
    expect(isEffectivelyEmptyDir(d)).toBe(false);
  });
});

describe('taskFolderTitle', () => {
  it('取首条消息第一行, 最多 16 个字, 截断处不留标点', () => {
    expect(taskFolderTitle('\n  做一份秋季跑步入门的 PPT，给新手看\n第二行')).toBe('秋季跑步入门的 PPT');
    expect(taskFolderTitle('做一份介绍杭州西湖四季风景和周边美食的旅游攻略文档给朋友看')).toBe('介绍杭州西湖四季风景和周边美食');
    expect(taskFolderTitle('写周报。')).toBe('写周报');
    expect(taskFolderTitle('好的，写个周报')).toBe('好的，写个周报');
  });
  it('剥掉客套和来由, 只留做的是什么 (12-12 体验)', () => {
    expect(taskFolderTitle('根据这份产品简介做一份 8 页左右的产品介绍 PPT，给潜在客户看的')).toBe('8 页的产品介绍 PPT');
    expect(taskFolderTitle('帮我整理一下这些发票，按月份汇总')).toBe('整理一下这些发票');
    expect(taskFolderTitle('请写一份季度销售分析报告')).toBe('季度销售分析报告');
    expect(taskFolderTitle('写一个 hello.md，内容是你好')).toBe('hello.md');
  });
  it('查资料类剥掉「查一下」, 超长截在「的」处不切词 (12-12 体验 16d)', () => {
    expect(taskFolderTitle('帮我查一下 2026 年国内新能源车销量前五的品牌，做成一页表格，标上数据出处')).toBe('2026 年国内新能源车销量前五');
    expect(taskFolderTitle('帮我查一下今年国内手机出货量前三的品牌，做成一个简单的网页表格')).toBe('今年国内手机出货量前三的品牌');
    expect(taskFolderTitle('调研一下国内主流的智能手表品牌和价格区间，整理成表')).toBe('国内主流的智能手表品牌和价格区间');
    expect(taskFolderTitle('把 1 英寸到 10 英寸的厘米换算写成一个 csv 文件')).toBe('1 英寸到 10 英寸的厘米换算');
  });
  it('去掉文件名不认的字符和开头的点', () => {
    expect(taskFolderTitle('..a/b:c*d?"e"<f>|g')).toBe('a b c d e f g');
  });
  it('全是空白/符号时退回「任务」', () => {
    expect(taskFolderTitle('   ')).toBe('任务');
    expect(taskFolderTitle('///')).toBe('任务');
  });
});

describe('pickFreeDir', () => {
  it('重名加 (2) (3)', () => {
    const taken = new Set([path.join('/w', '2026-10-14 周报'), path.join('/w', '2026-10-14 周报 (2)')]);
    expect(pickFreeDir('/w', '2026-10-14 周报', (p) => taken.has(p))).toBe(path.join('/w', '2026-10-14 周报 (3)'));
    expect(pickFreeDir('/w', '新的', (p) => taken.has(p))).toBe(path.join('/w', '新的'));
  });
});

describe('isInsideDir', () => {
  it('只认真正的子目录', () => {
    expect(isInsideDir('/a/工作/2026-10-14 x', '/a/工作')).toBe(true);
    expect(isInsideDir('/a/工作', '/a/工作')).toBe(false);
    expect(isInsideDir('/a/工作区', '/a/工作')).toBe(false);
    expect(isInsideDir('/a', '/a/工作')).toBe(false);
  });
});
