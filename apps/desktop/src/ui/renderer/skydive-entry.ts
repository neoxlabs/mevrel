/**
 * skydive-entry.ts — macOS 26 Liquid Glass Minimal Morphing Capsule for Skydive
 *
 * Design philosophy ("简约到极致，变化无穷"):
 *  - ONE single ultra-sleek 42px Liquid Glass pill (256×42px), ZERO bloated cards, ZERO outer gray fog.
 *  - Authentic macOS 26 Liquid Glass refraction: double-bevel specular rim + Apple Blue focus halo
 *    + floating top-left 18px glass × badge on hover.
 *  - Direct inline command input right inside the pill (placeholder = "控制电脑") + right-side
 *    morphing Mic / live 4-bar Siri waveform / Send ↑ button.
 *  - Fluid Dynamic-Island morphs for Observing/Acting (308×42), Speaking Reply (336×60),
 *    Takeover/Error (308×42), and High-Risk Confirm (344×44).
 *  - Right-click opens native macOS 26 context menu for Mode switch (操控 / 指引 / 问答) & Settings.
 *  - Full-duplex ASR drain queue (never drops async final transcripts), live RMS waveform,
 *    and cloud TTS with instant Web Speech fallback.
 */

type SkydiveMode = 'control' | 'guide' | 'ask';
export {};
type SkydivePhase =
  | 'idle'
  | 'arming'
  | 'listening'
  | 'observing'
  | 'acting'
  | 'steered'
  | 'speaking'
  | 'takeover'
  | 'confirming'
  | 'paused'
  | 'error';

interface SkydiveSnapshot {
  active: boolean;
  phase: SkydivePhase;
  mode: SkydiveMode;
  speedTier: 'default' | 'fastest' | 'careful';
  narration: 'concise' | 'guided' | 'silent';
  overlaySkin: 'aurora' | 'classic';
  micActive: boolean;
  partialTranscript: string;
  lastTranscript: string;
  narrationText: string;
  activeApp: string;
  privacyMasked: boolean;
  privacyReason?: string;
  pendingConfirm: {
    id: string;
    summary: string;
    riskReason: string;
    expiresAt: number;
  } | null;
  steeringQueueDepth: number;
  errorMessage?: string;
  updatedAt: number;
}

interface SttEvent {
  streamId: string;
  type: 'open' | 'transcript' | 'final' | 'error' | 'close';
  text?: string;
  isFinal?: boolean;
  message?: string;
}

interface SkydiveBridge {
  onState: (cb: (snap: SkydiveSnapshot) => void) => () => void;
  onSttEvent: (cb: (evt: SttEvent) => void) => () => void;
  onSpeak?: (cb: (payload: { text: string; ts: number }) => void) => () => void;
  onStopSpeak?: (cb: () => void) => () => void;
  hello: () => void;
  action: (name: string, payload?: unknown) => void;
  setFocusable?: (focusable: boolean) => void;
  setMode: (mode: SkydiveMode) => Promise<unknown>;
  respondConfirm: (approved: boolean) => Promise<unknown>;
  sendPartialTranscript: (text: string) => Promise<unknown>;
  sendFinalTranscript: (text: string, source?: 'voice' | 'text') => Promise<unknown>;
  dragBy: (dx: number, dy: number) => void;
  sttStart: (model?: string) => Promise<{ ok: boolean; streamId?: string; error?: string }>;
  sttAudio: (streamId: string, chunk: ArrayBuffer) => void;
  sttStop: (streamId: string) => Promise<unknown>;
  ttsSpeak: (text: string, voice?: string) => Promise<unknown>;
}

declare global {
  interface Window {
    skydiveBridge?: SkydiveBridge;
    __skydiveDemo?: (mode: 'compact' | 'listening' | 'acting' | 'speaking' | 'confirming') => void;
  }
}

/* ────────────────────────────── Crisp Minimal Glyphs ────────────────────────────── */

const MIC_SVG = `
  <svg width="15" height="15" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <rect x="6.4" y="2.2" width="5.2" height="8.2" rx="2.6"/>
    <path d="M3.8 8.4a5.2 5.2 0 0 0 10.4 0M9 13.6v2.2M6.8 15.8h4.4"/>
  </svg>
`;

const SEND_SVG = `
  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M8 12.6V3.4M4.3 7.1 8 3.4l3.7 3.7"/>
  </svg>
`;

const STOP_SVG = `
  <svg width="9" height="9" viewBox="0 0 10 10" fill="currentColor" aria-hidden="true">
    <rect x="1.5" y="1.5" width="7" height="7" rx="1.8"/>
  </svg>
`;

const CLOSE_SVG = `
  <svg width="9" height="9" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" aria-hidden="true">
    <path d="M3 3l6 6M9 3 3 9"/>
  </svg>
`;

/* ────────────────────────────── macOS 26 Liquid Glass CSS ────────────────────────────── */

