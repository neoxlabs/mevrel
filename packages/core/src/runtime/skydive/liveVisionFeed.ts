/**
 * Skydive Live Vision Feed & Privacy Mask (SD-101 ~ SD-105)
 *
 * Maintains a low-overhead adaptive screen ring buffer:
 *  - Adaptive sampling interval by Skydive phase (idle 0.5fps / listening 2fps / acting 4fps)
 *  - Perceptual fingerprint deduplication so identical frames never bloat context
 *  - Automatic PrivacyMask blocking password managers, keychains, payment windows, & user denylist
 */

import { createHash } from 'node:crypto';
import type { SkydiveFrameSample, SkydivePhase } from './types.js';

const BUILTIN_SENSITIVE_APPS = [
  '1password',
  'bitwarden',
  'keychain access',
  '钥匙串访问',
  'keepass',
  'keepassxc',
  'dashlane',
  'lastpass',
  'enpass',
  'passwords',
  '密码',
  'authy',
  'authenticator',
];

const BUILTIN_SENSITIVE_TITLE_PATTERNS = [
  /password/i,
  /passkey/i,
  /secret\s*key/i,
  /recovery\s*phrase/i,
  /seed\s*phrase/i,
  /信用卡|银行卡|支付密码|收银台|网银|身份证号|验证码/,
];

export interface PrivacyCheckResult {
  masked: boolean;
  reason?: string;
}

export function evaluatePrivacyMask(
  app: string,
  windowTitle: string,
  opts: { enabled: boolean; blockedApps?: string[] },
): PrivacyCheckResult {
  if (!opts.enabled) return { masked: false };
  const appLower = (app || '').trim().toLowerCase();
  const title = (windowTitle || '').trim();
  const titleLower = title.toLowerCase();

  for (const blocked of BUILTIN_SENSITIVE_APPS) {
    if (appLower.includes(blocked) || titleLower === blocked) {
      return { masked: true, reason: `Protected app "${app || blocked}"` };
    }
  }

  for (const custom of opts.blockedApps ?? []) {
    const c = custom.trim().toLowerCase();
    if (!c) continue;
    if (appLower.includes(c) || titleLower.includes(c)) {
      return { masked: true, reason: `Blocked by user privacy list ("${custom.trim()}")` };
    }
  }

  for (const rx of BUILTIN_SENSITIVE_TITLE_PATTERNS) {
    if (rx.test(title)) {
      return { masked: true, reason: `Sensitive window title detected` };
    }
  }

  return { masked: false };
}

/** Adaptive capture cadence (ms) per Skydive phase */
export function samplingIntervalForPhase(phase: SkydivePhase): number {
  switch (phase) {
    case 'acting':
    case 'steered':
      return 250; // 4 fps
    case 'listening':
    case 'observing':
    case 'confirming':
      return 500; // 2 fps
    case 'speaking':
      return 1000; // 1 fps
    default:
      return 2000; // 0.5 fps idle/paused/takeover
  }
}

/** Fast deterministic content fingerprint for frame deduplication */
export function computeFrameFingerprint(payload: string | Buffer): string {
  const hash = createHash('sha1');
  if (typeof payload === 'string') {
    // Sample evenly up to 16KB so large base64 images hash in <0.2ms
    if (payload.length <= 16_384) {
      hash.update(payload);
    } else {
      const step = Math.floor(payload.length / 64);
      for (let i = 0; i < 64; i++) {
        hash.update(payload.slice(i * step, i * step + 256));
      }
      hash.update(String(payload.length));
    }
  } else {
    hash.update(payload.subarray(0, 16_384));
    hash.update(String(payload.byteLength));
  }
  return hash.digest('hex').slice(0, 16);
}

export class LiveVisionFeed {
  private readonly capacity: number;
  private readonly frames: SkydiveFrameSample[] = [];
  private seq = 0;
  private privacyEnabled = true;
  private blockedApps: string[] = [];

  constructor(opts?: { capacity?: number; privacyEnabled?: boolean; blockedApps?: string[] }) {
    this.capacity = Math.max(2, opts?.capacity ?? 8);
    if (typeof opts?.privacyEnabled === 'boolean') this.privacyEnabled = opts.privacyEnabled;
    if (opts?.blockedApps) this.blockedApps = [...opts.blockedApps];
  }

  setPrivacyPolicy(enabled: boolean, blockedApps: string[]): void {
    this.privacyEnabled = enabled;
    this.blockedApps = [...blockedApps];
  }

  /**
   * Push a newly captured screen frame.
   * Returns `{ accepted, deduplicated, sample }`.
   * If PrivacyMask triggers, pixel payload is stripped immediately before entering the ring buffer!
   */
  ingestFrame(input: {
    app: string;
    windowTitle?: string;
    width: number;
    height: number;
    imageBase64?: string;
    ts?: number;
  }): { accepted: boolean; deduplicated: boolean; sample: SkydiveFrameSample } {
    const ts = input.ts ?? Date.now();
    const windowTitle = input.windowTitle ?? '';
    const privacy = evaluatePrivacyMask(input.app, windowTitle, {
      enabled: this.privacyEnabled,
      blockedApps: this.blockedApps,
    });

    if (privacy.masked) {
      const sample: SkydiveFrameSample = {
        id: `frame-${++this.seq}`,
        ts,
        app: input.app,
        windowTitle: '[REDACTED]',
        width: input.width,
        height: input.height,
        fingerprint: 'redacted',
        redacted: true,
        redactionReason: privacy.reason,
      };
      this.pushToRing(sample);
      return { accepted: true, deduplicated: false, sample };
    }

    const fingerprint = input.imageBase64
      ? computeFrameFingerprint(input.imageBase64)
      : computeFrameFingerprint(`${input.app}|${windowTitle}|${input.width}x${input.height}`);

    const latest = this.frames[this.frames.length - 1];
    if (latest && !latest.redacted && latest.fingerprint === fingerprint && latest.app === input.app) {
      latest.ts = ts;
      return { accepted: false, deduplicated: true, sample: latest };
    }

    const sample: SkydiveFrameSample = {
      id: `frame-${++this.seq}`,
      ts,
      app: input.app,
      windowTitle,
      width: input.width,
      height: input.height,
      fingerprint,
      redacted: false,
      imageBase64: input.imageBase64,
    };
    this.pushToRing(sample);
    return { accepted: true, deduplicated: false, sample };
  }

  getLatestFrame(): SkydiveFrameSample | null {
    return this.frames.length > 0 ? this.frames[this.frames.length - 1] : null;
  }

  getRecentFrames(limit = 4): SkydiveFrameSample[] {
    return this.frames.slice(-Math.max(1, limit));
  }

  clear(): void {
    this.frames.length = 0;
  }

  private pushToRing(sample: SkydiveFrameSample): void {
    this.frames.push(sample);
    if (this.frames.length > this.capacity) {
      this.frames.splice(0, this.frames.length - this.capacity);
    }
  }
}
