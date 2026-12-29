/// image_studio_page.dart — 手机图片工作台.
///
/// 对齐桌面心智: 独立入口 + 复用 Timeline + StageInput, 预挂「创建图片」直连出图.
/// 不依赖桌面 imageDirect IPC / kind=image 桌面会话.
library;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/image/image_size_pref.dart';
import '../../shared/clay/clay.dart';
import '../../shared/theme/neox_tokens.dart';
import '../home/state/composer_pending_provider.dart';
import '../home/widgets/stage_input.dart';
import '../timeline/widgets/timeline_message_list.dart';
import 'image_gallery.dart';
import 'image_size_sheet.dart';
import 'state/image_studio_providers.dart';
import 'package:neox_app/core/i18n/tr.dart';

class ImageStudioPage extends ConsumerStatefulWidget {
  const ImageStudioPage({super.key});

  @override
  ConsumerState<ImageStudioPage> createState() => _ImageStudioPageState();
}

class _ImageStudioPageState extends ConsumerState<ImageStudioPage> with WidgetsBindingObserver {
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      _resumePending(ref.read(imageStudioSessionProvider));
    });
  }

  /* 回到前台: 后台期间出好的图接着取回来 (进程没死时 ImageStudioSender 自己也在等, 这里会跳过它) */
  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed && mounted) {
      _resumePending(ref.read(imageStudioSessionProvider));
    }
  }

  void _resumePending(String? sessionId) {
    if (sessionId == null) return;
    ref.read(imageStudioSenderProvider).resumePending(sessionId).catchError((Object e) {
      debugPrint('[image-studio] resume failed: $e');
    });
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  Future<void> _openGallery() async {
    final picked = await showImageGallery(context, ref);
    if (picked == null || !mounted) return;
    ref.read(imageStudioSessionProvider.notifier).set(picked);
    _resumePending(picked);
  }

  void _newCanvas() {
    ref.read(imageStudioSessionProvider.notifier).newCanvas();
  }

  @override
  Widget build(BuildContext context) {
    final c = ClayInk.of(context);
    final sessionId = ref.watch(imageStudioSessionProvider);
    final sizePref = ref.watch(imageSizePrefProvider);
    /* 与 ImageSize 真实生成比例对齐 (1024x1024=1:1 / 1536x1024=3:2 / 1024x1536=2:3) */
    final ratioLabel = switch (sizePref) {
      ImageSize.square => '1:1',
      ImageSize.landscape => '3:2',
      ImageSize.portrait => '2:3',
      null => tr('自动'),
    };

    return Scaffold(
      backgroundColor: c.canvas,
      body: SafeArea(
        child: Column(
          children: [
            /* 3.1 图片工作台顶栏 (#12): 左对齐标题避免右侧 3 枚按钮在 360dp 窄屏撞标题 */
            ClayTopBar(
              title: tr('图片'),
              center: sessionId == null,
              onBack: () => Navigator.of(context).maybePop(),
              actions: [
                Center(
                  child: GestureDetector(
                    behavior: HitTestBehavior.opaque,
                    onTap: () => openImageSizeSheet(context, ref),
                    child: Container(
                      constraints: const BoxConstraints(minHeight: 30),
                      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 5),
                      decoration: BoxDecoration(
                        borderRadius: BorderRadius.circular(15),
                        color: c.frost
                            ? const Color(0x8AFFFFFF)
                            : c.dark
                                ? const Color(0x16FFFFFF)
                                : c.fill,
                      ),
                      child: Text(
                        ratioLabel,
                        style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600, color: c.ink, height: 1.2),
                      ),
                    ),
                  ),
                ),
                const SizedBox(width: 2),
                ClayRoundButton(
                  icon: Icons.grid_view_rounded,
                  flat: true,
                  size: 42,
                  tooltip: tr('我画过的'),
                  onTap: _openGallery,
                ),
                if (sessionId != null)
                  ClayRoundButton(
                    icon: Icons.add_rounded,
                    flat: true,
                    size: 42,
                    tooltip: tr('新建图片'),
                    onTap: _newCanvas,
                  ),
              ],
            ),
            Expanded(
              child: sessionId == null
                  ? _ImageEmptyState(onOpenGallery: _openGallery)
                  : TimelineMessageList(
                      sessionId: sessionId,
                      emptyChild: _ImageEmptyState(onOpenGallery: _openGallery),
                    ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(
                NeoxSpace.md + 2,
                NeoxSpace.xs,
                NeoxSpace.md + 2,
                NeoxSpace.md,
              ),
              child: const StageInput(imageMode: true),
            ),
          ],
        ),
      ),
    );
  }
}

