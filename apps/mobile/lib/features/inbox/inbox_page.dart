/// inbox_page.dart — 「消息」页 2.0 (4.3.3 · 3.1 Liquid Glass v2.1 终稿).
///
/// 设计原则:
///   1. 统一 3.1 顶部栏 (`ClayPage`) + 轻量分类筛选胶囊 (`全部 / 待处理 / 简报 / 系统`) + 按天单块通透玻璃分组.
///   2. 零彩底大圆球、零杂乱小圆点: 用 19px 极细线性语义图标 + 字重与钴蓝时间戳区分未读/已读.
///   3. 同一天内连续重复的同名非会话通知自动折叠 (`×N`), 详情弹层支持编号简报排版 (`01/02/03`)、
///      直达今日简报, 以及系统运维类一键「静默此类通知」(同步写入 NotifyPrefs.ops).
library;

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/edition/edition.dart';
import '../../core/i18n/tr.dart';
import '../../core/notifications/inbox.dart';
import '../../core/notifications/notify_prefs.dart';
import '../../features/home/state/current_session_provider.dart';
import '../../shared/clay/clay.dart';
import '../../shared/widgets/neox_toast.dart';
import '../pilot/pilot_avatar.dart';
import '../pilot/pilot_link.dart' show PilotLook;

String _timeLabel(int ts, {DateTime? now}) {
  final t = DateTime.fromMillisecondsSinceEpoch(ts);
  final ref = now ?? DateTime.now();
  final hm = '${t.hour.toString().padLeft(2, '0')}:${t.minute.toString().padLeft(2, '0')}';
  if (t.year == ref.year && t.month == ref.month && t.day == ref.day) return hm;
  final y = ref.subtract(const Duration(days: 1));
  if (t.year == y.year && t.month == y.month && t.day == y.day) return '${tr('昨天')} $hm';
  return '${t.month}/${t.day} $hm';
}

String _dayLabel(int ts, {DateTime? now}) {
  final t = DateTime.fromMillisecondsSinceEpoch(ts);
  final today = now ?? DateTime.now();
  final d = DateTime(t.year, t.month, t.day);
  final diff = DateTime(today.year, today.month, today.day).difference(d).inDays;
  if (diff == 0) return tr('今天');
  if (diff == 1) return tr('昨天');
  return tr('更早');
}

/// 会话类的消息 (点了回到那个对话).
bool _isSession(InboxItem i) => (i.kind == 'agent' || i.kind == 'wait') && i.sessionId != null;

/// 语义分类 — 决定图标与筛选归属.
enum InboxCategory { call, wait, agent, brief, reminder, system, alert }

enum InboxFilter { all, wait, brief, system }

final _kBriefTitleRe = RegExp(r'早上好|午安|晚安|简报|今天.*件事|Good morning|Daily brief', caseSensitive: false);
final _kSystemTitleRe = RegExp(r'路由|自动调整|档位|权重|同步|策略|系统|route|routing|auto[- ]?adjust', caseSensitive: false);

InboxCategory classifyInboxItem(InboxItem item) {
  switch (item.kind) {
    case 'call':
      return InboxCategory.call;
    case 'wait':
      return InboxCategory.wait;
    case 'agent':
      return InboxCategory.agent;
    case 'reminder':
      return _kBriefTitleRe.hasMatch(item.title) ? InboxCategory.brief : InboxCategory.reminder;
    default:
      if (_kBriefTitleRe.hasMatch(item.title)) return InboxCategory.brief;
      if (_kSystemTitleRe.hasMatch(item.title) || _kSystemTitleRe.hasMatch(item.body)) {
        return InboxCategory.system;
      }
      return InboxCategory.alert;
  }
}

bool matchesInboxFilter(InboxItem item, InboxFilter filter) {
  if (filter == InboxFilter.all) return true;
  final cat = classifyInboxItem(item);
  return switch (filter) {
    InboxFilter.all => true,
    InboxFilter.wait => cat == InboxCategory.wait || cat == InboxCategory.agent || cat == InboxCategory.call,
    InboxFilter.brief => cat == InboxCategory.brief || cat == InboxCategory.reminder,
    InboxFilter.system => cat == InboxCategory.system || cat == InboxCategory.alert,
  };
}

