import { describe, it, expect } from 'vitest';
import {
  formatInlineReviewPrompt,
  buildDesktopReviewPrompt,
  type InlineDiffComment,
} from '../inlineDiffReview';

describe('Desktop Inline Diff Review Comments & 4-Scope Review Prompt', () => {
  it('formats inline diff comments with exact file:line and code snippets', () => {
    const comments: InlineDiffComment[] = [
      {
        id: 'c1',
        path: 'src/auth.ts',
        side: 'new',
        lineNo: 42,
        lineText: 'const token = req.headers.authorization;',
        body: 'Handle missing header cleanly without throwing',
        createdAt: 1,
      },
      {
        id: 'c2',
        path: 'src/cache.ts',
        side: 'old',
        lineNo: 18,
        lineText: 'cache.clear();',
        body: 'Do not wipe the full cache here',
        createdAt: 2,
      },
    ];
    const zh = formatInlineReviewPrompt(comments, true);
    expect(zh).toContain('`src/auth.ts:42`');
    expect(zh).toContain('`src/cache.ts:18 (old)`');
    expect(zh).toContain('Handle missing header cleanly without throwing');

    const en = formatInlineReviewPrompt(comments, false);
    expect(en).toContain('2 inline diff review comment');
  });

  it('builds scoped review prompts for all 4 diff scopes', () => {
    expect(buildDesktopReviewPrompt('uncommitted', false)).toContain('git diff HEAD');
    expect(buildDesktopReviewPrompt('staged', false)).toContain('git diff --staged');
    expect(buildDesktopReviewPrompt('unstaged', false)).toContain('unstaged');
    expect(buildDesktopReviewPrompt('base', true, 'main')).toContain('git diff main...HEAD');
  });
});
