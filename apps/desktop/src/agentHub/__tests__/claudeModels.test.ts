import { describe, expect, it } from 'vitest';
import { pickClaudeModels } from '../claudeModels.js';

describe('pickClaudeModels', () => {
  it('Fable / Opus / Sonnet / Haiku 分组, 新的在前; 去掉只有大版本的、带日期的、3 代、怪版本号', () => {
    const out = pickClaudeModels([
      'claude-opus-4-7', 'claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-4-6', 'claude-haiku-4-5-20251001',
      'claude-fable-5-2', 'claude-fable-5-1', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-sonnet-3-7', 'claude-haiku-3-55', 'claude-opus-4-6', 'claude-opus-5-5',
    ]);
    expect(out.map((m) => m.id)).toEqual([
      'claude-fable-5-2', 'claude-fable-5-1',
      'claude-opus-5-5', 'claude-opus-4-7', 'claude-opus-4-6',
      'claude-sonnet-5-5', 'claude-sonnet-4-6',
      'claude-haiku-5-5',
    ]);
    expect(out[2]).toEqual({ id: 'claude-opus-5-5', family: 'opus', label: 'Opus 5.5' });
  });
});
