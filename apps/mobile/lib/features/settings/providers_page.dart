/// providers_page.dart — BYOK「我的模型 Key」管理页.
///
/// 零账号核心入口 — 跟桌面 onboarding「接入模型」步同一心智:
///   选厂商 → 贴 Key → 探活 (顺带拉厂商模型列表) → 勾模型 → 完成.
///
/// 结构:
///   - 空态: 说明卡 + 厂商 preset 网格
///   - 列表态: provider 卡 (名称/协议/模型数/开关) + 添加按钮
///   - 添加/编辑: 全屏 bottom sheet, 三步 (Key → 探活 → 选模型)
library;

import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/byok/byok_models.dart';
import '../../core/byok/byok_service.dart';
import '../../core/byok/byok_store.dart';
import '../../core/errors/friendly_error.dart';
import '../../core/network/ws_client_provider.dart';
import '../../shared/clay/clay.dart';
import '../../shared/theme/neox_tokens.dart';
import 'settings_ui.dart';
import 'package:neox_app/core/i18n/tr.dart';

class ProvidersPage extends ConsumerStatefulWidget {
  const ProvidersPage({super.key});

  @override
  ConsumerState<ProvidersPage> createState() => _ProvidersPageState();
}

class _ProvidersPageState extends ConsumerState<ProvidersPage> {
  bool _switchingToLan = false;

