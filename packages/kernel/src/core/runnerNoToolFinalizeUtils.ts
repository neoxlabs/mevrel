import type { StreamEvent } from '../types/index.js';
import { runOutputGuardrailsWithEvents } from './runnerGuardrailUtils.js';
import { logNoToolLoopExit } from './runnerLoggingUtils.js';
import { processStructuredOutput } from './runnerStructuredOutputUtils.js';
import { buildMessageOutputCreatedEvent } from './runnerEventBuilders.js';

type MemoryLike = {
  appendReminder: (text: string) => void;
};

export async function finalizeNoToolResponse(options: {
  fullContent: string;
  finishReason?: string;
  toolCallCount: number;
  totalToolCalls: number;
  iteration: number;
  textOnlyStreakCount: number;
  structuredValidator?: any;
  structuredOutputName?: string;
  outputGuardrails: any[];
  context: any;
  agentName: string;
  memory: MemoryLike;
}): Promise<{
  shouldContinue: boolean;
  finalOutput: string;
  events: StreamEvent[];
}> {
  const events: StreamEvent[] = [];

  if (options.fullContent) {
    events.push(buildMessageOutputCreatedEvent(options.fullContent));
  }

  logNoToolLoopExit({
    finishReason: options.finishReason,
    fullContent: options.fullContent,
    toolCallCount: options.toolCallCount,
    iteration: options.iteration,
    textOnlyStreakCount: options.textOnlyStreakCount,
  });

  const structuredResult = processStructuredOutput({
    fullContent: options.fullContent,
    validator: options.structuredValidator,
    schemaName: options.structuredOutputName,
  });

  if (structuredResult.kind === 'retry') {
    events.push(structuredResult.event);
    options.memory.appendReminder(structuredResult.retryPrompt);
    return {
      shouldContinue: true,
      finalOutput: '',
      events,
    };
  }

  if (structuredResult.event) {
    events.push(structuredResult.event);
  }

  for await (const guardrailEvent of runOutputGuardrailsWithEvents({
    outputGuardrails: options.outputGuardrails,
    context: options.context,
    agentName: options.agentName,
    finalOutput: structuredResult.finalOutput,
  })) {
    events.push(guardrailEvent);
  }

  const fr = (options.finishReason || '').toLowerCase();
  const isLegitimateStop = fr === '' || fr === 'stop' || fr === 'end_turn' || fr === 'tool_calls';
  const trimmedOutput = structuredResult.finalOutput.trim();
  if (!trimmedOutput) {
    if (options.totalToolCalls === 0) {
      /* S1: 强 error 卡片 — BYOK 空回复最灾难场景. */
      events.push({
        type: 'error',
        error: `模型未产出任何内容 (finish_reason=${fr || 'unknown'}, 未调用任何工具). 常见原因: max_tokens 太小 / 上游 provider 异常 / BYOK apiKey 无权限. 建议去 服务商设置 检查配置或增大 max_tokens.`,
      } as unknown as StreamEvent);
    } else if (isLegitimateStop) {
      /* S2: 合法静默 — 保持 Claude Code 一致行为, 不 emit. */
    } else {
      /* S3: 异常终止 + 工具跑过 → 红色 error 卡片, 告知 finish_reason. */
      events.push({
        type: 'error',
        error: `已完成 ${options.totalToolCalls} 次工具调用, 但模型在 finish_reason=${fr} 状态下未输出文字回复. 可能被 max_tokens 截断 / content_filter / 上游异常. 建议增大 max_tokens 或换模型.`,
      } as unknown as StreamEvent);
    }
  }

  return {
    shouldContinue: false,
    finalOutput: structuredResult.finalOutput,
    events,
  };
}
