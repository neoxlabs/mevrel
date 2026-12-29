// 11-28 晚 Agent Hub 遥控第一步: 解析桌面 hub.roster + 行尾那个数。
import 'package:flutter_test/flutter_test.dart';
import 'package:neox_app/features/hub/hub_page.dart';

void main() {
  test('剩 % / 余额 / 积分 / 没有', () {
    final a = HubAgent.fromJson({'id': 'codex', 'name': 'Codex', 'installed': true, 'running': 0, 'sub': 'Free', 'tier': 'free', 'gauge': {'kind': 'left', 'percent': 86}, 'enabled': true, 'update': {'current': '0.144.5', 'latest': '0.172.0'}});
    expect(a.gaugeText(), '86%');
    expect(a.updateTo, '0.172.0');
    expect(a.low, isFalse);
    final d = HubAgent.fromJson({'id': 'deepseek_harness', 'name': 'DSH', 'installed': true, 'gauge': {'kind': 'money', 'currency': 'CNY', 'amount': 0}});
    expect(d.gaugeText(), '¥0.00');
    expect(d.low, isTrue);
    final w = HubAgent.fromJson({'id': 'workbuddy', 'name': 'WB', 'installed': true, 'gauge': {'kind': 'credits', 'remaining': 1991, 'total': 2000}});
    expect(w.gaugeText(), '1991');
    final k = HubAgent.fromJson({'id': 'kimi_code', 'name': 'Kimi', 'installed': true, 'enabled': false});
    expect(k.gaugeText(), '—');
    expect(k.enabled, isFalse);
  });
}
