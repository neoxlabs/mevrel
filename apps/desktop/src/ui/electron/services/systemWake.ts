
let lastResumeAt = 0;

export function noteSystemResume(now = Date.now()): void {
  lastResumeAt = now;
}

/** 从 since 到现在之间系统睡过又醒了 */
export function systemResumedSince(since: number): boolean {
  return lastResumeAt > since;
}
