/// stage_input.dart — 首页统一输入框, 极简单行 (寸土寸金).
///
/// 视觉 (2026-07-20 用户拍板"只保留发送和语音"):
///   ╭───────────────────────────────────────────╮
///   │ [+]  让 Neox 做…                  🎙  ➤   │
///   ╰───────────────────────────────────────────╯
///
///   左 [+] = 统一菜单: 附件 (相册/拍照/文件) + 模型 + 运行位置 + 审批模式
///   中 TextField
///   右 🎙 = 语音;  ➤ = 发送 (有内容时) / ⏹ = 停止 (agent 跑时)
///
/// 发送反馈链:
///   点发送 → streamBuffer.setPendingUserText (timeline 秒渲 user bubble)
///          → timelineState.markAgentStarting (send 键切 stop, 显思考中)
///          → sessionRouter.sendMessage (按运行位置路由)
///   失败   → clearPendingUserText + markAgentIdle + snackbar
library;

import 'dart:async';
import 'dart:convert';
import 'dart:io' show File, Platform;

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:image_picker/image_picker.dart';

import '../../../core/attachments/local_attachment_store.dart';
import '../../../core/local_llm/local_model_catalog.dart';
import '../../../core/privacy/ai_consent.dart';
import '../../../core/composer/approval_mode_pref.dart';
import '../../../core/composer/chat_mode_pref.dart';
import '../../../core/edition/edition.dart';
import '../../../core/image/image_model_pick.dart';
import '../../../core/image/image_size_pref.dart';
import '../../image/image_size_sheet.dart';
import '../../image/state/image_model_pref.dart';
import 'new_session_project.dart';
import '../../../core/errors/friendly_error.dart';
import '../../../core/execution/inference_params_provider.dart';
import '../../../core/execution/run_target.dart';
import '../../../core/execution/run_target_provider.dart';
import '../../../core/local_agent/attachment_text.dart';
import '../../../core/local_agent/model_gateway_client.dart';
import '../../../core/local_agent/phone_local_agent.dart';
import '../../../core/network/session_context_provider.dart';
import '../../../core/network/stream_buffer_provider.dart';
import '../../../core/network/ws_client_provider.dart';
import '../../../core/notifications/local_notifications.dart';
import '../../../core/execution/cloud_agent_access.dart';
import '../../../core/local_agent/linux_env.dart';
import 'local_linux_offer.dart';
import '../../../core/session_routing/send_failure_note.dart';
import '../state/session_location_provider.dart';
import '../../../core/session_routing/session_router.dart';
import '../../../core/startup/setup_readiness.dart';
import '../../../core/startup/startup_coordinator.dart';
import '../../../core/storage/database.dart';
import '../../../core/storage/paired_desktop_kind.dart';
import '../../../shared/theme/neox_tokens.dart';
import '../../image/state/image_studio_providers.dart';
import '../state/composer_pending_provider.dart';
import '../../timeline/state/timeline_state.dart';
import '../../voice/inline_voice.dart';
import '../../voice/voice_setup_sheet.dart';
import '../../../core/models/model_store.dart';
import '../../../core/voice/hosted_asr.dart';
import '../../../core/voice/voice_settings.dart';
import '../../../core/voice/voice_warmup.dart';
import '../state/current_session_provider.dart';
import '../state/home_mode_provider.dart';
import '../state/home_mode_switch.dart';
import '../state/selected_model_provider.dart';
import '../state/submitting_provider.dart';
import '../../../shared/clay/clay.dart';
import '../../../shared/widgets/provider_brand_icon.dart';
import 'context_gauge.dart';
import 'model_sheet_body.dart';
import 'where_sheet.dart';
import 'setup_guide.dart';
import 'package:neox_app/core/i18n/tr.dart';

/// 附件大小上限 — 跟 desktop mobileAttachments.MAX_UPLOAD_BYTES 对齐 (大的走分片上传).
const int _kMaxImageAttachmentBytes = 10 * 1024 * 1024; // 10 MB
const int _kMaxFileAttachmentBytes = 20 * 1024 * 1024; // 20 MB

class _AttachmentItem {
  _AttachmentItem({
    required this.kind,
    required this.name,
    required this.mime,
    required this.bytes,
  });
  final String kind; // 'image' | 'file'
  final String name;
  final String mime;
  final Uint8List bytes;
  int get sizeBytes => bytes.length;
}

String _guessImageMime(String name) {
  final n = name.toLowerCase();
  if (n.endsWith('.png')) return 'image/png';
  if (n.endsWith('.webp')) return 'image/webp';
  if (n.endsWith('.gif')) return 'image/gif';
  if (n.endsWith('.heic') || n.endsWith('.heif')) return 'image/heic';
  return 'image/jpeg';
}

/// 顶栏 ✎ 点一下 +1: 输入框清空草稿、聚焦 (见 _StageInputState.build)
final stageNewSessionTickProvider = StateProvider<int>((_) => 0);

class StageInput extends ConsumerStatefulWidget {
  const StageInput({super.key, this.imageMode = false, this.onPickLocation});

  /// true = 图片工作台: 发送走本机直连出图, 不跑 Agent.
  final bool imageMode;

  /// 已有会话时点「运行位置」chip: 打开会话上下文面板 (住在 home_stage_page,
  /// 那边已经 import 了本文件, 反向 import 会成环, 所以走回调)。
  /// 还没有会话时 chip 直接开本文件里的运行位置选择, 不经过它。
  final VoidCallback? onPickLocation;

  @override
  ConsumerState<StageInput> createState() => _StageInputState();
}

class _StageInputState extends ConsumerState<StageInput> {
  late final TextEditingController _ctrl;
  late final FocusNode _focus;
  bool _sending = false;

  final List<_AttachmentItem> _attachments = [];

  /// 内联语音 — 波浪显示在输入框 pill 内, 转写实时写入 TextField (不弹窗).
  late final InlineVoiceController _voice;
  bool _listening = false;

  /// 开始听时输入框已有的文字 — partial 结果拼接在它后面.
  String _voiceBaseText = '';

  @override
  void initState() {
    super.initState();
    _ctrl = TextEditingController();
    _focus = FocusNode();
    /* 本地语音预热: 输入框出来后空闲时把识别模型先建好, 点麦克风就是立刻开录 */
    Future<void>.delayed(const Duration(milliseconds: 1500), () {
      if (mounted) unawaited(warmUpLocalAsr(ref));
    });
    _voice = InlineVoiceController(
      onText: (words) {
        if (!mounted || words.isEmpty) return;
        final joined = _voiceBaseText.isEmpty
            ? words
            : '$_voiceBaseText $words';
        _ctrl.text = joined;
        _ctrl.selection = TextSelection.collapsed(offset: joined.length);
      },
      onStateChange: (listening) {
        if (mounted) setState(() => _listening = listening);
      },
      onError: (msg) => _toast(msg),
    )..onTranscribing = (busy) {
        if (mounted) setState(() => _transcribing = busy);
      };
  }

  /// 云端识别: 录完在等服务器返回
  bool _transcribing = false;

  @override
  void dispose() {
    _voice.dispose();
    _ctrl.dispose();
    _focus.dispose();
    super.dispose();
  }

  bool get _hasText => _ctrl.text.trim().isNotEmpty;
  bool get _hasContent => _hasText || _attachments.isNotEmpty;

  /* ─── 附件 ────────────────────────────────────────────────── */

  Future<void> _pickImage(ImageSource source) async {
    try {
      final picker = ImagePicker();
      final x = await picker.pickImage(
        source: source,
        imageQuality: 85,
        maxWidth: 2048,
      );
      if (x == null) return;
      final bytes = await x.readAsBytes();
      if (bytes.length > _kMaxImageAttachmentBytes) {
        _toast(tr('图片超过 10 MB，请压缩后再发送'));
        return;
      }
      if (!mounted) return;
      setState(() {
        _attachments.add(
          _AttachmentItem(
            kind: 'image',
            name: x.name,
            mime: _guessImageMime(x.name),
            bytes: bytes,
          ),
        );
      });
      /* 贴上了再看看当前模型认不认图 —— 不挡住贴图本身, 只是提醒 */
      unawaited(_warnIfModelCannotSeeImages());
    } catch (e) {
      _toast(friendlyError(e, fallback: tr('取图失败，请重试')));
    }
  }

