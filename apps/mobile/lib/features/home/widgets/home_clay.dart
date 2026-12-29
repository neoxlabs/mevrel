/// home_clay.dart — 首页 (陶土稿 v5「打开就能说事」).
///
///   ☰          [ 工作 ▾ ]          ✎
///                         ┌──────────┐
///                         │ 泥台插画 │   (按模式换: 对话泡 / 电脑手机 / 终端块)
///   下午好，lmk           └──────────┘
///   今天想交付什么？
///
///   ● 季度销售复盘 · 执行中 3/7 ›          ← 有任务在跑才出
///   ╭ 输入框泥板 ─────────────────────╮
///
/// 不放建议卡、不放列表; 工作 / 编码的首页也是这一屏 (设备从页面变成输入框里「在哪干」那颗签)。
/// 11-29 手机稿: 问候下面加一行示例胶囊 (横滑、右边渐隐, 点了填进输入框) —— 一行, 不是卡片墙。
library;

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/edition/edition.dart' show accountStatusProvider;
import '../../../core/execution/run_target_provider.dart' show sessionMirrorStreamProvider;
import '../../../core/i18n/tr.dart';
import '../../../shared/clay/clay.dart';
import '../../../shared/theme/display_prefs.dart';
import '../../timeline/state/running_sessions_provider.dart';
import '../../timeline/state/timeline_state.dart';
import '../state/composer_pending_provider.dart';
import '../state/current_project_provider.dart';
import '../state/current_session_provider.dart';
import '../state/home_mode_provider.dart';
import 'home_greeting.dart' show homeGreetingText;
import 'where_sheet.dart' show showWhereSheet, whereChipOf;

/// 每个模式首页右上那块泥台 (assets/clay/v5/home-*.webp)
String homeArtOf(HomeMode m) => switch (m) {
      HomeMode.chat => 'home-chat',
      HomeMode.work => 'home-work',
      HomeMode.code => 'home-code',
    };

/// 每个模式问候下面那句灰字
String homeTaglineOf(HomeMode m) => switch (m) {
      HomeMode.chat => tr('想聊点什么？'),
      HomeMode.work => tr('今天想交付什么？'),
      HomeMode.code => tr('今天要改哪里？'),
    };

/// 首页 (还没进会话) 的整块舞台 (3.1 开放通透画布):
///   · 对话 (#01): 居中品牌光标 + 问候 + 3 条无框开放提示行 (轻点直接回填输入框)
///   · 工作 (#07): 居中 3D 陶土雕塑 + 问候 + 极简执行位置行 (轻点切换电脑 / 手机)
/// 零卡片墙、零信息素噪音、零多余边框。
class HomeGreetingStage extends ConsumerStatefulWidget {
  const HomeGreetingStage({super.key});

  @override
  ConsumerState<HomeGreetingStage> createState() => _HomeGreetingStageState();
}

class _HomeGreetingStageState extends ConsumerState<HomeGreetingStage> {
  static List<({IconData icon, String label})> _chatPrompts() => [
        (icon: Icons.edit_note_rounded, label: tr('帮我梳理今天的工作重点')),
        (icon: Icons.lightbulb_outline_rounded, label: tr('解释一个复杂的技术概念')),
        (icon: Icons.translate_rounded, label: tr('把这段文字润色得更专业自然')),
      ];

