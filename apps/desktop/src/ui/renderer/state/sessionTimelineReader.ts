/**
 * 读任意会话的内存时间线 (只读) —— 给右侧「成员」Surface 看子 Agent 的时间线用。
 *
 * 时间线的真身在 NeoxRuntimeBridge 的 timelineMapRef (每个会话一份, 子 Agent 的直播事件也镜像在它
 * 自己的子会话下)。桥启动时把读函数注册进来; 这里不持有数据, 也不改任何东西。
 */
import type { TimelineEntry } from '../utils/workspaceUtils';

type Reader = (sessionId: string) => TimelineEntry[] | null;

let reader: Reader | null = null;

export function registerSessionTimelineReader(fn: Reader | null): void {
  reader = fn;
}

export function readSessionTimeline(sessionId: string): TimelineEntry[] | null {
  try { return reader ? reader(sessionId) : null; } catch { return null; }
}
