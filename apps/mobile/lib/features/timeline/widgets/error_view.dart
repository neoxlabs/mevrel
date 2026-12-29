/// error_view.dart — 错误展示 (4.3.3 · 3.1 Liquid Glass 统一版).
///
/// - ErrorLine: 单行错误卡，统一使用 3.1 ClaySlab + 16px 极细线性警告图标（告别旧式淡红描边框）
/// - ErrorEnvelopeCard: 完整信封错误卡，首行自动提作真实标题（不再死板显示「错误」），
///   使用 17px 极细线性警告图标替代生硬红圆点。
library;

import 'package:flutter/material.dart';
import 'package:neox_app/core/i18n/tr.dart';

import '../../../shared/clay/clay.dart';

/// 1 行错误展示 — session_error 简单 kind 用.
class ErrorLine extends StatelessWidget {
  const ErrorLine({super.key, required this.text});
  final String text;

  @override
  Widget build(BuildContext context) {
    final c = ClayInk.of(context);
    return Padding(
      padding: const EdgeInsets.fromLTRB(20, 6, 16, 6),
      child: ClaySlab(
        radius: 16,
        padding: const EdgeInsets.symmetric(horizontal: 13, vertical: 10),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Padding(
              padding: const EdgeInsets.only(top: 1.5),
              child: Icon(Icons.error_outline_rounded, size: 16, color: c.redInk),
            ),
            const SizedBox(width: 9),
            Expanded(
              child: SelectableText(
                text,
                style: TextStyle(fontSize: 13, height: 1.45, color: c.ink),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// 完整 envelope 错误卡 — 用于 agent_text 是 ❌ 开头的失败消息及客户端发送失败卡.
class ErrorEnvelopeCard extends StatelessWidget {
  const ErrorEnvelopeCard({
    super.key,
    required this.raw,
    this.onPickModel,
    this.onRetry,
    this.alwaysOfferRetry = false,
    this.alwaysOfferModelSwitch = false,
    this.retryLabel,
  });

  final String raw;
  final VoidCallback? onPickModel;
  final VoidCallback? onRetry;
  final bool alwaysOfferRetry;
  final bool alwaysOfferModelSwitch;
  final String? retryLabel;

  @override
  Widget build(BuildContext context) {
    final lines = raw.split('\n').map((l) => l.trim()).where((l) => l.isNotEmpty).toList();
    String? title;
    String? message;
    String? suggestion;

    for (final l in lines) {
      if (l.startsWith('❌')) {
        title = l.substring(1).trim();
      } else if (l.startsWith('💡')) {
        final colonIdx = l.indexOf(':');
        suggestion = (colonIdx > 0 ? l.substring(colonIdx + 1) : l.substring(1)).trim();
      } else if (title == null) {
        /* 找不到 ❌ 前缀时自动将第一行非建议正文提作标题，告别笼统的「错误」 */
        title = l;
      } else {
        message = (message == null ? l : '$message\n$l');
      }
    }
    final resolvedTitle = (title == null || title.isEmpty) ? tr('错误') : title;

    final blob = '$resolvedTitle ${message ?? ''} ${suggestion ?? ''}'.toLowerCase();
    final showSwitch = onPickModel != null &&
        (alwaysOfferModelSwitch ||
            resolvedTitle.contains('模型') ||
            resolvedTitle.toLowerCase().contains('model') ||
            resolvedTitle.toLowerCase().contains('unavailable'));
    final showRetry = onRetry != null &&
        (alwaysOfferRetry ||
            blob.contains('upstream') ||
            blob.contains('http_5') ||
            blob.contains('http 5') ||
            blob.contains('do request failed') ||
            blob.contains('执行器') ||
            blob.contains('自动重试') ||
            blob.contains('重试') ||
            blob.contains('retry') ||
            blob.contains('try again') ||
            blob.contains('rate limit') ||
            blob.contains('timeout') ||
            blob.contains('network'));

    final c = ClayInk.of(context);
    final detail = [if (message != null) message, if (suggestion != null) suggestion].join('\n');
    return Padding(
      padding: const EdgeInsets.fromLTRB(20, 6, 16, 6),
      child: ClaySlab(
        radius: 18,
        padding: const EdgeInsets.fromLTRB(14, 12, 12, 11),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Padding(
                  padding: const EdgeInsets.only(top: 1.5),
                  child: Icon(Icons.error_outline_rounded, size: 17, color: c.redInk),
                ),
                const SizedBox(width: 9),
                Expanded(
                  child: Text(
                    resolvedTitle,
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(fontSize: 14, height: 1.35, fontWeight: FontWeight.w600, color: c.ink),
                  ),
                ),
              ],
            ),
            if (detail.isNotEmpty)
              Padding(
                padding: const EdgeInsets.only(left: 26, top: 3, right: 4),
                child: SelectableText(
                  detail,
                  maxLines: 3,
                  style: TextStyle(fontSize: 12.5, height: 1.4, color: c.grey),
                ),
              ),
            if (showRetry || showSwitch) ...[
              const SizedBox(height: 10),
              Row(
                mainAxisAlignment: MainAxisAlignment.end,
                children: [
                  if (showSwitch) ClayButton(label: tr('换模型'), kind: ClayButtonKind.clay, size: ClayButtonSize.small, onTap: onPickModel),
                  if (showSwitch && showRetry) const SizedBox(width: 8),
                  if (showRetry) ClayButton.ink(label: retryLabel ?? tr('重试'), size: ClayButtonSize.small, onTap: onRetry),
                ],
              ),
            ],
          ],
        ),
      ),
    );
  }
}
