/// model_sheet_body.dart — 模型选择面板的样子 (陶土稿 v5「模型」弹层).
///
/// 数据 (拉哪份列表、当前是谁、选完写到哪) 还在 stage_input.dart 的 openModelSheet 里;
/// 这里只管长相:
///   模型 ··········· 🔍
///   ┌ 思考强度 高 ─────────┐
///   │ [ 关 · 低 · 中 · 高 ] │
///   └──────────────────┘
///   订阅  按量  自己的 Key  本机      (页签)
///   🐋 DeepSeek V4.1 Flash        ✓
///   管理模型 ›
/// 不写价格和倍率, 一行一个模型, 选中只一个墨色细勾 (12-02 简约版)。
library;

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/execution/inference_params_provider.dart';
import '../../../core/local_llm/local_model_catalog.dart';
import '../../../core/local_agent/model_gateway_client.dart' show GatewayModel;
import '../../../shared/clay/clay.dart';
import '../../../shared/widgets/provider_brand_icon.dart';
import 'package:neox_app/core/i18n/tr.dart';

typedef ModelEntry = ({String id, String name, bool isByok, bool payg, double? relativeCost});

class ModelSheetBody extends ConsumerStatefulWidget {
  const ModelSheetBody({
    super.key,
    required this.entries,
    required this.installedLocal,
    required this.currentId,
    required this.phoneContext,
    required this.useDesktopList,
    required this.imageOnly,
    required this.fetchError,
    required this.hasAccounts,
    required this.thinkId,
    required this.showThinking,
    required this.thinkToggleable,
    required this.rowName,
    required this.rowProvider,
    required this.onRetry,
  });

  final List<ModelEntry> entries;
  final List<LocalLlm> installedLocal;
  final String? currentId;
  final bool phoneContext;
  final bool useDesktopList;
  final bool imageOnly;
  final String? fetchError;
  final bool hasAccounts;

  /// 思考跟着哪个模型记 (空 = 没有)
  final String thinkId;

  /// 这条会在手机上跑 (思考只对手机上的对话生效; 电脑会话的思考由电脑管)
  final bool showThinking;
  final bool thinkToggleable;
  final String Function(String id, String name) rowName;
  final String? Function(String id, String name) rowProvider;
  final VoidCallback onRetry;

  static const addKeySentinel = '__add_byok_key__';
  static const loginSentinel = '__login__';
  static const localModelsSentinel = '__local_models__';
  static const manageSentinel = '__manage_models__';

  @override
  ConsumerState<ModelSheetBody> createState() => _ModelSheetBodyState();
}

enum _Src { sub, payg, byok, local }

class _ModelSheetBodyState extends ConsumerState<ModelSheetBody> {
  /// 3.1 两级渐进展开 (#03):
  ///   · Level 1 (_picking == false): 默认只展示当前模型 +「切换 ›」+ 极简单行思考强度 (极低空间占用)
  ///   · Level 2 (_picking == true): 点击当前模型或「切换」平滑展开来源页签、搜索与完整模型列表
  bool _picking = false;
  bool _searching = false;
  bool _thinkingTouched = false;
  String _q = '';
  _Src? _tab;

