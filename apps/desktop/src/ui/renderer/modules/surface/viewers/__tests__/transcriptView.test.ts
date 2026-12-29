/**
 * 录音转写稿 (*.转写.md) 的解析: transcribe_recording 写出来的格式 → 说话人 / 时间 / 正文段落 (11-17)
 */
import { describe, it, expect } from 'vitest';
import { isSegmentedSpeakers, isTranscriptPath, mergeSpeakers, parseMarks, parseTranscript, renameSpeaker } from '../TranscriptView';
import { takeNewSentences } from '../../../recording/recorderStore';
import { formatRecordingNotes } from '../../../../../electron/ipc/recordingHandlers';

const MD = `# 会议录音 · 转写稿

时长 00:14

**说话人1** \`00:00\`
张先生，你好！我们先过一下上个月的进度。

**说话人2** \`00:06\`
我们2024年3月上线了420个门店，数据都在表里，
还有几家没接入。

**说话人1** \`01:02:05\`
好。
`;

describe('转写稿解析', () => {
  it('只认 .转写.md', () => {
    expect(isTranscriptPath('/a/会议录音.转写.md')).toBe(true);
    expect(isTranscriptPath('/a/会议纪要.md')).toBe(false);
    expect(isTranscriptPath(undefined)).toBe(false);
  });

  it('标题 / 时长 / 每段的说话人、起点秒数、多行正文', () => {
    const t = parseTranscript(MD)!;
    expect(t.title).toBe('会议录音');
    expect(t.duration).toBe('00:14');
    expect(t.segments.map((s) => [s.speaker, s.at])).toEqual([['说话人1', 0], ['说话人2', 6], ['说话人1', 3725]]);
    expect(t.segments[1]!.text).toBe('我们2024年3月上线了420个门店，数据都在表里，\n还有几家没接入。');
  });

  it('读不出段落 → null (交回普通 Markdown)', () => {
    expect(parseTranscript('# 随便一篇\n\n正文')).toBeNull();
  });

  it('改说话人名: 只改段首名字, 正文里同样的字不动', () => {
    const out = renameSpeaker(MD, '说话人1', '陈经理');
    expect(parseTranscript(out)!.segments.map((s) => s.speaker)).toEqual(['陈经理', '说话人2', '陈经理']);
    expect(renameSpeaker('**说话人1** `00:00`\n说话人1说的话', '说话人1', '陈经理')).toBe('**陈经理** `00:00`\n说话人1说的话');
  });

  it('现场记录里的重点标记', () => {
    const notes = '# x · 现场记录\n\n## 标记的重点\n\n- `00:01:05` 2023年7月发过照片\n- `00:02:00` (标记)\n\n## 现场字幕\n\n`00:00:01` 你好';
    expect(parseMarks(notes)).toEqual([{ at: 65, note: '2023年7月发过照片' }, { at: 120, note: '' }]);
  });

  it('主进程写出的现场记录能读回重点标记', () => {
    const notes = formatRecordingNotes('会议录音-20261125-1000', 130, { marks: [{ at: 65, note: '定预算' }] });
    expect(parseMarks(notes)).toEqual([{ at: 65, note: '定预算' }]);
  });
});

describe('分段说话人合并 (审查 #29)', () => {
  const md = '# 周会 · 转写稿\n\n**第1段·说话人1** `00:00`\n先说进度。\n\n**第2段·说话人2** `30:00`\n继续说进度。\n\n**第2段·说话人1** `30:10`\n补充风险。\n';
  it('认出分段编号', () => {
    expect(isSegmentedSpeakers(['第1段·说话人1', '第2段·说话人2'])).toBe(true);
    expect(isSegmentedSpeakers(['说话人1', '主持人'])).toBe(false);
  });
  it('并入已有名字 = 同一个人, 正文不动', () => {
    const out = mergeSpeakers(md, ['第2段·说话人2'], '第1段·说话人1');
    expect(parseTranscript(out)!.segments.map((s) => s.speaker)).toEqual(['第1段·说话人1', '第1段·说话人1', '第2段·说话人1']);
    expect(out).toContain('继续说进度。');
  });
});

describe('现场录音: 累计字幕拆成句', () => {
  it('只交出以句末标点结尾的完整句, 剩下的是还在说的半句', () => {
    const a = takeNewSentences('您好。请问您是哪年开始欠物业费的？二零二三', 0);
    expect(a.sentences).toEqual(['您好。', '请问您是哪年开始欠物业费的？']);
    expect(a.partial).toBe('二零二三');
    /* 末尾那句后面还没接新字: 可能是停顿时临时补的句号, 先不定稿; 收尾 (final) 才落 */
    const b = takeNewSentences('您好。请问您是哪年开始欠物业费的？二零二三年六月以后。', a.consumed);
    expect(b.sentences).toEqual([]);
    expect(b.partial).toBe('二零二三年六月以后。');
    const c = takeNewSentences('您好。请问您是哪年开始欠物业费的？二零二三年六月以后。', a.consumed, true);
    expect(c.sentences).toEqual(['二零二三年六月以后。']);
    expect(c.partial).toBe('');
  });

  it('定稿后前文被规整 (加空格 / 数字改写), 按上一句原文重新定位, 不丢字不出光标点', () => {
    const a = takeNewSentences('大家好，我叫张三。预算定在二0万元。他说', 0);
    expect(a.sentences).toEqual(['大家好，我叫张三。', '预算定在二0万元。']);
    /* 识别把「二0万」规整成「20万」、前面加了空格: 按字数记的位置会错开一个字 */
    const b = takeNewSentences('大家好，我叫张三。预算定在 20 万元。他说时间紧？我想问问', a.consumed, false, '预算定在二0万元。');
    expect(b.sentences).toEqual(['他说时间紧？']);
    expect(b.partial).toBe('我想问问');
    const c = takeNewSentences('他说时间紧？？我想问问。现在', b.consumed, false, b.last);
    expect(c.sentences.every((s) => /[\p{L}\p{N}]/u.test(s))).toBe(true);
  });

  it('停顿时临时冒出的句号被改写掉, 不切出半句 (真机「…3月1日，我。」)', () => {
    const t1 = takeNewSentences('大家好，我叫张三，2024年3月1日，我。', 0);
    expect(t1.sentences).toEqual([]);
    const t2 = takeNewSentences('大家好，我叫张三，2024年3月1日，我们把首期预算定在20万元。表格上', t1.consumed);
    expect(t2.sentences).toEqual(['大家好，我叫张三，2024年3月1日，我们把首期预算定在20万元。']);
    expect(t2.partial).toBe('表格上');
  });
});

describe('现场记录文件', () => {
  it('标记按时间排, 字幕带时刻', () => {
    const md = formatRecordingNotes('会议录音-20261117-1030', 75, {
      captions: [{ at: 1, text: '您好。' }],
      marks: [{ at: 70, note: '后' }, { at: 5, note: '先' }],
    });
    expect(md).toContain('- `00:00:05` 先\n- `00:01:10` 后');
    expect(md).toContain('`00:00:01` 您好。');
    expect(md).toContain('时长 00:01:15');
  });
});
