import { describe, it, expect } from 'vitest';
import { rebuildAfterSummary } from '../cachedSummaryCompaction.js';
import { COMPACTION_SUMMARY_MARKER } from '../../utils/compression/llmSummarizer.js';
import { buildImageAttachmentMessage } from '../../utils/imageToolResult.js';
import { userVoiceText, findLatestInstructionIndex } from '../../utils/compression/taskAnchor.js';
import type { Message } from '../../types/index.js';

const REPLY_LANG = '<reply-language>本轮所有给用户看的话都用中文。</reply-language>';
const say = (text: string, time: string): Message => ({
  role: 'user',
  content: `${text}\n\n${REPLY_LANG}\n\n<current-time>${time}</current-time>`,
});

let callSeq = 0;
function toolStep(tool = 'execute_shell', output = 'ok '.repeat(400)): Message[] {
  const id = `call_${callSeq++}`;
  return [
    { role: 'assistant', content: '', tool_calls: [{ id, type: 'function', function: { name: tool, arguments: '{}' } }] } as any,
    { role: 'tool', tool_call_id: id, name: tool, content: output } as any,
  ];
}

const FIRST = '去生态环境看看我的需求。';
const LATEST = '你这样吧，测试环境就在这个 Windows 出包机搭建。你看他缺什么，用最小的启动 启动这个 MySQL，就在这一台出包机上部署全套需要的东西';
const MIDDLE = [
  '生产环境',
  '任务备注内容权限 去 ordersys 给我改好。任务看板并入 OA：交办督办单 + 跨部门协同单',
  '那你开始做这个任务看板吧，OA 的新功能 设计好前后的范围，然设计稿',
  '这设计稿太差了 差得离谱，根本都不是我们现在 OA 的样式',
  '还不错，这还差不多 就是卡片化太严重了 嵌套卡片严重',
  '尽量好用简约，然后就可以开始干了，把所有的前后段都干完',
  '那你继续实现移动端和客户端',
  'web 的都干完了吗？部门内和部门外的都做好了吗',
  'okok 的 那你全部代码检查，包括数据看板，按钮、布局自适应都要弄好',
  'win 上面客户端和 web 我都能打开吗',
  '。。。。你直接生产部署完成了是吗？',
  '我怎么没看见新的页面菜单呢 那以后定个规则，不能叫 local。生产打包都是要 prod 开头。',
  '我原本是想让你在出包机启动前后端连测试库，这样不会影响生产',
  '我在想啊 生产直接测试影响范围是什么？',
];

function kydevSession(): Message[] {
  callSeq = 0;
  const msgs: Message[] = [{ role: 'system', content: 'You are Neox.' }];
  msgs.push(say(FIRST, '2026-12-14 周一 21:13'));
  msgs.push(...toolStep('search'));
  MIDDLE.forEach((text, i) => {
    const m = say(text, `2026-12-14 周一 ${21 + Math.floor((i + 16) / 60)}:${String((i * 4 + 16) % 60).padStart(2, '0')}`);
    /* appendReminder 会把提醒就地拼在最后一条 user 消息后面 */
    if (i % 3 === 0) m.content += '\n\n<system-reminder>\n[Performance Notice] execute_shell is slow\n</system-reminder>';
    msgs.push(m);
    msgs.push(...toolStep());
    msgs.push({ role: 'user', content: '<background-task-notification>\n<pid>1</pid>\n</background-task-notification>' });
    msgs.push({ role: 'user', content: '[Plan · 0/6 done] Current step: …' });
    msgs.push(...toolStep());
  });
  msgs.push({ role: 'user', content: `[Post-compact skill restoration — 1 recently used skills]\n\n### Skill: web-page\n${'技能正文'.repeat(3300)}` });
  msgs.push(say(LATEST, '2026-12-15 周二 00:22'));
  for (let i = 0; i < 12; i++) {
    msgs.push(...toolStep('call_tool'));
    msgs.push(buildImageAttachmentMessage('call_tool', [{ label: `第 ${i} 步截图`, mediaType: 'image/png', data: 'AAAA' } as any]));
  }
  msgs.push({ role: 'user', content: '<system-reminder>\n[Performance Notice] execute_shell is slow\n</system-reminder>' });
  return msgs;
}

