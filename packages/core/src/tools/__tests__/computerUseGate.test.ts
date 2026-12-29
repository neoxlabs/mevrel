import { describe, it, expect } from 'vitest';
import {
  registryDeclaresCapability,
  computerUsePlatformSupported,
  COMPUTER_USE_CAPABILITY,
} from '../../runtime/computer/computerCapability';
import { COMPUTER_TOOL_NAMES } from '../../runtime/computer/computerToolDefs';
import { BUILTIN_PACKS } from '../packs/builtinPacks';

const reg = (plugins: Record<string, unknown>) => JSON.stringify({ version: 1, plugins });

describe('computer use 能力闸的判定', () => {
  it('装了并启用 → 开', () => {
    expect(registryDeclaresCapability(reg({
      'computer-use': { enabled: true, manifest: { capabilities: ['computer-use'] } },
    }), COMPUTER_USE_CAPABILITY)).toBe(true);
  });

  it('装了但禁用了 → 关', () => {
    expect(registryDeclaresCapability(reg({
      'computer-use': { enabled: false, manifest: { capabilities: ['computer-use'] } },
    }), COMPUTER_USE_CAPABILITY)).toBe(false);
  });

  it('一个插件都没装 → 关', () => {
    expect(registryDeclaresCapability(reg({}), COMPUTER_USE_CAPABILITY)).toBe(false);
  });

  it('装了别的插件, 但没声明这个能力 → 关', () => {
    expect(registryDeclaresCapability(reg({
      notion: { enabled: true, manifest: { capabilities: ['connector'] } },
      figma: { enabled: true, manifest: {} },
    }), COMPUTER_USE_CAPABILITY)).toBe(false);
  });

  it('注册表是坏的 → 关 (宁可少给能力, 不可多给)', () => {
    expect(registryDeclaresCapability('{ 这不是 JSON', COMPUTER_USE_CAPABILITY)).toBe(false);
    expect(registryDeclaresCapability('null', COMPUTER_USE_CAPABILITY)).toBe(false);
  });

  it('capabilities 不是数组也不能炸', () => {
    expect(registryDeclaresCapability(reg({
      x: { enabled: true, manifest: { capabilities: 'computer-use' } },
    }), COMPUTER_USE_CAPABILITY)).toBe(false);
  });

  it('macOS: 桥跟包走, 有平台能力', () => {
    expect(computerUsePlatformSupported('darwin', false)).toBe(true);
    expect(computerUsePlatformSupported('darwin', true)).toBe(true);
  });

  it('Windows: 桥 exe 在才算有平台能力 (没构建 / 打包漏带 → 关闸)', () => {
    expect(computerUsePlatformSupported('win32', true)).toBe(true);
    expect(computerUsePlatformSupported('win32', false)).toBe(false);
  });

  it('其它平台一律关 —— 没桥就给模型一个永远调不通的工具是纯浪费', () => {
    expect(computerUsePlatformSupported('linux', true)).toBe(false);
    expect(computerUsePlatformSupported('freebsd', true)).toBe(false);
  });
});

describe('工具与 pack 的接线', () => {
  it('computer pack 必须在清单里 —— 摘掉它这三个工具会变成常驻', () => {
    const pack = BUILTIN_PACKS.find((p) => p.id === 'computer');
    expect(pack, 'computerPack 不在 BUILTIN_PACKS 里').toBeTruthy();
    for (const name of COMPUTER_TOOL_NAMES) {
      expect(pack!.toolNames, `${name} 不在 computer pack 的 toolNames 里`).toContain(name);
    }
  });

  it('三个工具名固定 —— 改名要同时改 pack 清单和风险评估器', () => {
    expect(COMPUTER_TOOL_NAMES).toEqual(['computer_snapshot', 'computer_run', 'computer_check_access']);
  });
});
