/**
 * 隐藏 PDF 渲染页的脚本 (见 pdfrender.html)。主进程 executeJavaScript 调 window.__neoxPdfRender:
 *   有文字层的页直接取文字 (比 OCR 准), 文字太少的页 (扫描件) 画成 PNG 交回主进程去 OCR。
 */
import { loadPdfjs } from './services/documentParsers/loadPdfjs';

type RenderedPage = { page: number; text: string; png?: string };

/* 文字层少于这么多字就当扫描页 (与 macOS document-reader 的 24 字口径一致) */
const MIN_TEXT = 24;

function decodeBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function render(b64: string, startPage: number, maxPages: number): Promise<{ totalPages: number; pages: RenderedPage[] }> {
  const pdfjs = await loadPdfjs();
  const pdf = await pdfjs.getDocument({ data: decodeBase64(b64), isEvalSupported: false }).promise;
  const totalPages: number = pdf.numPages;
  const pages: RenderedPage[] = [];
  const last = Math.min(totalPages, startPage + maxPages - 1);
  for (let n = Math.max(1, startPage); n <= last; n++) {
    const page = await pdf.getPage(n);
    const content = await page.getTextContent();
    const text = content.items.map((it: any) => `${it.str ?? ''}${it.hasEOL ? '\n' : ''}`).join('');
    if (text.replace(/\s+/g, '').length >= MIN_TEXT) {
      pages.push({ page: n, text });
    } else {
      /* 长边约 2400px: 够 OCR 认小字, 又不至于把内存撑爆 */
      const base = page.getViewport({ scale: 1 });
      const scale = Math.min(3, 2400 / Math.max(base.width, base.height));
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport, canvas }).promise;
      pages.push({ page: n, text: '', png: canvas.toDataURL('image/png').replace(/^data:image\/png;base64,/, '') });
      canvas.width = 0;
      canvas.height = 0;
    }
    page.cleanup();
  }
  await pdf.destroy();
  return { totalPages, pages };
}

(window as unknown as { __neoxPdfRender: typeof render }).__neoxPdfRender = render;
document.title = 'ready';