/// 列表展示单元 — 单条消息, 或同一天内连续折叠的同名系统/推送通知组.
class InboxDisplayEntry {
  const InboxDisplayEntry(this.items);

  final List<InboxItem> items;

  InboxItem get latest => items.first;
  int get count => items.length;
  bool get isGrouped => items.length > 1;
  bool get hasUnread => items.any((e) => !e.read);
  String get key => items.map((e) => e.id).join('|');
  List<String> get ids => [for (final e in items) e.id];
}

class InboxDayGroup {
  const InboxDayGroup({required this.label, required this.entries});
  final String label;
  final List<InboxDisplayEntry> entries;
}

/// 按天分组并折叠同一天内连续重复的同名非会话通知.
List<InboxDayGroup> groupInboxItemsForDisplay(List<InboxItem> items, {DateTime? now}) {
  final dayBuckets = <String, List<InboxItem>>{};
  for (final it in items) {
    dayBuckets.putIfAbsent(_dayLabel(it.ts, now: now), () => []).add(it);
  }
  final out = <InboxDayGroup>[];
  for (final bucket in dayBuckets.entries) {
    final entries = <InboxDisplayEntry>[];
    for (final item in bucket.value) {
      final normTitle = item.title.trim();
      final canFold = !_isSession(item) && normTitle.isNotEmpty;
      if (canFold && entries.isNotEmpty) {
        final prev = entries.last;
        if (!_isSession(prev.latest) &&
            prev.latest.title.trim() == normTitle &&
            classifyInboxItem(prev.latest) == classifyInboxItem(item)) {
          entries[entries.length - 1] = InboxDisplayEntry([...prev.items, item]);
          continue;
        }
      }
      entries.add(InboxDisplayEntry([item]));
    }
    out.add(InboxDayGroup(label: bucket.key, entries: entries));
  }
  return out;
}

/// 把分号串起来的简报拆成可读条目 (至少 2 段且非空才拆).
List<String> splitBriefBullets(String body) {
  final trimmed = body.trim();
  if (trimmed.isEmpty) return const [];
  if (!trimmed.contains('；') && !trimmed.contains('; ')) return const [];
  final parts = trimmed
      .split(RegExp(r'[；;]\s*'))
      .map((s) => s.trim())
      .where((s) => s.isNotEmpty)
      .toList(growable: false);
  return parts.length >= 2 ? parts : const [];
}

class InboxPage extends ConsumerStatefulWidget {
  const InboxPage({super.key});

  @override
  ConsumerState<InboxPage> createState() => _InboxPageState();
}

class _InboxPageState extends ConsumerState<InboxPage> {
  InboxFilter _filter = InboxFilter.all;

  @override
  void dispose() {
    super.dispose();
    Future.microtask(InboxStore.instance.markAllRead);
  }

