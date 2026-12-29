/// neox_notice_card.dart — 3.1 Liquid Glass 极简浮空通知卡 (4.3.3 · v2.1 终稿).
///
/// 设计原则（严格按 4.3.3 终稿）:
///   - 紧凑单排 2 行（~60–64px），绝不撑成多层厚卡
///   - 零左切彩条、零彩底图标球、零孤立圆点、零灰底套框、零冗余 `×` / 拖条 /「查看」按钮
///   - 高不透明重度磨砂（白玻璃 96% / 黑玻璃 96% + BackdropFilter blur 24），彻底杜绝底下顶栏透字打架
///   - 左侧 18px 极细线性语义图标，点卡片本体直达目标，上滑收起
///   - 仅审批卡右侧并排 32px 圆形 `✕ / ✓` 原地秒批，简报/提醒右置 32px `⏰` 延后 30 分钟
library;

import 'dart:async';
import 'dart:ui' show ImageFilter;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'package:neox_app/core/i18n/tr.dart';
import '../clay/clay.dart';
import '../theme/neox_tokens.dart';

enum NoticeCardKind { approval, ask, done, brief, error }

class NoticeCardData {
  NoticeCardData({
    required this.id,
    required this.kind,
    required this.title,
    required this.subtitle,
    this.dedupKey,
    this.monoSubtitle = false,
    this.duration,
    this.onTap,
    this.onApprove,
    this.onReject,
    this.onSnooze,
  });

  final int id;
  final NoticeCardKind kind;
  final String title;
  final String subtitle;
  final String? dedupKey;
  final bool monoSubtitle;
  final Duration? duration;
  final VoidCallback? onTap;
  final Future<bool> Function()? onApprove;
  final Future<bool> Function()? onReject;
  final Future<void> Function()? onSnooze;
}

class NeoxNoticeCard {
  NeoxNoticeCard._();

  static final ValueNotifier<NoticeCardData?> current = ValueNotifier(null);
  static final List<NoticeCardData> _queue = [];
  static Timer? _timer;
  static int _seq = 0;

  static void show({
    required NoticeCardKind kind,
    required String title,
    required String subtitle,
    String? dedupKey,
    bool monoSubtitle = false,
    Duration? duration,
    VoidCallback? onTap,
    Future<bool> Function()? onApprove,
    Future<bool> Function()? onReject,
    Future<void> Function()? onSnooze,
  }) {
    final item = NoticeCardData(
      id: ++_seq,
      kind: kind,
      title: title.trim(),
      subtitle: subtitle.trim(),
      dedupKey: dedupKey,
      monoSubtitle: monoSubtitle,
      duration: duration,
      onTap: onTap,
      onApprove: onApprove,
      onReject: onReject,
      onSnooze: onSnooze,
    );
    if (dedupKey != null) {
      if (current.value?.dedupKey == dedupKey) {
        current.value = item;
        _armTimer(item);
        return;
      }
      _queue.removeWhere((e) => e.dedupKey == dedupKey);
    }
    if (current.value == null) {
      current.value = item;
      _armTimer(item);
    } else {
      if (_queue.length >= 3) _queue.removeAt(0);
      _queue.add(item);
    }
  }

  static void dismissByKey(String key) {
    _queue.removeWhere((e) => e.dedupKey == key);
    if (current.value?.dedupKey == key) {
      dismissCurrent();
    }
  }

  static void dismissCurrent() {
    _timer?.cancel();
    if (_queue.isNotEmpty) {
      final next = _queue.removeAt(0);
      current.value = next;
      _armTimer(next);
    } else {
      current.value = null;
    }
  }

  static void clearAll() {
    _timer?.cancel();
    _queue.clear();
    current.value = null;
  }

  static void _armTimer(NoticeCardData item) {
    _timer?.cancel();
    final d = item.duration ??
        (item.kind == NoticeCardKind.approval
            ? const Duration(seconds: 9)
            : const Duration(milliseconds: 4800));
    _timer = Timer(d, dismissCurrent);
  }
}

