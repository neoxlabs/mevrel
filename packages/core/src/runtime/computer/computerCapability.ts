
import {
  isPluginCapabilityEnabled,
  invalidatePluginCapabilityCache,
  registryDeclaresCapability,
} from '../pluginCapabilityGate.js';
import { resolveBridgeBinary } from './osBridgeClient.js';

export { registryDeclaresCapability };

export const COMPUTER_USE_CAPABILITY = 'computer-use';

/**
 * 平台能力判定 —— **纯函数**, 好让单测不依赖"我这台机器现在什么样"。
 *
 * (这个文件头已经写过一次这个教训: 第一版测试直接断言 isComputerUseEnabled() 是 false,
 *  在开发机上直接红了 —— 因为插件真装着。同一个坑换个形式又来了: Windows 上桥存在与否
 *  也随开发机变化, 所以判定写成 (platform, bridgePresent) → bool。)
 */
export function computerUsePlatformSupported(platform: string, bridgePresent: boolean): boolean {
  if (platform === 'darwin') return true;
  if (platform === 'win32') return bridgePresent;
  return false;
}

function hasBridgeForThisPlatform(): boolean {
  if (process.platform === 'darwin') return true;
  if (process.platform === 'win32') return resolveBridgeBinary() !== null;
  return false;
}

export function isComputerUseEnabled(): boolean {
  if (!hasBridgeForThisPlatform()) return false;
  return isPluginCapabilityEnabled(COMPUTER_USE_CAPABILITY);
}

/** 装/卸插件之后立刻生效, 不用等缓存过期。 */
export function invalidateComputerUseGate(): void {
  invalidatePluginCapabilityCache();
}
