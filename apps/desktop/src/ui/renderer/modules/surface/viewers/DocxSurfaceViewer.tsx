/**
 * DocxSurfaceViewer — .docx 高保真只读 viewer.
 *
 *   首选 docx-preview 高保真渲染 (保留样式/分页/图片/表格).
 *   如果第三方解析器碰到边缘 OOXML 崩溃, 自动降级到 mammoth 语义 HTML;
 *   如果文件只是错误地写成 .docx 扩展名, 按文本预览并明确提示.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Surface } from '../../../state/surfaceStore';
import { useNeoxRuntime } from '../../../app/NeoxRuntimeContext';
import { useSurfaceFileLock } from '../../../hooks/useSurfaceFileLock';
import { useVisibilityInterval } from '../../../hooks/useVisibilityInterval';
import { useI18n } from '../../../hooks/useI18n';
import { KindHomeView } from './KindHomeView';
import { useAutoReloadOnFsChange } from './useAutoReloadOnFsChange';
import { PreviewSkeleton } from './previewPerf/PreviewSkeleton';
import { PreviewErrorState } from './previewPerf/PreviewErrorState';
import { peekDocxText } from './previewPerf/docxFastPeek';
import './previewPerf/docxFastPeek.css';
import { retryLabel, retryOrReload } from './staleModule';

/** 等某个元素真的进了 DOM (React 提交完成) 再开始重活 —— 否则 docx-preview
 *  的同步解析会把这段时间的主线程占满, setState 的文字根本来不及上屏。 */
async function waitForDom(selector: string, timeoutMs = 1200): Promise<void> {
  const started = performance.now();
  while (performance.now() - started < timeoutMs) {
    if (document.querySelector(selector)) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      return;
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 16));
  }
}

interface Props {
  surface: Surface;
}

let docxPreviewPromise: Promise<typeof import('docx-preview')> | null = null;
const loadDocxPreview = () => {
  if (!docxPreviewPromise) {
    docxPreviewPromise = import('docx-preview');
  }
  return docxPreviewPromise;
};

let mammothPromise: Promise<any> | null = null;
const loadMammoth = () => {
  if (!mammothPromise) {
    mammothPromise = import('mammoth/mammoth.browser.js' as any).then((m: any) => m.default ?? m);
  }
  return mammothPromise;
};

type RenderMode = 'native' | 'compat' | 'plain';

interface RenderNotice {
  mode: RenderMode;
  title: string;
  detail?: string;
}

function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const normalized = base64.replace(/^data:[^,]*;base64,/i, '').replace(/\s+/g, '');
  const bin = atob(normalized);
  const buf = new ArrayBuffer(bin.length);
  const view = new Uint8Array(buf);
  for (let i = 0; i < bin.length; i++) view[i] = bin.charCodeAt(i);
  return buf;
}

function fileNameOf(path: string): string {
  return path.split(/[/\\]/).filter(Boolean).pop() || path;
}

function extOf(title: string): string {
  const base = fileNameOf(title).toLowerCase();
  const dot = base.lastIndexOf('.');
  return dot >= 0 ? base.slice(dot + 1) : '';
}

function isZipLike(buffer: ArrayBuffer): boolean {
  const view = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 4));
  return view.length >= 2 && view[0] === 0x50 && view[1] === 0x4b;
}

function isOleDocLike(buffer: ArrayBuffer): boolean {
  const view = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 8));
  const ole = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
  return ole.every((b, i) => view[i] === b);
}

function decodeLikelyText(buffer: ArrayBuffer): string | null {
  if (buffer.byteLength === 0) return '';
  const bytes = new Uint8Array(buffer);
  const sample = bytes.slice(0, Math.min(bytes.length, 4096));
  let printable = 0;
  let control = 0;
  for (const b of sample) {
    if (b === 9 || b === 10 || b === 13 || (b >= 32 && b !== 127)) printable++;
    else control++;
  }
  if (printable / Math.max(1, printable + control) < 0.86) return null;
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
}

/** 按 zoom 因子设置整页显示比例: 1 = Word 实际纸宽 (正文约 14px, 面板窄时横向滚动), <1 缩小, >1 放大 */
export function applyDocxZoom(container: HTMLElement | null, zoom: number): void {
  const wrapper = container?.querySelector<HTMLElement>('.sfc-docx-page-wrapper');
  if (!wrapper) return;
  wrapper.style.zoom = String(zoom);
}

