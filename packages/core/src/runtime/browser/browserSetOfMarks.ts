/**
 * Browser Set-of-Marks (SoM) — 给可见的 [data-neox-ref] 元素叠一层零干扰编号标注框再截图
 *
 * 解决痛点: 纯图标按钮 / 无 aria-label 控件 / 自定义 div / Canvas 旁边按钮仅靠文本列表看不清;
 * 截图前叠一层 pointer-events:none 的彩色编号徽章 ([1] [2] [3]...), 截完在 finally 里 100% 清除,
 * 模型看一眼图就能直接用 { action: "click", args: { ref: 7 } } 精准点击。
 */

import type { Tool } from '@mevrel/kernel/types/index.js';

export const SOM_OVERLAY_ID = '__neox_som_overlay__';

/** 注入页面绘制 Set-of-Marks 编号标注层 (穿透开放 Shadow DOM + 同源 iframe，并临时隐藏接管横幅 BU-040) */
export function buildSetOfMarksInjectScript(maxMarks = 90): string {
  const cap = Math.max(10, Math.min(150, Math.floor(maxMarks)));
  return `(() => {
    const ID = ${JSON.stringify(SOM_OVERLAY_ID)};
    const prev = document.getElementById(ID);
    if (prev) prev.remove();

    /* BU-040: 截标注图前临时隐藏接管条，避免遮住顶部导航按钮 */
    const banner = document.getElementById('__neox_agent_banner_host__');
    if (banner) {
      banner.dataset.neoxPrevDisplay = banner.style.display || '';
      banner.style.display = 'none';
    }

    const els = [];
    const seen = new WeakSet();
    const walk = (root, ox, oy, depth) => {
      if (!root || depth > 4) return;
      try {
        for (const el of root.querySelectorAll('[data-neox-ref]')) {
          if (!seen.has(el)) { seen.add(el); els.push({ el, ox, oy }); }
        }
        for (const el of root.querySelectorAll('*')) {
          if (el.shadowRoot) walk(el.shadowRoot, ox, oy, depth + 1);
          if (el.tagName === 'IFRAME' && depth < 3) {
            try {
              const idoc = el.contentDocument;
              if (idoc) {
                const ir = el.getBoundingClientRect();
                if (ir.width > 10 && ir.height > 10) walk(idoc, ox + ir.left, oy + ir.top, depth + 1);
              }
            } catch {}
          }
        }
      } catch {}
    };
    walk(document, 0, 0, 0);

    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 800;
    const host = document.createElement('div');
    host.id = ID;
    host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;overflow:hidden;';

    const palette = {
      input: '#16a34a',
      link: '#2563eb',
      button: '#ea580c',
      other: '#7c3aed',
    };
    const colorOf = (el) => {
      const t = (el.tagName || '').toLowerCase();
      if (t === 'input' || t === 'textarea' || t === 'select') return palette.input;
      if (t === 'a') return palette.link;
      if (t === 'button' || el.getAttribute('role') === 'button') return palette.button;
      return palette.other;
    };

    const placed = [];
    let count = 0;
    for (const item of els) {
      if (count >= ${cap}) break;
      const { el, ox, oy } = item;
      const ref = el.getAttribute('data-neox-ref');
      if (!ref) continue;
      const rawR = el.getBoundingClientRect();
      const r = { left: rawR.left + ox, top: rawR.top + oy, right: rawR.right + ox, bottom: rawR.bottom + oy, width: rawR.width, height: rawR.height };
      if (r.width < 2 || r.height < 2) continue;
      if (r.bottom < 0 || r.top > vh || r.right < 0 || r.left > vw) continue;
      const color = colorOf(el);

      const box = document.createElement('div');
      box.style.cssText =
        'position:fixed;box-sizing:border-box;pointer-events:none;' +
        'left:' + Math.max(0, r.left) + 'px;top:' + Math.max(0, r.top) + 'px;' +
        'width:' + Math.min(vw - Math.max(0, r.left), r.width) + 'px;' +
        'height:' + Math.min(vh - Math.max(0, r.top), r.height) + 'px;' +
        'border:1.5px solid ' + color + ';border-radius:3px;background:' + color + '12;';
      host.appendChild(box);

      let bx = Math.max(0, Math.min(vw - 26, r.left));
      let by = Math.max(0, r.top - 16);
      for (const p of placed) {
        if (Math.abs(p.x - bx) < 24 && Math.abs(p.y - by) < 16) {
          by = Math.min(vh - 16, r.top + 2);
          break;
        }
      }
      placed.push({ x: bx, y: by });

      const tag = document.createElement('span');
      tag.textContent = ref;
      tag.style.cssText =
        'position:fixed;pointer-events:none;font:700 11px/1 ui-monospace,SFMono-Regular,Menlo,monospace;' +
        'padding:2px 4px;border-radius:3px;color:#fff;background:' + color + ';' +
        'box-shadow:0 1px 3px rgba(0,0,0,0.45);left:' + bx + 'px;top:' + by + 'px;';
      host.appendChild(tag);
      count++;
    }
    (document.documentElement || document.body).appendChild(host);
    return count;
  })()`;
}

/** 清理 Set-of-Marks 标注层并恢复接管横幅 */
export function buildSetOfMarksCleanupScript(): string {
  return `(() => {
    const el = document.getElementById(${JSON.stringify(SOM_OVERLAY_ID)});
    if (el) el.remove();
    const banner = document.getElementById('__neox_agent_banner_host__');
    if (banner && 'neoxPrevDisplay' in banner.dataset) {
      banner.style.display = banner.dataset.neoxPrevDisplay || '';
      delete banner.dataset.neoxPrevDisplay;
    }
    return 1;
  })()`;
}

/**
 * 带 Set-of-Marks 标注的截图包装器: 注入标注 → 截图 → finally 必清标注。
 */
export async function captureAnnotatedScreenshot(
  tools: Map<string, Tool>,
  shotArgs: Record<string, unknown> = {},
  ctx?: { signal?: AbortSignal },
): Promise<unknown> {
  const evalTool = tools.get('browser_eval');
  const shotTool = tools.get('browser_screenshot');
  if (!shotTool) return JSON.stringify({ ok: false, error: 'browser_screenshot not available' });

  let injected = false;
  if (evalTool) {
    try {
      await evalTool.function({ expression: buildSetOfMarksInjectScript() } as never, ctx as never);
      injected = true;
    } catch { /* 页面不可 eval 时退回裸图 */ }
  }
  try {
    return await shotTool.function(shotArgs as never, ctx as never);
  } finally {
    if (injected && evalTool) {
      try {
        await evalTool.function({ expression: buildSetOfMarksCleanupScript() } as never, {} as never);
      } catch { /* ignore */ }
    }
  }
}
