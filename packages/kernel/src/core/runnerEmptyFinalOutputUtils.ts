import { cliLogger } from '../platform/cliLogger.js';
import type { RawResponseStreamEvent } from '../types/index.js';
import { buildEmptyFinalOutputRecoveryEvent } from './runnerEventBuilders.js';
import { buildEvidenceRequiredPrompt } from './runnerHintUtils.js';

type MemoryLike = {
  appendReminder: (text: string) => void;
};

export function handleEmptyFinalOutputRecovery(options: {
  fullContent: string;
  finishReason?: string;
  textOnlyStreakCount: number;
  totalToolCalls: number;
  modelProfileId?: string;
  memory: MemoryLike;
}): {
  shouldContinue: boolean;
  textOnlyStreakCount: number;
  event?: RawResponseStreamEvent;
} {
  if (
    options.fullContent.trim()
    || options.textOnlyStreakCount >= 2
  ) {
    return {
      shouldContinue: false,
      textOnlyStreakCount: options.textOnlyStreakCount,
    };
  }

  const nextStreak = options.textOnlyStreakCount + 1;
  cliLogger.warn('EMPTY_STOP', `Blocked empty final output (totalToolCalls=${options.totalToolCalls})`, {
    profile: options.modelProfileId,
    finishReason: options.finishReason,
    streak: nextStreak,
    totalToolCalls: options.totalToolCalls,
  });
  options.memory.appendReminder(buildEvidenceRequiredPrompt('empty_final_output'));

  return {
    shouldContinue: true,
    textOnlyStreakCount: nextStreak,
    event: buildEmptyFinalOutputRecoveryEvent({
      finishReason: options.finishReason,
      streak: nextStreak,
      totalToolCalls: options.totalToolCalls,
    }),
  };
}
