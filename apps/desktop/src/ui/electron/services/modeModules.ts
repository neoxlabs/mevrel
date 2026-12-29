import { registerFfmpegEnsurer } from '@mevrel/core';
import { registerOrchEngines } from './orchLoader.js';
import { ensureFfmpegPack } from './assetPackService.js';
/**
 * 模式模块注册点 (Agent 侧, 唯一): 额外模式的提示词段 / 工具 / 技能在 runtime 起来之前从这里报名
 * (registerModeHarness)。现在没有额外模式, 两处调用 (worker 线程 workers/runtimeWorkerEntry 和
 * 进程内直跑 agentBridge.makeLocal) 保留, 以后新的模式模块还从这里报名。
 */
let registered: Promise<void> | null = null;

/** 老式 .doc 抽文字 (把 .doc 拖到右侧 Word 预览)。没有实现时返回 null, 预览提示用系统应用打开。 */
export async function legacyDocTextViaModules(_buf: Buffer): Promise<string | null> {
  return null;
}

export function registerModeModules(): Promise<void> {
  if (!registered) {
    registerFfmpegEnsurer(() => ensureFfmpegPack());
    /* Orch (外部引擎: 本机 Codex / Claude Code 跑会话) —— 默认关闭，开开关才加载，见 orchLoader.ts */
    registered = registerOrchEngines().then(() => undefined, () => undefined);
  }
  return registered;
}
