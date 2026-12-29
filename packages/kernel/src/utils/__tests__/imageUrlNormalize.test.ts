import { describe, it, expect } from 'vitest';
import { normalizeImageUrl, normalizeImagePartsInContent } from '../imageUrlNormalize.js';

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAGAAAABgCAIAAABt+uBvAAAAuklEQVR4nO3QMQ0AIADAMJzg';
const JPG = '/9j/4AAQSkZJRgABAQAAAQABAAD' + 'A'.repeat(20);

describe('normalizeImageUrl', () => {
  it('裸 base64 PNG → 补 data:image/png 前缀 (这就是 400 的那一刀)', () => {
    expect(normalizeImageUrl(PNG)).toBe(`data:image/png;base64,${PNG}`);
  });

  it('按魔数认 mime, 不是一律 png', () => {
    expect(normalizeImageUrl(JPG)).toBe(`data:image/jpeg;base64,${JPG}`);
  });

  it('data URL 类型坏了 (image jpeg) → 按魔数修好; 已存进历史的坏图也靠这里救 (2026-10-02)', () => {
    expect(normalizeImageUrl(`data:image jpeg;base64,${JPG}`)).toBe(`data:image/jpeg;base64,${JPG}`);
    expect(normalizeImageUrl(`data:application/octet-stream;base64,${PNG}`)).toBe(`data:image/png;base64,${PNG}`);
  });

  it('已经是 dataURL / http(s) 的原样不动 (绝不套两层)', () => {
    const d = `data:image/png;base64,${PNG}`;
    expect(normalizeImageUrl(d)).toBe(d);
    expect(normalizeImageUrl('https://x.test/a.png')).toBe('https://x.test/a.png');
  });

  it('不像 base64 的原样返回 —— 我们不猜, 让上游给准确错误', () => {
    expect(normalizeImageUrl('/Users/me/a.png')).toBe('/Users/me/a.png');
    expect(normalizeImageUrl('')).toBe('');
  });
});

describe('normalizeImagePartsInContent', () => {
  it('只改 image_url 块, 文本块原样', () => {
    const parts = [
      { type: 'text', text: '这张图是什么颜色?' },
      { type: 'image_url', image_url: { url: PNG, detail: 'auto' } },
    ];
    const out = normalizeImagePartsInContent(parts) as any[];
    expect(out[0]).toBe(parts[0]);
    expect(out[1].image_url.url).toBe(`data:image/png;base64,${PNG}`);
    expect(out[1].image_url.detail).toBe('auto');
    /* 绝不 mutate 入参 —— 这份 content 是会话历史里的原件 */
    expect((parts[1] as any).image_url.url).toBe(PNG);
  });

  it('没有可改的就原样返回同一个引用 (发线每轮都走, 不做无谓复制)', () => {
    const parts = [{ type: 'text', text: 'hi' }];
    expect(normalizeImagePartsInContent(parts)).toBe(parts);
  });

  it('字符串 content 直接放行', () => {
    expect(normalizeImagePartsInContent('hi' as any)).toBe('hi');
  });
});

describe('坏图字节 (发线前救历史)', () => {
  const pngBytes = Buffer.from(PNG, 'base64');
  const noisy = Buffer.concat([Buffer.from('argc: 2 \n'), pngBytes]).toString('base64');

  it('前面有命令行噪声 → 切掉噪声, 发出去的字节以 PNG 文件头开头', () => {
    const [part] = normalizeImagePartsInContent([{ type: 'image_url', image_url: { url: `data:image/png;base64,${noisy}` } }]) as any[];
    expect(part.type).toBe('image_url');
    expect(part.image_url.url).toBe(`data:image/png;base64,${pngBytes.toString('base64')}`);
  });

  it('完全不是图片 → 换成一条文字, 不再把坏图发给上游', () => {
    const junk = Buffer.from('error: device offline\n'.repeat(10)).toString('base64');
    const out = normalizeImagePartsInContent([
      { type: 'text', text: 'hi' },
      { type: 'image_url', image_url: { url: `data:image/png;base64,${junk}` } },
    ]) as any[];
    expect(out[1].type).toBe('text');
    expect(out[1].text).toContain('图片已省略');
  });

  it('adb shell 改坏换行 (\\n→\\r\\n) 的 PNG 不算合法', () => {
    const crlf = Buffer.from(pngBytes.toString('latin1').replace(/\n/g, '\r\n'), 'latin1').toString('base64');
    const [part] = normalizeImagePartsInContent([{ type: 'image_url', image_url: { url: `data:image/png;base64,${crlf}` } }]) as any[];
    expect(part.type).toBe('text');
  });

  it('合法图片原样引用, 不复制', () => {
    const content = [{ type: 'image_url', image_url: { url: `data:image/png;base64,${PNG}` } }];
    expect(normalizeImagePartsInContent(content)).toBe(content);
  });
});
