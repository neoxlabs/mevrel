import { describe, it, expect } from 'vitest';
import { parseSeenImages, mergeBatchSeenImagesOutput } from '../seenImagesContent';

const MARK = '__NEOX_SEEN_IMAGES__' + JSON.stringify({ images: [{ path: '/h/.neox/run/seen/a.png', label: 'logo.png' }, { path: '/h/.neox/run/seen/b.jpg' }] });

describe('parseSeenImages', () => {
  it('整条', () => {
    expect(parseSeenImages(MARK)).toEqual([{ path: '/h/.neox/run/seen/a.png', label: 'logo.png' }, { path: '/h/.neox/run/seen/b.jpg' }]);
  });
  it('contextual 信封的 content 里 (browser_run 带截图)', () => {
    const env = JSON.stringify({ type: 'contextual', status: 'success', tool: 'browser_run', summary: '浏览器', content: MARK });
    expect(parseSeenImages(env)).toHaveLength(2);
  });
  it('前面挂着提示头', () => {
    expect(parseSeenImages(`⏱️ [tool took 8.5s]\n${MARK}`)).toHaveLength(2);
  });
  it('没有标记 / 截断了: 不认', () => {
    expect(parseSeenImages('普通输出')).toBeUndefined();
    expect(parseSeenImages(MARK.slice(0, 40))).toBeUndefined();
    expect(parseSeenImages(undefined)).toBeUndefined();
  });
  it('mergeBatchSeenImagesOutput 聚合批量 readfile 的多张图片并去重', () => {
    const m1 = '__NEOX_SEEN_IMAGES__' + JSON.stringify({ images: [{ path: '/seen/1.png', label: 'red.png' }] });
    const m2 = '__NEOX_SEEN_IMAGES__' + JSON.stringify({ images: [{ path: '/seen/2.png', label: 'green.png' }] });
    const m3 = '__NEOX_SEEN_IMAGES__' + JSON.stringify({ images: [{ path: '/seen/3.png', label: 'blue.png' }, { path: '/seen/1.png', label: 'red.png' }] });
    let acc: string | undefined;
    acc = mergeBatchSeenImagesOutput(acc, m1);
    acc = mergeBatchSeenImagesOutput(acc, 'plain text output');
    acc = mergeBatchSeenImagesOutput(acc, m2);
    acc = mergeBatchSeenImagesOutput(acc, m3);
    expect(parseSeenImages(acc)).toEqual([
      { path: '/seen/1.png', label: 'red.png' },
      { path: '/seen/2.png', label: 'green.png' },
      { path: '/seen/3.png', label: 'blue.png' },
    ]);
  });
});
