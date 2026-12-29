import { describe, it, expect } from 'vitest';
import { decodeCsvBytes } from '../xlsxSafety';
import { parseExcelLocal } from '../excelParser';

const CSV = '姓名,部门,工资\n张三,研发,18000\n';

describe('decodeCsvBytes', () => {
  it('UTF-8 (含 BOM) 原样还原', () => {
    const utf8 = new TextEncoder().encode(CSV);
    expect(decodeCsvBytes(utf8)).toBe(CSV);
    expect(decodeCsvBytes(new Uint8Array([0xef, 0xbb, 0xbf, ...utf8]))).toBe(CSV);
  });
  it('GBK 编码 (中文 Excel 另存) 也能读', () => {
    /* 「张三」的 GBK 字节 */
    const gbk = new Uint8Array([0xd5, 0xc5, 0xc8, 0xfd, 0x2c, 0x31]);
    expect(decodeCsvBytes(gbk)).toBe('张三,1');
  });
});

describe('parseExcelLocal csv', () => {
  it('中文 CSV 解析后不是乱码', async () => {
    const buf = new TextEncoder().encode(CSV).buffer;
    const { markdown } = await parseExcelLocal(buf as ArrayBuffer, 'csv');
    expect(markdown).toContain('张三');
    expect(markdown).toContain('研发');
  });
});
