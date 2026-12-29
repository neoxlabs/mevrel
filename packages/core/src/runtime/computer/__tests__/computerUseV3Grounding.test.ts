import { describe, expect, it, vi } from 'vitest';
import {
  computerExtensionRegistry,
  defineComputerPlugin,
} from '../computerExtensionRegistry.js';
import {
  axOcrFusionGrounder,
  parseVlmGroundingPoint,
  recordLastClick,
  getRecentClickFeedback,
  clearLastClickFeedback,
} from '../visionGrounder.js';
import { appNotesFor } from '../computerAppNotes.js';
import {
  normalizeRegionToCropRect,
  toWindowRatio,
  coordHint,
} from '../computerCoords.js';
import { buildImageAttachmentMessage, setPluginHookDelegate, runPreToolHooks } from '@mevrel/kernel';

describe('Wave 2: Pluggable Computer Use & DeepSeek V4.1 Flash Grounding Engine', () => {
  it('CU-082: maps zoomed region click pixels cleanly back to full-window ratios', () => {
    const crop = normalizeRegionToCropRect({ x: 0.5, y: 0.25, w: 0.5, h: 0.5 });
    expect(crop).toEqual({ rx: 0.5, ry: 0.25, rw: 0.5, rh: 0.5 });
    // Click center of the zoomed 400x300 cropped image -> should land at (0.75, 0.50) of full window!
    const ratio = toWindowRatio(200, 150, 'pixels', { width: 400, height: 300, crop });
    expect(ratio).toEqual({ dx: 0.75, dy: 0.5 });
    expect(coordHint('pixels', { width: 400, height: 300, crop })).toContain('zoomed region');
  });

  it('CU-083: sets detail="high" for computer/browser vision tool images', () => {
    const msg = buildImageAttachmentMessage('computer_snapshot', [
      { mediaType: 'image/jpeg', data: 'aGVsbG8=', label: 'screen' },
    ]);
    const parts = Array.isArray(msg.content) ? msg.content : [];
    const imgPart = parts.find((p: any) => p.type === 'image_url') as any;
    expect(imgPart?.image_url?.detail).toBe('high');
  });

  it('CU-096: AxOcrFusionGrounder resolves Chinese & English semantic descriptions + spatial bias', async () => {
    const elements = [
      { id: 1, role: 'AXButton', label: 'Cancel', x: 100, y: 500, w: 80, h: 32, actionable: true },
      { id: 2, role: 'AXButton', label: 'Settings', x: 920, y: 30, w: 40, h: 40, actionable: true },
      { id: 3, role: 'AXTextField', label: 'Search messages', x: 120, y: 60, w: 260, h: 32, actionable: true },
    ];
    const r1 = await axOcrFusionGrounder.ground({
      targetDesc: '右上角设置按钮',
      elements,
      windowBounds: { x: 0, y: 0, w: 1000, h: 600 },
    });
    expect(r1?.ok).toBe(true);
    expect(r1?.elementId).toBe(2);

    const r2 = await axOcrFusionGrounder.ground({
      targetDesc: '搜索输入框',
      elements,
      windowBounds: { x: 0, y: 0, w: 1000, h: 600 },
    });
    expect(r2?.ok).toBe(true);
    expect(r2?.elementId).toBe(3);
  });

  it('CU-099: parses UI-TARS / Qwen-VL / JSON grounding coordinate outputs', () => {
    expect(parseVlmGroundingPoint('{"x": 500, "y": 250}')).toEqual({ dx: 0.5, dy: 0.25 });
    expect(parseVlmGroundingPoint('<point>800 400</point>')).toEqual({ dx: 0.8, dy: 0.4 });
    expect(parseVlmGroundingPoint('[0.3, 0.7]')).toEqual({ dx: 0.3, dy: 0.7 });
  });

  it('CU-003 / CU-016: pluggable VisionGrounder priority & fallback chain + unregister cleanup', async () => {
    const customGrounder = vi.fn(async () => ({
      ok: true,
      grounderId: 'test-uitars',
      dx: 0.42,
      dy: 0.68,
      confidence: 0.95,
    }));
    const dispose = computerExtensionRegistry.registerPlugin(
      defineComputerPlugin({
        pluginName: 'test-grounder-plugin',
        grounders: [{
          id: 'test-uitars',
          pluginName: 'test-grounder-plugin',
          priority: 200,
          isAvailable: () => true,
          ground: customGrounder,
        }],
      }),
    );

    const hit = await computerExtensionRegistry.groundWithFallback({
      targetDesc: 'anything',
      elements: [],
    });
    expect(hit?.grounderId).toBe('test-uitars');
    expect(hit?.dx).toBe(0.42);

    dispose();
    const after = await computerExtensionRegistry.groundWithFallback({
      targetDesc: 'anything',
      elements: [],
    });
    expect(after).toBeNull();
  });

  it('CU-086: tracks last click feedback for visual red-crosshair self-correction', () => {
    clearLastClickFeedback('Figma');
    recordLastClick('Figma', 0.33, 0.44, false);
    const fb = getRecentClickFeedback('Figma');
    expect(fb).toBeDefined();
    expect(fb?.dx).toBe(0.33);
    expect(fb?.succeeded).toBe(false);
    clearLastClickFeedback('Figma');
  });

  it('CU-136: built-in App Skill Packs inject contextual shortcuts for Finder / VS Code / Figma / WeChat', () => {
    expect(appNotesFor('Finder')).toContain('Cmd+Shift+G');
    expect(appNotesFor('Visual Studio Code')).toContain('Cmd+Shift+P');
    expect(appNotesFor('Figma')).toContain('Cmd+/');
    expect(appNotesFor('微信')).toContain('Cmd+F');
  });

  it('CU-004: kernel pluginHookDelegate blocks tool calls when preToolCall returns blocked=true', async () => {
    setPluginHookDelegate({
      async preToolCall(toolName) {
        if (toolName === 'computer_run') {
          return { blocked: true, blockedBy: 'finance-guard', reason: 'Payment screen protected' };
        }
        return { blocked: false };
      },
    });
    const r = await runPreToolHooks('computer_run', {}, '/tmp');
    expect(r.blocked).toBe(true);
    expect(r.blockedBy).toBe('finance-guard');
    setPluginHookDelegate(null);
  });
});
