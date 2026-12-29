import { describe, expect, it, vi } from 'vitest';
import type { Tool } from '@mevrel/kernel/types/index.js';
import { runBrowserScript } from '../browserRun.js';
import { evaluateToolRisk } from '@mevrel/kernel/core/toolRiskEvaluator.js';

function fakeTool(name: string, fn?: (args: any) => any): Tool {
  return {
    name,
    description: name,
    group: 'execute',
    parameters: { type: 'object', properties: {} },
    function: vi.fn(async (args: any) => {
      const res = fn ? await fn(args) : { ok: true, tool: name, args };
      return typeof res === 'string' ? res : JSON.stringify(res);
    }),
  };
}

describe('Browser Use v5 fast engine & 27 unlocked tools', () => {
  it('dispatches all newly unlocked advanced browser actions inside browser_run', async () => {
    const unlockedActions = [
      ['upload', 'browser_set_input_files'],
      ['download', 'browser_wait_for_download'],
      ['click_at', 'browser_click_at'],
      ['drag', 'browser_drag'],
      ['mouse_move', 'browser_mouse_move'],
      ['keyboard_type', 'browser_keyboard_type'],
      ['keyboard_press', 'browser_keyboard_press'],
      ['cookies_get', 'browser_get_cookies'],
      ['cookies_set', 'browser_set_cookies'],
      ['cookies_clear', 'browser_clear_cookies'],
      ['get_local_storage', 'browser_get_local_storage'],
      ['set_local_storage', 'browser_set_local_storage'],
      ['export_storage', 'browser_export_storage_state'],
      ['import_storage', 'browser_import_storage_state'],
      ['mock_response', 'browser_mock_response'],
      ['list_mocks', 'browser_list_mocks'],
      ['clear_mocks', 'browser_clear_mocks'],
      ['throttle', 'browser_throttle'],
      ['wait_network_idle', 'browser_wait_for_network_idle'],
      ['response_body', 'browser_get_response_body'],
      ['set_viewport', 'browser_set_viewport'],
      ['pdf', 'browser_pdf'],
      ['a11y_scan', 'browser_a11y_scan'],
      ['perf_metrics', 'browser_get_perf_metrics'],
      ['computed_style', 'browser_get_computed_style'],
      ['record_start', 'browser_record_start'],
      ['record_stop', 'browser_record_stop'],
      ['highlight', 'browser_highlight'],
      ['get_full_dom', 'browser_get_full_dom'],
    ] as const;

    const tools = new Map<string, Tool>([
      ['browser_eval', fakeTool('browser_eval', () => ({ ok: true, result: '' }))],
      ['browser_get_console_logs', fakeTool('browser_get_console_logs', () => ({ ok: true, logs: [] }))],
      ['browser_get_network', fakeTool('browser_get_network', () => ({ ok: true, requests: [] }))],
    ]);
    for (const [, toolName] of unlockedActions) {
      tools.set(toolName, fakeTool(toolName));
    }

    const res = await runBrowserScript(
      { steps: unlockedActions.map(([action]) => ({ action: action as any, args: {} })) },
      tools,
    );

    expect(res.ok).toBe(true);
    expect(res.ranSteps).toBe(unlockedActions.length);
    expect(res._timing).toBeDefined();
    expect(typeof res._timing?.actionMs).toBe('number');
    for (const [, toolName] of unlockedActions) {
      expect(tools.get(toolName)!.function).toHaveBeenCalledTimes(1);
    }
  });

  it('pauses takeover guard ONCE across consecutive input steps and skips innerText reflow on hover/scroll/press_key', async () => {
    const evalCalls: string[] = [];
    const tools = new Map<string, Tool>([
      ['browser_eval', fakeTool('browser_eval', (a) => {
        evalCalls.push(String(a?.expression ?? ''));
        return { ok: true, result: '' };
      })],
      ['browser_hover', fakeTool('browser_hover')],
      ['browser_scroll', fakeTool('browser_scroll')],
      ['browser_press_key', fakeTool('browser_press_key')],
      ['browser_get_console_logs', fakeTool('browser_get_console_logs', () => ({ ok: true, logs: [] }))],
      ['browser_get_network', fakeTool('browser_get_network', () => ({ ok: true, requests: [] }))],
    ]);

    const res = await runBrowserScript(
      {
        steps: [
          { action: 'hover', args: { selector: '#a' } },
          { action: 'scroll', args: { deltaY: 300 } },
          { action: 'press_key', args: { key: 'ArrowDown' } },
          { action: 'hover', args: { selector: '#b' } },
        ],
      },
      tools,
    );

    expect(res.ok).toBe(true);
    const guardCalls = evalCalls.filter((e) => e.includes('__neoxTakeoverGuard'));
    const stepReflowCalls = evalCalls.filter((e) => e.includes('document.body.innerText') && e.includes('20000'));
    expect(guardCalls.length).toBe(1);
    expect(stepReflowCalls.length).toBe(0);
  });

  it('supports built-in extract_table and scroll_collect steps', async () => {
    const tools = new Map<string, Tool>([
      ['browser_eval', fakeTool('browser_eval', (a) => {
        const expr = String(a?.expression ?? '');
        if (expr.includes('columnheader')) {
          return { ok: true, headers: ['Name', 'Score'], rowCount: 1, rows: [['Alice', '99']] };
        }
        if (expr.includes('scrollTop')) {
          return { ok: true, result: { items: ['Item 1', 'Item 2'], moved: false } };
        }
        return { ok: true, result: '' };
      })],
      ['browser_get_console_logs', fakeTool('browser_get_console_logs', () => ({ ok: true, logs: [] }))],
      ['browser_get_network', fakeTool('browser_get_network', () => ({ ok: true, requests: [] }))],
    ]);

    const res = await runBrowserScript(
      {
        steps: [
          { action: 'extract_table', args: { selector: '#scores' } },
          { action: 'scroll_collect', args: { selector: '.row', maxSteps: 3 } },
        ],
      },
      tools,
    );

    expect(res.ok).toBe(true);
    expect(res.steps[0]?.output).toContain('Alice');
    expect(res.steps[1]?.output).toContain('Item 2');
  });

  it('BU-042: flags eval hidden inside repeat.do and repeat.args.do as high risk', () => {
    const a1 = evaluateToolRisk({
      toolName: 'browser_run',
      args: {
        steps: [
          {
            action: 'repeat',
            untilGone: '.row',
            do: [{ action: 'eval', args: { expression: 'document.cookie' } }],
          },
        ],
      },
    });
    expect(a1.level).toBe('high');
    expect(a1.signals.some((s) => s.code === 'tool:browser-eval')).toBe(true);

    const a2 = evaluateToolRisk({
      toolName: 'browser_run',
      args: {
        steps: [
          {
            action: 'repeat',
            args: {
              untilGone: '.row',
              do: [{ action: 'eval', args: { expression: 'localStorage.token' } }],
            },
          },
        ],
      },
    });
    expect(a2.level).toBe('high');
  });
});
