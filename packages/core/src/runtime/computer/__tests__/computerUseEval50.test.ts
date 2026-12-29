/**
 * Wave 9 — 50-Case Computer Use Grounding, Region-Zoom, VLM Parsing, Safety Guardrail & Cross-Platform Eval Suite (CU-171 ~ CU-185)
 */

import { describe, expect, it } from 'vitest';
import {
  axOcrFusionGrounder,
  parseVlmGroundingPoint,
  recordLastClick,
  getRecentClickFeedback,
  clearLastClickFeedback,
} from '../visionGrounder.js';
import {
  computerExtensionRegistry,
  type GroundableElement,
} from '../computerExtensionRegistry.js';
import { BUILTIN_APP_SKILL_PACKS, ensureBuiltinAppSkillPacks } from '../appSkillPacks.js';
import {
  buildLinuxActionCommand,
  createLinuxComputerDriver,
  type LinuxToolchainProbe,
} from '../linuxComputerDriver.js';
import { toWindowRatio } from '../computerCoords.js';

const DESKTOP_FIXTURE: GroundableElement[] = [
  { id: 1, role: 'Button', label: 'Close', x: 14, y: 12, w: 16, h: 16, actionable: true },
  { id: 2, role: 'Button', label: 'Minimize', x: 36, y: 12, w: 16, h: 16, actionable: true },
  { id: 3, role: 'TextField', label: 'Search', x: 420, y: 18, w: 320, h: 32, actionable: true },
  { id: 4, role: 'Button', label: 'Settings', x: 1180, y: 18, w: 72, h: 32, actionable: true },
  { id: 5, role: 'Button', label: 'New Folder', x: 120, y: 80, w: 110, h: 32, actionable: true },
  { id: 6, role: 'Button', label: 'Export CSV', x: 960, y: 80, w: 120, h: 32, actionable: true },
  { id: 7, role: 'Button', label: 'Send', x: 1120, y: 740, w: 80, h: 34, actionable: true },
  { id: 8, role: 'Button', label: 'Cancel', x: 1020, y: 740, w: 80, h: 34, actionable: true },
  { id: 9, role: 'Button', label: 'Confirm', x: 920, y: 740, w: 80, h: 34, actionable: true },
  { id: 10, role: 'Button', label: 'Save', x: 240, y: 80, w: 80, h: 32, actionable: true },
  { id: 11, role: 'Button', label: 'Delete', x: 340, y: 80, w: 80, h: 32, actionable: true },
  { id: 12, role: 'Button', label: 'Refresh', x: 440, y: 80, w: 80, h: 32, actionable: true },
  { id: 13, role: 'Button', label: 'Back', x: 20, y: 80, w: 60, h: 32, actionable: true },
  { id: 14, role: 'Button', label: 'Share', x: 840, y: 80, w: 80, h: 32, actionable: true },
  { id: 15, role: 'MenuItem', label: 'Download', x: 740, y: 80, w: 90, h: 32, actionable: true },
  { id: 16, role: 'Button', label: 'Copy', x: 640, y: 80, w: 72, h: 32, actionable: true },
  { id: 17, role: 'Button', label: 'Edit', x: 540, y: 80, w: 72, h: 32, actionable: true },
  { id: 18, role: 'CheckBox', label: 'Remember me', x: 120, y: 680, w: 140, h: 24, actionable: true },
  { id: 19, role: 'TabItem', label: 'Files', x: 140, y: 130, w: 80, h: 28, actionable: true },
  { id: 20, role: 'TabItem', label: 'History', x: 230, y: 130, w: 80, h: 28, actionable: true },
];

const WIN_FRAME = { x: 0, y: 0, w: 1280, h: 800 };

