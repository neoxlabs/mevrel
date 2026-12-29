import { useRef } from 'react';
import { measureElement, type DOMElement } from '../../../vendor/ink/src/index.js';

export interface HeightLock {
  /** 挂到被锁的那个 Box 上 */
  ref: React.MutableRefObject<DOMElement | null>;
  /** 直接摊进 Box props: {...lock.props} */
  props: { minHeight?: number };
  /** 当前锁定高度 (0 = 未锁), 调试/测试用 */
  locked: number;
}

/**
 * @param active   是否处于锁定期 (通常 = isRunning)。false 时立即释放。
 * @param maxHeight 锁定高度上限, 防止某块把整个 live region 顶穿屏幕。
 */
export function useHeightLock(active: boolean, maxHeight = Number.POSITIVE_INFINITY): HeightLock {
  const ref = useRef<DOMElement | null>(null);
  const hwmRef = useRef(0);

  if (active) {
    const measured = ref.current ? measureElement(ref.current).height : 0;
    if (measured > hwmRef.current) {
      hwmRef.current = measured;
    }
    if (hwmRef.current > maxHeight) {
      hwmRef.current = maxHeight; // 终端变矮 (resize) 时跟着收
    }
  } else if (hwmRef.current !== 0) {
    hwmRef.current = 0;
  }

  const locked = hwmRef.current;
  return {
    ref,
    props: locked > 0 ? { minHeight: locked } : {},
    locked,
  };
}
