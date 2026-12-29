import React from 'react';

export type NotificationIconSeverity = 'info' | 'success' | 'warn' | 'critical';

function notifStrokeWidth(size: number): number {
  const raw = 1.72 * (18 / Math.max(12, size));
  return Math.min(2.1, Math.max(1.5, +raw.toFixed(2)));
}

/**
 * 通知中心手绘极简状态图标（24×24 光学网格 · 零背景方块 · 主墨色精绘外框 + 克制局部语义点缀）：
 *   · success  — 断环墨圈 + 翡翠绿凌空对勾（Swiss / Linear 精绘风）
 *   · critical — 几何正八角墨框 + 珊瑚红惊叹号
 *   · warn     — 柔润圆角三角墨框 + 琥珀色惊叹号
 *   · info     — 精准墨圆 + 钴蓝信息标
 *
 * 严格遵循 AGENTS.md Icon 规范：无背景方块、无色块底框。
 */
export const NotificationStatusIcon: React.FC<{
  severity: NotificationIconSeverity;
  size?: number;
}> = ({ severity, size = 18 }) => {
  const sw = notifStrokeWidth(size);

  if (severity === 'success') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          d="M20.25 11.2V12a8.25 8.25 0 1 1-4.9-7.54"
          stroke="var(--nx-ico-ink, currentColor)"
          strokeWidth={sw}
          strokeLinecap="round"
        />
        <path
          d="m9.15 11.8 2.55 2.55 8.15-8.15"
          stroke="var(--nx-ico-auto, #0d9468)"
          strokeWidth={+(sw + 0.18).toFixed(2)}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }

  if (severity === 'critical') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          d="M8.5 3.35h7l5.15 5.15v7l-5.15 5.15h-7L3.35 15.5v-7L8.5 3.35Z"
          stroke="var(--nx-ico-ink, currentColor)"
          strokeWidth={sw}
          strokeLinejoin="round"
        />
        <path
          d="M12 7.85v5.05"
          stroke="var(--nx-ico-danger, #dc2626)"
          strokeWidth={+(sw + 0.22).toFixed(2)}
          strokeLinecap="round"
        />
        <circle cx="12" cy="16.1" r="1.05" fill="var(--nx-ico-danger, #dc2626)" />
      </svg>
    );
  }

  if (severity === 'warn') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          d="M10.52 4.25a1.7 1.7 0 0 1 2.96 0l7.05 12.5a1.7 1.7 0 0 1-1.48 2.55H4.95a1.7 1.7 0 0 1-1.48-2.55l7.05-12.5Z"
          stroke="var(--nx-ico-ink, currentColor)"
          strokeWidth={sw}
          strokeLinejoin="round"
        />
        <path
          d="M12 9.5v4.15"
          stroke="var(--nx-ico-warn, #d97706)"
          strokeWidth={+(sw + 0.2).toFixed(2)}
          strokeLinecap="round"
        />
        <circle cx="12" cy="16.35" r="0.98" fill="var(--nx-ico-warn, #d97706)" />
      </svg>
    );
  }

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle
        cx="12"
        cy="12"
        r="8.35"
        stroke="var(--nx-ico-ink, currentColor)"
        strokeWidth={sw}
      />
      <path
        d="M12 11.15v4.85"
        stroke="var(--nx-ico-manual, #2563eb)"
        strokeWidth={+(sw + 0.2).toFixed(2)}
        strokeLinecap="round"
      />
      <circle cx="12" cy="8.15" r="1.05" fill="var(--nx-ico-manual, #2563eb)" />
    </svg>
  );
};
