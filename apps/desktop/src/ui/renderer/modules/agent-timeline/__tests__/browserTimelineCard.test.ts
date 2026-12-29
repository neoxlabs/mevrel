import { describe, it, expect } from 'vitest';
import {
  browserToolTitle, browserCardContent, browserLiveCardContent, browserContentForEntry,
  describeBrowserStep, shortBrowserError, isBrowserRunTool,
} from '../browserTimelineCard';

const STEPS = [
  { action: 'navigate', args: { url: 'https://github.com/anthropics/claude-code/issues' } },
  { action: 'click', args: { text: '新建 issue' } },
  { action: 'type', args: { selector: '#title', text: '崩溃报告' } },
];

describe('标题', () => {
  it('头一段说清是哪个站 —— 折叠头只取 " · " 之前那段', () => {
    const t = browserToolTitle('browser_run', { steps: STEPS }, true)!;
    expect(t.split(' · ')[0]).toBe('操作 github.com/anthropics/claude-code/issues');
    expect(t).toContain('点击「新建 issue」');
  });

  it('没有 navigate (在当前页继续点) 时给通用说法, 不留空', () => {
    const t = browserToolTitle('browser_run', { steps: [{ action: 'click', args: { text: '下一页' } }] }, true)!;
    expect(t.startsWith('操作网页')).toBe(true);
  });

  it('步骤多时收口, 标题不是文档', () => {
    const many = Array.from({ length: 9 }, () => ({ action: 'click', args: { text: 'x' } }));
    expect(browserToolTitle('browser_run', { steps: many }, true)).toContain('(9 步)');
  });

  it('browser_replay 说清复跑的是哪一份; 不给名字就是"列出来"', () => {
    expect(browserToolTitle('browser_replay', { name: 'daily' }, true)).toBe('复跑录好的操作「daily」');
    expect(browserToolTitle('browser_replay', {}, true)).toBe('列出录好的操作');
  });

  it('别的工具返回 undefined —— 调用方要能继续走自己的分支', () => {
    expect(browserToolTitle('execute_shell', {}, true)).toBeUndefined();
    expect(isBrowserRunTool('execute_shell')).toBe(false);
  });
});

describe('单步文案', () => {
  it('**eval 要把代码露出来** —— 这一步是卡上最该被看见的', () => {
    expect(describeBrowserStep({ action: 'eval', args: { expression: 'document.cookie' } }, true))
      .toContain('document.cookie');
  });

  it('输入类分清"填什么"和"填到哪"', () => {
    expect(describeBrowserStep({ action: 'type', args: { selector: '#title', text: '崩溃报告' } }, true))
      .toBe('输入到「#title」「崩溃报告」');
  });

  it('网址只留域名 + 短路径, 不摊完整 URL', () => {
    expect(describeBrowserStep({ action: 'navigate', args: { url: 'https://a.com/b?q=1&x=2' } }, true))
      .toBe('打开 a.com/b');
  });

  it('英文界面走英文动词', () => {
    expect(describeBrowserStep({ action: 'click', args: { text: 'Submit' } }, false)).toBe('Click "Submit"');
  });
});

describe('结果卡', () => {
  const md = (browser: Record<string, unknown>) => ({ browser });

  it('判据是 metadata.browser 而不是工具名 —— 模型多数经 call_tool 调', () => {
    expect(browserCardContent({}, true)).toBeUndefined();
    expect(browserCardContent(md({ kind: 'run', steps: STEPS.map((s) => ({ ...s, ok: true, ms: 12 })) }), true)?.type)
      .toBe('browser');
  });

  it('自愈过的步骤标出来 —— "页面结构变了"这件事本身值钱', () => {
    const c = browserCardContent(md({
      kind: 'run',
      steps: [{ action: 'click', args: { text: '登录' }, ok: true, ms: 30, healed: '原定位失效, 改用…' }],
    }), true) as any;
    expect(c.steps[0].note).toBe('定位失效, 已自愈');
  });

  it('录下来了就在卡上说一句', () => {
    const c = browserCardContent(md({ kind: 'run', steps: [{ action: 'click', ok: true }], recorded: 'daily' }), true) as any;
    expect(c.note).toContain('daily');
  });

  it('**没步骤也没截图 = 压根没跑起来** → 返回 undefined, 别拿空卡盖掉真正的错误', () => {
    /* 浏览器起不来 / 被站点名单拒了, 那时通用错误卡里那句话才是用户要看的 */
    expect(browserCardContent(md({ kind: 'run', steps: [] }), true)).toBeUndefined();
  });

  it('失败原因只留第一句 —— 完整那段是写给模型的诊断书', () => {
    expect(shortBrowserError('点了没反应: 页面上 12 条稳定文本一条没少。常见真因: …')).toBe('点了没反应: 页面上 12 条稳定文本一条没少');
  });

  it('步骤和站点都带上, 卡上能回答"在哪 / 做了什么"', () => {
    const c = browserCardContent(md({
      kind: 'run', site: 'github.com', url: 'https://github.com/x', totalMs: 540,
      steps: STEPS.map((s, i) => ({ ...s, ok: i !== 2, ms: 10 * (i + 1) })),
    }), true) as any;
    expect(c.site).toBe('github.com');
    expect(c.totalMs).toBe(540);
    expect(c.steps).toHaveLength(3);
    expect(c.steps[2].ok).toBe(false);
  });
});

