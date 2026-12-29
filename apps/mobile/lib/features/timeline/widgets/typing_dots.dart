/// typing_dots.dart — 3 个 bouncing dots + "思考中" 文字.
///
/// user 发送后到 agent 第一个 token 之间的等待态显示.
/// 跟 Desktop `.atl-typing-dots` 动画对齐: 0/120/240ms stagger, 800ms repeat.
library;

import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:neox_app/core/i18n/tr.dart';

class TypingDots extends StatefulWidget {
  /* label 可空: 默认「思考中」要走 tr() 按界面语言取, 参数默认值必须是常量 */
  const TypingDots({super.key, this.label});
  final String? label;

  @override
  State<TypingDots> createState() => _TypingDotsState();
}

class _TypingDotsState extends State<TypingDots>
    with SingleTickerProviderStateMixin {
  /* 单一 AnimationController + 正弦相位偏移替代原先 3 个 Controller + 3 个 Future.delayed,
   * 3x 更少 Ticker, 无残留定时回调, RepaintBoundary 隔离重绘。 */
  late final AnimationController _ctl = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 1100),
  );

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final still = MediaQuery.maybeDisableAnimationsOf(context) ?? false;
    if (still) {
      if (_ctl.isAnimating) _ctl.stop();
    } else {
      if (!_ctl.isAnimating) _ctl.repeat();
    }
  }

  @override
  void dispose() {
    _ctl.dispose();
    super.dispose();
  }

  double _wave(int index) {
    final phase = (_ctl.value * 2 * math.pi) - (index * 0.85);
    return (math.sin(phase) + 1) * 0.5;
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final mute = theme.colorScheme.onSurfaceVariant;
    final dotColor = theme.colorScheme.primary;
    final still = MediaQuery.maybeDisableAnimationsOf(context) ?? false;
    return RepaintBoundary(
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 6),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(
              widget.label ?? tr('思考中'),
              style: theme.textTheme.bodySmall?.copyWith(color: mute),
            ),
            const SizedBox(width: 8),
            AnimatedBuilder(
              animation: _ctl,
              builder: (context, _) => Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  for (int i = 0; i < 3; i++)
                    Builder(
                      builder: (_) {
                        final t = still ? 0.65 : _wave(i);
                        return Transform.scale(
                          scale: 0.72 + 0.28 * t,
                          child: Container(
                            width: 5,
                            height: 5,
                            margin: const EdgeInsets.symmetric(horizontal: 1.5),
                            decoration: BoxDecoration(
                              color: dotColor.withValues(alpha: 0.25 + 0.75 * t),
                              shape: BoxShape.circle,
                            ),
                          ),
                        );
                      },
                    ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}