  /// 当前模型不支持视觉时提醒一句 —— **在贴图这一刻**, 不是发完之后.
  ///
  /// 真机实录: 用 deepseek-v4-flash 贴了张图问"这是什么", 全程没有任何提示 ——
  /// 选图正常、缩略图正常、发送正常, 一轮跑完模型才说
  /// "I can't see the image — this model doesn't support image input"。
  /// 用户白等一轮、白花一次额度, 而"当前模型是谁"和"它支不支持视觉"这两件事
  /// App 一直都知道: 桌面 model.list 每条都带 supports_vision, 手机端
  /// ModelInfo.supportsVision 也早就解析好了 —— **只是从来没有人用过它**。
  ///
  /// 放在贴图后而不是发送前: 这时候用户刚从相册回来、手还在屏幕上, 换个模型或
  /// 撤掉图都顺手; 等到发送那一刻再拦, 打断的是"我已经想好要发了"这个动作。
  /// 也不硬拦 —— 万一能力表滞后于服务端, 拦死了用户就没辙了; 给事实, 让他选。
  Future<void> _warnIfModelCannotSeeImages() async {
    try {
      final sid = ref.read(currentSessionProvider);
      if (sid != null && await _sessionIsPhoneLocal(sid)) return;
      final sessionCtx = sid == null ? null : ref.read(sessionContextProvider(sid));
      final currentId = (sessionCtx != null && sessionCtx.modelId.isNotEmpty)
          ? sessionCtx.modelId
          : ref.read(effectiveModelProvider);
      if (currentId.isEmpty) return;
      final models = await ref
          .read(wsClientProvider.notifier)
          .fetchAvailableModels();
      if (models.isEmpty) return;
      final cur = models.where((m) => m.id == currentId).firstOrNull;
      if (cur == null || cur.supportsVision) return;
      if (!mounted) return;
      final name = cur.name.isNotEmpty ? cur.name : cur.id;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(tr('$name 看不了图片，发过去它只会收到文字')),
          duration: const Duration(seconds: 6),
          action: SnackBarAction(label: tr('换模型'), onPressed: _openModelSheet),
        ),
      );
    } catch (_) {
      /* 查不到能力就不提醒 —— 提醒错了比不提醒更糟 */
    }
  }

  Future<void> _pickFile() async {
    try {
      final r = await FilePicker.platform.pickFiles(
        allowMultiple: false,
        withData: true,
      );
      if (r == null || r.files.isEmpty) return;
      final f = r.files.first;
      if (f.bytes == null) return;
      if (f.bytes!.length > _kMaxFileAttachmentBytes) {
        _toast(tr('文件超过 20 MB，请选择更小的文件'));
        return;
      }
      /* 手机本地直接读得出文字的: Excel / Word / PPT / PDF / 文本。其它 (压缩包 / 音视频 / 图纸 ...)
       * 原件存进工作区交给工具包处理 —— 没装工具包就在选上这一刻引导下载, 别等发出去 Agent 才说做不了;
       * 电脑会话什么都能收, 不拦 (2026-10-16 之前一律拦掉) */
      if (await _willRunOnPhone() && !attachmentReadableOnPhone(f.name)) {
        final st = Platform.isAndroid ? await LinuxEnv.status() : LinuxStatus.none;
        if (!st.installed) {
          if (!mounted) return;
          final started = st.supported &&
              await offerLocalLinux(
                context,
                reason: tr('这种文件手机要用「工具包」才能处理 (解压、转格式、剪音视频等)。下载一次约 200MB, 装好后再发一次就行。'),
              );
          if (!started) {
            _toast(st.supported
                ? tr('先下载工具包才能在手机上处理这种文件 (设置 → 工具包)；或者连上电脑处理')
                : tr('手机上处理不了这种文件，支持 Excel / Word / PPT / PDF / 文本；连上电脑可以处理更多类型'));
          }
          return;
        }
      }
      if (!mounted) return;
      setState(() {
        _attachments.add(
          _AttachmentItem(
            kind: 'file',
            name: f.name,
            mime: 'application/octet-stream',
            bytes: f.bytes!,
          ),
        );
      });
    } catch (e) {
      _toast(friendlyError(e, fallback: tr('选文件失败，请重试')));
    }
  }

  static IconData _sizeIcon(ImageSize? size) => switch (size) {
    ImageSize.landscape => Icons.crop_landscape_rounded,
    ImageSize.portrait => Icons.crop_portrait_rounded,
    ImageSize.square => Icons.square_rounded,
    null => Icons.crop_free_rounded,
  };

  /// 手动压缩上下文 — 走 control:compact 落到桌面 AgentBridge.compactSession.
  ///
  /// 先确认再压: 压缩把历史换成摘要, 不可逆, 且正在跑的时候压会打断节奏。
  /// 结果由桌面的 context_compaction 事件推回 timeline ("已压缩 · 省 N tokens")。
  Future<void> _compactContext() async {
    final sid = ref.read(currentSessionProvider);
    if (sid == null) return;
    final u = ContextUsage.from(ref.read(sessionContextProvider(sid)));
    final ok = await showDialog<bool>(
      context: context,
      builder: (dctx) => AlertDialog(
        title: Text(tr('压缩上下文?')),
        content: Text(
          u == null
              ? tr('把之前的对话压成摘要，释放上下文空间。压缩不可逆。')
              : tr('当前 ${u.label}。\n\n把之前的对话压成摘要，释放上下文空间。压缩不可逆。'),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(dctx, false),
            child: Text(tr('取消')),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(dctx, true),
            child: Text(tr('压缩')),
          ),
        ],
      ),
    );
    if (ok != true || !mounted) return;
    final messenger = ScaffoldMessenger.maybeOf(context);
    try {
      await ref
          .read(sessionRouterProvider)
          .sendControl(sessionId: sid, kind: 'control:compact');
      messenger?.showSnackBar(
        SnackBar(content: Text(tr('已请求压缩，完成后会在时间轴上显示'))),
      );
    } catch (e) {
      messenger?.showSnackBar(SnackBar(content: Text(tr('压缩失败: $e'))));
    }
  }

  /* ─── [+] 统一菜单: 附件 + 模型 + 运行位置 + 审批 ──────────── */

  /// ＋ 菜单 (3.1 紧凑 4 合 1 融合弹层 #02):
  ///   上排 4 枚等宽轻盈圆图标 (拍照 / 相册 / 文件 / 电脑或尺寸), 极细发丝线 + 融合设置行 (模型 / 审批 / 上下文).
  void _openPlusMenu() {
    unawaited(showClaySheet<void>(
      context,
      builder: (ctx) => Consumer(builder: (ctx, menuRef, _) {
        final c = ClayInk.of(ctx);
        final inChat = menuRef.watch(homeModeProvider) == HomeMode.chat;
        final sid = widget.imageMode
            ? menuRef.watch(imageStudioSessionProvider)
            : menuRef.watch(currentSessionProvider);
        final approval = menuRef.watch(approvalModeProvider);
        final sessionModel = sid == null ? null : menuRef.watch(sessionContextProvider(sid));
        final sessionLoc = sid == null ? null : menuRef.watch(sessionLocationProvider(sid)).valueOrNull;
        final isRemoteSession = sessionLoc?.isRemote ?? false;
        final usage = ContextUsage.from(sessionModel);
        final chatOn = menuRef.watch(chatModeProvider.select((m) => m.isOn(sid)));
        final runPref = menuRef.watch(runTargetPrefProvider);
        final models = menuRef.watch(availableModelsProvider).valueOrNull ?? const <GatewayModel>[];
        final effective = menuRef.watch(effectiveModelProvider);
        /* 用 sessionModel.modelId（而非显示名 modelName）匹配；远程电脑会话直接沿用桌面模型名，不拿手机网关列表校验 */
        final activeModelId = (sessionModel != null && sessionModel.modelId.isNotEmpty)
            ? (isRemoteSession
                ? sessionModel.modelId
                : liveModelId(sessionModel.modelId, models, effective))
            : effective;
        final activeModelRealId = activeModelId.startsWith(GatewayModel.paygPrefix)
            ? activeModelId.substring(GatewayModel.paygPrefix.length)
            : activeModelId;
        final activeModelName = activeModelId.isEmpty
            ? tr('选择模型')
            : (isRemoteSession && sessionModel != null && sessionModel.modelName.isNotEmpty)
                ? modelRowName(activeModelId, sessionModel.modelName)
                : modelRowName(activeModelId, modelDisplayName(activeModelId, models));
        void close(VoidCallback f) {
          Navigator.pop(ctx);
          f();
        }

        Widget orbAction(IconData icon, String label, VoidCallback onTap) => Expanded(
              child: _SheetOrbAction(icon: icon, label: label, onTap: onTap),
            );
        Widget row(IconData icon, String title, {Widget? leading, String? value, Widget? trailing, VoidCallback? onTap}) => Padding(
              padding: const EdgeInsets.symmetric(horizontal: 10),
              child: ClayRow(
                icon: leading == null ? icon : null,
                leading: leading,
                title: title,
                value: value,
                trailing: trailing,
                onTap: onTap,
                minHeight: 48,
              ),
            );

        return Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 10, 16, 12),
              child: Row(
                children: [
                  orbAction(Icons.photo_camera_outlined, tr('拍照'), () => close(() => _pickImage(ImageSource.camera))),
                  orbAction(Icons.photo_library_outlined, tr('相册'), () => close(() => _pickImage(ImageSource.gallery))),
                  orbAction(Icons.description_outlined, tr('文件'), () => close(_pickFile)),
                  if (widget.imageMode)
                    orbAction(
                      _sizeIcon(menuRef.watch(imageSizePrefProvider)),
                      menuRef.watch(imageSizePrefProvider)?.label ?? tr('尺寸'),
                      () => close(() => openImageSizeSheet(context, ref)),
                    )
                  else
                    orbAction(
                      Icons.laptop_mac_outlined,
                      tr('电脑'),
                      () => close(() => sid == null ? showWhereSheet(context, ref) : widget.onPickLocation?.call()),
                    ),
                ],
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(22, 0, 22, 4),
              child: Container(height: 0.6, color: c.hairline),
            ),
            if (widget.imageMode) ...[
              row(
                Icons.image_outlined,
                tr('图像模型'),
                value: () {
                  final pref = menuRef.watch(imageModelPrefProvider);
                  final chosen = pickImageModel(
                    models.map((m) => m.id).toList(growable: false),
                    preferred: pref,
                  );
                  if (chosen == null) return tr('自动');
                  return modelRowName(chosen, modelDisplayName(chosen, models));
                }(),
                onTap: () => close(() => openModelSheet(context, ref, imageOnly: true)),
              ),
              row(
                _sizeIcon(menuRef.watch(imageSizePrefProvider)),
                tr('出图尺寸'),
                value: menuRef.watch(imageSizePrefProvider)?.label ?? tr('自动'),
                onTap: () => close(() => openImageSizeSheet(context, ref)),
              ),
            ],
            if (!widget.imageMode) ...[
              row(
                Icons.auto_awesome_outlined,
                tr('模型'),
                leading: activeModelRealId.isEmpty
                    ? null
                    : SizedBox(
                        width: 24,
                        height: 24,
                        child: Center(child: ProviderBrandIcon(id: activeModelRealId, name: activeModelName, size: 19)),
                      ),
                value: activeModelName,
                onTap: () => close(() => openModelSheet(context, ref)),
              ),
              if (sid == null && !inChat && runPref != RunTargetPref.phone)
                row(Icons.folder_open_outlined, tr('在电脑上的项目里做'), onTap: () => close(() => pickProjectAndStartSession(context, ref))),
              if (!inChat && !chatOn)
                row(
                  approval == ApprovalMode.yolo ? Icons.bolt_outlined : Icons.verified_user_outlined,
                  tr('审批'),
                  value: approval.label,
                  onTap: () => close(_openApprovalSheet),
                ),
              if (sid != null && !inChat)
                row(
                  Icons.compress_rounded,
                  tr('压缩上下文'),
                  value: usage?.label,
                  onTap: () => close(_compactContext),
                )
              else if (usage != null)
                row(
                  Icons.data_usage_rounded,
                  tr('上下文'),
                  trailing: ConstrainedBox(
                    constraints: const BoxConstraints(maxWidth: 120),
                    child: Text(
                      usage.label,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(fontSize: 13.5, color: usage.ratio >= 0.8 ? c.amberInk : c.grey),
                    ),
                  ),
                ),
            ],
            const SizedBox(height: 10),
          ],
        );
      }),
    ));
  }

  /* ─── 模型选择 sheet ─────────────────────────────────────── */

  Future<bool> _sessionIsPhoneLocal(String sessionId) async {
    final mirror = await ref
        .read(appDatabaseProvider)
        .sessionMirrorDao
        .findById(sessionId);
    return mirror != null && isPhoneLocalDeviceId(mirror.desktopDeviceId);
  }

  /// 下一条消息会不会在手机本地跑 —— 有会话看会话, 没会话看首页模式 (对话 = 手机本地, 见 _send)
  Future<bool> _willRunOnPhone() async {
    final sid = ref.read(currentSessionProvider);
    if (sid != null) return _sessionIsPhoneLocal(sid);
    /* 对话在手机上; 工作 / 编码看「在哪干」 */
    return ref.read(homeModeProvider) == HomeMode.chat ||
        ref.read(runTargetPrefProvider) == RunTargetPref.phone;
  }

  Future<void> _openModelSheet() => openModelSheet(context, ref);

  /* 运行位置 (「在哪干」) 的选择面板在 where_sheet.dart */

  /// 存着的偏好在当前模式下真正生效的那一档: 云端没开 / 编码选了本机 → 自动
  RunTargetPref _effectivePref(WidgetRef r, RunTargetPref pref, {required HomeMode mode, required bool phoneCan}) {
    if (pref == RunTargetPref.cloud && !r.read(cloudEntriesVisibleProvider)) return RunTargetPref.auto;
    /* 编码选本机: 2026-10-12 起可以 (补全本地能力后有 Node / Python / git)。没装工具包时手机编不了,
     * 「本机」(多半是工作模式里选的, 两个模式共用一个设置) 按自动走 —— 电脑在线用电脑; 首页小字和输入框签同一判据
     * (见 where_sheet.effectiveRunTarget) */
    return effectiveRunTarget(pref, mode: mode, phoneCanCode: phoneCan);
  }

  /* ─── 审批模式 sheet ─────────────────────────────────────── */

  Future<void> _openApprovalSheet() async {
    final current = ref.read(approvalModeProvider);
    final picked = await showClaySheet<ApprovalMode>(
      context,
      builder: (ctx) => Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          ClaySheetHeader(title: tr('审批权限')),
          for (final (m, icon) in [
            (ApprovalMode.auto, Icons.verified_user_outlined),
            (ApprovalMode.plan, Icons.fact_check_outlined),
            (ApprovalMode.yolo, Icons.bolt_outlined),
          ])
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 8),
              child: ClayRow(
                icon: icon,
                title: m.label,
                subtitle: m.subtitle,
                selected: m == current,
                chevron: false,
                onTap: () => Navigator.pop(ctx, m),
              ),
            ),
          const SizedBox(height: 12),
        ],
      ),
    );
    if (picked != null) {
      await ref.read(approvalModeProvider.notifier).set(picked);
    }
  }

  /* ─── 发送 / 停止 ─────────────────────────────────────────── */

  /// 同步锁：防止发送键双击或回车连击在 4~5 个前置 await 完成前并发重入建出重复会话/重复消息
  bool _sendLocked = false;

  Future<void> _send() async {
    final text = _ctrl.text.trim();
    if (!_hasContent || _sending || _sendLocked) return;
    _sendLocked = true;
    try {
      await _sendInner(text);
    } finally {
      _sendLocked = false;
    }
  }

  Future<void> _sendInner(String text) async {
    /* 发出去之前先关麦克风、丢掉还没到的识别结果 (2026-10-05 用户: 「发送完一条它一直存在,
     * 还会导致重复说话」—— 以前发送不碰语音, 识别继续往输入框写、把念出来的回复也录进去) */
    if (_listening || _transcribing) {
      await _voice.cancel();
      if (!mounted) return;
    }
    _voiceBaseText = '';

    /* 第一次发给 AI 之前问一次 (App Store 5.1.2(i)); 不同意就不发, 字留在输入框 */
    if (!await ensureAiDataConsent(context) || !mounted) return;

    /* 图片工作台 — 本机直连出图, 不走 Agent / 桌面 */
    if (widget.imageMode) {
      await _sendImageDirect(text);
      return;
    }

    final readiness = await readSetupReadiness(ref);
    if (!mounted) return;
    if (readiness.isBlank) {
      await showSetupSheet(context, draft: text);
      return;
    }

    /* 工作/编码只在电脑上跑 (2026-09-24)。一台可连的电脑都没配对时, 在建会话之前拦下 ——
     * 跟上面同一个道理: 给出路, 不留空会话, 字留在输入框里。 */
    final mode = ref.read(homeModeProvider);
    /* 本机能接的就不拦: 工作在本机 / 自动都能落手机; 编码要补全了本地能力才能落手机 (2026-10-12) */
    final phoneCan = mode == HomeMode.work ||
        (mode == HomeMode.code && Platform.isAndroid && (await LinuxEnv.status()).installed);
    if (!mounted) return;
    final pref = _effectivePref(ref, ref.read(runTargetPrefProvider), mode: mode, phoneCan: phoneCan);
    if (ref.read(currentSessionProvider) == null &&
        mode != HomeMode.chat &&
        !(phoneCan && pref != RunTargetPref.desktop && pref != RunTargetPref.cloud) &&
        !await _hasConnectableDesktop()) {
      if (mounted) await _showNeedsDesktopSheet(mode);
      return;
    }
    if (!mounted) return;

    /* 提前捕获 notifier，确保即使发送中途页面卸载，finally 仍能安全清理占位状态且不抛 disposed 异常 */
    final subTextNotifier = ref.read(composerSubmittingTextProvider.notifier);
    final subSidNotifier = ref.read(composerSubmittingSessionProvider.notifier);
    final subAttsNotifier = ref.read(composerSubmittingAttachmentsProvider.notifier);
    String? sessionId = ref.read(currentSessionProvider);

    setState(() => _sending = true);
    subSidNotifier.state = sessionId;
    subTextNotifier.state = text.isEmpty ? tr('（附件）') : text;

    final attachmentsSnapshot = List<_AttachmentItem>.of(_attachments);
    _ctrl.clear();
    setState(_attachments.clear);
    if (attachmentsSnapshot.isNotEmpty) {
      unawaited(LocalAttachmentStore.instance
          .preview([for (final a in attachmentsSnapshot) (kind: a.kind, name: a.name, mime: a.mime, bytes: a.bytes)])
          .then((refs) {
        if (!mounted) return;
        if (subTextNotifier.state != null) {
          subAttsNotifier.state = refs;
        }
      }));
    }
    final attachmentsCopy = attachmentsSnapshot
        .map(
          (a) => <String, Object?>{
            'kind': a.kind,
            'name': a.name,
            'mime': a.mime,
            'data_base64': base64Encode(a.bytes),
            'size_bytes': a.sizeBytes,
          },
        )
        .toList();
    final approval = ref.read(approvalModeProvider);

    var createdHere = false;
    var createdCloud = false;
    final buf = ref.read(streamBufferProvider.notifier);
    try {
      final router = ref.read(sessionRouterProvider);

      if (sessionId == null) {
        final RunTargetPref target = mode == HomeMode.chat
            ? RunTargetPref.phone
            : pref;
        final result = await router.createBestSession(
          target: target,
          agentMode: mode.wireValue,
        );
        if (!mounted) return;
        if (result.kind == 'cloud' && text.trim().isNotEmpty) {
          final t = text.trim().replaceAll(RegExp(r'\s+'), ' ');
          await ref.read(appDatabaseProvider).sessionMirrorDao
              .setTitle(result.sessionId, t.length > 28 ? '${t.substring(0, 28)}…' : t);
        }
        if (!mounted) return;
        subSidNotifier.state = result.sessionId;
        ref.read(currentSessionProvider.notifier).set(result.sessionId);
        sessionId = result.sessionId;
        createdHere = true;
        createdCloud = result.kind == 'cloud';
        final notice = result.degradedNotice;
        if (notice != null) _toast(notice);
      }

      /* 附件留底 (图片 / 文件字节写到本地, 时间线按此渲染缩略图; 电脑回显里没有图) */
      final localRefs = await LocalAttachmentStore.instance.save(
        sessionId,
        text,
        [
          for (final a in attachmentsSnapshot)
            (kind: a.kind, name: a.name, mime: a.mime, bytes: a.bytes),
        ],
      );
      if (!mounted) return;
      /* 秒级反馈: user bubble 占位 + send 键切 stop. */
      if (text.isNotEmpty || localRefs.isNotEmpty) {
        buf.setPendingUserText(sessionId, text, attachments: localRefs);
      }
      await clearTrailingFailureNotes(ref, sessionId);
      if (!mounted) return;
      ref.read(timelineStateProvider(sessionId).notifier).markAgentStarting();

      unawaited(LocalNotifications.ensurePermission());

      await _sendWithReconnectRetry(
        router: router,
        sessionId: sessionId,
        text: text,
        attachments: attachmentsCopy,
        approvalMode: approval.wireValue,
        chatMode: mode != HomeMode.chat &&
            (ref.read(chatModeProvider).bySession[sessionId] ?? false),
      );
    } catch (e) {
      if (sessionId != null) {
        buf.clearPendingUserText(sessionId);
        if (mounted) {
          ref.read(timelineStateProvider(sessionId).notifier).markAgentIdle();
        }
        if (createdHere && mounted && await _rollbackEmptySession(sessionId, cloud: createdCloud)) {
          sessionId = null;
        }
      }
      final landed = sessionId != null && mounted && await _userMessageLanded(sessionId, text);
      if (sessionId != null && mounted) {
        final friendly = friendlyError(e, fallback: tr('发送失败，请稍后重试'));
        final detail = errorDetail(e);
        await writeSendFailureNote(
          ref,
          sessionId: sessionId,
          message: friendly,
          suggestion: detail.isEmpty || detail == friendly ? null : detail,
        );
      }
      if (!landed) {
        if (mounted && _ctrl.text.trim().isEmpty) {
          _ctrl.text = text;
          _ctrl.selection = TextSelection.collapsed(offset: text.length);
          if (_attachments.isEmpty && attachmentsSnapshot.isNotEmpty) {
            setState(() => _attachments.addAll(attachmentsSnapshot));
          }
        }
        _toast(friendlyError(e, fallback: tr('发送失败，请稍后重试')));
      }
    } finally {
      /* 占位气泡交班: 使用预先捕获的 notifier 清理，页面卸载也不会抛异常或残留 */
      subTextNotifier.state = null;
      subSidNotifier.state = null;
      subAttsNotifier.state = const [];
      if (mounted) setState(() => _sending = false);
    }
  }

  /// 回滚一条"刚建出来、首发就失败"的空会话.
  ///
  /// 防御性地先确认它**真的**是空的 —— 只有 session_meta 之类的元事件, 没有任何
  /// user_message / agent_text。发送链路上有自动重连重试, 理论上可能在失败前已经
  /// 落了半条; 那种情况下宁可留着也不删, 删掉用户内容比留个空壳糟糕得多。
  ///
  /// 桌面/云端会话必须走 ws.deleteSession 而不是只删本地: 本地删了, 下次
  /// session.list 同步又会把它拉回抽屉, 等于没删。
  /// 返回 true = 会话确实删掉了; 有内容 / 找不到 / 删失败都返回 false (会话还在)。
  Future<bool> _rollbackEmptySession(String sessionId, {bool cloud = false}) async {
    try {
      final db = ref.read(appDatabaseProvider);
      final events = await db.sessionEventsDao.getBySessionId(sessionId);
      final hasRealContent = events.any(
        (e) => e.kind == 'user_message' || e.kind == 'agent_text',
      );
      if (hasRealContent) return false;

      final mirror = await db.sessionMirrorDao.findById(sessionId);
      if (mirror == null) return false;

      if (cloud) {
        /* 云端会话的真身在服务端, 走电脑那条连接删不到它 —— 原来只清了本地, 服务端留下一条
         * 没标题、一秒没跑过的「云端会话」, 电脑侧栏里堆了一排 (2026-10-12 用户实拍)。
         * 关不掉 (断网) 也照样清本地: 服务端那条没标题没跑过, 电脑侧栏不显示它。 */
        await ref.read(cloudAgentAccessProvider)?.terminateSession(sessionId);
        await db.sessionEventsDao.deleteBySessionId(sessionId);
        await db.sessionMirrorDao.deleteById(sessionId);
      } else if (isPhoneLocalDeviceId(mirror.desktopDeviceId)) {
        await ref.read(phoneLocalAgentProvider).deleteSession(sessionId);
      } else {
        /* best-effort: 连接已经断了的话删不掉远端, 那就退回只清本地 —— 至少
         * 当下抽屉是干净的, 真同步回来再说。 */
        final ok = await ref
            .read(wsClientProvider.notifier)
            .deleteSession(sessionId);
        if (!ok) {
          await db.sessionEventsDao.deleteBySessionId(sessionId);
          await db.sessionMirrorDao.deleteById(sessionId);
        }
      }
      if (mounted && ref.read(currentSessionProvider) == sessionId) {
        ref.read(currentSessionProvider.notifier).set(null);
      }
      return true;
    } catch (e) {
      /* 回滚失败不能盖住真正的发送错误 — 那才是用户要看的 */
      debugPrint('[stage_input] rollback empty session failed: $e');
      return false;
    }
  }

  /// [text] 这句是不是已经作为 user_message 写进了这个会话 (最后一条用户消息就是它)。
  Future<bool> _userMessageLanded(String sessionId, String text) async {
    try {
      final events = await ref.read(appDatabaseProvider).sessionEventsDao.getBySessionId(sessionId);
      final users = events.where((e) => e.kind == 'user_message');
      if (users.isEmpty) return false;
      final payload = jsonDecode(users.last.payload);
      return payload is Map && '${payload['text'] ?? ''}'.trim() == text.trim();
    } catch (_) {
      return false;
    }
  }

  /// 有没有一台配过、能连的电脑 (连没连上不管 —— 没连上的建会话时会去连).
  Future<bool> _hasConnectableDesktop() async {
    final all = await ref
        .read(appDatabaseProvider)
        .pairedDesktopsDao
        .getAll();
    return all.any((d) => isRealPairedDesktop(d) && canConnectPairedDesktop(d));
  }

  /// 工作/编码却没有电脑 —— 两条出路: 去连一台, 或者这句话改在对话里问.
  ///
  /// 改去对话时输入框里的字原样留着, 切过去直接点发送就行。
  Future<void> _showNeedsDesktopSheet(HomeMode mode) async {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    final picked = await showModalBottomSheet<String>(
      context: context,
      backgroundColor: scheme.surface,
      showDragHandle: true,
      builder: (ctx) => SafeArea(
        child: Padding(
          padding: const EdgeInsets.fromLTRB(24, 0, 24, 16),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(
                mode == HomeMode.code
                    ? tr('编码在电脑上运行')
                    : tr('工作在电脑上运行'),
                style: theme.textTheme.titleMedium,
              ),
              const SizedBox(height: 6),
              Text(
                tr('读写文件、跑命令都在电脑那头。先在电脑上打开 Mevrel，用手机扫码配对。只想聊聊的话，对话在手机上就能用。'),
                style: theme.textTheme.bodyMedium?.copyWith(
                  color: scheme.onSurfaceVariant,
                ),
              ),
              const SizedBox(height: 18),
              FilledButton(
                onPressed: () => Navigator.pop(ctx, 'connect'),
                child: Text(tr('连接电脑')),
              ),
              const SizedBox(height: 8),
              OutlinedButton(
                onPressed: () => Navigator.pop(ctx, 'chat'),
                child: Text(tr('改在对话里问')),
              ),
            ],
          ),
        ),
      ),
    );
    if (!mounted) return;
    switch (picked) {
      case 'connect':
        await context.push('/settings/devices');
      case 'chat':
        /* chat:C1-03 — 在工作 / 编码会话里点「改在对话里问」: 新开一条对话, 并把原来的会话留在原处。 */
        final leftBehind = await switchHomeMode(ref, HomeMode.chat);
        if (!mounted) return;
        _focus.requestFocus();
        if (leftBehind != null) {
          _toast(tr('已新开一条对话 —— 刚才那条是「${leftBehind.label}」会话'));
        }
    }
  }

  Future<void> _sendImageDirect(String text) async {
    setState(() => _sending = true);
    final attachmentsSnapshot = List<_AttachmentItem>.of(_attachments);
    final refs = <String>[
      for (final a in attachmentsSnapshot)
        if (a.kind == 'image') 'data:${a.mime};base64,${base64Encode(a.bytes)}',
    ];
    try {
      _ctrl.clear();
      setState(_attachments.clear);
      await ref
          .read(imageStudioSenderProvider)
          .send(prompt: text, referenceDataUrls: refs);
    } catch (e) {
      if (mounted && _ctrl.text.trim().isEmpty) {
        _ctrl.text = text;
        _ctrl.selection = TextSelection.collapsed(offset: text.length);
        if (_attachments.isEmpty && attachmentsSnapshot.isNotEmpty) {
          setState(() => _attachments.addAll(attachmentsSnapshot));
        }
      }
      _toast(friendlyError(e, fallback: tr('生图失败，请稍后重试')));
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  /// 发送 + 连接类失败自动重连重试一次.
  ///
  /// 真机场景: 手机息屏 WS 被系统断掉, 回前台立刻点发送 → "当前任务未连接"
  /// 静默失败. 自动重连是无感的正确行为; 只重试一次, 再失败把错误抛给用户.
  Future<void> _sendWithReconnectRetry({
    required SessionRouter router,
    required String sessionId,
    required String text,
    required List<Map<String, Object?>> attachments,
    required String approvalMode,
    required bool chatMode,
  }) async {
    try {
      await router.sendMessage(
        sessionId: sessionId,
        text: text,
        attachments: attachments,
        approvalMode: approvalMode,
        chatMode: chatMode,
      );
    } on StateError catch (e) {
      final msg = e.message;
      final isConnectionIssue =
          msg.contains('未连接') || msg.contains('连不上') || msg.contains('重新进入') ||
          /* 英文界面下这些错误已被 tr() 翻译 */
          msg.contains('not connected') || msg.contains("isn't connected") ||
          msg.contains("can't reach");
      if (!isConnectionIssue) rethrow;
      /* 触发前台重连 (内部有 de-dupe), 给 8s 窗口等连接建立 */
      final ws = ref.read(wsClientProvider.notifier);
      final coordinator = ref.read(startupCoordinatorProvider);
      /* 不走 reconnectOnForeground: 那条在对话模式下不连, 而这里发的就是一条电脑会话 */
      await coordinator.connectDesktopIfNeeded();
      for (var i = 0; i < 16; i++) {
        if (!mounted) return;
        if (ref.read(wsClientProvider).connection ==
            WsConnectionState.connected) {
          break;
        }
        await Future<void>.delayed(const Duration(milliseconds: 500));
      }
      if (!mounted) return;
      /* 重连后 re-subscribe 当前会话再重发 */
      await ws.subscribeSession(sessionId);
      await router.sendMessage(
        sessionId: sessionId,
        text: text,
        attachments: attachments,
        approvalMode: approvalMode,
        chatMode: chatMode,
      );
    }
  }

  Future<void> _stop() async {
    final sessionId = widget.imageMode
        ? ref.read(imageStudioSessionProvider)
        : ref.read(currentSessionProvider);
    if (sessionId == null) return;
    if (widget.imageMode) {
      ImageStudioSender.cancelSession(sessionId);
      ref.read(timelineStateProvider(sessionId).notifier).markAgentIdle();
      return;
    }
    ref.read(timelineStateProvider(sessionId).notifier).markCancelRequested();
    try {
      await ref
          .read(sessionRouterProvider)
          .sendControl(sessionId: sessionId, kind: 'control:cancel');
    } catch (e) {
      _toast(friendlyError(e, fallback: tr('停止失败，请稍后重试')));
    }
  }

  void _toast(String msg) {
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(msg)));
  }

  /// 语音输入开关 — 内联模式: 再点一次停止.
  Future<void> _toggleVoice() async {
    if (_listening) {
      await _voice.stop();
      _focus.requestFocus();
      return;
    }
    _voiceBaseText = _ctrl.text.trim();
    final settingsCtl = ref.read(voiceSettingsProvider.notifier);
    await settingsCtl.ready;
    if (!mounted) return;
    var settings = ref.read(voiceSettingsProvider);
    final store = ref.read(modelStoreProvider.notifier);
    final hosted = ref.read(hostedAsrProvider);
    final subscriptionUsable = hosted?.available ?? false;
    var engine = settings.effectiveEngine(subscriptionUsable: subscriptionUsable);

    /* 本地没装 / 云端没配齐 → 引导弹窗, 选完按新的设置继续。订阅用户没选过时直接走订阅, 不弹 */
    final localReady = await store.isInstalled(kAsrStreamingPack);
    if (!mounted) return;
    final needsSetup = (engine == VoiceEngine.local && !localReady) ||
        (engine == VoiceEngine.cloud && !settings.cloud.ready);
    if (needsSetup) {
      final r = await showVoiceSetupSheet(context);
      if (!mounted) return;
      if (r == VoiceSetupResult.dismissed || r == VoiceSetupResult.openedSettings) return;
      settings = ref.read(voiceSettingsProvider);
      engine = settings.effectiveEngine(subscriptionUsable: subscriptionUsable);
    }

    LocalAsrPaths? local;
    if (engine == VoiceEngine.local) {
      final refine = await store.isInstalled(kAsrRefinePack);
      if (!mounted) return;
      local = (
        model: await store.pathOf(kAsrStreamingPack, 'model.int8.onnx'),
        tokens: await store.pathOf(kAsrStreamingPack, 'tokens.txt'),
        refineModel: refine ? await store.pathOf(kAsrRefinePack, 'model.int8.onnx') : null,
        refineTokens: refine ? await store.pathOf(kAsrRefinePack, 'tokens.txt') : null,
      );
      if (!mounted) return;
    }
    await _voice.start(engine: engine, local: local, cloud: settings.cloud, hosted: hosted);
  }

  /* ─── build ──────────────────────────────────────────────── */

  @override
  Widget build(BuildContext context) {
    /* 顶栏 ✎「新会话」(2026-10-14): 首页本来就没开着会话, 以前点了等于什么都没做 (用户: 点了没反应)。
     * 现在: 清掉草稿和附件, 光标进输入框、弹键盘 —— 一眼看出「可以开始说新的了」 */
    ref.listen<int>(stageNewSessionTickProvider, (prev, next) {
      _ctrl.clear();
      setState(() => _attachments.clear());
      _focus.requestFocus();
    });
    /* 🎭 首页场景卡 / 图片工作台风格卡 → 按 imageMode 走各自独立通道，防止压在底下的首页输入框被串改或抢焦点 */
    final pendingTextProv = widget.imageMode
        ? imageComposerPendingTextProvider
        : composerPendingTextProvider;
    ref.listen<String?>(pendingTextProv, (prev, next) {
      if (next == null || next.isEmpty) return;
      _ctrl.text = next;
      _ctrl.selection = TextSelection.collapsed(offset: next.length);
      _focus.requestFocus();
      Future.microtask(
        () => ref.read(pendingTextProv.notifier).state = null,
      );
    });

    /* 长按生成的图 →「继续改这张」: 挂成参考图, 光标进输入框等着写改法 */
    final pendingImgProv = widget.imageMode
        ? imageComposerPendingImageProvider
        : composerPendingImageProvider;
    ref.listen<String?>(pendingImgProv, (prev, next) {
      if (next == null || next.isEmpty) return;
      Future.microtask(() => ref.read(pendingImgProv.notifier).state = null);
      unawaited(() async {
        try {
          final bytes = await File(next).readAsBytes();
          if (!mounted) return;
          final name = next.split('/').last;
          setState(() {
            _attachments
              ..removeWhere((a) => a.kind == 'image' && a.name == name)
              ..add(_AttachmentItem(kind: 'image', name: name, mime: _guessImageMime(name), bytes: bytes));
          });
          _focus.requestFocus();
        } catch (e) {
          _toast(friendlyError(e, fallback: tr('取图失败，请重试')));
        }
      }());
    });

    final theme = Theme.of(context);
    final scheme = theme.colorScheme;

    /* agent 是否在跑 — 图片页独立监听 imageStudioSessionProvider，与主对话彻底隔离 */
    final sessionId = widget.imageMode
        ? ref.watch(imageStudioSessionProvider)
        : ref.watch(currentSessionProvider);
    final homeMode = widget.imageMode ? HomeMode.chat : ref.watch(homeModeProvider);
    final chatModeOn = !widget.imageMode &&
        ref.watch(chatModeProvider.select((m) => m.isOn(sessionId)));
    var agentBusy = false;
    if (sessionId != null) {
      /* 2026-12-21 P1-1: 只订阅 agentRunning 布尔值，消除流式输出期间 2100 行输入栏 30–60 FPS 整块重建 */
      final running = ref.watch(
        timelineStateProvider(sessionId).select((s) => s.agentRunning),
      );
      final pending = ref.watch(pendingUserTextProvider(sessionId));
      agentBusy = running || pending != null;
    }

    /* 2026-12-22 3.1 单行 56px 浮空玻璃胶囊 (#01 / #05):
     *   · 平时 (idle): 纯净安静的毛玻璃单行胶囊, 绝无底光干扰
     *   · 运行中 (agentBusy): 底部边缘柔和折光晕散 (仅运行态激活)
     *   · 有多行文字 / 附件 / 语音波形时平滑向上展开 */
    final field = CallbackShortcuts(
      bindings: {
        const SingleActivator(LogicalKeyboardKey.enter): () => unawaited(_send()),
      },
      child: TextField(
        controller: _ctrl,
        focusNode: _focus,
        enabled: !_sending,
        maxLines: 6,
        minLines: 1,
        textInputAction: TextInputAction.newline,
        keyboardType: TextInputType.multiline,
        style: theme.textTheme.bodyMedium?.copyWith(height: 1.4),
        decoration: InputDecoration(
          isCollapsed: true,
          border: InputBorder.none,
          enabledBorder: InputBorder.none,
          focusedBorder: InputBorder.none,
          disabledBorder: InputBorder.none,
          filled: false,
          fillColor: Colors.transparent,
          hintText: widget.imageMode
              ? tr('描述画面，或选图来改')
              : sessionId != null
                  ? (agentBusy ? tr('补一句…') : tr('继续说…'))
                  : homeMode == HomeMode.chat
                      ? HomeMode.chat.composerHint
                      : chatModeOn
                          ? tr('随便聊聊，问点什么…')
                          : homeMode.composerHint,
          hintStyle: theme.textTheme.bodyMedium?.copyWith(
            color: scheme.hintInk,
            height: 1.4,
          ),
          contentPadding: EdgeInsets.zero,
        ),
      ),
    );

    return _ComposerSurface(
      activeGlow: agentBusy,
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (_attachments.isNotEmpty)
            _AttachmentStrip(
              items: _attachments,
              onRemove: (i) => setState(() => _attachments.removeAt(i)),
            ),
          if (_listening)
            Padding(
              padding: const EdgeInsets.fromLTRB(
                NeoxSpace.lg,
                NeoxSpace.sm + 2,
                NeoxSpace.lg,
                0,
              ),
              child: InlineWaveform(levels: _voice.levels),
            ),
          if (_transcribing)
            Padding(
              padding: const EdgeInsets.fromLTRB(NeoxSpace.lg, NeoxSpace.sm + 2, NeoxSpace.lg, 0),
              child: Row(
                children: [
                  const SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2)),
                  const SizedBox(width: NeoxSpace.sm),
                  Text(tr('识别中…'), style: Theme.of(context).textTheme.bodySmall),
                ],
              ),
            ),
          ConstrainedBox(
            constraints: const BoxConstraints(minHeight: 56),
            child: Padding(
              padding: const EdgeInsets.fromLTRB(8, 8, 8, 8),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.end,
                children: [
                  _plusButton(sessionId),
                  const SizedBox(width: 4),
                  Expanded(
                    child: Padding(
                      padding: const EdgeInsets.symmetric(vertical: 8),
                      child: field,
                    ),
                  ),
                  if (!widget.imageMode) ...[
                    const SizedBox(width: 2),
                    ClayRoundButton(
                      icon: Icons.mic_none_rounded,
                      /* 与左侧 + 按钮一致 (_kComposerControl - 4)，消除 ClayRoundButton 内嵌 2px 导致的 40 vs 36 基线错位 */
                      size: _kComposerControl - 4,
                      tooltip: tr('语音输入'),
                      flat: true,
                      onTap: _toggleVoice,
                      child: Icon(
                        _listening ? Icons.mic_rounded : Icons.mic_none_rounded,
                        size: 20,
                        color: _listening
                            ? ClayInk.of(context).redInk
                            : ClayInk.of(context).ink.withValues(alpha: 0.78),
                      ),
                    ),
                  ],
                  const SizedBox(width: 4),
                  _sendSlot(agentBusy, sessionId: sessionId, homeMode: homeMode),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }

  /// [＋] —— 外圈那道环独立由 [_ContextRingSlot] 订阅，避免 token 每次变化重建整块 StageInput.
  Widget _plusButton(String? sessionId) {
    final c = ClayInk.of(context);
    return Stack(
      alignment: Alignment.center,
      children: [
        ClayRoundButton(
          icon: Icons.add_rounded,
          size: _kComposerControl - 4,
          tooltip: tr('更多'),
          flat: true,
          onTap: _openPlusMenu,
          child: Icon(
            Icons.add_rounded,
            size: 20,
            color: c.ink.withValues(alpha: 0.86),
          ),
        ),
        if (!widget.imageMode && sessionId != null)
          IgnorePointer(child: _ContextRingSlot(sessionId: sessionId, size: _kComposerControl)),
      ],
    );
  }

  /// 发送 / 停止 / 语音对话 那一颗 —— 仅在按钮子树监听 _ctrl (无 ref.watch)，
  /// 运行中若用户输入了补充内容（「补一句…」），紧凑停止键旁同步滑出钴蓝发送键，避免想补发却误点停止
  Widget _sendSlot(bool agentBusy, {required String? sessionId, required HomeMode homeMode}) {
    return ValueListenableBuilder<TextEditingValue>(
      valueListenable: _ctrl,
      builder: (context, value, _) {
        final hasContent = value.text.trim().isNotEmpty || _attachments.isNotEmpty;
        if (agentBusy) {
          if (!hasContent) {
            return _StopButton(key: const ValueKey('slot-stop'), onTap: _stop);
          }
          final c = ClayInk.of(context);
          return Row(
            key: const ValueKey('slot-busy-send'),
            mainAxisSize: MainAxisSize.min,
            children: [
              Tooltip(
                message: tr('停止'),
                child: GestureDetector(
                  behavior: HitTestBehavior.opaque,
                  onTap: () {
                    HapticFeedback.lightImpact();
                    _stop();
                  },
                  child: Container(
                    width: 32,
                    height: 32,
                    decoration: BoxDecoration(color: c.fill, shape: BoxShape.circle),
                    alignment: Alignment.center,
                    child: Container(
                      width: 10,
                      height: 10,
                      decoration: BoxDecoration(
                        color: c.ink,
                        borderRadius: BorderRadius.circular(2.2),
                      ),
                    ),
                  ),
                ),
              ),
              const SizedBox(width: 6),
              _SendButton(
                key: const ValueKey('slot-send-busy'),
                enabled: !_sending,
                sending: _sending,
                onTap: _send,
              ),
            ],
          );
        }
        final showVoice = !hasContent &&
            !_sending &&
            !widget.imageMode &&
            Platform.isAndroid &&
            sessionId == null &&
            homeMode == HomeMode.chat;
        final btn = showVoice
            ? _VoiceChatButton(
                key: const ValueKey('slot-voice'),
                onTap: () {
                  if (_listening) unawaited(_voice.cancel());
                  context.push('/voice-chat');
                },
              )
            : _SendButton(
                key: const ValueKey('slot-send'),
                enabled: hasContent && !_sending,
                sending: _sending,
                onTap: _send,
              );
        return AnimatedSwitcher(
          duration: const Duration(milliseconds: 180),
          switchInCurve: Curves.easeOutBack,
          switchOutCurve: Curves.easeInCubic,
          transitionBuilder: (child, anim) => FadeTransition(
            opacity: anim,
            child: ScaleTransition(
              scale: Tween<double>(begin: 0.78, end: 1.0).animate(anim),
              child: child,
            ),
          ),
          child: btn,
        );
      },
    );
  }
}

// ────────────────────────────────────────────────────────────────
//  附件预览条 (pill 内顶部)
// ────────────────────────────────────────────────────────────────
class _AttachmentStrip extends StatelessWidget {
  const _AttachmentStrip({required this.items, required this.onRemove});

  final List<_AttachmentItem> items;
  final void Function(int index) onRemove;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Padding(
      padding: const EdgeInsets.fromLTRB(
        NeoxSpace.md,
        NeoxSpace.sm + 2,
        NeoxSpace.md,
        0,
      ),
      child: SizedBox(
        /* 留出 top/right 6px 余量，避免右上角 -6 定位的 × 按钮被水平 ListView 硬裁切 */
        height: 62,
        child: ListView.separated(
          padding: const EdgeInsets.only(top: 6, right: 6),
          scrollDirection: Axis.horizontal,
          itemCount: items.length,
          separatorBuilder: (_, __) => const SizedBox(width: NeoxSpace.sm),
          itemBuilder: (context, i) {
            final a = items[i];
            final thumbPx = (56 * MediaQuery.devicePixelRatioOf(context)).round();
            return Stack(
              clipBehavior: Clip.none,
              children: [
                Container(
                  width: 56,
                  height: 56,
                  clipBehavior: Clip.antiAlias,
                  decoration: BoxDecoration(
                    borderRadius: NeoxRadius.chipR,
                    border: Border.all(
                      color: scheme.outline,
                      width: NeoxStroke.hair,
                    ),
                    color: scheme.surface,
                  ),
                  child: a.kind == 'image'
                      ? Image.memory(
                          a.bytes,
                          cacheWidth: thumbPx,
                          fit: BoxFit.cover,
                          gaplessPlayback: true,
                        )
                      : Column(
                          mainAxisAlignment: MainAxisAlignment.center,
                          children: [
                            Icon(
                              Icons.insert_drive_file_outlined,
                              size: 18,
                              color: scheme.onSurfaceVariant,
                            ),
                            const SizedBox(height: 2),
                            Padding(
                              padding: const EdgeInsets.symmetric(
                                horizontal: 4,
                              ),
                              child: Text(
                                a.name,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: TextStyle(
                                  fontSize: 9,
                                  color: scheme.onSurfaceVariant,
                                ),
                              ),
                            ),
                          ],
                        ),
                ),
                Positioned(
                  top: -12,
                  right: -12,
                  child: GestureDetector(
                    behavior: HitTestBehavior.opaque,
                    onTap: () => onRemove(i),
                    child: SizedBox(
                      width: 32,
                      height: 32,
                      child: Center(
                        child: Container(
                          width: 19,
                          height: 19,
                          decoration: BoxDecoration(
                            color: scheme.onSurface,
                            shape: BoxShape.circle,
                            border: Border.all(color: scheme.surface, width: 1.5),
                          ),
                          child: Icon(Icons.close, size: 11, color: scheme.surface),
                        ),
                      ),
                    ),
                  ),
                ),
              ],
            );
          },
        ),
      ),
    );
  }
}

