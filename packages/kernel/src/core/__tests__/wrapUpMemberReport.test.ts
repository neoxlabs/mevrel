import { describe, expect, it } from 'vitest';
import { beginWrapUp, finishWrapUpTurn, WRAP_UP_ASK_USER_REMINDER, WRAP_UP_REPORT_REMINDER, WRAP_UP_AFTER_BLOCK_REMINDER } from '../runnerWrapUp.js';

function mem() {
  const notes: string[] = [];
  return { notes, appendReminder: (t: string) => { notes.push(t); } };
}

describe('VERIFY-11 收尾 × 有没有 ask_user', () => {
  it('能问用户: 照旧停下问, 只放行 ask_user', () => {
    const m = mem();
    expect(beginWrapUp(m, true, true)).toBe('ask');
    expect(m.notes).toEqual([WRAP_UP_ASK_USER_REMINDER]);
  });

  it('团队成员 (没有 ask_user): 写汇报交回去, 写了字就是正常结尾', () => {
    const m = mem();
    const mode = beginWrapUp(m, true, false);
    expect(mode).toBe('blocked');
    expect(m.notes).toEqual([WRAP_UP_REPORT_REMINDER]);
    expect(m.notes[0]).not.toMatch(/ask_user/);
    expect(m.notes[0]).toMatch(/outside your task/);
    const run = { finalOutput: '', terminate: () => {} };
    expect(finishWrapUpTurn(run, '我改好了 src/money.js; 失败的是 slugify 的测试, 不在我这块。', mode)).toBeNull();
  });

  it('工具被拦的收尾不受影响', () => {
    const m = mem();
    expect(beginWrapUp(m, false, false)).toBe('blocked');
    expect(m.notes).toEqual([WRAP_UP_AFTER_BLOCK_REMINDER]);
  });
});
