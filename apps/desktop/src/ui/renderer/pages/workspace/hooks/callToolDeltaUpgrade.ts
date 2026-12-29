/**
 * call_tool 流式占位卡原地升级辅助 (12-12 体验 17b):
 *   首帧 delta 到时外层工具名还是 call_tool、参数可能只有 "{"，所以建出的占位卡标题是「调用工具」;
 *   一旦后续 delta 带回 innerToolName 或累积 JSON 里解析出内层工具名 (web_fetch / generate_image …),
 *   原地升级 toolName 与 title, 避免组头播报「调用工具」。
 */

const INNER_NAME_RE = /"(?:name|tool|tool_name)"\s*:\s*"([^"]+)"/i;

export function formatStreamingToolTitle(toolName: string): string {
  return toolName.startsWith('mcp__')
    ? toolName.replace(/^mcp__/, '')
    : toolName.charAt(0).toUpperCase() + toolName.slice(1).replace(/_/g, ' ');
}

export function resolveCallToolDeltaUpgrade(
  prevToolName: string | undefined,
  innerToolName: string | undefined,
  accumulatedArgs: string,
): { toolName: string; title: string } | null {
  if ((prevToolName || '').toLowerCase() !== 'call_tool') return null;
  const resolved = (innerToolName && innerToolName.trim())
    || accumulatedArgs.match(INNER_NAME_RE)?.[1]?.trim();
  if (!resolved || resolved.toLowerCase() === 'call_tool') return null;
  return { toolName: resolved, title: formatStreamingToolTitle(resolved) };
}
