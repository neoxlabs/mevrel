/// local_notifications.dart — flutter_local_notifications 薄封装 (4.3.3 升级).
///
/// 4.3.3 升级:
///   1. Android 小图标切为单色轮廓 @drawable/neox_mark_white（告别状态栏白方块）
///   2. 补齐 getNotificationAppLaunchDetails() 冷启动深链，被系统回收后点通知照样直达会话/简报
///   3. showReminder / scheduleReminder 携带结构化 reminder: payload + InboxStyle/BigTextStyle
///   4. showAgentEvent 按 waiting / done 分通道并启用分组与单调 ID，不再同秒互盖
///   5. 提供 openSystemNotificationSettings() 给通知设置页直达系统铃声/渠道设置
library;

import 'dart:convert';
import 'dart:io' show Platform;

import 'package:flutter/foundation.dart' show debugPrint;
import 'package:flutter/services.dart' show MethodChannel;
import 'package:flutter_local_notifications/flutter_local_notifications.dart';
import 'package:flutter_timezone/flutter_timezone.dart';
import 'package:neox_app/core/i18n/tr.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:timezone/data/latest_all.dart' as tzdata;
import 'package:timezone/timezone.dart' as tz;

import 'inbox.dart';
import 'notify_prefs.dart';

class LocalNotifications {
  LocalNotifications._();

  static final FlutterLocalNotificationsPlugin _plugin =
      FlutterLocalNotificationsPlugin();
  static bool _ready = false;
  static bool _launchConsumed = false;

  /// 点通知 → 打开对应会话. app.dart 启动时注入 (set currentSession).
  static void Function(String sessionId)? onSessionTap;

  /// 点 `pilot:*` / `route:*` / `reminder:*` 通知 → app.dart 注入
  static void Function(String payload)? onPayloadTap;

  /// 前台收到即时提醒时的轻浮卡回调 (由 NeoxApp / NeoxNoticeCard 注入，避免 core 依赖 shared/widgets)
  static void Function({required String title, String? body})? onForegroundReminder;

  static void _dispatchPayload(String? payload) {
    if (payload == null || payload.isEmpty) return;
    if (payload.startsWith('session:') && onSessionTap != null) {
      onSessionTap!(payload.substring(8));
    } else if (payload.startsWith('pilot:') ||
        payload.startsWith('route:') ||
        payload.startsWith('reminder:')) {
      onPayloadTap?.call(payload);
    }
  }

  /// 幂等初始化 —— 不要权限, 只装插件和点击回调.
  static Future<void> init() async {
    if (_ready) return;
    const android = AndroidInitializationSettings('@drawable/neox_mark_white');
    const darwin = DarwinInitializationSettings(
      requestAlertPermission: false,
      requestBadgePermission: false,
      requestSoundPermission: false,
    );
    try {
      await _plugin.initialize(
        const InitializationSettings(android: android, iOS: darwin, macOS: darwin),
        onDidReceiveNotificationResponse: (resp) => _dispatchPayload(resp.payload),
      );
      _ready = true;
    } catch (e) {
      debugPrint('[notifications] init failed: $e');
    }
  }

  /// 冷启动检查：如果 App 是通过点击本地通知冷启动起来的，在路由与回调就绪后补发跳转。
  static Future<void> consumeLaunchPayload() async {
    if (_launchConsumed) return;
    _launchConsumed = true;
    try {
      await init();
      final details = await _plugin.getNotificationAppLaunchDetails();
      if (details != null && details.didNotificationLaunchApp) {
        _dispatchPayload(details.notificationResponse?.payload);
      }
    } catch (e) {
      debugPrint('[notifications] launch payload check failed: $e');
    }
  }

  /// Android 打开系统通知设置（或指定频道设置，供通知页「铃声 / 系统设置」直达）
  static Future<bool> openSystemNotificationSettings({String? channelId}) async {
    if (!Platform.isAndroid) return false;
    try {
      const ch = MethodChannel('neox.push');
      final ok = await ch.invokeMethod<bool>('openNotificationSettings', {
        if (channelId != null) 'channelId': channelId,
      });
      return ok == true;
    } catch (e) {
      debugPrint('[notifications] openSystemNotificationSettings failed: $e');
      return false;
    }
  }

