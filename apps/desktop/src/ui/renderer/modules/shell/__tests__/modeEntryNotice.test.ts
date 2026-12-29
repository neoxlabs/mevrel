import { describe, expect, it } from 'vitest';
import { noticeAccepted } from '../ModeEntryNotice';

describe('第一次进模式的告知 (审查 #22)', () => {
  it('同意过这一版才不再问; 版本变了再问', () => {
    expect(noticeAccepted(null, '2026-11-19')).toBe(false);
    expect(noticeAccepted('2026-11-19', '2026-11-19')).toBe(true);
    expect(noticeAccepted('2026-10-01', '2026-11-19')).toBe(false);
  });
});
