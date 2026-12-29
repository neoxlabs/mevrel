import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  hexHammingDistance,
  normalizeCropRegion,
  awaitVisualChange,
  resetVisualHashSupport,
  VISUAL_CHANGE_MIN_BITS,
} from '../computerVisual.js';
import { resolveBridgeApp, resolveBridgeBinary, getOsBridge } from '../osBridgeClient.js';

describe('Computer Use v2: Visual Hash & Zoom Region', () => {
  beforeEach(() => {
    resetVisualHashSupport();
  });

  it('computes exact bitwise Hamming distance on 64-char hex perceptual hashes', () => {
    const zero = '0'.repeat(64);
    expect(hexHammingDistance(zero, zero)).toBe(0);
    // 0 -> f = 4 bits diff; 2 hex digits = 8 bits diff
    const twoNibbles = 'ff' + '0'.repeat(62);
    expect(hexHammingDistance(zero, twoNibbles)).toBe(8);
    expect(hexHammingDistance(zero, twoNibbles)).toBeGreaterThanOrEqual(VISUAL_CHANGE_MIN_BITS);
    expect(hexHammingDistance('abc', 'abcd')).toBe(Number.POSITIVE_INFINITY);
  });

  it('normalizes both {x,y,w,h} and {x,y,width,height} crop regions', () => {
    expect(normalizeCropRegion({ x: 0.1, y: 0.2, w: 0.4, h: 0.3 })).toEqual({ x: 0.1, y: 0.2, w: 0.4, h: 0.3 });
    expect(normalizeCropRegion({ x: 100, y: 200, width: 300, height: 150 })).toEqual({ x: 100, y: 200, w: 300, h: 150 });
    expect(normalizeCropRegion({ x: -1, y: 0, w: 10, h: 10 })).toBeUndefined();
    expect(normalizeCropRegion({ x: 0, y: 0, w: 0, h: 10 })).toBeUndefined();
  });

  it('awaitVisualChange detects screen pixel change via op=visual_hash', async () => {
    const bridge = getOsBridge();
    let calls = 0;
    const base = '0'.repeat(64);
    const changed = 'ffff' + '0'.repeat(60); // 16 bits diff
    const spy = vi.spyOn(bridge, 'request').mockImplementation(async (req: any) => {
      if (req.op === 'visual_hash') {
        calls++;
        return { ok: true, hash: calls >= 2 ? changed : base };
      }
      return { ok: true };
    });
    try {
      const res = await awaitVisualChange('WeChat', base, 2000);
      expect(res.changed).toBe(true);
      expect(res.bits).toBe(16);
      expect(calls).toBe(2);
    } finally {
      spy.mockRestore();
    }
  });

  it('resolves Mevrel Computer Use.app bundle on macOS', () => {
    if (process.platform !== 'darwin') return;
    const app = resolveBridgeApp();
    const bin = resolveBridgeBinary();
    expect(app).toContain('Mevrel Computer Use.app');
    expect(bin).toContain('Mevrel Computer Use.app');
  });
});