// ────────────────────────────────────────────────────────────────
//  Send (钴蓝圆) / 语音对话
// ────────────────────────────────────────────────────────────────
/// 语音对话键: 空心描边 + 声波, 跟实心黑圆的发送键一眼分开; 刚出现的半秒内不接点击
/// (发送后字清空、它冒出来的那一刻, 手指的第二下还在路上)。
class _VoiceChatButton extends StatefulWidget {
  const _VoiceChatButton({super.key, required this.onTap});
  final VoidCallback onTap;

  @override
  State<_VoiceChatButton> createState() => _VoiceChatButtonState();
}

class _VoiceChatButtonState extends State<_VoiceChatButton> {
  final _shownAt = DateTime.now();
  bool _down = false;

  /// 刚冒出来的这一小段里不接点击 —— 发送后字清空、它出现的那一刻, 手指的第二下
  /// 还在路上 (双击间隔一般 100~300ms)。
  ///
  /// 这道闸**必须在这儿**, 不能在调用方按墙钟算: 调用方算的时候拿不到"它是什么时候
  /// 出现的", 只能拿"上次发送到现在多久", 两者错开就会出现按钮形状和文本对不上
  /// (2026-10-12 用户报的那个 bug)。
  static const Duration _deadZone = Duration(milliseconds: 1200);

