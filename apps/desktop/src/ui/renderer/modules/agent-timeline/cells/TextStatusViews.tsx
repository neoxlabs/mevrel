import React from 'react';
import { useI18n } from '../../../hooks/useI18n';
import { useStreamPacer } from '../streamPacer';

/** 距底部这么近就算"在底部", 继续跟随新内容。 */
const THINKING_STICK_PX = 24;

/** 新字淡入时长 —— 跟 timeline-polish.css 的 nx-think-ink 一致 */
const THINK_FADE_MS = 240;
/** 框内上卷: 每帧走剩余距离的这个比例 (≈150ms 落定, 起步快收尾柔) */
const THINK_GLIDE_K = 0.2;
/** 用户在框里滚轮 / 拖动之后这段时间内的 scroll 事件才算「用户在翻」, 其余都是自己上卷触发的 */
const USER_SCROLL_WINDOW_MS = 700;

export const ThinkingView: React.FC<{ text: string; streaming?: boolean }> = ({ text, streaming }) => {
  const ref = React.useRef<HTMLDivElement>(null);
  const stickRef = React.useRef(true);
  const live = !!streaming;
  const shown = useStreamPacer(text.replace(/\n[ \t]*\n+/g, '\n'), live);
  /* 这一次挂载里流式过 —— 跑完到收起之间框高不变 (否则 5 行 → 完整高度那一帧先跳再收) */
  const wasLiveRef = React.useRef(live);
  if (live) wasLiveRef.current = true;

  /* 最近一小段时间里新到的字, 各自一个淡入 span; 淡完的并回前面的纯文本 */
  const segsRef = React.useRef<{ at: number; t: number }[]>([]);
  const prevLenRef = React.useRef(shown.length);
  const now = performance.now();
  if (shown.length < prevLenRef.current) segsRef.current = [];
  else if (live && shown.length > prevLenRef.current) segsRef.current.push({ at: prevLenRef.current, t: now });
  prevLenRef.current = shown.length;
  segsRef.current = segsRef.current.filter((s) => now - s.t < THINK_FADE_MS && s.at < shown.length);
  const segs = segsRef.current;

  /* 还在想的框重新挂上 (切会话回来 / 虚拟列表滚回来) 时停在最新一行, 不从第一行开始。
   * 只在挂载这一次读布局。历史思考 (streaming 为假) 照旧从头看。 */
  React.useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (live) el.scrollTop = el.scrollHeight;
    syncThinkingClip(el, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const userAtRef = React.useRef(-1e9);
  const markUser = React.useCallback(() => { userAtRef.current = performance.now(); }, []);
  const onScroll = React.useCallback(() => {
    const el = ref.current;
    if (!el) return;
    if (performance.now() - userAtRef.current < USER_SCROLL_WINDOW_MS) {
      stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= THINKING_STICK_PX;
    }
    syncThinkingClip(el, live && stickRef.current);
  }, [live]);

  /* 框内上卷: rAF 里按剩余距离的比例走, 新的一行是滑上来的, 不是跳上来的 */
  const glideRef = React.useRef<number | null>(null);
  React.useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !stickRef.current || glideRef.current !== null) return;
    if (el.scrollHeight - el.clientHeight - el.scrollTop <= 0.5) return;
    const step = () => {
      const node = ref.current;
      if (!node || !stickRef.current) { glideRef.current = null; return; }
      const target = node.scrollHeight - node.clientHeight;
      const d = target - node.scrollTop;
      if (d <= 0.5) { node.scrollTop = target; glideRef.current = null; syncThinkingClip(node, live); return; }
      node.scrollTop += Math.max(0.5, d * THINK_GLIDE_K);
      glideRef.current = requestAnimationFrame(step);
    };
    glideRef.current = requestAnimationFrame(step);
  }, [shown, live]);
  React.useEffect(() => () => { if (glideRef.current !== null) cancelAnimationFrame(glideRef.current); }, []);

  const head = segs.length ? shown.slice(0, segs[0]!.at) : shown;
  return (
    <div
      ref={ref}
      className={`atl-thinking${wasLiveRef.current ? ' is-live' : ''}`}
      onScroll={onScroll}
      onWheel={markUser}
      onPointerDown={markUser}
      onTouchStart={markUser}
    >
      {head}
      {segs.map((s, i) => (
        <span key={s.at} className="nx-think-ink">{shown.slice(s.at, segs[i + 1]?.at ?? shown.length)}</span>
      ))}
    </div>
  );
};

export function syncThinkingClip(el: HTMLElement, following = false): void {
  const overflow = el.scrollHeight - el.clientHeight;
  el.classList.toggle('is-clip-top', overflow > 1 && el.scrollTop > 1);
  el.classList.toggle('is-clip-bottom', !following && overflow > 1 && overflow - el.scrollTop > 1);
}

export const LogView: React.FC<{ level?: string; message: string }> = ({ level, message }) => {
  const { isZh } = useI18n();
  const norm = level === 'warn' ? 'warning' : (level ?? 'info');
  const lineCount = message.split(/\r?\n/).length;
  const rich = norm === 'warning' || norm === 'error' || message.length > 240 || lineCount > 3;

  const copyMessage = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    void navigator.clipboard?.writeText(message);
  };

  if (!rich) {
    return <div className={`atl-log is-${norm}`}>{message}</div>;
  }

  const label = norm === 'error'
    ? (isZh ? '错误详情' : 'Error details')
    : norm === 'warning'
      ? (isZh ? '异常详情' : 'Warning details')
      : (isZh ? '日志详情' : 'Log details');

  return (
    <div className={`atl-log-card is-${norm}`}>
      <div className="atl-log-card__head">
        <span className="atl-log-card__label">{label}</span>
        <button
          type="button"
          className="atl-log-card__copy"
          onClick={copyMessage}
          title={isZh ? '复制完整内容' : 'Copy full content'}
        >
          {isZh ? '复制' : 'Copy'}
        </button>
      </div>
      <pre className="atl-log-card__body">{message}</pre>
    </div>
  );
};
