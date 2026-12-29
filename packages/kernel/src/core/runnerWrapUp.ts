import { cliLogger } from '../platform/cliLogger.js';
import type { StopReason } from './runTrackers.js';

export const WRAP_UP_AFTER_BLOCK_REMINDER = [
  '<system-reminder>',
  'The last tool call was blocked by a safety guard (repeated identical calls, or a high-risk action), and this turn is ending. Do not call any more tools — they will not run.',
  'Write your final reply to the user now: what is done (with the evidence you already have), what is not done, what got in the way, and the concrete next step you would take.',
  'Do not pretend the blocked step succeeded.',
  '</system-reminder>',
].join('\n');

/** VERIFY-11 的收尾提醒: 不是"工具被拦", 而是"同一个测试错第 3 次, 别再自己硬试" */
export const WRAP_UP_ASK_USER_REMINDER = [
  '<system-reminder>',
  'The same test failure has now happened three times. Stop editing code and stop re-running tests.',
  'Call ask_user once with one concrete question for the user: which test/assertion is failing (quote the key error line), what you already tried, and what you need them to decide (e.g. is the implementation wrong, or is the test expectation out of date?).',
  'Do not claim the tests pass.',
  '</system-reminder>',
].join('\n');

/**
 * 同一个测试错第 3 次, 但这个 runner 没有 ask_user (团队成员: 问用户是统筹的事) —— 写一份汇报交回去。
 *
 * 12-15 真跑: 三个成员并行改各自的文件, 都跑了全量 npm test, 别人的文件还没写完, 同一条失败连出三次 →
 * 收尾轮让它们调 ask_user, 而成员根本没有这个工具, 调用被丢掉、一个字没写 → 报成「系统错误」,
 * 三个人都「没做成」(其实各自的文件已经写好)。成员该做的是把情况说清楚交给统筹。
 */
export const WRAP_UP_REPORT_REMINDER = [
  '<system-reminder>',
  'The same test failure has now happened three times. Stop editing code and stop re-running tests — this turn is ending and further tool calls will not run.',
  'Write your final report for whoever assigned you this task: what you changed, which test/assertion keeps failing (quote the key error line), whether that failure is in your own files or in files outside your task (teammates may still be working on those), and what you think should happen next.',
  'Do not claim the tests pass.',
  '</system-reminder>',
].join('\n');

/** "停下问用户"的收尾轮里允许真正执行的工具 (问用户这件事必须落地) */
export const WRAP_UP_ASK_USER_ALLOWED: ReadonlySet<string> = new Set(['ask_user']);

/** Explicit mode carried by the generator across yield and await boundaries. */
export type WrapUpMode = false | 'ask' | 'blocked';

/**
 * @param canAskUser 这个 runner 有没有 ask_user。没有 (团队成员) 时「问用户」的收尾改成写汇报 (WRAP_UP_REPORT_REMINDER),
 *   按不带工具的收尾轮走 —— 写了字就是正常结尾。
 */
export function beginWrapUp(
  memory: { appendReminder(text: string): void },
  askUser = false,
  canAskUser = true,
): WrapUpMode {
  if (askUser && !canAskUser) {
    cliLogger.warn('RUNNER', '[VERIFY-11] same test failure x3, no ask_user here (team member) — one tool-less turn to report back, then stop');
    memory.appendReminder(WRAP_UP_REPORT_REMINDER);
    return 'blocked';
  }
  cliLogger.warn('RUNNER', askUser
    ? '[VERIFY-11] same test failure x3 — one wrap-up turn that asks the user, then stop'
    : '[ORCHESTRATE] terminateLoop flagged by a blocked tool — one tool-less wrap-up turn, then stop');
  memory.appendReminder(askUser ? WRAP_UP_ASK_USER_REMINDER : WRAP_UP_AFTER_BLOCK_REMINDER);
  return askUser ? 'ask' : 'blocked';
}

/**
 * 收尾轮里模型仍发了工具调用 (原生或正文里的 DSML) → 原地清空, 不执行。
 *
 * allow 例外 (VERIFY-11): "停下问用户"的收尾轮必须让 ask_user 真的执行 —— 否则模型
 * 写了问题却被丢掉, 用户什么也看不到, 比不停还糟。只放行明确点名的工具。
 */
export function dropWrapUpToolCalls(wrapUpTurn: WrapUpMode, toolCalls: unknown[], allow?: ReadonlySet<string>): void {
  if (!wrapUpTurn || toolCalls.length === 0) return;
  const allowSet = allow ?? (wrapUpTurn === 'ask' ? WRAP_UP_ASK_USER_ALLOWED : undefined);
  if (allowSet && allowSet.size > 0) {
    const kept = (toolCalls as Array<{ function?: { name?: string } }>).filter(
      (tc) => tc?.function?.name && allowSet.has(tc.function.name),
    );
    if (kept.length !== toolCalls.length) {
      cliLogger.warn('RUNNER', `[wrap-up] 收尾轮丢弃 ${toolCalls.length - kept.length} 个工具调用 (只放行 ${[...allowSet].join(', ')})`);
      toolCalls.length = 0;
      (toolCalls as unknown[]).push(...kept);
    }
    return;
  }
  cliLogger.warn('RUNNER', `[wrap-up] 收尾轮仍发出 ${toolCalls.length} 个工具调用, 丢弃不执行`);
  toolCalls.length = 0;
}

/**
 * 收尾轮的结束: 不再走任何"继续"护栏, 模型说了什么就是什么。
 * 一个字都没说才报错 —— 至少让界面说明为什么停, 不许静默结束。
 */
export function finishWrapUpTurn(
  run: { finalOutput?: string; terminate(reason: StopReason): void },
  fullContent: string,
  mode: WrapUpMode,
): { type: 'error'; error: string } | null {
  run.finalOutput = fullContent;
  if (fullContent.trim()) return null;
  /* VERIFY-11: 问用户的收尾轮没问出来, 至少如实说清停在哪 —— 不能报成"工具被拦" */
  if (mode === 'ask') {
    run.terminate('tool_blocked');
    return {
      type: 'error',
      error: 'Stopped: the same test failure kept repeating, and the agent did not ask the user what to do next.',
    };
  }
  run.terminate('tool_blocked');
  return {
    type: 'error',
    error: 'Stopped: a tool was blocked (repeated identical calls or a high-risk action), and the agent did not report where it got to.',
  };
}
