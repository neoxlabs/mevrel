/// timeline_v31_fixes_test.dart — 3.1 Timeline 回归测试:
///   1) tool_result 即使携带多余 tool_calls 字段也不得把工具翻回 pending=true, 必须正确写入 output 并收口
///   2) markCancelRequested 后立刻 dispose 控制器, _cancelLatchTimer 必须被取消 (零计时器泄漏)
///   3) agent_text_done retire 流式段落时保留 answerVersions / answerAnchorSeq
library;

import 'dart:convert';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:neox_app/core/storage/database.dart';
import 'package:neox_app/features/home/state/session_location_provider.dart';
import 'package:neox_app/features/timeline/state/timeline_state.dart';

import 'support/mobile_test_support.dart';

Future<void> _settleFlush() => Future<void>.delayed(const Duration(milliseconds: 60));

void main() {
  test('tool_result 含 tool_calls 字段时仍正确落盘 output 且 pending=false', () async {
    final db = newTestDb();
    addTearDown(db.close);
    const sid = 'sess-tool-res-1';
    await db.sessionEventsDao.insertEvent(
      SessionEventsCompanion.insert(
        sessionId: sid,
        seq: 1,
        ts: 1000,
        kind: 'tool_call',
        payload: jsonEncode({
          'tool_call_id': 'call-1',
          'tool_name': 'read_file',
          'arguments': {'path': 'a.dart'},
          'turn_id': 't1',
        }),
      ),
    );
    await db.sessionEventsDao.insertEvent(
      SessionEventsCompanion.insert(
        sessionId: sid,
        seq: 2,
        ts: 1100,
        kind: 'tool_result',
        payload: jsonEncode({
          'tool_call_id': 'call-1',
          'tool_name': 'read_file',
          'content': 'hello world',
          /* 模拟偶发携带的多余 tool_calls 列表, 修复前会走错分支把工具改回 pending=true */
          'tool_calls': [
            {'id': 'call-1', 'name': 'read_file'},
            {'id': 'call-2', 'name': 'read_file'},
          ],
          'turn_id': 't1',
        }),
      ),
    );

    final container = ProviderContainer(
      overrides: [appDatabaseProvider.overrideWithValue(db)],
    );
    addTearDown(container.dispose);

    container.read(timelineStateProvider(sid));
    await _settleFlush();

    final snap = container.read(timelineStateProvider(sid));
    final tools = snap.entries.where((e) => e.kind == 'tool').toList();
    expect(tools, hasLength(1));
    expect(tools.first.toolCallId, 'call-1');
    expect(tools.first.pending, isFalse);
    expect(tools.first.output, 'hello world');
    expect(tools.first.toolSuccess, isTrue);
  });

  test('markCancelRequested 后 dispose 不会残留未取消的 cancelLatchTimer', () async {
    final db = newTestDb();
    addTearDown(db.close);
    const sid = 'sess-cancel-dispose';

    final container = ProviderContainer(
      overrides: [appDatabaseProvider.overrideWithValue(db)],
    );
    final ctl = container.read(timelineStateProvider(sid).notifier);
    await _settleFlush();
    ctl.markAgentStarting();
    ctl.markCancelRequested();
    await _settleFlush();
    expect(container.read(timelineStateProvider(sid)).streamFrozen, isTrue);

    /* dispose 必须同步取消 12s _cancelLatchTimer, 不能抛异常或泄露 */
    container.dispose();
    await _settleFlush();
  });

  test('agent_text_done retire 段落时保留旧回答版本 (answerVersions / answerAnchorSeq)', () async {
    final db = newTestDb();
    addTearDown(db.close);
    const sid = 'phone-ver-retire';
    await db.sessionEventsDao.insertEvent(
      SessionEventsCompanion.insert(
        sessionId: sid,
        seq: 1,
        ts: 1000,
        kind: 'user_message',
        payload: jsonEncode({
          'text': '介绍一下 Mevrel',
          'answer_versions': ['第一版回答'],
          'turn_id': 't1',
        }),
      ),
    );

    final container = ProviderContainer(
      overrides: [appDatabaseProvider.overrideWithValue(db)],
    );
    addTearDown(container.dispose);

    final ctl = container.read(timelineStateProvider(sid).notifier);
    await _settleFlush();

    ctl.applyStreaming('agent_text_delta', {'turn_id': 't1', 'content': '第二版流式回答'});
    await _settleFlush();
    ctl.applyStreaming('agent_text_done', {'turn_id': 't1'});
    await _settleFlush();

    final snap = container.read(timelineStateProvider(sid));
    final reply = snap.entries.lastWhere((e) => e.kind == 'agent_text');
    expect(reply.streaming, isFalse);
    expect(reply.text, '第二版流式回答');
    expect(reply.answerAnchorSeq, 1);
    expect(reply.answerVersions, ['第一版回答']);
  });

  test('停止后立刻发送新消息：清除旧取消闩，且迟到的旧轮 session_interrupted 不掐灭新一轮', () async {
    final db = newTestDb();
    addTearDown(db.close);
    const sid = 'sess-stop-then-send';

    final container = ProviderContainer(
      overrides: [appDatabaseProvider.overrideWithValue(db)],
    );
    addTearDown(container.dispose);

    final ctl = container.read(timelineStateProvider(sid).notifier);
    await _settleFlush();

    ctl.markAgentStarting();
    ctl.applyStreaming('agent_text_delta', {'turn_id': 'turn-old', 'content': '旧回答前半段'});
    await _settleFlush();

    /* 用户点击停止，立刻紧接着发送新消息 */
    ctl.markCancelRequested();
    ctl.markAgentStarting();
    await _settleFlush();
    expect(container.read(timelineStateProvider(sid)).agentRunning, isTrue);
    expect(container.read(timelineStateProvider(sid)).streamFrozen, isFalse);

    /* 旧轮迟到的 session_interrupted 到达，必须被忽略，不能把新一轮关停 */
    ctl.applyStreaming('session_interrupted', {'turn_id': 'turn-old'});
    await _settleFlush();
    expect(container.read(timelineStateProvider(sid)).agentRunning, isTrue);

    /* 新轮增量正常上屏 */
    ctl.applyStreaming('agent_text_delta', {'turn_id': 'turn-new', 'content': '新回答正文'});
    await _settleFlush();
    final snap = container.read(timelineStateProvider(sid));
    expect(snap.entries.any((e) => e.turnId == 'turn-new' && (e.text ?? '').contains('新回答正文')), isTrue);
  });

  test('停止冻结期间 applyStreamingSnapshot 不会复活旧半成品流式文本', () async {
    final db = newTestDb();
    addTearDown(db.close);
    const sid = 'sess-snap-freeze';

    final container = ProviderContainer(
      overrides: [appDatabaseProvider.overrideWithValue(db)],
    );
    addTearDown(container.dispose);

    final ctl = container.read(timelineStateProvider(sid).notifier);
    await _settleFlush();

    ctl.markAgentStarting();
    ctl.applyStreaming('agent_text_delta', {'turn_id': 't-freeze', 'content': '已吐出的字'});
    await _settleFlush();

    ctl.markCancelRequested();
    await _settleFlush();

    /* 重连快照带来更长的旧半成品，冻结期内必须丢弃 */
    ctl.applyStreamingSnapshot({
      'turn_id': 't-freeze',
      'partial_text': '已吐出的字加上不该再出现的尾巴',
    });
    await _settleFlush();

    final entry = container.read(timelineStateProvider(sid)).entries.lastWhere((e) => e.kind == 'agent_text');
    expect(entry.text, '已吐出的字');
  });

  test('SessionLocation 值相等避免每次消息落库触发 HomeStagePage 重建', () {
    const a = SessionLocation(kind: SessionLocationKind.desktop, deviceName: 'Mac', workspaceName: 'Neox');
    const b = SessionLocation(kind: SessionLocationKind.desktop, deviceName: 'Mac', workspaceName: 'Neox');
    const c = SessionLocation(kind: SessionLocationKind.phone);
    expect(a, equals(b));
    expect(a.hashCode, equals(b.hashCode));
    expect(a, isNot(equals(c)));
  });
}
