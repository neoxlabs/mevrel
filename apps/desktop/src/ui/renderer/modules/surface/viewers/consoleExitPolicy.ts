export type ExitPolicy = 'pause' | 'keep';
export const isExitPolicy = (v: unknown): v is ExitPolicy => v === 'pause' || v === 'keep';

export const QUICK_EXIT_MS = 10_000;
export const LOOP_LIMIT = 3;

/** lifetimes = 最近几次「起来到退出」的时长 (含这一次, 新的在后) */
export function onAgentExit(policy: ExitPolicy, action: string | undefined, lifetimes: number[]): 'stay' | 'restart' | 'loop' {
  /* 登录 / 退出登录是一次性的: 跑完就停, 保活也不重开 (不然退出命令会一遍遍跑) */
  if (policy !== 'keep' || action === 'login' || action === 'logout' || action === 'upgrade') return 'stay';
  const tail = lifetimes.slice(-LOOP_LIMIT);
  if (tail.length >= LOOP_LIMIT && tail.every((ms) => ms < QUICK_EXIT_MS)) return 'loop';
  return 'restart';
}
