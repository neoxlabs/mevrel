const RUNTIME_INJECTED = /<(current-time|reply-language)>[\s\S]*?<\/\1>/g;

const BUS_EVENT_XML = /^\s*<(background-task-notification|agent-completion|scheduled-wakeup|scheduled-task-fired|life-reminder-fired|monitor-event|session-message|background-processes-survived-interrupt|services-still-running-after-interrupt|task-notification)\b/i;

export function isBusEventText(text: unknown): boolean {
  return typeof text === 'string' && BUS_EVENT_XML.test(text);
}

/** 剥掉所有运行时注入标记, 并收掉因此留下的行尾空白。非字符串原样返回。 */
export function stripRuntimeInjectedMarkers<T>(text: T): T {
  if (typeof text !== 'string') return text;
  return (text as string).replace(RUNTIME_INJECTED, '').replace(/[ \t]+$/gm, '') as unknown as T;
}
