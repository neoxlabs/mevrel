/**
 * pluginHookDelegate — 内核级插件 Pre/Post Tool Hook 委托桥 (CU-004)
 *
 * 解决 apps/desktop/src/plugins/pluginHookRegistry.ts 的 matchAndRun 长期死代码问题:
 * packages/kernel 严守依赖方向不 import apps/desktop; 由宿主 (Desktop/CLI) 启动时注入
 * delegate，kernel StreamedRunner 在每次工具执行前后触发 PreToolUse (可拦截/返回替代输出)
 * 与 PostToolUse (非阻塞审计/回调)。
 */

export interface PluginPreToolHookResult {
  blocked: boolean;
  blockedBy?: string;
  alternateResult?: string;
  reason?: string;
}

export interface PluginHookDelegate {
  preToolCall?: (
    toolName: string,
    toolArgs: unknown,
    workDir: string,
  ) => Promise<PluginPreToolHookResult>;
  postToolCall?: (
    toolName: string,
    toolArgs: unknown,
    workDir: string,
    toolResult: string,
  ) => Promise<void>;
}

let activeDelegate: PluginHookDelegate | null = null;

export function setPluginHookDelegate(delegate: PluginHookDelegate | null): void {
  activeDelegate = delegate;
}

export function getPluginHookDelegate(): PluginHookDelegate | null {
  return activeDelegate;
}

export async function runPreToolHooks(
  toolName: string,
  toolArgs: unknown,
  workDir: string,
): Promise<PluginPreToolHookResult> {
  if (!activeDelegate?.preToolCall) return { blocked: false };
  try {
    return await activeDelegate.preToolCall(toolName, toolArgs, workDir);
  } catch {
    return { blocked: false };
  }
}

export async function checkPreToolHookBlock(
  toolName: string,
  toolArgs: unknown,
  workDir: string,
): Promise<{ output: string; success: false } | null> {
  const preHook = await runPreToolHooks(toolName, toolArgs, workDir);
  if (!preHook.blocked) return null;
  const reason = preHook.alternateResult
    || `Tool "${toolName}" blocked by plugin hook${preHook.blockedBy ? ` (${preHook.blockedBy})` : ''}${preHook.reason ? `: ${preHook.reason}` : ''}`;
  return { output: reason, success: false };
}

export function runPostToolHooks(
  toolName: string,
  toolArgs: unknown,
  workDir: string,
  toolResult: string,
): void {
  if (!activeDelegate?.postToolCall) return;
  void activeDelegate.postToolCall(toolName, toolArgs, workDir, toolResult).catch(() => {
    /* postToolCall 是观测钩子，绝不阻塞或炸掉主链路 */
  });
}
