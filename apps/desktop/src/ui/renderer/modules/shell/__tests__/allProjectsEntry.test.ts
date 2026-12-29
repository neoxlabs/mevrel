import { describe, expect, it } from 'vitest';
import { allProjectsLabel } from '../allProjectsEntry';

describe('allProjectsLabel (审查 #17)', () => {
  it('办公 / 编码没有模式叫法 → 全部项目', () => {
    expect(allProjectsLabel(null, true)).toBe('全部项目');
    expect(allProjectsLabel(undefined, false)).toBe('All projects');
  });
  it('模式有自己的叫法 → 全部<叫法>', () => {
    expect(allProjectsLabel('课题', true)).toBe('全部课题');
    expect(allProjectsLabel('Topics', false)).toBe('All topics');
  });
});