function clearNode(node: HTMLElement): void {
  while (node.firstChild) node.removeChild(node.firstChild);
}

function renderCompatHtml(container: HTMLElement, html: string, isZh: boolean): void {
  clearNode(container);
  const article = document.createElement('article');
  article.className = 'sfc-docx-compat';
  article.innerHTML = html || `<p>${isZh ? '文档没有可提取文本。' : 'No extractable text in this document.'}</p>`;
  container.appendChild(article);
}

function renderPlainText(container: HTMLElement, text: string, title: string, isZh: boolean): void {
  clearNode(container);
  const article = document.createElement('article');
  article.className = 'sfc-docx-plain';

  const heading = document.createElement('div');
  heading.className = 'sfc-docx-plain__title';
  heading.textContent = title;

  const pre = document.createElement('pre');
  pre.textContent = text || (isZh ? '文件为空。' : 'File is empty.');

  article.appendChild(heading);
  article.appendChild(pre);
  container.appendChild(article);
}

const SingleDocxView: React.FC<Props> = ({ surface }) => {
  const { isZh } = useI18n();
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState<RenderNotice | null>(null);
  const [externalError, setExternalError] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  /* 首屏快速文字预览 (S-05): docx-preview 第一页出来前先给几段正文, 出了就撤 */
  const [peekLines, setPeekLines] = useState<string[] | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  /* 缩放: 1 = Word 实际纸宽 (正文约 14px, 面板窄时横向滚动); 默认 100% 保证可读, 与 PPT 预览同一套 － % ＋ */
  const [zoom, setZoom] = useState(1);
  const MIN_ZOOM = 0.25;
  const MAX_ZOOM = 4;
  const zoomRef = useRef(1);
  zoomRef.current = zoom;
  /* 缩放变化 → 重新应用到已渲染的页面 */
  useEffect(() => { applyDocxZoom(containerRef.current, zoom); }, [zoom]);
  const [layout, setLayout] = useState<'read' | 'page'>('read');
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const [narrow, setNarrow] = useState(false);
  const [fitWidth, setFitWidth] = useState(true);
  const fitWidthRef = useRef(true);
  fitWidthRef.current = fitWidth;
  const refit = useCallback(() => {
    const c = containerRef.current;
    const sections = c ? Array.from(c.querySelectorAll<HTMLElement>('.sfc-docx-page-wrapper > section')) : [];
    if (!c || !sections.length || !c.clientWidth) return;
    /* 纸宽 / 页边距是 docx-preview 写在行内样式上的, 第一次先记下原值, 切回原版时还原 */
    for (const s of sections) {
      if (s.dataset.nxW === undefined) {
        s.dataset.nxW = s.style.width;
        s.dataset.nxPl = s.style.paddingLeft;
        s.dataset.nxPr = s.style.paddingRight;
        s.dataset.nxPt = s.style.paddingTop;
        s.dataset.nxPx = String(s.offsetWidth);
      }
    }
    const pageW = Number(sections[0]!.dataset.nxPx) || sections[0]!.offsetWidth;
    const isNarrow = c.clientWidth < pageW + 24;
    setNarrow(isNarrow);
    const read = isNarrow && layoutRef.current === 'read';
    for (const s of sections) {
      s.style.width = read ? '100%' : s.dataset.nxW ?? '';
      s.style.paddingLeft = read ? 'clamp(20px, 6%, 56px)' : s.dataset.nxPl ?? '';
      s.style.paddingRight = read ? 'clamp(20px, 6%, 56px)' : s.dataset.nxPr ?? '';
      s.style.paddingTop = read ? '36px' : s.dataset.nxPt ?? '';
      /* 正文按栏宽重排了, 图片和表格却还是 Word 里写死的纸宽: 整页照片只露左上角、表格右边几列被裁
       * (12-12 体验测试 A1-6 / A2-4)。阅读看法下等比缩进栏宽, 表格太宽就在自己里面横向滚; 原版看法还原 */
      for (const img of Array.from(s.querySelectorAll<HTMLElement>('img, svg'))) {
        if (img.dataset.nxH === undefined) img.dataset.nxH = img.style.height;
        img.style.maxWidth = read ? '100%' : '';
        img.style.height = read && img.tagName === 'IMG' ? 'auto' : img.dataset.nxH;
      }
      for (const t of Array.from(s.querySelectorAll<HTMLElement>('table'))) {
        t.style.display = read ? 'block' : '';
        t.style.maxWidth = read ? '100%' : '';
        t.style.overflowX = read ? 'auto' : '';
      }
    }
    if (read) { setZoom((z) => (fitWidthRef.current ? 1 : z)); return; }
    if (!fitWidthRef.current) return;
    const next = Math.max(MIN_ZOOM, Math.min(1, Math.floor(((c.clientWidth - 24) / pageW) * 100) / 100));
    setZoom((z) => (Math.abs(z - next) < 0.01 ? z : next));
  }, []);
  useEffect(() => { refit(); }, [layout, refit]);
  useEffect(() => {
    const c = containerRef.current;
    if (!c || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => refit());
    ro.observe(c);
    return () => ro.disconnect();
  }, [refit]);
  useEffect(() => { if (fitWidth) refit(); }, [fitWidth, refit]);
  const lockPath = surface.source.type === 'file' ? surface.source.path : null;
  const fileLock = useSurfaceFileLock(lockPath, surface.id);
  useAutoReloadOnFsChange(lockPath, useCallback(() => setRetryNonce((n) => n + 1), []));
  const title = surface.title || (lockPath ? fileNameOf(lockPath) : 'Word');
  const ext = (lockPath ? extOf(lockPath) : '') || extOf(title);

  const lastMtimeRef = useRef(0);
  const loadDocxRef = useRef<() => void>(() => {});

  const openExternal = async () => {
    if (!lockPath) return;
    setExternalError(null);
    try {
      const api = (window as any).neox;
      const opener = api?.surfaceOpenExternal;
      if (!opener) {
        setExternalError(isZh ? 'surfaceOpenExternal bridge 不可用' : 'surfaceOpenExternal bridge unavailable');
        return;
      }
      const result = await opener(lockPath);
      if (result?.success === false) setExternalError(result.error || (isZh ? '打开失败' : 'failed to open'));
    } catch (err: any) {
      setExternalError(err?.message || String(err));
    }
  };

  useEffect(() => {
    let cancelled = false;
    lastMtimeRef.current = 0;
    setPeekLines(null);

    const loadAndRender = async () => {
      try {
        let arrayBuffer: ArrayBuffer;
        let mtime = 0;
        if (surface.source.type === 'file') {
          const path = surface.source.path;
          const api = (window as any).neox;
          const reader = api?.surfaceReadFile;
          if (!reader) {
            if (!cancelled) {
              setError(isZh ? 'surfaceReadFile bridge 不可用' : 'surfaceReadFile bridge unavailable');
              setLoading(false);
            }
            return;
          }
          const result = await reader(path, { encoding: 'base64', ifChangedSince: lastMtimeRef.current || undefined });
          if (cancelled || result?.unchanged) return;
          if (result?.success === false) {
            setError(result.error || 'read failed');
            setLoading(false);
            return;
          }
          const base64 = typeof result === 'string' ? result : (result?.content ?? '');
          mtime = typeof result === 'object' ? (result?.mtimeMs ?? result?.mtime ?? 0) : 0;
          if (mtime && mtime === lastMtimeRef.current) return;
          if (!base64) {
            setError(isZh ? '文件为空或读取失败' : 'File is empty or could not be read');
            setLoading(false);
            return;
          }
          arrayBuffer = base64ToArrayBuffer(base64);
        } else if (surface.source.type === 'inline') {
          if (lastMtimeRef.current === -1) return;
          lastMtimeRef.current = -1;
          try {
            arrayBuffer = base64ToArrayBuffer(surface.source.content);
          } catch {
            setError(isZh ? 'inline content 不是有效 base64 .docx' : 'Inline content is not a valid base64 .docx');
            setLoading(false);
            return;
          }
        } else {
          setError(isZh ? 'docx surface 仅支持 file 或 inline source' : 'Docx surfaces only support file or inline sources');
          setLoading(false);
          return;
        }

        const container = containerRef.current;
        if (!container) return;
        const firstRender = !container.hasChildNodes();
        const keepScroll = container.scrollTop;
        if (firstRender) setLoading(true);
        setError(null);
        setNotice(null);
        setExternalError(null);
        container.classList.remove('sfc-docx__scroll--compat', 'sfc-docx__scroll--plain');


        if ((ext === 'doc' && !isZipLike(arrayBuffer)) || isOleDocLike(arrayBuffer)) {
          /* 先在本机直接抽文字 (纯 JS, 不依赖 LibreOffice; U-2 拖 .doc 进来要能直接看) —— 抽到就按文字预览, 版式以 Word 为准 */
          const legacy = (window as { neox?: { surfaceLegacyDocText?: (b: Uint8Array) => Promise<{ success?: boolean; text?: string }> } }).neox?.surfaceLegacyDocText;
          const extracted = legacy ? await legacy(new Uint8Array(arrayBuffer)).catch(() => null) : null;
          if (cancelled) return;
          if (extracted?.success && extracted.text) {
            container.classList.add('sfc-docx__scroll--plain');
            renderPlainText(container, extracted.text, title, isZh);
            setNotice({
              mode: 'plain',
              title: isZh ? '旧版 Word (.doc)，已按文字预览' : 'Legacy Word (.doc) — showing the text',
              detail: isZh ? '表格和版式以 Word / WPS 打开为准；需要编辑可另存为 .docx。' : 'Tables and layout may differ; open in Word / WPS for the original. Save as .docx to edit.',
            });
            setLoading(false);
            if (mtime) lastMtimeRef.current = mtime;
            return;
          }
          setError(isZh
            ? '旧版 .doc 是二进制 Office 格式。请把这个标签关掉, 在文件树上双击 (Mevrel 会自动用 LibreOffice 转换预览); 或点下方「系统应用打开」。'
            : 'Legacy .doc is a binary Office format. Close this tab and double-click the file in the tree (Mevrel converts it via LibreOffice), or use "Open in system app" below.');
          setLoading(false);
          if (mtime) lastMtimeRef.current = mtime;
          return;
        }

        if (!isZipLike(arrayBuffer)) {
          const text = decodeLikelyText(arrayBuffer);
          if (text !== null) {
            container.classList.add('sfc-docx__scroll--plain');
            renderPlainText(container, text, title, isZh);
            setNotice({
              mode: 'plain',
              title: isZh ? '这不是有效 Word 包，已按文本预览' : 'Not a valid Word package — showing as plain text',
              detail: isZh
                ? '文件扩展名是 .docx，但内容不是 OOXML/Zip。需要真正的 Word 文件时，应通过 Word 创建工具或 Office/WPS 导出。'
                : 'The extension is .docx but the content is not OOXML/Zip. For a real Word file, export from the Word tool or Office/WPS.',
            });
            setLoading(false);
            if (mtime) lastMtimeRef.current = mtime;
            return;
          }
          setError(isZh ? '这不是有效 .docx 文件：未检测到 OOXML/Zip 结构。' : 'Not a valid .docx file: no OOXML/Zip structure detected.');
          setLoading(false);
          if (mtime) lastMtimeRef.current = mtime;
          return;
        }

        if (firstRender) {
          const lines = await peekDocxText(arrayBuffer);
          if (cancelled) return;
          if (lines.length > 0) {
            setPeekLines(lines);
            /* 文字已经能看了 —— 骨架让位, 不等第一页排版 */
            setLoading(false);
            await waitForDom('.sfc-docx-peek');
            if (cancelled) return;
          }
        }

        let nativeError: unknown = null;
        try {
          const docxPreview = await loadDocxPreview();
          if (cancelled) return;
          /* 首屏直渲 (S-05): 容器里还没有内容时, 直接画进可见容器 —— docx-preview 是逐页
           * 追加 DOM 的, 用户第一页出现就能看, 不必等整份文档画完 (大文档全量要好几分钟)。
           * 已有内容时仍然屏外画完再整体换上, 避免滚动位置被拽回顶上。 */
          const stage = document.createElement('div');
          stage.className = container.className;
          stage.style.cssText = 'position:fixed;left:-100000px;top:0;width:' + (container.clientWidth || 800) + 'px;visibility:hidden;pointer-events:none';
          if (!firstRender) document.body.appendChild(stage);
          const target = firstRender ? container : stage;
          let revealObserver: MutationObserver | null = null;
          if (firstRender) {
            /* 第一页一出现就撤骨架 —— 不等 renderAsync 整体完成 */
            revealObserver = new MutationObserver(() => {
              if (container.childElementCount > 0) {
                setLoading(false);
                setPeekLines(null);
              }
            });
            revealObserver.observe(container, { childList: true });
          }
          try {
          await docxPreview.renderAsync(arrayBuffer, target, undefined, {
            className: 'sfc-docx-page',
            inWrapper: true,
            ignoreWidth: false,
            ignoreHeight: true,
            ignoreFonts: false,
            breakPages: false,
            ignoreLastRenderedPageBreak: true,
            experimental: true,
            renderHeaders: false,
            renderFooters: false,
            renderFootnotes: true,
            renderEndnotes: true,
          });
          if (cancelled) return;
          /* 表格按纸宽排: Word 里的表格带固定宽度 (tblW / 每格 w), 右栏一窄纸跟着窄, 表格不变 → 右边几列被裁 (QA P2-5)。
           * 预览不求逐像素, 去掉固定宽度交给浏览器按内容分列宽 */
          /* 中文字体: Word 的 run 分西文字体 (ascii, 如 Arial) 和中文字体 (eastAsia, 法院文书基本是宋体),
           * docx-preview 只写了西文那个, 汉字在 Arial 里没有 → 浏览器落到苹方黑体, 跟 Word / WPS 一看就不一样。
           * 文档默认中文字体 (styles.xml docDefaults eastAsia) 补在每个 font-family 后面当汉字回退, 没写就按宋体。 */
          {
            let eastAsia = '宋体';
            try {
              const JSZip = (await import('jszip')).default;
              const styles = await (await JSZip.loadAsync(arrayBuffer)).file('word/styles.xml')?.async('string');
              const m = styles && /<w:docDefaults>[\s\S]*?<w:rFonts[^>]*w:eastAsia="([^"]+)"/.exec(styles);
              if (m?.[1] && !/^\+|minorEastAsia|majorEastAsia/i.test(m[1])) eastAsia = m[1];
            } catch { /* 读不到就用宋体 */ }
            /* 文档自己的中文字体 (宋 / 黑 / 楷 / 仿宋 …) 留着; App 界面字体 (苹方 / 系统字体) 是继承来的, 不算文档字体, 剔掉 */
            const docCjk = /宋|黑|楷|仿宋|Song|SimHei|Hei(?:ti)|Kai|FangSong|Fangsong|Ming/i;
            const uiFont = /PingFang|-apple-system|system-ui|BlinkMacSystemFont|Helvetica Neue|Microsoft YaHei|YaHei|Segoe UI|Hiragino|Noto Sans|sans-serif|Inter\b/i;
            /* 字体多半写在 docx-preview 生成的样式类里, 按算出来的字体补 (屏外画的那份也已挂在文档上, 能算) */
            for (const el of Array.from(target.querySelectorAll<HTMLElement>('section p, section span, section td'))) {
              const ff = getComputedStyle(el).fontFamily;
              if (!ff || docCjk.test(ff)) continue;
              const keep = ff.split(',').map((s) => s.trim()).filter((s) => s && !uiFont.test(s));
              el.style.fontFamily = [...keep, `"${eastAsia}"`, 'serif'].join(', ');
            }
          }
          for (const p of Array.from(target.querySelectorAll<HTMLElement>('p[style*="line-height"]'))) {
            const lh = p.style.lineHeight;
            if (/^[\d.]+$/.test(lh) && Number(lh) < 1) p.style.lineHeight = String(Math.max(1.05, Number(lh) * 1.3));
          }
          /* 点线样式是 docx-preview 量完版面后异步补的, 所以按目录段落样式 (xxx_toc1) 认, 稍后再补一遍 */
          const markToc = (root: ParentNode) => {
            for (const tab of Array.from(root.querySelectorAll<HTMLElement>('[class$="-tab-stop"]'))) {
              const p = tab.closest('p');
              if (!p) continue;
              /* 项目符号后的制表位: 应该只跳到悬挂缩进处 (十几 pt), docx-preview 量成 34pt, 「·」和正文中间空一大截 */
              const hang = -parseFloat(p.style.textIndent || '0');
              if (hang > 0 && /^[·•●○■◆▪\-–\d.()（）]{1,4}$/.test((tab.parentElement?.textContent ?? '').replace(/\s/g, ''))) {
                tab.style.setProperty('--nx-hang', `${Math.max(2, hang - 6)}pt`);
                tab.classList.add('nx-docx-bullet-tab'); /* docx-preview 之后还会重算 word-spacing, 交给 CSS !important 压住 */
                continue;
              }
              if (!(/_toc\d/i.test(p.className) || /dotted|dashed/.test(tab.style.textDecoration))) continue;
              p.classList.add('nx-docx-toc-line');
              tab.parentElement?.classList.add('nx-docx-toc-tail');
              tab.classList.add('nx-docx-toc-leader');
            }
          };
          markToc(target);
          window.setTimeout(() => markToc(container), 400);
          if (!firstRender) container.replaceChildren(...Array.from(stage.childNodes));
          applyDocxZoom(container, zoomRef.current);
          refit();
          } finally {
            revealObserver?.disconnect();
            stage.remove();
          }
          if (!firstRender) container.scrollTop = keepScroll;
          setNotice(null);
        } catch (err) {
          nativeError = err;
          try {
            const mammoth = await loadMammoth();
            if (cancelled) return;
            const result = await mammoth.convertToHtml({ arrayBuffer });
            container.classList.add('sfc-docx__scroll--compat');
            renderCompatHtml(container, result?.value ?? '', isZh);
            setNotice({
              mode: 'compat',
              title: isZh ? '已切换到兼容预览' : 'Switched to compatibility preview',
              detail: isZh
                ? `高保真 Word 渲染器无法解析这个文件：${(nativeError as any)?.message || String(nativeError)}。当前展示文本、标题、列表、表格等主要内容。`
                : `The high-fidelity Word renderer could not parse this file: ${(nativeError as any)?.message || String(nativeError)}. Showing text, headings, lists and tables.`,
            });
          } catch (compatErr: any) {
            clearNode(container);
            setError(isZh
              ? `Word 预览失败：${(nativeError as any)?.message || String(nativeError)}\n兼容预览也失败：${compatErr?.message || String(compatErr)}`
              : `Word preview failed: ${(nativeError as any)?.message || String(nativeError)}\nCompatibility preview also failed: ${compatErr?.message || String(compatErr)}`);
            setLoading(false);
            if (mtime) lastMtimeRef.current = mtime;
            return;
          }
        }
        if (cancelled) return;
        setLoading(false);
        setError(null);
        if (mtime) lastMtimeRef.current = mtime;
      } catch (err: any) {
        if (!cancelled) {
          setError(err?.message || String(err));
          setLoading(false);
        }
      }
    };

    loadDocxRef.current = loadAndRender;
    void loadAndRender();
    return () => { cancelled = true; };
  }, [surface.source, retryNonce]);

  useVisibilityInterval(() => loadDocxRef.current(), surface.source.type === 'file' ? 2000 : 0);

  return (
    <div className="sfc-docx" style={{ position: 'relative' }}>
      {!fileLock.owned && fileLock.conflictWith && (
        <div className="sfc-lock-banner">
          <span>{isZh
            ? `⚠ 已被另一会话编辑 (surface: ${fileLock.conflictWith.slice(0, 8)}…), 你的修改可能被覆盖`
            : `⚠ Being edited in another session (surface: ${fileLock.conflictWith.slice(0, 8)}…) — your changes may be overwritten`}</span>
          <button type="button" onClick={fileLock.takeOver}>{isZh ? '强制接管' : 'Take over'}</button>
        </div>
      )}
      {loading && (
        <div style={{ position: 'absolute', inset: 0, zIndex: 2, display: 'flex' }}>
          <PreviewSkeleton kind="docx" label={isZh ? '正在加载 Word 文档…' : 'Loading Word document…'} />
        </div>
      )}
      {error && (
        <PreviewErrorState
          rawError={error}
          isZh={isZh}
          onRetry={() => retryOrReload(error, () => setRetryNonce((n) => n + 1))}
          onOpenExternal={lockPath ? () => { void openExternal(); } : undefined}
          externalError={externalError}
          retryLabel={retryLabel(error, isZh)}
        />
      )}
      {peekLines && peekLines.length > 0 && (
        <div className="sfc-docx-peek" role="status" aria-label={isZh ? '正在排版，先显示正文文字' : 'Formatting — showing text first'}>
          <div className="sfc-docx-peek__inner">
            {peekLines.map((line, i) => <p key={i}>{line}</p>)}
            <p className="sfc-docx-peek__more">{isZh ? '正在排版完整版…' : 'Formatting the full document…'}</p>
          </div>
        </div>
      )}
      {!loading && !error && notice && (
        <div className={`sfc-docx__notice sfc-docx__notice--${notice.mode}`}>
          <span className="sfc-docx__notice-badge">
            {notice.mode === 'compat' ? (isZh ? '兼容' : 'Compat') : notice.mode === 'plain' ? (isZh ? '文本' : 'Text') : (isZh ? '预览' : 'Preview')}
          </span>
          <span className="sfc-docx__notice-title">{notice.title}</span>
          {notice.detail && <span className="sfc-docx__notice-detail">{notice.detail}</span>}
          {lockPath && (
            <button
              type="button"
              className="sfc-docx__notice-action"
              onClick={() => { void openExternal(); }}
            >{isZh ? '系统应用打开' : 'Open in system app'}</button>
          )}
        </div>
      )}
      <div
        ref={containerRef}
        className="sfc-docx__scroll"
        style={{ display: error ? 'none' : undefined, visibility: loading && !error ? 'hidden' : undefined }}
      />
      {!loading && !error && !notice && !(peekLines && peekLines.length > 0) && (
        <div className="sfc-docx__zoom" role="toolbar" aria-label={isZh ? '缩放' : 'Zoom'}>
          {narrow && (
            <button type="button" className="sfc-docx__layout"
              onClick={() => { setFitWidth(true); setLayout((l) => (l === 'read' ? 'page' : 'read')); }}
              title={layout === 'read' ? (isZh ? '按 Word 原版纸宽看' : 'Original page layout') : (isZh ? '按栏宽重排, 字号不变' : 'Reflow to panel width')}>
              {layout === 'read' ? (isZh ? '原版' : 'Page') : (isZh ? '阅读' : 'Read')}
            </button>
          )}
          <button type="button" onClick={() => { setFitWidth(false); setZoom((z) => Math.max(MIN_ZOOM, z - 0.1)); }}
            title={isZh ? '缩小' : 'Zoom out'} aria-label={isZh ? '缩小' : 'Zoom out'}>−</button>
          <button type="button"
            onClick={() => { if (fitWidth && zoom < 1) { setFitWidth(false); setZoom(1); } else setFitWidth(true); }}
            title={fitWidth ? (isZh ? '实际大小 100%' : 'Actual size 100%') : (isZh ? '适合宽度' : 'Fit width')}
            style={{ minWidth: 48, fontVariantNumeric: 'tabular-nums' }}>{Math.round(zoom * 100)}%</button>
          <button type="button" onClick={() => { setFitWidth(false); setZoom((z) => Math.min(MAX_ZOOM, z + 0.1)); }}
            title={isZh ? '放大' : 'Zoom in'} aria-label={isZh ? '放大' : 'Zoom in'}>+</button>
        </div>
      )}
    </div>
  );
};

