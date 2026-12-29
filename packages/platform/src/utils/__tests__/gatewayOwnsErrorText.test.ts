import { describe, it, expect } from 'vitest';
import { parseNeoxErrorEnvelope, presentNeoxError } from '../neoxErrorCatalogue.js';

describe('网关出文案, 客户端只渲染', () => {
  it('envelope 里的 hint 要被解出来 (老网关不发, 解成 undefined)', () => {
    const withHint = parseNeoxErrorEnvelope({
      error: { code: 'quota.exhausted', message: '本月额度已用完。', hint: '可升级套餐或等下个周期。' },
    });
    expect(withHint?.hint).toBe('可升级套餐或等下个周期。');

    const legacy = parseNeoxErrorEnvelope({
      error: { code: 'quota.exhausted', message: '本月额度已用完。' },
    });
    expect(legacy?.hint).toBeUndefined();
  });

  it('命中本地表时, 网关的 message 仍然优先 (不被本地表盖掉)', () => {
    const env = parseNeoxErrorEnvelope({
      error: { code: 'quota.exhausted', message: '网关写的这句话必须原样出现' },
    })!;
    expect(env.fromGateway).toBe(true);
    expect(presentNeoxError(env).message).toBe('网关写的这句话必须原样出现');
  });

  it('⚠️ 本地抛的同名码走本地表 —— 我们自己写的 message 只有英文, 不许摊给中文界面', () => {
    /* runtimeOrchestrator 没配 provider 时抛的就是这个形状: 带点的 code + 硬编码英文 */
    const local = parseNeoxErrorEnvelope({
      code: 'auth.login_required',
      message: 'No provider configured. Please add an API provider first.',
    })!;
    expect(local.fromGateway).toBeUndefined();
    const p = presentNeoxError(local);
    expect(p.message).toContain('API 服务商');
    expect(p.title + p.message).not.toContain('No provider configured');
  });

  it('渲染出来的文案永远不许残留 {占位符} —— 带模板的本地句子仍走 details 填充', () => {
    const p = presentNeoxError(parseNeoxErrorEnvelope({
      error: { code: 'quota.window_exhausted', message: 'gateway text', details: { window: '60s' } },
    })!);
    expect(/\{[\w.]+\}/.test(p.message)).toBe(false);
  });

  it('网关的 hint 透传到渲染层; 网关没给就没有 hint', () => {
    const withHint = presentNeoxError({
      code: 'quota.exhausted',
      message: 'x',
      hint: '去设置里换个模型试试。',
    } as any);
    expect(withHint.hint).toBe('去设置里换个模型试试。');

    const legacy = presentNeoxError({ code: 'quota.exhausted', message: 'x' } as any);
    expect(legacy.hint).toBeUndefined();
  });

  it('未知 code (网关新增, 客户端还没这条) 也要能出网关的话, 不能只剩裸 code', () => {
    const p = presentNeoxError({
      code: 'model.capability_unsupported_brand_new',
      message: '这个模型不支持图片输入。',
    } as any);
    expect(p.message).toBe('这个模型不支持图片输入。');
    expect(p.showInTimeline).toBe(true);
  });
});
