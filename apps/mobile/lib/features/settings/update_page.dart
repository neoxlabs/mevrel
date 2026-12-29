/// update_page.dart — 应用内更新的独立页面.
///
/// 2026-09-17 用户: 「内部 ota 更新没有新建页面, 而且在输入框上方很占空间」。
/// 原来只有首页顶部那条细横幅: 更新这件事一年碰几次, 却天天占着首屏一行,
/// 而真正需要的信息 (多大、下到哪了、多快、装不上怎么办) 一行根本放不下。
///
/// 现在: 首页不再常驻横幅, 入口收在 设置 → 关于 → Neox Mobile (有新版时带一个点),
/// 点进来是这一页, 下载进度/速度/剩余时间/失败原因都在这里说清楚。
library;

import 'dart:async' show unawaited;

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/startup/apk_updater.dart';
import '../../core/startup/app_update.dart';
import '../../core/startup/changelog.dart';
import '../../shared/clay/clay.dart';
import '../timeline/widgets/markdown_view.dart';
import 'settings_ui.dart';
import 'package:neox_app/core/i18n/tr.dart';

class UpdatePage extends ConsumerStatefulWidget {
  const UpdatePage({super.key});

  @override
  ConsumerState<UpdatePage> createState() => _UpdatePageState();
}

class _UpdatePageState extends ConsumerState<UpdatePage> {
  @override
  void initState() {
    super.initState();
    /* 每次进入这个页面都按窗口重检一次 (2026-09-22「app 端怎么更新 404??」)。
     * appUpdateStatusProvider 的缓存不会自己过期 (首页强更闸门常驻 watch 它),
     * 不主动 invalidate 就可能一直拿那份过期清单 —— 里面的下载直链指向的 APK
     * 早被发包脚本清掉了, 点更新就是 404。见 AppUpdateService.isStale。
     *
     * 必须等首帧之后: ref.invalidate 要访问 ProviderScope (InheritedWidget),
     * 在 initState 里调会抛 "dependOnInheritedWidgetOfExactType ... was called
     * before initState() completed"。 */
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      if (ref.read(appUpdateServiceProvider).isStale) {
        ref.invalidate(appUpdateStatusProvider);
      }
    });
  }

  /// 3.1 白玻璃 / 黑玻璃简约系统更新页：去掉 3D 陶土拉坯插画，改用通透玻璃态状态徽章与清晰版本卡片
  @override
  Widget build(BuildContext context) {
    final c = ClayInk.of(context);
    final statusAsync = ref.watch(appUpdateStatusProvider);
    final status = statusAsync.valueOrNull;
    final upd = ref.watch(apkUpdaterProvider);
    final has = status?.hasUpdate == true;
    final ready = upd.phase == ApkUpdatePhase.readyToInstall;
    final updater = ref.read(apkUpdaterProvider.notifier);

    final Widget buttons;
    if (upd.busy) {
      buttons = Row(children: [
        Expanded(child: ClayButton(label: tr('取消'), kind: ClayButtonKind.clay, size: ClayButtonSize.large, expand: true, onTap: updater.cancel)),
        const SizedBox(width: 12),
        /* 后台下载: 回到上一页, 下载照常走, 好了会弹安装 */
        Expanded(child: ClayButton.ink(label: tr('后台下载'), size: ClayButtonSize.large, expand: true, onTap: () => Navigator.of(context).maybePop())),
      ]);
    } else if (has) {
      buttons = ClayButton.ink(
        label: ready ? tr('安装') : upd.error != null ? tr('重试') : tr('下载并安装'),
        size: ClayButtonSize.large,
        expand: true,
        onTap: () => ready
            ? unawaited(updater.install())
            : unawaited(updater.downloadAndInstall(url: status!.downloadUrl!, version: status.latestVersion!)),
      );
    } else {
      buttons = ClayButton(
        label: statusAsync.isLoading ? tr('正在检查') : tr('重新检查'),
        kind: ClayButtonKind.clay,
        size: ClayButtonSize.large,
        expand: true,
        busy: statusAsync.isLoading,
        onTap: () {
          ref.invalidate(appUpdateStatusProvider);
          ref.invalidate(changelogProvider);
        },
      );
    }

    final metaLine = [
      if (has) '${status!.currentVersion} → ${status.latestVersion}' else if (status != null) 'Mevrel ${status.currentVersion}',
      if (has && status!.sizeLabel.isNotEmpty) status.sizeLabel,
    ].join(' · ');

    return SettingsFrame(
      title: tr('系统更新'),
      body: ListView(
        padding: const EdgeInsets.only(bottom: 32),
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 10, 16, 8),
            child: ClaySlab(
              radius: 24,
              padding: const EdgeInsets.fromLTRB(22, 26, 22, 22),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Center(
                    child: _GlassUpdateEmblem(
                      hasUpdate: has,
                      ready: ready,
                      busy: upd.busy,
                      checking: statusAsync.isLoading && status == null,
                      progress: upd.progress,
                    ),
                  ),
                  const SizedBox(height: 18),
                  Text(
                    statusAsync.isLoading && status == null
                        ? tr('正在检查')
                        : has
                            ? 'Mevrel ${status!.latestVersion}'
                            : tr('已是最新'),
                    textAlign: TextAlign.center,
                    style: TextStyle(fontSize: 22, fontWeight: FontWeight.w700, color: c.ink, letterSpacing: -0.35),
                  ),
                  if (metaLine.isNotEmpty) ...[
                    const SizedBox(height: 6),
                    Text(
                      metaLine,
                      textAlign: TextAlign.center,
                      style: TextStyle(fontSize: 13.5, color: c.grey),
                    ),
                  ],
                  /* 下载中: 进度条 + 百分比 · 速度 · 剩余 */
                  if (upd.busy) ...[
                    const SizedBox(height: 18),
                    ClayProgress(value: upd.progress, height: 6),
                    const SizedBox(height: 8),
                    Text(
                      [
                        upd.progressLabel,
                        if (upd.speedLabel.isNotEmpty) upd.speedLabel,
                        if (upd.etaLabel.isNotEmpty) upd.etaLabel,
                      ].join(' · '),
                      textAlign: TextAlign.center,
                      style: TextStyle(fontSize: 12.5, color: c.grey),
                    ),
                  ],
                  if (!upd.busy && upd.error != null) ...[
                    const SizedBox(height: 12),
                    Text(upd.error!, textAlign: TextAlign.center, style: TextStyle(fontSize: 13, color: c.redInk, height: 1.45)),
                  ],
                  const SizedBox(height: 20),
                  buttons,
                ],
              ),
            ),
          ),
          /* 更新日志 —— 每版都写了详细日志 (2026-09-18 用户: 「做好显示更新的日志!changelog!」) */
          const _ChangelogSection(),
        ],
      ),
    );
  }
}

