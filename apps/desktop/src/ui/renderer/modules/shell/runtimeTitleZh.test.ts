import { describe, it, expect } from 'vitest';
import { zhRuntimeTitle } from './runtimeTitleZh';

describe('zhRuntimeTitle', () => {
  it('读文件完成标题翻成中文 (11-12 巡检: 胶囊步骤里是「101 lines read」)', () => {
    expect(zhRuntimeTitle('src/a.ts — 101 lines read')).toBe('读取 src/a.ts · 101 行');
    expect(zhRuntimeTitle('101 lines read')).toBe('读取 101 行');
    expect(zhRuntimeTitle('📖 101 lines read')).toBe('读取 101 行');
  });
  it('按需工具入口不露英文 (11-12 巡检: 侧栏写「Call tool」)', () => {
    expect(zhRuntimeTitle('Call tool')).toBe('使用工具');
    expect(zhRuntimeTitle('Executing call_tool')).toBe('使用工具');
  });
  it('常见命令翻成动作, 不摆原文 (11-12 巡检 #29)', () => {
    expect(zhRuntimeTitle('Running: cd games && npm install 2>&1')).toBe('安装依赖');
    expect(zhRuntimeTitle('Running: npm run dev')).toBe('启动服务');
    expect(zhRuntimeTitle('Running: ls -la games')).toBe('查看目录');
    expect(zhRuntimeTitle('Running: wc -l snake.html')).toBe('统计行数');
    expect(zhRuntimeTitle('Running: dir /a /s')).toBe('运行命令');
  });
  it('已有规则不变', () => {
    expect(zhRuntimeTitle('Running: some-tool --x')).toBe('运行命令');
    expect(zhRuntimeTitle('Reading 3 files')).toBe('读取 3 个文件');
  });
});