describe('折叠标题不摆脚本源码 (11-12 巡检 #6)', () => {
  it('eval 在标题里只说动作或 label, 展开步骤照旧露代码', () => {
    const step = { action: 'eval', args: { expression: '(()=>{const d=document.body; return d.innerText})()' } };
    const title = browserToolTitle('browser_run', { steps: [step] }, true)!;
    expect(title).toContain('执行页面脚本');
    expect(title).not.toContain('document');
    expect(browserToolTitle('browser_run', { steps: [{ ...step, label: '读分数' }] }, true)).toContain('「读分数」');
    expect(describeBrowserStep(step, true)).toContain('document');
  });
});

describe('视觉卡字段与实时态', () => {
  it('保留 brand / title / screenshot / ok', () => {
    const c = browserCardContent({
      browser: {
        kind: 'run',
        brand: 'edge',
        site: 'example.com',
        url: 'https://example.com/app',
        title: '检查七节点布局',
        screenshot: '/tmp/shot-1.jpg',
        steps: [{ action: 'navigate', args: { url: 'https://example.com/app' }, ok: true, ms: 42 }],
      },
    }, true) as any;
    expect(c.brand).toBe('edge');
    expect(c.title).toBe('检查七节点布局');
    expect(c.screenshot).toBe('/tmp/shot-1.jpg');
    expect(c.ok).toBe(true);
  });

  it('metadata 没带截图路径时从 __NEOX_SEEN_IMAGES__ 兜底取最后一张', () => {
    const seen = '__NEOX_SEEN_IMAGES__' + JSON.stringify({
      images: [
        { path: '/Users/demo/.neox/run/seen/a.jpg', label: 'a' },
        { path: '/Users/demo/.neox/run/seen/b.png', label: 'b' },
      ],
    });
    const c = browserCardContent(
      { browser: { kind: 'run', site: 'example.com', steps: [{ action: 'screenshot', ok: true }] } },
      true,
      { id: '1', type: 'tool_result', title: 'browser_run', timestamp: 1, output: seen } as any,
    ) as any;
    expect(c.screenshot).toBe('/Users/demo/.neox/run/seen/b.png');
  });

  it('运行中的 browser_run (直调与 call_tool 包装) 生成实时预览卡', () => {
    const direct = browserLiveCardContent({
      id: 'c1', type: 'tool_call', title: 'browser_run', timestamp: 1,
      toolName: 'browser_run', pending: true,
      toolArgs: { steps: STEPS },
    } as any, true) as any;
    expect(direct?.type).toBe('browser');
    expect(direct?.live).toBe(true);
    expect(direct?.site).toBe('github.com');
    expect(direct?.steps).toHaveLength(3);

    const wrapped = browserLiveCardContent({
      id: 'c2', type: 'tool_call', title: 'call_tool', timestamp: 2,
      toolName: 'call_tool', pending: true,
      toolArgs: { name: 'browser_run', args: { steps: [{ action: 'navigate', args: { url: 'https://openai.com' }, label: '打开官网' }] } },
    } as any, true) as any;
    expect(wrapped?.type).toBe('browser');
    expect(wrapped?.live).toBe(true);
    expect(wrapped?.site).toBe('openai.com');
    expect(wrapped?.title).toBe('打开官网');
  });

  it('已完成、失败无输出、或非浏览器工具不生成实时预览卡', () => {
    expect(browserLiveCardContent({
      id: 'c3', type: 'tool_call', title: 'browser_run', timestamp: 3,
      toolName: 'browser_run', pending: false, output: '{"ok":true}',
      toolArgs: { steps: STEPS },
    } as any, true)).toBeUndefined();

    expect(browserLiveCardContent({
      id: 'c4', type: 'tool_call', title: 'browser_run', timestamp: 4,
      toolName: 'browser_run', success: false,
      toolArgs: { steps: STEPS },
    } as any, true)).toBeUndefined();

    expect(browserLiveCardContent({
      id: 'c5', type: 'tool_call', title: 'read_file', timestamp: 5,
      toolName: 'read_file', pending: true,
      toolArgs: { path: 'a.ts' },
    } as any, true)).toBeUndefined();
  });

  it('browserContentForEntry 优先使用完成后的 metadata 卡', () => {
    const entry = {
      id: 'c6', type: 'tool_call', title: 'browser_run', timestamp: 6,
      toolName: 'browser_run', pending: true,
      toolArgs: { steps: STEPS },
    } as any;
    const c = browserContentForEntry(
      entry,
      { browser: { kind: 'run', site: 'done.example', screenshot: '/tmp/final.jpg', steps: [{ action: 'click', ok: true }] } },
      true,
    ) as any;
    expect(c.live).toBeUndefined();
    expect(c.site).toBe('done.example');
    expect(c.screenshot).toBe('/tmp/final.jpg');
  });
});