/// 挂在 MaterialApp.builder 顶层（位于 NeoxToastLayer 之上或并列），负责展示可交互浮空通知卡。
class NeoxNoticeCardLayer extends StatelessWidget {
  const NeoxNoticeCardLayer({super.key, required this.child});
  final Widget child;

  @override
  Widget build(BuildContext context) {
    return Stack(
      children: [
        child,
        Positioned(
          top: MediaQuery.paddingOf(context).top + 6,
          left: 12,
          right: 12,
          child: ValueListenableBuilder<NoticeCardData?>(
            valueListenable: NeoxNoticeCard.current,
            builder: (context, data, _) => AnimatedSwitcher(
              duration: const Duration(milliseconds: 220),
              switchInCurve: Curves.easeOutCubic,
              switchOutCurve: Curves.easeInCubic,
              transitionBuilder: (c, anim) => FadeTransition(
                opacity: anim,
                child: SlideTransition(
                  position: Tween(begin: const Offset(0, -0.35), end: Offset.zero).animate(anim),
                  child: c,
                ),
              ),
              child: data == null
                  ? const SizedBox.shrink()
                  : _NoticeCapsule(key: ValueKey(data.id), data: data),
            ),
          ),
        ),
      ],
    );
  }
}

class _NoticeCapsule extends StatefulWidget {
  const _NoticeCapsule({super.key, required this.data});
  final NoticeCardData data;

  @override
  State<_NoticeCapsule> createState() => _NoticeCapsuleState();
}

class _NoticeCapsuleState extends State<_NoticeCapsule> {
  bool _busy = false;
  String? _feedback;
  Color? _feedbackColor;

  IconData get _icon => switch (widget.data.kind) {
        NoticeCardKind.approval => Icons.terminal_rounded,
        NoticeCardKind.ask => Icons.chat_bubble_outline_rounded,
        NoticeCardKind.done => Icons.check_circle_outline_rounded,
        NoticeCardKind.brief => Icons.wb_sunny_outlined,
        NoticeCardKind.error => Icons.error_outline_rounded,
      };

  Color _iconColor(ClayInk c) => switch (widget.data.kind) {
        NoticeCardKind.approval => c.amberInk,
        NoticeCardKind.ask => c.cobalt,
        NoticeCardKind.done => c.greenInk,
        NoticeCardKind.brief => c.cobalt,
        NoticeCardKind.error => c.redInk,
      };

  Future<void> _runDecision(bool approve) async {
    if (_busy) return;
    final fn = approve ? widget.data.onApprove : widget.data.onReject;
    if (fn == null) return;
    HapticFeedback.lightImpact();
    setState(() => _busy = true);
    final ok = await fn();
    if (!mounted) return;
    if (ok) {
      final c = ClayInk.of(context);
      setState(() {
        _busy = false;
        _feedback = approve ? tr('已允许') : tr('已拒绝');
        _feedbackColor = approve ? c.greenInk : c.redInk;
      });
      Future<void>.delayed(const Duration(milliseconds: 900), () {
        if (mounted && NeoxNoticeCard.current.value?.id == widget.data.id) {
          NeoxNoticeCard.dismissCurrent();
        }
      });
    } else {
      setState(() => _busy = false);
    }
  }

