/**
 * appSkillPacks — 内置 8 大高频桌面应用可插拔技能包 (CU-136 ~ CU-145)
 *
 * 自动注册进 computerExtensionRegistry，并在操作对应应用时由 computerAppNotes 动态注入
 * 快捷键与交互特性提示，大幅减少 DeepSeek V4.1 Flash 的盲试与模型往返。
 */

import { computerExtensionRegistry, type AppSkillPack } from './computerExtensionRegistry.js';

export const BUILTIN_APP_SKILL_PACKS: AppSkillPack[] = [
  {
    id: 'builtin-pack-finder',
    pluginName: 'computer-use',
    name: 'macOS Finder / 文件管理器',
    appMatch: /finder|访达|explorer/i,
    priority: 20,
    shortcuts: { goFolder: 'cmd+shift+g', newFolder: 'cmd+shift+n', rename: 'return', search: 'cmd+f', preview: 'space' },
    note: 'Finder tips: use Cmd+Shift+G to jump straight to any folder path instead of clicking through nested directories; Return renames selected item; Cmd+Shift+N creates folder.',
  },
  {
    id: 'builtin-pack-vscode',
    pluginName: 'computer-use',
    name: 'VS Code / Cursor / Windsurf',
    appMatch: /visual studio code|vscode|cursor|windsurf|code/i,
    priority: 20,
    shortcuts: { commandPalette: 'cmd+shift+p', quickOpen: 'cmd+p', searchAll: 'cmd+shift+f', save: 'cmd+s', terminal: 'ctrl+`' },
    note: 'IDE tips: prefer Command Palette (Cmd+Shift+P) or Quick Open (Cmd+P) to trigger any action in 1 step instead of hunting tiny toolbar icons.',
  },
  {
    id: 'builtin-pack-wechat',
    pluginName: 'computer-use',
    name: '微信 / 企业微信 / QQ',
    appMatch: /wechat|微信|wecom|企业微信|qq/i,
    priority: 25,
    shortcuts: { search: 'cmd+f', send: 'return' },
    note: 'Chat app tips: use Cmd+F to jump directly to a contact/group; conversation rows appear as Text elements (click row center by id); the small chevron beside 发送 is 「发送菜单」, not 发送.',
  },
  {
    id: 'builtin-pack-lark',
    pluginName: 'computer-use',
    name: '飞书 / Lark / 钉钉 / Slack',
    appMatch: /飞书|lark|feishu|dingtalk|钉钉|slack/i,
    priority: 25,
    shortcuts: { quickJump: 'cmd+k', search: 'cmd+f' },
    note: 'Workspace chat tips: press Cmd+K to jump straight to any channel, doc, or colleague; prefer set_value or clipboard paste for multi-line messages.',
  },
  {
    id: 'builtin-pack-wps-office',
    pluginName: 'computer-use',
    name: 'WPS / Microsoft Office / Keynote',
    appMatch: /wps|wpp|演示文稿|表格|文字文稿|excel|word|powerpoint|keynote|pages|numbers/i,
    priority: 25,
    shortcuts: { save: 'cmd+s', find: 'cmd+f', undo: 'cmd+z' },
    note: 'Office/WPS tips: on Windows target the DOCUMENT window title (not the WPS launcher); keep Save As dialogs inside the same app target; prefer Cmd/Ctrl+S over ribbon menus.',
  },
  {
    id: 'builtin-pack-figma',
    pluginName: 'computer-use',
    name: 'Figma / Sketch / Design Tools',
    appMatch: /figma|sketch|photoshop|blender/i,
    priority: 20,
    shortcuts: { quickActions: 'cmd+/', zoomFit: 'shift+1', export: 'cmd+shift+e' },
    note: 'Canvas design app: AX tree is sparse (axBlind). Use Cmd+/ (Quick Actions) for menu commands, or computer_snapshot({annotate:true, grid:true}) / region zoom for exact canvas clicks.',
  },
  {
    id: 'builtin-pack-notes',
    pluginName: 'computer-use',
    name: '备忘录 / Notion / Obsidian',
    appMatch: /notes|备忘录|notion|obsidian/i,
    priority: 15,
    shortcuts: { newNote: 'cmd+n', search: 'cmd+f', quickSwitch: 'cmd+p' },
    note: 'Notes tips: Cmd+N creates a fresh note immediately; use set_value for fast body writing.',
  },
  {
    id: 'builtin-pack-mail',
    pluginName: 'computer-use',
    name: 'Mail / Outlook / 邮箱客户端',
    appMatch: /mail|outlook|thunderbird|spark|网易邮箱|foxmail/i,
    priority: 15,
    shortcuts: { compose: 'cmd+n', reply: 'cmd+r', send: 'cmd+shift+d' },
    note: 'Mail tips: always double-check recipient and ask user confirmation before clicking Send.',
  },
];

let registered = false;
export function ensureBuiltinAppSkillPacks(): void {
  if (registered) return;
  registered = true;
  for (const pack of BUILTIN_APP_SKILL_PACKS) {
    computerExtensionRegistry.registerAppPack(pack);
  }
}

ensureBuiltinAppSkillPacks();