  @override
  Widget build(BuildContext context) {
    final c = ClayInk.of(context);
    final needle = _q.trim().toLowerCase();
    final visible = needle.isEmpty
        ? widget.entries
        : widget.entries
            .where((m) => m.id.toLowerCase().contains(needle) || m.name.toLowerCase().contains(needle))
            .toList(growable: false);
    final groups = <_Src, List<ModelEntry>>{
      _Src.sub: visible.where((m) => !m.isByok && !m.payg).toList(),
      _Src.payg: visible.where((m) => m.payg).toList(),
      _Src.byok: visible.where((m) => m.isByok).toList(),
    };
    final local = (!widget.imageOnly && kLocalLlmSupported)
        ? widget.installedLocal.where((m) => needle.isEmpty || m.name.toLowerCase().contains(needle)).toList()
        : const <LocalLlm>[];
    final tabs = <_Src>[
      if (groups[_Src.sub]!.isNotEmpty) _Src.sub,
      if (groups[_Src.payg]!.isNotEmpty) _Src.payg,
      if (groups[_Src.byok]!.isNotEmpty || (!widget.useDesktopList && !widget.imageOnly && needle.isEmpty)) _Src.byok,
      if (local.isNotEmpty) _Src.local,
    ];
    final currentSrc = widget.installedLocal.any((m) => m.modelId == widget.currentId)
        ? _Src.local
        : groups.entries.firstWhere((e) => e.value.any((m) => m.id == widget.currentId), orElse: () => const MapEntry(_Src.sub, [])).key;
    final tab = (_tab != null && tabs.contains(_tab)) ? _tab! : (tabs.contains(currentSrc) ? currentSrc : (tabs.isEmpty ? _Src.sub : tabs.first));
    String tabName(_Src t) => switch (t) { _Src.sub => tr('订阅'), _Src.payg => tr('按量'), _Src.byok => tr('自己的 Key'), _Src.local => tr('本机') };

    ref.watch(chatThinkingProvider);
    final level = ref.read(chatThinkingProvider.notifier).level(widget.thinkId);

    final matchedEntry = widget.currentId == null
        ? null
        : widget.entries.where((m) => m.id == widget.currentId).firstOrNull;
    final matchedLocal = widget.currentId == null
        ? null
        : widget.installedLocal.where((m) => m.modelId == widget.currentId).firstOrNull;
    final hasCurrentMatch = matchedEntry != null || matchedLocal != null;
    final canCompact = !widget.imageOnly && widget.fetchError == null && hasCurrentMatch;
    final showCompact = canCompact && !_picking;

  /* 思考强度极简单行 (零伪信号柱 / 零 0.6s 128K 噪音) — 360dp + 1.25× 英文也不溢出 */
  Widget buildThinkingBar(ClayInk c, ThinkLevel level) {
    final opts = <(ThinkLevel, String)>[
      (ThinkLevel.off, tr('关')),
      (ThinkLevel.low, tr('低')),
      (ThinkLevel.medium, tr('中')),
      (ThinkLevel.high, tr('高')),
    ];
    return Padding(
      padding: const EdgeInsets.fromLTRB(20, 12, 16, 10),
      child: Row(
        children: [
          Flexible(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(
                  tr('思考强度'),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(fontSize: 13.5, fontWeight: FontWeight.w500, color: c.grey),
                ),
                if (!widget.thinkToggleable && level == ThinkLevel.off)
                  Text(tr('一直思考'), maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 11, color: c.faint)),
              ],
            ),
          ),
          const SizedBox(width: 10),
          Flexible(
            flex: 2,
            child: Align(
              alignment: Alignment.centerRight,
              child: SingleChildScrollView(
                scrollDirection: Axis.horizontal,
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    for (final (v, label) in opts)
                      Padding(
                        padding: const EdgeInsets.only(left: 4),
                        child: GestureDetector(
                          behavior: HitTestBehavior.opaque,
                          onTap: () {
                            _thinkingTouched = true;
                            ref.read(chatThinkingProvider.notifier).setLevel(widget.thinkId, v);
                          },
                          child: AnimatedContainer(
                            duration: const Duration(milliseconds: 160),
                            curve: Curves.easeOutCubic,
                            constraints: const BoxConstraints(minHeight: 32),
                            padding: const EdgeInsets.symmetric(horizontal: 11, vertical: 4),
                            alignment: Alignment.center,
                            decoration: BoxDecoration(
                              borderRadius: BorderRadius.circular(16),
                              color: v == level
                                  ? (c.frost
                                      ? c.cobalt.withValues(alpha: 0.13)
                                      : c.dark
                                          ? c.cobalt.withValues(alpha: 0.24)
                                          : c.primary)
                                  : Colors.transparent,
                            ),
                            child: Text(
                              label,
                              maxLines: 1,
                              style: TextStyle(
                                fontSize: 13,
                                fontWeight: v == level ? FontWeight.w600 : FontWeight.w500,
                                color: v == level
                                    ? ((c.frost || c.dark) ? c.cobalt : c.onPrimary)
                                    : c.grey,
                              ),
                            ),
                          ),
                        ),
                      ),
                  ],
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }

    if (showCompact) {
      final realId = matchedEntry != null
          ? (matchedEntry.payg ? matchedEntry.id.substring(GatewayModel.paygPrefix.length) : matchedEntry.id)
          : (matchedLocal?.modelId ?? '');
      final title = matchedEntry != null
          ? widget.rowName(realId, matchedEntry.name)
          : matchedLocal!.name;
      final roleLabel = matchedLocal != null
          ? tr('本机模型')
          : matchedEntry!.isByok
              ? (widget.rowProvider(realId, matchedEntry.name) ?? tr('自己的 Key'))
              : matchedEntry.payg
                  ? tr('按量模型')
                  : tr('当前模型');

      return AnimatedSize(
        duration: const Duration(milliseconds: 220),
        curve: Curves.easeOutCubic,
        alignment: Alignment.topCenter,
        child: Column(
          key: const ValueKey('model-sheet-compact'),
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Material(
              type: MaterialType.transparency,
              child: InkWell(
                onTap: () => setState(() => _picking = true),
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(20, 10, 18, 14),
                  child: Row(
                    children: [
                      if (matchedEntry != null)
                        ProviderBrandIcon(id: realId, name: matchedEntry.name, size: 26)
                      else
                        Icon(Icons.memory_rounded, size: 24, color: c.ink),
                      const SizedBox(width: 12),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Text(
                              title,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(fontSize: 16, fontWeight: FontWeight.w600, color: c.ink, height: 1.25),
                            ),
                            const SizedBox(height: 2),
                            Text(
                              roleLabel,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(fontSize: 12.5, color: c.grey, height: 1.25),
                            ),
                          ],
                        ),
                      ),
                      const SizedBox(width: 8),
                      Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Text(
                            tr('切换'),
                            style: TextStyle(fontSize: 14, fontWeight: FontWeight.w500, color: c.cobalt),
                          ),
                          const SizedBox(width: 2),
                          Icon(Icons.chevron_right_rounded, size: 18, color: c.cobalt),
                        ],
                      ),
                    ],
                  ),
                ),
              ),
            ),
            if (widget.showThinking && widget.thinkId.isNotEmpty) ...[
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 20),
                child: Container(height: 0.6, color: c.hairline),
              ),
              buildThinkingBar(c, level),
            ],
            const SizedBox(height: 8),
          ],
        ),
      );
    }

    Widget modelRow(ModelEntry m) {
      final realId = m.payg ? m.id.substring(GatewayModel.paygPrefix.length) : m.id;
      return ClayRow(
        leading: ProviderBrandIcon(id: realId, name: m.name, size: 20),
        title: widget.rowName(realId, m.name),
        selected: m.id == widget.currentId,
        chevron: false,
        minHeight: 46,
        onTap: () {
          /* 仅在本次面板显式调整过思考档时才同步到新选模型，避免覆盖目标模型自己的默认档 */
          if (_thinkingTouched && widget.showThinking && m.id != widget.thinkId) {
            ref.read(chatThinkingProvider.notifier).setLevel(m.id, level);
          }
          Navigator.pop(context, m.id);
        },
      );
    }

    final list = <Widget>[
      if (tab == _Src.local)
        for (final m in local)
          ClayRow(
            title: m.name,
            subtitle: widget.phoneContext ? null : tr('只在「对话」里用'),
            faded: !widget.phoneContext,
            selected: m.modelId == widget.currentId,
            chevron: false,
            minHeight: 46,
            onTap: widget.phoneContext ? () => Navigator.pop(context, m.modelId) : null,
          )
      else ...groups[tab]!.map(modelRow),
      if (tab == _Src.byok && groups[_Src.byok]!.isEmpty && !widget.useDesktopList)
        ClayRow(
          icon: Icons.vpn_key_outlined,
          title: tr('添加自己的 API Key'),
          minHeight: 46,
          onTap: () => Navigator.pop(context, ModelSheetBody.addKeySentinel),
        ),
    ];

    final rows = <Widget>[
      Padding(
        padding: const EdgeInsets.fromLTRB(14, 4, 14, 6),
        child: Row(
          children: [
            if (canCompact)
              ClayRoundButton(
                flat: true,
                size: 36,
                icon: Icons.arrow_back_rounded,
                tooltip: tr('返回'),
                onTap: () => setState(() {
                  _picking = false;
                  _searching = false;
                  _q = '';
                }),
              )
            else
              const SizedBox(width: 10),
            Expanded(
              child: Text(
                widget.imageOnly ? tr('图像模型') : tr('模型'),
                style: TextStyle(fontSize: 19, fontWeight: FontWeight.w700, color: c.ink, height: 1.25),
              ),
            ),
            ClayRoundButton(
              flat: true,
              icon: _searching ? Icons.close_rounded : Icons.search_rounded,
              size: 36,
              tooltip: tr('搜索模型'),
              onTap: () => setState(() {
                _searching = !_searching;
                if (!_searching) _q = '';
              }),
            ),
          ],
        ),
      ),
      if (_searching)
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 0, 16, 6),
          child: ClayField(hint: tr('搜索模型'), icon: Icons.search_rounded, autofocus: true, onChanged: (v) => setState(() => _q = v)),
        ),
      /* 未进入两级压缩态时 (如未选过当前模型), 仍展示单行思考强度 */
      if (!canCompact && widget.showThinking && widget.thinkId.isNotEmpty && needle.isEmpty)
        buildThinkingBar(c, level),
      if (tabs.length > 1)
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 2, 16, 4),
          child: SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            child: Row(children: [
              for (final t in tabs)
                Padding(
                  padding: const EdgeInsets.only(right: 4),
                  child: GestureDetector(
                    behavior: HitTestBehavior.opaque,
                    onTap: () => setState(() => _tab = t),
                    child: AnimatedContainer(
                      duration: const Duration(milliseconds: 160),
                      constraints: const BoxConstraints(minHeight: 30),
                      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 5),
                      alignment: Alignment.center,
                      decoration: BoxDecoration(
                        color: t == tab ? c.fill : const Color(0x00000000),
                        borderRadius: BorderRadius.circular(10),
                      ),
                      child: Text(
                        tabName(t),
                        maxLines: 1,
                        style: TextStyle(fontSize: 13, fontWeight: t == tab ? FontWeight.w600 : FontWeight.w500, color: t == tab ? c.ink : c.grey),
                      ),
                    ),
                  ),
                ),
            ]),
          ),
        ),
      if (needle.isNotEmpty && visible.isEmpty && local.isEmpty)
        Padding(
          padding: const EdgeInsets.fromLTRB(24, 16, 24, 16),
          child: Text(tr('没有匹配「${_q.trim()}」的模型'), style: TextStyle(fontSize: 14, color: c.grey)),
        ),
      if (groups.values.every((g) => g.isEmpty) && !widget.useDesktopList && needle.isEmpty) ...[
        if (widget.fetchError != null)
          ClayRow(icon: Icons.error_outline_rounded, title: widget.fetchError!, subtitle: tr('点一下重新拉取'), danger: true, onTap: widget.onRetry),
        if (widget.hasAccounts)
          ClayRow(icon: Icons.person_outline_rounded, title: tr('登录使用订阅模型'), onTap: () => Navigator.pop(context, ModelSheetBody.loginSentinel)),
      ],
      AnimatedSize(
        duration: const Duration(milliseconds: 200),
        curve: Curves.easeOutCubic,
        alignment: Alignment.topCenter,
        child: Column(key: ValueKey(tab), crossAxisAlignment: CrossAxisAlignment.stretch, children: list),
      ),
      if (!widget.imageOnly)
        Padding(
          padding: const EdgeInsets.fromLTRB(10, 6, 10, 6),
          child: Align(
            alignment: Alignment.centerLeft,
            child: TextButton(
              onPressed: () => Navigator.pop(context, ModelSheetBody.manageSentinel),
              child: Text('${tr('管理模型')} ›', style: TextStyle(fontSize: 13, color: c.grey)),
            ),
          ),
        ),
      const SizedBox(height: 6),
    ];
    return AnimatedSize(
      duration: const Duration(milliseconds: 220),
      curve: Curves.easeOutCubic,
      alignment: Alignment.topCenter,
      child: Padding(
        key: const ValueKey('model-sheet-expanded'),
        padding: const EdgeInsets.symmetric(horizontal: 4),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, mainAxisSize: MainAxisSize.min, children: rows),
      ),
    );
  }
}
