/**
 * SkydiveController — Full-Duplex Voice Computer Control State Machine
 *
 * Implements:
 *  - SD-001 ~ SD-010: Session lifecycle, modes (control/guide/ask), speed tiers, audit log
 *  - SD-066 ~ SD-070: Full-duplex barge-in, 0ms emergency stop on partial ASR, LiveSteeringQueue
 *  - SD-166 ~ SD-170: Concise action narrator & fast local command routing
 *  - SD-201 ~ SD-204: Instant physical mouse takeover (>36px outside synthetic grace window)
 *                     + Sensitive-action confirmation gate (voice "确认"/"取消" or pill click)
 */

import {
  DEFAULT_SKYDIVE_CONFIG,
  type FastLocalCommandId,
  type SkydiveAuditEntry,
  type SkydiveConfig,
  type SkydiveControllerCallbacks,
  type SkydiveMode,
  type SkydivePendingConfirm,
  type SkydivePhase,
  type SkydiveSessionSnapshot,
} from './types.js';
import {
  classifySkydiveUtterance,
  detectSensitiveVoiceAction,
  matchEmergencyStop,
} from './intentRouter.js';
import { evaluatePrivacyMask, LiveVisionFeed } from './liveVisionFeed.js';

const AUDIT_MAX = 200;
const SYNTHETIC_POINTER_GRACE_MS = 140;

interface PendingConfirmResolver {
  confirm: SkydivePendingConfirm;
  timer: ReturnType<typeof setTimeout>;
  resolve: (approved: boolean) => void;
}

export class SkydiveController {
  private config: SkydiveConfig;
  private callbacks: SkydiveControllerCallbacks;
  public readonly visionFeed: LiveVisionFeed;

  private active = false;
  private phase: SkydivePhase = 'idle';
  private micActive = false;
  private partialTranscript = '';
  private lastTranscript = '';
  private narrationText = '';
  private activeApp = '';
  private privacyMasked = false;
  private privacyReason: string | undefined;
  private errorMessage: string | undefined;

  private currentAbort: AbortController | null = null;
  private steeringQueue: string[] = [];
  private pendingConfirm: PendingConfirmResolver | null = null;
  private lastSyntheticPointer: { x: number; y: number; ts: number } | null = null;
  private lastPhysicalAnchor: { x: number; y: number } | null = null;

  private auditLog: SkydiveAuditEntry[] = [];
  private auditSeq = 0;
  private stateListeners = new Set<(snap: SkydiveSessionSnapshot) => void>();

  constructor(
    initialConfig?: Partial<SkydiveConfig>,
    callbacks: SkydiveControllerCallbacks = {},
  ) {
    this.config = { ...DEFAULT_SKYDIVE_CONFIG, ...initialConfig };
    this.callbacks = callbacks;
    this.visionFeed = new LiveVisionFeed({
      privacyEnabled: this.config.privacyMaskEnabled,
      blockedApps: this.config.blockedApps,
    });
  }

  /* ────────────────────────── Subscription & Snapshot ────────────────────────── */

  onStateChange(cb: (snap: SkydiveSessionSnapshot) => void): () => void {
    this.stateListeners.add(cb);
    return () => { this.stateListeners.delete(cb); };
  }

  getConfig(): SkydiveConfig {
    return { ...this.config, blockedApps: [...this.config.blockedApps] };
  }

  getSnapshot(): SkydiveSessionSnapshot {
    return {
      active: this.active,
      phase: this.phase,
      mode: this.config.mode,
      speedTier: this.config.speedTier,
      narration: this.config.narration,
      overlaySkin: this.config.overlaySkin,
      micActive: this.micActive,
      partialTranscript: this.partialTranscript,
      lastTranscript: this.lastTranscript,
      narrationText: this.narrationText,
      activeApp: this.activeApp,
      privacyMasked: this.privacyMasked,
      privacyReason: this.privacyReason,
      pendingConfirm: this.pendingConfirm ? { ...this.pendingConfirm.confirm } : null,
      steeringQueueDepth: this.steeringQueue.length,
      errorMessage: this.errorMessage,
      updatedAt: Date.now(),
    };
  }

  getAuditLog(limit = 50): SkydiveAuditEntry[] {
    return this.auditLog.slice(-Math.max(1, limit));
  }