  @override
  Widget build(BuildContext context) {
    return Semantics(
      label: tr('语音对话'),
      button: true,
      child: Tooltip(
        message: tr('语音对话'),
        child: GestureDetector(
          onTapDown: (_) => setState(() => _down = true),
          onTapUp: (_) => setState(() => _down = false),
          onTapCancel: () => setState(() => _down = false),
          onTap: () {
            if (DateTime.now().difference(_shownAt) < _deadZone) return;
            HapticFeedback.lightImpact();
            widget.onTap();
          },
          child: AnimatedScale(
            scale: _down ? 0.90 : 1.0,
            duration: const Duration(milliseconds: 100),
            curve: Curves.easeOutCubic,
            child: Container(
              width: _kComposerControl,
              height: _kComposerControl,
              decoration: BoxDecoration(shape: BoxShape.circle, color: ClayInk.of(context).cobalt),
              child: const Icon(Icons.graphic_eq, size: 18, color: Colors.white),
            ),
          ),
        ),
      ),
    );
  }
}

class _SendButton extends StatefulWidget {
  const _SendButton({
    super.key,
    required this.enabled,
    required this.sending,
    required this.onTap,
  });

  final bool enabled;
  final bool sending;
  final VoidCallback onTap;

  @override
  State<_SendButton> createState() => _SendButtonState();
}