/// 玻璃态更新状态徽章 —— 替代旧版陶土拉坯动画，轻量克制、明暗玻璃主题自适应
class _GlassUpdateEmblem extends StatelessWidget {
  const _GlassUpdateEmblem({
    required this.hasUpdate,
    required this.ready,
    required this.busy,
    required this.checking,
    required this.progress,
  });

  final bool hasUpdate;
  final bool ready;
  final bool busy;
  final bool checking;
  final double? progress;

  @override
  Widget build(BuildContext context) {
    final c = ClayInk.of(context);
    final accent = (checking || hasUpdate || busy || ready) ? c.cobalt : c.green;
    final gradient = c.dark
        ? LinearGradient(
            begin: Alignment.topLeft,
            end: Alignment.bottomRight,
            colors: [
              const Color(0x22FFFFFF),
              accent.withValues(alpha: 0.12),
            ],
          )
        : c.frost
            ? LinearGradient(
                begin: Alignment.topLeft,
                end: Alignment.bottomRight,
                colors: [
                  const Color(0xEBFFFFFF),
                  accent.withValues(alpha: 0.08),
                ],
              )
            : LinearGradient(
                begin: Alignment.topLeft,
                end: Alignment.bottomRight,
                colors: [
                  c.fill,
                  accent.withValues(alpha: 0.08),
                ],
              );
    final borderColor = c.dark
        ? const Color(0x2AFFFFFF)
        : c.frost
            ? const Color(0xF2FFFFFF)
            : c.hairline;

    final Widget inner;
    if (checking) {
      inner = ClaySpinner(size: 24, color: c.cobalt);
    } else if (busy) {
      inner = SizedBox(
        width: 34,
        height: 34,
        child: CircularProgressIndicator(
          value: progress,
          strokeWidth: 2.6,
          color: c.cobalt,
          backgroundColor: c.hairline,
          strokeCap: StrokeCap.round,
        ),
      );
    } else if (ready) {
      inner = Icon(Icons.install_mobile_rounded, size: 28, color: c.cobalt);
    } else if (hasUpdate) {
      inner = Icon(Icons.system_update_rounded, size: 28, color: c.cobalt);
    } else {
      inner = Icon(Icons.check_rounded, size: 30, color: c.green);
    }

    return Container(
      width: 66,
      height: 66,
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(20),
        gradient: gradient,
        border: Border.all(color: borderColor, width: 0.9),
        boxShadow: c.dark
            ? null
            : const [
                BoxShadow(
                  color: Color(0x0E1C274C),
                  blurRadius: 18,
                  offset: Offset(0, 6),
                ),
              ],
      ),
      child: Center(child: inner),
    );
  }
}