  clearAuditLog(): void {
    this.auditLog.length = 0;
  }

  /* ────────────────────────── Lifecycle & Config ────────────────────────── */

  start(opts?: { mode?: SkydiveMode; startListening?: boolean }): SkydiveSessionSnapshot {
    if (opts?.mode) this.config.mode = opts.mode;
    this.active = true;
    this.errorMessage = undefined;
    this.micActive = opts?.startListening !== false;
    this.phase = this.micActive ? 'listening' : 'arming';
    this.partialTranscript = '';
    this.narrationText = this.localeText('我在听，请说指令', 'Listening — tell me what to do');
    this.recordAudit('session_start', `Started in ${this.config.mode} mode`);
    this.emit();
    return this.getSnapshot();
  }

  stop(): SkydiveSessionSnapshot {
    this.abortCurrentExecution('session_stop');
    this.resolvePendingConfirm(false, 'session_stopped');
    this.callbacks.onStopSpeaking?.();
    this.callbacks.onAnnotate?.([{ kind: 'clear' }], this.config.overlaySkin);
    this.active = false;
    this.micActive = false;
    this.phase = 'idle';
    this.partialTranscript = '';
    this.steeringQueue.length = 0;
    this.narrationText = '';
    this.recordAudit('session_stop', 'Session stopped');
    this.emit();
    return this.getSnapshot();
  }

  setConfig(partial: Partial<SkydiveConfig>): SkydiveConfig {
    this.config = {
      ...this.config,
      ...partial,
      blockedApps: partial.blockedApps ? [...partial.blockedApps] : this.config.blockedApps,
    };
    this.visionFeed.setPrivacyPolicy(this.config.privacyMaskEnabled, this.config.blockedApps);
    this.refreshPrivacyState(this.activeApp, '');
    this.emit();
    return this.getConfig();
  }

  setMode(mode: SkydiveMode): SkydiveSessionSnapshot {
    this.config.mode = mode;
    if (mode !== 'control') {
      // Entering guide/ask mode immediately cancels active clicking actions
      this.abortCurrentExecution('voice_stop');
    }
    this.recordAudit('mode_switch', `Switched to ${mode}`);
    const cue = mode === 'guide'
      ? this.localeText('已切到仅指引模式，只标注不点击', 'Guide mode — annotations only')
      : mode === 'ask'
        ? this.localeText('已切到屏幕问答模式', 'Ask mode — visual Q&A only')
        : this.localeText('已切回操控模式', 'Control mode active');
    this.narrate(cue);
    this.emit();
    return this.getSnapshot();
  }

  setActiveApp(app: string, windowTitle = ''): void {
    this.activeApp = app;
    this.refreshPrivacyState(app, windowTitle);
    this.emit();
  }

  /* ────────────────────────── Full-Duplex Voice Input ────────────────────────── */

  /**
   * Called on EVERY streaming partial ASR frame.
   * Implements 0ms emergency stop AND full-duplex TTS barge-in.
   */
  ingestPartialTranscript(partial: string): { stopped: boolean; bargedIn: boolean } {
    if (!this.active) return { stopped: false, bargedIn: false };
    const text = partial.trim();
    this.partialTranscript = text;

    let bargedIn = false;
    if (this.phase === 'speaking' && text.length >= 2) {
      this.callbacks.onStopSpeaking?.();
      this.phase = 'listening';
      bargedIn = true;
    }

    const stopPhrase = matchEmergencyStop(text);
    if (stopPhrase) {
      this.triggerEmergencyStop(stopPhrase, text);
      return { stopped: true, bargedIn };
    }

    this.emit();
    return { stopped: false, bargedIn };
  }