const style = document.createElement('style');
style.textContent = `
  .sd-wrap {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: flex-end;
  }

  /* macOS 26 floating glass × badge tucked at top-left shoulder (visible on hover / focus) */
  .sd-close-orb {
    position: absolute;
    top: -5px;
    left: -5px;
    z-index: 10;
    width: 18px;
    height: 18px;
    padding: 0;
    border-radius: 50%;
    border: 0.75px solid rgba(255, 255, 255, 0.28);
    background: linear-gradient(180deg, rgba(84, 88, 98, 0.90), rgba(52, 55, 63, 0.92));
    box-shadow:
      0 1px 4px rgba(0, 0, 0, 0.30),
      inset 0 0.75px 0 rgba(255, 255, 255, 0.34);
    color: rgba(255, 255, 255, 0.88);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    opacity: 0;
    transform: scale(0.86);
    pointer-events: none;
    transition: opacity .15s ease, transform .15s cubic-bezier(.22,1,.36,1), background .14s ease;
  }
  .sd-wrap:hover .sd-close-orb,
  .sd-wrap.is-focused .sd-close-orb {
    opacity: 1;
    transform: scale(1);
    pointer-events: auto;
  }
  .sd-close-orb:hover {
    background: linear-gradient(180deg, rgba(108, 112, 124, 0.96), rgba(68, 72, 82, 0.96));
    color: #fff;
  }

  /* Authentic macOS 26 Liquid Glass Capsule — ZERO outer gray fog/halo */
  .sd-pill {
    position: relative;
    box-sizing: border-box;
    display: flex;
    align-items: center;
    gap: 8px;
    width: 256px;
    height: 42px;
    padding: 0 7px 0 16px;
    border-radius: 999px;
    background: linear-gradient(
      180deg,
      rgba(44, 46, 54, 0.78) 0%,
      rgba(29, 31, 37, 0.84) 55%,
      rgba(20, 21, 26, 0.88) 100%
    );
    border: 1px solid rgba(255, 255, 255, 0.22);
    box-shadow:
      0 1px 4px rgba(0, 0, 0, 0.20),
      inset 0 1px 0.5px rgba(255, 255, 255, 0.30),
      inset 0 -1px 0.5px rgba(255, 255, 255, 0.12),
      inset 0 0 10px rgba(0, 0, 0, 0.26);
    color: rgba(248, 250, 252, 0.96);
    transition:
      width .22s cubic-bezier(.22,1,.36,1),
      height .22s cubic-bezier(.22,1,.36,1),
      border-radius .22s cubic-bezier(.22,1,.36,1),
      border-color .18s ease,
      box-shadow .18s ease;
    cursor: grab;
    overflow: hidden;
  }
  .sd-pill::before {
    content: "";
    position: absolute;
    inset: 0;
    border-radius: inherit;
    background: linear-gradient(180deg, rgba(255, 255, 255, 0.12) 0%, rgba(255, 255, 255, 0.02) 44%, transparent 100%);
    pointer-events: none;
  }
  .sd-pill:active { cursor: grabbing; }

  /* macOS 26 Liquid Blue Focus Halo (exact match to Tahoe focus ring) */
  .sd-wrap.is-focused .sd-pill,
  .sd-pill:focus-within {
    border-color: rgba(96, 178, 255, 0.58);
    box-shadow:
      0 0 0 2.5px rgba(10, 132, 255, 0.68),
      0 1px 4px rgba(0, 0, 0, 0.20),
      inset 0 1px 0.5px rgba(255, 255, 255, 0.34),
      inset 0 -1px 0.5px rgba(255, 255, 255, 0.14),
      inset 0 0 10px rgba(0, 0, 0, 0.24);
  }

  .sd-pill.is-listening {
    width: 268px;
  }

  .sd-pill.is-acting {
    width: 308px;
    padding: 0 7px 0 14px;
    border-color: rgba(96, 196, 255, 0.52);
    box-shadow:
      0 0 0 1.5px rgba(56, 189, 248, 0.34),
      0 1px 4px rgba(0, 0, 0, 0.20),
      inset 0 1px 0.5px rgba(186, 230, 253, 0.32),
      inset 0 -1px 0.5px rgba(255, 255, 255, 0.10);
  }

  .sd-pill.is-speaking {
    width: 336px;
    height: 60px;
    padding: 8px 9px 8px 15px;
    border-radius: 22px;
    border-color: rgba(110, 231, 183, 0.44);
    box-shadow:
      0 0 0 1.5px rgba(52, 211, 153, 0.28),
      0 1px 4px rgba(0, 0, 0, 0.20),
      inset 0 1px 0.5px rgba(209, 250, 229, 0.28),
      inset 0 -1px 0.5px rgba(255, 255, 255, 0.08);
    cursor: pointer;
  }

  .sd-pill.is-confirming {
    width: 344px;
    height: 44px;
    padding: 0 8px 0 14px;
    border-color: rgba(251, 146, 60, 0.56);
    box-shadow:
      0 0 0 1.5px rgba(251, 146, 60, 0.34),
      0 1px 4px rgba(0, 0, 0, 0.20),
      inset 0 1px 0.5px rgba(254, 215, 170, 0.30);
  }

  .sd-pill.is-warn {
    width: 308px;
    padding: 0 7px 0 14px;
    border-color: rgba(251, 191, 36, 0.52);
  }

  /* Subtle mode indicator dot (only shown when non-default mode or privacy active) */
  .sd-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    flex: 0 0 auto;
    background: #38bdf8;
    box-shadow: 0 0 8px rgba(56, 189, 248, 0.85);
    animation: sd-breathe 1.6s ease-in-out infinite;
  }
  .sd-dot.is-guide { background: #38bdf8; }
  .sd-dot.is-ask { background: #a78bfa; box-shadow: 0 0 8px rgba(167, 139, 250, 0.85); }
  .sd-dot.is-speaking { background: #34d399; box-shadow: 0 0 8px rgba(52, 211, 153, 0.85); }
  .sd-dot.is-warn { background: #fbbf24; box-shadow: 0 0 8px rgba(251, 191, 36, 0.8); animation: none; }
  .sd-dot.is-error { background: #f87171; box-shadow: 0 0 8px rgba(248, 113, 113, 0.8); animation: none; }

  @keyframes sd-breathe {
    0%, 100% { transform: scale(0.92); opacity: 0.78; }
    50% { transform: scale(1.18); opacity: 1; }
  }

  /* Seamless inline capsule input — looks like clean label until you type */
  .sd-input {
    flex: 1;
    min-width: 0;
    height: 100%;
    border: 0;
    outline: none;
    background: transparent;
    color: rgba(248, 250, 252, 0.96);
    caret-color: #0A84FF;
    font: inherit;
    font-size: 13.5px;
    font-weight: 500;
    letter-spacing: -0.012em;
    user-select: text;
    -webkit-user-select: text;
    cursor: text;
  }
  .sd-input::placeholder {
    color: rgba(226, 232, 240, 0.76);
    font-weight: 500;
  }

  .sd-line {
    flex: 1;
    min-width: 0;
    font-size: 13px;
    font-weight: 500;
    letter-spacing: -0.01em;
    color: rgba(244, 247, 252, 0.94);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .sd-line.is-two-line {
    white-space: normal;
    line-height: 1.38;
    font-size: 12.5px;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
  }

  /* Right-side single morphing orb button (Mic / Live Waveform / Send ↑ / Stop ■) */
  .sd-action-btn {
    width: 28px;
    height: 28px;
    padding: 0;
    border-radius: 999px;
    border: 0;
    background: transparent;
    color: rgba(235, 240, 248, 0.80);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    flex: 0 0 auto;
    transition: background .15s ease, color .15s ease, transform .14s ease;
  }
  .sd-action-btn:hover {
    background: rgba(255, 255, 255, 0.12);
    color: #fff;
  }
  .sd-action-btn.is-send {
    background: rgba(255, 255, 255, 0.92);
    color: #0f172a;
  }
  .sd-action-btn.is-send:hover {
    background: #fff;
    transform: scale(1.04);
  }
  .sd-action-btn.is-stop {
    background: rgba(239, 68, 68, 0.24);
    color: #fca5a5;
    box-shadow: inset 0 0 0 0.75px rgba(248, 113, 113, 0.40);
  }
  .sd-action-btn.is-stop:hover {
    background: rgba(239, 68, 68, 0.42);
    color: #fff;
  }

  /* Sleek 4-bar Siri-style micro waveform inside the 28px action orb */
  .sd-wave {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 2px;
    height: 14px;
  }
  .sd-wave-bar {
    width: 2px;
    height: 4px;
    border-radius: 2px;
    background: linear-gradient(180deg, #7dd3fc, #38bdf8);
    transition: height 70ms ease-out;
  }

  /* Compact inline pill buttons for Confirm / Resume */
  .sd-mini-actions {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    flex: 0 0 auto;
  }
  .sd-mini-btn {
    height: 24px;
    padding: 0 10px;
    border-radius: 999px;
    border: 0.75px solid rgba(255, 255, 255, 0.18);
    background: rgba(255, 255, 255, 0.10);
    color: rgba(248, 250, 252, 0.92);
    font: inherit;
    font-size: 11.5px;
    font-weight: 560;
    cursor: pointer;
    white-space: nowrap;
    transition: background .14s ease, color .14s ease;
  }
  .sd-mini-btn:hover { background: rgba(255, 255, 255, 0.20); color: #fff; }
  .sd-mini-btn.is-primary {
    background: rgba(10, 132, 255, 0.85);
    border-color: rgba(120, 198, 255, 0.45);
    color: #fff;
  }
  .sd-mini-btn.is-primary:hover { background: rgba(10, 132, 255, 1); }
  .sd-mini-btn.is-danger {
    background: rgba(239, 68, 68, 0.22);
    border-color: rgba(248, 113, 113, 0.42);
    color: #fecaca;
  }
  .sd-mini-btn.is-danger:hover { background: rgba(239, 68, 68, 0.38); color: #fff; }
`;
document.head.appendChild(style);

