/// appearance_page.dart — 设置 → 外观 (陶土稿 v5).
///
///   三张小手机: 浅陶 / 黑玻璃 / 白玻璃 (选中墨色描边 + 右上实心勾); 玻璃下多一行背景配色; 「跟系统切明暗」开关
///   (11-29 照手机稿 mobile/redesign.html 改: 原来第三张是「跟随系统」)
///   字号: A ●───○───○ A 五档 + 一句预览
///   其他: 首页插画 / 动效
library;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../shared/clay/clay.dart';
import '../../shared/theme/display_prefs.dart';
import '../../shared/theme/glass_skin.dart';
import '../../shared/theme/theme_mode_provider.dart';
import 'settings_ui.dart';
import 'package:neox_app/core/i18n/tr.dart';

/// 三张皮 (默认白玻璃排第一): 白玻璃 / 黑玻璃 / 浅陶。「跟系统切明暗」在下方设置里
enum _Skin { frost, obsidian, clay }

String themeModeLabel(ThemeMode m, [LightSkin light = LightSkin.frost]) {
  final lightName = light == LightSkin.frost ? tr('白玻璃') : tr('浅陶');
  return switch (m) {
    ThemeMode.light => lightName,
    ThemeMode.dark => tr('黑玻璃'),
    ThemeMode.system => '${tr('跟随系统')} · $lightName / ${tr('黑玻璃')}',
  };
}

