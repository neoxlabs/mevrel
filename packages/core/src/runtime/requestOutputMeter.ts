/** Telemetry only. No inputs, text, tool names, or upstream credentials are retained. */
export interface RequestOutputSpeed {
  tokensPerSecond: number;
  outputTokens: number;
  elapsedMs: number;
  /** Numerator is the provider's complete output count, not visible prose tokenization. */
  includesReasoning: true;
}
type Obj = Record<string, any>;
const obj = (v: unknown): Obj | undefined => v != null && typeof v === 'object' ? v as Obj : undefined;
const count = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
const text = (v: unknown) => typeof v === 'string' && v.length > 0;
export const reportsCacheRead = (u?: Obj): boolean => !!u && [
  u.cache_read_input_tokens, u.prompt_tokens_details?.cached_tokens, u.input_tokens_details?.cached_tokens,
  u.cached_tokens, u.prompt_cache_hit_tokens,
].some(count);
/** A completion ID is not an HTTP/gateway request ID. Only surface known opaque public ID forms. */
const publicResponseId = (v: unknown) => typeof v === 'string' && /^(?:chatcmpl[-_]|msg[-_]|resp[-_]|cmpl[-_])[A-Za-z0-9_-]{2,108}$/.test(v) ? v : undefined;
export class RequestOutputMeter {
  private first?: number;
  private last?: number;
  private end?: number;
  private closed?: number;
  private samples = 0;
  private invalid = false;
  private estimated = false;
  private cacheSeen = false;
  private output?: number;
  private reportedReasoning = false;
  private sawReasoning = false;
  private id?: string;
  private idChanged = false;
  invalidate(): void { this.invalid = true; }
  /** The actual transport iterator ended (not the turn or a view refresh). An EOF without a
   * provider stop is useful receipt metadata, but never sufficient to prove generation speed. */
  close(epochMs: number): void { if (count(epochMs) && epochMs > 0) this.closed = epochMs; }
  /** Use the raw transport chunk, not the renderer pacer, status heartbeat, or tool execution. */
  observe(chunk: unknown, monotonicMs: number, epochMs: number): void {
    const c = obj(chunk);
    if (!c) return;
    const u = obj(c.usage);
    if (c.usageEstimated === true || u?.usageEstimated === true || u?.estimated === true) this.estimated = true;
    if (u) {
      this.cacheSeen ||= reportsCacheRead(u);
      const n = u.completion_tokens ?? u.output_tokens;
      if (count(n)) this.output = n;
      this.reportedReasoning ||= (u.completion_tokens_details?.reasoning_tokens ?? u.output_tokens_details?.reasoning_tokens ?? 0) > 0;
    }
    const id = publicResponseId(c.id) ?? (c.type === 'message_start' ? publicResponseId(c.message?.id) : undefined);
    if (id && this.id && this.id !== id) this.idChanged = true;
    if (!this.id && id) this.id = id;
    const choice = obj(c.choices?.[0]);
    const delta = obj(choice?.delta);
    if ((delta || c.requestMeterReasoningDelta === true) && this.end === undefined) {
      const reasoning = c.requestMeterReasoningDelta === true || text(delta?.reasoning_content) || text(delta?.reasoning) || text(delta?.thinking);
      this.sawReasoning ||= reasoning;
      const body = text(delta?.content) || (Array.isArray(delta?.content) && delta.content.some((b: Obj) => text(b?.text)));
      const args = Array.isArray(delta?.tool_calls) && delta.tool_calls.some((b: Obj) => text(b?.function?.arguments));
      if (reasoning || body || args) {
        if (!Number.isFinite(monotonicMs) || (this.last !== undefined && monotonicMs < this.last)) this.invalid = true;
        this.first ??= monotonicMs; this.last = monotonicMs; this.samples++;
      }
    }
    if (typeof choice?.finish_reason === 'string' && choice.finish_reason && c.requestMeterSyntheticStop !== true
        && count(epochMs) && epochMs > 0 && this.end === undefined) this.end = epochMs;
  }
  snapshot(outputTokens?: number) {
    const elapsedMs = this.first !== undefined && this.last !== undefined ? this.last - this.first : 0;
    const usable = !this.invalid && !this.estimated && !this.idChanged && this.end !== undefined &&
      this.samples >= 2 && elapsedMs >= 1 && count(outputTokens) && outputTokens > 0 &&
      this.output === outputTokens && (!this.reportedReasoning || this.sawReasoning);
    return {
      cacheReadReported: this.cacheSeen && !this.estimated,
      ...((this.closed ?? this.end) !== undefined ? { completedAt: this.closed ?? this.end } : {}),
      ...(this.id && !this.idChanged ? { responseId: this.id } : {}),
      ...(usable ? { requestSpeed: { tokensPerSecond: 1000 * outputTokens / elapsedMs,
        outputTokens, elapsedMs, includesReasoning: true } as RequestOutputSpeed } : {}),
    };
  }
}