  static bool _permissionAsked = false;

  static Future<void> ensurePermission() async {
    if (_permissionAsked) return;
    _permissionAsked = true;
    await init();
    try {
      await _plugin
          .resolvePlatformSpecificImplementation<
              AndroidFlutterLocalNotificationsPlugin>()
          ?.requestNotificationsPermission();
      await _plugin
          .resolvePlatformSpecificImplementation<
              IOSFlutterLocalNotificationsPlugin>()
          ?.requestPermissions(alert: true, badge: true, sound: true);
    } catch (e) {
      debugPrint('[notifications] permission request failed: $e');
    }
  }

  static StyleInformation? _androidStyleFor(String title, String? body) {
    final text = body?.trim() ?? '';
    if (text.isEmpty) return null;
    if (text.contains(';') || text.contains('；')) {
      final lines = text
          .split(RegExp(r'[;；]+'))
          .map((s) => s.trim())
          .where((s) => s.isNotEmpty)
          .take(5)
          .toList();
      if (lines.length >= 2) {
        return InboxStyleInformation(lines, contentTitle: title);
      }
    }
    return BigTextStyleInformation(text, contentTitle: title);
  }

  /// agent 事件通知 (审批/追问/完成/中断) — 按紧急度分通道，带 BigTextStyle、分组与单调 ID.
  static Future<void> showAgentEvent({
    required String title,
    String? body,
    required String sessionId,
    String inboxKind = 'agent',
    String? requestId,
    String? action,
  }) async {
    try {
      await init();
      final isWaiting = inboxKind == 'wait';
      final details = NotificationDetails(
        android: AndroidNotificationDetails(
          isWaiting ? 'neox_urgent' : 'neox_task_done',
          isWaiting ? tr('等你确认') : tr('任务状态'),
          channelDescription: isWaiting
              ? tr('Agent 工具审批与追问请求')
              : tr('任务完成或中断提醒'),
          importance: isWaiting ? Importance.high : Importance.defaultImportance,
          priority: isWaiting ? Priority.high : Priority.defaultPriority,
          groupKey: 'neox_alerts',
          styleInformation: _androidStyleFor(title, body),
        ),
        iOS: const DarwinNotificationDetails(
          presentAlert: true,
          presentBanner: true,
          presentSound: true,
        ),
      );
      final id = isWaiting
          ? 6000 + (sessionId.hashCode & 0x0FFF)
          : _nextReminderId();
      await _plugin.show(
        id,
        title,
        body,
        details,
        payload: 'session:$sessionId',
      );
      await InboxStore.instance.add(
        kind: inboxKind,
        title: title,
        body: body,
        sessionId: sessionId,
        requestId: requestId,
        action: action,
      );
    } catch (e) {
      debugPrint('[notifications] showAgentEvent failed: $e');
    }
  }

  /// 有新版: 每个版本只说一次, 点开是更新页
  static Future<void> showUpdate(String version) async {
    if (!NotifyPrefs.allows(NotifyKind.update)) return;
    try {
      final prefs = await SharedPreferences.getInstance();
      if (prefs.getString('notify_update_said') == version) return;
      await init();
      final details = NotificationDetails(
        android: AndroidNotificationDetails(
          'app_updates',
          tr('更新'),
          channelDescription: tr('Mevrel 有新版时说一声'),
          importance: Importance.defaultImportance,
          priority: Priority.defaultPriority,
        ),
        iOS: const DarwinNotificationDetails(presentAlert: true, presentBanner: true),
      );
      await _plugin.show(
        0x5550_4454,
        tr('Mevrel $version 可以更新了'),
        tr('点开看看这一版有什么'),
        details,
        payload: 'route:/update',
      );
      await prefs.setString('notify_update_said', version);
    } catch (e) {
      debugPrint('[notifications] showUpdate failed: $e');
    }
  }

  static String _reminderPayload(String title, String? body) =>
      'reminder:${jsonEncode({'title': title, 'body': body ?? ''})}';