class _SendButtonState extends State<_SendButton> {
  bool _down = false;

  @override
  Widget build(BuildContext context) {
    final c = ClayInk.of(context);
    /* 陶土稿 v5: 发送是整屏一颗钴蓝 (纸飞机), 一直是钴蓝 —— 没内容时只是轻一点 (点了不发) */
    return GestureDetector(
      onTapDown: widget.enabled ? (_) => setState(() => _down = true) : null,
      onTapUp: widget.enabled ? (_) => setState(() => _down = false) : null,
      onTapCancel: () => setState(() => _down = false),
      onTap: widget.enabled
          ? () {
              HapticFeedback.lightImpact();
              widget.onTap();
            }
          : null,
      child: AnimatedScale(
        scale: _down ? 0.90 : 1.0,
        duration: const Duration(milliseconds: 100),
        curve: Curves.easeOutCubic,
        child: AnimatedOpacity(
          duration: const Duration(milliseconds: 140),
          opacity: widget.enabled || widget.sending ? 1 : 0.55,
          child: Container(
            width: _kComposerControl,
            height: _kComposerControl,
            /* 平的一颗钴蓝 (控件不做立体, 跟桌面发送键一样) */
            decoration: BoxDecoration(shape: BoxShape.circle, color: c.cobalt),
            child: Center(
              child: widget.sending
                  ? const SizedBox(
                      width: 14,
                      height: 14,
                      child: CircularProgressIndicator(strokeWidth: 1.8, color: Colors.white),
                    )
                  : const Padding(
                      padding: EdgeInsets.only(left: 1.5),
                      child: Icon(Icons.send_rounded, size: 17, color: Colors.white),
                    ),
            ),
          ),
        ),
      ),
    );
  }
}

