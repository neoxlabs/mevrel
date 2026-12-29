import { describe, it, expect } from 'vitest';
import { deriveFriendlyName } from '../processFriendlyName';

describe('npm 命令的服务名带子命令 (11-12 巡检 #20: 三条都叫「npm」)', () => {
  it.each([
    ['npm create vite@latest counter-app -- --template vanilla', 'npm: create'],
    ['cd counter-app && npm install 2>&1 | tail -20', 'npm: install'],
    ['npm i', 'npm: install'],
    ['cd counter-app && npm run dev', 'npm: dev'],
    ['npm view vite version', 'npm: view'],
  ])('%s → %s', (command, name) => {
    expect(deriveFriendlyName({ command } as never)).toBe(name);
  });
});