  @override
  Widget build(BuildContext context) {
    final c = ClayInk.of(context);
    final mode = ref.watch(homeModeProvider);
    final name = ref.watch(accountStatusProvider.select((a) => a.promptName?.trim()));
    /* 问候带问号时名字插在问号前面 (「还没睡？」→「还没睡，lmk？」; 原来拼成 "Still up?, lmk") */
    final hello = homeGreetingText();
    final q = RegExp(r'[?？]$').firstMatch(hello);
    final head = q == null ? hello : hello.substring(0, q.start);
    final greeting = name == null || name.isEmpty
        ? hello
        : '$head${isEnglishUi ? ', ' : '，'}$name${q?.group(0) ?? ''}';
    final showArt = ref.watch(displayPrefsProvider.select((d) => d.homeArt));
    final where = mode != HomeMode.chat ? whereChipOf(ref) : null;
    final pinnedProject = mode != HomeMode.chat ? ref.watch(currentProjectProvider) : null;

    return LayoutBuilder(
      builder: (context, box) {
        /* 按可用高度阈值平滑过渡，避免键盘弹出第 1 帧 viewInsets==1px 突跳 + 逐帧重算 box.maxHeight * 0.14 */
        final compact = box.maxHeight < 420;
        final isChat = mode == HomeMode.chat;

        return Stack(
          children: [
            Positioned.fill(
              child: SingleChildScrollView(
                physics: const ClampingScrollPhysics(),
                child: AnimatedPadding(
                  duration: const Duration(milliseconds: 180),
                  curve: Curves.easeOutCubic,
                  padding: EdgeInsets.fromLTRB(28, compact ? 18 : 68, 28, 56),
                  child: AnimatedSwitcher(
                  duration: const Duration(milliseconds: 240),
                  switchInCurve: Curves.easeOutCubic,
                  switchOutCurve: Curves.easeInCubic,
                  transitionBuilder: (child, anim) => FadeTransition(
                    opacity: anim,
                    child: SlideTransition(
                      position: Tween<Offset>(begin: const Offset(0, 0.04), end: Offset.zero).animate(anim),
                      child: child,
                    ),
                  ),
                  child: isChat
                      ? Column(
                          key: const ValueKey('stage-chat'),
                          mainAxisSize: MainAxisSize.min,
                          crossAxisAlignment: CrossAxisAlignment.center,
                          children: [
                            if (!compact) ...[
                              Container(
                                width: 46,
                                height: 46,
                                decoration: BoxDecoration(
                                  shape: BoxShape.circle,
                                  boxShadow: [
                                    BoxShadow(
                                      color: c.cobalt.withValues(alpha: c.dark ? 0.28 : 0.18),
                                      blurRadius: 24,
                                      spreadRadius: 2,
                                    ),
                                  ],
                                ),
                                child: Image.asset(
                                  'assets/brand/mark-clay.png',
                                  width: 44,
                                  height: 44,
                                  cacheWidth: (44 * MediaQuery.devicePixelRatioOf(context)).round(),
                                  filterQuality: FilterQuality.medium,
                                ),
                              ),
                              const SizedBox(height: 18),
                            ],
                            Text(
                              greeting,
                              maxLines: 2,
                              textAlign: TextAlign.center,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(
                                fontSize: 27,
                                fontWeight: FontWeight.w700,
                                color: c.ink,
                                height: 1.24,
                                letterSpacing: -0.45,
                              ),
                            ),
                            const SizedBox(height: 8),
                            Text(
                              homeTaglineOf(mode),
                              textAlign: TextAlign.center,
                              style: TextStyle(fontSize: 15, color: c.grey, height: 1.4),
                            ),
                            if (!compact && box.maxHeight >= 340) ...[
                              const SizedBox(height: 36),
                              ConstrainedBox(
                                constraints: const BoxConstraints(maxWidth: 320),
                                child: Column(
                                  mainAxisSize: MainAxisSize.min,
                                  children: [
                                    for (final p in _chatPrompts())
                                      _OpenPromptRow(
                                        icon: p.icon,
                                        label: p.label,
                                        onTap: () => ref.read(composerPendingTextProvider.notifier).state = p.label,
                                      ),
                                  ],
                                ),
                              ),
                            ],
                          ],
                        )
                      : Column(
                          key: ValueKey('stage-${mode.name}'),
                          mainAxisSize: MainAxisSize.min,
                          crossAxisAlignment: CrossAxisAlignment.center,
                          children: [
                            if (!compact && showArt) ...[
                              ClayArt(homeArtOf(mode), width: 176, height: 150),
                              const SizedBox(height: 10),
                            ],
                            Text(
                              homeTaglineOf(mode),
                              maxLines: 2,
                              textAlign: TextAlign.center,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(
                                fontSize: 25,
                                fontWeight: FontWeight.w700,
                                color: c.ink,
                                height: 1.26,
                                letterSpacing: -0.4,
                              ),
                            ),
                            if (where != null) ...[
                              const SizedBox(height: 10),
                              GestureDetector(
                                behavior: HitTestBehavior.opaque,
                                onTap: () => showWhereSheet(context, ref),
                                child: Padding(
                                  padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                                  child: Row(
                                    mainAxisSize: MainAxisSize.min,
                                    children: [
                                      Icon(where.icon, size: 15, color: c.grey),
                                      const SizedBox(width: 6),
                                      Flexible(
                                        child: Text(
                                          tr('将在 %s 上执行').replaceFirst('%s', where.label),
                                          maxLines: 1,
                                          overflow: TextOverflow.ellipsis,
                                          style: TextStyle(fontSize: 13.5, color: c.grey, height: 1.3),
                                        ),
                                      ),
                                      const SizedBox(width: 2),
                                      Icon(Icons.keyboard_arrow_down_rounded, size: 15, color: c.faint),
                                    ],
                                  ),
                                ),
                              ),
                            ],
                            if (pinnedProject != null) ...[
                              const SizedBox(height: 6),
                              ClayChip(
                                dense: true,
                                label: pinnedProject.label,
                                leading: Icon(Icons.folder_open_outlined, size: 13, color: c.grey),
                                trailing: GestureDetector(
                                  behavior: HitTestBehavior.opaque,
                                  onTap: () => ref.read(currentProjectProvider.notifier).clear(),
                                  child: Padding(
                                    padding: const EdgeInsets.only(left: 2),
                                    child: Icon(Icons.close_rounded, size: 14, color: c.grey),
                                  ),
                                ),
                              ),
                            ],
                          ],
                        ),
                  ),
                ),
              ),
            ),
            const Positioned(left: 16, right: 16, bottom: 6, child: RunningTaskChip()),
          ],
        );
      },
    );
  }
}

