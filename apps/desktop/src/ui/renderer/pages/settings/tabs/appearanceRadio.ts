import type { KeyboardEvent } from 'react';

/** These segmented controls are single choices: one tab stop, arrows select. */
export function appearanceRadio(checked: boolean) {
  return {
    role: 'radio',
    'aria-checked': checked,
    tabIndex: checked ? 0 : -1,
    onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const { key, currentTarget } = event;
      if (!['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'Home', 'End'].includes(key)) return;
      const group = currentTarget.closest('[role="radiogroup"]');
      if (!group) return;
      const options = Array.from(group.querySelectorAll<HTMLButtonElement>('button[role="radio"]:not(:disabled)'));
      const index = options.indexOf(currentTarget);
      if (index < 0) return;
      event.preventDefault();
      event.stopPropagation();
      const step = key === 'ArrowRight' || key === 'ArrowDown' ? 1 : -1;
      const target = key === 'Home' ? options[0] : key === 'End' ? options.at(-1)
        : options[(index + step + options.length) % options.length];
      target?.focus();
      if (target !== currentTarget) target?.click();
    },
  };
}