  @override
  void initState() {
    super.initState();
    /* 从蜂窝切到 Wi-Fi 后进来导 BYOK Key 时, 若仍停留在远程连接, 进页即静默探测并切到最快同 Wi-Fi 直连 */
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      final ws = ref.read(wsClientProvider);
      if (ws.connection == WsConnectionState.connected &&
          ws.transport == WsTransport.cloudRelay) {
        unawaited(_tryUpgradeToLan(auto: true));
      }
    });
  }

  Future<void> _tryUpgradeToLan({required bool auto}) async {
    if (_switchingToLan) return;
    setState(() => _switchingToLan = true);
    try {
      final ok = await ref
          .read(wsClientProvider.notifier)
          .tryUpgradeToLan(
            refreshConnectivity: true,
            forceCheckLocalInterface: true,
          );
      if (!mounted) return;
      if (!auto) {
        if (ok) {
          await _importFromDesktop(context, ref);
        } else {
          ScaffoldMessenger.of(context).showSnackBar(
            SnackBar(
              content: Text(tr('未探测到同 Wi-Fi 电脑，请确认与电脑在同一局域网且未开启代理拦截局域网')),
            ),
          );
        }
      }
    } finally {
      if (mounted) setState(() => _switchingToLan = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final providers = ref.watch(byokStoreProvider);
    final ws = ref.watch(wsClientProvider);
    final canImportDesktop =
        ws.transport == WsTransport.lan &&
        ws.connection == WsConnectionState.connected;
    final connectedViaRelay =
        ws.transport == WsTransport.cloudRelay &&
        ws.connection == WsConnectionState.connected;

    return SettingsFrame(
      title: tr('云端 Key'),
      body: ListView(
        padding: const EdgeInsets.only(bottom: NeoxSpace.xxl),
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(
              NeoxSpace.lg,
              NeoxSpace.sm,
              NeoxSpace.lg,
              NeoxSpace.md,
            ),
            child: _ImportFromDesktopCard(
              enabled: canImportDesktop,
              connectedViaRelay: connectedViaRelay,
              switchingToLan: _switchingToLan,
              onImport: () => _importFromDesktop(context, ref),
              onSwitchToLan: () => _tryUpgradeToLan(auto: false),
            ),
          ),
          if (providers.isEmpty)
            const _EmptyHero()
          else ...[
            /* 3.1 收进单块通透无框玻璃组, 告别逐条厚卡堆叠 */
            SettingsGroup(
              title: tr('已接入的服务商'),
              children: [
                for (final p in providers) _ProviderRow(provider: p),
              ],
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(NeoxSpace.lg, NeoxSpace.sm, NeoxSpace.lg, NeoxSpace.xs),
              child: ClaySlab(
                radius: 18,
                onTap: () => showAddProviderSheet(context),
                padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 14),
                child: Row(
                  mainAxisAlignment: MainAxisAlignment.center,
                  children: [
                    Icon(Icons.add_rounded, size: 19, color: ClayInk.of(context).cobalt),
                    const SizedBox(width: 6),
                    Text(
                      tr('添加厂商'),
                      style: TextStyle(
                        fontSize: 14.5,
                        fontWeight: FontWeight.w600,
                        color: ClayInk.of(context).cobalt,
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ],
        ],
      ),
    );
  }
}

Future<void> _importFromDesktop(BuildContext context, WidgetRef ref) async {
  final confirmed = await showDialog<bool>(
    context: context,
    builder: (ctx) => AlertDialog(
      title: Text(tr('从电脑导入 Provider')),
      content: Text(
        tr('将把已配对电脑上的 API Key 同步到本机安全区。'
        '仅在同 Wi-Fi 直连时可用，不会经过云端。'),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(ctx).pop(false),
          child: Text(tr('取消')),
        ),
        FilledButton(
          onPressed: () => Navigator.of(ctx).pop(true),
          child: Text(tr('导入')),
        ),
      ],
    ),
  );
  if (confirmed != true || !context.mounted) return;

  showDialog<void>(
    context: context,
    barrierDismissible: false,
    builder: (_) => const Center(
      child: Card(
        child: Padding(
          padding: EdgeInsets.all(NeoxSpace.lg),
          child: SizedBox(
            width: 28,
            height: 28,
            child: CircularProgressIndicator(strokeWidth: 2.5),
          ),
        ),
      ),
    ),
  );

  try {
    final exported = await ref
        .read(wsClientProvider.notifier)
        .exportDesktopProviders();
    final result = await ref
        .read(byokStoreProvider.notifier)
        .upsertFromDesktop(exported.providers);
    if (!context.mounted) return;
    Navigator.of(context, rootNavigator: true).pop(); // dismiss progress
    final skipped = exported.skippedCount;
    final msg = result.added == 0 && result.updated == 0
        ? (skipped > 0
              ? tr('电脑上没有可导入的 chat Provider（已跳过 $skipped 项）')
              : tr('电脑上没有可导入的 Provider'))
        : tr('已导入 ${result.added} 个，更新 ${result.updated} 个'
              '${skipped > 0 ? '（跳过 $skipped）' : ''}');
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(msg)));
  } catch (e) {
    if (!context.mounted) return;
    Navigator.of(context, rootNavigator: true).pop();
    ScaffoldMessenger.of(
      context,
    ).showSnackBar(SnackBar(content: Text(friendlyError(e))));
  }
}

class _ImportFromDesktopCard extends StatelessWidget {
  const _ImportFromDesktopCard({
    required this.enabled,
    required this.connectedViaRelay,
    required this.switchingToLan,
    required this.onImport,
    required this.onSwitchToLan,
  });

  final bool enabled;
  final bool connectedViaRelay;
  final bool switchingToLan;
  final VoidCallback onImport;
  final VoidCallback onSwitchToLan;

  @override
  Widget build(BuildContext context) {
    final c = ClayInk.of(context);
    final subtitle = enabled
        ? tr('同步电脑上的 Key')
        : switchingToLan
            ? tr('正在切换至同 Wi-Fi 直连…')
            : connectedViaRelay
                ? tr('当前为远程连接，需同 Wi-Fi 直连')
                : tr('需同 Wi-Fi');
    return ClaySlab(
      radius: 20,
      padding: const EdgeInsets.fromLTRB(16, 13, 14, 13),
      child: Row(
        children: [
          Icon(
            Icons.laptop_mac_outlined,
            size: 22,
            color: enabled || connectedViaRelay ? c.ink : c.grey,
          ),
          const SizedBox(width: 13),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  tr('从电脑导入'),
                  style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: c.ink),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                ),
                const SizedBox(height: 2),
                Text(
                  subtitle,
                  style: TextStyle(fontSize: 12.5, color: c.grey),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                ),
              ],
            ),
          ),
          const SizedBox(width: 10),
          if (switchingToLan)
            const Padding(
              padding: EdgeInsets.symmetric(horizontal: 10),
              child: ClaySpinner(size: 16),
            )
          else if (enabled)
            ClayButton(
              label: tr('导入'),
              kind: ClayButtonKind.ink,
              size: ClayButtonSize.small,
              onTap: onImport,
            )
          else if (connectedViaRelay)
            ClayButton(
              label: tr('切同 Wi-Fi'),
              kind: ClayButtonKind.clay,
              size: ClayButtonSize.small,
              onTap: onSwitchToLan,
            )
          else
            ClayButton(
              label: tr('导入'),
              kind: ClayButtonKind.clay,
              size: ClayButtonSize.small,
              onTap: null,
            ),
        ],
      ),
    );
  }
}

