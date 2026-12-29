/// agent_notifier.dart — Agent 事件 → 用户通知统一路由 (4.3.3 升级：前台浮空轻卡 + 后台系统通知).
///
/// 策略:
///   - App 在后台时: 走系统通知 (LocalNotifications.showAgentEvent, 尊重 NotifyPrefs 与安静时段)
///   - App 在前台时:
///       · 若用户正在看同一条会话: 不打扰（时间线/底部审批坞已在眼前）
///       · 若用户在别的会话或其它页面: 记入 InboxStore 并弹出 3.1 极简浮空通知卡 (NeoxNoticeCard)，
///         审批卡支持在浮卡上直接点 ✕ / ✓ 原地批复，无需切换会话！
///   - 同 session 同类事件 30s 降噪（连续多次审批用 requestId 区分，避免漏批）
library;

import 'dart:async';

import 'package:flutter/foundation.dart' show debugPrint, kDebugMode;
import 'package:flutter/scheduler.dart' show SchedulerBinding, AppLifecycleState;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:neox_app/core/i18n/tr.dart';

import '../../shared/widgets/neox_notice_card.dart';
import 'inbox.dart';
import 'local_notifications.dart';
import 'notify_prefs.dart';

/// 远程推送注册器 — 能力保留接口.
abstract class RemotePushRegistrar {
  Future<bool> register();
  Future<void> unregister();
  bool get isSupported;
}

class NoopRemotePushRegistrar implements RemotePushRegistrar {
  const NoopRemotePushRegistrar();

  @override
  Future<bool> register() async => false;

  @override
  Future<void> unregister() async {}

  @override
  bool get isSupported => false;
}

final remotePushRegistrarProvider = Provider<RemotePushRegistrar>(
  (ref) => const NoopRemotePushRegistrar(),
);

/// Agent 事件通知路由 — ws_client_provider 在收到关键事件时调.
class AgentNotifier {
  AgentNotifier();

  /// 由 NeoxApp 注入，避免 core/notifications 反向耦合 features/home 或 core/network.
  static String? Function()? currentSessionIdGetter;
  static String? Function()? currentRouteGetter;
  static void Function(String sessionId)? onOpenSession;
  static Future<bool> Function(String sessionId, String requestId, bool approved)? onApprovalDecision;

  final Map<String, int> _lastShownAt = {};

  bool get _inBackground {
    final state = SchedulerBinding.instance.lifecycleState;
    return state == AppLifecycleState.paused ||
        state == AppLifecycleState.hidden ||
        state == AppLifecycleState.inactive;
  }

  bool _debounced(String key) {
    final now = DateTime.now().millisecondsSinceEpoch;
    final last = _lastShownAt[key] ?? 0;
    if (now - last < 30000) return true;
    _lastShownAt[key] = now;
    if (_lastShownAt.length > 64) {
      final cutoff = now - 300000;
      _lastShownAt.removeWhere((_, t) => t < cutoff);
    }
    return false;
  }

  void _route({
    required String dedupKey,
    required String title,
    required String body,
    required String sessionId,
    required NotifyKind prefKind,
    required NoticeCardKind cardKind,
    String? requestId,
    String? action,
    bool monoSubtitle = false,
  }) {
    if (_inBackground) {
      if (!NotifyPrefs.allows(prefKind)) return;
      if (_debounced(dedupKey)) return;
      if (kDebugMode) debugPrint('[agent-notifier] bg $title ($sessionId)');
      unawaited(
        LocalNotifications.showAgentEvent(
          title: title,
          body: body,
          sessionId: sessionId,
          inboxKind: prefKind == NotifyKind.waiting ? 'wait' : 'agent',
          requestId: requestId,
          action: action,
        ),
      );
      return;
    }

    /* 前台: 用户正在当前会话界面里看着呢（已在 '/' 且就是这条会话），由「思考中」或输入框上方审批坞原地承载，绝不弹顶部通知 */
    final viewing = currentSessionIdGetter?.call();
    if (viewing == sessionId) return;
    /* 已在消息中心里也不用再在顶部重复弹浮卡 */
    if (currentRouteGetter?.call() == '/inbox') return;
    if (!NotifyPrefs.enabled(prefKind)) return;
    if (_debounced(dedupKey)) return;
    if (kDebugMode) debugPrint('[agent-notifier] fg $title ($sessionId)');

    unawaited(
      InboxStore.instance.add(
        kind: prefKind == NotifyKind.waiting ? 'wait' : 'agent',
        title: title,
        body: body,
        sessionId: sessionId,
        requestId: requestId,
        action: action,
      ),
    );

    final canInlineApprove =
        cardKind == NoticeCardKind.approval &&
        requestId != null &&
        requestId.isNotEmpty &&
        onApprovalDecision != null;

    NeoxNoticeCard.show(
      kind: cardKind,
      title: title,
      subtitle: body,
      dedupKey: requestId != null && requestId.isNotEmpty
          ? 'approval-$requestId'
          : dedupKey,
      monoSubtitle: monoSubtitle,
      onTap: () => onOpenSession?.call(sessionId),
      onApprove: canInlineApprove
          ? () => onApprovalDecision!(sessionId, requestId, true)
          : null,
      onReject: canInlineApprove
          ? () => onApprovalDecision!(sessionId, requestId, false)
          : null,
    );
  }

