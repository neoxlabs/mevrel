import { describe, it, expect } from 'vitest';
import { countShellErrorLines } from '../cells/TerminalView';

describe('countShellErrorLines (F21: exit 0 但中间有命令报错)', () => {
  it('认 shell / 命令行工具的报错格式', () => {
    expect(countShellErrorLines('cat: nope.txt: No such file or directory\nok')).toBe(1);
    expect(countShellErrorLines('zsh: command not found: foo\nbash: ./x: Permission denied')).toBe(2);
  });
  it('不认程序日志里的 error 字样, 空输出为 0', () => {
    expect(countShellErrorLines('Tests: 3 passed\nerror handling ok')).toBe(0);
    expect(countShellErrorLines(undefined)).toBe(0);
  });
});
