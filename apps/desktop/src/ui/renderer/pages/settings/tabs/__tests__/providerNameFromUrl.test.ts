import { describe, expect, it } from 'vitest';
import { providerNameFromUrl } from '../providerNameFromUrl';

describe('自定义服务商按地址取名 (12-03)', () => {
  it('中转站 / 网关', () => {
    expect(providerNameFromUrl('https://api.example-relay.com/v1')).toBe('example-relay');
    expect(providerNameFromUrl('https://a6api.vip/v1')).toBe('a6api');
    expect(providerNameFromUrl('https://gateway.foo.com.cn/openai/v1')).toBe('foo');
    expect(providerNameFromUrl('relay.example.ai')).toBe('example');
  });
  it('本机 / IP 保留端口', () => {
    expect(providerNameFromUrl('http://127.0.0.1:8000/v1')).toBe('127.0.0.1:8000');
    expect(providerNameFromUrl('http://localhost:11434')).toBe('localhost:11434');
  });
  it('空 / 坏地址给空串', () => {
    expect(providerNameFromUrl('')).toBe('');
    expect(providerNameFromUrl('::::')).toBe('');
  });
});
