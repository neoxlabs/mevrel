import { describe, it, expect } from 'vitest';
import { TurnControl, interpretResult } from '../../../../kernel/src/core/turnControl.js';

describe('long-running continuation policy', () => {
  it('uses lifetime counts for telemetry only across all productive gates', () => {
    const turn = new TurnControl();
    const kinds = ['target', 'plan', 'verify', 'stop_hook', 'team_spec', 'unfinished'] as const;
    for (let i = 0; i < 12000; i++) {
      turn.observe(interpretResult({ name: 'write_file', success: true, output: 'ok' }), String(i));
      if (turn.repeatedStall() || turn.admit(kinds[i % kinds.length], false)) throw new Error('stopped at ' + i);
    }
    expect(turn.finish(null, false, false)).toMatchObject({
      continuations: 12000, progress: 12000, gates: { target: 2000, plan: 2000, stop_hook: 2000 },
    });
  });

  it('tracks repeated stalls by cause across reconnects and respects user cancellation', () => {
    const turn = new TurnControl();
    turn.admit('plan', false);
    turn.admit('target', false);
    turn.resume();
    turn.admit('verify', false);
    expect(turn.admit('target', false)).toBeUndefined();
    expect(turn.admit('target', false)).toBeUndefined();
    expect(turn.admit('target', false)).toBe('no_progress');
    expect(turn.admit('target', true)).toBe('interrupted');
    expect(new TurnControl().admit('target', false)).toBeUndefined();
    turn.resume(true);
    expect(turn.admit('target', false)).toBeUndefined();
  });
});
