/// inbox.dart — 「消息」页的数据: 手机收到过的每条通知都记一份 (2026-10-10, 4.3.3 补齐 sessionId 透传).
///
/// 来源三路, 都汇到这里:
///   · 推送 (App 没开 / 被杀时由原生收, 攒在原生队列, 发行版的推送模块取回来 [ingest])
///   · Agent 事件通知 (审批 / 跑完 / 中断) —— AgentNotifier / LocalNotifications
///   · 提醒 —— LocalNotifications.showReminder
/// 只存本机 (SharedPreferences, 最多 300 条)。点通知进 App 时 [requestOpen] 让外壳打开目标页。
library;

import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:shared_preferences/shared_preferences.dart';

class InboxItem {
  InboxItem({
    required this.id,
    required this.kind,
    required this.title,
    required this.body,
    required this.ts,
    this.read = false,
    this.sessionId,
    this.desktopId,
    this.requestId,
    this.action,
  });

  final String id;

  /// alert (推送) / call (来电) / agent (任务事件) / wait (待审批或追问) / reminder (提醒/简报)
  final String kind;
  final String title;
  final String body;
  final int ts;
  bool read;

  /// Agent 事件或带 session_id 的推送: 点开直接回到这个会话
  final String? sessionId;
  final String? desktopId;
  final String? requestId;
  final String? action;

  Map<String, Object?> toJson() => {
        'id': id,
        'kind': kind,
        'title': title,
        'body': body,
        'ts': ts,
        'read': read,
        if (sessionId != null) 'sid': sessionId,
        if (desktopId != null) 'did': desktopId,
        if (requestId != null) 'rid': requestId,
        if (action != null) 'act': action,
      };

  static InboxItem? fromJson(Object? j) {
    if (j is! Map) return null;
    return InboxItem(
      id: '${j['id'] ?? j['ts'] ?? ''}',
      kind: '${j['kind'] ?? 'alert'}',
      title: '${j['title'] ?? ''}',
      body: '${j['body'] ?? ''}',
      ts: (j['ts'] as num?)?.toInt() ?? 0,
      read: j['read'] == true,
      sessionId: _nonEmpty(j['sid']),
      desktopId: _nonEmpty(j['did']),
      requestId: _nonEmpty(j['rid']),
      action: _nonEmpty(j['act']),
    );
  }
}

String? _nonEmpty(Object? v) {
  if (v is! String) return null;
  final s = v.trim();
  return s.isEmpty ? null : s;
}

class InboxStore extends ChangeNotifier {
  InboxStore._();

  /// 单例: LocalNotifications 是静态类, 拿不到 ref, 直接记到这里
  static final InboxStore instance = InboxStore._();

  static const _key = 'neox_inbox_v1';
  static const _max = 300;

  final List<InboxItem> _items = [];
  bool _loaded = false;

  /// 点了推送通知进来 → 外壳 (app.dart) 听这个打开目标页
  final ValueNotifier<int> openRequests = ValueNotifier(0);

  List<InboxItem> get items => List.unmodifiable(_items);
  int get unread => _items.where((e) => !e.read).length;

  Future<void> load() async {
    if (_loaded) return;
    _loaded = true;
    try {
      final raw = (await SharedPreferences.getInstance()).getString(_key);
      if (raw != null) {
        _items
          ..clear()
          ..addAll((jsonDecode(raw) as List).map(InboxItem.fromJson).whereType<InboxItem>());
      }
    } catch (e) {
      debugPrint('[inbox] load failed: $e');
    }
    notifyListeners();
  }

