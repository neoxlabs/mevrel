import { describe, it, expect } from 'vitest';
import { resumeSupported, withResume } from '../resume.js';

describe('withResume (E-02)', () => {
  it('Codex: resume 子命令插在 exec 选项之后、prompt 之前', () => {
    expect(withResume('codex', ['exec', '--json', '--full-auto', '--model', 'gpt-5.5', '改一下'], 'th_123456'))
      .toEqual(['exec', '--json', '--full-auto', '--model', 'gpt-5.5', 'resume', 'th_123456', '改一下']);
  });
  it('Claude / agy / OpenCode 各自的写法', () => {
    expect(withResume('claude_code', ['-p', 'x', '--output-format', 'stream-json'], 'sess-abcd')).toEqual(['-p', 'x', '--output-format', 'stream-json', '--resume', 'sess-abcd']);
    expect(withResume('antigravity', ['-p', 'x'], 'conv-1234')).toEqual(['-p', 'x', '--conversation', 'conv-1234']);
    expect(withResume('opencode', ['run', '--format', 'json', 'x'], 'ses_9999')).toEqual(['run', '--session', 'ses_9999', '--format', 'json', 'x']);
    expect(withResume('workbuddy', ['-p', 'x', '--output-format', 'stream-json'], 'cb-sess-1')).toEqual(['-p', 'x', '--output-format', 'stream-json', '--resume', 'cb-sess-1']);
  });
  it('不支持的家 / 可疑 id / 形状不对 → null (走交接包)', () => {
    expect(withResume('pi', ['x'], 'abcd1234')).toBeNull();
    expect(resumeSupported('deepseek_harness')).toBe(false);
    expect(withResume('codex', ['exec', 'x'], 'a; rm -rf /')).toBeNull();
    expect(withResume('codex', ['run', 'x'], 'abcd1234')).toBeNull();
  });
});
