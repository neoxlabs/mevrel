/* 11-28 晚 安卓遥控第一步: 手机上看电脑里的 Agent (docs/internal/agent-hub/ANDROID-REMOTE-PLAN.md)。
 *
 * 数据 = 桌面桥的 `hub.roster` (跟桌面 Agent 列表同一份, 已瘦身: 不带密钥 / 配置目录)。
 * 结构照桌面列表: 在跑 / 空闲两段, 一行 = logo · 名字 + 在跑 · 套餐标签 | 剩多少; 下拉刷新。只读。 */
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/i18n/tr.dart';
import '../../core/network/ws_client_provider.dart';
import '../../shared/clay/clay.dart';
import 'hub_widgets.dart';

class HubAgent {
  const HubAgent({
    required this.id,
    required this.name,
    required this.installed,
    required this.running,
    required this.sub,
    required this.tier,
    required this.gauge,
    required this.enabled,
    this.updateTo,
  });

  final String id;
  final String name;
  final bool installed;
  final int running;
  final String sub;
  final String? tier;
  final Map<String, dynamic> gauge;
  final bool enabled;
  final String? updateTo;

  factory HubAgent.fromJson(Map<String, dynamic> j) => HubAgent(
        id: '${j['id'] ?? ''}',
        name: '${j['name'] ?? ''}',
        installed: j['installed'] == true,
        running: (j['running'] as num?)?.toInt() ?? 0,
        sub: '${j['sub'] ?? ''}',
        tier: j['tier'] as String?,
        gauge: j['gauge'] is Map ? Map<String, dynamic>.from(j['gauge'] as Map) : const {'kind': 'none'},
        enabled: j['enabled'] != false,
        updateTo: j['update'] is Map ? '${(j['update'] as Map)['latest'] ?? ''}' : null,
      );

  /// 行尾那个数: 剩 % / 余额 / 积分; 没有 = —
  String gaugeText() {
    switch (gauge['kind']) {
      case 'left':
        return '${gauge['percent']}%';
      case 'money':
        final cur = gauge['currency'] == 'CNY' ? '¥' : r'$';
        return '$cur${((gauge['amount'] as num?) ?? 0).toStringAsFixed(2)}';
      case 'credits':
        return '${gauge['remaining']}';
      default:
        return '—';
    }
  }

  bool get low {
    if (gauge['kind'] == 'left') return ((gauge['percent'] as num?) ?? 100) <= 10;
    if (gauge['kind'] == 'money') return ((gauge['amount'] as num?) ?? 1) <= 0;
    return false;
  }
}


final hubRosterProvider = FutureProvider.autoDispose<List<HubAgent>>((ref) async {
  final raw = await ref.read(wsClientProvider.notifier).fetchHubRoster();
  return raw.map(HubAgent.fromJson).toList();
});

