/// mobile_ux_and_lan_fixes_test.dart — 回归验证三项实拍修复:
///   1. Timeline 重试状态原地融入「思考中」行，不另挂悬浮药丸、不同时出现两个 spinner
///   2. 消息页 3.1 重构：语义分类 + 同日连续重复系统通知自动折叠 + 简报拆条排版
///   3. BYOK「云端 Key」页在远程连接态展示可点击的「切同 Wi-Fi」而非灰死按钮
library;

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:neox_app/core/byok/byok_store.dart';
import 'package:neox_app/core/network/ws_client_provider.dart';
import 'package:neox_app/core/notifications/inbox.dart';
import 'package:neox_app/core/storage/database.dart';
import 'package:neox_app/features/inbox/inbox_page.dart';
import 'package:neox_app/features/settings/providers_page.dart';
import 'package:neox_app/features/timeline/state/timeline_state.dart';
import 'package:neox_app/features/timeline/widgets/timeline_message_list.dart';
import 'package:neox_app/shared/clay/clay.dart';
import 'package:neox_app/shared/theme/theme_mode_provider.dart';

import 'support/mobile_test_support.dart';

Future<void> _settleFlush() => Future<void>.delayed(const Duration(milliseconds: 60));

class _StubWsController extends WsClientController {
  _StubWsController(super.ref, WsClientState initialState) {
    state = initialState;
  }

  int upgradeCalls = 0;

  @override
  Future<bool> tryUpgradeToLan({
    String? deviceId,
    bool refreshConnectivity = true,
    bool fetchRemoteHints = true,
    bool forceCheckLocalInterface = false,
  }) async {
    upgradeCalls += 1;
    return false;
  }
}

