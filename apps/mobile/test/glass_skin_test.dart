// 11-29 手机三主题 (浅陶 / 黑玻璃 / 白玻璃 + 背景配色): ClayInk 认皮、画布透明与否、渐变铺几层。
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:neox_app/shared/clay/clay.dart';
import 'package:neox_app/shared/theme/glass_skin.dart';

Future<ClayInk> inkUnder(WidgetTester t, ThemeData theme) async {
  late ClayInk got;
  await t.pumpWidget(MaterialApp(themeAnimationDuration: Duration.zero, theme: theme, home: Builder(builder: (ctx) {
    got = ClayInk.of(ctx);
    return const SizedBox();
  })));
  return got;
}

ThemeData th(Brightness b, {bool frost = false, GlassTint tint = GlassTint.none}) =>
    ThemeData(brightness: b, extensions: [NeoxSkin(frost: frost, tint: tint)]);

void main() {
  test('渐变: 浅陶 / 纯黑 / 纯白不铺, 黑玻璃三层, 白玻璃晴空一层', () {
    expect(glassWash(dark: false, frost: false, tint: GlassTint.gold), isNull);
    expect(glassWash(dark: true, frost: false, tint: GlassTint.none), isNull);
    expect(glassWash(dark: false, frost: true, tint: GlassTint.none), isNull);
    expect(glassWash(dark: true, frost: false, tint: GlassTint.gold), hasLength(3));
    expect(glassWash(dark: false, frost: true, tint: GlassTint.ocean), hasLength(1));
  });

  testWidgets('ClayInk 认皮: 浅陶画布实色, 铺了配色画布透明, 白玻璃卡片半透明', (t) async {
    final clay = await inkUnder(t, th(Brightness.light));
    expect(clay.frost, isFalse);
    expect(clay.canvas.a, 1);

    final frost = await inkUnder(t, th(Brightness.light, frost: true, tint: GlassTint.ocean));
    expect(frost.frost, isTrue);
    expect(frost.canvas.a, 0);
    expect(frost.card.a, lessThan(1));

    final frostPlain = await inkUnder(t, th(Brightness.light, frost: true));
    expect(frostPlain.canvas.a, 1);

    final night = await inkUnder(t, th(Brightness.dark, tint: GlassTint.gold));
    expect(night.dark, isTrue);
    expect(night.canvas.a, 0);
  });

  testWidgets('GlassBackdrop: 有配色包几层渐变, 没有原样返回', (t) async {
    await t.pumpWidget(MaterialApp(themeAnimationDuration: Duration.zero, theme: th(Brightness.dark, tint: GlassTint.gold), themeMode: ThemeMode.light, home: const GlassBackdrop(child: Text('x'))));
    expect(find.descendant(of: find.byType(GlassBackdrop), matching: find.byType(DecoratedBox)), findsNWidgets(3));
    await t.pumpWidget(MaterialApp(themeAnimationDuration: Duration.zero, theme: th(Brightness.light), home: const GlassBackdrop(child: Text('x'))));
    expect(find.descendant(of: find.byType(GlassBackdrop), matching: find.byType(DecoratedBox)), findsNothing);
  });
}