import { isSemanticallyComplete } from './modules/voice-mode/semanticEndpoint';

/* ────────────────────────────── Mic + Full-Duplex ASR Pipeline ────────────────────────────── */

interface ActiveMic {
  stop: () => void;
  getLevel: () => number;
}

function downsampleToInt16(input: Float32Array, inRate: number, outRate = 16000): ArrayBuffer {
  if (inRate <= outRate) {
    const out = new Int16Array(input.length);
    for (let i = 0; i < input.length; i++) {
      const s = Math.max(-1, Math.min(1, input[i]));
      out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return out.buffer;
  }
  const ratio = inRate / outRate;
  const len = Math.floor(input.length / ratio);
  const out = new Int16Array(len);
  for (let i = 0; i < len; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(input.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    for (let j = start; j < end; j++) sum += input[j];
    const avg = sum / Math.max(1, end - start);
    const s = Math.max(-1, Math.min(1, avg));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out.buffer;
}

async function openMicStream(
  onChunk: (pcm16: ArrayBuffer) => void,
  onSilence: () => void,
  getCurrentPartial: () => string,
): Promise<ActiveMic> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
  });
  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new AudioCtx();
  const source = ctx.createMediaStreamSource(stream);
  const processor = ctx.createScriptProcessor(2048, 1, 1);

  let heardSpeech = false;
  let lastSpeechAt = 0;
  let stopped = false;
  let currentLevel = 0;

  processor.onaudioprocess = (ev) => {
    if (stopped) return;
    const ch = ev.inputBuffer.getChannelData(0);
    let sq = 0;
    for (let i = 0; i < ch.length; i++) sq += ch[i] * ch[i];
    const rms = Math.sqrt(sq / ch.length);
    currentLevel = Math.min(1, rms * 14);
    const now = Date.now();
    if (rms > 0.015) {
      heardSpeech = true;
      lastSpeechAt = now;
    }
    onChunk(downsampleToInt16(ch, ctx.sampleRate, 16000));
    if (heardSpeech) {
      // Semantic endpointing: 380ms when partial is semantically complete, 680ms fallback (570ms faster than 950ms!)
      const silenceMs = now - lastSpeechAt;
      const thresholdMs = isSemanticallyComplete(getCurrentPartial()) ? 380 : 680;
      if (silenceMs > thresholdMs) {
        heardSpeech = false;
        onSilence();
      }
    }
  };

  source.connect(processor);
  processor.connect(ctx.destination);

  return {
    getLevel: () => currentLevel,
    stop: () => {
      if (stopped) return;
      stopped = true;
      currentLevel = 0;
      try { processor.disconnect(); } catch { /* ignore */ }
      try { source.disconnect(); } catch { /* ignore */ }
      try { void ctx.close(); } catch { /* ignore */ }
      for (const track of stream.getTracks()) {
        try { track.stop(); } catch { /* ignore */ }
      }
    },
  };
}