// ════════════════════════════════════════════════════════════════
//  空态 — 说明 + preset 网格
// ════════════════════════════════════════════════════════════════
class _EmptyHero extends StatelessWidget {
  const _EmptyHero();

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    return Padding(
      padding: const EdgeInsets.fromLTRB(
        NeoxSpace.xl,
        NeoxSpace.xs,
        NeoxSpace.xl,
        NeoxSpace.md,
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          /* 这里原来是「用自己的 API Key」headlineSmall 二级大标题 + 三行说明。
           * 页面标题已经是「我的模型 Key」, 再来一个同义的二级标题纯属重复;
           * 说明缩成一行 —— 第一次来的人需要知道"Key 存在本机", 之后每次来它都是噪音。 */
          Text(
            tr('Key 只存在本机，直连厂商计费。'),
            style: theme.textTheme.bodyMedium?.copyWith(
              color: scheme.onSurfaceVariant,
              height: 1.5,
            ),
          ),
          const SizedBox(height: NeoxSpace.lg),
          _PresetGrid(
            onPick: (preset) => showAddProviderSheet(context, preset: preset),
          ),
        ],
      ),
    );
  }
}

class _PresetGrid extends StatelessWidget {
  const _PresetGrid({required this.onPick});
  final void Function(ByokPreset) onPick;

  @override
  Widget build(BuildContext context) {
    final c = ClayInk.of(context);
    return Wrap(
      spacing: 10,
      runSpacing: 10,
      children: [
        for (final p in kByokPresets)
          ClaySlab(
            radius: 999,
            onTap: () => onPick(p),
            padding: const EdgeInsets.symmetric(horizontal: 15, vertical: 10),
            child: Text(
              p.name,
              style: TextStyle(fontSize: 13.5, fontWeight: FontWeight.w500, color: c.ink),
            ),
          ),
      ],
    );
  }
}

// ════════════════════════════════════════════════════════════════
//  Provider 行 (收进单块玻璃组)
// ════════════════════════════════════════════════════════════════
class _ProviderRow extends ConsumerWidget {
  const _ProviderRow({required this.provider});
  final ByokProviderConfig provider;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final protocolLabel = switch (provider.protocol) {
      ByokProtocol.anthropic => 'Anthropic',
      ByokProtocol.gemini => 'Gemini',
      ByokProtocol.openaiCompat => tr('OpenAI 兼容'),
    };
    return SettingsRow(
      leading: Icons.vpn_key_outlined,
      title: provider.name,
      subtitle: tr('$protocolLabel · ${provider.models.length} 个模型 · Key ${maskKey(provider.apiKey)}'),
      onTap: () => showAddProviderSheet(context, editing: provider),
      trailing: SettingsSwitch(
        value: provider.enabled,
        onChanged: (v) => ref.read(byokStoreProvider.notifier).update(provider.copyWith(enabled: v)),
      ),
    );
  }
}

String maskKey(String key) {
  if (key.length <= 8) return '••••';
  return '${key.substring(0, 4)}…${key.substring(key.length - 4)}';
}

// ════════════════════════════════════════════════════════════════
//  添加 / 编辑 sheet
// ════════════════════════════════════════════════════════════════
Future<void> showAddProviderSheet(
  BuildContext context, {
  ByokPreset? preset,
  ByokProviderConfig? editing,
}) {
  return showClaySheet<void>(
    context,
    scrollable: false,
    builder: (_) => _ProviderForm(preset: preset, editing: editing),
  );
}

