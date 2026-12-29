/// pilot_today_page.dart — Pilot 的「今天」(4.3.3 · 3.1 Liquid Glass 焕新).
///
/// 4.3.3 升级:
///   - 迁移至透明 ClayPage，彻底消除白玻璃 / 黑玻璃下的不透明实心底色断层
///   - 卡片统一换 3.1 ClaySlab + ClayButton（去重阴影、去 3D 渐变按钮、去固定 36px 按钮高度裁切）
///   - 推送卡片采用非竞态 peekOpenItem() + 显式清理，且分号简报按 01/02/03 编号排版
///   - 答复抽屉升级为 3.1 showClaySheet + Markdown 渲染 + 一键复制
library;

import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_markdown_plus/flutter_markdown_plus.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:neox_app/core/i18n/tr.dart';
import 'package:share_plus/share_plus.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../core/notifications/inbox.dart';
import '../../core/notifications/local_notifications.dart';
import '../../core/pilot/pilot_cloud.dart';
import '../../core/pilot/pilot_records.dart';
import '../../core/pilot/weather.dart';
import '../../shared/clay/clay.dart';
import '../../shared/theme/neox_tokens.dart';
import '../../shared/widgets/neox_toast.dart';
import '../inbox/inbox_page.dart' show splitBriefBullets;
import 'context_sense.dart';
import 'pilot_jarvis_page.dart';
import 'pilot_link.dart';
import 'pilot_records_page.dart';
import 'pilot_talk.dart';
import 'pilot_team_page.dart';

/// 洞察的 domain → 房间的陶土图标 (跟我的世界同一套)
String clayOfDomain(String domain) => switch (domain) {
      'money' => 'i-coins',
      'home' => 'i-house',
      'social' || 'day' => 'i-person',
      'work' => 'i-laptop',
      'place' => 'i-route',
      'mood' => 'i-heart',
      'me' => 'i-book',
      _ => 'i-pulse',
    };

class PilotTodayPage extends ConsumerStatefulWidget {
  const PilotTodayPage({super.key, this.pilot});

  final PilotContact? pilot;

  @override
  ConsumerState<PilotTodayPage> createState() => _PilotTodayPageState();
}

class _PilotTodayPageState extends ConsumerState<PilotTodayPage> {
  PilotToday? _today;
  WeatherNow? _weather;
  PilotContact? _pilot;
  String? _error;
  final Set<String> _done = {};

  PilotRecordsApi? get _api => ref.read(pilotCloudProvider)?.records;

  Map<String, Object?>? _tapped;

  @override
  void initState() {
    super.initState();
    _pilot = widget.pilot;
    _tapped = InboxStore.instance.peekOpenItem();
    InboxStore.instance.openRequests.addListener(_onOpenRequest);
    unawaited(_load());
    unawaited(_loadWeather());
    if (_pilot == null) unawaited(_findChief());
  }

  void _onOpenRequest() {
    if (InboxStore.instance.openTarget != 'pilot_today') return;
    final it = InboxStore.instance.peekOpenItem();
    if (it != null && mounted) setState(() => _tapped = it);
    unawaited(_load());
  }

  @override
  void dispose() {
    InboxStore.instance.openRequests.removeListener(_onOpenRequest);
    super.dispose();
  }

  void _clearTapped() {
    InboxStore.instance.clearOpenItem();
    if (mounted) setState(() => _tapped = null);
  }

  Future<void> _snoozeTapped(String title, String body) async {
    final at = DateTime.now().add(const Duration(minutes: 30));
    try {
      await LocalNotifications.scheduleReminder(title: body.isEmpty ? title : '$title：$body', at: at);
      HapticFeedback.mediumImpact();
      _toast(tr('好，半小时后再提醒你'));
      _clearTapped();
    } catch (e) {
      _toast(tr('提醒没排上：$e'));
    }
  }

  Future<void> _findChief() async {
    try {
      final list = await ref.read(pilotLinkProvider).listPilots();
      if (mounted && list.isNotEmpty) setState(() => _pilot = list.first);
    } catch (_) {}
  }