  /**
   * Called when VAD / semantic endpointing finalizes an utterance.
   */
  async ingestFinalTranscript(rawText: string, opts?: { source?: 'voice' | 'text' }): Promise<void> {
    if (!this.active) return;
    const text = rawText.trim();
    if (!text) return;
    const source: 'voice' | 'text' = opts?.source === 'text' ? 'text' : 'voice';

    const t0 = Date.now();
    this.partialTranscript = '';
    this.lastTranscript = text;
    this.errorMessage = undefined;

    const intent = classifySkydiveUtterance(text, {
      isConfirming: this.pendingConfirm !== null,
      isExecuting: this.phase === 'acting' || this.phase === 'observing',
      mode: this.config.mode,
    });

    if (intent.kind === 'emergency_stop') {
      this.triggerEmergencyStop(intent.matchedPhrase, text);
      return;
    }

    if (intent.kind === 'confirm_reply') {
      this.respondToConfirmation(intent.approved, `voice:${intent.matchedPhrase}`);
      return;
    }

    if (intent.kind === 'mode_switch') {
      if (intent.nextMode) this.setMode(intent.nextMode);
      if (intent.nextNarration) {
        this.config.narration = intent.nextNarration;
        this.recordAudit('mode_switch', `Narration → ${intent.nextNarration}`, text);
        this.emit();
      }
      return;
    }

    if (intent.kind === 'fast_command') {
      await this.runFastLocalCommand(intent.command, intent.arg, intent.labelZh, intent.labelEn, text, t0, source);
      return;
    }

    if (intent.kind === 'live_steer') {
      // Mid-action live steering: cancel remaining queued actions and redirect immediately
      this.steeringQueue.push(intent.text);
      this.phase = 'steered';
      this.abortCurrentExecution('voice_stop');
      this.recordAudit('live_steer', `Live steered mid-action`, text, Date.now() - t0);
      this.narrationText = this.localeText('收到，改按新要求走', 'Got it, adjusting now');
      if (source === 'voice') this.narrate(this.narrationText);
      this.emit();
      await this.dispatchToAgent('live_steer', intent.text, t0, source);
      return;
    }

    // Check high-risk gate BEFORE dispatching destructive voice commands in control mode
    if (this.config.mode === 'control') {
      const risk = detectSensitiveVoiceAction(text);
      if (risk.sensitive) {
        const approved = await this.requestSensitiveConfirmation(text, risk.reason ?? 'High-risk voice command');
        if (!approved) {
          this.narrate(this.localeText('已取消该高风险操作', 'Sensitive action cancelled'));
          this.phase = this.micActive ? 'listening' : 'paused';
          this.emit();
          return;
        }
      }
    }

    await this.dispatchToAgent(intent.kind, intent.text, t0, source);
  }

  /* ────────────────────────── Instant Mouse Takeover (SD-201) ────────────────────────── */

  /** Call right before injecting a synthetic OS pointer move/click */
  markSyntheticPointer(x: number, y: number, nowMs = Date.now()): void {
    this.lastSyntheticPointer = { x, y, ts: nowMs };
    this.lastPhysicalAnchor = { x, y };
  }

  /**
   * Feed physical OS pointer coordinates while Skydive is acting.
   * If user moves mouse >= threshold outside synthetic grace window → instant 0ms takeover!
   */
  onPhysicalPointerMove(x: number, y: number, nowMs = Date.now()): boolean {
    if (!this.active || this.phase !== 'acting') {
      this.lastPhysicalAnchor = { x, y };
      return false;
    }

    if (
      this.lastSyntheticPointer &&
      nowMs - this.lastSyntheticPointer.ts <= SYNTHETIC_POINTER_GRACE_MS
    ) {
      const distFromSynth = Math.hypot(x - this.lastSyntheticPointer.x, y - this.lastSyntheticPointer.y);
      if (distFromSynth < this.config.takeoverMoveThresholdPx) {
        return false;
      }
    }

    if (!this.lastPhysicalAnchor) {
      this.lastPhysicalAnchor = { x, y };
      return false;
    }

    const moved = Math.hypot(x - this.lastPhysicalAnchor.x, y - this.lastPhysicalAnchor.y);
    if (moved < this.config.takeoverMoveThresholdPx) return false;

    this.lastPhysicalAnchor = { x, y };
    this.abortCurrentExecution('user_takeover');
    this.phase = 'takeover';
    this.recordAudit('takeover', `Physical pointer moved ${Math.round(moved)}px — yielded control`);
    this.narrate(this.localeText('已交还鼠标控制权', 'Control handed back to you'));
    this.emit();
    return true;
  }