// ════════════════════════════════════════════════════════════════
//  更新日志
// ════════════════════════════════════════════════════════════════
/// 版本日志列表 —— 最新那条默认展开, 其余点开.
///
/// 为什么不是"全部展开": 一条日志是十几行 (修复 N 条 + 改动 N 条), 三条就滑不完。
/// 人打开这一页想知道的是"这次更新给我什么", 那就是最新这一条; 往前翻是次要需求。
///
/// 正文走跟 timeline 同一个 MarkdownView —— 服务端写的就是 markdown (带编号列表、
/// 粗体), 自己再拼一套渲染就会两处不一致。
class _ChangelogSection extends ConsumerStatefulWidget {
  const _ChangelogSection();

  @override
  ConsumerState<_ChangelogSection> createState() => _ChangelogSectionState();
}

class _ChangelogSectionState extends ConsumerState<_ChangelogSection> {
  /// 「完整更新日志 ›」点开后才列出更早的版本
  bool _all = false;

  @override
  Widget build(BuildContext context) {
    final c = ClayInk.of(context);
    final async = ref.watch(changelogProvider);
    final entries = async.valueOrNull ?? const <ChangelogEntry>[];

    if (async.isLoading) {
      return const Padding(padding: EdgeInsets.symmetric(vertical: 24), child: Center(child: ClaySpinner(size: 18)));
    }

    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 12, 16, 8),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(4, 0, 0, 10),
            child: Text(tr('这一版有什么'), style: TextStyle(fontSize: 17, fontWeight: FontWeight.w700, color: c.ink)),
          ),
          if (entries.isEmpty)
            /* 读不到就说读不到 —— 不装作"这版没有改动" */
            Text(tr('暂时读不到更新日志，联网后再试。'), style: TextStyle(fontSize: 13, color: c.grey))
          else ...[
            for (var i = 0; i < (_all ? entries.length : 1); i++)
              Padding(
                padding: const EdgeInsets.only(bottom: 10),
                child: _ChangelogCard(entry: entries[i], initiallyOpen: i == 0),
              ),
            if (entries.length > 1)
              Center(
                child: GestureDetector(
                  onTap: () => setState(() => _all = !_all),
                  child: Padding(
                    padding: const EdgeInsets.all(10),
                    child: Text(_all ? tr('收起') : tr('完整更新日志 ›'), style: TextStyle(fontSize: 13.5, color: c.grey)),
                  ),
                ),
              ),
          ],
        ],
      ),
    );
  }
}

class _ChangelogCard extends StatefulWidget {
  const _ChangelogCard({required this.entry, required this.initiallyOpen});

  final ChangelogEntry entry;
  final bool initiallyOpen;

  @override
  State<_ChangelogCard> createState() => _ChangelogCardState();
}

class _ChangelogCardState extends State<_ChangelogCard> {
  late bool _open = widget.initiallyOpen;

  @override
  Widget build(BuildContext context) {
    final c = ClayInk.of(context);
    final e = widget.entry;
    final date = e.publishedAt;

    return ClaySlab(
      radius: 18,
      padding: EdgeInsets.zero,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          InkWell(
            onTap: () => setState(() => _open = !_open),
            borderRadius: BorderRadius.circular(18),
            child: Padding(
              padding: const EdgeInsets.fromLTRB(16, 14, 12, 14),
              child: Row(
                children: [
                  /* 版本号小签 —— 一列卡片里它是唯一的锚点 */
                  ClayChip(label: e.version, dense: true),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Text(
                      /* 标题里 "Neox 3.4.0 — " 这段前缀去掉: 版本号签已经说了 */
                      _shortTitle(e),
                      maxLines: _open ? 3 : 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(fontSize: 14.5, fontWeight: FontWeight.w600, color: c.ink, height: 1.35),
                    ),
                  ),
                  const SizedBox(width: 6),
                  Icon(_open ? Icons.expand_less_rounded : Icons.expand_more_rounded, size: 20, color: c.faint),
                ],
              ),
            ),
          ),
          if (_open) ...[
            Container(height: 0.6, color: c.hairline),
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 12, 16, 12),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  if (date != null)
                    Padding(
                      padding: const EdgeInsets.only(bottom: 8),
                      child: Text(
                        '${date.year}-${date.month.toString().padLeft(2, '0')}-${date.day.toString().padLeft(2, '0')}',
                        style: TextStyle(fontSize: 12, color: c.grey),
                      ),
                    ),
                  MarkdownView(data: e.bodyMd),
                ],
              ),
            ),
          ],
        ],
      ),
    );
  }

  /// 去掉标题里的 "Neox 3.4.0 — " 前缀 (版本徽标已经写了).
  String _shortTitle(ChangelogEntry e) {
    final t = e.title;
    for (final dash in const [' — ', ' – ', ' - ']) {
      final i = t.indexOf(dash);
      if (i > 0 && t.substring(0, i).contains(e.version)) {
        return t.substring(i + dash.length).trim();
      }
    }
    return t;
  }
}
