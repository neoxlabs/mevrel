import { describe, expect, it, vi } from 'vitest';
import {
  SkydiveController,
  LiveVisionFeed,
  evaluatePrivacyMask,
  samplingIntervalForPhase,
  matchEmergencyStop,
  matchConfirmReply,
  matchModeSwitch,
  matchFastLocalCommand,
  detectSensitiveVoiceAction,
  classifySkydiveUtterance,
  createSkydiveAnnotateTool,
} from '../index.js';
import {
  onSkydiveAnnotation,
  type SkydiveAnnotationEvent,
} from '@mevrel/platform/shared/computerPointerBus.js';

describe('Wave 4 — Modular Skydive Full-Duplex Voice Computer Control', () => {
  describe('Intent Router & 0ms Emergency Stop (SD-005, SD-006, SD-167)', () => {
    it('matches CJK & English emergency stop phrases on partial ASR without false positives', () => {
      expect(matchEmergencyStop('停')).toBe('停');
      expect(matchEmergencyStop('停下！')).toBe('停下');
      expect(matchEmergencyStop('别动')).toBe('别动');
      expect(matchEmergencyStop('住手')).toBe('住手');
      expect(matchEmergencyStop('stop')).toBe('stop');
      expect(matchEmergencyStop('hands off')).toBe('hands off');
      expect(matchEmergencyStop('freeze')).toBe('freeze');

      // Must NOT falsely trigger on normal utterances
      expect(matchEmergencyStop('打开停车费统计表格')).toBeNull();
      expect(matchEmergencyStop('帮我查一下附近停车场')).toBeNull();
      expect(matchEmergencyStop('please open the shopping cart and stop by checkout later')).toBeNull();
    });

    it('matches fast local OS/browser commands for <10ms execution without LLM round-trip', () => {
      expect(matchFastLocalCommand('往下滑')?.command).toBe('scroll_down');
      expect(matchFastLocalCommand('scroll up')?.command).toBe('scroll_up');
      expect(matchFastLocalCommand('返回上一页')?.command).toBe('nav_back');
      expect(matchFastLocalCommand('刷新一下')?.command).toBe('reload');
      expect(matchFastLocalCommand('撤销')?.command).toBe('undo');
      expect(matchFastLocalCommand('新建标签页')?.command).toBe('new_tab');
      expect(matchFastLocalCommand('帮我把第三列求和')).toBeNull();
    });

    it('matches mode & narration switches cleanly', () => {
      expect(matchModeSwitch('别点只指给我看')?.nextMode).toBe('guide');
      expect(matchModeSwitch('切回操控模式')?.nextMode).toBe('control');
      expect(matchModeSwitch('ask mode')?.nextMode).toBe('ask');
      expect(matchModeSwitch('静音模式')?.nextNarration).toBe('silent');
    });

    it('classifies confirmation replies and sensitive actions accurately', () => {
      expect(matchConfirmReply('确认')).toEqual({ approved: true, matchedPhrase: '确认' });
      expect(matchConfirmReply('allow')).toEqual({ approved: true, matchedPhrase: 'allow' });
      expect(matchConfirmReply('取消')).toEqual({ approved: false, matchedPhrase: '取消' });
      expect(matchConfirmReply('nope')).toEqual({ approved: false, matchedPhrase: 'nope' });

      expect(detectSensitiveVoiceAction('帮我提交订单并支付').sensitive).toBe(true);
      expect(detectSensitiveVoiceAction('send email to all customers').sensitive).toBe(true);
      expect(detectSensitiveVoiceAction('帮我把页面滚动到底部').sensitive).toBe(false);

      const steered = classifySkydiveUtterance('不对，点右边那个蓝色按钮', {
        isConfirming: false,
        isExecuting: true,
        mode: 'control',
      });
      expect(steered.kind).toBe('live_steer');
    });
  });

  describe('LiveVisionFeed & PrivacyMask (SD-101 ~ SD-105)', () => {
    it('redacts sensitive password manager & payment windows immediately', () => {
      expect(evaluatePrivacyMask('1Password', 'Vault', { enabled: true }).masked).toBe(true);
      expect(evaluatePrivacyMask('Chrome', '招商银行网银收银台', { enabled: true }).masked).toBe(true);
      expect(evaluatePrivacyMask('MyHR', 'Salaries', { enabled: true, blockedApps: ['MyHR'] }).masked).toBe(true);
      expect(evaluatePrivacyMask('Chrome', 'GitHub Pull Requests', { enabled: true }).masked).toBe(false);

      const feed = new LiveVisionFeed({ capacity: 4, privacyEnabled: true });
      const r1 = feed.ingestFrame({
        app: '1Password',
        windowTitle: 'Master Password',
        width: 1440,
        height: 900,
        imageBase64: 'SECRET_PIXELS_BASE64',
      });
      expect(r1.sample.redacted).toBe(true);
      expect(r1.sample.imageBase64).toBeUndefined();
      expect(r1.sample.windowTitle).toBe('[REDACTED]');
    });

    it('deduplicates identical consecutive frames and adapts cadence by phase', () => {
      const feed = new LiveVisionFeed({ capacity: 4 });
      const f1 = feed.ingestFrame({ app: 'Figma', width: 1440, height: 900, imageBase64: 'AAA_FRAME_DATA' });
      const f2 = feed.ingestFrame({ app: 'Figma', width: 1440, height: 900, imageBase64: 'AAA_FRAME_DATA' });
      const f3 = feed.ingestFrame({ app: 'Figma', width: 1440, height: 900, imageBase64: 'BBB_CHANGED_DATA' });
      expect(f1.accepted).toBe(true);
      expect(f2.deduplicated).toBe(true);
      expect(f3.accepted).toBe(true);
      expect(feed.getRecentFrames(10).length).toBe(2);

      expect(samplingIntervalForPhase('acting')).toBe(250);
      expect(samplingIntervalForPhase('listening')).toBe(500);
      expect(samplingIntervalForPhase('idle')).toBe(2000);
    });
  });

  describe('SkydiveController State Machine, Live Steering, Takeover & Confirmation', () => {
    it('triggers 0ms emergency stop on partial transcript and aborts running execution', async () => {
      const abortedReasons: string[] = [];
      let releaseDispatch: (() => void) | null = null;
      const ctrl = new SkydiveController(undefined, {
        onEmergencyAbort: (reason) => abortedReasons.push(reason),
        onDispatchUtterance: () => new Promise<void>((resolve) => { releaseDispatch = resolve; }),
      });

      ctrl.start();
      const pending = ctrl.ingestFinalTranscript('帮我打开设置页');
      expect(ctrl.getSnapshot().phase).toBe('acting');

      const res = ctrl.ingestPartialTranscript('停下');
      expect(res.stopped).toBe(true);
      expect(ctrl.getSnapshot().phase).toBe('paused');
      expect(abortedReasons).toContain('voice_stop');
      expect(ctrl.getAuditLog().some((e) => e.kind === 'emergency_stop')).toBe(true);

      releaseDispatch?.();
      await pending;
    });

    it('supports mid-action Live Steering Queue redirecting active execution', async () => {
      const dispatched: Array<{ intent: string; text: string }> = [];
      let firstAborted = false;
      let finishFirst: (() => void) | null = null;

      const ctrl = new SkydiveController(undefined, {
        onDispatchUtterance: (req) => {
          dispatched.push({ intent: req.intent, text: req.text });
          if (dispatched.length === 1) {
            req.signal.addEventListener('abort', () => { firstAborted = true; });
            return new Promise<void>((resolve) => { finishFirst = resolve; });
          }
          return Promise.resolve();
        },
      });

      ctrl.start();
      const firstRun = ctrl.ingestFinalTranscript('点左上角导出');
      expect(ctrl.getSnapshot().phase).toBe('acting');

      // User steers mid-flight!
      await ctrl.ingestFinalTranscript('等下改成导出成 PDF');
      expect(firstAborted).toBe(true);
      expect(dispatched).toEqual([
        { intent: 'direct_action', text: '点左上角导出' },
        { intent: 'live_steer', text: '等下改成导出成 PDF' },
      ]);

      finishFirst?.();
      await firstRun;
    });

    it('detects physical mouse movement >=36px as Instant Mouse Takeover while ignoring synthetic moves', async () => {
      const abortSpy = vi.fn();
      let finishRun: (() => void) | null = null;
      const ctrl = new SkydiveController(
        { takeoverMoveThresholdPx: 36 },
        {
          onEmergencyAbort: abortSpy,
          onDispatchUtterance: () => new Promise<void>((resolve) => { finishRun = resolve; }),
        },
      );

      ctrl.start();
      const run = ctrl.ingestFinalTranscript('点击菜单');
      expect(ctrl.getSnapshot().phase).toBe('acting');

      // Synthetic AI pointer move within grace window should NOT trigger takeover
      ctrl.markSyntheticPointer(500, 300, 1000);
      expect(ctrl.onPhysicalPointerMove(508, 305, 1050)).toBe(false);
      expect(ctrl.getSnapshot().phase).toBe('acting');

      // Human forcefully yanks mouse 120px away -> instant takeover!
      expect(ctrl.onPhysicalPointerMove(620, 340, 1200)).toBe(true);
      expect(ctrl.getSnapshot().phase).toBe('takeover');
      expect(abortSpy).toHaveBeenCalledWith('user_takeover');

      // Resume cleanly
      ctrl.resumeAfterTakeover();
      expect(ctrl.getSnapshot().phase).toBe('listening');

      finishRun?.();
      await run;
    });

    it('gates sensitive voice actions behind voice confirmation ("确认" / "取消")', async () => {
      const dispatched: string[] = [];
      const ctrl = new SkydiveController(
        { confirmTimeoutMs: 5000 },
        {
          onDispatchUtterance: (req) => { dispatched.push(req.text); },
        },
      );

      ctrl.start();
      const actionPromise = ctrl.ingestFinalTranscript('帮我删除全部草稿');
      expect(ctrl.getSnapshot().phase).toBe('confirming');
      expect(ctrl.getSnapshot().pendingConfirm?.summary).toBe('帮我删除全部草稿');
      expect(dispatched.length).toBe(0);

      // Voice approve!
      await ctrl.ingestFinalTranscript('确认');
      await actionPromise;
      expect(dispatched).toEqual(['帮我删除全部草稿']);
      expect(ctrl.getAuditLog().some((e) => e.kind === 'confirm_approved')).toBe(true);

      // Next sensitive command -> voice deny!
      const deniedPromise = ctrl.ingestFinalTranscript('帮我直接付款下单');
      expect(ctrl.getSnapshot().phase).toBe('confirming');
      await ctrl.ingestFinalTranscript('取消');
      await deniedPromise;
      expect(dispatched.length).toBe(1);
      expect(ctrl.getAuditLog().some((e) => e.kind === 'confirm_denied')).toBe(true);
    });

    it('routes fast local commands directly without waking LLM dispatch', async () => {
      const fastCmds: Array<{ cmd: string; arg?: string }> = [];
      const llmSpy = vi.fn();
      const ctrl = new SkydiveController(undefined, {
        onFastCommand: (cmd, ctx) => { fastCmds.push({ cmd, arg: ctx.arg }); return { ok: true }; },
        onDispatchUtterance: llmSpy,
      });

      ctrl.start();
      await ctrl.ingestFinalTranscript('往下滑');
      await ctrl.ingestFinalTranscript('刷新');
      await ctrl.ingestFinalTranscript('打开计算器');
      await ctrl.ingestFinalTranscript('大声点');
      await ctrl.ingestFinalTranscript('切换应用');
      expect(fastCmds).toEqual([
        { cmd: 'scroll_down', arg: undefined },
        { cmd: 'reload', arg: undefined },
        { cmd: 'open_app', arg: 'Calculator' },
        { cmd: 'volume_up', arg: undefined },
        { cmd: 'switch_app', arg: undefined },
      ]);
      expect(llmSpy).not.toHaveBeenCalled();

      // Compound intent ("打开 Chrome 搜索天气") MUST go to LLM dispatcher, NOT shallow open_app!
      await ctrl.ingestFinalTranscript('打开 Chrome 搜索一下今天天气');
      expect(llmSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe('skydive_annotate 7-Primitive Visual Annotation Tool (SD-131 ~ SD-133)', () => {
    it('publishes all 7 visual primitives to the shared annotation bus', async () => {
      const received: SkydiveAnnotationEvent[] = [];
      const off = onSkydiveAnnotation((e) => received.push(e));
      const tool = createSkydiveAnnotateTool();

      try {
        const rawRes = await tool.function({
          skin: 'aurora',
          ttl_ms: 8000,
          ghost_target: { x: 400, y: 200, label: 'Submit' },
          annotations: [
            { kind: 'spotlight', x: 100, y: 100, w: 280, h: 120, label: 'Focus' },
            { kind: 'highlight_box', x: 420, y: 120, w: 160, h: 48, label: 'Click here' },
            { kind: 'arrow', fromX: 300, fromY: 260, toX: 420, toY: 144 },
            { kind: 'callout', x: 100, y: 260, text: 'Guide note', tone: 'info' },
            { kind: 'numbered_steps', steps: [{ n: 1, x: 120, y: 340, text: 'First' }, { n: 2, x: 260, y: 340, text: 'Second' }] },
            { kind: 'freehand_circle', x: 620, y: 220, rx: 45 },
          ],
        });
        const res = JSON.parse(rawRes);
        expect(res.status).toBe('success');
        expect(received.length).toBe(1);
        expect(received[0].annotations.length).toBe(6);
        expect(received[0].ghostTarget?.label).toBe('Submit');

        const clrRaw = await tool.function({ annotations: [{ kind: 'clear' }] });
        const clr = JSON.parse(clrRaw);
        expect(clr.status).toBe('success');
        expect(received.length).toBe(2);
        expect(received[1].annotations[0].kind).toBe('clear');
      } finally {
        off();
      }
    });
  });
});