  resumeAfterTakeover(): SkydiveSessionSnapshot {
    if (!this.active) return this.getSnapshot();
    this.phase = this.micActive ? 'listening' : 'arming';
    this.narrationText = this.localeText('已恢复待命，请说下一步', 'Resumed — ready for next step');
    this.emit();
    return this.getSnapshot();
  }

  /** Push live step progress or streaming text preview to the 42px pill without speaking filler audio */
  updateLiveStatus(text: string): void {
    if (!this.active) return;
    const clean = text.trim();
    if (!clean || clean === this.narrationText) return;
    this.narrationText = clean;
    this.emit();
  }

  /** Publish an Agent's final reply back into the pill HUD (speaks aloud for voice, silent toast for typed text) */
  speakReply(text: string, opts?: { speakAloud?: boolean }): void {
    if (!this.active) return;
    const clean = text.trim();
    if (!clean) return;
    this.phase = 'speaking';
    this.narrationText = clean;
    if (opts?.speakAloud !== false && this.config.narration !== 'silent') {
      try { this.callbacks.onSpeak?.(clean); } catch { /* ignore */ }
    }
    this.emit();
  }

  /** Notify controller that narration audio finished so it returns cleanly to listening */
  finishSpeaking(): void {
    if (!this.active || this.phase !== 'speaking') return;
    this.phase = this.micActive ? 'listening' : 'arming';
    this.emit();
  }

  /* ────────────────────────── Sensitive Confirmation Gate ────────────────────────── */