class _ProviderForm extends ConsumerStatefulWidget {
  const _ProviderForm({this.preset, this.editing});
  final ByokPreset? preset;
  final ByokProviderConfig? editing;

  @override
  ConsumerState<_ProviderForm> createState() => _ProviderFormState();
}

class _ProviderFormState extends ConsumerState<_ProviderForm> {
  late ByokPreset _preset;
  late final TextEditingController _name;
  late final TextEditingController _baseUrl;
  late final TextEditingController _apiKey;
  late final TextEditingController _manualModel;

  bool _probing = false;
  String? _probeError;

  /// 探活拿回的厂商模型列表 (可空).
  List<String> _probedModels = const [];

  /// 已勾选模型.
  late final Set<String> _selected;

  /// 模型过滤词 (OpenRouter 探活返回 300+ 个, 全平铺手机滚不完).
  String _modelFilter = '';
  static const int _kMaxModelChips = 30;

  bool get _isEditing => widget.editing != null;

  @override
  void initState() {
    super.initState();
    final e = widget.editing;
    _preset =
        widget.preset ??
        (e == null
            ? kByokPresets.first
            : kByokPresets.firstWhere(
                (p) => p.protocol == e.protocol && p.baseUrl == e.baseUrl,
                orElse: () => kByokPresets.last /* custom */,
              ));
    _name = TextEditingController(text: e?.name ?? _preset.name);
    _baseUrl = TextEditingController(text: e?.baseUrl ?? _preset.baseUrl);
    _apiKey = TextEditingController(text: e?.apiKey ?? '');
    _manualModel = TextEditingController();
    _selected = {...?e?.models};
    if (e == null && _preset.defaultModel.isNotEmpty) {
      _selected.add(_preset.defaultModel);
    }
  }

  @override
  void dispose() {
    _name.dispose();
    _baseUrl.dispose();
    _apiKey.dispose();
    _manualModel.dispose();
    super.dispose();
  }

  Future<void> _probe() async {
    if (_apiKey.text.trim().isEmpty || _baseUrl.text.trim().isEmpty) {
      setState(() => _probeError = tr('先填 API 地址和 Key'));
      return;
    }
    setState(() {
      _probing = true;
      _probeError = null;
    });
    try {
      final result = await ref
          .read(byokServiceProvider)
          .probe(
            protocol: _preset.protocol,
            baseUrl: _baseUrl.text,
            apiKey: _apiKey.text,
            providerName: _name.text.trim().isEmpty
                ? _preset.name
                : _name.text.trim(),
            extraHeaders: _preset.extraHeaders,
          );
      if (!mounted) return;
      setState(() {
        _probing = false;
        _probedModels = result.models;
        /* 探活成功但没勾模型 → 自动勾 preset 默认或列表第一个 */
        if (_selected.isEmpty) {
          if (_preset.defaultModel.isNotEmpty) {
            _selected.add(_preset.defaultModel);
          } else if (result.models.isNotEmpty) {
            _selected.add(result.models.first);
          }
        }
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _probing = false;
        _probeError = friendlyError(e, fallback: tr('验证失败，请检查地址和 Key'));
      });
    }
  }

  Future<void> _save() async {
    final store = ref.read(byokStoreProvider.notifier);
    final name = _name.text.trim().isEmpty ? _preset.name : _name.text.trim();
    final models = _selected.toList();
    if (models.isEmpty) {
      setState(() => _probeError = tr('至少选一个模型'));
      return;
    }
    if (_isEditing) {
      await store.update(
        widget.editing!.copyWith(
          name: name,
          baseUrl: _baseUrl.text,
          apiKey: _apiKey.text.trim(),
          models: models,
        ),
      );
    } else {
      await store.add(
        name: name,
        protocol: _preset.protocol,
        baseUrl: _baseUrl.text,
        apiKey: _apiKey.text,
        models: models,
        extraHeaders: _preset.extraHeaders,
      );
    }
    if (mounted) Navigator.of(context).pop();
  }