/// composer 控件行的统一尺寸: [+] / 🎙 / 发送 严格等高 36px，一条水平轴平齐.
const double _kComposerControl = 36;

/// 输入框外层材质容器 (3.1 浮空单行玻璃胶囊):
/// - 零 BackdropFilter 120Hz 顺滑渲染
/// - 静态平时 (activeGlow == false): 安静通透的白玻璃 / 黑玻璃 / 浅陶胶囊, 无底光
/// - 运行中 (activeGlow == true): 底部边缘柔和折光光晕 (#05 仅运行态点亮)
class _ComposerSurface extends StatelessWidget {
  const _ComposerSurface({required this.child, this.activeGlow = false});

  final Widget child;
  final bool activeGlow;

  static const _radius = BorderRadius.all(Radius.circular(28));

  @override
  Widget build(BuildContext context) {
    final c = ClayInk.of(context);
    final Gradient bgGradient = c.dark
        ? const LinearGradient(
            begin: Alignment.topCenter,
            end: Alignment.bottomCenter,
            colors: [Color(0x88282B34), Color(0x7416171C)],
          )
        : c.frost
            ? const LinearGradient(
                begin: Alignment.topCenter,
                end: Alignment.bottomCenter,
                colors: [Color(0xE0FFFFFF), Color(0xAEFFFFFF)],
              )
            : const LinearGradient(
                begin: Alignment.topCenter,
                end: Alignment.bottomCenter,
                colors: [Color(0xFFFFFEFC), Color(0xFFF4EFE6)],
              );

    final List<BoxShadow> shadows = c.dark
        ? [
            BoxShadow(
              color: activeGlow ? const Color(0x4A3B6DFF) : const Color(0x42000000),
              blurRadius: activeGlow ? 26 : 18,
              offset: const Offset(0, 7),
            ),
          ]
        : c.frost
            ? [
                BoxShadow(
                  color: activeGlow ? const Color(0x36436BFF) : const Color(0x111E2D46),
                  blurRadius: activeGlow ? 24 : 18,
                  offset: const Offset(0, 6),
                ),
              ]
            : [
                const BoxShadow(color: Color(0xE6FFFFFF), blurRadius: 10, offset: Offset(-2, -3)),
                BoxShadow(
                  color: activeGlow ? const Color(0x302F6BFF) : const Color(0x18402D19),
                  blurRadius: 20,
                  offset: const Offset(0, 8),
                ),
              ];

    return RepaintBoundary(
      child: AnimatedContainer(
        duration: const Duration(milliseconds: 280),
        curve: Curves.easeOutCubic,
        decoration: BoxDecoration(
          borderRadius: _radius,
          gradient: bgGradient,
          border: c.frost
              ? Border.all(color: const Color(0xC8FFFFFF), width: 0.8)
              : c.dark
                  ? Border.all(color: const Color(0x1CFFFFFF), width: 0.7)
                  : null,
          boxShadow: shadows,
        ),
        child: ClipRRect(
          borderRadius: _radius,
          child: Stack(
            children: [
              /* 运行态专属底缘折光 (#05): 仅 agentBusy 时淡入, 平时 opacity=0 零干扰 */
              Positioned(
                left: 0,
                right: 0,
                bottom: 0,
                height: 22,
                child: IgnorePointer(
                  child: AnimatedOpacity(
                    duration: const Duration(milliseconds: 300),
                    opacity: activeGlow ? 1 : 0,
                    child: DecoratedBox(
                      decoration: BoxDecoration(
                        gradient: LinearGradient(
                          begin: Alignment.bottomCenter,
                          end: Alignment.topCenter,
                          colors: c.dark
                              ? const [Color(0x5A588BFF), Color(0x246F65FF), Color(0x004F74FF)]
                              : const [Color(0x4A3A70FF), Color(0x1C7C66FF), Color(0x004F74FF)],
                        ),
                      ),
                    ),
                  ),
                ),
              ),
              child,
            ],
          ),
        ),
      ),
    );
  }
}