  Future<void> _load() async {
    final api = _api;
    if (api == null) return;
    try {
      final t = await api.today();
      if (mounted) setState(() { _today = t; _error = null; });
    } catch (e) {
      if (mounted) setState(() => _error = '$e'.replaceFirst('Bad state: ', ''));
    }
  }

  Future<void> _loadWeather() async {
    final at = await ref.read(contextSenseProvider.notifier).whereNow();
    if (at == null) return;
    final w = await fetchWeather(at.$1, at.$2);
    if (mounted && w != null) setState(() => _weather = w);
  }

  PilotInsight? _insightOf(String item) => _today?.overview.insights.where((i) => i.title == item).firstOrNull;

  Future<void> _act(String item, PilotInsight? ins) async {
    final a = ins?.action;
    if (a == null) {
      await _ask(
        ins == null
            ? tr('提醒我的这件事：「$item」。现在该做什么？能替我办的直接办。')
            : tr('关于「${ins.title}」：${ins.detail} 给我一个今天就能做的办法，能替我办的直接办，说短一点。'),
        title: item,
      );
      return;
    }
    switch (a['kind']) {
      case 'remind':
        final m = RegExp(r'^(\d{1,2}):(\d{2})$').firstMatch('${a['at']}');
        if (m == null) return;
        final now = DateTime.now();
        var at = DateTime(now.year, now.month, now.day, int.parse(m[1]!), int.parse(m[2]!));
        if (!at.isAfter(now)) at = at.add(const Duration(days: 1));
        try {
          await LocalNotifications.scheduleReminder(title: '${a['title']}', at: at);
          HapticFeedback.mediumImpact();
          setState(() => _done.add(item));
          final dayWord = at.day == now.day ? tr('今天') : tr('明天');
          final timeText = a['at'];
          _toast(tr('好，$dayWord $timeText 提醒你'));
        } catch (e) {
          _toast(tr('提醒没排上：$e'));
        }
      case 'checkin':
        final habit = '${a['habit']}';
        await _api?.log([{'type': 'habit.check', 'occurred_at': DateTime.now().millisecondsSinceEpoch, 'data': {'habit': habit, 'done': true}}]);
        HapticFeedback.mediumImpact();
        setState(() => _done.add(item));
        _toast(tr('$habit 打卡 ✓'));
      default:
        await _ask('${a['prompt']}', title: '${a['label']}');
    }
  }

  Future<void> _ask(String prompt, {required String title}) async {
    final pilot = _pilot;
    if (pilot == null) {
      _toast(tr('还没有 Pilot'));
      return;
    }
    final answer = ref.read(pilotTalkProvider).ask(pilot, prompt);
    await showClaySheet<void>(
      context,
      builder: (_) => _AnswerSheet(title: title, answer: answer, pilotName: pilot.name),
    );
    unawaited(_load());
  }

  void _toast(String s) => NeoxToast.show(s);

  String get _hello {
    final h = DateTime.now().hour;
    if (h < 5) return tr('夜深了');
    if (h < 11) return tr('早上好');
    if (h < 14) return tr('中午好');
    if (h < 18) return tr('下午好');
    return tr('晚上好');
  }

  String get _date {
    final d = DateTime.now();
    return '${tr('${d.month} 月 ${d.day} 日')} · ${trWeekday(d.weekday)}';
  }