  Future<void> _confirmClear() async {
    final ok = await showClaySheet<bool>(
      context,
      builder: (ctx) {
        final c = ClayInk.of(ctx);
        return Padding(
          padding: const EdgeInsets.fromLTRB(24, 4, 24, 16),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(tr('清空消息？'), style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700, color: c.ink)),
              const SizedBox(height: 8),
              Text(tr('只清这台手机上的记录，电脑上的不受影响。'), style: TextStyle(fontSize: 14.5, color: c.grey)),
              const SizedBox(height: 22),
              Row(children: [
                Expanded(child: ClayButton(label: tr('取消'), size: ClayButtonSize.large, expand: true, onTap: () => Navigator.pop(ctx, false))),
                const SizedBox(width: 12),
                Expanded(child: ClayButton(label: tr('清空'), kind: ClayButtonKind.danger, size: ClayButtonSize.large, expand: true, onTap: () => Navigator.pop(ctx, true))),
              ]),
            ],
          ),
        );
      },
    );
    if (ok == true) await InboxStore.instance.clear();
  }

  void _open(InboxDisplayEntry entry) {
    InboxStore.instance.markRead(entry.ids);
    final latest = entry.latest;
    if (!entry.isGrouped && _isSession(latest)) {
      openSessionOnHome(context, ref, latest.sessionId!);
      return;
    }
    final cat = classifyInboxItem(latest);
    final pilotAvailable = ref.read(editionProvider).pilotAvailable;
    final bullets = cat == InboxCategory.brief ? splitBriefBullets(latest.body) : const <String>[];

    showClaySheet<void>(
      context,
      builder: (ctx) {
        return StatefulBuilder(
          builder: (ctx, setSheetState) {
            final c = ClayInk.of(ctx);
            final opsOn = NotifyPrefs.enabled(NotifyKind.ops);
            return ConstrainedBox(
              constraints: BoxConstraints(maxHeight: MediaQuery.of(ctx).size.height * 0.72),
              child: SingleChildScrollView(
                padding: const EdgeInsets.fromLTRB(24, 4, 24, 24),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Row(
                      crossAxisAlignment: CrossAxisAlignment.center,
                      children: [
                        _CategoryIcon(category: cat, size: 22),
                        const SizedBox(width: 11),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                latest.title,
                                style: TextStyle(fontSize: 16.5, fontWeight: FontWeight.w700, color: c.ink, height: 1.25),
                              ),
                              const SizedBox(height: 2),
                              Text(
                                entry.isGrouped
                                    ? tr('最近一次 ${_timeLabel(latest.ts)} · 共 ${entry.count} 条')
                                    : _timeLabel(latest.ts),
                                style: TextStyle(
                                  fontSize: 12.5,
                                  color: c.grey,
                                  fontFeatures: const [FontFeature.tabularFigures()],
                                ),
                              ),
                            ],
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 16),
                    if (bullets.isNotEmpty)
                      Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          for (var i = 0; i < bullets.length; i++) ...[
                            if (i > 0) const SizedBox(height: 10),
                            Row(
                              crossAxisAlignment: CrossAxisAlignment.baseline,
                              textBaseline: TextBaseline.alphabetic,
                              children: [
                                Text(
                                  '${i + 1}'.padLeft(2, '0'),
                                  style: TextStyle(
                                    fontSize: 11.5,
                                    fontWeight: FontWeight.w600,
                                    color: c.faint,
                                    fontFeatures: const [FontFeature.tabularFigures()],
                                  ),
                                ),
                                const SizedBox(width: 10),
                                Expanded(
                                  child: SelectableText(
                                    bullets[i],
                                    style: TextStyle(fontSize: 14.5, color: c.ink, height: 1.55),
                                  ),
                                ),
                              ],
                            ),
                          ],
                        ],
                      )
                    else
                      SelectableText(
                        latest.body.isEmpty ? tr('（没有正文）') : latest.body,
                        style: TextStyle(fontSize: 14.5, color: c.ink, height: 1.6),
                      ),
                    if (entry.isGrouped) ...[
                      const SizedBox(height: 18),
                      Text(
                        tr('同日记录'),
                        style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: c.grey),
                      ),
                      const SizedBox(height: 8),
                      DecoratedBox(
                        decoration: BoxDecoration(
                          color: c.fill,
                          borderRadius: BorderRadius.circular(14),
                        ),
                        child: Column(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            for (var i = 0; i < entry.items.length; i++) ...[
                              if (i > 0)
                                Padding(
                                  padding: const EdgeInsets.symmetric(horizontal: 12),
                                  child: Container(height: 0.6, color: c.hairline),
                                ),
                              Padding(
                                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                                child: Row(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    Text(
                                      _timeLabel(entry.items[i].ts),
                                      style: TextStyle(
                                        fontSize: 12,
                                        color: c.grey,
                                        fontFeatures: const [FontFeature.tabularFigures()],
                                      ),
                                    ),
                                    const SizedBox(width: 12),
                                    Expanded(
                                      child: Text(
                                        entry.items[i].body.isEmpty ? entry.items[i].title : entry.items[i].body,
                                        style: TextStyle(fontSize: 13, color: c.ink, height: 1.45),
                                      ),
                                    ),
                                  ],
                                ),
                              ),
                            ],
                          ],
                        ),
                      ),
                    ],
                    if (cat == InboxCategory.brief && pilotAvailable) ...[
                      const SizedBox(height: 20),
                      ClayButton(
                        label: tr('打开今日简报'),
                        kind: ClayButtonKind.ink,
                        size: ClayButtonSize.large,
                        expand: true,
                        onTap: () {
                          Navigator.pop(ctx);
                          context.push('/pilot/today');
                        },
                      ),
                    ] else if (cat == InboxCategory.system) ...[
                      const SizedBox(height: 18),
                      Row(
                        children: [
                          Expanded(
                            child: ClayButton(
                              label: opsOn ? tr('静默此类通知') : tr('恢复提醒'),
                              kind: ClayButtonKind.clay,
                              size: ClayButtonSize.large,
                              expand: true,
                              onTap: () async {
                                await NotifyPrefs.set(NotifyKind.ops, !opsOn);
                                ref.read(notifyPrefsVersionProvider.notifier).state++;
                                setSheetState(() {});
                                NeoxToast.show(opsOn ? tr('系统动态已静默，后续仅收进消息页') : tr('已恢复系统动态静默通知'));
                              },
                            ),
                          ),
                          if (entry.isGrouped) ...[
                            const SizedBox(width: 10),
                            Expanded(
                              child: ClayButton(
                                label: tr('删除这 ${entry.count} 条'),
                                kind: ClayButtonKind.danger,
                                size: ClayButtonSize.large,
                                expand: true,
                                onTap: () {
                                  Navigator.pop(ctx);
                                  InboxStore.instance.removeMany(entry.ids);
                                },
                              ),
                            ),
                          ],
                        ],
                      ),
                    ] else if (entry.isGrouped) ...[
                      const SizedBox(height: 18),
                      ClayButton(
                        label: tr('删除这 ${entry.count} 条'),
                        kind: ClayButtonKind.clay,
                        size: ClayButtonSize.large,
                        expand: true,
                        onTap: () {
                          Navigator.pop(ctx);
                          InboxStore.instance.removeMany(entry.ids);
                        },
                      ),
                    ],
                  ],
                ),
              ),
            );
          },
        );
      },
    );
  }

  @override
  Widget build(BuildContext context) {
    final store = ref.watch(inboxProvider);
    final items = store.items;
    final unread = store.unread;
    final filtered = items.where((e) => matchesInboxFilter(e, _filter)).toList(growable: false);
    final dayGroups = groupInboxItemsForDisplay(filtered);

    return ClayPage(
      title: tr('消息'),
      subtitle: unread > 0 ? tr('$unread 条未读') : null,
      actions: [
        if (unread > 0)
          ClayButton(
            label: tr('全部已读'),
            kind: ClayButtonKind.text,
            size: ClayButtonSize.small,
            onTap: () => InboxStore.instance.markAllRead(),
          ),
        if (items.isNotEmpty)
          ClayButton(
            label: tr('清空'),
            kind: ClayButtonKind.text,
            size: ClayButtonSize.small,
            onTap: _confirmClear,
          ),
      ],
      body: items.isEmpty
          ? _InboxEmpty(pilotAvailable: ref.watch(editionProvider).pilotAvailable)
          : Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Padding(
                  padding: const EdgeInsets.only(top: 2, bottom: 8),
                  child: ClayFilterPills<InboxFilter>(
                    padding: const EdgeInsets.symmetric(horizontal: 16),
                    value: _filter,
                    onChanged: (v) => setState(() => _filter = v),
                    options: [
                      (InboxFilter.all, tr('全部')),
                      (InboxFilter.wait, tr('待处理')),
                      (InboxFilter.brief, tr('简报')),
                      (InboxFilter.system, tr('系统')),
                    ],
                  ),
                ),
                Expanded(
                  child: dayGroups.isEmpty
                      ? Center(
                          child: Text(
                            tr('该分类下暂无消息'),
                            style: TextStyle(fontSize: 13.5, color: ClayInk.of(context).grey),
                          ),
                        )
                      : ListView(
                          padding: const EdgeInsets.fromLTRB(0, 0, 0, 36),
                          children: [
                            for (final g in dayGroups)
                              _InboxDaySection(
                                group: g,
                                onOpen: _open,
                                onDismiss: (entry) => InboxStore.instance.removeMany(entry.ids),
                              ),
                          ],
                        ),
                ),
              ],
            ),
    );
  }
}

