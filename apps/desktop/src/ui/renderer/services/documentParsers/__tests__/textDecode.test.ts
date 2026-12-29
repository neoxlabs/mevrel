/**
 * 12-03: 纯文本附件 (txt / md / 代码) 按 UTF-8 解, GBK 文件 (中文 Windows 记事本) 成乱码。
 */
import { describe, it, expect } from 'vitest';
import { decodeTextBytes } from '../xlsxSafety';

const TXT = '中文测试\n';

describe('decodeTextBytes', () => {
  it('UTF-8 (含 BOM) 原样还原', () => {
    const utf8 = new TextEncoder().encode(TXT);
    expect(decodeTextBytes(utf8)).toBe(TXT);
    expect(decodeTextBytes(new Uint8Array([0xef, 0xbb, 0xbf, ...utf8]))).toBe(TXT);
  });
  it('GBK 编码 (中文记事本) 也能读', () => {
    /* 「中文测试\n」的 GBK 字节 */
    const gbk = new Uint8Array([0xd6, 0xd0, 0xce, 0xc4, 0xb2, 0xe2, 0xca, 0xd4, 0x0a]);
    expect(decodeTextBytes(gbk)).toBe(TXT);
  });
});