/// 3.1 图片工作台空态 (#12):
///   · 彻底移除偏右不透明奶油底旧图 (bg-image.webp)
///   · 居中磨砂玻璃艺境徽章 + 标题 + 三张对称无框风格预览卡 (自然写实 / 3D 陶土 / 电影胶片)
class _ImageEmptyState extends ConsumerStatefulWidget {
  const _ImageEmptyState({required this.onOpenGallery});

  final VoidCallback onOpenGallery;

  @override
  ConsumerState<_ImageEmptyState> createState() => _ImageEmptyStateState();
}

class _ImageEmptyStateState extends ConsumerState<_ImageEmptyState> {
  /* 默认不勾选，避免未写入提示词却显示已选中；点击切换并走图片专用通道，不串改首页聊天输入框 */
  int _selectedStyle = -1;

  static const _styles = [
    (
      label: '自然写实',
      cue: '自然写实摄影，柔和自然光，细节精致：',
      light: [Color(0xFF8AB8DF), Color(0xFFD6E4F2), Color(0xFFF4DFCD)],
      dark: [Color(0xFF284366), Color(0xFF39506E), Color(0xFF4F3E37)],
      icon: Icons.camera_outlined,
    ),
    (
      label: '3D 陶土',
      cue: '柔和 3D 哑光陶土立体雕塑，极简柔和影棚光：',
      light: [Color(0xFFD8D1F2), Color(0xFFECE6F8), Color(0xFFF6DFE9)],
      dark: [Color(0xFF3E356B), Color(0xFF2D2B42), Color(0xFF4B3046)],
      icon: Icons.view_in_ar_outlined,
    ),
    (
      label: '电影胶片',
      cue: '35mm 电影胶片质感，低饱和青橙色调，浅景深：',
      light: [Color(0xFF93B8B2), Color(0xFFD5E3E0), Color(0xFFDFC7AE)],
      dark: [Color(0xFF203D3C), Color(0xFF273439), Color(0xFF4C392A)],
      icon: Icons.movie_filter_outlined,
    ),
  ];

  void _pickStyle(int index) {
    HapticFeedback.selectionClick();
    if (_selectedStyle == index) {
      setState(() => _selectedStyle = -1);
      return;
    }
    setState(() => _selectedStyle = index);
    ref.read(imageComposerPendingTextProvider.notifier).state = tr(_styles[index].cue);
  }

  @override
  Widget build(BuildContext context) {
    final c = ClayInk.of(context);
    return LayoutBuilder(
      builder: (context, box) {
        final compact = box.maxHeight < 420;
        return SingleChildScrollView(
          physics: const ClampingScrollPhysics(),
          child: AnimatedPadding(
            duration: const Duration(milliseconds: 180),
            curve: Curves.easeOutCubic,
            padding: EdgeInsets.fromLTRB(22, compact ? 16 : 48, 22, 24),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.center,
              children: [
                if (!compact) ...[
                Container(
                  width: 58,
                  height: 58,
                  decoration: BoxDecoration(
                    borderRadius: BorderRadius.circular(18),
                    gradient: c.frost
                        ? const LinearGradient(
                            begin: Alignment.topLeft,
                            end: Alignment.bottomRight,
                            colors: [Color(0xE8FFFFFF), Color(0x96FFFFFF)],
                          )
                        : c.dark
                            ? const LinearGradient(
                                begin: Alignment.topLeft,
                                end: Alignment.bottomRight,
                                colors: [Color(0x22FFFFFF), Color(0x0DFFFFFF)],
                              )
                            : null,
                    color: (!c.frost && !c.dark) ? c.slab : null,
                    border: c.frost
                        ? Border.all(color: const Color(0xC8FFFFFF), width: 0.85)
                        : c.dark
                            ? Border.all(color: const Color(0x20FFFFFF), width: 0.75)
                            : null,
                    boxShadow: [
                      BoxShadow(
                        color: c.cobalt.withValues(alpha: c.dark ? 0.24 : 0.14),
                        blurRadius: 24,
                        offset: const Offset(0, 8),
                      ),
                    ],
                  ),
                  child: Icon(Icons.auto_awesome_outlined, size: 26, color: c.cobalt),
                ),
                const SizedBox(height: 18),
              ],
              Text(
                tr('生成图片'),
                textAlign: TextAlign.center,
                style: TextStyle(
                  fontSize: 25,
                  fontWeight: FontWeight.w700,
                  color: c.ink,
                  letterSpacing: -0.4,
                  height: 1.25,
                ),
              ),
              const SizedBox(height: 6),
              Text(
                tr('描述画面，或选图来改'),
                textAlign: TextAlign.center,
                style: TextStyle(fontSize: 14.5, color: c.grey, height: 1.4),
              ),
              if (!compact) ...[
                const SizedBox(height: 28),
                Row(
                  children: [
                    for (var i = 0; i < _styles.length; i++) ...[
                      if (i > 0) const SizedBox(width: 11),
                      Expanded(
                        child: _StyleCard(
                          label: tr(_styles[i].label),
                          colors: c.dark ? _styles[i].dark : _styles[i].light,
                          icon: _styles[i].icon,
                          selected: _selectedStyle == i,
                          onTap: () => _pickStyle(i),
                        ),
                      ),
                    ],
                  ],
                ),
                const SizedBox(height: 22),
                TextButton.icon(
                  onPressed: widget.onOpenGallery,
                  icon: Icon(Icons.grid_view_rounded, size: 16, color: c.grey),
                  label: Text('${tr('我画过的')} ›', style: TextStyle(fontSize: 13.5, color: c.grey, fontWeight: FontWeight.w500)),
                ),
              ],
            ],
          ),
          ),
        );
      },
    );
  }
}