  /// 弹一条提醒通知 (即时, 非 scheduled).
  static Future<void> showReminder({
    required String title,
    String? body,
    bool alarm = false,
  }) async {
    try {
      await init();
      final style = _androidStyleFor(title, body);
      final details = NotificationDetails(
        android: alarm
            ? AndroidNotificationDetails(
                'pilot_alarms',
                tr('Pilot 叫你'),
                channelDescription: tr('Pilot 到点叫你 (电脑不在时由手机响)'),
                importance: Importance.max,
                priority: Priority.max,
                category: AndroidNotificationCategory.alarm,
                audioAttributesUsage: AudioAttributesUsage.alarm,
                styleInformation: style,
              )
            : AndroidNotificationDetails(
                'life_reminders',
                tr('提醒'),
                channelDescription: tr('桌面 Mevrel 定时提醒同步到手机'),
                importance: Importance.high,
                priority: Priority.high,
                groupKey: 'neox_alerts',
                styleInformation: style,
              ),
        iOS: const DarwinNotificationDetails(
          presentAlert: true,
          presentBanner: true,
          presentSound: true,
        ),
      );
      final id = _nextReminderId();
      if (alarm || NotifyPrefs.allows(NotifyKind.pilot)) {
        await _plugin.show(
          id,
          title,
          body,
          details,
          payload: _reminderPayload(title, body),
        );
      }
      if (alarm || NotifyPrefs.enabled(NotifyKind.pilot)) {
        onForegroundReminder?.call(title: title, body: body);
      }
      await InboxStore.instance.add(kind: 'reminder', title: title, body: body);
    } catch (e) {
      debugPrint('[notifications] showReminder failed: $e');
    }
  }

  static bool _tzReady = false;
  static bool _tzLocalIsDeviceZone = false;

  static Future<void> _ensureTz() async {
    if (_tzReady) return;
    tzdata.initializeTimeZones();
    try {
      final name = await FlutterTimezone.getLocalTimezone();
      tz.setLocalLocation(tz.getLocation(name));
      _tzLocalIsDeviceZone = true;
    } catch (e) {
      debugPrint('[notifications] 设备时区取不到, 退回绝对时刻排程: $e');
    }
    _tzReady = true;
  }

  /// 排一条定时提醒. 返回系统通知 id (取消用).
  static Future<int> scheduleReminder({
    required String title,
    String? body,
    required DateTime at,
    bool alarm = false,
  }) async {
    try {
      await init();
      await ensurePermission();
      await _ensureTz();
      final when = _tzLocalIsDeviceZone
          ? tz.TZDateTime(
              tz.local,
              at.year,
              at.month,
              at.day,
              at.hour,
              at.minute,
              at.second,
            )
          : tz.TZDateTime.from(at, tz.local);
      if (!when.isAfter(tz.TZDateTime.now(tz.local))) {
        throw StateError(tr('目标时间已经过去 ($at)'));
      }

      final style = _androidStyleFor(title, body);
      final details = NotificationDetails(
        android: alarm
            ? AndroidNotificationDetails(
                'pilot_alarms',
                tr('Pilot 叫你'),
                channelDescription: tr('Pilot 到点叫你 (电脑不在时由手机响)'),
                importance: Importance.max,
                priority: Priority.max,
                category: AndroidNotificationCategory.alarm,
                audioAttributesUsage: AudioAttributesUsage.alarm,
                styleInformation: style,
              )
            : AndroidNotificationDetails(
                'life_reminders',
                tr('提醒'),
                channelDescription: tr('你让 Mevrel 定的提醒'),
                importance: Importance.high,
                priority: Priority.high,
                groupKey: 'neox_alerts',
                styleInformation: style,
              ),
        iOS: const DarwinNotificationDetails(
          presentAlert: true,
          presentBanner: true,
          presentSound: true,
        ),
      );
      final id = _nextReminderId();
      final payload = _reminderPayload(title, body);
      final mode = await canScheduleExact()
          ? AndroidScheduleMode.exactAllowWhileIdle
          : AndroidScheduleMode.inexactAllowWhileIdle;
      await _plugin.zonedSchedule(
        id,
        title,
        body,
        when,
        details,
        androidScheduleMode: mode,
        payload: payload,
      );
      if (alarm) {
        final again = _nextReminderId();
        await _plugin.zonedSchedule(
          again,
          title,
          tr('再叫你一次'),
          when.add(_kAlarmAgain),
          details,
          androidScheduleMode: mode,
          payload: payload,
        );
        final list = await _followups();
        list.add({'primary': id, 'again': again, 'at': when.millisecondsSinceEpoch});
        await _saveFollowups(list);
      }
      return id;
    } catch (e) {
      debugPrint('[notifications] scheduleReminder failed: $e');
      rethrow;
    }
  }