  Future<void> _delete() async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(tr('删除这个厂商?')),
        content: Text(tr('「${widget.editing!.name}」的 Key 和模型配置将从手机移除。')),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: Text(tr('取消')),
          ),
          TextButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: Text(tr('删除')),
          ),
        ],
      ),
    );
    if (ok == true && mounted) {
      await ref.read(byokStoreProvider.notifier).remove(widget.editing!.id);
      if (mounted) Navigator.of(context).pop();
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;

    /* 模型可选列表 = 探活结果 ∪ 已勾选 (手动加的也显示).
     * 已勾选永远置顶显示; 其余按过滤词截前 N 个. */
    final filter = _modelFilter.trim().toLowerCase();
    final unselected = _probedModels
        .where((m) => !_selected.contains(m))
        .where((m) => filter.isEmpty || m.toLowerCase().contains(filter))
        .take(_kMaxModelChips)
        .toList();
    final candidates = <String>[..._selected, ...unselected];
    final hiddenCount =
        _probedModels
            .where((m) => !_selected.contains(m))
            .where((m) => filter.isEmpty || m.toLowerCase().contains(filter))
            .length -
        unselected.length;

    return DraggableScrollableSheet(
      expand: false,
      initialChildSize: 0.85,
      maxChildSize: 0.95,
      builder: (context, scrollCtrl) => ListView(
        controller: scrollCtrl,
        padding: const EdgeInsets.fromLTRB(
          NeoxSpace.xl,
          0,
          NeoxSpace.xl,
          NeoxSpace.xl,
        ),
        children: [
          Text(
            _isEditing ? tr('编辑「${widget.editing!.name}」') : tr('接入 ${_preset.name}'),
            style: theme.textTheme.titleLarge,
          ),
          const SizedBox(height: NeoxSpace.md),

          /* 厂商切换 (仅新增时) */
          if (!_isEditing) ...[
            SizedBox(
              height: 36,
              child: ListView.separated(
                scrollDirection: Axis.horizontal,
                itemCount: kByokPresets.length,
                separatorBuilder: (_, __) => const SizedBox(width: 8),
                itemBuilder: (_, i) {
                  final p = kByokPresets[i];
                  final selected = p.presetId == _preset.presetId;
                  return ChoiceChip(
                    label: Text(p.name, style: const TextStyle(fontSize: 13)),
                    selected: selected,
                    onSelected: (_) => setState(() {
                      _preset = p;
                      _name.text = p.name;
                      _baseUrl.text = p.baseUrl;
                      _probedModels = const [];
                      _probeError = null;
                      _selected
                        ..clear()
                        ..addAll([
                          if (p.defaultModel.isNotEmpty) p.defaultModel,
                        ]);
                    }),
                  );
                },
              ),
            ),
            const SizedBox(height: NeoxSpace.md),
          ],

          TextField(
            controller: _baseUrl,
            decoration: InputDecoration(
              labelText: tr('API 地址'),
              hintText: 'https://…',
            ),
            keyboardType: TextInputType.url,
            autocorrect: false,
          ),
          const SizedBox(height: NeoxSpace.md),
          TextField(
            controller: _apiKey,
            decoration: InputDecoration(
              labelText: 'API Key',
              hintText: 'sk-…',
              suffixIcon: _probing
                  ? const Padding(
                      padding: EdgeInsets.all(12),
                      child: SizedBox(
                        width: 16,
                        height: 16,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      ),
                    )
                  : IconButton(
                      icon: const Icon(Icons.wifi_tethering, size: 18),
                      tooltip: tr('验证连通'),
                      onPressed: _probe,
                    ),
            ),
            obscureText: true,
            autocorrect: false,
          ),
          if (_preset.keyUrl != null) ...[
            const SizedBox(height: NeoxSpace.xs),
            Text(
              tr('在厂商控制台创建 Key: ${_preset.keyUrl}'),
              style: theme.textTheme.labelSmall?.copyWith(
                color: scheme.onSurfaceVariant,
              ),
            ),
          ],
          if (_probeError != null) ...[
            const SizedBox(height: NeoxSpace.sm),
            Text(
              _probeError!,
              style: theme.textTheme.bodySmall?.copyWith(color: scheme.error),
            ),
          ],
          if (_probedModels.isNotEmpty) ...[
            const SizedBox(height: NeoxSpace.sm),
            Row(
              children: [
                Icon(Icons.check_circle, size: 14, color: scheme.primary),
                const SizedBox(width: 6),
                Expanded(
                  child: Text(
                    /* 诚实文案: 部分厂商 (OpenRouter 等) /models 端点不验 key,
                     * 探活通过 ≠ Key 有效 — 别给用户"绿勾=能聊"的错误暗示 */
                    tr('地址连通 · 返回 ${_probedModels.length} 个模型 · Key 有效性以首次对话为准'),
                    style: theme.textTheme.labelSmall?.copyWith(
                      color: scheme.primary,
                    ),
                    maxLines: 2,
                  ),
                ),
              ],
            ),
          ],

          const SizedBox(height: NeoxSpace.lg),
          Text(tr('模型'), style: theme.textTheme.titleSmall),
          const SizedBox(height: NeoxSpace.sm),
          /* 探活返回多 (OpenRouter 344 个) 时给搜索框, 不然滚不完 */
          if (_probedModels.length > _kMaxModelChips) ...[
            TextField(
              decoration: InputDecoration(
                labelText: tr('搜索模型'),
                hintText: 'e.g. gpt / claude / gemini',
                prefixIcon: Icon(Icons.search, size: 18),
                isDense: true,
              ),
              autocorrect: false,
              onChanged: (v) => setState(() => _modelFilter = v),
            ),
            const SizedBox(height: NeoxSpace.sm),
          ],
          if (candidates.isEmpty)
            Text(
              _probedModels.isEmpty
                  ? tr('点上方验证按钮自动拉厂商模型列表，或手动输入模型 id。')
                  : tr('没有匹配「$_modelFilter」的模型'),
              style: theme.textTheme.bodySmall?.copyWith(
                color: scheme.onSurfaceVariant,
              ),
            )
          else ...[
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                for (final m in candidates)
                  FilterChip(
                    label: Text(m, style: const TextStyle(fontSize: 13)),
                    selected: _selected.contains(m),
                    onSelected: (v) => setState(() {
                      if (v) {
                        _selected.add(m);
                      } else {
                        _selected.remove(m);
                      }
                    }),
                  ),
              ],
            ),
            if (hiddenCount > 0)
              Padding(
                padding: const EdgeInsets.only(top: NeoxSpace.sm),
                child: Text(
                  tr('还有 $hiddenCount 个 — 用搜索缩小范围'),
                  style: theme.textTheme.labelSmall?.copyWith(
                    color: scheme.onSurfaceVariant,
                  ),
                ),
              ),
          ],
          const SizedBox(height: NeoxSpace.sm),
          TextField(
            controller: _manualModel,
            decoration: InputDecoration(
              labelText: tr('手动添加模型 id'),
              hintText: 'e.g. gpt-4o-mini',
              suffixIcon: IconButton(
                icon: const Icon(Icons.add, size: 18),
                onPressed: () {
                  final m = _manualModel.text.trim();
                  if (m.isEmpty) return;
                  setState(() {
                    _selected.add(m);
                    _manualModel.clear();
                  });
                },
              ),
            ),
            autocorrect: false,
          ),

          const SizedBox(height: NeoxSpace.lg),
          TextField(
            controller: _name,
            decoration: InputDecoration(labelText: tr('显示名称')),
          ),
          const SizedBox(height: NeoxSpace.xl),
          FilledButton(
            onPressed: _probing ? null : _save,
            child: Text(_isEditing ? tr('保存') : tr('添加')),
          ),
          if (_isEditing) ...[
            const SizedBox(height: NeoxSpace.sm),
            TextButton(
              onPressed: _delete,
              style: TextButton.styleFrom(foregroundColor: scheme.error),
              child: Text(tr('删除这个厂商')),
            ),
          ],
        ],
      ),
    );
  }
}