class _StyleCard extends StatelessWidget {
  const _StyleCard({
    required this.label,
    required this.colors,
    required this.icon,
    required this.selected,
    required this.onTap,
  });

  final String label;
  final List<Color> colors;
  final IconData icon;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final c = ClayInk.of(context);
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onTap,
      child: Column(
        children: [
          Stack(
            clipBehavior: Clip.none,
            children: [
              AnimatedContainer(
                duration: const Duration(milliseconds: 200),
                curve: Curves.easeOutCubic,
                decoration: BoxDecoration(
                  borderRadius: BorderRadius.circular(18),
                  boxShadow: selected
                      ? [
                          BoxShadow(
                            color: c.cobalt.withValues(alpha: c.dark ? 0.36 : 0.24),
                            blurRadius: 18,
                            spreadRadius: 1,
                            offset: const Offset(0, 6),
                          ),
                        ]
                      : [
                          BoxShadow(
                            color: c.dark ? const Color(0x30000000) : const Color(0x121E2D46),
                            blurRadius: 12,
                            offset: const Offset(0, 4),
                          ),
                        ],
                ),
                child: AspectRatio(
                  aspectRatio: 0.92,
                  child: ClipRRect(
                    borderRadius: BorderRadius.circular(18),
                    child: DecoratedBox(
                      decoration: BoxDecoration(
                        gradient: LinearGradient(
                          begin: Alignment.topLeft,
                          end: Alignment.bottomRight,
                          colors: colors,
                        ),
                      ),
                      child: Stack(
                        children: [
                          Positioned(
                            right: -12,
                            bottom: -12,
                            child: Container(
                              width: 56,
                              height: 56,
                              decoration: BoxDecoration(
                                shape: BoxShape.circle,
                                color: Colors.white.withValues(alpha: c.dark ? 0.1 : 0.32),
                              ),
                            ),
                          ),
                          Center(
                            child: Icon(
                              icon,
                              size: 26,
                              color: c.dark ? Colors.white.withValues(alpha: 0.86) : const Color(0xFF1D2026).withValues(alpha: 0.72),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
                ),
              ),
              if (selected)
                Positioned(
                  right: 7,
                  top: 7,
                  child: Container(
                    width: 21,
                    height: 21,
                    decoration: BoxDecoration(
                      color: c.cobalt,
                      shape: BoxShape.circle,
                      boxShadow: const [BoxShadow(color: Color(0x28000000), blurRadius: 6, offset: Offset(0, 2))],
                    ),
                    child: const Icon(Icons.check_rounded, size: 13.5, color: Colors.white),
                  ),
                ),
            ],
          ),
          const SizedBox(height: 9),
          FittedBox(
            fit: BoxFit.scaleDown,
            child: Text(
              label,
              maxLines: 1,
              style: TextStyle(
                fontSize: 13,
                fontWeight: selected ? FontWeight.w600 : FontWeight.w500,
                color: selected ? c.ink : c.grey,
              ),
            ),
          ),
        ],
      ),
    );
  }
}
