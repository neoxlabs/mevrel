import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:neox_app/core/network/ws_client_provider.dart';
import 'package:neox_app/core/notifications/agent_notifier.dart';
import 'package:neox_app/core/notifications/inbox.dart';
import 'package:neox_app/core/notifications/notify_prefs.dart';
import 'package:neox_app/core/storage/database.dart';
import 'package:neox_app/features/inbox/inbox_page.dart';
import 'package:neox_app/features/settings/devices_page.dart';
import 'package:neox_app/features/timeline/widgets/common.dart';
import 'package:neox_app/features/timeline/widgets/error_view.dart';
import 'package:neox_app/shared/widgets/neox_notice_card.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  group('4.3.3 notification pipeline & preferences', () {
    test('InboxStore.ingest preserves session_id, request_id, desktop_id and maps action kinds', () async {
      SharedPreferences.setMockInitialValues({});
      await InboxStore.instance.clear();

      final added = await InboxStore.instance.ingest([
        {
          'kind': 'alert',
          'title': 'MacBook Air · 运行命令',
          'body': r'$ git push origin main',
          'ts': 1766400001000,
          'data': {
            'neox_action': 'agent_approval',
            'session_id': 'sess-42',
            'desktop_id': 'mac-1',
            'request_id': 'req-99',
          },
        },
        {
          'kind': 'alert',
          'title': '任务跑完了',
          'body': '「周报」已完成',
          'ts': 1766400002000,
          'data': {
            'neox_action': 'agent_done',
            'session_id': 'sess-77',
          },
        },
        {
          'kind': 'alert',
          'title': '早上好 · 今天 3 件事',
          'body': 'A；B；C',
          'ts': 1766400003000,
          'data': {
            'neox_action': 'pilot_brief',
          },
        },
      ]);

      expect(added.length, 3);
      final waitItem = added.firstWhere((e) => e.sessionId == 'sess-42');
      expect(waitItem.kind, 'wait');
      expect(waitItem.desktopId, 'mac-1');
      expect(waitItem.requestId, 'req-99');
      expect(waitItem.action, 'agent_approval');

      final doneItem = added.firstWhere((e) => e.sessionId == 'sess-77');
      expect(doneItem.kind, 'agent');

      final briefItem = added.firstWhere((e) => e.action == 'pilot_brief');
      expect(briefItem.kind, 'reminder');
      await InboxStore.instance.clear();
    });

    test('NotifyPrefs defaults NotifyKind.ops to false while keeping core kinds true', () async {
      SharedPreferences.setMockInitialValues({});
      NotifyPrefs.attach(await SharedPreferences.getInstance());

      expect(NotifyPrefs.enabled(NotifyKind.ops), isFalse);
      expect(NotifyPrefs.enabled(NotifyKind.waiting), isTrue);
      expect(NotifyPrefs.enabled(NotifyKind.done), isTrue);
      expect(NotifyPrefs.enabled(NotifyKind.pilot), isTrue);

      await NotifyPrefs.set(NotifyKind.ops, true);
      expect(NotifyPrefs.enabled(NotifyKind.ops), isTrue);
    });

    test('AgentNotifier suppresses top notice card when already viewing that session or inbox, and fires when away', () async {
      SharedPreferences.setMockInitialValues({});
      NotifyPrefs.attach(await SharedPreferences.getInstance());
      await InboxStore.instance.clear();
      NeoxNoticeCard.clearAll();

      final notifier = AgentNotifier();
      /* 正在看 sess-A（位于 '/'）→ 绝不弹顶部通知 */
      AgentNotifier.currentRouteGetter = () => '/';
      AgentNotifier.currentSessionIdGetter = () => 'sess-A';
      notifier.approvalNeeded('sess-A', 'run_shell', requestId: 'r1', commandPreview: r'$ ls');
      expect(NeoxNoticeCard.current.value, isNull);

      /* 停在 /inbox → 不重复弹顶部浮卡 */
      AgentNotifier.currentRouteGetter = () => '/inbox';
      AgentNotifier.currentSessionIdGetter = () => null;
      notifier.approvalNeeded('sess-A', 'run_shell', requestId: 'r2', commandPreview: r'$ ls');
      expect(NeoxNoticeCard.current.value, isNull);

      /* 切到 /settings（不在该会话界面）→ 弹出极简浮空通知卡 */
      AgentNotifier.currentRouteGetter = () => '/settings';
      AgentNotifier.currentSessionIdGetter = () => null;
      notifier.approvalNeeded('sess-A', 'run_shell', requestId: 'r3', commandPreview: r'$ ls', deviceName: 'MacBook Air');
      expect(NeoxNoticeCard.current.value, isNotNull);
      expect(NeoxNoticeCard.current.value!.title, 'MacBook Air · 运行命令');

      NeoxNoticeCard.clearAll();
      AgentNotifier.currentRouteGetter = null;
      AgentNotifier.currentSessionIdGetter = null;
      await InboxStore.instance.clear();
    });
  });

  group('4.3.3 NeoxNoticeCardLayer compact floating capsule', () {
    testWidgets('renders approval capsule and executes inline approve callback', (tester) async {
      NeoxNoticeCard.clearAll();
      var approved = false;

      await tester.pumpWidget(
        const MaterialApp(
          home: NeoxNoticeCardLayer(
            child: Scaffold(body: SizedBox.expand()),
          ),
        ),
      );

      NeoxNoticeCard.show(
        kind: NoticeCardKind.approval,
        title: 'MacBook Air · 运行命令',
        subtitle: r'$ pnpm build',
        dedupKey: 'approval-req-1',
        monoSubtitle: true,
        onApprove: () async {
          approved = true;
          return true;
        },
        onReject: () async => true,
      );
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 250));

      expect(find.text('MacBook Air · 运行命令'), findsOneWidget);
      expect(find.text(r'$ pnpm build'), findsOneWidget);

      await tester.tap(find.byIcon(Icons.check_rounded));
      await tester.pump();
      expect(approved, isTrue);
      expect(find.text('已允许'), findsOneWidget);

      await tester.pump(const Duration(seconds: 1));
      NeoxNoticeCard.clearAll();
      await tester.pump();
    });
  });

  group('4.3.3 ConnectionBanner & ErrorEnvelopeCard fixes', () {
    testWidgets('ConnectionBanner error state is tappable and invokes onRetry', (tester) async {
      var retried = false;
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: ConnectionBanner(
              state: WsConnectionState.error,
              msg: 'timeout',
              onRetry: () => retried = true,
            ),
          ),
        ),
      );

      await tester.tap(find.byType(ConnectionBanner));
      await tester.pump();
      expect(retried, isTrue);
    });

    testWidgets('ErrorEnvelopeCard promotes first line as title when ❌ prefix is absent', (tester) async {
      await tester.pumpWidget(
        const MaterialApp(
          home: Scaffold(
            body: ErrorEnvelopeCard(
              raw: '当前模型不支持看图\n\n💡 Suggestion: 请切换到支持视觉的模型',
            ),
          ),
        ),
      );

      expect(find.text('当前模型不支持看图'), findsOneWidget);
      expect(find.text('错误'), findsNothing);
    });
  });

  group('4.3.3 Devices offline folding & duplicate name disambiguation', () {
    PairedDesktop desktop(String id, String name, {int? lastConnectedAt}) => PairedDesktop(
          id: id.hashCode,
          deviceId: id,
          deviceName: name,
          deviceToken: 'tok-$id',
          lastSeenLanIp: '192.168.1.2',
          lastSeenLanPort: 4321,
          lastConnectedAt: lastConnectedAt,
          pairedAt: 1766400000000,
        );

    test('partitions active/online/used desktops ahead of never-connected offline ghosts', () {
      final list = [
        desktop('win-1', 'JDMCVMPHIYKSSVX'),
        desktop('mac-1', 'Kimberly MacBook Air', lastConnectedAt: 1766400100000),
        desktop('win-2', 'JDMCVMPHIYKSSVX'),
        desktop('win-3', 'DESKTOP-07LLJV4'),
      ];

      final split = partitionDevicesForDisplay(
        list,
        activeDeviceId: 'mac-1',
        isConnected: true,
        preferredDeviceId: null,
        isOnline: (id) => id == 'mac-1',
      );

      expect(split.primary.map((d) => d.deviceId).toList(), ['mac-1']);
      expect(split.staleOffline.length, 3);

      final counts = <String, int>{};
      for (final d in list) {
        final n = d.deviceName ?? '';
        counts[n] = (counts[n] ?? 0) + 1;
      }
      expect(disambiguatedDeviceTitle(list[0], counts), 'JDMCVMPHIYKSSVX #in-1');
      expect(disambiguatedDeviceTitle(list[1], counts), 'Kimberly MacBook Air');
      expect(disambiguatedDeviceTitle(list[2], counts), 'JDMCVMPHIYKSSVX #in-2');
    });
  });

  group('4.3.3 Inbox 2.0 category filter', () {
    testWidgets('filters messages by category pills cleanly', (tester) async {
      SharedPreferences.setMockInitialValues({});
      NotifyPrefs.attach(await SharedPreferences.getInstance());
      await InboxStore.instance.clear();
      final now = DateTime.now().millisecondsSinceEpoch;
      await InboxStore.instance.add(kind: 'wait', title: 'Mac · 运行命令', body: 'ls', sessionId: 's1', ts: now);
      await InboxStore.instance.add(kind: 'alert', title: '路由分配已自动调整', body: '本轮改了 3 条路由', ts: now - 1000);

      await tester.pumpWidget(const ProviderScope(child: MaterialApp(home: InboxPage())));
      await tester.pumpAndSettle();

      expect(find.text('Mac · 运行命令'), findsOneWidget);
      expect(find.text('路由分配已自动调整'), findsOneWidget);

      await tester.tap(find.text('系统'));
      await tester.pumpAndSettle();
      expect(find.text('Mac · 运行命令'), findsNothing);
      expect(find.text('路由分配已自动调整'), findsOneWidget);

      await InboxStore.instance.clear();
      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pumpAndSettle();
    });
  });
}