class HubPage extends ConsumerWidget {
  const HubPage({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final c = ClayInk.of(context);
    final async = ref.watch(hubRosterProvider);
    final all = async.valueOrNull ?? const <HubAgent>[];
    final installed = all.where((a) => a.installed).toList();
    final run = installed.where((a) => a.running > 0).toList();
    final idle = installed.where((a) => a.running == 0).toList();
    final ups = installed.where((a) => a.updateTo != null).length;

    return Scaffold(
      backgroundColor: c.canvas,
      body: SafeArea(
        child: Column(
          children: [
            ClayTopBar(
              leading: ClayRoundButton(
                flat: true,
                size: 44,
                icon: Icons.arrow_back_rounded,
                tooltip: tr('返回'),
                onTap: () => context.canPop() ? context.pop() : context.go('/'),
              ),
              titleWidget: Text(tr('电脑上的 Agent'), style: TextStyle(fontSize: 20, fontWeight: FontWeight.w700, color: c.ink)),
            ),
            Expanded(
              child: RefreshIndicator(
                onRefresh: () async => ref.refresh(hubRosterProvider.future),
                child: ListView(
                  physics: const AlwaysScrollableScrollPhysics(),
                  /* 左右边距交给 ClayGroup / 段标题自己的 (原来这里再加 16, 卡片离屏幕边 32, 比稿宽一倍) */
                  padding: const EdgeInsets.fromLTRB(0, 4, 0, 24),
                  children: [
                    if (async.isLoading && all.isEmpty)
                      const Padding(padding: EdgeInsets.only(top: 48), child: Center(child: ClaySpinner())),
                    if (async.hasError && all.isEmpty)
                      Padding(
                        padding: const EdgeInsets.only(top: 48),
                        child: Center(child: Text(tr('连不上电脑, 下拉重试'), style: TextStyle(color: c.grey))),
                      ),
                    if (!async.isLoading && !async.hasError && installed.isEmpty)
                      Padding(
                        padding: const EdgeInsets.only(top: 48),
                        child: Center(child: Text(tr('电脑上还没装命令行 Agent'), style: TextStyle(color: c.grey))),
                      ),
                    if (run.isNotEmpty) ...[
                      ClaySectionLabel('${tr('在跑')} ${run.length}'),
                      ClayGroup(dividerIndent: 56, children: [for (final a in run) _AgentRow(a: a)]),
                    ],
                    if (idle.isNotEmpty) ...[
                      ClaySectionLabel('${tr('空闲')} ${idle.length}', trailing: Text(tr('剩余'), style: TextStyle(fontSize: 12, color: c.faint))),
                      ClayGroup(dividerIndent: 56, children: [for (final a in idle) _AgentRow(a: a)]),
                    ],
                    if (ups > 0)
                      Padding(
                        padding: const EdgeInsets.fromLTRB(24, 14, 24, 0),
                        child: Text(tr('$ups 家有新版本, 在电脑上升级'), style: TextStyle(fontSize: 13, color: c.grey)),
                      ),
                  ],
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// 一行 (照稿): logo · 名字 (在跑带三根小竖条) / 套餐签或来源 | 剩多少的细条 + 数
class _AgentRow extends StatefulWidget {
  const _AgentRow({required this.a});
  final HubAgent a;

  @override
  State<_AgentRow> createState() => _AgentRowState();
}

class _AgentRowState extends State<_AgentRow> {
  bool _down = false;

  @override
  Widget build(BuildContext context) {
    final c = ClayInk.of(context);
    final a = widget.a;
    final pct = a.gauge['kind'] == 'left' ? (a.gauge['percent'] as num?) : null;
    final tag = a.tier == null
        ? Text(a.sub, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 12, color: c.grey))
        : _TierTag(label: a.sub, paid: a.tier == 'paid');
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTapDown: (_) => setState(() => _down = true),
      onTapUp: (_) => setState(() => _down = false),
      onTapCancel: () => setState(() => _down = false),
      onTap: () => context.push('/hub/${Uri.encodeComponent(a.id)}?name=${Uri.encodeQueryComponent(a.name)}'),
      child: AnimatedContainer(
        duration: const Duration(milliseconds: 90),
        color: _down ? c.press : const Color(0x00000000),
        constraints: const BoxConstraints(minHeight: 58),
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
        child: Opacity(
          opacity: a.enabled ? 1 : 0.5,
          child: Row(
            children: [
              HubLogo(id: a.id, name: a.name),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(children: [
                      Flexible(child: Text(a.name, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 15, fontWeight: FontWeight.w500, color: c.ink))),
                      if (a.running > 0) const HubEq(),
                    ]),
                    if (a.sub.isNotEmpty) ...[const SizedBox(height: 3), tag],
                  ],
                ),
              ),
              if (pct != null) ...[HubMeter(percent: pct), const SizedBox(width: 10)],
              Text(
                pct != null ? '$pct' : a.gaugeText(),
                style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: a.low ? c.red : (pct != null && pct <= 25 ? c.amberInk : c.ink), fontFeatures: const [FontFeature.tabularFigures()]),
              ),
              if (pct != null) Text('%', style: TextStyle(fontSize: 10, color: c.grey)),
            ],
          ),
        ),
      ),
    );
  }
}

/// 套餐签: 会员 = 琥珀实底 (黑玻璃下近白实底), 免费 = 描边
class _TierTag extends StatelessWidget {
  const _TierTag({required this.label, required this.paid});
  final String label;
  final bool paid;

  @override
  Widget build(BuildContext context) {
    final c = ClayInk.of(context);
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1.5),
      decoration: BoxDecoration(
        color: paid ? (c.dark ? const Color(0xDDECECEC) : c.amberSoft) : null,
        border: paid ? null : Border.all(color: c.faint, width: 0.6),
        borderRadius: BorderRadius.circular(5),
      ),
      child: Text(label, style: TextStyle(fontSize: 11, fontWeight: FontWeight.w600, color: paid ? (c.dark ? const Color(0xFF161616) : c.amberInk) : c.grey)),
    );
  }
}