  @override
  Widget build(BuildContext context) {
    final c = ClayInk.of(context);
    final sense = ref.watch(contextSenseProvider);
    final t = _today;
    final items = t?.briefItems ?? const <String>[];
    final where = sense.state == null ? null : (sense.away ? tr('在外地 · ${sense.city}') : tr(ctxStateZh[sense.state] ?? ''));

    return ClayPage(
      title: _hello,
      subtitle: _date,
      body: Stack(
        children: [
          RefreshIndicator(
            onRefresh: () async {
              await Future.wait([_load(), _loadWeather()]);
            },
            child: ListView(
              padding: const EdgeInsets.fromLTRB(NeoxSpace.xl, 6, NeoxSpace.xl, 112),
              children: [
                if ((where != null && where.isNotEmpty) || _weather != null) ...[
                  Wrap(
                    spacing: 8,
                    runSpacing: 8,
                    children: [
                      if (where != null && where.isNotEmpty)
                        _Chip(icon: sense.state == 'home' ? Icons.home_outlined : Icons.near_me_outlined, text: where),
                      if (_weather != null)
                        _Chip(
                          icon: _weather!.raining || _weather!.rainAt != null ? Icons.umbrella_outlined : Icons.wb_sunny_outlined,
                          text: _weather!.line,
                          warn: _weather!.rainAt != null,
                        ),
                    ],
                  ),
                  const SizedBox(height: NeoxSpace.lg),
                ],
                if (_tapped != null) ...[
                  _Section(title: tr('刚才找你的')),
                  _TappedCard(
                    title: '${_tapped!['title'] ?? ''}',
                    body: '${_tapped!['body'] ?? ''}',
                    onAct: () {
                      final title = '${_tapped!['title'] ?? ''}';
                      final body = '${_tapped!['body'] ?? ''}';
                      _clearTapped();
                      unawaited(_ask(tr('你刚才提醒我：「$title：$body」。现在该做什么？能替我办的直接办，说短一点。'), title: title));
                    },
                    onSnooze: () => _snoozeTapped('${_tapped!['title'] ?? ''}', '${_tapped!['body'] ?? ''}'),
                    onDismiss: _clearTapped,
                  ),
                  const SizedBox(height: NeoxSpace.xl),
                ],
                _Section(title: items.isEmpty ? tr('今天') : tr('要紧的 ${items.length} 件')),
                if (t == null && _error == null)
                  Padding(
                    padding: const EdgeInsets.symmetric(vertical: 40),
                    child: Center(child: ClaySpinner(size: 18, color: c.grey)),
                  )
                else if (_error != null)
                  _Calm(icon: Icons.cloud_off_outlined, text: tr('没连上：$_error'), onTap: _load)
                else if (items.isEmpty)
                  _Calm(icon: Icons.wb_sunny_outlined, text: tr('今天没什么要紧的。记点东西，它会越来越懂你。'))
                else
                  for (final it in items) ...[
                    _BriefCard(
                      item: it,
                      insight: _insightOf(it),
                      done: _done.contains(it),
                      onAct: () => _act(it, _insightOf(it)),
                      onTalk: () => _ask(
                        _insightOf(it) == null
                            ? tr('「$it」这件事你怎么看？')
                            : tr('关于「${_insightOf(it)!.title}」：${_insightOf(it)!.detail} 你怎么看？说短一点。'),
                        title: it,
                      ),
                    ),
                    const SizedBox(height: NeoxSpace.md),
                  ],
                if ((t?.fired ?? const []).isNotEmpty) ...[
                  const SizedBox(height: NeoxSpace.lg),
                  _Section(title: tr('今天到点的')),
                  ClaySlab(
                    radius: 18,
                    padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 6),
                    child: Column(
                      children: [
                        for (final f in {for (final f in t!.fired.reversed) '${f['text']}': f}.values.toList().reversed)
                          _FiredRow(f: f),
                      ],
                    ),
                  ),
                ],
                const SizedBox(height: NeoxSpace.lg),
                _Section(title: tr('它替你办完的')),
                if ((t?.done ?? const []).isEmpty)
                  _Hint(
                    text: tr('说一句「做个周会 PPT」「给我做个投票器」，做好放这里'),
                    onTap: () => _ask(tr('我想让你帮我做个东西，你能做哪些？举三个例子，一句一个。'), title: tr('能帮我做什么')),
                  )
                else
                  ClaySlab(
                    radius: 18,
                    padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 6),
                    child: Column(
                      children: [
                        for (final d in t!.done) _DoneRow(d: d),
                      ],
                    ),
                  ),
                const SizedBox(height: NeoxSpace.xl),
                Row(
                  children: [
                    Expanded(
                      child: _Door(
                        icon: Icons.public_outlined,
                        title: tr('我的世界'),
                        sub: tr('八个房间'),
                        onTap: () => Navigator.of(context)
                            .push(MaterialPageRoute<void>(builder: (_) => PilotRecordsPage(pilot: _pilot)))
                            .then((_) => _load()),
                      ),
                    ),
                    const SizedBox(width: NeoxSpace.md),
                    Expanded(
                      child: _Door(
                        icon: Icons.groups_outlined,
                        title: tr('团队'),
                        sub: tr('主管 + 专员'),
                        onTap: () => Navigator.of(context).push(
                          MaterialPageRoute<void>(builder: (_) => PilotTeamPage(pilot: _pilot)),
                        ),
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),
          if (_pilot != null)
            Positioned(
              left: 0,
              right: 0,
              bottom: 18,
              child: Center(
                child: ClayButton.ink(
                  icon: Icons.mic_none_rounded,
                  label: tr('跟${_pilot!.name}说'),
                  size: ClayButtonSize.large,
                  onTap: () => Navigator.of(context).push(
                    MaterialPageRoute<void>(builder: (_) => PilotJarvisPage(pilot: _pilot!)),
                  ),
                ),
              ),
            ),
        ],
      ),
    );
  }
}

class _Section extends StatelessWidget {
  const _Section({required this.title});
  final String title;
  @override
  Widget build(BuildContext context) {
    final c = ClayInk.of(context);
    return Padding(
      padding: const EdgeInsets.only(left: 2, bottom: NeoxSpace.sm),
      child: Text(title, style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: c.grey)),
    );
  }
}

class _Chip extends StatelessWidget {
  const _Chip({required this.icon, required this.text, this.warn = false});
  final IconData icon;
  final String text;
  final bool warn;
  @override
  Widget build(BuildContext context) {
    final c = ClayInk.of(context);
    return ClaySlab(
      radius: 999,
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(icon, size: 15, color: warn ? c.cobalt : c.grey),
          const SizedBox(width: 6),
          Text(text, style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w500, color: c.ink)),
        ],
      ),
    );
  }
}

