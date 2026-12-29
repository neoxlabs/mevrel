import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

describe('DocxSurfaceViewer dark-mode background & PreviewErrorState layout', () => {
  it('.sfc-docx outer container does not hardcode #fff so error/skeleton/plain states follow theme', () => {
    const css = fs.readFileSync(path.join(here, '..', 'surface-v3.css'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '');
    const m = /\.sfc-docx\s*\{([^}]*)\}/.exec(css);
    expect(m, '.sfc-docx rule should exist in surface-v3.css').toBeTruthy();
    expect(m![1]).not.toMatch(/background\s*:\s*#fff/i);
    expect(m![1]).toContain('var(--neox-bg-canvas)');
  });

  it('.sfc-preview-error constrains width so raw error text wraps without clipping', () => {
    const css = fs.readFileSync(path.join(here, '..', 'viewers', 'previewPerf', 'previewError.css'), 'utf8');
    expect(css).toContain('box-sizing: border-box');
    expect(css).toContain('word-break: break-word');
  });
});
