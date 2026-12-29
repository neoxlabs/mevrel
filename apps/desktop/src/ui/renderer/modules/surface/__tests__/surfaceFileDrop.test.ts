import { describe, expect, it } from 'vitest';
import { droppedFilePath } from '../useSurfaceFileDrop';

describe('拖进 Surface 的文件路径 (U-2)', () => {
  it('Mac 绝对路径 / 中文目录原样', () => {
    expect(droppedFilePath('/Users/a/法律/起诉状.docx')).toBe('/Users/a/法律/起诉状.docx');
  });
  it('file:// 前缀和 URL 编码去掉', () => {
    expect(droppedFilePath('file:///Users/a/%E6%B3%95%E5%BE%8B/a.pdf')).toBe('/Users/a/法律/a.pdf');
  });
  it('Windows 盘符 (含 file:///C:/)', () => {
    /* localFileActionPath 统一成正斜杠, Windows 文件 API 照样认 */
    expect(droppedFilePath('C:\\案件\\证据.doc')).toBe('C:/案件/证据.doc');
    expect(droppedFilePath('file:///C:/%E6%A1%88%E4%BB%B6/a.png')).toBe('C:/案件/a.png');
  });
  it('网址 / 空 / 相对路径不收', () => {
    expect(droppedFilePath('https://example.com/a.pdf')).toBeUndefined();
    expect(droppedFilePath('')).toBeUndefined();
    expect(droppedFilePath('a.pdf')).toBeUndefined();
  });
});
