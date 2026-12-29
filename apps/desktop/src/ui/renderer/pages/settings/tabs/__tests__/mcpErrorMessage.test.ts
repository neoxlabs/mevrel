import { describe, it, expect } from 'vitest';
import { friendlyMcpError } from '../mcpErrorMessage';

describe('friendlyMcpError', () => {
  it('ENOENT 指出是哪个命令找不到', () => {
    expect(friendlyMcpError('spawn no-such-cmd-xyz ENOENT')).toBe('找不到命令 no-such-cmd-xyz，确认已安装并在 PATH 里');
  });

  it('ENOENT 没有命令名也给一句话', () => {
    expect(friendlyMcpError("ENOENT: no such file or directory, open '/tmp/x'")).toBe('找不到命令，确认已安装并在 PATH 里');
  });

  it('EACCES 指出没有权限运行哪个命令', () => {
    expect(friendlyMcpError('spawn my-server EACCES')).toBe('没有权限运行 my-server');
    expect(friendlyMcpError('EACCES: permission denied')).toBe('没有权限运行');
  });

  it('超时', () => {
    expect(friendlyMcpError('connect ETIMEDOUT 1.2.3.4:443')).toBe('连接超时');
    expect(friendlyMcpError('Request timed out')).toBe('连接超时');
  });

  it('HTTP 401/403 鉴权失败', () => {
    expect(friendlyMcpError('HTTP 401 Unauthorized')).toBe('鉴权失败，检查 Key');
    expect(friendlyMcpError('403 Forbidden')).toBe('鉴权失败，检查 Key');
  });

  it('其它一律连接失败', () => {
    expect(friendlyMcpError('socket hang up')).toBe('连接失败');
    expect(friendlyMcpError('')).toBe('连接失败');
  });
});
