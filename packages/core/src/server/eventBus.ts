
import { EventEmitter } from 'events';
import type { AgentRuntimeEvent } from '../runtime/runtimeTypes.js';
import type { RuntimeEventTracker } from '../runtime/runtimeEventHub.js';

// ============================================================================
// Types
// ============================================================================

export interface ServerEvent {
  sessionId: string;
  type: string;
  data: AgentRuntimeEvent;
  tracker?: RuntimeEventTracker;
  timestamp: number;
  seq: number;
  uuid?: string;
}

// ============================================================================
// EventBus
// ============================================================================

/** 每个 session 的事件环形缓冲容量 */
const SESSION_BUFFER_CAPACITY = 500;

export class EventBus {
  private emitter = new EventEmitter();
  private lastRunResult = new Map<string, ServerEvent>();
  private globalSeq = 0;
  private sessionBuffers = new Map<string, ServerEvent[]>();
  private sessionSeqHighWater = new Map<string, number>();

  constructor() {
    // 避免 listener 过多警告（多个 SSE 客户端同时连接）
    this.emitter.setMaxListeners(100);
  }

  get currentSeq(): number {
    return this.globalSeq;
  }

  /**
   * 发布事件（server 内部调用）
   */
  publish(event: Omit<ServerEvent, 'seq'>): void {
    // 分配全局 seq
    this.globalSeq += 1;
    const seqEvent: ServerEvent = { ...event, seq: this.globalSeq };

    if (seqEvent.type === 'run_result') {
      this.lastRunResult.set(seqEvent.sessionId, seqEvent);
      // 30s 后自动清理缓存（run_result 只需要短暂保留供重连回放）
      setTimeout(() => this.lastRunResult.delete(seqEvent.sessionId), 30_000);
    }

    this.pushToBuffer(seqEvent.sessionId, seqEvent);

    this.sessionSeqHighWater.set(seqEvent.sessionId, seqEvent.seq);

    this.emitter.emit('*', seqEvent);
    this.emitter.emit(`session:${seqEvent.sessionId}`, seqEvent);
  }

  getLastRunResult(sessionId: string): ServerEvent | undefined {
    return this.lastRunResult.get(sessionId);
  }

  getSeqHighWater(sessionId: string): number {
    return this.sessionSeqHighWater.get(sessionId) ?? 0;
  }

  replayFrom(sessionId: string, fromSeq: number): ServerEvent[] {
    const buffer = this.sessionBuffers.get(sessionId);
    if (!buffer || buffer.length === 0) return [];
    return buffer.filter(e => e.seq > fromSeq);
  }

  /**
   * 创建 RuntimeEventSink，桥接 RuntimeEventHub → EventBus
   */
  createSink(name: string = 'server-bus') {
    return {
      name,
      handle: (sessionId: string, event: AgentRuntimeEvent, tracker: RuntimeEventTracker) => {
        this.publish({
          sessionId,
          type: event.type,
          data: event,
          tracker,
          timestamp: event.timestamp ?? Date.now(),
        });
      },
    };
  }

  subscribe(
    sessionId?: string,
    fromSeq?: number,
  ): AsyncIterable<ServerEvent> & { close: () => void } {
    const channel = sessionId ? `session:${sessionId}` : '*';
    const emitter = this.emitter;

    let closed = false;
    let resolve: ((v: IteratorResult<ServerEvent>) => void) | null = null;
    const queue: ServerEvent[] = [];
    let lastYieldAt = Date.now();

    if (sessionId && fromSeq !== undefined && fromSeq > 0) {
      const replay = this.replayFrom(sessionId, fromSeq);
      queue.push(...replay);
    }

    const handler = (event: ServerEvent) => {
      if (fromSeq !== undefined && event.seq <= fromSeq) return;

      if (resolve) {
        const r = resolve;
        resolve = null;
        r({ value: event, done: false });
      } else {
        queue.push(event);
      }
    };

    emitter.on(channel, handler);

    const cleanup = () => {
      if (closed) return;
      closed = true;
      emitter.off(channel, handler);
      // 唤醒等待中的 consumer
      if (resolve) {
        const r = resolve;
        resolve = null;
        r({ value: undefined as never, done: true });
      }
    };

    const iterable = {
      close: cleanup,

      [Symbol.asyncIterator]() {
        return {
          next(): Promise<IteratorResult<ServerEvent>> {
            if (queue.length > 0) {
              const value = queue.shift()!;
              const now = Date.now();
              if (now - lastYieldAt >= 4) {
                lastYieldAt = now;
                return new Promise(r => setImmediate(() => r({ value, done: false })));
              }
              return Promise.resolve({ value, done: false });
            }
            if (closed) {
              return Promise.resolve({ value: undefined as never, done: true });
            }
            return new Promise(r => { resolve = r; });
          },
          return(): Promise<IteratorResult<ServerEvent>> {
            cleanup();
            return Promise.resolve({ value: undefined as never, done: true });
          },
        };
      },
    };

    return iterable;
  }

  clearSessionBuffer(sessionId: string): void {
    this.sessionBuffers.delete(sessionId);
    this.sessionSeqHighWater.delete(sessionId);
    this.lastRunResult.delete(sessionId);
  }

  /**
   * 清理
   */
  dispose(): void {
    this.emitter.removeAllListeners();
    this.lastRunResult.clear();
    this.sessionBuffers.clear();
    this.sessionSeqHighWater.clear();
  }

  // ─── 内部 ───

  /** 环形缓冲写入 */
  private pushToBuffer(sessionId: string, event: ServerEvent): void {
    let buffer = this.sessionBuffers.get(sessionId);
    if (!buffer) {
      buffer = [];
      this.sessionBuffers.set(sessionId, buffer);
    }
    buffer.push(event);
    // 超出容量时移除最旧的
    if (buffer.length > SESSION_BUFFER_CAPACITY) {
      buffer.splice(0, buffer.length - SESSION_BUFFER_CAPACITY);
    }
  }
}
