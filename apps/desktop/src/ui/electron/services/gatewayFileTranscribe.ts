import { createHash } from 'node:crypto';
import { getGatewayKey } from '../ipc/gatewayKeyHandlers.js';
import { getGatewayWsBase } from './neoxRoutingService.js';

export type GatewayTranscript = {
  text: string;
  duration: number | null;
  segments: Array<{ start: number; end: number; speaker?: number; text: string }>;
};

export async function gatewayTranscribeFile(req: { audioBase64: string; format: string; model?: string }): Promise<GatewayTranscript> {
  const key = await getGatewayKey();
  if (!key?.secret) throw new Error('录音转写需要登录 Mevrel 账号');
  const base = getGatewayWsBase().replace(/^ws:\/\//, 'http://').replace(/^wss:\/\//, 'https://');
  const url = `${base}/audio/transcriptions`;
  const body = JSON.stringify({ model: req.model || 'fun-asr', audio: req.audioBase64, format: req.format || 'm4a' });
  const headers: Record<string, string> = { 'Content-Type': 'application/json', Authorization: `Bearer ${key.secret}` };
  const { loadAutoHmacSigner, getNeoxDeviceFp } = await import('@mevrel/kernel/models/openai.js');
  const signer = loadAutoHmacSigner();
  if (signer) {
    const deviceFp = getNeoxDeviceFp();
    const sig = await signer(new URL(url).pathname, createHash('sha256').update(body).digest('hex'), {
      nxkId: createHash('sha256').update(key.secret).digest('hex').slice(0, 16),
      deviceFp,
    });
    Object.assign(headers, {
      'X-Sig-Ts': sig.ts, 'X-Sig-Nonce': sig.nonce, 'X-Sig': sig.sig, 'X-Sig-Proto': '2',
      'X-Device-FP': deviceFp, 'X-Client-Version': sig.version,
    });
  }
  const res = await fetch(url, { method: 'POST', headers, body, signal: AbortSignal.timeout(19 * 60_000) });
  const text = await res.text();
  let j: any = null;
  try { j = JSON.parse(text); } catch { /* 非 JSON */ }
  if (!res.ok) {
    const msg = j?.error?.message || j?.message || text.slice(0, 200);
    throw new Error(res.status === 413 ? '录音文件太大 (单次上限约 50MB)' : `转写失败 (${res.status}): ${msg}`);
  }
  return {
    text: String(j?.text ?? '').trim(),
    duration: typeof j?.duration === 'number' ? j.duration : null,
    segments: Array.isArray(j?.segments) ? j.segments : [],
  };
}