/// `+` 弹层里的紧凑 4 合 1 无框圆形动作按钮 (拍照 / 相册 / 文件 / 电脑)
class _SheetOrbAction extends StatefulWidget {
  const _SheetOrbAction({required this.icon, required this.label, required this.onTap});

  final IconData icon;
  final String label;
  final VoidCallback onTap;

  @override
  State<_SheetOrbAction> createState() => _SheetOrbActionState();
}

class _SheetOrbActionState extends State<_SheetOrbAction> {
  bool _down = false;

  @override
  Widget build(BuildContext context) {
    final c = ClayInk.of(context);
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTapDown: (_) => setState(() => _down = true),
      onTapUp: (_) => setState(() => _down = false),
      onTapCancel: () => setState(() => _down = false),
      onTap: () {
        HapticFeedback.selectionClick();
        widget.onTap();
      },
      child: AnimatedScale(
        scale: _down ? 0.92 : 1.0,
        duration: const Duration(milliseconds: 100),
        curve: Curves.easeOutCubic,
        child: Padding(
          padding: const EdgeInsets.symmetric(vertical: 4),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Container(
                width: 46,
                height: 46,
                decoration: BoxDecoration(
                  shape: BoxShape.circle,
                  color: c.frost ? const Color(0x0D1E2D46) : c.fill,
                ),
                child: Icon(widget.icon, size: 22, color: c.ink.withValues(alpha: 0.86)),
              ),
              const SizedBox(height: 7),
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 2),
                child: FittedBox(
                  fit: BoxFit.scaleDown,
                  child: Text(
                    widget.label,
                    maxLines: 1,
                    style: TextStyle(fontSize: 12.5, color: c.ink.withValues(alpha: 0.85), fontWeight: FontWeight.w500),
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

/// 模型行要显示的模型名 —— 去掉服务商那一截.
///
/// BYOK 模型的名字有两种来源, 都带着服务商:
///   · 手机网关拼的 `deepseek-v4 · 我的中转`  (listModels 里拼的)
///   · 电脑列表给的 `m5x:deepseek-v4`        (providerId 前缀)
/// 两种都会把模型名挤没 (输入框 chip 上实拍是「m5x:deep…」)。
String modelRowName(String id, String name) {
  final dot = name.indexOf(' · ');
  if (dot > 0) return name.substring(0, dot).trim();
  final colon = name.indexOf(':');
  if (colon > 0) return name.substring(colon + 1).trim();
  final idColon = id.indexOf(':');
  if (idColon > 0 && name == id) return name.substring(idColon + 1).trim();
  return name;
}

/// 模型行右边那个服务商名 —— 取不到就返回 null (不编).
String? modelRowProvider(String id, String name) {
  final dot = name.indexOf(' · ');
  if (dot > 0) {
    final p = name.substring(dot + 3).trim();
    return p.isEmpty ? null : p;
  }
  final colon = name.indexOf(':');
  if (colon > 0) {
    final p = name.substring(0, colon).trim();
    return p.isEmpty ? null : p;
  }
  final idColon = id.indexOf(':');
  if (idColon > 0) {
    final p = id.substring(0, idColon).trim();
    return p.isEmpty ? null : p;
  }
  return null;
}

/// 模型选择 sheet — 输入框 [+] 面板和 timeline 错误卡的「换个模型」共用.
///
/// 提成顶层函数是因为错误卡在 TimelineMessageList 里, 拿不到 StageInput 的
/// State。而"模型被服务端停用"恰恰是最需要就地换模型的场景 —— 之前
/// home_stage_page 根本没给 onPickModel, 那个按钮永远不长出来。
/// 模型选择 sheet.
///
/// [imageOnly] = 图片工作台那条路 (2026-09-18 用户: 「图片工作台没有显示模型列表
/// 显示的还是文字的」)。这个 sheet 原来只有一种模式, 于是图片页点开「图像模型」
/// 列出来的全是文字模型, 选完写的也是聊天模型 —— 而出图那条路根本不读它,
/// 它自己 pickImageModel() 自动挑。点了等于没点, 但看起来是能选的。
///
/// 开了 [imageOnly] 之后: 只列出图模型 (looksLikeImageModel), 选中写
/// imageModelPrefProvider, 不碰聊天模型和会话模型。
bool _modelSheetOpening = false;

Future<void> openModelSheet(
  BuildContext context,
  WidgetRef ref, {
  bool imageOnly = false,
}) async {
  if (_modelSheetOpening) return;
  _modelSheetOpening = true;
  try {
    await _openModelSheetInner(context, ref, imageOnly: imageOnly);
  } finally {
    _modelSheetOpening = false;
  }
}

Future<void> _openModelSheetInner(
  BuildContext context,
  WidgetRef ref, {
  bool imageOnly = false,
}) async {
  final cachedGatewayModels = ref.read(availableModelsProvider).valueOrNull;
  ref.invalidate(availableModelsProvider);
  void toast(String msg) {
    if (!context.mounted) return;
    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(content: Text(msg)));
  }

  Future<bool> sessionIsPhoneLocal(String sessionId) async {
    final mirror = await ref
        .read(appDatabaseProvider)
        .sessionMirrorDao
        .findById(sessionId);
    return mirror != null && isPhoneLocalDeviceId(mirror.desktopDeviceId);
  }

  final sid = imageOnly ? null : ref.read(currentSessionProvider);
  final selectedId = ref.read(effectiveModelProvider);
  final sessionCtx = sid == null ? null : ref.read(sessionContextProvider(sid));

  /* 电脑/云端会话优先用桌面 model.list; 失败再回落手机网关列表 */
  var useDesktopList = false;
  List<({String id, String name, bool isByok, bool payg, double? relativeCost})> entries =
      [];
  final phoneLocalSession = sid != null && await sessionIsPhoneLocal(sid);
  if (!context.mounted) return;
  if (sid != null && !phoneLocalSession) {
    final ws = ref.read(wsClientProvider.notifier);
    final cachedDesk = ws.cachedAvailableModels;
    final List<ModelInfo> desk;
    if (cachedDesk.isNotEmpty) {
      desk = cachedDesk;
      unawaited(ws.fetchAvailableModels());
    } else {
      desk = await ws.fetchAvailableModels()
          .timeout(const Duration(seconds: 6), onTimeout: () => const <ModelInfo>[]);
    }
    if (!context.mounted) return;
    if (desk.isNotEmpty) {
      useDesktopList = true;
      entries = desk
          .where((m) => !kHiddenModelIds.contains(m.id))
          .where((m) => !looksLikeImageModel(m.id))
          .map(
            (m) => (
              id: m.id,
              name: m.name.isNotEmpty ? m.name : m.id,
              isByok: !m.isSubscription && !m.payAsYouGo,
              payg: m.payAsYouGo,
              relativeCost: m.relativeCost,
            ),
          )
          .toList();
    }
  }
  if (entries.isEmpty) {
    List<GatewayModel> models;
    if (cachedGatewayModels != null && cachedGatewayModels.isNotEmpty) {
      models = cachedGatewayModels;
    } else {
      try {
        models = await ref
            .read(availableModelsProvider.future)
            .timeout(const Duration(seconds: 18));
      } catch (_) {
        models =
            ref.read(availableModelsProvider).valueOrNull ??
            const <GatewayModel>[];
      }
    }
    if (!context.mounted) return;
    entries = (imageOnly ? models : selectableModels(models))
        .map(
          (m) => (
            id: m.id,
            name: m.name,
            isByok: m.isByok,
            payg: m.payAsYouGo,
            relativeCost: m.relativeCost,
          ),
        )
        .toList();
  }

  if (imageOnly) {
    entries = entries.where((m) => !m.payg && looksLikeImageModel(m.id)).toList();
  }

  /* 在确定 useDesktopList 之后再算 currentId：桌面会话模型带服务商前缀 (如 deepseek:xxx / myproxy:xxx)，
   * 不能拿手机网关列表做 liveModelId 校验，否则会被误判下架导致 Level 1 紧凑页和勾选丢失 */
  final currentId = imageOnly
      ? ref.read(imageModelPrefProvider)
      : (sessionCtx != null && sessionCtx.modelId.isNotEmpty)
          ? (useDesktopList
              ? sessionCtx.modelId
              : liveModelId(
                  sessionCtx.modelId,
                  cachedGatewayModels ?? const <GatewayModel>[],
                  selectedId,
                ))
          : selectedId;

  /* 还没会话: 对话 = 手机; 工作下选了本机或自动且当前无桌面连接也走手机 */
  final wsConn = ref.read(wsClientProvider).connection;
  final homeMode = ref.read(homeModeProvider);
  final runPref = ref.read(runTargetPrefProvider);
  final phoneContext = !imageOnly &&
      (sid != null
          ? phoneLocalSession
          : (homeMode == HomeMode.chat ||
              runPref == RunTargetPref.phone ||
              (homeMode == HomeMode.work &&
                  runPref == RunTargetPref.auto &&
                  wsConn != WsConnectionState.connected)));
  /* 直接读 modelStoreProvider 缓存状态，避免每次弹层前串行做 20+ 次磁盘 stat 导致 150~400ms 卡顿；
   * 仅首次缓存为空时并发 refreshAll */
  final installedLocal = <LocalLlm>[];
  if (!imageOnly && kLocalLlmSupported) {
    final storeState = ref.read(modelStoreProvider);
    final store = ref.read(modelStoreProvider.notifier);
    if (storeState.isEmpty) {
      final results = await Future.wait([for (final m in kLocalLlms) store.isInstalled(m.pack)]);
      if (!context.mounted) return;
      for (var i = 0; i < kLocalLlms.length; i++) {
        if (results[i]) installedLocal.add(kLocalLlms[i]);
      }
    } else {
      for (final m in kLocalLlms) {
        if (storeState[m.pack.key]?.installed == true) installedLocal.add(m);
      }
      unawaited(Future.wait([for (final m in kLocalLlms) store.isInstalled(m.pack)]));
    }
  }

  final thinkId = currentId ?? '';
  if (!context.mounted) return;
  final picked = await showClaySheet<String>(
    context,
    maxHeightFactor: 0.82,
    builder: (ctx) => ModelSheetBody(
      entries: entries,
      installedLocal: installedLocal,
      currentId: currentId,
      phoneContext: phoneContext,
      useDesktopList: useDesktopList,
      imageOnly: imageOnly,
      fetchError: ref.read(modelFetchErrorProvider),
      hasAccounts: ref.read(editionProvider).hasAccounts,
      thinkId: thinkId,
      showThinking: phoneContext && localLlmForModelId(thinkId) == null,
      thinkToggleable: canToggleThinking(thinkId),
      rowName: modelRowName,
      rowProvider: modelRowProvider,
      onRetry: () {
        ref.invalidate(availableModelsProvider);
        Navigator.pop(ctx);
      },
    ),
  );

  if (!context.mounted || picked == null) return;
  const addKeySentinel = ModelSheetBody.addKeySentinel;
  const loginSentinel = ModelSheetBody.loginSentinel;
  const localModelsSentinel = ModelSheetBody.localModelsSentinel;
  if (picked == ModelSheetBody.manageSentinel) {
    GoRouter.of(context).push('/settings/models');
    return;
  }
  if (picked == addKeySentinel) {
    GoRouter.of(context).push('/settings/providers');
    return;
  }
  if (picked == loginSentinel) {
    GoRouter.of(context).push('/login');
    return;
  }
  if (picked == localModelsSentinel) {
    GoRouter.of(context).push('/settings/models/local');
    return;
  }
  if (imageOnly) {
    ref.read(imageModelPrefProvider.notifier).set(picked);
    toast(tr('已切换图像模型'));
    return;
  }
  /* 全局默认 — 影响之后新建会话；对话模式下同步刷新 chatModelProvider，保证「本机模型」页「对话在用」徽章一致 */
  ref.read(selectedModelProvider.notifier).set(picked);
  if (ref.read(homeModeProvider) == HomeMode.chat) {
    ref.invalidate(chatModelProvider);
  }
  /* 当前会话 — 手机本地 / 电脑会话分别改 session model */
  if (sid != null) {
    final phoneLocal = await sessionIsPhoneLocal(sid);
    if (!context.mounted) return;
    var ok = false;
    if (phoneLocal) {
      ok = await ref.read(phoneLocalAgentProvider).updateModel(sid, picked);
    } else {
      ok = await ref
          .read(wsClientProvider.notifier)
          .updateSessionModel(sid, picked);
    }
    if (!context.mounted) return;
    if (ok) {
      unawaited(ref.read(sessionContextProvider(sid).notifier).refresh());
    } else {
      toast(phoneLocal ? tr('切换失败') : tr('已记为默认; 当前会话切换失败, 请确认已连接电脑'));
    }
  }
}

/// 独立订阅当前会话上下文占用环 —— token 每次更新只重绘这 36px，不触发整块 StageInput 重建
class _ContextRingSlot extends ConsumerWidget {
  const _ContextRingSlot({required this.sessionId, required this.size});

  final String sessionId;
  final double size;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final ctx = ref.watch(sessionContextProvider(sessionId));
    return ContextRing(usage: ContextUsage.from(ctx), size: size);
  }
}

// ────────────────────────────────────────────────────────────────
//  Stop (agent 在跑时替换 send)
// ────────────────────────────────────────────────────────────────
class _StopButton extends StatelessWidget {
  const _StopButton({super.key, required this.onTap});
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final c = ClayInk.of(context);
    return Tooltip(
      message: tr('停止'),
      child: Material(
        color: Colors.transparent,
        child: InkWell(
          customBorder: const CircleBorder(),
          onTap: onTap,
          child: Container(
            width: _kComposerControl,
            height: _kComposerControl,
            decoration: BoxDecoration(shape: BoxShape.circle, color: c.primary),
            child: Icon(Icons.stop_rounded, size: 18, color: c.onPrimary),
          ),
        ),
      ),
    );
  }
}

