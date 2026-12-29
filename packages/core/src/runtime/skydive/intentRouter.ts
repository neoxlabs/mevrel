/**
 * Skydive Intent Router — 0ms local emergency-stop & <10ms fast local command dispatcher
 *
 * Implements SD-005, SD-006, SD-068, SD-167:
 *  - Emergency stop triggers on partial ASR streams with 0ms LLM latency
 *  - Confirmation replies resolve pending sensitive-action prompts via voice
 *  - Mode switches allow mid-session switching between Control / Guide / Ask / Silent
 *  - Fast local commands execute scroll/back/refresh/undo/copy/paste without LLM round-trips
 */

import type {
  FastLocalCommandId,
  SkydiveIntentResult,
  SkydiveMode,
  SkydiveNarrationStyle,
} from './types.js';

function normalizeUtterance(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[，。！？、,.!?;:~…\s]+/g, ' ')
    .trim();
}

/* ────────────────────── 1. Zero-Latency Emergency Stop ────────────────────── */

const EMERGENCY_STOP_EXACT_ZH = [
  '停', '停下', '停一下', '停止', '别动', '不要动', '住手', '先停', '先停下',
  '等一下', '等等', '取消', '算了', '别点了', '别操作了', '暂停', '我来', '让我来',
];

const EMERGENCY_STOP_EXACT_EN = [
  'stop', 'stop it', 'stop now', 'halt', 'freeze', 'wait', 'hold on',
  'cancel', 'abort', 'pause', 'hands off', 'dont touch', "don't touch",
  'let me', 'i got it',
];

const EMERGENCY_STOP_REGEX =
  /(?:^|\s)(?:停下|停止|别动|不要动|住手|别点了|别操作了|暂停一下|stop\s+now|hands\s+off|emergency\s+stop|abort\s+now)(?:$|\s)/i;

/**
 * Designed to run on EVERY partial ASR frame.
 * Must be ultra-fast (<0.1ms) and never produce false positives on normal sentences
 * like "打开停车费表格" or "stop by the store".
 */
export function matchEmergencyStop(raw: string): string | null {
  const norm = normalizeUtterance(raw);
  if (!norm || norm.length > 28) return null;
  const compact = norm.replace(/\s+/g, '');

  for (const phrase of EMERGENCY_STOP_EXACT_ZH) {
    if (compact === phrase || compact.endsWith(phrase) && compact.length <= phrase.length + 2) {
      return phrase;
    }
  }
  for (const phrase of EMERGENCY_STOP_EXACT_EN) {
    if (norm === phrase) return phrase;
  }
  const m = norm.match(EMERGENCY_STOP_REGEX);
  return m ? m[0].trim() : null;
}

/* ────────────────────── 2. Voice Confirmation Replies ────────────────────── */

const CONFIRM_YES_SET = new Set([
  '确认', '确定', '允许', '可以', '好', '好的', '行', '继续', '执行', '同意', '点吧', '发吧',
  'yes', 'yeah', 'yep', 'ok', 'okay', 'confirm', 'allow', 'approve', 'go ahead', 'proceed', 'do it',
]);

const CONFIRM_NO_SET = new Set([
  '取消', '拒绝', '不要', '不行', '别', '不', '算了', '停', '别发', '别点',
  'no', 'nope', 'deny', 'cancel', 'reject', 'abort', 'stop', "don't", 'dont',
]);

export function matchConfirmReply(raw: string): { approved: boolean; matchedPhrase: string } | null {
  const norm = normalizeUtterance(raw);
  if (!norm || norm.length > 20) return null;
  const compact = norm.replace(/\s+/g, '');
  if (CONFIRM_NO_SET.has(compact) || CONFIRM_NO_SET.has(norm)) {
    return { approved: false, matchedPhrase: norm };
  }
  if (CONFIRM_YES_SET.has(compact) || CONFIRM_YES_SET.has(norm)) {
    return { approved: true, matchedPhrase: norm };
  }
  return null;
}

/* ────────────────────── 3. Mode & Narration Switch ────────────────────── */

