import { describe, it, expect, afterEach } from 'vitest';
import {
  requestVisibleBrowser,
  requestHeadlessBrowser,
  resetBrowserVisibility,
  wantsVisibleBrowser,
} from '../browserVisibility.js';
import {
  onBrowserVisual,
  publishBrowserVisual,
  hasBrowserVisualListener,
  type BrowserVisualEvent,
} from '@mevrel/platform/shared/computerPointerBus.js';
import { AGENT_TAKEOVER_BANNER_SCRIPT } from '../agentTakeoverBanner.js';

describe('browserVisibility bidirectional embedded <-> popout contract', () => {
  const prevEnv = process.env.NEOX_BROWSER_HEADLESS;

  afterEach(() => {
    resetBrowserVisibility();
    if (prevEnv === undefined) delete process.env.NEOX_BROWSER_HEADLESS;
    else process.env.NEOX_BROWSER_HEADLESS = prevEnv;
  });

  it('defaults to headless embedded mode', () => {
    delete process.env.NEOX_BROWSER_HEADLESS;
    resetBrowserVisibility();
    expect(wantsVisibleBrowser()).toBe(false);
  });

  it('switches to visible on popout and docks back to headless even when NEOX_BROWSER_HEADLESS=0', () => {
    process.env.NEOX_BROWSER_HEADLESS = '0';
    resetBrowserVisibility();
    expect(wantsVisibleBrowser()).toBe(true);

    requestHeadlessBrowser();
    expect(wantsVisibleBrowser()).toBe(false);

    requestVisibleBrowser();
    expect(wantsVisibleBrowser()).toBe(true);

    resetBrowserVisibility();
    expect(wantsVisibleBrowser()).toBe(true);
  });
});

describe('browserVisualBus live AI cursor & thinking telemetry', () => {
  it('delivers cursor, thinking, step, and status events and isolates throwing listeners', () => {
    const received: BrowserVisualEvent[] = [];
    const offBad = onBrowserVisual(() => { throw new Error('boom'); });
    const offGood = onBrowserVisual((ev) => received.push(ev));

    expect(hasBrowserVisualListener()).toBe(true);

    publishBrowserVisual({
      kind: 'cursor',
      ts: 1,
      phase: 'act',
      action: 'click',
      label: '点击 登录',
      x: 320,
      y: 240,
      viewportW: 1280,
      viewportH: 800,
      rect: { x: 280, y: 220, width: 80, height: 40 },
    });
    publishBrowserVisual({
      kind: 'thinking',
      ts: 2,
      phase: 'thinking',
      label: '分析登录后的跳转结果',
      thinking: '分析登录后的跳转结果',
    });
    publishBrowserVisual({
      kind: 'step',
      ts: 3,
      stepIndex: 0,
      totalSteps: 3,
      stepStatus: 'ok',
      durationMs: 42,
    });

    offBad();
    offGood();

    expect(received).toHaveLength(3);
    expect(received[0]?.rect).toEqual({ x: 280, y: 220, width: 80, height: 40 });
    expect(received[1]?.thinking).toBe('分析登录后的跳转结果');
    expect(received[2]?.stepStatus).toBe('ok');
  });
});

describe('agentTakeoverBanner headed Chrome visual HUD & lease fix', () => {
  it('uses generous 180s lease instead of 6.6s mid-turn expiry and includes dynamic cursor HUD elements', () => {
    expect(AGENT_TAKEOVER_BANNER_SCRIPT).toContain('leaseUntil = Date.now() + 180000');
    expect(AGENT_TAKEOVER_BANNER_SCRIPT).not.toContain('leaseUntil = Date.now() + 6500');
    expect(AGENT_TAKEOVER_BANNER_SCRIPT).toContain('target-rect');
    expect(AGENT_TAKEOVER_BANNER_SCRIPT).toContain('click-ripple');
    expect(AGENT_TAKEOVER_BANNER_SCRIPT).toContain('setThinking');
    expect(AGENT_TAKEOVER_BANNER_SCRIPT).toContain('cursor-text');
  });
});