class _InboxEmpty extends StatelessWidget {
  const _InboxEmpty({required this.pilotAvailable});
  final bool pilotAvailable;

  @override
  Widget build(BuildContext context) {
    final c = ClayInk.of(context);
    return Center(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(32, 0, 32, 72),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(Icons.notifications_none_rounded, size: 32, color: c.faint),
            const SizedBox(height: 14),
            Text(
              tr('还没有消息'),
              style: TextStyle(fontSize: 16, fontWeight: FontWeight.w600, color: c.ink),
            ),
            const SizedBox(height: 6),
            Text(
              pilotAvailable
                  ? tr('Pilot 找你、任务做完、到点提醒，都会记在这里')
                  : tr('任务做完、到点提醒，都会记在这里'),
              textAlign: TextAlign.center,
              style: TextStyle(fontSize: 13.5, color: c.grey, height: 1.5),
            ),
          ],
        ),
      ),
    );
  }
}

/// 按天收拢进单块 3.1 柔光薄玻璃面, 行间发丝线分隔.
class _InboxDaySection extends StatelessWidget {
  const _InboxDaySection({
    required this.group,
    required this.onOpen,
    required this.onDismiss,
  });

  final InboxDayGroup group;
  final void Function(InboxDisplayEntry) onOpen;
  final void Function(InboxDisplayEntry) onDismiss;

