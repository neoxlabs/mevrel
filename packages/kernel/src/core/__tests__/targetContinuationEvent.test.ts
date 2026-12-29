import { describe, expect, it } from 'vitest';
import { buildTargetContinuationEvent } from '../runnerEventBuilders.js';

describe('buildTargetContinuationEvent', () => {
  it('emits raw_response_event for desktop divider', () => {
    const event = buildTargetContinuationEvent({
      iteration: 181,
      consecutiveBlocks: 1,
    });
    expect(event.type).toBe('raw_response_event');
    expect(event.event_type).toBe('target.continuation');
    expect(event.data).toEqual({
      type: 'target.continuation',
      iteration: 181,
      consecutive_blocks: 1,
      /* kind 缺省 'target' —— 保持历史行为 */
      kind: 'target',
    });
  });

  it('carries kind=verify so the UI can label the verify gate correctly', () => {
    const event = buildTargetContinuationEvent({
      iteration: 4,
      consecutiveBlocks: 1,
      kind: 'verify',
    });
    expect((event.data as any).kind).toBe('verify');
  });
});
