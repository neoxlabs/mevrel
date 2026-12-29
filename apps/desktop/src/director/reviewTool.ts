/**
 * director_review —— 换家审查的结果落成一张卡 (I-06 · C-09)
 *
 *   统筹拿到审查 Agent 的意见后调一次: 每条意见 = 高 / 中 / 低 + 文件 + 一句话。
 *   有高 / 中 → 退回原作者改, 同一件事最多三轮; 第三轮还有高 / 中就停下来交给用户, 不再兜圈子。
 *   结果是结构化 JSON, 时间线画成审查卡。
 */

import type { Tool } from '@mevrel/kernel/types/index.js';
import { ToolCategory, ToolPermission } from '@mevrel/kernel/types/permissions.js';
import { readDirectorSettings } from './settings.js';

export const REVIEW_TOOL_NAME = 'director_review';
export const MAX_REVIEW_ROUNDS = 3;

export type ReviewFinding = { level: 'high' | 'medium' | 'low'; file?: string; line?: number; text: string };
export type ReviewCard = {
  kind: 'director-review';
  task: string;
  reviewer: string;
  author?: string;
  round: number;
  findings: ReviewFinding[];
  /** pass = 没有高 / 中; rework = 退回作者; escalate = 三轮还没过, 交给用户 */
  verdict: 'pass' | 'rework' | 'escalate';
  next: string;
};

const rounds = new Map<string, number>();
const keyOf = (task: string) => task.trim().toLowerCase().slice(0, 200);

const LEVEL_ALIAS: Record<string, ReviewFinding['level']> = {
  high: 'high', critical: 'high', major: 'high', blocker: 'high', 高: 'high', 严重: 'high',
  medium: 'medium', med: 'medium', moderate: 'medium', 中: 'medium',
  low: 'low', minor: 'low', nit: 'low', info: 'low', 低: 'low', 建议: 'low',
};

function normalizeFinding(raw: unknown): ReviewFinding | null {
  if (!raw || typeof raw !== 'object') return typeof raw === 'string' && raw.trim() ? { level: 'low', text: raw.trim() } : null;
  const f = raw as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : '');
  const head = str(f.text) || str(f.title) || str(f.summary) || str(f.message);
  const tail = str(f.note) || str(f.detail) || str(f.description) || str(f.reason);
  const text = head && tail && head !== tail ? `${head} —— ${tail}` : head || tail;
  if (!text) return null;
  const level = LEVEL_ALIAS[String(f.level ?? f.severity ?? f.priority ?? '').toLowerCase().trim()] ?? 'low';
  const file = str(f.file) || str(f.path) || undefined;
  const line = typeof f.line === 'number' ? f.line : Number.isFinite(Number(f.line)) && f.line !== undefined && f.line !== '' ? Number(f.line) : undefined;
  return { level, text, ...(file ? { file } : {}), ...(line !== undefined ? { line } : {}) };
}

/** maxRounds = 调度页「换家审查 最多 N 轮」(工具调用时读设置; 测试 / 默认 3) */
export function recordReview(input: { task: string; reviewer: string; author?: string; findings: ReviewFinding[] }, maxRounds: number = MAX_REVIEW_ROUNDS): ReviewCard {
  const key = keyOf(input.task);
  const round = (rounds.get(key) ?? 0) + 1;
  rounds.set(key, round);
  const findings = input.findings
    .map(normalizeFinding)
    .filter((f): f is ReviewFinding => !!f);
  const serious = findings.some((f) => f.level === 'high' || f.level === 'medium');
  let verdict: ReviewCard['verdict'];
  let next: string;
  if (!serious) {
    verdict = 'pass';
    next = '审查通过 (只剩低优先级意见), 可以合并。';
    rounds.delete(key);
  } else if (round >= maxRounds) {
    verdict = 'escalate';
    next = `已经 ${round} 轮还有高 / 中问题, 停下来把分歧列给用户决定, 不要再派第 ${round + 1} 轮。`;
  } else {
    verdict = 'rework';
    next = `把高 / 中意见原样交回 ${input.author ?? '原作者'} 改 (agent 续上它的会话), 改完再找 ${input.reviewer} 复审 (第 ${round + 1} 轮)。`;
  }
  return { kind: 'director-review', task: input.task, reviewer: input.reviewer, author: input.author, round, findings, verdict, next };
}

export function __resetReviewRounds(): void { rounds.clear(); }

export function createReviewTool(): Tool {
  return {
    name: REVIEW_TOOL_NAME,
    description:
      'Director: record a cross-vendor code review so the user sees it as a card and the rework loop stays bounded. '
      + 'Call it after the reviewer agent reports back: findings = [{level: high|medium|low, file?, line?, text}]. '
      + 'The result says what to do next: pass → merge; rework → send the high/medium findings back to the author and re-review; '
      + 'escalate → after the round limit the user set (default 3) stop and lay out the disagreement for the user.',
    parameters: {
      type: 'object',
      properties: {
        task: { type: 'string', description: 'The task being reviewed (same wording each round).' },
        reviewer: { type: 'string', description: 'Who reviewed, e.g. codex / antigravity / claude_code.' },
        author: { type: 'string', description: 'Who wrote the change.' },
        findings: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              level: { type: 'string', enum: ['high', 'medium', 'low'] },
              file: { type: 'string' },
              line: { type: 'number' },
              text: { type: 'string', description: 'One sentence.' },
            },
            required: ['level', 'text'],
          },
        },
      },
      required: ['task', 'reviewer', 'findings'],
      additionalProperties: false,
    },
    group: 'agent',
    isReadOnly: true,
    parallelSafety: 'safe',
    resultType: 'contextual',
    timeoutMs: 5_000,
    permission: { category: ToolCategory.SYSTEM, defaultPermission: ToolPermission.ALLOW, permissionReason: '记录审查结果 (只在本次运行内存里计轮数)', allowInAskMode: true },
    function: (args: { task?: string; reviewer?: string; author?: string; findings?: ReviewFinding[] }) => {
      if (!args?.task || !args.reviewer) return 'task 和 reviewer 都要给。';
      return JSON.stringify(recordReview({ task: args.task, reviewer: args.reviewer, author: args.author, findings: Array.isArray(args.findings) ? args.findings : [] }, readDirectorSettings().reviewRounds));
    },
  };
}