/* ────────────────────────────── App State ────────────────────────────── */

const bridge = window.skydiveBridge;
const root = document.getElementById('skydive-root')!;

let currentSnap: SkydiveSnapshot = {
  active: false,
  phase: 'idle',
  mode: 'control',
  speedTier: 'default',
  narration: 'concise',
  overlaySkin: 'aurora',
  micActive: false,
  partialTranscript: '',
  lastTranscript: '',
  narrationText: '',
  activeApp: '',
  privacyMasked: false,
  pendingConfirm: null,
  steeringQueueDepth: 0,
  updatedAt: Date.now(),
};

interface DrainingStream {
  lastPartial: string;
  timer: number;
}

let activeMic: ActiveMic | null = null;
let activeStreamId: string | null = null;
let activePartialText = '';
const drainingStreams = new Map<string, DrainingStream>();
let rearmTimer = 0;
let waveRaf = 0;
let waveBars: HTMLElement[] = [];
let currentAudio: HTMLAudioElement | null = null;
let speakSessionSeq = 0;
let silentToastTimer = 0;
let draftCommand = '';
let inputFocused = false;
let inputComposing = false;
let pendingRenderAfterCompose = false;
let micUnavailableHint: string | null = null;

function stopSpeakingNow(): void {
  speakSessionSeq++;
  if (silentToastTimer) {
    window.clearTimeout(silentToastTimer);
    silentToastTimer = 0;
  }
  if (currentAudio) {
    try { currentAudio.pause(); currentAudio.src = ''; } catch { /* ignore */ }
    currentAudio = null;
  }
  if ('speechSynthesis' in window) {
    try { window.speechSynthesis.cancel(); } catch { /* ignore */ }
  }
}

async function speakText(text: string): Promise<void> {
  if (!text.trim()) return;
  stopSpeakingNow();
  const seq = speakSessionSeq;
  const startedAt = Date.now();
  const finishWithHold = () => {
    if (seq !== speakSessionSeq) return;
    // Keep concise spoken reply readable for at least 2.8s before smoothly morphing back to 42px capsule
    const remaining = Math.max(0, 2800 - (Date.now() - startedAt));
    window.setTimeout(() => {
      if (seq === speakSessionSeq && currentSnap.phase === 'speaking') {
        bridge?.action('finish_speaking');
      }
    }, remaining);
  };

  try {
    const res = (await bridge?.ttsSpeak(text)) as { audioBase64?: string; mimeType?: string } | undefined;
    if (seq !== speakSessionSeq) return;
    if (res?.audioBase64) {
      const mime = res.mimeType || 'audio/mpeg';
      const audio = new Audio(`data:${mime};base64,${res.audioBase64}`);
      currentAudio = audio;
      audio.onended = () => {
        if (currentAudio === audio) currentAudio = null;
        finishWithHold();
      };
      audio.onerror = () => {
        if (currentAudio === audio) currentAudio = null;
        finishWithHold();
      };
      await audio.play().catch(() => {
        if (currentAudio === audio) currentAudio = null;
        finishWithHold();
      });
      return;
    }
  } catch { /* fallback to system speechSynthesis */ }

  if (seq !== speakSessionSeq) return;
  if ('speechSynthesis' in window) {
    try {
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = /[\u4e00-\u9fa5]/.test(text) ? 'zh-CN' : 'en-US';
      utter.rate = 1.08;
      utter.onend = () => finishWithHold();
      utter.onerror = () => finishWithHold();
      window.speechSynthesis.speak(utter);
      return;
    } catch { /* ignore */ }
  }
  finishWithHold();
}