const recordOf = (messages: Message[]) =>
  String(messages.find(m => String(m.content).startsWith(COMPACTION_SUMMARY_MARKER))!.content);

describe('压缩后的连续性 — 12-15 KYDev 形状', () => {
  it('当前指令是 00:22 那句原话, 不是工具截图附件', () => {
    const session = kydevSession();
    expect(userVoiceText(session[findLatestInstructionIndex(session)])).toBe(LATEST);

    const { messages } = rebuildAfterSummary(session, '## 2. 待办与进度\n修 order-sys 导出, 拉起 8080');
    const voices = messages.map(userVoiceText).filter(Boolean);
    expect(voices).toEqual([LATEST]);
    const record = recordOf(messages);
    expect(record).toContain('以最新一条用户消息为准');
    expect(record).toContain('12-15 00:22 发的');
    expect(record).not.toContain('原始任务');
  });

  it('第一句只作为带时间的原话第 1 条留在记录里, 不单独成一条消息', () => {
    const { messages } = rebuildAfterSummary(kydevSession(), '摘要');
    expect(messages.filter(m => m.role === 'user' && String(m.content).includes(FIRST))).toHaveLength(0);
    expect(recordOf(messages)).toContain(`- [1 · 12-14 21:13 · 会话第一句] ${FIRST}`);
  });

  it('原话列表只有用户的话, 全部逐字, 带时间, 不夹注入', () => {
    const record = recordOf(rebuildAfterSummary(kydevSession(), '摘要').messages);
    const section = record.slice(record.indexOf('## 用户原话'));
    for (const text of MIDDLE) expect(section).toContain(`] ${text}`);
    expect(section).not.toMatch(/\[系统注入\]|<system-reminder>|background-task|\[Plan ·|Post-compact|<reply-language>|<current-time>/);
    expect(section.split('\n').filter(l => l.startsWith('- ['))).toHaveLength(1 + MIDDLE.length);
    expect(section).not.toContain('…');
  });

  it('最新指令之后最近几步原样保留, 工具调用与结果成对', () => {
    const { messages } = rebuildAfterSummary(kydevSession(), '摘要');
    const latestAt = messages.findIndex(m => userVoiceText(m) === LATEST);
    const tail = messages.slice(latestAt + 1);
    expect(tail.length).toBeGreaterThan(0);
    expect(tail[0]!.role).toBe('assistant');
    const calls = tail.flatMap((m: any) => (m.tool_calls ?? []).map((c: any) => c.id));
    const results = tail.filter(m => m.role === 'tool').map((m: any) => m.tool_call_id);
    expect(results).toEqual(calls);
  });

  it('第二次压缩: 上一次的原话原样接过来, 上一次的最新指令进原话, 第一句仍是第 1 条', () => {
    const first = rebuildAfterSummary(kydevSession(), '第一次摘要').messages;
    const later: Message[] = [
      ...first,
      ...toolStep(),
      say('ordersys 也补进测试环境', '2026-12-15 周二 00:50'),
      ...toolStep(),
    ];
    const { messages } = rebuildAfterSummary(later, '第二次摘要');
    const record = recordOf(messages);
    expect(record).toContain(`- [1 · 12-14 21:13 · 会话第一句] ${FIRST}`);
    for (const text of MIDDLE) expect(record).toContain(`] ${text}`);
    expect(record).toContain(`· 12-15 00:22] ${LATEST}`);
    expect(record.split('\n').filter(l => l.startsWith('- ['))).toHaveLength(1 + MIDDLE.length + 1);
    expect(messages.map(userVoiceText).filter(Boolean)).toEqual(['ordersys 也补进测试环境']);
    /* 旧记录被新记录替换, 不并存 */
    expect(messages.filter(m => String(m.content).startsWith(COMPACTION_SUMMARY_MARKER))).toHaveLength(1);
  });
});