  @override
  Widget build(BuildContext context) {
    final c = ClayInk.of(context);
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 4, 16, 10),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(10, 6, 0, 7),
            child: Text(
              group.label,
              style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w500, color: c.grey, height: 1.3),
            ),
          ),
          DecoratedBox(
            decoration: BoxDecoration(
              borderRadius: BorderRadius.circular(22),
              color: c.frost
                  ? const Color(0x8CFFFFFF)
                  : c.dark
                      ? const Color(0x0DFFFFFF)
                      : c.slab,
              border: c.frost
                  ? Border.all(color: const Color(0xA6FFFFFF), width: 0.7)
                  : c.dark
                      ? Border.all(color: const Color(0x16FFFFFF), width: 0.6)
                      : null,
              boxShadow: c.frost
                  ? const [
                      BoxShadow(color: Color(0x0A1E2D46), blurRadius: 12, offset: Offset(0, 4)),
                    ]
                  : c.dark
                      ? null
                      : const [
                          BoxShadow(color: Color(0x0E402D19), blurRadius: 12, offset: Offset(0, 4)),
                        ],
            ),
            child: ClipRRect(
              borderRadius: BorderRadius.circular(22),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  for (var i = 0; i < group.entries.length; i++) ...[
                    if (i > 0)
                      Padding(
                        padding: const EdgeInsets.only(left: 48, right: 16),
                        child: Container(height: 0.6, color: c.hairline),
                      ),
                    _InboxRow(
                      entry: group.entries[i],
                      onTap: () => onOpen(group.entries[i]),
                      onDismissed: () => onDismiss(group.entries[i]),
                    ),
                  ],
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }
}

/// 极细裸线语义图标 (v2.1 终稿: 去掉彩底大圆球和杂乱小圆点).
class _CategoryIcon extends StatelessWidget {
  const _CategoryIcon({required this.category, this.size = 19});
  final InboxCategory category;
  final double size;