/// 首页开放画布里的极简提示行 — 无边框、无卡片、轻触直接回填输入框
class _OpenPromptRow extends StatelessWidget {
  const _OpenPromptRow({required this.icon, required this.label, required this.onTap});

  final IconData icon;
  final String label;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final c = ClayInk.of(context);
    return Material(
      type: MaterialType.transparency,
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(14),
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 11),
          child: Row(
            children: [
              Icon(icon, size: 18, color: c.grey),
              const SizedBox(width: 12),
              Expanded(
                child: Text(
                  label,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    fontSize: 14.5,
                    color: c.ink.withValues(alpha: 0.78),
                    height: 1.3,
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// 输入框正上方那颗「季度销售复盘 · 执行中 3/7 ›」—— 有任务在跑才出, 点了进那个对话.
class RunningTaskChip extends ConsumerWidget {
  const RunningTaskChip({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final running = ref.watch(runningSessionsProvider);
    if (running.isEmpty) return const SizedBox.shrink();
    final id = running.first;
    final s = ref.watch(sessionMirrorStreamProvider(id)).valueOrNull;
    if (s == null) return const SizedBox.shrink();
    final title = (s.title?.trim().isNotEmpty ?? false) ? s.title!.trim() : tr('新会话');
    final plan = ref.watch(timelineStateProvider(id).select((t) => t.plan));
    final done = plan?.steps.where((p) => p.status == 'completed').length;
    final total = plan?.steps.length;
    final progress = (total != null && total > 0) ? ' $done/$total' : '';
    final more = running.length > 1 ? ' · ${tr('还有 ${running.length - 1} 个')}' : '';
    return Align(
      alignment: Alignment.centerLeft,
      child: _RunningPill(
        label: '$title · ${tr('执行中')}$progress$more',
        onTap: () => ref.read(currentSessionProvider.notifier).set(id),
      ),
    );
  }
}

class _RunningPill extends StatelessWidget {
  const _RunningPill({required this.label, required this.onTap});

  final String label;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final c = ClayInk.of(context);
    return ClaySlab(
      radius: 18,
      lift: 0.7,
      onTap: onTap,
      padding: const EdgeInsets.fromLTRB(12, 8, 8, 8),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          _Breathing(child: ClayDot(color: c.cobalt, size: 8)),
          const SizedBox(width: 8),
          ConstrainedBox(
            constraints: BoxConstraints(maxWidth: MediaQuery.sizeOf(context).width - 110),
            child: Text(label, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 13.5, color: c.ink, fontWeight: FontWeight.w500)),
          ),
          Icon(Icons.chevron_right_rounded, size: 18, color: c.grey),
        ],
      ),
    );
  }
}

/// 呼吸 (运行中的那颗钴蓝点)
class _Breathing extends StatefulWidget {
  const _Breathing({required this.child});
  final Widget child;

  @override
  State<_Breathing> createState() => _BreathingState();
}

class _BreathingState extends State<_Breathing> with SingleTickerProviderStateMixin {
  late final AnimationController _a = AnimationController(vsync: this, duration: const Duration(milliseconds: 1400));
  late final CurvedAnimation _curved = CurvedAnimation(parent: _a, curve: Curves.easeInOut);
  late final Animation<double> _opacity = Tween<double>(begin: 0.35, end: 1).animate(_curved);

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final still = MediaQuery.maybeDisableAnimationsOf(context) ?? false;
    if (still) {
      if (_a.isAnimating) _a.stop();
    } else {
      if (!_a.isAnimating) _a.repeat(reverse: true);
    }
  }

  @override
  void dispose() {
    _curved.dispose();
    _a.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final still = MediaQuery.maybeDisableAnimationsOf(context) ?? false;
    if (still) return widget.child;
    return FadeTransition(opacity: _opacity, child: widget.child);
  }
}