  Future<void> _runSnooze() async {
    if (_busy || widget.data.onSnooze == null) return;
    HapticFeedback.lightImpact();
    setState(() => _busy = true);
    await widget.data.onSnooze!();
    if (!mounted) return;
    final c = ClayInk.of(context);
    setState(() {
      _busy = false;
      _feedback = tr('30 分钟后');
      _feedbackColor = c.cobalt;
    });
    Future<void>.delayed(const Duration(milliseconds: 900), () {
      if (mounted && NeoxNoticeCard.current.value?.id == widget.data.id) {
        NeoxNoticeCard.dismissCurrent();
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    final c = ClayInk.of(context);
    final bg = c.dark
        ? const Color(0xF522242C)
        : c.frost
            ? const Color(0xF5FCFDFF)
            : c.slab;
    final edge = c.dark
        ? const Color(0x20FFFFFF)
        : c.frost
            ? const Color(0xFAFFFFFF)
            : c.line;
    final subStyle = widget.data.monoSubtitle
        ? TextStyle(
            fontFamily: NeoxMono.family,
            fontFamilyFallback: NeoxMono.fallback,
            fontSize: 12,
            color: c.grey,
            height: 1.3,
          )
        : TextStyle(fontSize: 12.5, color: c.grey, height: 1.3);

    Widget trailing;
    if (_feedback != null) {
      trailing = Text(
        _feedback!,
        style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: _feedbackColor ?? c.ink),
      );
    } else if (_busy) {
      trailing = SizedBox(
        width: 16,
        height: 16,
        child: CircularProgressIndicator(strokeWidth: 1.8, color: c.grey),
      );
    } else if (widget.data.kind == NoticeCardKind.approval &&
        widget.data.onApprove != null &&
        widget.data.onReject != null) {
      trailing = Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          _MiniCircleBtn(
            icon: Icons.close_rounded,
            tooltip: tr('拒绝'),
            bg: c.fill,
            fg: c.ink,
            onTap: () => _runDecision(false),
          ),
          const SizedBox(width: 6),
          _MiniCircleBtn(
            icon: Icons.check_rounded,
            tooltip: tr('允许'),
            bg: c.primary,
            fg: c.onPrimary,
            onTap: () => _runDecision(true),
          ),
        ],
      );
    } else if (widget.data.kind == NoticeCardKind.brief && widget.data.onSnooze != null) {
      trailing = _MiniCircleBtn(
        icon: Icons.schedule_rounded,
        tooltip: tr('30 分钟后'),
        bg: c.fill,
        fg: c.ink,
        onTap: _runSnooze,
      );
    } else {
      trailing = Icon(Icons.chevron_right_rounded, size: 18, color: c.faint);
    }

    return Dismissible(
      key: ValueKey('notice-dismiss-${widget.data.id}'),
      direction: DismissDirection.up,
      onDismissed: (_) => NeoxNoticeCard.dismissCurrent(),
      child: Material(
        color: Colors.transparent,
        child: GestureDetector(
          behavior: HitTestBehavior.opaque,
          onTap: () {
            final tap = widget.data.onTap;
            NeoxNoticeCard.dismissCurrent();
            tap?.call();
          },
          child: ClipRRect(
            borderRadius: BorderRadius.circular(22),
            child: BackdropFilter(
              filter: ImageFilter.blur(sigmaX: 24, sigmaY: 24),
              child: Container(
                padding: const EdgeInsets.fromLTRB(14, 11, 12, 11),
                decoration: BoxDecoration(
                  color: bg,
                  borderRadius: BorderRadius.circular(22),
                  border: Border.all(color: edge, width: 0.75),
                  boxShadow: [
                    BoxShadow(
                      color: c.dark ? const Color(0x88000000) : const Color(0x2218243A),
                      blurRadius: 28,
                      offset: const Offset(0, 10),
                    ),
                  ],
                ),
                child: Row(
                  children: [
                    Icon(_icon, size: 19, color: _iconColor(c)),
                    const SizedBox(width: 11),
                    Expanded(
                      child: Column(
                        mainAxisSize: MainAxisSize.min,
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            widget.data.title,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(
                              fontSize: 13.5,
                              fontWeight: FontWeight.w600,
                              color: c.ink,
                              height: 1.25,
                            ),
                          ),
                          if (widget.data.subtitle.isNotEmpty) ...[
                            const SizedBox(height: 2),
                            Text(
                              widget.data.subtitle,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: subStyle,
                            ),
                          ],
                        ],
                      ),
                    ),
                    const SizedBox(width: 10),
                    trailing,
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _MiniCircleBtn extends StatelessWidget {
  const _MiniCircleBtn({
    required this.icon,
    required this.tooltip,
    required this.bg,
    required this.fg,
    required this.onTap,
  });

  final IconData icon;
  final String tooltip;
  final Color bg;
  final Color fg;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return Tooltip(
      message: tooltip,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: onTap,
        child: Container(
          width: 32,
          height: 32,
          decoration: BoxDecoration(color: bg, shape: BoxShape.circle),
          alignment: Alignment.center,
          child: Icon(icon, size: 16, color: fg),
        ),
      ),
    );
  }
}
