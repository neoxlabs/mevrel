/** 「打开网页」回执读 webFetchResult (12-12 体验测试 16c: 抓成功的页面显示「0 B」且点不开) */
import { describe, it, expect } from 'vitest';
import { mapTimelineEntries } from '../mapTimeline';

const fetchEntry = (args: Record<string, unknown>, metadata: Record<string, unknown>) => ({
  id: `f-${Math.random()}`,
  type: 'tool_result',
  title: '🔧 web_fetch',
  detail: '',
  timestamp: 10,
  pending: false,
  toolName: 'web_fetch',
  toolCallId: 'c1',
  toolArgs: args,
  success: true,
  webFetchStatus: 'done',
  /* 流式结果落在这里, output 是空的 (useStreamHandler) */
  webFetchResult: JSON.stringify({ type: 'contextual', status: 'success', tool: 'web_fetch', summary: 's', content: 'c', metadata }),
});

function webContent(entry: object) {
  const items = mapTimelineEntries([{ id: 'u', type: 'user_message', detail: '查', timestamp: 1 }, entry] as never, '/w') as Array<{ kind: string; content?: any }>;
  return items.find((i) => i.content?.type === 'web')?.content;
}

describe('web_fetch 回执', () => {
  it('单个网址: 字节数和标题从 webFetchResult 读出来, 不是 0 B', () => {
    const c = webContent(fetchEntry(
      { url: 'https://www.askci.com/a.shtml' },
      { url: 'https://www.askci.com/a.shtml', hostname: 'www.askci.com', page_title: '厂商零售销量排行榜', content_chars: 7291, fetched_bytes: 56763 },
    ));
    expect(c.bytes).toBe(56763);
    expect(c.results?.[0]?.title).toBe('厂商零售销量排行榜');
  });

  it('并发抓多个网址: 报抓到几个网页, 列出那几个网址, 不报 0 B', () => {
    const c = webContent(fetchEntry(
      { urls: ['https://www.cada.cn/x.html', 'https://d1ev.com/y'] },
      { batch: true, batch_urls: ['https://www.cada.cn/x.html', 'https://d1ev.com/y'], batch_ok: 2, batch_failed: 0 },
    ));
    expect(c.bytes).toBeUndefined();
    expect(c.total).toBe(2);
    expect(c.url).toBe('https://www.cada.cn/x.html');
    expect(c.results.map((r: { title: string }) => r.title)).toEqual(['www.cada.cn', 'd1ev.com']);
  });
});