void main() {
  group('1. Timeline 重试态原地替代「思考中」', () {
    testWidgets('stream_retry 到达后思考中原地变为重试文案，且全程只有 1 个 spinner', (tester) async {
      phoneViewport(tester);
      mockConnectivity(online: true);
      final prefs = await testPrefs();
      final db = newTestDb();
      addTearDown(db.close);
      const sid = 'phone-retry-inline';

      final container = ProviderContainer(
        overrides: [
          sharedPreferencesProvider.overrideWithValue(prefs),
          appDatabaseProvider.overrideWithValue(db),
          timelineStateProvider(sid)
              .overrideWith((ref) => TimelineStateController.ephemeral(ref, sid)),
        ],
      );
      addTearDown(container.dispose);

      await tester.pumpWidget(
        UncontrolledProviderScope(
          container: container,
          child: const MaterialApp(
            home: Scaffold(
              body: TimelineMessageList(sessionId: sid),
            ),
          ),
        ),
      );
      await tester.pump();

      final ctl = container.read(timelineStateProvider(sid).notifier);
      ctl.markAgentStarting();
      await tester.pump(const Duration(milliseconds: 80));

      expect(find.text('思考中'), findsOneWidget);
      expect(find.byType(ClaySpinner), findsOneWidget);

      /* 网络波动自动重试：原地替换，不再另起一个悬浮组件 */
      ctl.applyStreaming('stream_retry', {
        'turn_id': 't1',
        'attempt': 1,
        'max_retries': 2,
        'is_network_error': true,
      });
      await tester.pump(const Duration(milliseconds: 80));
      /* 等 AnimatedSwitcher 完成切入 */
      await tester.pump(const Duration(milliseconds: 260));

      expect(find.text('网络波动 · 第 1/2 次重试'), findsOneWidget);
      expect(find.text('思考中'), findsNothing);
      expect(find.byType(ClaySpinner), findsOneWidget);

      /* 取消请求时必须一并清掉 retry 态，避免残留 */
      ctl.markCancelRequested();
      await tester.pump(const Duration(milliseconds: 80));
      expect(container.read(timelineStateProvider(sid)).retry, isNull);

      /* 模拟桌面确认中断收口，清掉 12s 取消闩计时器 */
      ctl.applyStreaming('session_interrupted', {'turn_id': 't1'});
      await tester.pump(const Duration(milliseconds: 80));

      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pump(const Duration(milliseconds: 300));
    });

    test('markAgentStarting / markAgentIdle 清理残留 retry 状态', () async {
      final db = newTestDb();
      addTearDown(db.close);
      const sid = 'phone-retry-clear';
      final container = ProviderContainer(
        overrides: [appDatabaseProvider.overrideWithValue(db)],
      );
      addTearDown(container.dispose);

      final ctl = container.read(timelineStateProvider(sid).notifier);
      await _settleFlush();
      ctl.markAgentStarting();
      ctl.applyStreaming('stream_retry', {
        'turn_id': 't1',
        'attempt': 1,
        'max_retries': 2,
        'is_network_error': true,
      });
      await _settleFlush();
      expect(container.read(timelineStateProvider(sid)).retry, isNotNull);

      ctl.markAgentIdle();
      await _settleFlush();
      expect(container.read(timelineStateProvider(sid)).retry, isNull);
    });
  });

  group('2. 消息页语义分类与连续重复通知折叠', () {
    test('classifyInboxItem 区分简报、系统调度与普通通知', () {
      expect(
        classifyInboxItem(InboxItem(id: '1', kind: 'alert', title: '路由分配已自动调整', body: '本轮改了 3 条路由的档位/权重 (模式 auto)', ts: 1)),
        InboxCategory.system,
      );
      expect(
        classifyInboxItem(InboxItem(id: '2', kind: 'alert', title: '早上好 · 今天 3 件事', body: 'a；b；c', ts: 2)),
        InboxCategory.brief,
      );
      expect(
        classifyInboxItem(InboxItem(id: '3', kind: 'wait', title: '等待确认', body: '', ts: 3, sessionId: 's1')),
        InboxCategory.wait,
      );
      expect(
        classifyInboxItem(InboxItem(id: '4', kind: 'agent', title: 'PPT 已做好', body: '', ts: 4, sessionId: 's2')),
        InboxCategory.agent,
      );
    });

    test('groupInboxItemsForDisplay 折叠同日连续重复通知而不折叠不同标题或会话事件', () {
      final now = DateTime(2026, 12, 22, 23, 0);
      int t(int h, int m) => DateTime(2026, 12, 22, h, m).millisecondsSinceEpoch;
      final items = [
        InboxItem(id: 'a1', kind: 'alert', title: '路由分配已自动调整', body: '本轮改了 3 条', ts: t(22, 40)),
        InboxItem(id: 'a2', kind: 'alert', title: '路由分配已自动调整', body: '本轮改了 4 条', ts: t(22, 9)),
        InboxItem(id: 'a3', kind: 'alert', title: '路由分配已自动调整', body: '本轮改了 11 条', ts: t(21, 39)),
        InboxItem(id: 'a4', kind: 'alert', title: '路由分配已自动调整', body: '本轮改了 3 条', ts: t(21, 9)),
        InboxItem(id: 'b1', kind: 'alert', title: '早上好 · 今天 3 件事', body: '114 天没联系妈妈；75 天没联系小王；早点休息', ts: t(21, 0)),
      ];
      final groups = groupInboxItemsForDisplay(items, now: now);
      expect(groups, hasLength(1));
      expect(groups.first.entries, hasLength(2));
      expect(groups.first.entries.first.count, 4);
      expect(groups.first.entries.first.latest.id, 'a1');
      expect(groups.first.entries.last.count, 1);
      expect(groups.first.entries.last.latest.id, 'b1');
    });

    test('splitBriefBullets 将分号分隔的简报拆成条目', () {
      expect(
        splitBriefBullets('114 天没和妈妈联系了；75 天没和小王联系了；早点休息'),
        ['114 天没和妈妈联系了', '75 天没和小王联系了', '早点休息'],
      );
      expect(splitBriefBullets('普通一句话通知'), isEmpty);
    });

    testWidgets('InboxPage 折叠 4 条路由通知为 1 行并带 ×4 角标', (tester) async {
      phoneViewport(tester);
      await testPrefs();
      await InboxStore.instance.clear();
      final now = DateTime.now();
      int minsAgo(int m) => now.subtract(Duration(minutes: m)).millisecondsSinceEpoch;
      await InboxStore.instance.add(kind: 'alert', title: '早上好 · 今天 3 件事', body: '给妈妈打电话；早点睡', ts: minsAgo(90));
      await InboxStore.instance.add(kind: 'alert', title: '路由分配已自动调整', body: '本轮改了 3 条路由的档位/权重 (模式 auto)', ts: minsAgo(60));
      await InboxStore.instance.add(kind: 'alert', title: '路由分配已自动调整', body: '本轮改了 4 条路由的档位/权重 (模式 auto)', ts: minsAgo(30));
      await InboxStore.instance.add(kind: 'alert', title: '路由分配已自动调整', body: '本轮改了 11 条路由的档位/权重 (模式 auto)', ts: minsAgo(10));
      await InboxStore.instance.add(kind: 'alert', title: '路由分配已自动调整', body: '本轮改了 3 条路由的档位/权重 (模式 auto)', ts: minsAgo(1));

      await tester.pumpWidget(
        const ProviderScope(
          child: MaterialApp(home: InboxPage()),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('路由分配已自动调整'), findsOneWidget);
      expect(find.text('×4'), findsOneWidget);
      expect(find.text('早上好 · 今天 3 件事'), findsOneWidget);

      /* 点开折叠项可查看同日全部记录 */
      await tester.tap(find.text('路由分配已自动调整'));
      await tester.pumpAndSettle();
      expect(find.text('同日记录'), findsOneWidget);
      expect(find.text('删除这 4 条'), findsOneWidget);

      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pump();
      await InboxStore.instance.clear();
    });
  });

  group('3. ProvidersPage 远程连接态支持一键切回同 Wi-Fi 导入 BYOK', () {
    testWidgets('远程连接态展示「切同 Wi-Fi」并自动触发一次探测', (tester) async {
      phoneViewport(tester);
      mockConnectivity(online: true);
      final prefs = await testPrefs();
      late _StubWsController stub;
      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            sharedPreferencesProvider.overrideWithValue(prefs),
            byokStoreProvider.overrideWith((_) => ByokStore()),
            wsClientProvider.overrideWith((ref) {
              stub = _StubWsController(
                ref,
                const WsClientState(
                  connection: WsConnectionState.connected,
                  transport: WsTransport.cloudRelay,
                  activeDesktopDeviceId: 'desk-1',
                ),
              );
              return stub;
            }),
          ],
          child: const MaterialApp(home: ProvidersPage()),
        ),
      );
      await tester.pump(const Duration(milliseconds: 100));
      await tester.pumpAndSettle();

      expect(stub.upgradeCalls, greaterThanOrEqualTo(1));
      expect(find.text('当前为远程连接，需同 Wi-Fi 直连'), findsOneWidget);
      expect(find.text('切同 Wi-Fi'), findsOneWidget);

      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pump();
    });
  });
}