export function matchModeSwitch(
  raw: string,
): { nextMode?: SkydiveMode; nextNarration?: SkydiveNarrationStyle; matchedPhrase: string } | null {
  const norm = normalizeUtterance(raw);
  if (!norm) return null;

  if (/(?:仅指引|指引模式|指导模式|别点只指给我看|只指给我看|别替我点|guide\s*mode|just\s*show\s*me|point\s*only)/i.test(norm)) {
    return { nextMode: 'guide', matchedPhrase: norm };
  }
  if (/(?:切回操控|操控模式|控制模式|帮我操作|control\s*mode|take\s*control)/i.test(norm)) {
    return { nextMode: 'control', matchedPhrase: norm };
  }
  if (/(?:问答模式|只回答|仅问答|ask\s*mode|qa\s*mode|just\s*answer)/i.test(norm)) {
    return { nextMode: 'ask', matchedPhrase: norm };
  }
  if (/(?:静音模式|别说话|闭嘴|不要播报|silent\s*mode|mute\s*voice|stop\s*talking)/i.test(norm)) {
    return { nextNarration: 'silent', matchedPhrase: norm };
  }
  if (/(?:打开播报|恢复语音|继续说话|unmute\s*voice|concise\s*narration)/i.test(norm)) {
    return { nextNarration: 'concise', matchedPhrase: norm };
  }
  return null;
}

/* ────────────────────── 4. Fast Local OS/Browser Commands ────────────────────── */

interface FastCmdRule {
  command: FastLocalCommandId;
  labelZh: string;
  labelEn: string;
  pattern: RegExp;
}

const FAST_CMD_RULES: FastCmdRule[] = [
  { command: 'scroll_down', labelZh: '向下滚动', labelEn: 'Scroll down', pattern: /^(?:往下滑|向下滑|往下滚|向下滚|滚下去|往下翻|翻下一页|scroll\s*down|page\s*down)$/i },
  { command: 'scroll_up', labelZh: '向上滚动', labelEn: 'Scroll up', pattern: /^(?:往上滑|向上滑|往上滚|向上滚|滚上去|往上翻|翻上一页|scroll\s*up|page\s*up)$/i },
  { command: 'nav_back', labelZh: '返回上一页', labelEn: 'Go back', pattern: /^(?:返回|返回上一页|后退|后退一步|上一页|退回去|go\s*back|back)$/i },
  { command: 'nav_forward', labelZh: '前进', labelEn: 'Go forward', pattern: /^(?:前进|前进一页|下一页|go\s*forward|forward)$/i },
  { command: 'reload', labelZh: '刷新页面', labelEn: 'Reload', pattern: /^(?:刷新|重新加载|刷新一下|reload|refresh)$/i },
  { command: 'undo', labelZh: '撤销', labelEn: 'Undo', pattern: /^(?:撤销|撤回一步|撤回|undo)$/i },
  { command: 'redo', labelZh: '重做', labelEn: 'Redo', pattern: /^(?:重做|恢复撤销|redo)$/i },
  { command: 'copy', labelZh: '复制', labelEn: 'Copy', pattern: /^(?:复制|复制一下|copy|copy\s*that)$/i },
  { command: 'paste', labelZh: '粘贴', labelEn: 'Paste', pattern: /^(?:粘贴|贴上去|paste)$/i },
  { command: 'select_all', labelZh: '全选', labelEn: 'Select all', pattern: /^(?:全选|全部选中|select\s*all)$/i },
  { command: 'new_tab', labelZh: '新建标签页', labelEn: 'New tab', pattern: /^(?:新建标签|新建标签页|开新标签|new\s*tab)$/i },
  { command: 'close_tab', labelZh: '关闭标签页', labelEn: 'Close tab', pattern: /^(?:关闭标签|关闭标签页|关掉这个标签|close\s*tab)$/i },
  { command: 'save', labelZh: '保存', labelEn: 'Save', pattern: /^(?:保存|保存一下|存一下|save|save\s*file)$/i },
  { command: 'screenshot', labelZh: '截屏', labelEn: 'Screenshot', pattern: /^(?:截屏|截图|截个图|take\s*a?\s*screenshot|screenshot)$/i },
  { command: 'switch_app', labelZh: '切换应用', labelEn: 'Switch app', pattern: /^(?:切换应用|上一个应用|切回去|换个窗口|switch\s*app|previous\s*app)$/i },
  { command: 'minimize_window', labelZh: '最小化窗口', labelEn: 'Minimize window', pattern: /^(?:最小化|最小化窗口|收起窗口|minimize|minimize\s*window)$/i },
  { command: 'hide_window', labelZh: '隐藏当前应用', labelEn: 'Hide app', pattern: /^(?:隐藏窗口|隐藏应用|藏起来|hide\s*app|hide\s*window)$/i },
  { command: 'spotlight', labelZh: '打开聚焦搜索', labelEn: 'Open Spotlight', pattern: /^(?:打开聚焦|聚焦搜索|全局搜索|spotlight)$/i },
  { command: 'volume_up', labelZh: '调大音量', labelEn: 'Volume up', pattern: /^(?:大声点|声音大点|调大音量|音量加|volume\s*up|louder)$/i },
  { command: 'volume_down', labelZh: '调小音量', labelEn: 'Volume down', pattern: /^(?:小声点|声音小点|调小音量|音量减|volume\s*down|quieter)$/i },
  { command: 'volume_mute', labelZh: '切换静音', labelEn: 'Toggle mute', pattern: /^(?:系统静音|电脑静音|静音一下|取消静音|mute|unmute)$/i },
  { command: 'play_pause', labelZh: '播放/暂停', labelEn: 'Play / Pause', pattern: /^(?:播放音乐|暂停音乐|继续播放|play\s*music|pause\s*music)$/i },
  { command: 'next_track', labelZh: '下一首', labelEn: 'Next track', pattern: /^(?:下一首|切歌|换一首歌|next\s*song|next\s*track)$/i },
];

