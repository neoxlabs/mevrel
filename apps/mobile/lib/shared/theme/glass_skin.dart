/// glass_skin.dart — 手机端三套主题跟桌面同名同色 (11-29, 清单 9.5 / 手机稿 mobile/redesign.html):
///
///   浅陶 (暖纸实色) / 黑玻璃 (暗色) / 白玻璃 (亮色的另一张皮: 通透渐变底 + 半透明白卡)
///   两套玻璃各有 5 种「背景配色」(纯黑·黑金·深海·暮紫·极光 / 纯白·香槟·晴空·丁香·薄荷),
///   颜色抄桌面 styles/theme-tokens/glass-tint.css。「纯黑 / 纯白」= 不铺渐变。
///
/// 怎么铺: 渐变画在每一页底下 ([GlassPageTransitionsBuilder] 把页面包一层 [GlassBackdrop]),
/// 页面自己的 Scaffold 底色变透明 ([ClayInk.canvas])。不画在最外层是因为 iOS 式滑入时
/// 新页要盖住旧页 —— 透明页会把底下那页透出来。
library;

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'theme_mode_provider.dart' show sharedPreferencesProvider;
import 'package:neox_app/core/i18n/tr.dart';

enum LightSkin { clay, frost }

enum GlassTint { none, gold, ocean, violet, aurora }

String glassTintLabel(GlassTint t, {required bool dark}) => dark
    ? switch (t) {
        GlassTint.none => tr('纯黑'),
        GlassTint.gold => tr('黑金'),
        GlassTint.ocean => tr('深海'),
        GlassTint.violet => tr('暮紫'),
        GlassTint.aurora => tr('极光'),
      }
    : switch (t) {
        GlassTint.none => tr('纯白'),
        GlassTint.gold => tr('香槟'),
        GlassTint.ocean => tr('晴空'),
        GlassTint.violet => tr('丁香'),
        GlassTint.aurora => tr('薄荷'),
      };

class GlassSkin {
  const GlassSkin({this.light = LightSkin.frost, this.tint = GlassTint.violet});
  final LightSkin light;
  final GlassTint tint;
  GlassSkin copyWith({LightSkin? light, GlassTint? tint}) => GlassSkin(light: light ?? this.light, tint: tint ?? this.tint);
}

const _kLight = 'light_skin';
const _kTint = 'glass_tint';

class GlassSkinController extends StateNotifier<GlassSkin> {
  GlassSkinController(this._prefs)
      : super(GlassSkin(
          light: _prefs.getString(_kLight) == 'clay' ? LightSkin.clay : LightSkin.frost,
          tint: GlassTint.values.firstWhere((t) => t.name == _prefs.getString(_kTint), orElse: () => GlassTint.violet),
        ));

  final SharedPreferences _prefs;

  Future<void> setLight(LightSkin s) async {
    state = state.copyWith(light: s);
    await _prefs.setString(_kLight, s.name);
  }

  Future<void> setTint(GlassTint t) async {
    state = state.copyWith(tint: t);
    await _prefs.setString(_kTint, t.name);
  }
}

final glassSkinProvider = StateNotifierProvider<GlassSkinController, GlassSkin>((ref) {
  return GlassSkinController(ref.watch(sharedPreferencesProvider));
});

/// 挂在 ThemeData.extensions 上, [ClayInk] / [GlassBackdrop] 从这里知道现在是哪张皮
@immutable
class NeoxSkin extends ThemeExtension<NeoxSkin> {
  const NeoxSkin({this.frost = false, this.tint = GlassTint.none});
  /// 亮色下是不是白玻璃 (暗色恒为黑玻璃, 这一位只在亮色有意义)
  final bool frost;
  final GlassTint tint;

  @override
  NeoxSkin copyWith({bool? frost, GlassTint? tint}) => NeoxSkin(frost: frost ?? this.frost, tint: tint ?? this.tint);

  @override
  NeoxSkin lerp(NeoxSkin? other, double t) => t < 0.5 ? this : (other ?? this);
}

