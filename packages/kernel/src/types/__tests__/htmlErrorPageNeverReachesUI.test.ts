import { describe, expect, it } from 'vitest';
import { classifyError } from '../errors.js';

const HTML_404_PAGE = `<!DOCTYPE html><html lang="en" dir="ltr" data-locale="en"><head><meta charset="utf-8">`
  + `<meta name="viewport" content="width=device-width, initial-scale=1">`
  + `<link href="/_build/assets/entry-client-VF7ouASi.css" rel="stylesheet" />`
  + `<meta name="description" content="OpenCode - The open source coding agent."/>`
  + `<title>Not Found | opencode</title></head><body><div id="app">`
  + `<img src="data:image/svg+xml,%3csvg%20width='234'%20height='42'%20viewBox='0%200%20234%2042'`
  + `%20fill='none'%20xmlns='http://www.w3.org/2000/svg'%3e%3cpath%20d='M18%2030H6V18H18V30Z'%3e%3c/svg%3e" alt="logo">`
  + `<h1 data-slot="title">404 - Page Not Found</h1>`
  + `<a href="/docs">Docs</a></div></body></html>`;

function httpError(status: number, body: unknown) {
  return {
    isAxiosError: true,
    message: `Request failed with status code ${status}`,
    response: { status, data: body, headers: {} },
  };
}

/* 一条能进 UI 的文案长什么样: 不含标签、不含 data URI、不是一整页 */
function assertPresentable(message: string): void {
  expect(message).not.toContain('<!DOCTYPE');
  expect(message).not.toContain('<html');
  expect(message).not.toContain('modulepreload');
  expect(message).not.toContain('data:image/svg+xml');
  expect(message.length).toBeLessThanOrEqual(400);
}

describe('HTML 错误页不进 UI', () => {
  for (const status of [400, 401, 402, 403, 404, 429, 500, 502, 503]) {
    it(`HTTP ${status} 返回 HTML 页时, message 是一句人话而不是整页 HTML`, () => {
      const err = classifyError(httpError(status, HTML_404_PAGE));
      assertPresentable(err.message);
      /* 原始 body 不许丢 —— 排障还要靠它, 只是不进 UI */
      expect(err.context?.rawMessage ?? '').toContain('<!DOCTYPE');
    });
  }

  it('正常的 JSON 错误照原样透出, 不被这层清洗改写', () => {
    const err = classifyError(httpError(400, { error: { message: 'model not found: foo-1' } }));
    expect(err.message).toContain('model not found: foo-1');
  });

  it('超长的非 HTML body 也要截断 —— 一屏日志转储同样不是错误提示', () => {
    const huge = `upstream said: ${'x'.repeat(5000)}`;
    const err = classifyError(httpError(400, { error: { message: huge } }));
    expect(err.message.length).toBeLessThanOrEqual(401);
    expect(err.message.startsWith('upstream said: ')).toBe(true);
  });
});

describe('401 的模型错误不能报成认证错误', () => {
  it('上游说 not supported for format → MODEL_NOT_SUPPORTED, 不是 UNAUTHORIZED', () => {
    const err = classifyError(httpError(401, {
      error: { type: 'ModelError', message: 'Model grok-4.5 is not supported for format anthropic' },
    }));
    expect(err.code).toBe('MODEL_NOT_SUPPORTED');
    expect(err.retryable).toBe(false);
    expect(err.message).toContain('not supported for format anthropic');
  });

  it('真正的认证失败仍然是 UNAUTHORIZED —— 别把这条判歪了', () => {
    for (const msg of ['Missing API key.', 'invalid api key', 'authentication failed']) {
      expect(classifyError(httpError(401, { error: { message: msg } })).code).toBe('UNAUTHORIZED');
    }
  });

  it('只提 model 但没说不支持的, 不改判 (宁可少认, 不能猜)', () => {
    expect(classifyError(httpError(401, { error: { message: 'model quota exceeded for this key' } })).code)
      .toBe('UNAUTHORIZED');
  });
});
