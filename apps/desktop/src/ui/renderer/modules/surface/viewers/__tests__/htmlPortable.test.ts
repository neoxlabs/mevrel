import { describe, expect, test } from 'vitest';
import { collectLocalRefs, inlineLocalAssets, isLocalRef, resolveRef, dirOf } from '../htmlPortable';

describe('网页打包成单文件', () => {
  test('只认本地相对 / 绝对路径', () => {
    expect(isLocalRef('classroom-bg.png')).toBe(true);
    expect(isLocalRef('./img/a.jpg')).toBe(true);
    expect(isLocalRef('C:\\x\\a.png')).toBe(true);
    for (const r of ['https://cdn.jsdelivr.net/a.js', 'data:image/png;base64,xx', '#top', '//x.com/a.png', 'mailto:a@b']) {
      expect(isLocalRef(r)).toBe(false);
    }
  });

  test('收集 src / href / url() 里的本地文件, 跳过 html 链接', () => {
    const html = `<img src="bg.png"><link href="s.css" rel="stylesheet"><a href="other.html">x</a>
      <div style="background:url('img/desk.webp')"></div><script src="https://cdn.x/e.js"></script>`;
    expect(collectLocalRefs(html).sort()).toEqual(['bg.png', 'img/desk.webp', 's.css']);
  });

  test('路径拼接 (mac / windows / ..)', () => {
    expect(resolveRef('/Users/a/工作/选座', 'classroom-bg.png')).toBe('/Users/a/工作/选座/classroom-bg.png');
    expect(resolveRef('/Users/a/p', '../img/x.png')).toBe('/Users/a/img/x.png');
    expect(resolveRef('C:\\Users\\a\\p', 'x.png')).toBe('C:\\Users\\a\\p\\x.png');
  });

  test('读到的换成 data URI, 读不到的保持原样', async () => {
    const html = `<img src="bg.png"><img src="missing.png"><i style="background:url(bg.png)"></i>`;
    const r = await inlineLocalAssets(html, '/d', async (p) => (p === '/d/bg.png' ? 'QUJD' : null));
    expect(r.inlined).toBe(1);
    expect(r.html).toBe(`<img src="data:image/png;base64,QUJD"><img src="missing.png"><i style="background:url(data:image/png;base64,QUJD)"></i>`);
  });
});

describe('Windows HTML local resource regressions', () => {
  const b64 = (s: string) => Buffer.from(s).toString('base64');
  const textOf = (data: string) => Buffer.from(data.slice(data.indexOf(',') + 1), 'base64').toString();

  test('decodes URL-encoded # and HTML-escaped & in filenames', () => {
    expect(resolveRef('E:/法律 QA', '图片 &amp; 素材/图%231.svg?v=2#icon')).toBe('E:/法律 QA/图片 & 素材/图#1.svg');
    expect(resolveRef('E:/法律 QA', '图%坏.svg')).toBe('E:/法律 QA/图%坏.svg');
  });

  test('preserves drive roots, clamps .. and accepts explicit file URLs', () => {
    expect(dirOf('C:/page.html')).toBe('C:/');
    expect(resolveRef('C:/', '../../图.svg')).toBe('C:/图.svg');
    expect(resolveRef('E:/work', 'file:///C:/%E6%B3%95%E5%BE%8B/a.svg')).toBe('C:/法律/a.svg');
    expect(isLocalRef('file:///C:/work/a.svg')).toBe(true);
  });

  test('rewrites nested CSS imports and URLs relative to each stylesheet, not the HTML', async () => {
    const files: Record<string, string> = {
      'E:/法律 QA/样式/site.css': '@import "nested/layout.css"; .photo{background:url("../图片/图%231.svg")}',
      'E:/法律 QA/样式/nested/layout.css': '@font-face{font-family:qa;src:url("../../字体/qa.woff2")}',
      'E:/法律 QA/图片/图#1.svg': '<svg/>',
      'E:/法律 QA/字体/qa.woff2': 'font',
    };
    const r = await inlineLocalAssets('<link rel="stylesheet" href="样式/site.css">', 'E:/法律 QA', async p => files[p] ? b64(files[p]) : null);
    const css = textOf(/href="([^"]+)"/.exec(r.html)![1]);
    expect(css).toContain('data:image/svg+xml;base64,');
    const imported = textOf(/@import "([^"]+)"/.exec(css)![1]);
    expect(imported).toContain('data:font/woff2;base64,');
    expect(r.missing).toEqual([]);
  });

  test('handles srcset and reports unreadable resources instead of silently claiming success', async () => {
    const r = await inlineLocalAssets('<img src="missing.png" srcset="a.svg 1x, b.svg 2x">', 'C:/qa', async p => p.endsWith('a.svg') ? b64('<svg/>') : null);
    expect(r.html).toContain('srcset="data:image/svg+xml;base64,');
    expect(r.html).toContain('b.svg 2x');
    expect(r.missing).toEqual(expect.arrayContaining(['missing.png', 'b.svg']));
  });

  test('CSS import cycles finish without recursion or a hung preview', async () => {
    const r = await inlineLocalAssets('<link href="a.css">', '/qa', async p => b64(p.endsWith('a.css') ? '@import "b.css";' : '@import "a.css";'));
    expect(r.html).toContain('data:text/css;base64,');
    expect(r.missing.length).toBeGreaterThan(0);
  });
});
