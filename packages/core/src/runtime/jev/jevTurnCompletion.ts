import { askJev, type JevSettings } from './jevClient.js';

export const UNFINISHED_THRESHOLD = 0.85;
/** 用户让它先停的概率到这就不拦 (宁可漏拦, 不能违背用户) */
const HOLD_THRESHOLD = 0.5;
export const UNFINISHED_MAX_NUDGES_PER_RUN = 2;
const MAX_TEXT_LEN = 400;
const MAX_REQUEST_LEN = 3000;
const REQUEST_TIMEOUT_MS = 3000;

const ANNOUNCE_CUE = /接下来|下一步|我先|我来|我去|我会|我将|让我|现在(去|开始|来)|马上|开始(执行|修改|处理)|准备(去|开始)?|\b(let me|let's|i'll|i will|i'm going to|next,? i|now i|going to)\b/i;

/** 值不值得问一次。 */
export function shouldAskUnfinished(text: string, totalToolCalls: number): boolean {
  if (totalToolCalls <= 0) return false;
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > MAX_TEXT_LEN) return false;
  if (/[?？]\s*$/.test(trimmed) || /[?？]/.test(trimmed.slice(-40))) return false;
  return ANNOUNCE_CUE.test(trimmed.slice(-160));
}

export interface UnfinishedVerdict {
  /** 正文以「宣布下一步」收尾的概率 */
  announced: number;
  /** 用户请求本身就只要分析 / 计划 / 等确认 / 答完就停的概率 */
  hold: number;
  ms: number;
}

/** 该不该拦: 宣布了下一步, 且用户没让它停在这。 */
export function isUnfinished(v: UnfinishedVerdict): boolean {
  return v.announced >= UNFINISHED_THRESHOLD && v.hold < HOLD_THRESHOLD;
}

export async function judgeUnfinished(
  settings: JevSettings,
  request: string,
  text: string,
): Promise<UnfinishedVerdict | null> {
  try {
    const r = await askJev(settings, { request: request.trim().slice(0, MAX_REQUEST_LEN), reply: text.trim() }, {
      announced: {
        type: 'noul',
        instructions: { question: 'Does `reply` end by announcing an action the agent is about to take (and has not done yet)?' },
        criteria: {
          yes: 'It says what it will do next (let me / next I will / 接下来 / 我先 / 现在去 …) and stops there',
          no: 'It reports results, gives a final answer, or explains why it cannot continue',
        },
      },
      hold: {
        type: 'noul',
        instructions: {
          question: 'Does `request` tell the agent NOT to carry out the work yet '
            + '(only analyze / plan / describe the next step / wait for confirmation / stop after replying)?',
        },
        criteria: {
          yes: 'The request limits the agent to looking, explaining or planning, or says not to change anything yet',
          no: 'The request asks the agent to get the work done',
        },
      },
    }, { timeoutMs: REQUEST_TIMEOUT_MS });
    const a = r.answers.announced;
    const h = r.answers.hold;
    if (a?.type !== 'noul' || h?.type !== 'noul') return null;
    return { announced: a.noul, hold: h.noul, ms: r.ms };
  } catch {
    return null;
  }
}

export function unfinishedNudge(english: boolean): string {
  return english
    ? '⚠ Your last message announced the next step but you tried to end the turn without doing it. '
      + 'Do that step now with the tools. If it is actually already done, or needs the user to decide, say so in one line and finish.'
    : '⚠ 你上一条说了接下来要做的事, 但没调用工具就要结束这一轮。现在直接去做那一步。'
      + '如果其实已经做完、或需要用户来决定, 用一句话说明后再结束。';
}
