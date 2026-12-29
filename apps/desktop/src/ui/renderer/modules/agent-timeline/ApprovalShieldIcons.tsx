import React from 'react';
import type { ApprovalMode } from './approvalModeStore';

/**
 * 光学线宽补偿（对齐 shellIcons.tsx，在 15–20px 小尺寸下保持同等 crisp 视觉线重）
 */
function shieldStrokeWidth(size: number): number {
  const raw = 1.72 * (18 / Math.max(12, size));
  return Math.min(2.15, Math.max(1.5, +raw.toFixed(2)));
}

/**
 * Mevrel 手绘极简审批盾牌图标族（24×24 光学网格 · 零底框 · 主墨色精绘外廓 + 克制局部语义点缀）：
 *   · auto      (危险操作才问): 弧冠极简墨盾 + 翡翠绿精雕守护对勾
 *   · manual    (每步都问):     弧冠极简墨盾 + 钴蓝精雕微型锁芯
 *   · dangerous (都不问):       弧冠极简墨盾 + 珊瑚红犀利闪电
 *
 * 严格遵循 AGENTS.md Icon 规范：无背景方块、无杂乱色块填充，纯线构形 + 局部点睛色。
 */
export const ApprovalShieldIcon: React.FC<{
  mode: ApprovalMode;
  size?: number;
  className?: string;
}> = ({ mode, size = 18, className }) => {
  const sw = shieldStrokeWidth(size);
  /* 精调三次贝塞尔盾廓：柔拱顶冠 + 利落肩角 + 优雅收锋底弧，视觉中心精准落在 (12, 11.7) */
  const shieldPath =
    'M12 2.75C9.72 4.18 7.08 5.12 4.55 5.42a.35.35 0 0 0-.3.35v5.15c0 4.92 3.28 8.7 7.45 10.26.19.07.41.07.6 0 4.17-1.56 7.45-5.34 7.45-10.26V5.77a.35.35 0 0 0-.3-.35c-2.53-.3-5.17-1.24-7.45-2.67Z';

  if (mode === 'manual') {
    /* 每步都问：主墨色弧冠盾 + 钴蓝精雕锁扣与锁眼 */
    const lockSw = +(sw * 0.92).toFixed(2);
    return (
      <svg
        className={className}
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
      >
        <path
          d={shieldPath}
          stroke="var(--nx-ico-ink, currentColor)"
          strokeWidth={sw}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M9.85 10.75V9.35a2.15 2.15 0 0 1 4.3 0v1.4"
          stroke="var(--nx-ico-manual, #2563eb)"
          strokeWidth={lockSw}
          strokeLinecap="round"
        />
        <rect
          x="8.5"
          y="10.75"
          width="7"
          height="5"
          rx="1.45"
          stroke="var(--nx-ico-manual, #2563eb)"
          strokeWidth={lockSw}
          strokeLinejoin="round"
        />
        <path
          d="M12 12.65v1.3"
          stroke="var(--nx-ico-manual, #2563eb)"
          strokeWidth={+(lockSw + 0.1).toFixed(2)}
          strokeLinecap="round"
        />
      </svg>
    );
  }

  if (mode === 'dangerous') {
    /* 都不问：主墨色弧冠盾 + 珊瑚红锐利闪电（纯几何切削，无糊边） */
    return (
      <svg
        className={className}
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
      >
        <path
          d={shieldPath}
          stroke="var(--nx-ico-ink, currentColor)"
          strokeWidth={sw}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M13.05 6.85 8.55 12.55h3.2l-.8 4.65 4.5-5.7h-3.2l.8-4.65Z"
          fill="var(--nx-ico-danger, #dc2626)"
          stroke="var(--nx-ico-danger, #dc2626)"
          strokeWidth="0.65"
          strokeLinejoin="round"
        />
      </svg>
    );
  }

  /* 危险操作才问 (auto)：主墨色弧冠盾 + 翡翠绿精雕对勾 */
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <path
        d={shieldPath}
        stroke="var(--nx-ico-ink, currentColor)"
        strokeWidth={sw}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="m8.65 11.9 2.25 2.25 4.65-4.8"
        stroke="var(--nx-ico-auto, #0d9468)"
        strokeWidth={+(sw + 0.15).toFixed(2)}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
};
