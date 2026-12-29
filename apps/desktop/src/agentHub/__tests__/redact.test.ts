import { describe, expect, it } from 'vitest';
import { redactSecrets, safeError } from '../redact.js';

describe('E-04 错误文字打码', () => {
  it('Authorization 头 / JWT / sk- key / URL 参数 / JSON 字段', () => {
    expect(redactSecrets('401 Authorization: Bearer abcdefghijklmnop123')).toBe('401 Authorization: Bearer ***');
    expect(redactSecrets('token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdEFGH expired')).toBe('token eyJ*** expired');
    expect(redactSecrets('bad key sk-proj-AbCdEfGhIjKlMnOp')).toBe('bad key sk-***');
    expect(redactSecrets('GET https://x.com/v1?api_key=secret123&x=1')).toBe('GET https://x.com/v1?api_key=***&x=1');
    expect(redactSecrets('{"access_token":"abcdef123456","ok":false}')).toBe('{"access_token":"***","ok":false}');
  });
  it('普通报错不动', () => {
    expect(redactSecrets('Error: Select a model before sending a message')).toBe('Error: Select a model before sending a message');
    expect(safeError(new Error('fetch failed'))).toBe('fetch failed');
  });
});
