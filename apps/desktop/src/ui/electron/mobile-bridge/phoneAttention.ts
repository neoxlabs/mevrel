
export type PhoneAttentionKind = 'approval' | 'ask' | 'done';

export interface PhoneAttention {
  kind: PhoneAttentionKind;
  sessionId: string;
  /** 一句话 (推送里只带这么多, 内容不经第三方) */
  title: string;
  body: string;
}

type Sink = (n: PhoneAttention) => void;
let sink: Sink | null = null;

export function setPhoneAttentionSink(fn: Sink | null): void {
  sink = fn;
}

export function notePhoneAttention(n: PhoneAttention): void {
  if (!sink || !n.sessionId) return;
  try { sink(n); } catch { /* 推送出错不影响转发 */ }
}
