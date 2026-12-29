import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';

/** 跟 clay-studio.css 的 .nx-collapse 过渡时长保持一致 */
const DURATION_MS = 240;

export const SmoothCollapse: React.FC<{
  open: boolean;
  className?: string;
  children: React.ReactNode;
}> = ({ open, className, children }) => {
  const [mounted, setMounted] = useState(open);
  const [shown, setShown] = useState(open);
  const first = useRef(true);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (first.current) { first.current = false; return; }
    window.dispatchEvent(new CustomEvent('neox:timeline-layout-transition', { detail: { source: 'smooth-collapse', durationMs: DURATION_MS + 40 } }));
    if (open) { setMounted(true); return; }
    setShown(false);
    const t = window.setTimeout(() => setMounted(false), DURATION_MS + 20);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  /* 刚以 0fr 挂上 (或收起途中又点开): 强制算一次样式, 让 0fr 成为过渡起点, 再同步切 1fr —— 绘制前完成, 不丢帧 */
  useLayoutEffect(() => {
    if (!open || !mounted || shown) return;
    void ref.current?.offsetHeight;
    setShown(true);
  }, [open, mounted, shown]);

  if (!mounted) return null;
  return (
    <div ref={ref} className={`nx-collapse${shown ? ' is-open' : ''}${className ? ` ${className}` : ''}`}>
      <div className="nx-collapse__inner">{children}</div>
    </div>
  );
};

export default SmoothCollapse;
