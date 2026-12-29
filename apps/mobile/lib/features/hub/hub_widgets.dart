/* 11-29 手机 Hub 两页照稿 (mobile/redesign.html「电脑上的 Agent」「那一家」) 共用的小件:
 *   HubLogo    圆角方块里一枚官方 mark (没有的给首字母)
 *   HubEq      在跑: 名字后面三根小竖条
 *   HubMeter   剩多少: 一根细条 (够 = 绿, 不到 25% = 琥珀, 不到 10% = 红) */
import 'package:flutter/material.dart';

import '../../shared/clay/clay.dart';
import '../../shared/widgets/provider_brand_icon.dart';

/// 桌面 Agent 的 logo: 手机上有的官方 mark 就用, 没有给首字母
const hubBrandOf = <String, String>{
  'claude_code': 'anthropic',
  'codex': 'openai',
  'antigravity': 'gemini',
  'kimi_code': 'kimi',
  'zcode': 'glm',
  'deepseek_harness': 'deepseek',
  'workbuddy': 'hunyuan',
};

class HubLogo extends StatelessWidget {
  const HubLogo({super.key, required this.id, required this.name, this.size = 30});
  final String id;
  final String name;
  final double size;

  @override
  Widget build(BuildContext context) {
    final c = ClayInk.of(context);
    final brand = hubBrandOf[id];
    return Container(
      width: size,
      height: size,
      decoration: BoxDecoration(
        color: c.dark ? const Color(0x14FFFFFF) : c.raised,
        borderRadius: BorderRadius.circular(size * 0.28),
        border: Border.all(color: c.hairline, width: 0.6),
      ),
      alignment: Alignment.center,
      child: brand != null
          ? ProviderBrandIcon(providerId: brand, size: size * 0.58)
          : Text(name.isEmpty ? '?' : name.characters.first, style: TextStyle(fontSize: size * 0.42, fontWeight: FontWeight.w700, color: c.ink)),
    );
  }
}

class HubEq extends StatelessWidget {
  const HubEq({super.key});

  @override
  Widget build(BuildContext context) {
    final c = ClayInk.of(context);
    final col = c.dark ? c.ink : c.cobalt;
    return Padding(
      padding: const EdgeInsets.only(left: 6, bottom: 1),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.end,
        children: [
          for (final h in const [5.0, 9.0, 6.0]) ...[
            Container(width: 2, height: h, decoration: BoxDecoration(color: col, borderRadius: BorderRadius.circular(1))),
            const SizedBox(width: 1.5),
          ],
        ],
      ),
    );
  }
}

Color hubLeftColor(ClayInk c, num percent) => percent <= 10 ? c.red : percent <= 25 ? c.amber : (c.dark ? c.ink : c.green);

class HubMeter extends StatelessWidget {
  const HubMeter({super.key, required this.percent, this.width = 34, this.height = 3});
  final num percent;
  final double width;
  final double height;

  @override
  Widget build(BuildContext context) {
    final c = ClayInk.of(context);
    final p = (percent / 100).clamp(0.0, 1.0).toDouble();
    return SizedBox(
      width: width,
      height: height,
      child: DecoratedBox(
        decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(height)),
        child: Align(
          alignment: Alignment.centerLeft,
          child: FractionallySizedBox(
            widthFactor: p,
            heightFactor: 1,
            child: DecoratedBox(decoration: BoxDecoration(color: hubLeftColor(c, percent), borderRadius: BorderRadius.circular(height))),
          ),
        ),
      ),
    );
  }
}
