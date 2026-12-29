import { app, BrowserWindow } from 'electron';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export type PdfRenderRequest = { path: string; startPage?: number; maxPages?: number };
export type PdfRenderResult = { totalPages: number; pages: Array<{ page: number; text: string; png?: string }> };

const MAX_PDF_BYTES = 300 * 1024 * 1024;

export async function renderPdfPages(req: PdfRenderRequest): Promise<PdfRenderResult> {
  const startPage = Math.max(1, Math.floor(req.startPage ?? 1));
  const maxPages = Math.min(80, Math.max(1, Math.floor(req.maxPages ?? 30)));
  const data = await readFile(req.path);
  if (data.length > MAX_PDF_BYTES) throw new Error('PDF 超过 300MB，请拆分后再读');

  const win = new BrowserWindow({
    show: false,
    width: 800,
    height: 600,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, offscreen: false, backgroundThrottling: false },
  });
  /* 只许留在这个页面上 */
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  const timer = setTimeout(() => { if (!win.isDestroyed()) win.destroy(); }, 5 * 60_000);
  try {
    const devUrl = process.env.VITE_DEV_SERVER_URL;
    if (!app.isPackaged && devUrl) {
      await win.loadURL(`${devUrl.replace(/\/+$/, '')}/pdfrender.html`);
    } else {
      const file = join(resolve(dirname(fileURLToPath(import.meta.url)), '../renderer'), 'pdfrender.html');
      if (!existsSync(file)) throw new Error('PDF 读取组件缺失，请更新或重新安装 Mevrel。');
      await win.loadFile(file);
    }
    /* 入口脚本是 module, 加载完才挂上函数 */
    for (let i = 0; i < 100; i++) {
      if (await win.webContents.executeJavaScript('typeof window.__neoxPdfRender === "function"')) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    const result = await win.webContents.executeJavaScript(
      `window.__neoxPdfRender(${JSON.stringify(data.toString('base64'))}, ${startPage}, ${maxPages})`,
    ) as PdfRenderResult;
    if (!result || !Number.isInteger(result.totalPages) || !Array.isArray(result.pages)) throw new Error('PDF 读取返回了无效结果');
    return result;
  } catch (e) {
    const msg = String((e as Error)?.message ?? e);
    if (/PasswordException|password/i.test(msg)) throw new Error('PDF 已加密，请先去掉密码再读');
    if (/InvalidPDF|Invalid PDF/i.test(msg)) throw new Error('PDF 文件已损坏或不是有效的 PDF');
    throw e;
  } finally {
    clearTimeout(timer);
    if (!win.isDestroyed()) win.destroy();
  }
}