  @override
  Widget build(BuildContext context) {
    final c = ClayInk.of(context);
    if (category == InboxCategory.call) {
      return const PilotAvatar(look: PilotLook.cat, size: 22);
    }
    final (IconData icon, Color fg) = switch (category) {
      InboxCategory.wait => (Icons.terminal_rounded, c.amberInk),
      InboxCategory.agent => (Icons.check_circle_outline_rounded, c.greenInk),
      InboxCategory.brief => (Icons.wb_sunny_outlined, c.cobalt),
      InboxCategory.reminder => (Icons.schedule_rounded, c.cobalt),
      InboxCategory.system => (Icons.tune_rounded, c.grey),
      InboxCategory.alert || InboxCategory.call => (Icons.notifications_none_rounded, c.ink.withValues(alpha: 0.72)),
    };
    return SizedBox(
      width: size + 2,
      height: size + 2,
      child: Center(child: Icon(icon, size: size, color: fg)),
    );
  }
}

class _InboxRow extends StatelessWidget {
  const _InboxRow({
    required this.entry,
    required this.onTap,
    required this.onDismissed,
  });

  final InboxDisplayEntry entry;
  final VoidCallback onTap;
  final VoidCallback onDismissed;

  @override
  Widget build(BuildContext context) {
    final c = ClayInk.of(context);
    final item = entry.latest;
    final cat = classifyInboxItem(item);
    final unread = entry.hasUnread;
    final quietSystem = cat == InboxCategory.system;
    final bullets = cat == InboxCategory.brief ? splitBriefBullets(item.body) : const <String>[];
    final preview = bullets.isNotEmpty ? bullets.join(' · ') : item.body;

    return Dismissible(
      key: ValueKey(entry.key),
      direction: DismissDirection.endToStart,
      background: Container(
        alignment: Alignment.centerRight,
        padding: const EdgeInsets.only(right: 22),
        color: c.redSoft,
        child: Icon(Icons.delete_outline_rounded, size: 20, color: c.redInk),
      ),
      onDismissed: (_) => onDismissed(),
      child: InkWell(
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(16, 13, 14, 13),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.center,
            children: [
              Opacity(
                opacity: unread ? 1.0 : 0.72,
                child: _CategoryIcon(category: cat),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      crossAxisAlignment: CrossAxisAlignment.center,
                      children: [
                        Expanded(
                          child: Row(
                            children: [
                              Flexible(
                                child: Text(
                                  item.title,
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: TextStyle(
                                    fontSize: 14.5,
                                    fontWeight: unread && !quietSystem ? FontWeight.w600 : FontWeight.w500,
                                    color: quietSystem ? c.ink.withValues(alpha: 0.78) : c.ink,
                                    letterSpacing: -0.1,
                                  ),
                                ),
                              ),
                              if (entry.isGrouped) ...[
                                const SizedBox(width: 6),
                                Text(
                                  '×${entry.count}',
                                  style: TextStyle(
                                    fontSize: 12,
                                    fontWeight: FontWeight.w600,
                                    color: c.grey,
                                    fontFeatures: const [FontFeature.tabularFigures()],
                                  ),
                                ),
                              ],
                            ],
                          ),
                        ),
                        const SizedBox(width: 8),
                        /* 字重 + 钴蓝时间戳区分未读（告别压在图标/标题上的生硬圆点） */
                        Text(
                          _timeLabel(item.ts),
                          style: TextStyle(
                            fontSize: 12,
                            fontWeight: unread && !quietSystem ? FontWeight.w600 : FontWeight.w400,
                            color: unread && !quietSystem ? c.cobalt : c.faint,
                            fontFeatures: const [FontFeature.tabularFigures()],
                          ),
                        ),
                      ],
                    ),
                    if (preview.isNotEmpty) ...[
                      const SizedBox(height: 3),
                      Text(
                        preview,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(
                          fontSize: 12.5,
                          color: c.grey,
                          height: 1.4,
                        ),
                      ),
                    ],
                  ],
                ),
              ),
              const SizedBox(width: 4),
              Icon(Icons.chevron_right_rounded, size: 17, color: c.faint),
            ],
          ),
        ),
      ),
    );
  }
}
