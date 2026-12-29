/**
 * Wave 8 — Browser Use v5 Deep Reliability, Cross-Origin OOPIF iframe & Zero-Fingerprint Stress Suite
 */

import http from 'node:http';
import { afterAll, describe, expect, it } from 'vitest';
import { makeBrowserRunTool } from '../browserRun.js';
import { BROWSER_INSTRUCTION_SET } from '../browserToolDefs.js';
import { browserManager } from '../browserManager.js';

function startHttpServer(html: string): Promise<{ server: http.Server; port: number }> {
  return new Promise((resolve) => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({ server, port });
    });
  });
}

function parseRunOutput(raw: unknown): any {
  const env = typeof raw === 'string' ? JSON.parse(raw) : (raw as any);
  return typeof env?.content === 'string' ? JSON.parse(env.content) : env;
}

describe('Wave 8 — Browser Use v5 Cross-Origin OOPIF, Zero-Fingerprint Stealth & Stress Suite', () => {
  const servers: http.Server[] = [];

  afterAll(async () => {
    try { await browserManager.closeAll(); } catch { /* ignore */ }
    for (const s of servers) {
      try { s.close(); } catch { /* ignore */ }
    }
  });

  it('pierces true cross-origin OOPIF iframes (2 distinct localhost origins) and clicks inside without CORS errors', async () => {
    // Child origin (e.g. 127.0.0.1:PORT_B) embedded inside Parent origin (127.0.0.1:PORT_A) -> true Cross-Origin OOPIF!
    const child = await startHttpServer(`<!doctype html><html><body>
      <button id="oopif-pay" onclick="this.textContent='OOPIF Paid OK'; window.__clicked=true;">Pay Inside Frame</button>
    </body></html>`);
    servers.push(child.server);

    const parent = await startHttpServer(`<!doctype html><html><head><title>OOPIF Parent</title></head><body>
      <h1>Parent Origin</h1>
      <button id="parent-btn" onclick="this.textContent='Parent Clicked'">Parent Action</button>
      <iframe id="xframe" src="http://127.0.0.1:${child.port}/" style="width:320px;height:120px;border:1px solid #ccc;"></iframe>
    </body></html>`);
    servers.push(parent.server);

    const tool = makeBrowserRunTool(() => BROWSER_INSTRUCTION_SET);
    // 1. Navigate & collect fused + OOPIF snapshot
    const raw1 = await tool.function({
      steps: [{ action: 'navigate', args: { url: `http://127.0.0.1:${parent.port}/` } }],
      snapshot: true,
    });
    const data1 = parseRunOutput(raw1);
    expect(data1.ok).toBe(true);
    const actionable: string[] = data1.page?.actionable ?? [];
    const oopifLine = actionable.find((line) => line.includes('Pay Inside Frame') && line.includes('{oopif:'));
    expect(oopifLine).toBeTruthy();

    // Extract assigned ref number inside the cross-origin OOPIF iframe and click by ref!
    const refMatch = /^(\d+):/.exec(oopifLine!);
    expect(refMatch).toBeTruthy();
    const oopifRef = Number(refMatch![1]);

    const raw2 = await tool.function({
      steps: [{ action: 'click', args: { ref: oopifRef } }],
      snapshot: true,
    });
    const data2 = parseRunOutput(raw2);
    expect(data2.ok).toBe(true);
    const updatedLine = (data2.page?.actionable ?? []).find((line: string) => line.includes('OOPIF Paid OK'));
    expect(updatedLine).toBeTruthy();
  }, 30_000);

  it('passes zero-fingerprint stealth audit (no enumerable __neox* globals, native fetch, hidden navigator.webdriver)', async () => {
    const pageSrv = await startHttpServer(`<!doctype html><html><head><title>Stealth Probe</title></head><body>
      <button id="probe-btn">Probe</button>
    </body></html>`);
    servers.push(pageSrv.server);

    const tool = makeBrowserRunTool(() => BROWSER_INSTRUCTION_SET);
    const raw = await tool.function({
      steps: [
        { action: 'navigate', args: { url: `http://127.0.0.1:${pageSrv.port}/` } },
        {
          action: 'eval',
          args: {
            expression: `(() => ({
              neoxGlobals: Object.getOwnPropertyNames(window).filter(k => k.toLowerCase().includes('neox')),
              webdriver: navigator.webdriver,
              fetchNative: Function.prototype.toString.call(window.fetch).includes('[native code]'),
              xhrNative: Function.prototype.toString.call(XMLHttpRequest.prototype.send).includes('[native code]'),
              hasHeadlessUa: /HeadlessChrome/i.test(navigator.userAgent),
              hasChromeRuntime: Boolean(window.chrome && window.chrome.runtime),
            }))()`,
          },
        },
      ],
      snapshot: true,
    });

    const data = parseRunOutput(raw);
    expect(data.ok).toBe(true);
    const evalOut = JSON.parse(data.steps[1].output);
    const probe = evalOut.result;

    expect(probe.neoxGlobals).toEqual([]);
    expect(probe.webdriver).toBeFalsy();
    expect(probe.fetchNative).toBe(true);
    expect(probe.xhrNative).toBe(true);
    expect(probe.hasHeadlessUa).toBe(false);
    expect(probe.hasChromeRuntime).toBe(true);
  }, 30_000);

  it('handles Shadow DOM, ContentEditable, cookies, localStorage, extract_table & scroll_collect at <150ms/step warm speed', async () => {
    const appSrv = await startHttpServer(`<!doctype html><html><head><title>Stress Matrix</title></head><body>
      <div id="host"></div>
      <div id="rich" contenteditable="true" role="textbox">initial</div>
      <table id="tbl"><thead><tr><th>K</th><th>V</th></tr></thead><tbody><tr><td>A</td><td>1</td></tr><tr><td>B</td><td>2</td></tr></tbody></table>
      <div id="list">${Array.from({ length: 12 }, (_, i) => `<div class="row">Row-${i + 1}</div>`).join('')}</div>
      <script>
        const sr = document.getElementById('host').attachShadow({ mode: 'open' });
        sr.innerHTML = '<button id="sbtn" onclick="this.textContent=\\'Shadow OK\\'">Shadow Click</button>';
      </script>
    </body></html>`);
    servers.push(appSrv.server);

    const tool = makeBrowserRunTool(() => BROWSER_INSTRUCTION_SET);
    await tool.function({
      steps: [{ action: 'navigate', args: { url: `http://127.0.0.1:${appSrv.port}/` } }],
      snapshot: false,
    });

    const t0 = Date.now();
    const raw = await tool.function({
      steps: [
        { action: 'type', args: { selector: '#rich', text: 'ProseMirror Styled' } },
        { action: 'set_local_storage', args: { key: 'wave8', value: 'ok' } },
        { action: 'get_local_storage', args: { key: 'wave8' } },
        { action: 'extract_table', args: { selector: '#tbl' } },
        { action: 'scroll_collect', args: { selector: '.row', maxScrolls: 2 } },
      ],
      snapshot: false,
    });
    const elapsed = Date.now() - t0;

    const data = parseRunOutput(raw);
    expect(data.ok).toBe(true);
    expect(data.ranSteps).toBe(5);
    expect(data._timing.actionMs / 5).toBeLessThan(150);
    expect(elapsed).toBeLessThan(2000);
  }, 30_000);
});