/** Pure single-intent desktop app launch aliases (<40ms local `open -a`, 0 LLM tokens) */
const FAST_OPEN_APP_ALIASES: Array<{ match: RegExp; appName: string; labelZh: string }> = [
  { match: /^(?:微信|wechat)$/i, appName: 'WeChat', labelZh: '微信' },
  { match: /^(?:企业微信|wecom)$/i, appName: 'WeCom', labelZh: '企业微信' },
  { match: /^(?:qq)$/i, appName: 'QQ', labelZh: 'QQ' },
  { match: /^(?:chrome|谷歌浏览器|谷歌|浏览器)$/i, appName: 'Google Chrome', labelZh: 'Chrome' },
  { match: /^(?:safari|苹果浏览器)$/i, appName: 'Safari', labelZh: 'Safari' },
  { match: /^(?:访达|finder|文件管理)$/i, appName: 'Finder', labelZh: '访达' },
  { match: /^(?:终端|terminal|命令行)$/i, appName: 'Terminal', labelZh: '终端' },
  { match: /^(?:系统设置|设置|偏好设置|settings|system\s*settings)$/i, appName: 'System Settings', labelZh: '系统设置' },
  { match: /^(?:备忘录|笔记|notes)$/i, appName: 'Notes', labelZh: '备忘录' },
  { match: /^(?:日历|calendar)$/i, appName: 'Calendar', labelZh: '日历' },
  { match: /^(?:计算器|calculator)$/i, appName: 'Calculator', labelZh: '计算器' },
  { match: /^(?:邮件|mail)$/i, appName: 'Mail', labelZh: '邮件' },
  { match: /^(?:音乐|apple\s*music|music)$/i, appName: 'Music', labelZh: '音乐' },
  { match: /^(?:网易云|网易云音乐)$/i, appName: 'NeteaseMusic', labelZh: '网易云音乐' },
  { match: /^(?:钉钉|dingtalk)$/i, appName: 'DingTalk', labelZh: '钉钉' },
  { match: /^(?:飞书|lark|feishu)$/i, appName: 'Lark', labelZh: '飞书' },
  { match: /^(?:vscode|vs\s*code|visual\s*studio\s*code)$/i, appName: 'Visual Studio Code', labelZh: 'VS Code' },
  { match: /^(?:cursor)$/i, appName: 'Cursor', labelZh: 'Cursor' },
  { match: /^(?:slack)$/i, appName: 'Slack', labelZh: 'Slack' },
  { match: /^(?:活动监视器|activity\s*monitor)$/i, appName: 'Activity Monitor', labelZh: '活动监视器' },
];

