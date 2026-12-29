import React from 'react';
import { useImageOk } from '../hooks/useImageOk';

type Props = React.ImgHTMLAttributes<HTMLImageElement> & {
  src: string;
  fallbackSrc?: string;
  /** 退回图用的 class (本图常带 is-photo 相框, 陶土图不要) */
  fallbackClassName?: string;
};

export const AssetImg: React.FC<Props> = ({ src, fallbackSrc, fallbackClassName, className, onError: _ignored, ...rest }) => {
  const [ok, onError] = useImageOk(src);
  if (!ok) return fallbackSrc ? <img {...rest} className={fallbackClassName ?? className} src={fallbackSrc} /> : null;
  return <img {...rest} className={className} src={src} onError={onError} />;
};
