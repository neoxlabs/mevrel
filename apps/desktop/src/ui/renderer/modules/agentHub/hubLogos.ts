/**
 * Agent Hub 内置的本机 Agent → 它家官方 logo (团队看板、成员卡、Hub 页同一份)。
 * id 跟主进程 apps/desktop/src/agentHub/catalog.ts 一致; 团队成员的 model 字段就是这个 id。
 */
import claudeCode from '../../assets/plugin-logos/claude-code.png';
import codex from '../../assets/plugin-logos/codex.svg';
import antigravity from '../../assets/plugin-logos/antigravity.png';
import kimiCode from '../../assets/plugin-logos/kimi-code.svg';
import zcode from '../../assets/plugin-logos/zcode.png';
/* WorkBuddy 官方 App 图标 (11-26 从 WorkBuddy.app 的 icon.icns 转 128px) */
import workbuddy from '../../assets/plugin-logos/workbuddy.png';
import opencode from '../../assets/plugin-logos/opencode.png';
import dsh from '../../assets/plugin-logos/deepseek-harness.svg';
import pi from '../../assets/plugin-logos/pi.svg';

export const HUB_LOGO: Readonly<Record<string, string>> = {
  claude_code: claudeCode,
  codex,
  antigravity,
  kimi_code: kimiCode,
  zcode,
  workbuddy,
  opencode,
  deepseek_harness: dsh,
  pi,
};

export { HUB_NAME } from './hubNames';

export function hubLogo(id?: string): string | undefined {
  return id ? HUB_LOGO[id] : undefined;
}
