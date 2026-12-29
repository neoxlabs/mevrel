import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ assign: vi.fn(), current: vi.fn(), valid: vi.fn() }));
vi.mock('../modules/shell/workProjects', () => ({ assignTaskToProject: mocks.assign, getWorkProjectFilter: mocks.current, isCurrentHomeProject: mocks.valid }));
import { bindSessionProject } from './bindSessionProject';
beforeEach(() => { vi.clearAllMocks(); mocks.current.mockReturnValue('/other'); mocks.valid.mockReturnValue(true); mocks.assign.mockResolvedValue('/source/task'); });
describe('来源项目绑定', () => {
  it('显式来源不被当前侧栏项目替换', async () => {
    expect(await bindSessionProject('s', 'work', { projectDir: '/source' })).toBe('/source/task');
    expect(mocks.assign).toHaveBeenCalledWith('s', '/source');
  });
  it('来源不可用明确失败', async () => {
    mocks.valid.mockReturnValue(false);
    await expect(bindSessionProject('s', 'work', { projectDir: '/source' })).rejects.toThrow('来源项目当前不可用');
    expect(mocks.assign).not.toHaveBeenCalled();
  });
  it('绑定失败不能继续当作成功', async () => {
    mocks.assign.mockResolvedValue(null);
    await expect(bindSessionProject('s', 'work', { projectDir: '/source' })).rejects.toThrow('尚未发送');
  });
  it('没有显式来源时用侧栏选中的项目', async () => {
    expect(await bindSessionProject('s', 'work')).toBe('/source/task');
    expect(mocks.assign).toHaveBeenCalledWith('s', '/other');
  });
  it('非办公模式不绑定', async () => {
    expect(await bindSessionProject('s', 'chat')).toBeNull();
    expect(await bindSessionProject('s', 'code')).toBeNull();
    expect(mocks.assign).not.toHaveBeenCalled();
  });
});