class AppearancePage extends ConsumerWidget {
  const AppearancePage({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final c = ClayInk.of(context);
    final mode = ref.watch(themeModeProvider);
    final skin = ref.watch(glassSkinProvider);
    final display = ref.watch(displayPrefsProvider);
    final ctl = ref.read(displayPrefsProvider.notifier);
    final isDark = Theme.of(context).brightness == Brightness.dark;
    /* 现在看到的是哪张皮 (跟系统时按当前明暗算) */
    final current = isDark ? _Skin.obsidian : (skin.light == LightSkin.frost ? _Skin.frost : _Skin.clay);
    final glassy = current != _Skin.clay;
    void pick(_Skin s) {
      HapticFeedback.selectionClick();
      final modeCtl = ref.read(themeModeProvider.notifier);
      final skinCtl = ref.read(glassSkinProvider.notifier);
      if (s == _Skin.obsidian) {
        modeCtl.setMode(ThemeMode.dark);
        return;
      }
      skinCtl.setLight(s == _Skin.frost ? LightSkin.frost : LightSkin.clay);
      /* 系统暗色下点「白玻璃 / 浅陶」时立刻切到亮色（与点「黑玻璃」行为对称），避免视觉无变化 */
      if (mode != ThemeMode.system || isDark) modeCtl.setMode(ThemeMode.light);
    }

    return SettingsFrame(
      title: tr('外观'),
      body: ListView(
        padding: const EdgeInsets.only(bottom: 32),
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 8, 16, 8),
            child: Row(
              children: [
                for (final (i, s) in _Skin.values.indexed) ...[
                  if (i > 0) const SizedBox(width: 10),
                  Expanded(child: _ThemeCard(skin: s, tint: skin.tint, selected: current == s, onTap: () => pick(s))),
                ],
              ],
            ),
          ),
          /* 2026-12-22: 精简为 2 块通透玻璃面 —— 风格配色+明暗合为一块，字号+显示开关合为一块，去掉 4 层嵌套预览框 */
          SettingsGroup(
            title: glassy ? tr('配色与明暗') : tr('明暗'),
            children: [
              if (glassy)
                Padding(
                  padding: const EdgeInsets.fromLTRB(10, 14, 10, 12),
                  child: Row(
                    children: [
                      for (final t in GlassTint.values)
                        Expanded(
                          child: GestureDetector(
                            behavior: HitTestBehavior.opaque,
                            onTap: () {
                              HapticFeedback.selectionClick();
                              ref.read(glassSkinProvider.notifier).setTint(t);
                            },
                            child: Column(
                              children: [
                                AnimatedContainer(
                                  duration: const Duration(milliseconds: 160),
                                  width: 34,
                                  height: 34,
                                  decoration: BoxDecoration(
                                    shape: BoxShape.circle,
                                    gradient: glassSwatch(t, dark: isDark),
                                    border: Border.all(color: skin.tint == t ? c.ink : c.line, width: skin.tint == t ? 2 : 0.6),
                                  ),
                                ),
                                const SizedBox(height: 6),
                                Padding(
                                  padding: const EdgeInsets.symmetric(horizontal: 2),
                                  child: FittedBox(
                                    fit: BoxFit.scaleDown,
                                    child: Text(
                                      glassTintLabel(t, dark: isDark),
                                      maxLines: 1,
                                      style: TextStyle(fontSize: 12, color: skin.tint == t ? c.ink : c.grey, fontWeight: skin.tint == t ? FontWeight.w600 : FontWeight.w400),
                                    ),
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ),
                    ],
                  ),
                ),
              SettingsRow(
                leading: Icons.brightness_6_outlined,
                title: tr('跟系统切明暗'),
                trailing: SettingsSwitch(
                  value: mode == ThemeMode.system,
                  onChanged: (v) => ref.read(themeModeProvider.notifier).setMode(v ? ThemeMode.system : (isDark ? ThemeMode.dark : ThemeMode.light)),
                ),
                onTap: () => ref.read(themeModeProvider.notifier).setMode(mode == ThemeMode.system ? (isDark ? ThemeMode.dark : ThemeMode.light) : ThemeMode.system),
              ),
            ],
          ),
          SettingsGroup(
            title: tr('显示'),
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 12, 16, 12),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Text('A', style: TextStyle(fontSize: 13, color: c.grey)),
                        Expanded(
                          child: SliderTheme(
                            data: SliderTheme.of(context).copyWith(
                              activeTrackColor: c.line,
                              inactiveTrackColor: c.line,
                              thumbColor: c.ink,
                              overlayColor: c.ink.withValues(alpha: 0.06),
                              activeTickMarkColor: c.faint,
                              inactiveTickMarkColor: c.faint,
                              trackHeight: 2,
                            ),
                            child: Slider(
                              min: 0,
                              max: (kTextScaleSteps.length - 1).toDouble(),
                              divisions: kTextScaleSteps.length - 1,
                              value: display.textStep.toDouble(),
                              onChanged: (v) {
                                if (v.round() != display.textStep) HapticFeedback.selectionClick();
                                ctl.setTextStep(v.round());
                              },
                            ),
                          ),
                        ),
                        Text('A', style: TextStyle(fontSize: 22, fontWeight: FontWeight.w600, color: c.ink)),
                      ],
                    ),
                    Padding(
                      padding: const EdgeInsets.only(top: 4, left: 2),
                      child: Text(
                        tr('下午好，今天想交付什么？'),
                        style: TextStyle(fontSize: 14.5, color: c.grey),
                      ),
                    ),
                  ],
                ),
              ),
              SettingsRow(
                leading: Icons.image_outlined,
                title: tr('首页插画'),
                trailing: SettingsSwitch(value: display.homeArt, onChanged: ctl.setHomeArt),
                onTap: () => ctl.setHomeArt(!display.homeArt),
              ),
              SettingsRow(
                leading: Icons.auto_awesome_outlined,
                title: tr('动效'),
                trailing: SettingsSwitch(value: display.motion, onChanged: ctl.setMotion),
                onTap: () => ctl.setMotion(!display.motion),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

/// 一张主题卡: 一部小手机的样子 (玻璃两张按当前配色铺底) + 名字
class _ThemeCard extends StatelessWidget {
  const _ThemeCard({required this.skin, required this.tint, required this.selected, required this.onTap});
  final _Skin skin;
  final GlassTint tint;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final c = ClayInk.of(context);
    const light = (bg: Color(0xFFF2EEE8), slab: Color(0xFFFBFAF7), ink: Color(0xFFD9D3C9));
    /* 黑玻璃的小手机: 中性近黑底 + 半透明的面 (原来是夜陶的暖褐) */
    const dark = (bg: Color(0xFF161616), slab: Color(0x24FFFFFF), ink: Color(0x40FFFFFF));
    const frost = (bg: Color(0xFFEEF1F5), slab: Color(0xB3FFFFFF), ink: Color(0x331E2D46));
    final wash = switch (skin) {
      _Skin.obsidian => glassSwatch(tint, dark: true),
      _Skin.frost => glassSwatch(tint == GlassTint.none ? GlassTint.none : tint, dark: false),
      _Skin.clay => null,
    };
    Widget phone(({Color bg, Color slab, Color ink}) p) => Container(
          decoration: BoxDecoration(color: p.bg, gradient: wash),
          padding: const EdgeInsets.all(6),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Container(width: 22, height: 4, decoration: BoxDecoration(color: p.ink, borderRadius: BorderRadius.circular(2))),
              const SizedBox(height: 8),
              Expanded(child: Container(decoration: BoxDecoration(color: p.slab, borderRadius: BorderRadius.circular(6)))),
              const SizedBox(height: 6),
              Row(children: [
                for (var i = 0; i < 3; i++) ...[
                  if (i > 0) const SizedBox(width: 4),
                  Expanded(child: Container(height: 10, decoration: BoxDecoration(color: p.slab, borderRadius: BorderRadius.circular(3)))),
                ],
              ]),
            ],
          ),
        );
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onTap,
      child: Column(
        children: [
          /* 3.1 无外围白框、无 2px 硬描边: 小手机预览直接浮于画布, 选中态仅钴蓝柔晕 + 右上勾 */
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
                            color: c.dark ? const Color(0x33000000) : const Color(0x121E2D46),
                            blurRadius: 12,
                            offset: const Offset(0, 4),
                          ),
                        ],
                ),
                child: AspectRatio(
                  aspectRatio: 0.64,
                  child: ClipRRect(
                    borderRadius: BorderRadius.circular(18),
                    child: switch (skin) {
                      _Skin.clay => phone(light),
                      _Skin.obsidian => phone(dark),
                      _Skin.frost => phone(frost),
                    },
                  ),
                ),
              ),
              if (selected)
                Positioned(
                  right: 7,
                  top: 7,
                  child: Container(
                    width: 22,
                    height: 22,
                    decoration: BoxDecoration(
                      color: c.cobalt,
                      shape: BoxShape.circle,
                      boxShadow: const [BoxShadow(color: Color(0x28000000), blurRadius: 6, offset: Offset(0, 2))],
                    ),
                    child: const Icon(Icons.check_rounded, size: 14, color: Colors.white),
                  ),
                ),
            ],
          ),
          const SizedBox(height: 10),
          FittedBox(
            fit: BoxFit.scaleDown,
            child: Text(
              switch (skin) { _Skin.clay => tr('浅陶'), _Skin.obsidian => tr('黑玻璃'), _Skin.frost => tr('白玻璃') },
              maxLines: 1,
              style: TextStyle(
                fontSize: 13.5,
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
