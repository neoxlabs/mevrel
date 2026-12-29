import { beforeEach, describe, expect, it } from 'vitest';
import { __resetWorkspaceKeyCache, filePathKey, normalizePath, relativeToWorkspace } from '../../utils/pathUtils';
import { explorerAncestors, explorerParent, unwrapExplorerEntries } from './explorerPaths';

beforeEach(() => __resetWorkspaceKeyCache());

describe('Windows explorer paths', () => {
  it.each(['C:/', 'E:\\', 'c:/folder/..'])('preserves an absolute drive root: %s', (path) => {
    expect(normalizePath(path)).toMatch(/^[A-Za-z]:\/$/);
  });

  it('normalizes native IPC separators without lowercasing filesystem paths', () => {
    const files = [{ path: 'E:\\Work\\中文 空格 & 目录\\文件.txt', name: '文件.txt', isFile: true }];
    expect(unwrapExplorerEntries({ success: true, files })).toEqual([
      { path: 'E:/Work/中文 空格 & 目录/文件.txt', name: '文件.txt', isFile: true },
    ]);
    expect(files[0].path).toContain('\\');
  });

  it('expands every ancestor for mixed slashes and Windows drive casing', () => {
    expect(explorerAncestors('e:\\work\\项目\\子目录\\说明.txt', 'E:/Work/项目')).toEqual([
      'E:/Work/项目', 'E:/Work/项目/子目录',
    ]);
  });

  it('refreshes the nested parent from native watcher events', () => {
    expect(explorerParent('E:\\Work\\项目\\子目录\\说明.txt')).toBe('E:/Work/项目/子目录');
    expect(explorerParent('E:\\说明.txt')).toBe('E:/');
  });

  it('matches persisted native expanded paths against normalized node keys', () => {
    const expanded = new Set(['E:\\Work\\项目\\子目录'].map(filePathKey));
    expect(expanded.has(filePathKey('e:/work/项目/子目录'))).toBe(true);
  });

  it('never expands a sibling with the same textual prefix or another drive', () => {
    expect(explorerAncestors('E:/Project-other/a/file.txt', 'E:/Project')).toEqual([]);
    expect(explorerAncestors('D:/Project/a/file.txt', 'E:/Project')).toEqual([]);
  });

  it('keeps UNC paths intact', () => {
    expect(explorerAncestors('\\\\NAS\\Share\\Folder\\Child\\file.txt', '//nas/share/Folder')).toEqual([
      '//nas/share/Folder', '//nas/share/Folder/Child',
    ]);
  });

  it('supports a drive root as the workspace', () => {
    expect(explorerAncestors('C:\\Folder\\file.txt', 'C:/')).toEqual(['C:/', 'C:/Folder']);
    expect(explorerAncestors('c:/', 'C:/')).toEqual(['C:/']);
    expect(relativeToWorkspace('C:/', 'C:/')).toBe('.');
    expect(relativeToWorkspace('/Users/file.txt', '/')).toBe('Users/file.txt');
  });

  it('preserves POSIX path case sensitivity and existing ancestor behavior', () => {
    expect(relativeToWorkspace('/Users/me/Project/a.txt', '/Users/me/project')).toBe('/Users/me/Project/a.txt');
    expect(explorerAncestors('/Users/me/project/src/a.ts', '/Users/me/project')).toEqual([
      '/Users/me/project', '/Users/me/project/src',
    ]);
  });
});

describe('directory failures are not empty directories', () => {
  it('keeps a genuinely empty directory successful', () => {
    expect(unwrapExplorerEntries({ success: true, files: [] })).toEqual([]);
  });

  it.each(['EACCES: permission denied', 'ENOENT: no such directory', 'Path outside workspace'])('surfaces IPC failure: %s', (error) => {
    expect(() => unwrapExplorerEntries({ success: false, error, files: [] })).toThrow(error);
  });

  it('reports an unavailable bridge instead of showing an empty tree', () => {
    expect(() => unwrapExplorerEntries(undefined)).toThrow('Could not read directory');
  });
});
