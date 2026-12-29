import 'dart:convert';

import 'package:drift/drift.dart' hide isNull, isNotNull;
import 'package:drift/native.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:neox_app/core/session_routing/send_failure_note.dart';
import 'package:neox_app/core/storage/database.dart';
import 'package:neox_app/features/timeline/state/timeline_state.dart';

void main() {
  late AppDatabase db;
  late ProviderContainer container;

  setUp(() {
    db = AppDatabase.forTesting(NativeDatabase.memory());
    container = ProviderContainer(
      overrides: [appDatabaseProvider.overrideWithValue(db)],
    );
  });

  tearDown(() async {
    container.dispose();
    await db.close();
  });

  test('P0-8: desktop client_error uses negative synthetic seq and never pollutes getMaxSeq/getMinSeq', () async {
    const sid = 'desk-session-1';
    await db.sessionEventsDao.insertEvent(
      SessionEventsCompanion(
        sessionId: const Value(sid),
        seq: const Value(5),
        ts: const Value(1000),
        kind: const Value('user_message'),
        payload: Value(jsonEncode({'text': 'hello'})),
      ),
    );

    final errSeq = await writeSendFailureNoteOn(db, sid, message: 'network timeout');
    expect(errSeq, isNotNull);
    expect(errSeq!, lessThan(0));

    // Positive desktop seq bounds remain completely untouched!
    expect(await db.sessionEventsDao.getMaxSeq(sid), 5);
    expect(await db.sessionEventsDao.getMinSeq(sid), 5);

    // Clearing trailing failure notes removes the negative synthetic row too.
    final cleared = await clearTrailingFailureNotesOn(db, sid);
    expect(cleared, isTrue);
    final remaining = await db.sessionEventsDao.getBySessionId(sid);
    expect(remaining.length, 1);
    expect(remaining.first.seq, 5);
  });

  test('P0-9: multi-tool tool_calls payload expands every parallel tool call instead of only tc.first', () async {
    const sid = 'desk-multi-tool';
    await db.sessionEventsDao.insertEvent(
      SessionEventsCompanion(
        sessionId: const Value(sid),
        seq: const Value(1),
        ts: const Value(2000),
        kind: const Value('tool_call'),
        payload: Value(jsonEncode({
          'turn_id': 't1',
          'tool_calls': [
            {
              'id': 'call_1',
              'type': 'function',
              'function': {'name': 'readfile', 'arguments': '{"path":"a.ts"}'},
            },
            {
              'id': 'call_2',
              'type': 'function',
              'function': {'name': 'grep', 'arguments': '{"query":"foo"}'},
            },
            {
              'id': 'call_3',
              'type': 'function',
              'function': {'name': 'execute_shell', 'arguments': '{"command":"ls"}'},
            },
          ],
        })),
      ),
    );

    final sub = container.listen(timelineStateProvider(sid), (_, __) {});
    addTearDown(sub.close);
    await Future<void>.delayed(const Duration(milliseconds: 80));

    final entries = container.read(timelineStateProvider(sid)).entries;
    final tools = entries.where((e) => e.kind == 'tool').toList();
    expect(tools.map((e) => e.toolCallId).toList(), ['call_1', 'call_2', 'call_3']);
    expect(tools.map((e) => e.toolName).toList(), ['readfile', 'grep', 'execute_shell']);
    expect(tools[1].args?['query'], 'foo');
  });

  test('P0-10: applyRunStateChange(running) respects active cancel latch and does not re-enable spinner', () async {
    const sid = 'desk-cancel-latch';
    final sub = container.listen(timelineStateProvider(sid), (_, __) {});
    addTearDown(sub.close);
    await Future<void>.delayed(const Duration(milliseconds: 50));

    final ctrl = container.read(timelineStateProvider(sid).notifier);
    ctrl.applyRunStateChange({'status': 'running', 'updated_at': 100});
    await Future<void>.delayed(const Duration(milliseconds: 50));
    expect(container.read(timelineStateProvider(sid)).agentRunning, isTrue);

    ctrl.markCancelRequested();
    await Future<void>.delayed(const Duration(milliseconds: 50));
    expect(container.read(timelineStateProvider(sid)).agentRunning, isFalse);
    expect(container.read(timelineStateProvider(sid)).streamFrozen, isTrue);

    // Late desktop heartbeat while cancel is still in-flight must NOT turn spinner back on.
    ctrl.applyRunStateChange({'status': 'running', 'updated_at': 200});
    await Future<void>.delayed(const Duration(milliseconds: 50));
    expect(container.read(timelineStateProvider(sid)).agentRunning, isFalse);

    // Authoritative idle cleanly closes the turn and unfreezes stream.
    ctrl.applyRunStateChange({'status': 'idle', 'updated_at': 300});
    await Future<void>.delayed(const Duration(milliseconds: 50));
    expect(container.read(timelineStateProvider(sid)).agentRunning, isFalse);
    expect(container.read(timelineStateProvider(sid)).streamFrozen, isFalse);
  });

  test('P0-7: live streaming arriving before _hydrate completes stays AFTER prepended history', () async {
    const sid = 'desk-hydrate-race';
    await db.sessionEventsDao.insertEvent(
      SessionEventsCompanion(
        sessionId: const Value(sid),
        seq: const Value(1),
        ts: const Value(1000),
        kind: const Value('user_message'),
        payload: Value(jsonEncode({'text': 'old question'})),
      ),
    );
    await db.sessionEventsDao.insertEvent(
      SessionEventsCompanion(
        sessionId: const Value(sid),
        seq: const Value(2),
        ts: const Value(1100),
        kind: const Value('agent_text'),
        payload: Value(jsonEncode({'text': 'old answer', 'turn_id': 't1'})),
      ),
    );

    final sub = container.listen(timelineStateProvider(sid), (_, __) {});
    addTearDown(sub.close);
    // Immediately push live streaming BEFORE async _hydrate finishes!
    container.read(timelineStateProvider(sid).notifier).applyStreaming(
      'agent_text_delta',
      {'turn_id': 't2', 'content': 'brand new live reply'},
    );

    await Future<void>.delayed(const Duration(milliseconds: 100));
    final entries = container.read(timelineStateProvider(sid)).entries;
    expect(entries.map((e) => e.text).toList(), [
      'old question',
      'old answer',
      'brand new live reply',
    ]);
  });
}