  requestSensitiveConfirmation(summary: string, riskReason: string): Promise<boolean> {
    this.resolvePendingConfirm(false, 'superseded');
    const now = Date.now();
    const confirm: SkydivePendingConfirm = {
      id: `sd-confirm-${++this.auditSeq}`,
      summary,
      riskReason,
      createdAt: now,
      expiresAt: now + this.config.confirmTimeoutMs,
    };
    this.phase = 'confirming';
    this.recordAudit('confirm_request', `${riskReason}: ${summary}`);
    this.narrate(this.localeText('高风险操作，说"确认"或点允许继续', 'Sensitive step — say confirm to continue'));

    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        this.resolvePendingConfirm(false, 'timeout');
      }, this.config.confirmTimeoutMs);
      this.pendingConfirm = { confirm, timer, resolve };
      this.emit();
    });
  }

  respondToConfirmation(approved: boolean, source = 'ui'): boolean {
    if (!this.pendingConfirm) return false;
    this.resolvePendingConfirm(approved, source);
    return true;
  }

  /* ────────────────────────── Internal Helpers ────────────────────────── */

  private triggerEmergencyStop(phrase: string, transcript: string): void {
    this.abortCurrentExecution('voice_stop');
    this.resolvePendingConfirm(false, `emergency_stop:${phrase}`);
    this.callbacks.onStopSpeaking?.();
    this.steeringQueue.length = 0;
    this.phase = 'paused';
    this.partialTranscript = '';
    this.recordAudit('emergency_stop', `0ms stop via "${phrase}"`, transcript, 0);
    this.narrationText = this.localeText('已立刻停止', 'Stopped immediately');
    this.emit();
  }

  private async runFastLocalCommand(
    cmd: FastLocalCommandId,
    arg: string | undefined,
    labelZh: string,
    labelEn: string,
    transcript: string,
    t0: number,
    source: 'voice' | 'text',
  ): Promise<void> {
    this.phase = 'acting';
    this.narrationText = this.localeText(labelZh, labelEn);
    this.emit();
    try {
      const res = await this.callbacks.onFastCommand?.(cmd, {
        app: this.activeApp,
        mode: this.config.mode,
        arg,
      });
      const latencyMs = Date.now() - t0;
      const cue = res?.spokenCue ?? this.localeText(labelZh, labelEn);
      this.recordAudit('fast_command', `${cmd}${arg ? `(${arg})` : ''} (${res?.ok === false ? 'failed' : 'ok'})`, transcript, latencyMs);
      this.narrationText = cue;
      if (source === 'voice') this.narrate(cue);
    } catch (err: any) {
      this.recordAudit('error', `fast_command ${cmd} failed: ${err?.message ?? err}`, transcript, Date.now() - t0);
    } finally {
      if (this.active && this.phase === 'acting') {
        this.phase = this.micActive ? 'listening' : 'arming';
        this.emit();
      }
    }
  }

  private async dispatchToAgent(
    intent: 'visual_qa' | 'direct_action' | 'deep_task' | 'live_steer',
    text: string,
    t0: number,
    source: 'voice' | 'text',
  ): Promise<void> {
    const controller = new AbortController();
    this.currentAbort = controller;
    this.phase = intent === 'visual_qa' ? 'observing' : 'acting';
    this.narrationText =
      intent === 'visual_qa'
        ? this.localeText('正在看屏幕…', 'Looking at your screen…')
        : this.config.mode === 'guide'
          ? this.localeText('正在为你标注位置…', 'Highlighting on screen…')
          : this.localeText('正在调度执行…', 'On it…');
    this.emit();

    try {
      const latestFrame = this.visionFeed.getLatestFrame();
      this.recordAudit('dispatch', `${intent} (mode=${this.config.mode})`, text, Date.now() - t0);
      await this.callbacks.onDispatchUtterance?.({
        intent,
        text,
        mode: this.config.mode,
        speedTier: this.config.speedTier,
        activeApp: this.activeApp,
        latestFrame,
        source,
        signal: controller.signal,
      });
    } catch (err: any) {
      if (!controller.signal.aborted) {
        const msg = err?.message ?? String(err);
        this.errorMessage = msg;
        this.phase = 'error';
        this.recordAudit('error', msg, text, Date.now() - t0);
      }
    } finally {
      if (this.currentAbort === controller) {
        this.currentAbort = null;
      }
      if (this.steeringQueue.length > 0 && intent === 'live_steer') {
        this.steeringQueue.shift();
      }
      const curPhase = this.phase as SkydivePhase;
      if (this.active && (curPhase === 'acting' || curPhase === 'observing' || curPhase === 'steered')) {
        this.phase = this.micActive ? 'listening' : 'arming';
      }
      this.emit();
    }
  }

  private abortCurrentExecution(reason: 'voice_stop' | 'user_takeover' | 'session_stop'): void {
    if (this.currentAbort) {
      try { this.currentAbort.abort(reason); } catch { /* ignore */ }
      this.currentAbort = null;
    }
    try { this.callbacks.onEmergencyAbort?.(reason); } catch { /* ignore */ }
  }

  private resolvePendingConfirm(approved: boolean, source: string): void {
    const pending = this.pendingConfirm;
    if (!pending) return;
    this.pendingConfirm = null;
    clearTimeout(pending.timer);
    this.recordAudit(
      approved ? 'confirm_approved' : 'confirm_denied',
      `${pending.confirm.summary} (${source})`,
    );
    pending.resolve(approved);
    this.emit();
  }

  private refreshPrivacyState(app: string, windowTitle: string): void {
    const res = evaluatePrivacyMask(app, windowTitle, {
      enabled: this.config.privacyMaskEnabled,
      blockedApps: this.config.blockedApps,
    });
    const wasMasked = this.privacyMasked;
    this.privacyMasked = res.masked;
    this.privacyReason = res.reason;
    if (res.masked && !wasMasked) {
      this.recordAudit('privacy_masked', res.reason ?? 'Sensitive app masked', undefined, 0);
    }
  }

  private narrate(text: string): void {
    this.narrationText = text;
    if (this.config.narration === 'silent' || !text) return;
    try { this.callbacks.onSpeak?.(text); } catch { /* ignore */ }
  }

  private localeText(zh: string, en: string): string {
    return this.config.locale === 'en' ? en : zh;
  }

  private recordAudit(
    kind: SkydiveAuditEntry['kind'],
    detail: string,
    transcript?: string,
    latencyMs?: number,
  ): void {
    this.auditLog.push({
      id: `sd-aud-${++this.auditSeq}`,
      ts: Date.now(),
      kind,
      transcript,
      detail,
      app: this.activeApp || undefined,
      latencyMs,
    });
    if (this.auditLog.length > AUDIT_MAX) {
      this.auditLog.splice(0, this.auditLog.length - AUDIT_MAX);
    }
  }

  private emit(): void {
    const snap = this.getSnapshot();
    for (const cb of this.stateListeners) {
      try { cb(snap); } catch { /* ignore */ }
    }
  }
}
