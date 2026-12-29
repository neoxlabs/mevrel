/* 11-28 晚 Agent Hub 遥控第一步: 手机上看电脑里的「那一家」—— 桥方法 hub.agent (只读)。
 * 额度: 每个窗口一行 (名字 | 剩 % · 几点重置), 按次数的写 用了 / 一共; 余额 / 积分各一行;
 * 最近会话 (标题 · 项目名 · 几时, 在跑的带记号) 和最近派活 (成败点 · 任务 · 耗时)。 */
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/i18n/tr.dart';
import '../../core/network/ws_client_provider.dart';
import '../../shared/clay/clay.dart';
import 'hub_widgets.dart';

final hubAgentProvider = FutureProvider.autoDispose.family<Map<String, dynamic>, String>((ref, id) async {
  return ref.read(wsClientProvider.notifier).fetchHubAgent(id);
});

String _ago(num ms) {
  final d = DateTime.now().millisecondsSinceEpoch - ms;
  if (d < 60000) return tr('刚刚');
  if (d < 3600000) return tr('%s 分钟前').replaceFirst('%s', '${d ~/ 60000}');
  if (d < 86400000) return tr('%s 小时前').replaceFirst('%s', '${d ~/ 3600000}');
  return tr('%s 天前').replaceFirst('%s', '${d ~/ 86400000}');
}

String _reset(num? at) {
  if (at == null) return '';
  final t = DateTime.fromMillisecondsSinceEpoch(at.toInt());
  return tr('%s 重置').replaceFirst('%s', '${t.month}/${t.day} ${t.hour.toString().padLeft(2, '0')}:${t.minute.toString().padLeft(2, '0')}');
}

class HubAgentPage extends ConsumerWidget {
  const HubAgentPage({super.key, required this.id, required this.name});
  final String id;
  final String name;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final c = ClayInk.of(context);
    final async = ref.watch(hubAgentProvider(id));
    final a = async.valueOrNull;
    final windows = (a?['windows'] as List?)?.whereType<Map>().toList() ?? const [];
    final sessions = (a?['sessions'] as List?)?.whereType<Map>().toList() ?? const [];
    final runs = (a?['runs'] as List?)?.whereType<Map>().toList() ?? const [];
    final balance = a?['balance'] as Map?;
    final credits = a?['credits'] as Map?;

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
                onTap: () => context.canPop() ? context.pop() : context.go('/hub'),
              ),
            ),
            Expanded(
              child: RefreshIndicator(
                onRefresh: () async => ref.refresh(hubAgentProvider(id).future),
                child: ListView(
                  physics: const AlwaysScrollableScrollPhysics(),
                  padding: const EdgeInsets.fromLTRB(0, 0, 0, 24),
                  children: [
                    /* 稿: 大 logo + 名字当页头 (顶栏只留返回) */
                    Padding(
                      padding: const EdgeInsets.fromLTRB(22, 2, 22, 4),
                      child: Row(children: [
                        HubLogo(id: id, name: name, size: 46),
                        const SizedBox(width: 12),
                        Expanded(child: Text(name, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 21, fontWeight: FontWeight.w700, color: c.ink))),
                      ]),
                    ),
                    if (async.isLoading && a == null)
                      const Padding(padding: EdgeInsets.only(top: 48), child: Center(child: ClaySpinner())),
                    if (async.hasError && a == null)
                      Padding(
                        padding: const EdgeInsets.only(top: 48),
                        child: Center(child: Text(tr('连不上电脑, 下拉重试'), style: TextStyle(color: c.grey))),
                      ),
                    if (a != null) ...[
                      ClaySectionLabel(tr('额度')),
                      ClayGroup(dividerIndent: 14, children: [
                        /* 稿: 名字 | 一根长条 | 剩 %; 按次数的照旧写 用了 / 一共 */
                        for (final w in windows)
                          Padding(
                            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 13),
                            child: Row(children: [
                              SizedBox(width: 70, child: Text('${w['label'] ?? ''}', maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 13.5, color: c.ink))),
                              Expanded(child: HubMeter(percent: (w['leftPercent'] as num?) ?? 0, width: double.infinity, height: 6)),
                              const SizedBox(width: 12),
                              SizedBox(
                                width: 56,
                                child: Text(
                                  w['count'] is Map ? '${(w['count'] as Map)['used']} / ${(w['count'] as Map)['total']}' : '${w['leftPercent']}%',
                                  textAlign: TextAlign.right,
                                  style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: ((w['leftPercent'] as num?) ?? 100) <= 10 ? c.red : c.ink, fontFeatures: const [FontFeature.tabularFigures()]),
                                ),
                              ),
                            ]),
                          ),
                        if (balance != null)
                          ClayRow(
                            title: tr('余额'),
                            trailing: Text('${balance['currency'] == 'CNY' ? '¥' : r'$'}${((balance['amount'] as num?) ?? 0).toStringAsFixed(2)}',
                                style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: ((balance['amount'] as num?) ?? 1) <= 0 ? const Color(0xFFC8453D) : c.ink)),
                          ),
                        if (credits != null)
                          ClayRow(title: tr('积分'), trailing: Text('${credits['remaining']} / ${credits['total']}', style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: c.ink))),
                        if (windows.isEmpty && balance == null && credits == null)
                          ClayRow(title: '${a['hint'] ?? tr('查不到额度')}', faded: true),
                      ]),
                      /* 重置时间收到组下一行小灰字 (稿: 「23:00 重置」), 不再每行挂一行副标题 */
                      if (windows.any((w) => w['resetsAt'] != null))
                        Padding(
                          padding: const EdgeInsets.fromLTRB(24, 8, 24, 0),
                          child: Text(
                            windows.where((w) => w['resetsAt'] != null).map((w) => '${w['label']} ${_reset(w['resetsAt'] as num?)}').join(' · '),
                            style: TextStyle(fontSize: 12, color: c.grey),
                          ),
                        ),
                      if (sessions.isNotEmpty) ...[
                        ClaySectionLabel(tr('最近会话')),
                        ClayGroup(children: [
                          for (final s in sessions)
                            ClayRow(
                              title: '${s['title'] ?? ''}',
                              subtitle: [if (s['folder'] != null) '${s['folder']}', _ago((s['lastAt'] as num?) ?? 0)].join(' · '),
                              trailing: s['running'] == true ? ClayChip(label: tr('在跑'), tone: ClayTone.cobalt, dense: true) : null,
                            ),
                        ]),
                      ],
                      if (runs.isNotEmpty) ...[
                        ClaySectionLabel(tr('最近派活')),
                        ClayGroup(children: [
                          for (final r in runs)
                            ClayRow(
                              bead: r['ok'] == true ? c.green : const Color(0xFFC8453D),
                              title: r['task'] == null ? tr('没记下任务') : '${r['task']}',
                              faded: r['task'] == null,
                              subtitle: [
                                '${(((r['durationMs'] as num?) ?? 0) / 1000).round()}s',
                                _ago((r['at'] as num?) ?? 0),
                              ].join(' · '),
                            ),
                        ]),
                      ],
                    ],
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