function clearDrainingStream(streamId: string): DrainingStream | undefined {
  const entry = drainingStreams.get(streamId);
  if (entry) {
    window.clearTimeout(entry.timer);
    drainingStreams.delete(streamId);
  }
  return entry;
}

function stopMicAudioOnly(): void {
  if (waveRaf) {
    cancelAnimationFrame(waveRaf);
    waveRaf = 0;
  }
  if (activeMic) {
    try { activeMic.stop(); } catch { /* ignore */ }
    activeMic = null;
  }
}

function finalizeCurrentUtteranceAndRearm(streamId: string): void {
  if (activeStreamId !== streamId) return;
  const capturedPartial = activePartialText;
  activeStreamId = null;
  activePartialText = '';
  stopMicAudioOnly();

  const timer = window.setTimeout(() => {
    const entry = drainingStreams.get(streamId);
    drainingStreams.delete(streamId);
    const fallback = entry?.lastPartial.trim();
    if (fallback) void bridge?.sendFinalTranscript(fallback);
  }, 4500);
  drainingStreams.set(streamId, { lastPartial: capturedPartial, timer });

  void bridge?.sttStop(streamId).catch(() => {});

  if (currentSnap.active && currentSnap.micActive) {
    if (rearmTimer) window.clearTimeout(rearmTimer);
    rearmTimer = window.setTimeout(() => {
      rearmTimer = 0;
      if (currentSnap.active && currentSnap.micActive) void startMicPipeline();
    }, 220);
  }
}

async function startMicPipeline(): Promise<void> {
  if (activeMic || !bridge) return;
  try {
    const startRes = await bridge.sttStart();
    if (!startRes?.ok || !startRes.streamId) {
      micUnavailableHint = '输入指令回车，或右键配语音';
      render();
      return;
    }
    const streamId = startRes.streamId;
    activeStreamId = streamId;
    activePartialText = '';
    micUnavailableHint = null;

    activeMic = await openMicStream(
      (pcm16) => {
        if (activeStreamId === streamId) bridge.sttAudio(streamId, pcm16);
      },
      () => finalizeCurrentUtteranceAndRearm(streamId),
      () => activePartialText,
    );
    startWaveLoop();
    render();
  } catch {
    micUnavailableHint = '无麦克风权限 · 可直接打字';
    render();
  }
}

function stopMicPipeline(clearPendingDrains = false): void {
  if (rearmTimer) {
    window.clearTimeout(rearmTimer);
    rearmTimer = 0;
  }
  stopMicAudioOnly();
  const sid = activeStreamId;
  activeStreamId = null;
  activePartialText = '';
  if (sid) void bridge?.sttStop(sid).catch(() => {});
  if (clearPendingDrains) {
    for (const [id, entry] of drainingStreams.entries()) {
      window.clearTimeout(entry.timer);
      drainingStreams.delete(id);
    }
  }
}

function startWaveLoop(): void {
  if (waveRaf) cancelAnimationFrame(waveRaf);
  const tick = () => {
    const lvl = activeMic?.getLevel() ?? 0;
    const t = performance.now() / 160;
    for (let i = 0; i < waveBars.length; i++) {
      const idle = 3 + Math.sin(t + i * 1.1) * 1.4;
      const driven = 3 + Math.min(11, lvl * (7 + ((i * 3) % 5)));
      waveBars[i].style.height = `${Math.max(3, Math.round(lvl > 0.04 ? driven : idle))}px`;
    }
    if (activeMic) waveRaf = requestAnimationFrame(tick);
  };
  waveRaf = requestAnimationFrame(tick);
}

/* ────────────────────────────── Drag & Submit Helpers ────────────────────────────── */

let dragActive = false;
let dragMoved = false;
let dragLastX = 0;
let dragLastY = 0;

window.addEventListener('pointermove', (e) => {
  if (!dragActive) return;
  const dx = e.screenX - dragLastX;
  const dy = e.screenY - dragLastY;
  if (!dragMoved && Math.hypot(dx, dy) < 5) return;
  dragMoved = true;
  dragLastX = e.screenX;
  dragLastY = e.screenY;
  bridge?.dragBy(dx, dy);
});
const endGlobalDrag = () => { dragActive = false; };
window.addEventListener('pointerup', endGlobalDrag);
window.addEventListener('pointercancel', endGlobalDrag);

function bindCapsuleDrag(pill: HTMLElement): void {
  pill.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement)?.closest('button')) return;
    dragActive = true;
    dragMoved = false;
    dragLastX = e.screenX;
    dragLastY = e.screenY;
  });
}

function submitCommand(raw: string): void {
  const text = raw.trim();
  if (!text) return;
  draftCommand = '';
  inputFocused = false;
  bridge?.setFocusable?.(false);
  if (!currentSnap.active) {
    bridge?.action('start_listening');
  }
  void bridge?.sendFinalTranscript(text, 'text');
}