class _TappedCard extends StatelessWidget {
  const _TappedCard({required this.title, required this.body, required this.onAct, required this.onSnooze, required this.onDismiss});
  final String title;
  final String body;
  final VoidCallback onAct;
  final VoidCallback onSnooze;
  final VoidCallback onDismiss;

  @override
  Widget build(BuildContext context) {
    final c = ClayInk.of(context);
    final bullets = splitBriefBullets(body);
    return ClaySlab(
      radius: 20,
      padding: const EdgeInsets.fromLTRB(16, 15, 16, 14),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(title, style: TextStyle(fontSize: 15.5, fontWeight: FontWeight.w700, color: c.ink, height: 1.3)),
          if (bullets.isNotEmpty) ...[
            const SizedBox(height: 10),
            for (var i = 0; i < bullets.length; i++) ...[
              if (i > 0) const SizedBox(height: 7),
              Row(
                crossAxisAlignment: CrossAxisAlignment.baseline,
                textBaseline: TextBaseline.alphabetic,
                children: [
                  Text(
                    '${i + 1}'.padLeft(2, '0'),
                    style: TextStyle(
                      fontSize: 11,
                      fontWeight: FontWeight.w600,
                      color: c.faint,
                      fontFeatures: const [FontFeature.tabularFigures()],
                    ),
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Text(bullets[i], style: TextStyle(fontSize: 13.5, color: c.ink, height: 1.45)),
                  ),
                ],
              ),
            ],
          ] else if (body.isNotEmpty) ...[
            const SizedBox(height: 6),
            Text(body, style: TextStyle(fontSize: 13.5, color: c.grey, height: 1.5)),
          ],
          const SizedBox(height: 14),
          Wrap(
            spacing: 8,
            runSpacing: 8,
            crossAxisAlignment: WrapCrossAlignment.center,
            children: [
              ClayButton.ink(label: tr('交给它办'), size: ClayButtonSize.small, onTap: onAct),
              ClayButton(label: tr('半小时后'), kind: ClayButtonKind.clay, size: ClayButtonSize.small, onTap: onSnooze),
              ClayButton(label: tr('知道了'), kind: ClayButtonKind.text, size: ClayButtonSize.small, onTap: onDismiss),
            ],
          ),
        ],
      ),
    );
  }
}

