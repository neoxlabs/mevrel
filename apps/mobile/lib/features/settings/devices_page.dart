library;

import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:neox_app/core/i18n/tr.dart';

import '../../core/device/device_display_name.dart';
import '../../core/edition/edition.dart';
import '../../core/execution/run_target_provider.dart';
import '../../core/network/desktop_presence.dart';
import '../../core/network/ws_client_provider.dart';
import '../../core/storage/database.dart';
import '../../core/storage/paired_desktop_kind.dart';
import '../../shared/clay/clay.dart';
import '../../shared/theme/neox_tokens.dart';
import 'settings_ui.dart';
import 'unpair_desktop.dart';

class DevicesPage extends ConsumerStatefulWidget {
  const DevicesPage({super.key});

  @override
  ConsumerState<DevicesPage> createState() => _DevicesPageState();
}

class _DevicesPageState extends ConsumerState<DevicesPage> {
  @override
  void initState() {
    super.initState();
    /* 进入设备页时若正走远程中继，顺手在后台探一次最快同 Wi-Fi 路线，切回 Wi-Fi 后无需手动折腾 */
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      final ws = ref.read(wsClientProvider);
      if (ws.connection == WsConnectionState.connected &&
          ws.transport == WsTransport.cloudRelay) {
        unawaited(
          ref
              .read(wsClientProvider.notifier)
              .tryUpgradeToLan(
                refreshConnectivity: true,
                forceCheckLocalInterface: true,
              ),
        );
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    final edition = ref.read(editionProvider);
    return SettingsFrame(
      title: tr('设备'),
      subtitle: tr('配对过的电脑, 在线的可以直接派活'),
      hero: 'bg-devices',
      actions: edition.devicesPageActions(context, ref),
      body: RefreshIndicator(
        onRefresh: () => edition.refreshDevicesPage(context, ref),
        child: ListView(
          physics: const AlwaysScrollableScrollPhysics(),
          padding: const EdgeInsets.only(bottom: 28),
          children: [
            const _ConnectionSummary(),
            const _DeviceActions(),
            const _LocalDesktopGroup(),
            ...edition.devicesPageGroups(),
          ],
        ),
      ),
    );
  }
}

class _ConnectionSummary extends ConsumerStatefulWidget {
  const _ConnectionSummary();

  @override
  ConsumerState<_ConnectionSummary> createState() => _ConnectionSummaryState();
}

class _ConnectionSummaryState extends ConsumerState<_ConnectionSummary> {
  bool _switchingLan = false;

  Future<void> _trySwitchLan() async {
    if (_switchingLan) return;
    setState(() => _switchingLan = true);
    try {
      final ok = await ref
          .read(wsClientProvider.notifier)
          .tryUpgradeToLan(
            refreshConnectivity: true,
            forceCheckLocalInterface: true,
          );
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            ok
                ? tr('已切换至同 Wi-Fi 直连')
                : tr('未探测到同 Wi-Fi 直连，保持远程连接'),
          ),
        ),
      );
    } finally {
      if (mounted) setState(() => _switchingLan = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final c = ClayInk.of(context);
    final state = ref.watch(wsClientProvider);
    final color = settingsConnectionColor(theme, state);
    final modeLabel = settingsConnectionModeLabel(state);
    final canTryLan = state.connection == WsConnectionState.connected &&
        state.transport == WsTransport.cloudRelay;
    final subtitle = canTryLan
        ? (_switchingLan ? tr('正在探测同 Wi-Fi 直连…') : tr('点此检测并切换至同 Wi-Fi 直连'))
        : settingsConnectionSubtitle(state);

    return Padding(
      padding: const EdgeInsets.fromLTRB(20, 12, 20, 10),
      child: ClaySlab(
        padding: const EdgeInsets.all(NeoxSpace.lg),
        onTap: canTryLan ? _trySwitchLan : null,
        child: Row(
          children: [
            Icon(settingsConnectionIcon(state), size: 22, color: color),
            const SizedBox(width: 14),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(
                    settingsConnectionTitle(state),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: theme.textTheme.bodyMedium?.copyWith(
                      fontWeight: FontWeight.w700,
                      color: c.ink,
                    ),
                  ),
                  if (subtitle.isNotEmpty) ...[
                    const SizedBox(height: 3),
                    Text(
                      subtitle,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: theme.textTheme.bodySmall?.copyWith(
                        color: c.grey,
                      ),
                    ),
                  ],
                ],
              ),
            ),
            if (_switchingLan) ...[
              const SizedBox(width: 10),
              const ClaySpinner(size: 14),
            ] else if (modeLabel != null) ...[
              const SizedBox(width: 10),
              SettingsTag(
                label: canTryLan ? tr('远程 · 切直连') : modeLabel,
                color: canTryLan ? c.cobalt : color,
              ),
            ],
          ],
        ),
      ),
    );
  }
}