describe('Wave 9 — 50-Case Computer Use Eval Suite', () => {
  /* ── Group 1: 20 Bilingual EN/ZH Grounding Cases (Cases 1–20) ── */
  const groundingCases: Array<[string, number]> = [
    ['Close button top left', 1],
    ['关闭按钮', 1],
    ['搜索框', 3],
    ['Search input box', 3],
    ['右上角设置按钮', 4],
    ['Settings button', 4],
    ['新建文件夹', 5],
    ['导出 CSV 按钮', 6],
    ['右下角发送按钮', 7],
    ['取消按钮', 8],
    ['确认按钮', 9],
    ['保存按钮', 10],
    ['删除按钮', 11],
    ['刷新按钮', 12],
    ['返回按钮', 13],
    ['分享按钮', 14],
    ['下载菜单项', 15],
    ['复制按钮', 16],
    ['编辑按钮', 17],
    ['History tab', 20],
  ];

  it.each(groundingCases)('Case [Ground] "%s" → element #%i', async (query, expectedId) => {
    const res = await axOcrFusionGrounder.ground({
      targetDesc: query,
      elements: DESKTOP_FIXTURE,
      windowBounds: WIN_FRAME,
    });
    expect(res?.ok).toBe(true);
    expect(res?.elementId).toBe(expectedId);
  });

  /* ── Group 2: 8 Built-in App Skill Packs Matching (Cases 21–28) ── */
  const appPackCases: Array<[string, string]> = [
    ['Finder', 'finder'],
    ['Visual Studio Code', 'vscode'],
    ['WeChat', 'wechat'],
    ['Slack', 'lark'],
    ['WPS Office', 'wps'],
    ['Figma', 'figma'],
    ['Notion', 'notes'],
    ['Mail', 'mail'],
  ];

  it.each(appPackCases)('Case [AppPack] "%s" matches pack id containing "%s"', (appName, idPart) => {
    ensureBuiltinAppSkillPacks();
    expect(BUILTIN_APP_SKILL_PACKS.length).toBeGreaterThanOrEqual(8);
    const packs = computerExtensionRegistry.matchAppPacks(appName);
    expect(packs.length).toBeGreaterThanOrEqual(1);
    expect(packs[0]?.id).toContain(idPart);
    expect(packs[0]?.note.length).toBeGreaterThan(20);
  });

  /* ── Group 3: 8 VLM Coordinate Parser Formats (Cases 29–36) ── */
  const vlmParseCases: Array<[string, 1000 | 1, number, number]> = [
    ['{"x": 750, "y": 250}', 1000, 0.75, 0.25],
    ['```json\n{"x": 500, "y": 775}\n```', 1000, 0.5, 0.775],
    ['<point>640 320</point>', 1000, 0.64, 0.32],
    ['<point>200, 800</point>', 1000, 0.2, 0.8],
    ['(125, 875)', 1000, 0.125, 0.875],
    ['[900, 100]', 1000, 0.9, 0.1],
    ['{"x": 0.42, "y": 0.68}', 1000, 0.42, 0.68],
    ['Reasoning: button is centered around {"x": 333, "y": 666} inside toolbar.', 1000, 0.333, 0.666],
  ];

  it.each(vlmParseCases)('Case [VLM Parse] %s → (%s, %s)', (raw, scale, dx, dy) => {
    const pt = parseVlmGroundingPoint(raw, scale);
    expect(pt).toBeTruthy();
    expect(pt!.dx).toBeCloseTo(dx, 3);
    expect(pt!.dy).toBeCloseTo(dy, 3);
  });

  /* ── Group 4: 6 Region-Zoom Coordinate Mapping Cases (Cases 37–42) ── */
  const zoomCases: Array<[string, number, number, { x: number; y: number; w: number; h: number }, number, number]> = [
    ['top-left quadrant center', 500, 400, { x: 0, y: 0, w: 0.5, h: 0.5 }, 0.25, 0.25],
    ['bottom-right quadrant center', 500, 400, { x: 0.5, y: 0.5, w: 0.5, h: 0.5 }, 0.75, 0.75],
    ['top-right corner inside zoom', 1000, 0, { x: 0.5, y: 0, w: 0.5, h: 0.5 }, 1.0, 0.0],
    ['narrow toolbar zoom', 250, 400, { x: 0.2, y: 0.0, w: 0.6, h: 0.1 }, 0.35, 0.05],
    ['full window uncropped', 500, 400, { x: 0, y: 0, w: 1, h: 1 }, 0.5, 0.5],
    ['offset center crop', 500, 400, { x: 0.25, y: 0.25, w: 0.5, h: 0.5 }, 0.5, 0.5],
  ];

  it.each(zoomCases)('Case [RegionZoom] %s maps shot (%i,%i) accurately', (_name, sx, sy, crop, expDx, expDy) => {
    const resolved = toWindowRatio(sx, sy, 'pixels', {
      width: 1000,
      height: 800,
      crop: { rx: crop.x, ry: crop.y, rw: crop.w, rh: crop.h },
    });
    expect(resolved).toBeTruthy();
    expect(resolved!.dx).toBeCloseTo(expDx, 3);
    expect(resolved!.dy).toBeCloseTo(expDy, 3);
  });

  /* ── Group 5: 4 Last-Click Red Crosshair Feedback Cases (Cases 43–46) ── */
  it('Case [Feedback 43-46] tracks, updates, isolates by app, and clears last click feedback', () => {
    clearLastClickFeedback('EvalAppA');
    clearLastClickFeedback('EvalAppB');
    recordLastClick('EvalAppA', 0.42, 0.31, false);
    recordLastClick('EvalAppB', 0.88, 0.91, true);
    expect(getRecentClickFeedback('EvalAppA')?.succeeded).toBe(false);
    expect(getRecentClickFeedback('EvalAppA')?.dx).toBeCloseTo(0.42, 3);
    expect(getRecentClickFeedback('EvalAppB')?.succeeded).toBe(true);
    clearLastClickFeedback('EvalAppA');
    expect(getRecentClickFeedback('EvalAppA')).toBeUndefined();
    expect(getRecentClickFeedback('EvalAppB')).toBeDefined();
    clearLastClickFeedback('EvalAppB');
  });

  /* ── Group 6: 4 Linux X11 / Wayland Pluggable Driver Cases (Cases 47–50) ── */
  it('Case [LinuxDriver 47-50] builds exact Wayland & X11 commands and probes capabilities cleanly', async () => {
    const x11Probe: LinuxToolchainProbe = {
      displayServer: 'x11',
      hasXdotool: true,
      hasYdotool: false,
      hasWtype: false,
      hasGrim: false,
      hasScrot: true,
      hasTesseract: true,
    };
    const waylandProbe: LinuxToolchainProbe = {
      displayServer: 'wayland',
      hasXdotool: false,
      hasYdotool: true,
      hasWtype: true,
      hasGrim: true,
      hasScrot: false,
      hasTesseract: false,
    };

    expect(buildLinuxActionCommand({ op: 'click_at', x: 320, y: 240 }, x11Probe)).toEqual({
      bin: 'xdotool',
      args: ['mousemove', '--sync', '320', '240', 'click', '1'],
    });
    expect(buildLinuxActionCommand({ op: 'screenshot', path: '/tmp/a.png' }, waylandProbe)).toEqual({
      bin: 'grim',
      args: ['/tmp/a.png'],
    });
    expect(buildLinuxActionCommand({ op: 'type', text: 'hello' }, waylandProbe)).toEqual({
      bin: 'wtype',
      args: ['--', 'hello'],
    });
    const drv = createLinuxComputerDriver(waylandProbe);
    const probeRes = await drv.request({ op: 'probe' });
    expect(probeRes.ok).toBe(true);
    expect(probeRes.displayServer).toBe('wayland');
  });
});