function placeholderForMode(mode: SkydiveMode): string {
  if (micUnavailableHint && !draftCommand) return micUnavailableHint;
  if (mode === 'guide') return '指引屏幕';
  if (mode === 'ask') return '问问屏幕';
  return '控制电脑';
}

/* ────────────────────────────── Render Morphing Liquid Glass Capsule ────────────────────────────── */

function isDefaultCapsulePhase(snap: SkydiveSnapshot): boolean {
  if (snap.phase === 'confirming' && snap.pendingConfirm) return false;
  if (snap.phase === 'speaking' && snap.narrationText) return false;
  if (snap.phase === 'acting' || snap.phase === 'observing' || snap.phase === 'steered') return false;
  if (snap.phase === 'takeover' || snap.phase === 'paused' || snap.phase === 'error') return false;
  return true;
}

function render(): void {
  const prevInput = root.querySelector<HTMLInputElement>('.sd-input');
  const isEditingInput = !!prevInput && document.activeElement === prevInput;
  /* 正在打字/中文 IME 拼字且仍处于默认胶囊态时，原地更新占位/按钮而不销毁重绘 DOM，防止光标跳动和 IME 候选框被打断 */
  if (isEditingInput && isDefaultCapsulePhase(currentSnap) && (inputComposing || inputFocused)) {
    if (inputComposing) {
      pendingRenderAfterCompose = true;
      return;
    }
    prevInput.placeholder = placeholderForMode(currentSnap.mode);
    const pillEl = root.querySelector<HTMLElement>('.sd-pill');
    if (pillEl) pillEl.classList.toggle('is-listening', currentSnap.active);
    return;
  }
  const preserveFocus = inputFocused && isEditingInput;
  const selStart = preserveFocus ? prevInput?.selectionStart : null;
  const selEnd = preserveFocus ? prevInput?.selectionEnd : null;

  root.innerHTML = '';
  waveBars = [];

  const wrap = document.createElement('div');
  wrap.className = `sd-wrap${inputFocused ? ' is-focused' : ''}`;
  wrap.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    bridge?.action('show_menu');
  });

  // Floating macOS 26 glass × badge tucked at top-left shoulder
  const closeOrb = document.createElement('button');
  closeOrb.type = 'button';
  closeOrb.className = 'sd-close-orb';
  closeOrb.innerHTML = CLOSE_SVG;
  closeOrb.title = '关闭 (右键切换模式/设置)';
  closeOrb.onclick = (e) => {
    e.stopPropagation();
    stopSpeakingNow();
    bridge?.action('hide_pill');
  };
  wrap.appendChild(closeOrb);

  const pill = document.createElement('div');
  pill.className = 'sd-pill';
  bindCapsuleDrag(pill);

  // ── 1. High-risk Confirmation Morph (344 × 44) ──
  if (currentSnap.phase === 'confirming' && currentSnap.pendingConfirm) {
    pill.classList.add('is-confirming');
    const dot = document.createElement('span');
    dot.className = 'sd-dot is-warn';
    const line = document.createElement('span');
    line.className = 'sd-line';
    line.textContent = currentSnap.pendingConfirm.summary || '确认执行敏感操作？';
    line.title = currentSnap.pendingConfirm.riskReason;

    const actions = document.createElement('div');
    actions.className = 'sd-mini-actions';
    const deny = document.createElement('button');
    deny.type = 'button';
    deny.className = 'sd-mini-btn is-danger';
    deny.textContent = '取消';
    deny.onclick = () => { void bridge?.respondConfirm(false); };
    const allow = document.createElement('button');
    allow.type = 'button';
    allow.className = 'sd-mini-btn is-primary';
    allow.textContent = '允许';
    allow.onclick = () => { void bridge?.respondConfirm(true); };
    actions.append(deny, allow);

    pill.append(dot, line, actions);
    wrap.appendChild(pill);
    root.appendChild(wrap);
    return;
  }

  // ── 2. Speaking / Spoken Reply Morph (336 × 60, auto-collapses after reply) ──
  if (currentSnap.phase === 'speaking' && currentSnap.narrationText) {
    pill.classList.add('is-speaking');
    const dot = document.createElement('span');
    dot.className = 'sd-dot is-speaking';
    const line = document.createElement('span');
    line.className = 'sd-line is-two-line';
    line.textContent = currentSnap.narrationText;
    line.title = '点击返回指令栏';
    line.onclick = () => {
      stopSpeakingNow();
      bridge?.action('finish_speaking');
    };

    const stopBtn = document.createElement('button');
    stopBtn.type = 'button';
    stopBtn.className = 'sd-action-btn is-stop';
    stopBtn.innerHTML = STOP_SVG;
    stopBtn.title = '打断播报';
    stopBtn.onclick = (e) => {
      e.stopPropagation();
      stopSpeakingNow();
      bridge?.action('finish_speaking');
    };

    pill.append(dot, line, stopBtn);
    wrap.appendChild(pill);
    root.appendChild(wrap);
    return;
  }

  // ── 3. Observing / Acting / Live-Steering Morph (308 × 42) ──
  if (currentSnap.phase === 'acting' || currentSnap.phase === 'observing' || currentSnap.phase === 'steered') {
    pill.classList.add('is-acting');
    const dot = document.createElement('span');
    dot.className = 'sd-dot';
    const line = document.createElement('span');
    line.className = 'sd-line';
    line.textContent =
      currentSnap.partialTranscript
      || currentSnap.narrationText
      || (currentSnap.phase === 'observing'
        ? '正在看屏幕…'
        : currentSnap.activeApp
          ? `正在操控 · ${currentSnap.activeApp}`
          : '正在执行…');

    const stopBtn = document.createElement('button');
    stopBtn.type = 'button';
    stopBtn.className = 'sd-action-btn is-stop';
    stopBtn.innerHTML = STOP_SVG;
    stopBtn.title = '立即急停 (0ms)';
    stopBtn.onclick = (e) => {
      e.stopPropagation();
      stopSpeakingNow();
      bridge?.action('emergency_stop');
    };

    pill.append(dot, line, stopBtn);
    wrap.appendChild(pill);
    root.appendChild(wrap);
    return;
  }

  // ── 4. Takeover / Paused / Error Morph (308 × 42) ──
  if (currentSnap.phase === 'takeover' || currentSnap.phase === 'paused' || currentSnap.phase === 'error') {
    pill.classList.add('is-warn');
    const dot = document.createElement('span');
    dot.className = `sd-dot ${currentSnap.phase === 'error' ? 'is-error' : 'is-warn'}`;
    const line = document.createElement('span');
    line.className = 'sd-line';
    line.textContent =
      currentSnap.phase === 'error'
        ? (currentSnap.errorMessage || '执行受阻')
        : currentSnap.phase === 'takeover'
          ? '已交还鼠标控制'
          : '已暂停';

    const actions = document.createElement('div');
    actions.className = 'sd-mini-actions';
    const resumeBtn = document.createElement('button');
    resumeBtn.type = 'button';
    resumeBtn.className = 'sd-mini-btn is-primary';
    resumeBtn.textContent = '继续';
    resumeBtn.onclick = () => bridge?.action('resume_takeover');
    actions.appendChild(resumeBtn);

    pill.append(dot, line, actions);
    wrap.appendChild(pill);
    root.appendChild(wrap);
    return;
  }

  // ── 5. Default Minimal macOS 26 Liquid Glass Capsule (256~268 × 42) ──
  // Directly editable input ("控制电脑") + single morphing Mic / Siri Waveform / Send ↑ orb
  if (currentSnap.active) pill.classList.add('is-listening');

  if (currentSnap.mode !== 'control' || currentSnap.privacyMasked) {
    const dot = document.createElement('span');
    dot.className = `sd-dot ${currentSnap.privacyMasked ? 'is-warn' : currentSnap.mode === 'ask' ? 'is-ask' : 'is-guide'}`;
    dot.title = currentSnap.privacyMasked
      ? '敏感窗口隐私遮蔽中'
      : currentSnap.mode === 'ask' ? '问答模式（右键切换）' : '指引模式（右键切换）';
    pill.appendChild(dot);
  }

  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'sd-input';
  input.placeholder = placeholderForMode(currentSnap.mode);
  input.value = draftCommand || currentSnap.partialTranscript || '';
  input.setAttribute('aria-label', '控制电脑');
  input.addEventListener('pointerdown', () => {
    bridge?.setFocusable?.(true);
  });
  input.addEventListener('focus', () => {
    inputFocused = true;
    wrap.classList.add('is-focused');
    bridge?.setFocusable?.(true);
  });
  input.addEventListener('blur', () => {
    inputFocused = false;
    wrap.classList.remove('is-focused');
    bridge?.setFocusable?.(false);
  });

  const actionBtn = document.createElement('button');
  actionBtn.type = 'button';

  const syncActionButton = () => {
    const hasText = !!draftCommand.trim();
    waveBars = [];
    actionBtn.innerHTML = '';
    if (hasText) {
      actionBtn.className = 'sd-action-btn is-send';
      actionBtn.innerHTML = SEND_SVG;
      actionBtn.title = '发送指令 (Enter)';
      actionBtn.onclick = (e) => {
        e.stopPropagation();
        if (draftCommand.trim()) {
          const toSend = draftCommand;
          input.blur();
          submitCommand(toSend);
        }
      };
    } else if (currentSnap.active && currentSnap.micActive && activeMic) {
      actionBtn.className = 'sd-action-btn';
      actionBtn.title = '正在聆听（点击静音 · 右键切换模式/设置）';
      const wave = document.createElement('span');
      wave.className = 'sd-wave';
      for (let i = 0; i < 4; i++) {
        const bar = document.createElement('span');
        bar.className = 'sd-wave-bar';
        bar.style.height = `${4 + ((i * 3) % 6)}px`;
        wave.appendChild(bar);
        waveBars.push(bar);
      }
      actionBtn.appendChild(wave);
      actionBtn.onclick = (e) => {
        e.stopPropagation();
        bridge?.action('toggle_mic');
      };
    } else {
      actionBtn.className = 'sd-action-btn';
      actionBtn.innerHTML = MIC_SVG;
      actionBtn.title = currentSnap.active
        ? '点击开启麦克风（右键切换模式/设置）'
        : '点击开始语音操控（右键切换模式/设置）';
      actionBtn.onclick = (e) => {
        e.stopPropagation();
        bridge?.action(currentSnap.active ? 'toggle_mic' : 'start_listening');
      };
    }
  };
  syncActionButton();

  input.addEventListener('compositionstart', () => {
    inputComposing = true;
  });
  input.addEventListener('compositionend', () => {
    inputComposing = false;
    draftCommand = input.value;
    syncActionButton();
    if (pendingRenderAfterCompose) {
      pendingRenderAfterCompose = false;
      if (!isDefaultCapsulePhase(currentSnap)) render();
    }
  });
  input.addEventListener('input', () => {
    draftCommand = input.value;
    syncActionButton();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      if (draftCommand.trim()) {
        const toSend = draftCommand;
        input.blur();
        submitCommand(toSend);
      }
    } else if (e.key === 'Escape') {
      draftCommand = '';
      input.value = '';
      input.blur();
      syncActionButton();
    }
  });

  pill.append(input, actionBtn);
  wrap.appendChild(pill);
  root.appendChild(wrap);

  if (preserveFocus) {
    input.focus();
    if (selStart !== null && selEnd !== null) {
      try { input.setSelectionRange(selStart, selEnd); } catch { /* ignore */ }
    }
  }
}

