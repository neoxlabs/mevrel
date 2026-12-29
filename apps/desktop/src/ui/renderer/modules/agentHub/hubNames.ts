/** Agent Hub 内置 Agent 的显示名 (不带图片资源, 纯数据模块哪里都能引) —— id 跟主进程 agentHub/catalog.ts 一致 */
export const HUB_NAME: Readonly<Record<string, string>> = {
  claude_code: 'Claude Code',
  codex: 'Codex',
  antigravity: 'Antigravity',
  kimi_code: 'Kimi Code',
  zcode: 'ZCode',
  workbuddy: 'WorkBuddy',
  opencode: 'OpenCode',
  deepseek_harness: 'DeepSeek Harness',
  pi: 'Pi',
};
