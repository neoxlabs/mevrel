import { describe, expect, it } from 'vitest';
import { parseCodebuddyModels } from '../workbuddyModels.js';

describe('C-17 WorkBuddy 模型清单从 --help 取', () => {
  it('取 --model 那行括号里的', () => {
    const help = [
      '  --permission-mode <mode>   Default permission mode',
      '  --model <model>            Model for the current session. Please provide the model ID. Currently supported: (hy4-preview, hy3, deepseek-v4.1-flash, glm-5.3, kimi-k3-2)',
      '  --fallback-model <model>   Model to switch to automatically',
    ].join('\n');
    expect(parseCodebuddyModels(help)).toEqual(['hy4-preview', 'hy3', 'deepseek-v4.1-flash', 'glm-5.3', 'kimi-k3-2']);
  });
  it('没有那行 / 格式变了 → 空 (调用方用兜底清单)', () => {
    expect(parseCodebuddyModels('Usage: codebuddy [options]')).toEqual([]);
    expect(parseCodebuddyModels('  --model <model>  Model for the session')).toEqual([]);
  });
});