class _DeviceActions extends ConsumerWidget {
  const _DeviceActions();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    return SettingsGroup(
      title: tr('连接'),
      children: [
        SettingsRow(
          leading: Icons.qr_code_scanner_outlined,
          title: tr('连接电脑'),
          subtitle: tr('扫码或输入备份码'),
          showChevron: true,
          onTap: () => context.push('/pairing'),
        ),
        ...ref.read(editionProvider).devicesPageConnectRows(context, ref),
      ],
    );
  }
}

/// 将配对设备拆成「在线与常用」和「从未连接的离线残留」并按活跃度排序（解决重复离线设备霸屏）。
({List<PairedDesktop> primary, List<PairedDesktop> staleOffline}) partitionDevicesForDisplay(
  List<PairedDesktop> desktops, {
  required String? activeDeviceId,
  required bool isConnected,
  required String? preferredDeviceId,
  required bool Function(String id) isOnline,
}) {
  final primary = <PairedDesktop>[];
  final staleOffline = <PairedDesktop>[];

  for (final d in desktops) {
    final active = isConnected && activeDeviceId == d.deviceId;
    final online = isOnline(d.deviceId);
    final preferred = preferredDeviceId == d.deviceId;
    final everConnected = d.lastConnectedAt != null;
    if (active || online || preferred || everConnected) {
      primary.add(d);
    } else {
      staleOffline.add(d);
    }
  }

  int rank(PairedDesktop d) {
    if (isConnected && activeDeviceId == d.deviceId) return 0;
    if (preferredDeviceId == d.deviceId && isOnline(d.deviceId)) return 1;
    if (isOnline(d.deviceId)) return 2;
    if (preferredDeviceId == d.deviceId) return 3;
    return 4;
  }

  primary.sort((a, b) {
    final ra = rank(a);
    final rb = rank(b);
    if (ra != rb) return ra.compareTo(rb);
    return (b.lastConnectedAt ?? 0).compareTo(a.lastConnectedAt ?? 0);
  });

  return (primary: primary, staleOffline: staleOffline);
}

/// 同名设备自动附 4 位短尾码消歧（例如两台 JDMCVMPHIYKSSVX）。
String disambiguatedDeviceTitle(PairedDesktop desktop, Map<String, int> nameCounts) {
  final base = friendlyDeviceName(desktop.deviceName) ?? tr('未命名电脑');
  if ((nameCounts[base] ?? 0) <= 1) return base;
  final id = desktop.deviceId.trim();
  final tail = id.length > 4 ? id.substring(id.length - 4) : id;
  return '$base #$tail';
}

class _LocalDesktopGroup extends ConsumerStatefulWidget {
  const _LocalDesktopGroup();

  @override
  ConsumerState<_LocalDesktopGroup> createState() => _LocalDesktopGroupState();
}

class _LocalDesktopGroupState extends ConsumerState<_LocalDesktopGroup> {
  bool _offlineExpanded = false;

