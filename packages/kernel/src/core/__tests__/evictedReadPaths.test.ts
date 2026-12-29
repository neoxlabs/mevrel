import { describe, it, expect } from 'vitest';
import { findEvictedReadPaths } from '../runnerCompressionUtils.js';

const readCall = (id: string, filePath: string) => ({
  role: 'assistant' as const,
  content: '',
  tool_calls: [{
    id,
    type: 'function' as const,
    function: { name: 'readfile', arguments: JSON.stringify({ file_path: filePath }) },
  }],
});
const readResult = (id: string, content: string) => ({
  role: 'tool' as const,
  content,
  tool_call_id: id,
} as any);

describe('findEvictedReadPaths', () => {
  it('内容被清空 (microCompact 去重) → 该文件要作废', () => {
    const before = [readCall('c1', '/w/a.ts'), readResult('c1', 'full content here')];
    const after = [readCall('c1', '/w/a.ts'), readResult('c1', '[Previous tool result cleared]')];
    expect(findEvictedReadPaths(before, after)).toEqual(['/w/a.ts']);
  });

  it('整条消息被丢掉 (LLM 摘要/折叠) → 该文件要作废', () => {
    const before = [readCall('c1', '/w/a.ts'), readResult('c1', 'full content')];
    expect(findEvictedReadPaths(before, [])).toEqual(['/w/a.ts']);
  });

  it('被截断 (snip) 也算挤掉 —— 模型看不到全文了', () => {
    const before = [readCall('c1', '/w/a.ts'), readResult('c1', 'A'.repeat(100))];
    const after = [readCall('c1', '/w/a.ts'), readResult('c1', 'A'.repeat(20) + '[... snipped ...]')];
    expect(findEvictedReadPaths(before, after)).toEqual(['/w/a.ts']);
  });

  it('内容原样保留 → 不作废 (别白让模型重读)', () => {
    const msgs = [readCall('c1', '/w/a.ts'), readResult('c1', 'unchanged')];
    expect(findEvictedReadPaths(msgs, [...msgs])).toEqual([]);
  });

  it('只动了别的文件 → 只作废被动的那个', () => {
    const before = [
      readCall('c1', '/w/a.ts'), readResult('c1', 'AAA'),
      readCall('c2', '/w/b.ts'), readResult('c2', 'BBB'),
    ];
    const after = [
      readCall('c1', '/w/a.ts'), readResult('c1', 'AAA'),
      readCall('c2', '/w/b.ts'), readResult('c2', '[cleared]'),
    ];
    expect(findEvictedReadPaths(before, after)).toEqual(['/w/b.ts']);
  });

  it('同一文件多次读, 任一次被挤掉就作废 (去重后只报一次)', () => {
    const before = [
      readCall('c1', '/w/a.ts'), readResult('c1', 'v1'),
      readCall('c2', '/w/a.ts'), readResult('c2', 'v2'),
    ];
    const after = [
      readCall('c1', '/w/a.ts'), readResult('c1', '[cleared]'),
      readCall('c2', '/w/a.ts'), readResult('c2', 'v2'),
    ];
    expect(findEvictedReadPaths(before, after)).toEqual(['/w/a.ts']);
  });

  it('非读工具的结果被压缩 → 不关账本的事', () => {
    const shellCall = {
      role: 'assistant' as const, content: '',
      tool_calls: [{ id: 's1', type: 'function' as const,
        function: { name: 'execute_shell', arguments: JSON.stringify({ command: 'ls' }) } }],
    };
    const before = [shellCall, readResult('s1', 'lots of output')];
    const after = [shellCall, readResult('s1', '[cleared]')];
    expect(findEvictedReadPaths(before, after)).toEqual([]);
  });

  it('压根没有读记录 → 空数组 (快路径, 不白算)', () => {
    expect(findEvictedReadPaths([], [])).toEqual([]);
  });
});
