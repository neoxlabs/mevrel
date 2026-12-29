
/* 颜色 / 光标控制码 (跟 runner 的 ANSI_RE 同一套, 这里只要剥干净拿末行) */
// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g;

/** 默认 90 秒没有任何输出才算「停住了」—— 比一次正常的长工具调用 / 长思考宽裕 */
export const AWAITING_INPUT_IDLE_MS = 90_000;

const PROMPT_PATTERNS: RegExp[] = [
  /[?？]\s*[:：>]?\s*$/,                                   // Continue? / 是否继续？ / Proceed? >
  /[([]\s*(y\/n|yes\/no|y\/N|Y\/n)\s*[)\]]/i,             // (y/n) [Y/n]
  /\b(press|hit)\s+(enter|return|any key)\b/i,            // Press Enter to continue
  /\b(enter|type|paste|input)\b.{0,60}[:：]\s*$/i,       // Enter your API key:
  /\b(password|passphrase|token|api key|otp|verification code)\b.{0,30}[:：]\s*$/i,
  /\b(log ?in|sign ?in|authenticate|authori[sz]e)\b.{0,80}\b(browser|url|link|code)\b/i, // Sign in with the code below / log in via browser
  /\b(browser|url|link)\b.{0,80}\b(log ?in|sign ?in|authenticate|authori[sz]e)\b/i,      // Open this URL in your browser to log in
  /\bwaiting for\b.{0,40}\b(input|confirmation|approval|authenti|login|browser)/i,
  /(按回车|回车键|请输入|请选择|请确认|是否继续|是否允许|等待.{0,6}(确认|授权|登录))/,
];

/** 这一行像不像在等人回答 */
export function looksLikePrompt(line: string): boolean {
  const s = line.replace(ANSI, '').trim();
  if (!s || s.length > 400) return false;
  /* 结构化输出 (JSON 一行一个事件) 是机器读的, 不是问人 */
  if (/^[{[]/.test(s) && /[}\]]$/.test(s)) return false;
  return PROMPT_PATTERNS.some((re) => re.test(s));
}

/** 一段输出里最后一个非空行 (提示语常常不带换行, 也算) */
export function lastNonEmptyLine(text: string): string {
  const lines = text.replace(ANSI, '').split(/\r?\n|\r/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i]!.trim();
    if (l) return l;
  }
  return '';
}

export interface AwaitingInputWatch {
  /** 每收到一块输出 (stdout / stderr 都喂) 调一次 */
  note(chunk: string): void;
  /** 进程结束: 停表, 还挂着提示就撤掉 */
  stop(): void;
}

/**
 * 盯一个子进程的输出: 停了 idleMs 且末行像提问 → onChange(末行); 之后再有输出 → onChange(null)。
 * 同一次停顿只报一次。计时器 unref, 不拖住进程退出。
 */
export function watchAwaitingInput(opts: {
  onChange: (prompt: string | null) => void;
  idleMs?: number;
}): AwaitingInputWatch {
  const idleMs = Math.max(1, opts.idleMs ?? AWAITING_INPUT_IDLE_MS);
  let tail = '';
  let flagged = false;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const fire = (v: string | null) => { try { opts.onChange(v); } catch { /* 下游出错不影响读输出 */ } };
  const arm = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      if (stopped || flagged) return;
      const line = lastNonEmptyLine(tail);
      if (!looksLikePrompt(line)) return;
      flagged = true;
      fire(line.slice(0, 200));
    }, idleMs);
    (timer as { unref?: () => void }).unref?.();
  };

  return {
    note(chunk: string) {
      if (stopped || !chunk) return;
      tail = (tail + chunk).slice(-2000);
      if (flagged) { flagged = false; fire(null); }
      arm();
    },
    stop() {
      if (stopped) return;
      stopped = true;
      if (timer) { clearTimeout(timer); timer = null; }
      if (flagged) { flagged = false; fire(null); }
    },
  };
}
