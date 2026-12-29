import { useCallback, useEffect, useState } from 'react';

const BROKEN_TTL = 60_000;
const broken = new Map<string, number>();

function isBroken(src: string | null | undefined): boolean {
  if (!src) return false;
  const at = broken.get(src);
  if (at === undefined) return false;
  if (Date.now() - at > BROKEN_TTL) { broken.delete(src); return false; }
  return true;
}

/** 返回 [这张图能用吗, 挂到 <img onError> 上的回调]。src 为空时恒为 true (没图片可读, 由调用方自己画) */
export function useImageOk(src: string | null | undefined): [boolean, () => void] {
  const [ok, setOk] = useState(() => !isBroken(src));
  useEffect(() => { setOk(!isBroken(src)); }, [src]);
  const onError = useCallback(() => {
    if (src) broken.set(src, Date.now());
    setOk(false);
  }, [src]);
  return [ok, onError];
}
