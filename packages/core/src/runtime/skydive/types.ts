/**
 * Skydive — Full-Duplex Voice Computer Control Types & Contracts (SD-001 ~ SD-230)
 */

import type { SkydiveAnnotationPrimitive } from '@mevrel/platform/shared/computerPointerBus.js';

export type SkydivePhase =
  | 'idle'
  | 'arming'
  | 'listening'
  | 'observing'
  | 'acting'
  | 'speaking'
  | 'steered'
  | 'paused'
  | 'takeover'
  | 'confirming'
  | 'error';

export type SkydiveMode = 'control' | 'guide' | 'ask';
export type SkydiveSpeedTier = 'default' | 'fastest' | 'careful';
export type SkydiveNarrationStyle = 'concise' | 'guided' | 'silent';
export type SkydiveOverlaySkin = 'aurora' | 'classic';

export interface SkydiveConfig {
  mode: SkydiveMode;
  speedTier: SkydiveSpeedTier;
  narration: SkydiveNarrationStyle;
  overlaySkin: SkydiveOverlaySkin;
  /** Automatic privacy redaction for password managers / banking / blocked apps */
  privacyMaskEnabled: boolean;
  /** Extra user-defined app names or window-title patterns to mask from screen capture */
  blockedApps: string[];
  /** Physical mouse movement threshold in pixels that triggers instant user takeover */
  takeoverMoveThresholdPx: number;
  /** Confirm timeout in milliseconds (auto-denies safely on timeout) */
  confirmTimeoutMs: number;
  /** Preferred language for spoken cues & labels ('zh' | 'en') */
  locale: 'zh' | 'en';
}

export const DEFAULT_SKYDIVE_CONFIG: SkydiveConfig = {
  mode: 'control',
  speedTier: 'default',
  narration: 'concise',
  overlaySkin: 'aurora',
  privacyMaskEnabled: true,
  blockedApps: [],
  takeoverMoveThresholdPx: 36,
  confirmTimeoutMs: 15_000,
  locale: 'zh',
};

export interface SkydivePendingConfirm {
  id: string;
  summary: string;
  riskReason: string;
  createdAt: number;
  expiresAt: number;
}

export interface SkydiveAuditEntry {
  id: string;
  ts: number;
  kind:
    | 'session_start'
    | 'session_stop'
    | 'emergency_stop'
    | 'mode_switch'
    | 'fast_command'
    | 'live_steer'
    | 'dispatch'
    | 'takeover'
    | 'confirm_request'
    | 'confirm_approved'
    | 'confirm_denied'
    | 'privacy_masked'
    | 'annotate'
    | 'error';
  transcript?: string;
  detail: string;
  app?: string;
  latencyMs?: number;
}

export interface SkydiveSessionSnapshot {
  active: boolean;
  phase: SkydivePhase;
  mode: SkydiveMode;
  speedTier: SkydiveSpeedTier;
  narration: SkydiveNarrationStyle;
  overlaySkin: SkydiveOverlaySkin;
  micActive: boolean;
  partialTranscript: string;
  lastTranscript: string;
  narrationText: string;
  activeApp: string;
  privacyMasked: boolean;
  privacyReason?: string;
  pendingConfirm: SkydivePendingConfirm | null;
  steeringQueueDepth: number;
  errorMessage?: string;
  updatedAt: number;
}

export type FastLocalCommandId =
  | 'scroll_down'
  | 'scroll_up'
  | 'nav_back'
  | 'nav_forward'
  | 'reload'
  | 'undo'
  | 'redo'
  | 'copy'
  | 'paste'
  | 'select_all'
  | 'new_tab'
  | 'close_tab'
  | 'save'
  | 'screenshot'
  | 'open_app'
  | 'switch_app'
  | 'minimize_window'
  | 'hide_window'
  | 'spotlight'
  | 'volume_up'
  | 'volume_down'
  | 'volume_mute'
  | 'play_pause'
  | 'next_track';

export type SkydiveIntentResult =
  | { kind: 'emergency_stop'; matchedPhrase: string }
  | { kind: 'confirm_reply'; approved: boolean; matchedPhrase: string }
  | { kind: 'mode_switch'; nextMode?: SkydiveMode; nextNarration?: SkydiveNarrationStyle; matchedPhrase: string }
  | { kind: 'fast_command'; command: FastLocalCommandId; arg?: string; labelZh: string; labelEn: string }
  | { kind: 'live_steer'; text: string }
  | { kind: 'visual_qa'; text: string }
  | { kind: 'direct_action'; text: string }
  | { kind: 'deep_task'; text: string };

export interface SkydiveFrameSample {
  id: string;
  ts: number;
  app: string;
  windowTitle: string;
  width: number;
  height: number;
  /** Compact perceptual fingerprint (hex) for zero-allocation frame diffing */
  fingerprint: string;
  /** True if frame pixels were suppressed by PrivacyMask */
  redacted: boolean;
  redactionReason?: string;
  /** Optional base64 jpeg/png payload (omitted when redacted) */
  imageBase64?: string;
}

export interface SkydiveFastCommandExecResult {
  ok: boolean;
  spokenCue?: string;
  error?: string;
}

export interface SkydiveControllerCallbacks {
  /** Execute a fast local OS/browser shortcut without LLM round-trip */
  onFastCommand?: (
    cmd: FastLocalCommandId,
    ctx: { app: string; mode: SkydiveMode; arg?: string },
  ) => Promise<SkydiveFastCommandExecResult> | SkydiveFastCommandExecResult;
  /** Dispatch a voice/text utterance to the active Agent / VLM computer-use loop */
  onDispatchUtterance?: (req: {
    intent: 'visual_qa' | 'direct_action' | 'deep_task' | 'live_steer';
    text: string;
    mode: SkydiveMode;
    speedTier: SkydiveSpeedTier;
    activeApp: string;
    latestFrame: SkydiveFrameSample | null;
    source: 'voice' | 'text';
    signal: AbortSignal;
  }) => Promise<void> | void;
  /** Immediately abort any running OS/browser/agent execution */
  onEmergencyAbort?: (reason: 'voice_stop' | 'user_takeover' | 'session_stop') => void;
  /** Speak a short narration cue (TTS) */
  onSpeak?: (text: string) => void;
  /** Immediately cut off any playing TTS audio (barge-in) */
  onStopSpeaking?: () => void;
  /** Push on-screen visual annotations to overlay */
  onAnnotate?: (annotations: SkydiveAnnotationPrimitive[], skin: SkydiveOverlaySkin) => void;
}
