import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:neox_app/core/i18n/tr.dart';

import '../../core/attachments/local_attachment_store.dart';
import '../../core/execution/run_target_provider.dart';
import '../../core/execution/unpaired_desktops_provider.dart';
import '../../core/network/lan_endpoint_hints_provider.dart';
import '../../core/network/ws_client_provider.dart';
import '../../core/storage/database.dart';
import '../../core/storage/paired_desktop_kind.dart';
import '../../shared/clay/clay.dart';
import '../home/state/current_session_provider.dart';

/// 长按已配对电脑 → 3.1 玻璃弹层 → 确认解除。
Future<void> showPairedDesktopActions(
  BuildContext context,
  WidgetRef ref,
  PairedDesktop desktop,
) async {
  final name = _desktopLabel(desktop);
  final action = await showClaySheet<String>(
    context,
    builder: (ctx) => Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        ClaySheetHeader(title: name),
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 8),
          child: ClayRow(
            icon: Icons.link_off_rounded,
            title: tr('解除配对'),
            subtitle: tr('删除与「$name」的链接；同账号也不会再自动加回'),
            danger: true,
            chevron: false,
            onTap: () => Navigator.pop(ctx, 'unpair'),
          ),
        ),
        const SizedBox(height: 12),
      ],
    ),
  );
  if (action != 'unpair' || !context.mounted) return;
  await confirmAndUnpairDesktop(context, ref, desktop);
}

Future<void> confirmAndUnpairDesktop(
  BuildContext context,
  WidgetRef ref,
  PairedDesktop desktop,
) async {
  final name = _desktopLabel(desktop);
  final isAccountTrusted =
      desktop.deviceToken?.startsWith('account:') ?? false;
  final confirmed = await showClayConfirmSheet(
    context,
    title: tr('解除配对?'),
    message: isAccountTrusted
        ? tr('将删除与「$name」的链接，且不再自动同步回来。需要时请重新扫码连接。')
        : tr('将删除与「$name」的链接。电脑端不受影响，需要时重新扫码即可。'),
    confirmLabel: tr('解除'),
    cancelLabel: tr('取消'),
    danger: true,
  );
  if (confirmed != true || !context.mounted) return;

  final ok = await _unpairMany(context, ref, [desktop]);
  if (!ok || !context.mounted) return;
  ScaffoldMessenger.of(context).showSnackBar(
    SnackBar(content: Text(tr('已解除与「$name」的配对'))),
  );
}

/// 一键批量清理未连接过的离线/重复历史设备。
Future<void> confirmAndUnpairDesktops(
  BuildContext context,
  WidgetRef ref,
  List<PairedDesktop> desktops,
) async {
  if (desktops.isEmpty) return;
  final count = desktops.length;
  final confirmed = await showClayConfirmSheet(
    context,
    title: tr('清理 $count 台从未连接的离线设备？'),
    message: tr('仅移除从未激活或重复残留的离线记录，不影响当前在线的电脑；同账号也不会再自动加回。'),
    confirmLabel: tr('清理 $count 台'),
    cancelLabel: tr('取消'),
    danger: true,
  );
  if (confirmed != true || !context.mounted) return;

  final ok = await _unpairMany(context, ref, desktops);
  if (!ok || !context.mounted) return;
  ScaffoldMessenger.of(context).showSnackBar(
    SnackBar(content: Text(tr('已清理 $count 台失效离线设备'))),
  );
}

Future<bool> _unpairMany(
  BuildContext context,
  WidgetRef ref,
  List<PairedDesktop> desktops,
) async {
  final ws = ref.read(wsClientProvider);
  final db = ref.read(appDatabaseProvider);
  final currentSid = ref.read(currentSessionProvider);
  var disconnectActive = false;

  try {
    for (final desktop in desktops) {
      final deviceId = desktop.deviceId;
      if (ws.activeDesktopDeviceId == deviceId) disconnectActive = true;
      final wasPreferred = ref.read(preferredDesktopProvider) == deviceId;
      final mirrors = await db.sessionMirrorDao.getByDesktopDeviceId(deviceId);
      for (final m in mirrors) {
        await db.sessionEventsDao.deleteBySessionId(m.id);
        await LocalAttachmentStore.instance.deleteSession(m.id);
      }
      await db.sessionMirrorDao.deleteByDesktopDeviceId(deviceId);
      await db.inboxPendingDao.deleteByDesktopDeviceId(deviceId);
      await db.pairedDesktopsDao.deleteByDeviceId(deviceId);

      ref.read(unpairedDesktopsProvider.notifier).reject(deviceId);
      ref.read(lanEndpointHintsProvider.notifier).clear(deviceId);
      if (wasPreferred) {
        ref.read(preferredDesktopProvider.notifier).set(null);
      }
      if (currentSid != null && mirrors.any((m) => m.id == currentSid)) {
        ref.read(currentSessionProvider.notifier).set(null);
      }
    }
    final remaining = (await db.pairedDesktopsDao.getAll())
        .where(isRealPairedDesktop)
        .toList();
    if (remaining.isEmpty &&
        ref.read(runTargetPrefProvider) == RunTargetPref.desktop) {
      ref.read(runTargetPrefProvider.notifier).set(RunTargetPref.auto);
    }
    if (disconnectActive) {
      await ref.read(wsClientProvider.notifier).disconnect();
    }
    return true;
  } catch (e) {
    if (context.mounted) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(tr('解除失败: $e'))),
      );
    }
    return false;
  }
}

String _desktopLabel(PairedDesktop desktop) {
  final name = desktop.deviceName?.trim();
  if (name != null && name.isNotEmpty) return name;
  return desktop.deviceId;
}
