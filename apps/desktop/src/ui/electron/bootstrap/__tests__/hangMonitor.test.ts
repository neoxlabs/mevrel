import { describe, expect, test, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { appendHangLog, installHangMonitor, installIpcTiming, longFrameToStack, sanitizeLongFrame, topSelfTime } from '../hangMonitor';

describe('卡顿记录 (10-22)', () => {
  test('长帧: 脚本 URL 只留文件名, 不露本机路径; 坏数据返回 null', () => {
    const f = sanitizeLongFrame({
      duration: 6123.4,
      route: '#/code?ws=C:/Users/张三/secret',
      scripts: [{ sourceURL: 'file:///C:/Program%20Files/Neox/resources/app.asar/renderer/assets/main-Dx.js', sourceFunctionName: 'renderTimeline', sourceCharPosition: 7522801, duration: 5900 }],
    });
    expect(f?.duration).toBe(6123);
    expect(f?.route).toBe('#/code');
    expect(f?.scripts?.[0].sourceURL).toBe('main-Dx.js');
    expect(sanitizeLongFrame({ duration: 'x' })).toBeNull();
    expect(sanitizeLongFrame(null)).toBeNull();
  });

  test('长帧 → 栈: 按耗时降序', () => {
    const s = longFrameToStack([
      { sourceFunctionName: 'a', sourceURL: 'x.js', sourceCharPosition: 1, duration: 10 },
      { sourceFunctionName: 'b', sourceURL: 'y.js', sourceCharPosition: 2, duration: 900 },
    ]);
    expect(s.split('\n')[0]).toBe('at b (y.js:2) [900ms]');
  });

  test('写单独的日志文件, 一行一条 JSON', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hang-')), 'hang.log');
    appendHangLog({ type: 'main-loop-lag', lagMs: 1500 }, file);
    appendHangLog({ type: 'window-recovered', durationMs: 7000 }, file);
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(lines.map((l) => l.type)).toEqual(['main-loop-lag', 'window-recovered']);
  });

  test('窗口未响应当下就上报, 长帧 ≥3s 才上报', async () => {
    const handlers: Record<string, (...a: any[]) => void> = {};
    const winHandlers: Record<string, (...a: any[]) => Promise<void> | void> = {};
    const win = {
      on: (ev: string, fn: any) => { winHandlers[ev] = fn; },
      webContents: { on: () => {}, getURL: () => 'file:///x/index.html#/code', mainFrame: { collectJavaScriptCallStack: async () => 'at slowFn (main.js:1:2)' } },
    };
    const reportHang = vi.fn();
    installHangMonitor({
      app: { on: () => {} },
      BrowserWindow: { getAllWindows: () => [win] },
      ipcMain: { on: (ch: string, fn: any) => { handlers[ch] = fn; } },
    }, { reportHang });
    await winHandlers.unresponsive();
    expect(reportHang).toHaveBeenCalledWith(expect.objectContaining({ message: '窗口未响应', stack: 'at slowFn (main.js:1:2)', role: 'renderer' }));
    handlers['hang:long-frame']({}, { duration: 1500, scripts: [] });
    expect(reportHang).toHaveBeenCalledTimes(1);
    handlers['hang:long-frame']({}, { duration: 4200, scripts: [{ sourceFunctionName: 'renderTimeline', duration: 4000 }] });
    expect(reportHang).toHaveBeenLastCalledWith(expect.objectContaining({ message: '界面一帧卡住: renderTimeline', durationMs: 4200 }));
  });

  test('IPC 处理函数同步耗时: 慢的记下来, 用原函数也能摘掉监听', () => {
    const { EventEmitter } = require('events');
    const ipc: any = new EventEmitter();
    const handles: Record<string, any> = {};
    ipc.handle = (ch: string, fn: any) => { handles[ch] = fn; };
    const slow: Array<[string, number]> = [];
    installIpcTiming(ipc, (ch, ms) => slow.push([ch, ms]));
    const busy = () => { const t = Date.now(); while (Date.now() - t < 40) { /* spin */ } return 1; };
    ipc.handle('a:slow', busy);
    expect(handles['a:slow']()).toBe(1);
    const fast = vi.fn();
    ipc.on('b:fast', fast);
    ipc.emit('b:fast', {});
    expect(fast).toHaveBeenCalledTimes(1);
    expect(slow.map((s) => s[0])).toEqual(['a:slow']);
    ipc.removeListener('b:fast', fast);
    expect(ipc.listenerCount('b:fast')).toBe(0);
  });

  test('CPU 采样 → 自身耗时排行, 去掉 idle', () => {
    const top = topSelfTime({
      nodes: [
        { id: 1, callFrame: { functionName: '(idle)', url: '', lineNumber: 0 } },
        { id: 2, callFrame: { functionName: 'readSessions', url: 'file:///x/main.js', lineNumber: 9 } },
        { id: 3, callFrame: { functionName: 'tick', url: 'file:///x/main.js', lineNumber: 1 } },
      ],
      samples: [1, 2, 2, 3],
      timeDeltas: [0, 5000, 5000, 5000, 1000],
    }, 5);
    expect(top[0]).toEqual({ fn: 'readSessions', at: 'main.js:10', ms: 10 });
    expect(top.some((t) => t.fn === '(idle)')).toBe(false);
  });
});
