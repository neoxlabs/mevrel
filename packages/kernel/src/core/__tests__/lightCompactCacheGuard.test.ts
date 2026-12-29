import { describe, it, expect, beforeEach } from 'vitest';
import { ShortTermMemory } from '../../memory/shortterm.js';
import { compressContextWindow } from '../runnerCompressionUtils.js';
import { resetCircuitBreaker, releaseCompactLock } from '../autoCompactGuard.js';
import type { Message } from '../../types/index.js';

function makeSession(oldToolChars: number, recentTurns = 18): Message[] {
  const msgs: Message[] = [
    { role: 'system', content: 'You are Mevrel.' },
    { role: 'user', content: '查一下这个问题' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'old-1', type: 'function', function: { name: 'execute_shell', arguments: '{"command":"ls"}' } }] } as any,
    { role: 'tool', tool_call_id: 'old-1', name: 'execute_shell', content: 'x'.repeat(oldToolChars) } as any,
  ];
  for (let i = 0; i < recentTurns; i++) {
    msgs.push({ role: 'assistant', content: `step ${i} ` + 'a'.repeat(3000) });
    msgs.push({ role: 'user', content: `ok ${i}` });
  }
  return msgs;
}

describe('light compaction prompt-cache ROI guard', () => {
  beforeEach(() => { releaseCompactLock(); resetCircuitBreaker(); });

  it('skips mutating history when light mode would only save a tiny crumb (<8K / <12%)', async () => {
    const memory = new ShortTermMemory();
    for (const m of makeSession(1_200)) memory.add(m);
    const before = memory.getMessagesForLLM();

    const res = await compressContextWindow({
      mode: 'light',
      maxInputTokens: 120_000,
      contextWindow: 128_000,
      iteration: 20,
      memory,
      unifiedCompressor: {} as any,
      compressionMode: 'sync',
      trigger: 'auto',
      maxTurnAge: 15,
      logInfo: () => {},
      logDebug: () => {},
    });

    expect(res).toBeNull();
    /* History must stay byte-identical so the upstream prompt cache stays warm */
    expect(memory.getMessagesForLLM()).toEqual(before);
  });

  it('commits light compaction when savings are large enough to justify cache rebuild', async () => {
    const memory = new ShortTermMemory();
    for (const m of makeSession(48_000)) memory.add(m);

    const res = await compressContextWindow({
      mode: 'light',
      maxInputTokens: 120_000,
      contextWindow: 128_000,
      iteration: 20,
      memory,
      unifiedCompressor: {} as any,
      compressionMode: 'sync',
      trigger: 'auto',
      maxTurnAge: 15,
      logInfo: () => {},
      logDebug: () => {},
    });

    expect(res).not.toBeNull();
    expect(res!.savedTokens).toBeGreaterThan(8_000);
    expect(String(memory.getMessagesForLLM()[3].content)).toContain('Old tool result cleared');
  });
});
