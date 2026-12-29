import { describe, test, expect } from 'vitest';
import { settleStreamText, lateTailAfterTools } from '../settleStreamText';

const id = (t: string | undefined) => t;

describe('settleStreamText', () => {
  test('流式少了尾巴 → 补成定稿全文', () => {
    expect(settleStreamText('画面是暖水彩的日式插画风，下', '画面是暖水彩的日式插画风，下面开始画。', id))
      .toBe('画面是暖水彩的日式插画风，下面开始画。');
  });

  test('两份一致 → 原样返回, 不跳打字过程', () => {
    expect(settleStreamText('画好了', '画好了', id)).toBe('画好了');
  });

  test('定稿更短 (被 trim / 剥离器改过) → 保留流式文本', () => {
    expect(settleStreamText('画好了，还有一句', '画好了', id)).toBe('画好了，还有一句');
  });

  test('流式文本不是定稿前缀 (中途被改写) → 不拼, 保留流式', () => {
    expect(settleStreamText('甲说完了', '乙说完了并且多一句', id)).toBe('甲说完了');
  });

  test('气泡空着 → 直接用定稿', () => {
    expect(settleStreamText('', '画好了', id)).toBe('画好了');
    expect(settleStreamText(undefined, '画好了', id)).toBe('画好了');
  });

  test('两份都没有 → undefined, 不塞空串', () => {
    expect(settleStreamText(undefined, undefined, id)).toBeUndefined();
  });

  test('补完之后仍要过剥离器 (DSML 残骸)', () => {
    const strip = (t: string | undefined) => t?.replace(/<\|DSML\|>/g, '');
    expect(settleStreamText('前半句', '前半句<|DSML|>后半句', strip)).toBe('前半句后半句');
  });
});

describe('lateTailAfterTools (11-17: 结论补进了工具之前那条, 跑到所有步骤上面)', () => {
  const tl = (shown: string, tools: boolean) => [
    { id: 'u', type: 'user_message', detail: '问' },
    { id: 'm', type: 'assistant_message', detail: shown },
    ...(tools ? [{ id: 't', type: 'tool_result', detail: '' }] : []),
  ];
  test('那条后面调过工具: 多出来的是新一段, 另起一条', () => {
    expect(lateTailAfterTools(tl('先查资料和案例。', true), 'm', '先查资料和案例。## 结论\n\n过高')).toBe('## 结论\n\n过高');
  });
  test('后面没调工具: 是同一段丢了尾巴, 走原来的补尾', () => {
    expect(lateTailAfterTools(tl('先查资料', false), 'm', '先查资料和案例。')).toBeNull();
  });
  test('定稿跟已显示的不衔接 / 没多出来 / 找不到那条: 不动', () => {
    expect(lateTailAfterTools(tl('先查资料。', true), 'm', '另一段话')).toBeNull();
    expect(lateTailAfterTools(tl('先查资料。', true), 'm', '先查资料。')).toBeNull();
    expect(lateTailAfterTools(tl('', true), 'm', '结论')).toBeNull();
    expect(lateTailAfterTools(tl('先查', true), 'x', '先查。结论')).toBeNull();
  });
});