class _BriefCard extends StatelessWidget {
  const _BriefCard({required this.item, required this.insight, required this.done, required this.onAct, required this.onTalk});
  final String item;
  final PilotInsight? insight;
  final bool done;
  final VoidCallback onAct;
  final VoidCallback onTalk;

  @override
  Widget build(BuildContext context) {
    final c = ClayInk.of(context);
    final ins = insight;
    final label = done ? tr('办好了') : '${ins?.action?['label'] ?? tr('交给它')}';
    return ClaySlab(
      radius: 20,
      padding: const EdgeInsets.fromLTRB(16, 15, 16, 13),
      onTap: onTalk,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(item, style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: c.ink, height: 1.35)),
          if (ins != null && ins.detail.isNotEmpty) ...[
            const SizedBox(height: 5),
            Text(ins.detail, maxLines: 3, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 13, color: c.grey, height: 1.45)),
          ],
          const SizedBox(height: 12),
          Align(
            alignment: Alignment.centerRight,
            child: done
                ? ClayButton(label: label, kind: ClayButtonKind.clay, size: ClayButtonSize.small, onTap: null)
                : ClayButton.ink(label: label, size: ClayButtonSize.small, onTap: onAct),
          ),
        ],
      ),
    );
  }
}

class _FiredRow extends StatelessWidget {
  const _FiredRow({required this.f});
  final Map<String, dynamic> f;
  @override
  Widget build(BuildContext context) {
    final c = ClayInk.of(context);
    final at = DateTime.fromMillisecondsSinceEpoch((f['at'] as num?)?.toInt() ?? 0);
    final late = f['result'] == 'deferred' || f['result'] == 'briefed';
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 8),
      child: Row(
        children: [
          Icon(Icons.schedule_rounded, size: 16, color: c.grey),
          const SizedBox(width: 10),
          Expanded(child: Text('${f['text']}', style: TextStyle(fontSize: 13.5, fontWeight: FontWeight.w500, color: c.ink))),
          const SizedBox(width: 8),
          Text(
            late ? tr('夜里，并进早报') : '${at.hour}:${at.minute.toString().padLeft(2, '0')}',
            style: TextStyle(fontSize: 12, color: c.faint, fontFeatures: const [FontFeature.tabularFigures()]),
          ),
        ],
      ),
    );
  }
}

class _DoneRow extends StatelessWidget {
  const _DoneRow({required this.d});
  final Map<String, dynamic> d;
  @override
  Widget build(BuildContext context) {
    final c = ClayInk.of(context);
    final url = d['url'] as String?;
    return InkWell(
      borderRadius: BorderRadius.circular(12),
      onTap: url == null ? null : () => launchUrl(Uri.parse(url), mode: LaunchMode.externalApplication),
      onLongPress: url == null ? null : () => Share.share('${d['title'] ?? ''} $url'),
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 9),
        child: Row(
          children: [
            Icon(
              url != null && url.contains('/app/') ? Icons.widgets_outlined : Icons.description_outlined,
              size: 18,
              color: c.grey,
            ),
            const SizedBox(width: 11),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text('${d['title'] ?? ''}', maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: c.ink)),
                  const SizedBox(height: 2),
                  Text(url == null ? '${d['text'] ?? ''}' : tr('点开 · 长按发给别人'), style: TextStyle(fontSize: 12, color: c.grey)),
                ],
              ),
            ),
            Icon(Icons.chevron_right_rounded, size: 17, color: c.faint),
          ],
        ),
      ),
    );
  }
}

class _Hint extends StatelessWidget {
  const _Hint({required this.text, this.onTap});
  final String text;
  final VoidCallback? onTap;
  @override
  Widget build(BuildContext context) {
    final c = ClayInk.of(context);
    return ClaySlab(
      radius: 18,
      padding: const EdgeInsets.all(14),
      onTap: onTap,
      child: Row(
        children: [
          Icon(Icons.auto_awesome_outlined, size: 18, color: c.grey),
          const SizedBox(width: 10),
          Expanded(child: Text(text, style: TextStyle(fontSize: 13, color: c.grey, height: 1.45))),
        ],
      ),
    );
  }
}

