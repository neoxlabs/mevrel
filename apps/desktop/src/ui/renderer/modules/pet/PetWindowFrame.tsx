/**
 * PetWindowFrame — 桌宠窗口的"外壳"(透明全屏容器 + 交互层 + 气泡 + plan)
 *
 * 渲染无关的窗口外壳, 中间放什么由 children 决定 (svg/sprite 或 3D).
 * 配合 usePetWindowController 使用 — controller 给行为, frame 给容器/气泡/plan.
 */

import React from 'react';
import { useI18n } from '../../hooks/useI18n';
import PetBubble from './PetBubble';
import PetPlanBar from './PetPlanBar';
import type { PetWindowController } from './usePetWindowController';

export interface PetWindowFrameProps {
  controller: PetWindowController;
  children: React.ReactNode;
}

/* 确认层按钮 — 桌宠窗口 96~180px, 按钮必须紧凑 */
const CONFIRM_BTN: React.CSSProperties = {
  padding: '4px 10px',
  fontSize: 11,
  lineHeight: 1.3,
  borderRadius: 6,
  border: 'none',
  cursor: 'pointer',
  color: '#fff',
};

export const PetWindowFrame: React.FC<PetWindowFrameProps> = ({ controller, children }) => {
  const { isZh } = useI18n();
  const { config, bubble, plan, handlers, draggingRef, confirmingClose } = controller;
  if (!config) return null;

  return (
    <div style={{ position: 'fixed', inset: 0, pointerEvents: 'none' }}>
      <div
        onPointerDown={handlers.onPointerDown}
        onPointerMove={handlers.onPointerMove}
        onPointerUp={handlers.onPointerUp}
        onContextMenu={handlers.onContextMenu}
        onClick={handlers.onClick}
        style={{
          position: 'absolute',
          inset: 0,
          pointerEvents: 'auto',
          cursor: draggingRef.current ? 'grabbing' : 'grab',
          touchAction: 'none',
          userSelect: 'none',
          WebkitUserSelect: 'none',
        }}
        title={isZh ? '拖我到桌面任何角落 (右键关闭, 单击摸头)' : 'Drag me anywhere (right-click to dismiss, click to pet)'}
      >
        {children}

        {config.speechBubble && (
          <PetBubble text={bubble?.text ?? null} kind={bubble?.kind ?? 'speech'} />
        )}
        {config.showPlanProgress && plan && (
          <PetPlanBar done={plan.done} total={plan.total} />
        )}
      </div>

      {/* 关闭确认 — 桌宠窗口没挂 ConfirmDialogHost, confirmAsync 会永远 pending,
          所以就地做一层, 不用系统原生框 */}
      {confirmingClose && (
        <div
          style={{
            position: 'absolute', inset: 0, pointerEvents: 'auto',
            display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 6,
            background: 'rgba(20, 20, 24, 0.9)', backdropFilter: 'blur(6px)',
            borderRadius: 12, userSelect: 'none',
          }}
        >
          <div style={{ fontSize: 12, color: '#fff' }}>{isZh ? '关闭桌宠?' : 'Close pet?'}</div>
          <div style={{ display: 'flex', gap: 6 }}>
            <button type="button" onClick={handlers.onCancelClose} style={{ ...CONFIRM_BTN, background: 'rgba(255,255,255,0.16)' }}>
              {isZh ? '取消' : 'Cancel'}
            </button>
            <button type="button" onClick={handlers.onConfirmClose} style={{ ...CONFIRM_BTN, background: 'rgba(200, 60, 60, 0.95)' }}>
              {isZh ? '关闭' : 'Close'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

/** 居中放置渲染物的小工具 (svg/sprite/3D 都居中) */
export const PetCenter: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div style={{ position: 'absolute', left: '50%', top: '50%', transform: 'translate(-50%, -50%)', pointerEvents: 'none' }}>
    {children}
  </div>
);

export default PetWindowFrame;
