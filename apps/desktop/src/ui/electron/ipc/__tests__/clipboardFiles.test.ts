import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  parseMacPlistFilePaths,
  parseFileUrlList,
  parseWinDropFiles,
  parseWinFileNameW,
  readNativeClipboardFilePaths,
  statLocalFilePaths,
  type ClipboardReaderLike,
} from '../clipboardFiles';

describe('clipboardFiles parsers', () => {
  it('parses macOS XML plist with multiple paths and XML entities', () => {
    const plist = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><array>
  <string>/Users/test/Desktop/A &amp; B.doc</string>
  <string>/Users/test/Downloads/report &lt;2026&gt;.pdf</string>
</array></plist>`;
    expect(parseMacPlistFilePaths(Buffer.from(plist, 'utf8'))).toEqual([
      '/Users/test/Desktop/A & B.doc',
      '/Users/test/Downloads/report <2026>.pdf',
    ]);
  });

  it('parses file:// URI lists including gnome-copied-files header and encoded CJK', () => {
    const raw = `copy\n# comment\nfile:///Users/test/%E6%96%87%E6%A1%A3.doc\nfile:///Users/test/foo%20bar.pdf\n`;
    expect(parseFileUrlList(raw)).toEqual([
      '/Users/test/文档.doc',
      '/Users/test/foo bar.pdf',
    ]);
  });

  it('parses Windows CF_HDROP UTF-16LE multi-file buffer', () => {
    const header = Buffer.alloc(20);
    header.writeUInt32LE(20, 0);
    header.writeUInt32LE(1, 16); // fWide
    const body = Buffer.from('C:\\Users\\a\\one.doc\0C:\\Users\\a\\two.pdf\0\0', 'utf16le');
    expect(parseWinDropFiles(Buffer.concat([header, body]))).toEqual([
      'C:\\Users\\a\\one.doc',
      'C:\\Users\\a\\two.pdf',
    ]);
  });

  it('parses Windows FileNameW buffer', () => {
    const buf = Buffer.from('D:\\Work\\file.docx\0ignored', 'utf16le');
    expect(parseWinFileNameW(buf)).toEqual(['D:\\Work\\file.docx']);
  });

  it('reads darwin clipboard via NSFilenamesPboardType and falls back to public.file-url', () => {
    const clipPlist: ClipboardReaderLike = {
      has: (f) => f === 'NSFilenamesPboardType',
      read: () => '',
      readBuffer: () => Buffer.from('<plist><array><string>/tmp/a.doc</string></array></plist>', 'utf8'),
    };
    expect(readNativeClipboardFilePaths(clipPlist, 'darwin')).toEqual(['/tmp/a.doc']);

    const clipUrl: ClipboardReaderLike = {
      has: (f) => f === 'public.file-url',
      read: () => 'file:///tmp/b.pdf',
      readBuffer: () => Buffer.alloc(0),
    };
    expect(readNativeClipboardFilePaths(clipUrl, 'darwin')).toEqual(['/tmp/b.pdf']);
  });

  it('stats existing files and directories while skipping missing ones', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neox-clip-test-'));
    const file = path.join(dir, 'sample.doc');
    fs.writeFileSync(file, 'hello world');
    try {
      const res = statLocalFilePaths([file, dir, path.join(dir, 'nope.doc'), file]);
      expect(res).toHaveLength(2);
      expect(res[0]).toMatchObject({ path: file, name: 'sample.doc', size: 11, isDirectory: false });
      expect(res[1]).toMatchObject({ path: dir, isDirectory: true, size: 0 });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