  Future<void> _save() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setString(_key, jsonEncode(_items.map((e) => e.toJson()).toList()));
    } catch (e) {
      debugPrint('[inbox] save failed: $e');
    }
  }

  Future<void> add({
    required String kind,
    required String title,
    String? body,
    String? sessionId,
    String? desktopId,
    String? requestId,
    String? action,
    int? ts,
  }) async {
    await load();
    final t = ts ?? DateTime.now().millisecondsSinceEpoch;
    _items.insert(
      0,
      InboxItem(
        id: '$t-${_items.length}',
        kind: kind,
        title: title,
        body: body ?? '',
        ts: t,
        sessionId: _nonEmpty(sessionId),
        desktopId: _nonEmpty(desktopId),
        requestId: _nonEmpty(requestId),
        action: _nonEmpty(action),
      ),
    );
    if (_items.length > _max) _items.removeRange(_max, _items.length);
    notifyListeners();
    await _save();
  }

  /// 原生队列取回来的推送 (按时间排进去, 同一条不重复记；保留 data 里的 session_id/neox_action).
  /// 返回本次新入库的条目，方便前台弹窗层展示最新到达的关键提醒。
  Future<List<InboxItem>> ingest(List<Map<String, Object?>> raw) async {
    if (raw.isEmpty) return const [];
    await load();
    final seen = _items.map((e) => '${e.ts}|${e.title}').toSet();
    final added = <InboxItem>[];
    for (final r in raw) {
      final ts = (r['ts'] as num?)?.toInt() ?? DateTime.now().millisecondsSinceEpoch;
      final title = '${r['title'] ?? ''}';
      if (!seen.add('$ts|$title')) continue;
      final data = r['data'] is Map ? (r['data'] as Map) : const <Object?, Object?>{};
      final action = _nonEmpty(data['neox_action']);
      final sessionId = _nonEmpty(data['session_id'] ?? data['sessionId']);
      final desktopId = _nonEmpty(data['desktop_id'] ?? data['desktopId']);
      final requestId = _nonEmpty(data['request_id'] ?? data['requestId']);
      final rawKind = '${r['kind'] ?? 'alert'}';
      final mappedKind = switch (action) {
        'agent_approval' || 'agent_ask' => 'wait',
        'agent_done' || 'agent_error' => 'agent',
        final a when a != null && a.startsWith('pilot_') => 'reminder',
        _ => sessionId != null && rawKind == 'alert' ? 'agent' : rawKind,
      };
      final item = InboxItem(
        id: '$ts-n-${added.length}',
        kind: mappedKind,
        title: title,
        body: '${r['body'] ?? ''}',
        ts: ts,
        sessionId: sessionId,
        desktopId: desktopId,
        requestId: requestId,
        action: action,
      );
      _items.add(item);
      added.add(item);
    }
    if (added.isEmpty) return const [];
    _items.sort((a, b) => b.ts.compareTo(a.ts));
    if (_items.length > _max) _items.removeRange(_max, _items.length);
    notifyListeners();
    await _save();
    return added;
  }

  Future<void> markAllRead() async {
    if (unread == 0) return;
    for (final e in _items) {
      e.read = true;
    }
    notifyListeners();
    await _save();
  }

  Future<void> remove(String id) async {
    _items.removeWhere((e) => e.id == id);
    notifyListeners();
    await _save();
  }

  /// 一次删掉一组折叠消息 (单次 notify + 单次落盘).
  Future<void> removeMany(Iterable<String> ids) async {
    final set = ids.toSet();
    if (set.isEmpty) return;
    final before = _items.length;
    _items.removeWhere((e) => set.contains(e.id));
    if (_items.length == before) return;
    notifyListeners();
    await _save();
  }

  /// 标记指定条已读并持久化.
  Future<void> markRead(Iterable<String> ids) async {
    final set = ids.toSet();
    if (set.isEmpty) return;
    var changed = false;
    for (final e in _items) {
      if (set.contains(e.id) && !e.read) {
        e.read = true;
        changed = true;
      }
    }
    if (!changed) return;
    notifyListeners();
    await _save();
  }

  Future<void> clear() async {
    _items.clear();
    notifyListeners();
    await _save();
  }

  /// 点的那条通知要去哪: session = 对应会话 / pilot_today = Pilot「今天」页 / inbox = 消息页
  String openTarget = 'inbox';

  /// 点的是哪一条 ({title, body, data})
  Map<String, Object?>? _openItem;

  /// 当 openTarget == 'session' 时从中解析 session_id
  String? get openSessionId {
    final data = _openItem?['data'];
    if (data is Map) {
      return _nonEmpty(data['session_id'] ?? data['sessionId']);
    }
    return null;
  }

  /// 查看但不消费 (防止重复路由重建时先被旧实例吞掉)
  Map<String, Object?>? peekOpenItem() => _openItem;

  /// 消费并清空
  Map<String, Object?>? takeOpenItem() {
    final it = _openItem;
    _openItem = null;
    return it;
  }

  void clearOpenItem() {
    _openItem = null;
  }

  void requestOpen({String target = 'inbox', Map<String, Object?>? item}) {
    openTarget = target;
    _openItem = item;
    openRequests.value++;
  }

  /// 进程级单例, 不跟着 Provider 一起销毁 (2026-10-18)。
  @override
  // ignore: must_call_super
  void dispose() {}
}

final inboxProvider = ChangeNotifierProvider<InboxStore>((ref) {
  final s = InboxStore.instance;
  s.load();
  return s;
});
