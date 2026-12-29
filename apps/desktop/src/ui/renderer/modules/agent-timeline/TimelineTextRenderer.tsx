import React, { memo, useMemo, useRef } from 'react';
import Markdown from '../../components/Markdown';
import { fenceBareJson } from './fenceBareJson';
import { useStreamPacer } from './streamPacer';
import { stabilizeStreamingTail } from './streamTail';

interface Props {
  content: string;
  streaming?: boolean;
  className?: string;
  instant?: boolean;
}

const TimelineTextRenderer: React.FC<Props> = ({ content, streaming = false, className, instant = false }) => {
  const full = content || '';
  const normalized = useStreamPacer(full, streaming, instant);
  /* 11-27 关掉逐字淡入 (rehypeStreamFade): 每个词一个 span + 180ms 半透明, 贴底一跟就拖残影,
   * 长回答 DOM 也重。字直接出来。 */
  const everStreamedRef = useRef(streaming);
  if (streaming) everStreamedRef.current = true;
  /* 流式中最后那截半句 markdown 先稳住 (列表号 / 表头 / 围栏开头没写完不显示, 没闭合的 ** ` 临时补上), 见 streamTail.ts */
  const shown = streaming ? stabilizeStreamingTail(normalized) : normalized;
  const body = useMemo(() => (
    <Markdown content={fenceBareJson(shown, streaming)} className={className ?? 'atl-msg__md'} incremental />
  ), [className, shown, streaming]);

  return (
    <div
      className={`atl-text-renderer${streaming ? ' is-streaming' : ' is-final'}${everStreamedRef.current ? ' was-streamed' : ''}`}
      data-streaming={streaming ? 'true' : 'false'}
    >
      {body}
    </div>
  );
};

export default memo(TimelineTextRenderer);