export function matchFastLocalCommand(
  raw: string,
): { command: FastLocalCommandId; arg?: string; labelZh: string; labelEn: string } | null {
  const norm = normalizeUtterance(raw);
  if (!norm || norm.length > 28) return null;
  const compact = norm.replace(/\s+/g, '');
  for (const rule of FAST_CMD_RULES) {
    if (rule.pattern.test(norm) || rule.pattern.test(compact)) {
      return { command: rule.command, labelZh: rule.labelZh, labelEn: rule.labelEn };
    }
  }
  const openMatch = norm.match(/^(?:帮我)?(?:打开|启动|切到|切换到|呼出|open|launch|switch\s+to)\s*(?:一下)?\s*(.+)$/i);
  if (openMatch) {
    const target = openMatch[1].trim();
    for (const item of FAST_OPEN_APP_ALIASES) {
      if (item.match.test(target) || item.match.test(target.replace(/\s+/g, ''))) {
        return {
          command: 'open_app',
          arg: item.appName,
          labelZh: `已打开${item.labelZh}`,
          labelEn: `Opened ${item.appName}`,
        };
      }
    }
  }
  return null;
}

/* ────────────────────── 5. High-Risk Action Detector ────────────────────── */

const SENSITIVE_ACTION_PATTERN =
  /(?:支付|付款|下单|转账|汇款|结账|买单|删除|清空|格式化|卸载|发送邮件|群发|提交订单|修改密码|授权|导出密钥|pay|checkout|purchase|transfer|wire\s+money|delete\s+all|rm\s+-rf|format\s+disk|send\s+email|submit\s+order|change\s+password|bank)/i;

export function detectSensitiveVoiceAction(summary: string): { sensitive: boolean; reason?: string } {
  const m = summary.match(SENSITIVE_ACTION_PATTERN);
  if (!m) return { sensitive: false };
  return { sensitive: true, reason: `Sensitive operation detected ("${m[0]}")` };
}

/* ────────────────────── 6. Unified Utterance Classifier ────────────────────── */

const VISUAL_QA_PATTERN =
  /^(?:这是什么|屏幕上|这里面|帮我看看|告诉我|总结一下|读一下|为什么|怎么回事|现在是什么|what\s+is|what's\s+on|summarize|explain|read\s+this|why\s+is)/i;

const DEEP_TASK_PATTERN =
  /(?:整理|重构|批量|所有文件|对比分析|写一份报告|做成表格|导出并发送|多步|refactor|batch|analyze\s+all|create\s+a\s+report)/i;

export function classifySkydiveUtterance(
  raw: string,
  ctx: { isConfirming: boolean; isExecuting: boolean; mode: SkydiveMode },
): SkydiveIntentResult {
  const text = raw.trim();
  const stopMatch = matchEmergencyStop(text);
  if (stopMatch) return { kind: 'emergency_stop', matchedPhrase: stopMatch };

  if (ctx.isConfirming) {
    const reply = matchConfirmReply(text);
    if (reply) return { kind: 'confirm_reply', approved: reply.approved, matchedPhrase: reply.matchedPhrase };
  }

  const modeSwitch = matchModeSwitch(text);
  if (modeSwitch) return { kind: 'mode_switch', ...modeSwitch };

  if (ctx.isExecuting) {
    return { kind: 'live_steer', text };
  }

  if (ctx.mode === 'control') {
    const fast = matchFastLocalCommand(text);
    if (fast) return { kind: 'fast_command', ...fast };
  }

  if (ctx.mode === 'ask' || VISUAL_QA_PATTERN.test(text)) {
    return { kind: 'visual_qa', text };
  }

  if (DEEP_TASK_PATTERN.test(text) || text.length >= 60) {
    return { kind: 'deep_task', text };
  }

  return { kind: 'direct_action', text };
}
