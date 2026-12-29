import type { KeyboardEvent } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { appearanceRadio } from '../appearanceRadio';

describe('appearance single-choice controls', () => {
  it('keeps only the checked choice in the tab order', () => {
    expect(appearanceRadio(true).tabIndex).toBe(0);
    expect(appearanceRadio(false).tabIndex).toBe(-1);
  });

  it.each([['ArrowRight', 0, 1], ['ArrowLeft', 0, 2], ['Home', 2, 0], ['End', 0, 2]] as const)(
    '%s focuses and selects a choice in the same group',
    (key, from, to) => {
      const group = { querySelectorAll: () => options };
      const options = Array.from({ length: 3 }, () => ({
        closest: () => group, focus: vi.fn(), click: vi.fn(),
      }));
      const event = { key, currentTarget: options[from], preventDefault: vi.fn(), stopPropagation: vi.fn() };
      appearanceRadio(true).onKeyDown(event as unknown as KeyboardEvent<HTMLButtonElement>);
      expect(options[to].focus).toHaveBeenCalledOnce();
      expect(options[to].click).toHaveBeenCalledOnce();
      expect(event.preventDefault).toHaveBeenCalledOnce();
    },
  );
});