class _Calm extends StatelessWidget {
  const _Calm({required this.icon, required this.text, this.onTap});
  final IconData icon;
  final String text;
  final VoidCallback? onTap;
  @override
  Widget build(BuildContext context) {
    final c = ClayInk.of(context);
    return ClaySlab(
      radius: 18,
      padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 22),
      onTap: onTap,
      child: Column(
        children: [
          Icon(icon, size: 26, color: c.faint),
          const SizedBox(height: 8),
          Text(text, textAlign: TextAlign.center, style: TextStyle(fontSize: 13.5, color: c.grey, height: 1.45)),
        ],
      ),
    );
  }
}

class _Door extends StatelessWidget {
  const _Door({required this.icon, required this.title, required this.sub, required this.onTap});
  final IconData icon;
  final String title;
  final String sub;
  final VoidCallback onTap;
  @override
  Widget build(BuildContext context) {
    final c = ClayInk.of(context);
    return ClaySlab(
      radius: 18,
      padding: const EdgeInsets.all(15),
      onTap: onTap,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(icon, size: 21, color: c.ink.withValues(alpha: 0.78)),
          const SizedBox(height: 12),
          Text(title, style: TextStyle(fontSize: 14.5, fontWeight: FontWeight.w600, color: c.ink)),
          const SizedBox(height: 2),
          Text(sub, style: TextStyle(fontSize: 12, color: c.grey)),
        ],
      ),
    );
  }
}

/// 交给它办 → 3.1 玻璃答复弹层（支持 Markdown 与一键复制）
class _AnswerSheet extends StatelessWidget {
  const _AnswerSheet({required this.title, required this.answer, required this.pilotName});
  final String title;
  final Future<String> answer;
  final String pilotName;
  @override
  Widget build(BuildContext context) {
    final c = ClayInk.of(context);
    return ConstrainedBox(
      constraints: BoxConstraints(maxHeight: MediaQuery.of(context).size.height * 0.72),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(22, 4, 22, 20),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(title, style: TextStyle(fontSize: 16.5, fontWeight: FontWeight.w700, color: c.ink)),
            const SizedBox(height: 14),
            Flexible(
              child: FutureBuilder<String>(
                future: answer,
                builder: (ctx, s) {
                  if (s.connectionState != ConnectionState.done) {
                    return Padding(
                      padding: const EdgeInsets.symmetric(vertical: 16),
                      child: Row(
                        children: [
                          ClaySpinner(size: 15, color: c.cobalt),
                          const SizedBox(width: 10),
                          Text(tr('$pilotName 在办…'), style: TextStyle(fontSize: 14, color: c.grey)),
                        ],
                      ),
                    );
                  }
                  final text = s.hasError
                      ? tr('没办成：${s.error}')
                      : ((s.data?.trim().isEmpty ?? true) ? tr('办好了') : s.data!.trim());
                  return Column(
                    mainAxisSize: MainAxisSize.min,
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Flexible(
                        child: SingleChildScrollView(
                          child: MarkdownBody(
                            data: text,
                            selectable: true,
                            styleSheet: MarkdownStyleSheet.fromTheme(Theme.of(ctx)).copyWith(
                              p: TextStyle(fontSize: 14.5, color: c.ink, height: 1.55),
                            ),
                          ),
                        ),
                      ),
                      const SizedBox(height: 16),
                      Row(
                        children: [
                          ClayButton(
                            icon: Icons.copy_rounded,
                            label: tr('复制'),
                            kind: ClayButtonKind.clay,
                            size: ClayButtonSize.regular,
                            onTap: () {
                              Clipboard.setData(ClipboardData(text: text));
                              NeoxToast.show(tr('已复制'));
                            },
                          ),
                          const Spacer(),
                          ClayButton.ink(
                            label: tr('好的'),
                            size: ClayButtonSize.regular,
                            onTap: () => Navigator.pop(ctx),
                          ),
                        ],
                      ),
                    ],
                  );
                },
              ),
            ),
          ],
        ),
      ),
    );
  }
}
