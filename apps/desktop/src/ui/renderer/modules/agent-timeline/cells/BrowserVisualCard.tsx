/**
 * BrowserVisualCard — Codex-style large-viewport inline browser card for Neox's chat timeline.
 *
 *   · Live (`content.live`): passive long-poll against `externalChromeView({ since })`
 *     (no `viewport` argument, so it never resizes headless Chrome or restarts an active
 *     right-pane screencast). Decodes JPEG before drawing to canvas for zero flicker.
 *   · Completed (`!content.live`): renders the zero-token persisted final viewport snapshot
 *     inside a crisp 16:10 hairline-bordered frame with Lightbox zoom and right-pane handoff.
 *   · Fallback: when no screenshot is available on a historical card, omits the empty stage
 *     and auto-opens the compact step drawer.
 */
import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { StepContent } from '../types';
import { useI18n } from '../../../hooks/useI18n';
import { localFileUrl } from '../computerTimelineCard';
import { formatComputerDuration } from '../computerRunSummary';
import { BrowserBrandIcon, browserLabel, type BrowserBrand } from '../../surface/viewers/BrowserBrandIcon';
import { BrowserLiveOverlay, type BrowserVisualEventPayload } from '../../surface/viewers/BrowserLiveOverlay';
import { Lightbox } from './attachments';
import './browser-visual-card.css';

export type BrowserVisualContent = Extract<StepContent, { type: 'browser' }>;

interface LiveFrame {
  url?: string;
  title?: string;
  image?: string;
  width?: number;
  height?: number;
  seq?: number;
}

const ChromeMulticolorIcon: React.FC<{ size?: number }> = ({ size = 28 }) => {
  const uid = useId().replace(/:/g, '');
  const clipId = `nx-chrome-${uid}`;
  const wedge = 'M 24 24 L 24 13.5 L 43.33 13.5 A 22 22 0 0 1 23.43 45.99 L 33.09 29.25 Z';
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 48 48"
      fill="none"
      aria-hidden="true"
      className="nx-bvc__chrome-svg"
    >
      <defs>
        <clipPath id={clipId}>
          <circle cx="24" cy="24" r="22" />
        </clipPath>
      </defs>
      <g clipPath={`url(#${clipId})`}>
        <circle cx="24" cy="24" r="22" fill="#EA4335" />
        <path d={wedge} fill="#FBBC05" />
        <path d={wedge} fill="#34A853" transform="rotate(120 24 24)" />
        <path d={wedge} fill="#EA4335" transform="rotate(240 24 24)" />
      </g>
      <circle cx="24" cy="24" r="10.4" fill="#FFFFFF" />
      <circle cx="24" cy="24" r="8.2" fill="#4285F4" />
    </svg>
  );
};

function hostFromUrl(url: string | undefined): string {
  if (!url || url === 'about:blank') return '';
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

function drawCoverTop(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  cssW: number,
  cssH: number,
  frameW: number,
  frameH: number,
  dpr: number,
): void {
  const targetW = Math.max(1, Math.round(cssW * dpr));
  const targetH = Math.max(1, Math.round(cssH * dpr));
  const canvas = ctx.canvas;
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }
  const fw = frameW || img.naturalWidth || cssW;
  const fh = frameH || img.naturalHeight || cssH;
  const scale = Math.max(targetW / fw, targetH / fh);
  const drawW = fw * scale;
  const drawH = fh * scale;
  const dx = (targetW - drawW) / 2;
  ctx.clearRect(0, 0, targetW, targetH);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, dx, 0, drawW, drawH);
}

