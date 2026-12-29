// 11-29 手机 Hub 两页照稿: 用假数据把两页渲染出来, 不溢出、在跑 / 空闲分段、套餐签、剩余条都在。
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:neox_app/features/hub/hub_agent_page.dart';
import 'package:neox_app/features/hub/hub_page.dart';
import 'package:neox_app/features/hub/hub_widgets.dart';

Widget host(Widget child, List<Override> o) => ProviderScope(overrides: o, child: MaterialApp(home: child));

void main() {
  testWidgets('电脑上的 Agent: 在跑 / 空闲两段, 剩余条按剩多少画', (t) async {
    t.view.physicalSize = const Size(1080, 2400);
    t.view.devicePixelRatio = 3;
    addTearDown(t.view.reset);
    final roster = [
      HubAgent.fromJson({'id': 'claude_code', 'name': 'Claude Code', 'installed': true, 'running': 2, 'sub': 'Max', 'tier': 'paid', 'gauge': {'kind': 'left', 'percent': 23}}),
      HubAgent.fromJson({'id': 'codex', 'name': 'Codex', 'installed': true, 'running': 0, 'sub': 'Free', 'tier': 'free', 'gauge': {'kind': 'left', 'percent': 86}, 'update': {'latest': '0.172.0'}}),
      HubAgent.fromJson({'id': 'pi', 'name': 'Pi', 'installed': true, 'running': 0, 'sub': 'a6', 'gauge': {'kind': 'money', 'currency': 'USD', 'amount': 0.49}}),
    ];
    await t.pumpWidget(host(const HubPage(), [hubRosterProvider.overrideWith((ref) async => roster)]));
    await t.pumpAndSettle();
    expect(find.text('Claude Code'), findsOneWidget);
    expect(find.byType(HubEq), findsOneWidget);
    expect(find.byType(HubMeter), findsNWidgets(2));
    expect(find.text(r'$0.49'), findsOneWidget);
    expect(t.takeException(), isNull);
  });

  testWidgets('那一家: 大页头 + 额度长条 + 重置时间收在组下', (t) async {
    t.view.physicalSize = const Size(1080, 2400);
    t.view.devicePixelRatio = 3;
    addTearDown(t.view.reset);
    final now = DateTime.now().millisecondsSinceEpoch;
    final detail = {
      'id': 'claude_code',
      'windows': [
        {'label': '5 小时', 'leftPercent': 23, 'resetsAt': now + 3600000},
        {'label': '每周', 'leftPercent': 61, 'resetsAt': null},
      ],
      'sessions': [{'id': 's', 'title': '重启 dev 客户端对设计稿', 'folder': 'Neox', 'lastAt': now, 'running': true}],
      'runs': [{'at': now, 'ok': true, 'task': '实现命令行入口', 'durationMs': 38000, 'tokens': 53000}],
    };
    await t.pumpWidget(host(const HubAgentPage(id: 'claude_code', name: 'Claude Code'), [hubAgentProvider('claude_code').overrideWith((ref) async => detail)]));
    await t.pumpAndSettle();
    expect(find.byType(HubLogo), findsOneWidget);
    expect(find.byType(HubMeter), findsNWidgets(2));
    expect(find.textContaining('重置'), findsOneWidget);
    expect(t.takeException(), isNull);
  });
}
