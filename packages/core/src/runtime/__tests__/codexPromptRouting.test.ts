import { describe, it, expect } from 'vitest';
import { buildInstructions } from '../systemPrompt.js';

const CODEX_MARKER = 'You are Codex, based on GPT-5';

describe('codex prompt routing by provider path', () => {
  it('official openai-responses protocol → codex instructions', () => {
    const prompt = buildInstructions({
      workDir: '/tmp/x',
      model: 'gpt-5.5',
      protocol: 'openai-responses',
    });
    expect(prompt).toContain(CODEX_MARKER);
  });

  it('third-party chat-completions proxy running gpt-5 → layered (no codex)', () => {
    const prompt = buildInstructions({
      workDir: '/tmp/x',
      model: 'gpt-5.5',
      protocol: 'openai',
      baseUrl: 'https://my-proxy.example.com/v1',
    });
    expect(prompt).not.toContain(CODEX_MARKER);
  });

  it('official api.openai.com base with openai protocol → codex ok', () => {
    const prompt = buildInstructions({
      workDir: '/tmp/x',
      model: 'gpt-5.5',
      protocol: 'openai',
      baseUrl: 'https://api.openai.com/v1',
    });
    expect(prompt).toContain(CODEX_MARKER);
  });

  it('explicit useCodexStyle still wins regardless of provider', () => {
    const prompt = buildInstructions({
      workDir: '/tmp/x',
      model: 'gpt-5.5',
      protocol: 'openai',
      baseUrl: 'https://my-proxy.example.com/v1',
      useCodexStyle: true,
    });
    expect(prompt).toContain(CODEX_MARKER);
  });
});