export const BrowserVisualCard: React.FC<{
  content: BrowserVisualContent;
  stepTitle?: string;
}> = ({ content, stepTitle }) => {
  const { isZh } = useI18n();
  const isLive = !!content.live;
  const brand: BrowserBrand = content.brand ?? 'chrome';
  const brandName = browserLabel(brand);

  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const seqRef = useRef(0);
  const lastImgRef = useRef('');
  const lastFrameRef = useRef<LiveFrame | null>(null);

  const [hasLiveFrame, setHasLiveFrame] = useState(false);
  const [liveMeta, setLiveMeta] = useState<{ title?: string; url?: string }>({});
  const [liveStepMap, setLiveStepMap] = useState<Record<number, { status: 'running' | 'ok' | 'error'; ms?: number }>>({});
  const [imgBroken, setImgBroken] = useState(false);
  const [lightboxOpen, setLightboxOpen] = useState(false);

  useEffect(() => {
    if (!isLive) {
      setLiveStepMap({});
      return;
    }
    const api = (window as any).neox;
    if (typeof api?.onBrowserVisual !== 'function') return;
    return api.onBrowserVisual((ev: BrowserVisualEventPayload) => {
      if (ev?.kind === 'step' && typeof ev.stepIndex === 'number' && ev.stepStatus) {
        const idx = ev.stepIndex;
        const st = ev.stepStatus;
        const ms = ev.durationMs;
        setLiveStepMap((prev) => ({ ...prev, [idx]: { status: st, ms } }));
      }
    });
  }, [isLive]);

  const hasStaticShot = !isLive && !!content.screenshot && !imgBroken;
  const showStage = isLive || hasStaticShot;
  const failed = content.ok === false || content.steps.some((s) => s.ok === false);

  /* 展开策略: 有画面的卡片默认收起步骤清单 (失败时自动展开便于诊断); 历史无图卡默认展开步骤。 */
  const [stepsOpen, setStepsOpen] = useState<boolean>(() => failed || (!isLive && !content.screenshot));
  useEffect(() => {
    setImgBroken(false);
  }, [content.screenshot]);
  useEffect(() => {
    if (failed) setStepsOpen(true);
    else if (!isLive && !content.screenshot) setStepsOpen(true);
  }, [failed, isLive, content.screenshot]);

  const paintFrame = useCallback(async (f: LiveFrame) => {
    const cv = canvasRef.current;
    const st = stageRef.current;
    if (!cv || !st || !f.image || f.image === lastImgRef.current) return;
    lastImgRef.current = f.image;
    const im = new Image();
    im.src = f.image;
    try {
      await im.decode();
    } catch {
      return;
    }
    if (lastImgRef.current !== f.image) return;
    const rect = st.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    drawCoverTop(ctx, im, rect.width, rect.height, f.width ?? 0, f.height ?? 0, window.devicePixelRatio || 1);
    setHasLiveFrame(true);
  }, []);

  /* 被动推流: 不传 viewport 参数, 避免改变无头 Chrome 尺寸或打断右栏正在进行的 screencast。 */
  useEffect(() => {
    if (!isLive) {
      seqRef.current = 0;
      lastImgRef.current = '';
      lastFrameRef.current = null;
      setHasLiveFrame(false);
      return;
    }
    const api = (window as any).neox;
    if (typeof api?.externalChromeView !== 'function') return;
    let stopped = false;
    let timer = 0;

    const loop = async () => {
      if (stopped) return;
      if (document.hidden) {
        timer = window.setTimeout(loop, 600);
        return;
      }
      const t0 = performance.now();
      try {
        const res = await api.externalChromeView({ since: seqRef.current || undefined });
        const f: LiveFrame | null = res && 'frame' in res ? (res.frame ?? null) : null;
        if (!stopped && f) {
          lastFrameRef.current = f;
          if (typeof f.seq === 'number' && f.seq > 0) seqRef.current = f.seq;
          setLiveMeta((prev) => (
            prev.title === f.title && prev.url === f.url
              ? prev
              : { title: f.title || undefined, url: f.url || undefined }
          ));
          if (f.image) void paintFrame(f);
        }
      } catch {
        /* 下一轮重试 */
      }
      if (stopped) return;
      const fast = performance.now() - t0 < 40 && !seqRef.current;
      timer = window.setTimeout(loop, fast ? 450 : 60);
    };

    void loop();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [isLive, paintFrame]);

  /* 容器尺寸变化时重绘最近一帧, 防止拉伸模糊 */
  useEffect(() => {
    if (!isLive) return;
    const st = stageRef.current;
    if (!st || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      const f = lastFrameRef.current;
      if (f?.image) {
        lastImgRef.current = '';
        void paintFrame(f);
      }
    });
    ro.observe(st);
    return () => ro.disconnect();
  }, [isLive, paintFrame]);

  const activeUrl = (isLive && liveMeta.url && liveMeta.url !== 'about:blank' ? liveMeta.url : content.url) || '';
  const activeHost = hostFromUrl(activeUrl) || content.site || '';
  const displayTitle = useMemo(() => {
    const liveT = isLive ? liveMeta.title?.trim() : '';
    if (liveT) return liveT;
    if (content.title?.trim()) return content.title.trim();
    if (stepTitle?.trim()) return stepTitle.trim();
    if (activeHost) return activeHost;
    return isZh ? '浏览器操作' : 'Browser action';
  }, [isLive, liveMeta.title, content.title, stepTitle, activeHost, isZh]);

  const shotSrc = useMemo(
    () => (content.screenshot ? localFileUrl(content.screenshot) : ''),
    [content.screenshot],
  );

  const openSideBrowser = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    window.dispatchEvent(new CustomEvent('neox:open-surface', {
      detail: {
        kind: 'web',
        source: { type: 'url', url: activeUrl || 'about:blank' },
        title: activeHost || brandName,
        byUser: true,
      },
    }));
  }, [activeUrl, activeHost, brandName]);

  const hasSignals = !!(content.signals?.consoleErrors || content.signals?.failedRequests || content.signals?.apiCalls);
  const failedIdx = content.steps.findIndex((s) => s.ok === false);

  return (
    <div className={`nx-bvc${isLive ? ' is-live' : ''}${failed ? ' is-failed' : ''}`}>
      <div className="nx-bvc__head">
        <span className="nx-bvc__icon" aria-hidden="true">
          {brand === 'chrome'
            ? <ChromeMulticolorIcon size={28} />
            : <BrowserBrandIcon brand={brand} size={26} />}
        </span>

        <div className="nx-bvc__meta">
          <div className="nx-bvc__title" title={displayTitle}>{displayTitle}</div>
          <div className="nx-bvc__sub">
            {isLive ? (
              <>
                <span className="nx-bvc__pulse" aria-hidden="true" />
                <span>{isZh ? `正在使用 ${brandName}` : `Using ${brandName}`}</span>
              </>
            ) : (
              <span>{isZh ? `已使用 ${brandName}` : `Using ${brandName}`}</span>
            )}
            {activeHost && (
              <>
                <span className="nx-bvc__sep">·</span>
                <span className="nx-bvc__host" title={activeUrl || activeHost}>{activeHost}</span>
              </>
            )}
            {!isLive && typeof content.totalMs === 'number' && content.totalMs > 0 && (
              <>
                <span className="nx-bvc__sep">·</span>
                <span className="nx-bvc__dur">{formatComputerDuration(content.totalMs, isZh)}</span>
              </>
            )}
            {!isLive && failed && (
              <span className="nx-bvc__err-badge">
                {failedIdx >= 0
                  ? (isZh ? `第 ${failedIdx + 1} 步失败` : `Step ${failedIdx + 1} failed`)
                  : (isZh ? '失败' : 'Failed')}
              </span>
            )}
          </div>
        </div>

        <div className="nx-bvc__acts">
          <button
            type="button"
            className="nx-bvc__icon-btn"
            onClick={openSideBrowser}
            title={isZh ? '在右侧浏览器中打开' : 'Open in side browser'}
            aria-label={isZh ? '在右侧浏览器中打开' : 'Open in side browser'}
          >
            <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M9.5 3H13v3.5M13 3 7.5 8.5M11.5 9.2v2.3a1.5 1.5 0 0 1-1.5 1.5H4.5A1.5 1.5 0 0 1 3 11.5V6A1.5 1.5 0 0 1 4.5 4.5h2.3" />
            </svg>
          </button>
          {content.steps.length > 0 && (
            <button
              type="button"
              className={`nx-bvc__steps-btn${stepsOpen ? ' is-open' : ''}`}
              aria-expanded={stepsOpen}
              onClick={(e) => { e.stopPropagation(); setStepsOpen((v) => !v); }}
              title={stepsOpen ? (isZh ? '收起步骤' : 'Hide steps') : (isZh ? '查看步骤' : 'Show steps')}
            >
              <span>{isZh ? `${content.steps.length} 步` : `${content.steps.length}`}</span>
              <svg className="nx-bvc__chev" viewBox="0 0 12 12" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M3 4.5 6 7.5l3-3" />
              </svg>
            </button>
          )}
        </div>
      </div>

      {showStage && (
        isLive ? (
          <div
            ref={stageRef}
            className={`nx-bvc__stage is-live${hasLiveFrame ? ' has-frame' : ''}`}
            onClick={openSideBrowser}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') openSideBrowser(e as unknown as React.MouseEvent); }}
            title={isZh ? '点击在右侧浏览器中接管' : 'Click to open in side browser'}
          >
            {!hasLiveFrame && (
              <div className="nx-bvc__skeleton" aria-hidden="true">
                <div className="nx-bvc__skel-bar" />
                <div className="nx-bvc__skel-grid">
                  <span /><span /><span />
                </div>
              </div>
            )}
            <canvas ref={canvasRef} className="nx-bvc__canvas" />
            <BrowserLiveOverlay
              stageRef={stageRef}
              frameWidth={lastFrameRef.current?.width ?? 1280}
              frameHeight={lastFrameRef.current?.height ?? 800}
              mode="cover-top"
              compact
              zh={isZh}
            />
            <span className="nx-bvc__live-pill">
              <i aria-hidden="true" />
              {isZh ? '实时' : 'LIVE'}
            </span>
          </div>
        ) : (
          <button
            type="button"
            className="nx-bvc__stage is-shot"
            onClick={(e) => { e.stopPropagation(); setLightboxOpen(true); }}
            title={isZh ? '点击放大查看' : 'Click to zoom'}
            aria-label={isZh ? '放大查看浏览器截图' : 'Zoom browser screenshot'}
          >
            <img
              className="nx-bvc__img"
              src={shotSrc}
              alt={displayTitle}
              loading="lazy"
              draggable={false}
              onError={() => setImgBroken(true)}
            />
            <span className="nx-bvc__zoom-pill" aria-hidden="true">
              <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="7" cy="7" r="4.2" />
                <path d="m10.2 10.2 3 3M7 5.2v3.6M5.2 7h3.6" />
              </svg>
              <span>{isZh ? '放大' : 'Zoom'}</span>
            </span>
          </button>
        )
      )}

      {stepsOpen && content.steps.length > 0 && (
        <div className="nx-bvc__drawer">
          <ol className="nx-bvc__steps">
            {content.steps.map((s, i) => {
              const liveSt = isLive ? liveStepMap[i] : undefined;
              const isErr = s.ok === false || liveSt?.status === 'error';
              const isDone = !isErr && (!isLive || liveSt?.status === 'ok');
              const isRunning = isLive && liveSt?.status === 'running';
              const shownMs = typeof s.ms === 'number' && s.ms > 0 ? s.ms : liveSt?.ms;
              return (
              <li key={i} className={isErr ? 'is-failed' : (isRunning ? 'is-running' : (!isDone ? 'is-pending' : undefined))}>
                <span className="nx-bvc__step-mark" aria-hidden="true">
                  {isErr ? (
                    <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
                      <circle cx="8" cy="8" r="5.5" />
                      <path d="M8 5.2v3.3M8 10.8v.1" />
                    </svg>
                  ) : !isDone ? (
                    <span className="nx-bvc__step-dot" />
                  ) : (
                    <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                      <path d="m3.5 8.5 3 3 6-7" />
                    </svg>
                  )}
                </span>
                <span className="nx-bvc__step-text" title={s.text}>
                  {s.text.replace(/((?:file:\/\/)?(?:\/[A-Za-z0-9._-]+){2,}\/([^/\s"'」』)]+))/g, '$2')}
                </span>
                {typeof shownMs === 'number' && shownMs > 0 && (
                  <span className="nx-bvc__step-ms">{formatComputerDuration(shownMs, isZh)}</span>
                )}
                {s.note && <span className="nx-bvc__step-note">{s.note}</span>}
                {s.error && <span className="nx-bvc__step-err" title={s.error}>{s.error}</span>}
              </li>
              );
            })}
          </ol>
          {hasSignals && (
            <div className="nx-bvc__signals">
              {[
                content.signals?.consoleErrors
                  ? <span key="c">{isZh ? '控制台 ' : 'Console '}<b className="is-err">{isZh ? `${content.signals.consoleErrors} 个报错` : `${content.signals.consoleErrors} errors`}</b></span>
                  : null,
                content.signals?.failedRequests
                  ? <span key="f">{isZh ? '请求 ' : 'Requests '}<b className="is-err">{isZh ? `${content.signals.failedRequests} 个失败` : `${content.signals.failedRequests} failed`}</b></span>
                  : null,
                content.signals?.apiCalls
                  ? <span key="a">{isZh ? `${content.signals.apiCalls} 个接口` : `${content.signals.apiCalls} API calls`}</span>
                  : null,
              ].filter(Boolean).reduce<React.ReactNode[]>((acc, node, idx) => (idx ? [...acc, ' · ', node] : [node]), [])}
            </div>
          )}
        </div>
      )}

      {lightboxOpen && hasStaticShot && (
        <Lightbox src={shotSrc} name={displayTitle} onClose={() => setLightboxOpen(false)} />
      )}
    </div>
  );
};

export default BrowserVisualCard;