/* ────────────────────────────── IPC Wiring ────────────────────────────── */

if (bridge) {
  bridge.onState((snap) => {
    const wasMicWanted = currentSnap.active && currentSnap.micActive;
    const prevPhase = currentSnap.phase;
    currentSnap = snap;
    const nowMicWanted = snap.active && snap.micActive;
    if (nowMicWanted && !wasMicWanted) {
      void startMicPipeline();
    } else if (!nowMicWanted && wasMicWanted) {
      stopMicPipeline(!snap.active);
    }
    if (!snap.active) {
      stopSpeakingNow();
    } else if (snap.phase === 'speaking' && prevPhase !== 'speaking') {
      // Auto-dismiss silent text-mode reply toast cleanly after 3.4s if no TTS playback started
      if (silentToastTimer) window.clearTimeout(silentToastTimer);
      const seqAtToast = speakSessionSeq;
      silentToastTimer = window.setTimeout(() => {
        silentToastTimer = 0;
        if (seqAtToast === speakSessionSeq && currentSnap.phase === 'speaking' && !currentAudio && !window.speechSynthesis?.speaking) {
          bridge?.action('finish_speaking');
        }
      }, 3400);
    } else if (snap.phase !== 'speaking' && silentToastTimer) {
      window.clearTimeout(silentToastTimer);
      silentToastTimer = 0;
    }
    render();
  });

  bridge.onSttEvent((evt) => {
    const isActive = !!activeStreamId && evt.streamId === activeStreamId;
    const isDraining = drainingStreams.has(evt.streamId);
    if (!isActive && !isDraining) return;

    if (evt.type === 'transcript' && evt.text) {
      const cleaned = evt.text.trim();
      if (isActive) activePartialText = cleaned;
      if (isDraining) {
        const d = drainingStreams.get(evt.streamId);
        if (d) d.lastPartial = cleaned;
      }
      if (cleaned) void bridge.sendPartialTranscript(cleaned);
    } else if (evt.type === 'final') {
      const drained = clearDrainingStream(evt.streamId);
      const finalText = (evt.text || drained?.lastPartial || '').trim();
      if (isActive) {
        activeStreamId = null;
        activePartialText = '';
        stopMicAudioOnly();
      }
      if (finalText) void bridge.sendFinalTranscript(finalText);
      if (currentSnap.active && currentSnap.micActive && !activeMic) {
        if (rearmTimer) window.clearTimeout(rearmTimer);
        rearmTimer = window.setTimeout(() => {
          rearmTimer = 0;
          if (currentSnap.active && currentSnap.micActive) void startMicPipeline();
        }, 220);
      }
    } else if (evt.type === 'error') {
      clearDrainingStream(evt.streamId);
      if (isActive) {
        stopMicPipeline(false);
        micUnavailableHint = '语音识别不可用 · 可直接打字';
        render();
      }
    } else if (evt.type === 'close') {
      const drained = clearDrainingStream(evt.streamId);
      const fallback = drained?.lastPartial.trim();
      if (fallback) void bridge.sendFinalTranscript(fallback);
    }
  });

  bridge.onSpeak?.(({ text }) => {
    void speakText(text);
  });

  bridge.onStopSpeak?.(() => {
    stopSpeakingNow();
  });

  bridge.hello();
}

window.__skydiveDemo = (mode) => {
  if (mode === 'compact') {
    currentSnap = { ...currentSnap, active: false, phase: 'idle', partialTranscript: '', narrationText: '' };
  } else if (mode === 'listening') {
    currentSnap = { ...currentSnap, active: true, phase: 'listening', micActive: true, partialTranscript: '', narrationText: '' };
  } else if (mode === 'acting') {
    currentSnap = { ...currentSnap, active: true, phase: 'acting', activeApp: 'Safari', narrationText: '正在打开 GitHub PR 页面…' };
  } else if (mode === 'speaking') {
    currentSnap = { ...currentSnap, active: true, phase: 'speaking', narrationText: '屏幕上是 Mevrel 和访达应用列表。' };
  } else if (mode === 'confirming') {
    currentSnap = {
      ...currentSnap,
      active: true,
      phase: 'confirming',
      pendingConfirm: {
        id: 'demo-1',
        summary: '确认发送这封邮件？',
        riskReason: '发送不可撤回',
        expiresAt: Date.now() + 15000,
      },
    };
  }
  render();
};

render();