  static Future<bool> canScheduleExact() async {
    try {
      await init();
      final android = _plugin.resolvePlatformSpecificImplementation<
          AndroidFlutterLocalNotificationsPlugin>();
      if (android == null) return true;
      return (await android.canScheduleExactNotifications()) ?? false;
    } catch (_) {
      return false;
    }
  }

  static Future<void> requestExact() async {
    try {
      await init();
      await _plugin
          .resolvePlatformSpecificImplementation<
              AndroidFlutterLocalNotificationsPlugin>()
          ?.requestExactAlarmsPermission();
    } catch (e) {
      debugPrint('[notifications] requestExact failed: $e');
    }
  }

  static const _kAlarmAgain = Duration(minutes: 5);
  static const _kFollowups = 'alarm_followups_v1';

  static Future<List<Map<String, dynamic>>> _followups() async {
    final raw = (await SharedPreferences.getInstance()).getString(_kFollowups);
    if (raw == null) return [];
    return [for (final x in jsonDecode(raw) as List) Map<String, dynamic>.from(x as Map)];
  }

  static Future<void> _saveFollowups(List<Map<String, dynamic>> list) async {
    await (await SharedPreferences.getInstance()).setString(_kFollowups, jsonEncode(list));
  }

  static Future<void> ackAlarms() async {
    final list = await _followups();
    if (list.isEmpty) return;
    final now = DateTime.now().millisecondsSinceEpoch;
    final keep = <Map<String, dynamic>>[];
    for (final f in list) {
      if ((f['at'] as num) <= now) {
        await cancelReminder((f['again'] as num).toInt());
      } else {
        keep.add(f);
      }
    }
    await _saveFollowups(keep);
  }

  static Future<void> cancelReminder(int id) async {
    try {
      await init();
      final list = await _followups();
      final f = list.where((x) => x['primary'] == id).firstOrNull;
      if (f != null) {
        await _plugin.cancel((f['again'] as num).toInt());
        list.remove(f);
        await _saveFollowups(list);
      }
      await _plugin.cancel(id);
    } catch (e) {
      debugPrint('[notifications] cancelReminder failed: $e');
    }
  }

  static Future<void> scheduleDaily({
    required int id,
    required int hour,
    required int minute,
    required String title,
    String? body,
    String? payload,
  }) async {
    try {
      await init();
      await ensurePermission();
      await _ensureTz();
      final now = tz.TZDateTime.now(tz.local);
      var when = tz.TZDateTime(tz.local, now.year, now.month, now.day, hour, minute);
      if (!when.isAfter(now)) when = when.add(const Duration(days: 1));
      const details = NotificationDetails(
        android: AndroidNotificationDetails(
          'pilot_checkin',
          'Pilot 每晚问一句',
          channelDescription: '每晚问你今天花了多少、过得怎样',
          importance: Importance.defaultImportance,
        ),
        iOS: DarwinNotificationDetails(presentAlert: true, presentBanner: true),
      );
      await _plugin.zonedSchedule(
        id,
        title,
        body,
        when,
        details,
        androidScheduleMode: AndroidScheduleMode.inexactAllowWhileIdle,
        matchDateTimeComponents: DateTimeComponents.time,
        payload: payload,
      );
    } catch (e) {
      debugPrint('[notifications] scheduleDaily failed: $e');
    }
  }

  static int _idSeq = 0;
  static int _nextReminderId() {
    _idSeq = (_idSeq + 1) % 1000;
    final base = DateTime.now().millisecondsSinceEpoch ~/ 1000 % 0x1fffff;
    return (base * 1000 + _idSeq) % 0x7fffffff;
  }
}
