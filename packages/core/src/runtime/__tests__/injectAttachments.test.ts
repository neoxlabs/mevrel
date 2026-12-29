import { describe, it, expect } from 'vitest';
import { InjectedMessageQueue, injectionTextForModel } from '../injectedMessageQueue.js';
import { prepareTaskInputText } from '../agentRuntimeHostHelpers.js';
import type { HostAttachment } from '../runtimeTypes.js';

const prepare = (text: string, attachments: HostAttachment[]) => prepareTaskInputText(text, { attachments });

describe('插话带文件附件', () => {
  it('解析过的文档 (file_id): 给模型的文字带上 read_document 提示和原件路径', () => {
    const out = injectionTextForModel({
      text: '看看这个账号',
      attachments: [{ id: 'd1', type: 'file', name: 'acct.json', data: '', fileId: 'f-123', path: '/tmp/acct.json' } as HostAttachment],
    }, prepare);
    expect(out.startsWith('看看这个账号')).toBe(true);
    expect(out).toContain('[已上传文档: acct.json]');
    expect(out).toContain('file_id=f-123');
    expect(out).toContain('path=/tmp/acct.json');
  });

  it('读成文字的小文件: 全文拼进去', () => {
    const out = injectionTextForModel({
      text: '按这个改',
      attachments: [{ id: 'd2', type: 'file', name: 'note.txt', data: 'hello world' }],
    }, prepare);
    expect(out).toContain('[已上传文档: note.txt]');
    expect(out).toContain('hello world');
  });

  it('没带附件: 原样就是用户打的字', () => {
    expect(injectionTextForModel({ text: '只有文字' }, prepare)).toBe('只有文字');
    expect(injectionTextForModel({ text: '只有文字', attachments: [] }, prepare)).toBe('只有文字');
  });

  it('run-end drain 发给界面的 user_message_injected 只带用户打的字 (气泡里不出现文档全文)', () => {
    const q = new InjectedMessageQueue();
    q.push({ text: '看看这个', timestamp: new Date(), when: 'turn-end', attachments: [{ id: 'd3', type: 'file', name: 'a.txt', data: 'SECRET-BODY' }] });
    const events: any[] = [];
    const drained = q.drainForContinue((e) => events.push(e));
    const injected = events.find((e) => e.type === 'user_message_injected');
    expect(injected.text).toBe('看看这个');
    expect(drained[0]!.attachments?.[0]?.name).toBe('a.txt');
    expect(injectionTextForModel(drained[0]!, prepare)).toContain('SECRET-BODY');
  });
});