  @override
  Widget build(BuildContext context) {
    final wsState = ref.watch(wsClientProvider);
    final desktopsAsync = ref.watch(pairedDesktopsStreamProvider);
    final desktops = (desktopsAsync.valueOrNull ?? const <PairedDesktop>[])
        .where(isRealPairedDesktop)
        .toList(growable: false);
    if (desktops.isEmpty) {
      return SettingsGroup(
        title: tr('已配对'),
        children: [
          SettingsRow(
            leading: Icons.desktop_windows_outlined,
            title: tr('尚无配对电脑'),
            subtitle: tr('连接过的电脑显示在这里'),
          ),
        ],
      );
    }
    final preferred = ref.watch(preferredDesktopProvider);
    final presence = ref.watch(desktopPresenceProvider);
    final unreachable = ref.watch(unreachableDesktopsProvider);
    final scheme = Theme.of(context).colorScheme;
    final c = ClayInk.of(context);
    final connected = wsState.connection == WsConnectionState.connected;

    final nameCounts = <String, int>{};
    for (final d in desktops) {
      final base = friendlyDeviceName(d.deviceName) ?? tr('未命名电脑');
      nameCounts[base] = (nameCounts[base] ?? 0) + 1;
    }

    final split = partitionDevicesForDisplay(
      desktops,
      activeDeviceId: wsState.activeDesktopDeviceId,
      isConnected: connected,
      preferredDeviceId: preferred,
      isOnline: presence.isOnline,
    );

    Widget buildRow(PairedDesktop desktop, {bool showRemove = false}) {
      final isActive = connected && wsState.activeDesktopDeviceId == desktop.deviceId;
      final isPreferred = preferred == desktop.deviceId;
      final reach = _reachOf(desktop.deviceId, presence, unreachable);
      final title = disambiguatedDeviceTitle(desktop, nameCounts);

      return SettingsRow(
        leading: Icons.desktop_mac_outlined,
        title: title,
        subtitle: isPreferred
            ? tr('新会话固定用这台')
            : _localDesktopSubtitle(desktop),
        tag: showRemove
            ? null
            : _desktopTag(isPreferred: isPreferred, isActive: isActive, reach: reach),
        tagColor: showRemove
            ? null
            : _tagColor(scheme, isPreferred: isPreferred, isActive: isActive, reach: reach),
        trailing: showRemove
            ? GestureDetector(
                behavior: HitTestBehavior.opaque,
                onTap: () => confirmAndUnpairDesktop(context, ref, desktop),
                child: Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 4),
                  child: Text(
                    tr('移除'),
                    style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w500, color: c.grey),
                  ),
                ),
              )
            : null,
        onTap: () {
          /* 修复反直觉行为: 若点击的是尚未连上的设备（即使已是首选），优先立即尝试连接，不再反选取消首选 */
          if (!isActive) {
            ref.read(preferredDesktopProvider.notifier).set(desktop.deviceId);
            ref.read(runTargetPrefProvider.notifier).set(RunTargetPref.desktop);
            ref.read(wsClientProvider.notifier).connectToDesktop(desktop.deviceId).catchError((Object _) {});
            ScaffoldMessenger.of(context).showSnackBar(
              SnackBar(content: Text(tr('正在连接「$title」并设为首选'))),
            );
            return;
          }
          final next = isPreferred ? null : desktop.deviceId;
          ref.read(preferredDesktopProvider.notifier).set(next);
          if (next != null) {
            ref.read(runTargetPrefProvider.notifier).set(RunTargetPref.desktop);
          } else if (ref.read(runTargetPrefProvider) == RunTargetPref.desktop) {
            ref.read(runTargetPrefProvider.notifier).set(RunTargetPref.auto);
          }
          ScaffoldMessenger.of(context).showSnackBar(
            SnackBar(
              content: Text(
                next == null
                    ? tr('已改回自动选择电脑')
                    : tr('新会话将使用「$title」'),
              ),
            ),
          );
        },
        onLongPress: () => showPairedDesktopActions(context, ref, desktop),
      );
    }

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (split.primary.isNotEmpty)
          SettingsGroup(
            title: tr('在线与常用 · 点击连接或设首选 · 长按解除'),
            children: [
              for (final d in split.primary) buildRow(d),
            ],
          ),
        if (split.staleOffline.isNotEmpty) ...[
          Padding(
            padding: const EdgeInsets.fromLTRB(24, 16, 20, 6),
            child: Row(
              children: [
                Expanded(
                  child: Text(
                    tr('未在线'),
                    style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w500, color: c.grey),
                  ),
                ),
                GestureDetector(
                  behavior: HitTestBehavior.opaque,
                  onTap: () => confirmAndUnpairDesktops(context, ref, split.staleOffline),
                  child: Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 2),
                    child: Text(
                      tr('清理失效'),
                      style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w500, color: c.grey),
                    ),
                  ),
                ),
              ],
            ),
          ),
          SettingsGroup(
            children: [
              SettingsRow(
                leading: Icons.history_toggle_off_rounded,
                title: tr('${split.staleOffline.length} 台从未连接的离线电脑'),
                trailing: Icon(
                  _offlineExpanded ? Icons.keyboard_arrow_up_rounded : Icons.keyboard_arrow_down_rounded,
                  size: 20,
                  color: c.grey,
                ),
                onTap: () => setState(() => _offlineExpanded = !_offlineExpanded),
              ),
              if (_offlineExpanded)
                for (final d in split.staleOffline) buildRow(d, showRemove: true),
            ],
          ),
        ],
      ],
    );
  }
}

enum _Reach { online, degraded, offline, unknown }

_Reach _reachOf(
  String deviceId,
  DesktopPresenceView presence,
  Set<String> unreachable,
) {
  if (!presence.isOnline(deviceId)) return presence.live ? _Reach.offline : _Reach.unknown;
  return unreachable.contains(deviceId) ? _Reach.degraded : _Reach.online;
}

String _desktopTag({
  required bool isPreferred,
  required bool isActive,
  required _Reach reach,
}) {
  if (isActive) return isPreferred ? tr('首选 · 已连接') : tr('已连接');
  final base = switch (reach) {
    _Reach.online => tr('在线'),
    _Reach.degraded => tr('在线 · 连不上'),
    _Reach.offline => tr('不在线'),
    _Reach.unknown => tr('确认中'),
  };
  return isPreferred ? tr('首选 · $base') : base;
}

Color _tagColor(
  ColorScheme scheme, {
  required bool isPreferred,
  required bool isActive,
  required _Reach reach,
}) {
  if (isActive) return NeoxClaudePalette.success;
  return switch (reach) {
    _Reach.online => NeoxClaudePalette.success,
    _Reach.degraded => NeoxClaudePalette.warning,
    _Reach.offline || _Reach.unknown => scheme.onSurfaceVariant,
  };
}

String _localDesktopSubtitle(PairedDesktop desktop) {
  final last = desktop.lastConnectedAt == null
      ? null
      : DateTime.fromMillisecondsSinceEpoch(desktop.lastConnectedAt!);
  return last == null ? tr('未连接过') : tr('${settingsRelativeTime(last)}连接过');
}