/// 这一页底下要铺的渐变 (从下往上叠); 浅陶 / 纯黑 / 纯白 返回 null
List<Gradient>? glassWash({required bool dark, required bool frost, required GlassTint tint}) {
  if (tint == GlassTint.none) return null;
  if (dark) {
    final (warm, cool, base) = switch (tint) {
      GlassTint.gold => (const Color(0x3DC4783A), const Color(0x4D465C82), const [Color(0xFF1B1D22), Color(0xFF1E1E1E), Color(0xFF221D19)]),
      GlassTint.ocean => (const Color(0x33288CA0), const Color(0x52325096), const [Color(0xFF181C24), Color(0xFF1D1E20), Color(0xFF1A1F21)]),
      GlassTint.violet => (const Color(0x33BA528C), const Color(0x4D5C4EAA), const [Color(0xFF1C1A24), Color(0xFF1E1E1F), Color(0xFF211C21)]),
      _ => (const Color(0x2E3CAA78), const Color(0x42506EBE), const [Color(0xFF181D22), Color(0xFF1D1E1F), Color(0xFF1A201E)]),
    };
    return [
      LinearGradient(begin: Alignment.topCenter, end: Alignment.bottomCenter, colors: base, stops: const [0, .55, 1]),
      RadialGradient(center: const Alignment(.7, -1), radius: 1.1, colors: [cool, cool.withAlpha(0)], stops: const [0, .7]),
      RadialGradient(center: const Alignment(-.56, 1), radius: 1.3, colors: [warm, warm.withAlpha(0)], stops: const [0, .62]),
    ];
  }
  if (!frost) return null;
  return switch (tint) {
    GlassTint.gold => [
        const LinearGradient(begin: Alignment.topCenter, end: Alignment.bottomCenter, colors: [Color(0xFFEFE9DF), Color(0xFFF4EFE8), Color(0xFFF3E3D0)], stops: [0, .45, 1]),
        const RadialGradient(center: Alignment(-.6, 1), radius: 1.2, colors: [Color(0x8CF0C496), Color(0x00F0C496)], stops: [0, .65]),
      ],
    GlassTint.ocean => [
        const LinearGradient(begin: Alignment.topCenter, end: Alignment.bottomCenter, colors: [Color(0xFFBCD4EE), Color(0xFFD9E4F1), Color(0xFFECEEF0), Color(0xFFF5E4D4), Color(0xFFF8D9BF)], stops: [0, .32, .58, .84, 1]),
      ],
    GlassTint.violet => [
        const LinearGradient(begin: Alignment.topCenter, end: Alignment.bottomCenter, colors: [Color(0xFFD6D1F0), Color(0xFFE7E4F4), Color(0xFFF1EAF1), Color(0xFFF4DFE8)], stops: [0, .38, .7, 1]),
      ],
    _ => [
        const LinearGradient(begin: Alignment.topCenter, end: Alignment.bottomCenter, colors: [Color(0xFFCDE9E1), Color(0xFFE2EFEC), Color(0xFFEAEFF4), Color(0xFFD9E5F4)], stops: [0, .38, .7, 1]),
      ],
  };
}

/// 外观页的小圆片 (缩成两三个色停, 跟桌面 GLASS_TINT_SWATCH 一样)
Gradient glassSwatch(GlassTint t, {required bool dark}) => dark
    ? switch (t) {
        GlassTint.none => const LinearGradient(colors: [Color(0xFF1E1E1E), Color(0xFF1E1E1E)]),
        GlassTint.gold => const LinearGradient(begin: Alignment.topLeft, end: Alignment.bottomRight, colors: [Color(0xFF2B3446), Color(0xFF1E1E1E), Color(0xFF6B4426)]),
        GlassTint.ocean => const LinearGradient(begin: Alignment.topLeft, end: Alignment.bottomRight, colors: [Color(0xFF263A66), Color(0xFF1C1F22), Color(0xFF1F4D57)]),
        GlassTint.violet => const LinearGradient(begin: Alignment.topLeft, end: Alignment.bottomRight, colors: [Color(0xFF3A3168), Color(0xFF1E1E1F), Color(0xFF5C2C4A)]),
        GlassTint.aurora => const LinearGradient(begin: Alignment.topLeft, end: Alignment.bottomRight, colors: [Color(0xFF2C3C66), Color(0xFF1D1E1F), Color(0xFF22553F)]),
      }
    : switch (t) {
        GlassTint.none => const LinearGradient(colors: [Color(0xFFFBFCFD), Color(0xFFFBFCFD)]),
        GlassTint.gold => const LinearGradient(begin: Alignment.topCenter, end: Alignment.bottomCenter, colors: [Color(0xFFEFE9DF), Color(0xFFF3E3D0)]),
        GlassTint.ocean => const LinearGradient(begin: Alignment.topCenter, end: Alignment.bottomCenter, colors: [Color(0xFFBCD4EE), Color(0xFFECEEF0), Color(0xFFF8D9BF)]),
        GlassTint.violet => const LinearGradient(begin: Alignment.topCenter, end: Alignment.bottomCenter, colors: [Color(0xFFD6D1F0), Color(0xFFF4DFE8)]),
        GlassTint.aurora => const LinearGradient(begin: Alignment.topCenter, end: Alignment.bottomCenter, colors: [Color(0xFFCDE9E1), Color(0xFFD9E5F4)]),
      };

/// 有渐变就铺在 child 底下; 没有就原样返回
class GlassBackdrop extends StatelessWidget {
  const GlassBackdrop({super.key, required this.child});
  final Widget child;

  @override
  Widget build(BuildContext context) {
    final th = Theme.of(context);
    final skin = th.extension<NeoxSkin>() ?? const NeoxSkin();
    final layers = glassWash(dark: th.brightness == Brightness.dark, frost: skin.frost, tint: skin.tint);
    if (layers == null) return child;
    Widget bg = const SizedBox.expand();
    for (final g in layers.reversed) {
      bg = DecoratedBox(decoration: BoxDecoration(gradient: g), child: bg);
    }
    /* RepaintBoundary 隔离静态全屏多层渐变: 列表滚动 / 光标闪烁 / 扫光动效时 GPU 复用缓存纹理,
     * 不再每帧 120Hz 重算 3 层全屏径向+线性着色器 */
    return Stack(
      fit: StackFit.passthrough,
      children: [
        Positioned.fill(
          child: RepaintBoundary(
            child: IgnorePointer(child: bg),
          ),
        ),
        child,
      ],
    );
  }
}

/// iOS 式滑入, 但每一页底下先铺好渐变 (页面自己是透明的)
class GlassPageTransitionsBuilder extends PageTransitionsBuilder {
  const GlassPageTransitionsBuilder();
  static const _inner = CupertinoPageTransitionsBuilder();

  @override
  Widget buildTransitions<T>(PageRoute<T> route, BuildContext context, Animation<double> animation, Animation<double> secondaryAnimation, Widget child) =>
      _inner.buildTransitions(route, context, animation, secondaryAnimation, GlassBackdrop(child: child));
}
