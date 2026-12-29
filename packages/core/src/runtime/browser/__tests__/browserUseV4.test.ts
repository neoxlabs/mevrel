import { describe, it, expect, vi } from 'vitest';
import {
  buildFusedSnapshotScript,
  parseStructuredPagePayload,
  buildPageSnapshotFromPayload,
  settlePageSmart,
} from '../pageSnapshotEngine.js';
import {
  buildSetOfMarksInjectScript,
  buildSetOfMarksCleanupScript,
  captureAnnotatedScreenshot,
  SOM_OVERLAY_ID,
} from '../browserSetOfMarks.js';
import { probeLocalDebuggableChrome } from '../browserTabsAndAttach.js';
import { IMAGE_RESULT_PREFIX } from '../../../tools/image/imageProcessor.js';
import type { Tool } from '@mevrel/kernel/types/index.js';

describe('Browser Use v4: PageSnapshotEngine', () => {
  it('generates fused Shadow DOM + iframe script with >40 element capacity', () => {
    const script = buildFusedSnapshotScript(10, 120);
    expect(script).toContain('shadowRoot');
    expect(script).toContain('contentDocument');
    expect(script).toContain('candidates.slice(0, 120)');
    expect(script).toContain('if (seq.n < 10) seq.n = 10;');
  });

  it('parses structured payloads cleanly even with quotes, brackets, and special chars', () => {
    const raw = JSON.stringify({
      ok: true,
      result: {
        url: 'https://app.example.com/tickets?q="urgent"',
        title: 'Tickets [Admin] — "Main"',
        refSeq: 55,
        shadowRootCount: 3,
        frameCount: 1,
        actionable: [
          '1: button "Save [Ctrl+S]"',
          '2: input[text] "Search \\"tickets\\"" {shadow}',
          '3: button "Approve" {iframe#1}',
        ],
        rows: 12,
        tables: [{ sel: '#tbl', rows: 12, headers: ['ID', 'Title'], rowActions: ['button.close'], rowSel: '#tbl tbody tr' }],
        pagers: ['button.next "Next"'],
        pageInfo: '1 / 5',
        filters: ['input#q "Search" =open'],
        digest: 'Ticket list',
      },
    });
    const parsed = parseStructuredPagePayload(raw);
    expect(parsed).not.toBeNull();
    const out: Record<string, any> = {};
    const { refHighWater } = buildPageSnapshotFromPayload(parsed!, out);
    expect(refHighWater).toBe(55);
    expect(out.title).toBe('Tickets [Admin] — "Main"');
    expect(out.actionable).toHaveLength(3);
    expect(out.actionable[2]).toContain('{iframe#1}');
    expect(out.refHint).toContain('3 shadow roots + 1 same-origin iframes');
    expect(out.structure?.tables?.[0]).toContain('#tbl · 12 行');
  });

  it('settlePageSmart waits for pendingNet=0 and quietMs threshold', async () => {
    let calls = 0;
    const evalTool: Tool = {
      name: 'browser_eval',
      description: 'eval',
      parameters: { type: 'object', properties: {} },
      async function() {
        calls++;
        if (calls < 3) return JSON.stringify({ ok: true, result: { quietMs: 20, pendingNet: 1, loading: false, readyState: 'complete' } });
        return JSON.stringify({ ok: true, result: { quietMs: 250, pendingNet: 0, loading: false, readyState: 'complete' } });
      },
    };
    const tools = new Map<string, Tool>([['browser_eval', evalTool]]);
    const t0 = Date.now();
    await settlePageSmart(tools, { navigated: false }, 1500);
    expect(calls).toBeGreaterThanOrEqual(3);
    expect(Date.now() - t0).toBeLessThan(1200);
  });
});

describe('Browser Use v4: Set-of-Marks (SoM)', () => {
  it('injects overlay before screenshot and always cleans up in finally even on screenshot failure', async () => {
    const evalCalls: string[] = [];
    const evalTool: Tool = {
      name: 'browser_eval',
      description: 'eval',
      parameters: { type: 'object', properties: {} },
      async function(args: any) {
        evalCalls.push(String(args.expression));
        return JSON.stringify({ ok: true, result: 12 });
      },
    };
    const shotTool: Tool = {
      name: 'browser_screenshot',
      description: 'shot',
      parameters: { type: 'object', properties: {} },
      async function() {
        return IMAGE_RESULT_PREFIX + JSON.stringify({ images: [{ data: 'abc', media_type: 'image/png' }] });
      },
    };
    const tools = new Map<string, Tool>([['browser_eval', evalTool], ['browser_screenshot', shotTool]]);
    const res = await captureAnnotatedScreenshot(tools, {});
    expect(String(res)).toContain(IMAGE_RESULT_PREFIX);
    expect(evalCalls).toHaveLength(2);
    expect(evalCalls[0]).toContain(SOM_OVERLAY_ID);
    expect(evalCalls[1]).toContain('el.remove()');

    // Cleanup runs even if screenshot throws
    evalCalls.length = 0;
    const failingShot: Tool = { ...shotTool, async function() { throw new Error('boom'); } };
    tools.set('browser_screenshot', failingShot);
    await expect(captureAnnotatedScreenshot(tools, {})).rejects.toThrow('boom');
    expect(evalCalls).toHaveLength(2);
    expect(evalCalls[1]).toBe(buildSetOfMarksCleanupScript());
    expect(buildSetOfMarksInjectScript(50)).toContain('count >= 50');
  });
});

describe('Browser Use v4: Local Chrome Auto-Discovery', () => {
  it('skips Electron endpoints and returns valid Chromium endpoints', async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (url: any) => {
      const s = String(url);
      if (s.includes(':9222')) {
        return {
          ok: true,
          json: async () => ({ Browser: 'Chrome/134.0', 'User-Agent': 'Mozilla/5.0 Chrome/134.0', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/browser/1' }),
        } as any;
      }
      if (s.includes(':9229')) {
        return {
          ok: true,
          json: async () => ({ Browser: 'Electron/35.0', 'User-Agent': 'Mozilla/5.0 Electron/35.0' }),
        } as any;
      }
      throw new Error('ECONNREFUSED');
    }) as any;
    try {
      const found = await probeLocalDebuggableChrome([9222, 9229, 9333], 200);
      expect(found).toHaveLength(1);
      expect(found[0]!.port).toBe(9222);
      expect(found[0]!.browser).toBe('Chrome/134.0');
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