  /// agent 卡在工具审批等用户 — 最高价值通知 (不批 agent 就停着).
  void approvalNeeded(
    String sessionId,
    String toolName, {
    String? requestId,
    String? commandPreview,
    String? deviceName,
  }) {
    final where = (deviceName ?? '').trim();
    final verb = _approvalVerb(toolName);
    final title = where.isNotEmpty ? '$where · $verb' : tr('Mevrel 在等你审批');
    final preview = (commandPreview ?? '').trim();
    final body = preview.isNotEmpty ? preview : tr('Agent 想执行 $toolName，点开确认');
    final key = requestId != null && requestId.isNotEmpty
        ? 'approval-$sessionId-$requestId'
        : 'approval-$sessionId';
    _route(
      dedupKey: key,
      title: title,
      body: body,
      sessionId: sessionId,
      prefKind: NotifyKind.waiting,
      cardKind: NoticeCardKind.approval,
      requestId: requestId,
      action: 'agent_approval',
      monoSubtitle: preview.isNotEmpty,
    );
  }

  /// agent 追问用户.
  void askUserNeeded(String sessionId, String question) {
    _route(
      dedupKey: 'ask-$sessionId',
      title: tr('Mevrel 有问题问你'),
      body: question.isEmpty ? tr('点开回答后任务继续') : question,
      sessionId: sessionId,
      prefKind: NotifyKind.waiting,
      cardKind: NoticeCardKind.ask,
      action: 'agent_ask',
    );
  }

  /// 整轮跑完.
  void turnDone(String sessionId, {String? sessionTitle}) {
    final hasTitle = sessionTitle != null && sessionTitle.trim().isNotEmpty;
    _route(
      dedupKey: 'done-$sessionId',
      title: hasTitle ? tr('「${sessionTitle.trim()}」已完成') : tr('任务跑完了'),
      body: tr('点开查看结果'),
      sessionId: sessionId,
      prefKind: NotifyKind.done,
      cardKind: NoticeCardKind.done,
      action: 'agent_done',
    );
  }

  /// 会话出错 / 被中断.
  void sessionError(String sessionId, String reason) {
    _route(
      dedupKey: 'err-$sessionId',
      title: tr('任务中断了'),
      body: reason.isEmpty ? tr('点开查看原因') : reason,
      sessionId: sessionId,
      prefKind: NotifyKind.done,
      cardKind: NoticeCardKind.error,
      action: 'agent_error',
    );
  }

  static String _approvalVerb(String toolName) {
    final n = toolName.toLowerCase();
    if (n.contains('shell') || n.contains('bash') || n.contains('exec') || n.contains('command')) {
      return tr('运行命令');
    }
    if (n == 'write_file' || n == 'create_file') return tr('新建文件');
    if (n.contains('edit') || n.contains('diff') || n.contains('patch')) return tr('修改文件');
    if (n.contains('delete') || n.contains('remove')) return tr('删除文件');
    return tr('请求授权');
  }
}

final agentNotifierProvider = Provider<AgentNotifier>(
  (ref) => AgentNotifier(),
);