export const DocxSurfaceViewer: React.FC<Props> = ({ surface }) => {
  const { activeSession, workspacePath } = useNeoxRuntime();
  const sessionId = activeSession?.id ?? '';

  const tabs = useMemo(() => {
    const raw = (surface.metadata?.tabs as Array<{ id: string; url: string; title?: string }> | undefined);
    const cleaned = (raw ?? []).filter(t => !String(t.url ?? '').startsWith('inline-'));
    if (cleaned.length > 0) return cleaned;
    if (surface.source.type === 'file') {
      return [{ id: surface.id, url: surface.source.path, title: surface.title }];
    }
    if (surface.source.type === 'inline' && surface.source.content) {
      return [{ id: surface.id, url: `inline-${surface.id}`, title: surface.title || 'inline' }];
    }
    return [];
  }, [surface.metadata, surface.source, surface.id, surface.title]);

  const activeTabId = (surface.metadata?.activeTabId as string | undefined) ?? tabs[0]?.id;
  const activeTab = tabs.find(t => t.id === activeTabId) ?? tabs[0];

  if (!activeTab) {
    return <KindHomeView kind="docx" sessionId={sessionId} surfaceId={surface.id} workspacePath={workspacePath} />;
  }

  const isInline = activeTab.url.startsWith('inline-');
  const fakeSurface: Surface = {
    ...surface,
    id: activeTab.id,
    title: activeTab.title || activeTab.url.split(/[/\\]/).pop() || '',
    source: isInline
      ? (surface.source.type === 'inline' ? surface.source : { type: 'file', path: activeTab.url })
      : { type: 'file', path: activeTab.url },
  };

  return <SingleDocxView key={activeTab.url} surface={fakeSurface} />;
};

export default DocxSurfaceViewer;
