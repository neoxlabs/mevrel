import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('../../utils/voiceStream', () => ({ startVoiceStream: vi.fn() }));
import { micError, minutesPrompt, parseRecordingHistory } from './recorderStore';

describe('录音记录持久化 (审查 #18)', () => {
  it('坏数据 / 缺路径的丢掉, 字段补齐', () => {
    expect(parseRecordingHistory(null)).toEqual([]);
    expect(parseRecordingHistory('not json')).toEqual([]);
    expect(parseRecordingHistory('{"a":1}')).toEqual([]);
    const out = parseRecordingHistory(JSON.stringify([{ path: '/R/会议录音.wav', seconds: '12' }, { path: '' }, null]));
    expect(out).toEqual([{ path: '/R/会议录音.wav', seconds: 12, marks: 0, spans: [], organized: false }]);
  });
  it('老版本记录的 caseDir 读成 dir', () => {
    const out = parseRecordingHistory(JSON.stringify([{ path: '/P/a.wav', caseDir: '/P' }]));
    expect(out[0]).toMatchObject({ path: '/P/a.wav', dir: '/P' });
    expect(out[0]).not.toHaveProperty('caseDir');
  });
});

describe('录音整理来源', () => {
  it('整理指令用录音所在的文件夹, 不用当前对话的', () => {
    const prompt = minutesPrompt({ dir: '/tmp/项目甲', sessionId: 's1', path: '/tmp/项目甲/会议录音.wav', seconds: 60, marks: 0, spans: [], at: 0 });
    expect(prompt).toContain('会议录音');
    expect(prompt).toContain('材料与输出目录：/tmp/项目甲');
    expect(prompt).toContain('会议纪要');
  });
  it('没记文件夹时用录音文件所在目录', () => {
    const prompt = minutesPrompt({ sessionId: null, path: '/r/Recordings/会议录音-20261125-1000.wav', seconds: 5, marks: 0, spans: [], at: 0 });
    expect(prompt).toContain('材料与输出目录：/r/Recordings');
  });
});
afterEach(() => vi.unstubAllGlobals());
function access(status: string) {
  vi.stubGlobal('window', { neox: { recordingMicAccess: async () => ({ status }) } });
}
describe('录音台麦克风错误诊断', () => {
  it('系统已授权，浏览器拒绝时不再误导用户去开启已打开的开关', async () => {
    access('granted');
    const r = await micError({ name: 'NotAllowedError' });
    expect(r.permDenied).toBe(false);
    expect(r.error).toContain('权限已开启');
    expect(r.error).not.toContain('没有麦克风权限');
  });
  it('仅系统明确拒绝才引导去系统设置', async () => {
    access('denied');
    expect((await micError({ name: 'NotAllowedError' })).permDenied).toBe(true);
  });
  it('诊断接口不可达也不编造没有权限', async () => {
    vi.stubGlobal('window', { neox: { recordingMicAccess: async () => { throw Error('ipc'); } } });
    const r = await micError({ name: 'SecurityError' });
    expect(r.permDenied).toBe(false);
    expect(r.error).toContain('重新检测');
  });
  it('设备不存在时给出换麦克风动作', async () => {
    expect((await micError({ name: 'OverconstrainedError' })).error).toContain('换一个');
  });
});
