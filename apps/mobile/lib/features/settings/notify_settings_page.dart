/// notify_settings_page.dart — 设置 → 通知 (陶土稿 v5 / 4.3.3 增强).
///
///   任务做完 / 等你确认 / Pilot 找你 / 系统动态 / 更新  —— 各一个开关
///   安静时段: 22:30 – 07:30                             —— 这段时间只响来电
///   来电: 允许 Pilot 打电话给你 · 铃声 (可点直达系统频道设置)
library;

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:neox_app/core/i18n/tr.dart';

import '../../core/notifications/local_notifications.dart';
import '../../core/notifications/notify_prefs.dart';
import '../../shared/clay/clay.dart';
import 'settings_ui.dart';

class NotifySettingsPage extends ConsumerWidget {
  const NotifySettingsPage({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    ref.watch(notifyPrefsVersionProvider);
    final c = ClayInk.of(context);
    void bump() => ref.read(notifyPrefsVersionProvider.notifier).state++;

    Widget kindRow(NotifyKind k, IconData icon, String title, String? sub) {
      final on = NotifyPrefs.enabled(k);
      Future<void> flip(bool v) async {
        await NotifyPrefs.set(k, v);
        bump();
      }

      return SettingsRow(
        leading: icon,
        title: title,
        subtitle: sub,
        trailing: SettingsSwitch(value: on, onChanged: flip),
        onTap: () => flip(!on),
      );
    }

    return SettingsFrame(
      title: tr('通知'),
      body: ListView(
        padding: const EdgeInsets.only(bottom: 32),
        children: [
          SettingsGroup(
            children: [
              kindRow(NotifyKind.done, Icons.check_circle_outline_rounded, tr('任务做完'), tr('做好了推一条')),
              kindRow(NotifyKind.waiting, Icons.terminal_rounded, tr('等你确认'), tr('要你点允许时')),
              kindRow(NotifyKind.pilot, Icons.wb_sunny_outlined, tr('Pilot 找你'), tr('提醒、简报、来电')),
              kindRow(NotifyKind.ops, Icons.tune_rounded, tr('系统动态'), tr('路由分配等调整，关闭时仅收进消息页')),
              kindRow(NotifyKind.update, Icons.sync_rounded, tr('更新'), null),
            ],
          ),
          SettingsGroup(
            title: tr('安静时段'),
            children: [
              SettingsRow(
                leading: Icons.bedtime_outlined,
                title: '${NotifyPrefs.quietStart} – ${NotifyPrefs.quietEnd}',
                subtitle: tr('这段时间只响来电'),
                trailing: SettingsSwitch(
                  value: NotifyPrefs.quiet,
                  onChanged: (v) async {
                    await NotifyPrefs.setQuiet(v);
                    bump();
                  },
                ),
              ),
            ],
          ),
          SettingsGroup(
            title: tr('来电'),
            children: [
              SettingsRow(
                leading: Icons.phone_in_talk_outlined,
                title: tr('允许 Pilot 打电话给你'),
                trailing: SettingsSwitch(
                  value: NotifyPrefs.allowCall,
                  onChanged: (v) async {
                    await NotifyPrefs.setAllowCall(v);
                    bump();
                  },
                ),
              ),
              SettingsRow(
                leading: Icons.notifications_none_rounded,
                title: tr('铃声'),
                subtitle: tr('在系统通知频道里修改铃声与震动'),
                trailing: Text(tr('系统铃声'), style: TextStyle(fontSize: 13.5, color: c.grey)),
                showChevron: true,
                onTap: () => LocalNotifications.openSystemNotificationSettings(channelId: 'pilot_call'),
              ),
            ],
          ),
        ],
      ),
    );
  }
}
