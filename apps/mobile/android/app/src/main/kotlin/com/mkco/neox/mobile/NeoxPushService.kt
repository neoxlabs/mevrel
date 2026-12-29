package com.mkco.neox.mobile

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.util.Log
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import io.flutter.plugin.common.BinaryMessenger
import io.flutter.plugin.common.MethodChannel
import org.json.JSONArray
import org.json.JSONObject
import java.util.Calendar
import java.util.concurrent.atomic.AtomicInteger

/**
 * FCM 推送 (2026-10-02, 4.3.3 升级) —— App 被系统杀了 / 锁屏几小时后叫醒这台手机。
 *
 * 4.3.3 升级要点：
 *   1. 全量使用单色轮廓图标 R.drawable.neox_mark_white（修复状态栏白方块）；
 *   2. 直读 FlutterSharedPreferences 中的 NotifyPrefs 开关与 22:30–07:30 安静时段；
 *   3. 按语义拆 4 条推送通道（紧急审批 / 任务状态 / Pilot 提醒 / 系统静默折叠），
 *      路由分配等运维消息默认静默收进消息页，不再反复亮屏轰炸；
 *   4. 透传 session_id / desktop_id / request_id / neox_action，点 Agent 通知直达对应会话；
 *   5. 简报自动按分号转 InboxStyle，审批卡带「允许 / 拒绝」，提醒卡带「30 分钟后」。
 */
class NeoxPushService : FirebaseMessagingService() {
    override fun onMessageReceived(message: RemoteMessage) {
        val d = message.data
        val title = d["title"].orEmpty()
        val body = d["body"].orEmpty()
        Log.i(TAG, "push ${d["neox_kind"]} action=${d["neox_action"]} sent_at=${d["sent_at"]}")
        /* 收到的每条都记进消息页 (wake 静默除外) */
        if (d["neox_kind"] == "alert" || d["neox_kind"] == "call") {
            recordInbox(applicationContext, d["neox_kind"].orEmpty(), title.ifBlank { "Mevrel" }, body, d)
        }
        when (d["neox_kind"]) {
            "call" -> {
                if (!readFlutterBool(applicationContext, "notify_allow_call", true)) return
                val callId = d["call_id"].orEmpty()
                if (callId.isEmpty()) return
                val ring = d["ring_seconds"]?.toIntOrNull() ?: 25
                val sentAt = d["sent_at"]?.toLongOrNull() ?: System.currentTimeMillis()
                val left = ring - ((System.currentTimeMillis() - sentAt) / 1000).toInt()
                if (left < 3) return
                if (d["pilot_id"].isNullOrEmpty()) {
                    PilotCallBridge.rememberDesktop(applicationContext, callId, d["desktop_id"].orEmpty())
                } else {
                    PilotCallBridge.rememberCloud(applicationContext, callId, JSONObject(d as Map<*, *>).toString())
                }
                PilotCallBridge.showIncoming(applicationContext, callId, title.ifBlank { "Pilot" }, body, left)
                PilotCallBridge.instance?.let { b -> Handler(Looper.getMainLooper()).post { b.deliver(callId, "open") } }
            }
            "alert" -> showAlertInternal(
                ctx = applicationContext,
                title = title.ifBlank { "Mevrel" },
                body = body,
                data = d,
                bypassQuiet = false,
            )
            "wake" -> if (d["neox_action"] == "call_end") PilotCallBridge.cancelIf(applicationContext, d["call_id"].orEmpty())
            else -> {}
        }
    }

    override fun onNewToken(token: String) {
        getSharedPreferences(PREFS, MODE_PRIVATE).edit().putString(KEY_TOKEN, token).apply()
        val b = bridge ?: return
        Handler(Looper.getMainLooper()).post { b.channel.invokeMethod("onToken", token) }
    }

    /** Dart 侧: getToken / drainInbox / drainPendingActions / openNotificationSettings */
    class Bridge(private val ctx: Context, messenger: BinaryMessenger) {
        val channel = MethodChannel(messenger, CHANNEL)

        init {
            bridge = this
            channel.setMethodCallHandler { call, result ->
                when (call.method) {
                    "getToken" -> {
                        if (FirebaseApp.getApps(ctx).isEmpty()) { result.success(null); return@setMethodCallHandler }
                        FirebaseMessaging.getInstance().token
                            .addOnSuccessListener { t ->
                                ctx.getSharedPreferences(PREFS, MODE_PRIVATE).edit().putString(KEY_TOKEN, t).apply()
                                result.success(t)
                            }
                            .addOnFailureListener { e ->
                                Log.w(TAG, "getToken failed: ${e.message}")
                                result.success(ctx.getSharedPreferences(PREFS, MODE_PRIVATE).getString(KEY_TOKEN, null))
                            }
                    }
                    "drainInbox" -> {
                        val prefs = ctx.getSharedPreferences(PREFS, MODE_PRIVATE)
                        val out = JSONObject()
                            .put("items", JSONArray(prefs.getString(KEY_INBOX, "[]")))
                            .put("open", prefs.getBoolean(KEY_OPEN_INBOX, false))
                            .put("target", prefs.getString(KEY_OPEN_TARGET, "inbox"))
                            .put(
                                "item",
                                prefs.getString(KEY_OPEN_ITEM, null)?.let {
                                    try { JSONObject(it) } catch (_: Exception) { null }
                                },
                            )
                            .put("actions", JSONArray(prefs.getString(KEY_PENDING_ACTIONS, "[]")))
                        prefs.edit()
                            .remove(KEY_INBOX)
                            .remove(KEY_OPEN_INBOX)
                            .remove(KEY_OPEN_TARGET)
                            .remove(KEY_OPEN_ITEM)
                            .remove(KEY_PENDING_ACTIONS)
                            .apply()
                        result.success(out.toString())
                    }
                    "openNotificationSettings" -> {
                        val channelId = call.argument<String>("channelId")
                        try {
                            val intent = if (Build.VERSION.SDK_INT >= 26 && !channelId.isNullOrBlank()) {
                                Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS)
                                    .putExtra(Settings.EXTRA_APP_PACKAGE, ctx.packageName)
                                    .putExtra(Settings.EXTRA_CHANNEL_ID, channelId)
                            } else {
                                Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                                    .putExtra(Settings.EXTRA_APP_PACKAGE, ctx.packageName)
                            }.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                            ctx.startActivity(intent)
                            result.success(true)
                        } catch (e: Throwable) {
                            Log.w(TAG, "openNotificationSettings failed: ${e.message}")
                            result.success(false)
                        }
                    }
                    else -> result.notImplemented()
                }
            }
        }

        fun poke() {
            Handler(Looper.getMainLooper()).post { channel.invokeMethod("onInbox", null) }
        }

        fun dispose() {
            if (bridge === this) bridge = null
        }
    }

    companion object {
        private val notifSeq = AtomicInteger(5100)
        private val OPS_TITLE_RE = Regex("(路由分配|路由调整|自动调整|策略调整|模型路由|quota|routing|rate.?limit)", RegexOption.IGNORE_CASE)

        private enum class PushCategory { OPS, WAITING, DONE, PILOT }

        private fun classify(title: String, data: Map<String, String>): PushCategory {
            val cat = data["neox_category"].orEmpty().lowercase()
            val action = data["neox_action"].orEmpty().lowercase()
            if (cat == "ops" || action.startsWith("ops_") || OPS_TITLE_RE.containsMatchIn(title)) {
                return PushCategory.OPS
            }
            if (cat == "approval" || cat == "ask" || action == "agent_approval" || action == "agent_ask") {
                return PushCategory.WAITING
            }
            if (cat == "done" || cat == "error" || action == "agent_done" || action == "agent_error") {
                return PushCategory.DONE
            }
            return PushCategory.PILOT
        }

        private fun readFlutterBool(ctx: Context, key: String, fallback: Boolean): Boolean {
            return try {
                val p = ctx.getSharedPreferences("FlutterSharedPreferences", Context.MODE_PRIVATE)
                if (p.contains("flutter.$key")) p.getBoolean("flutter.$key", fallback) else fallback
            } catch (_: Throwable) {
                fallback
            }
        }

        /** 与 notify_prefs.dart 同一口径：22:30 – 07:30 */
        private fun inQuietHoursNow(): Boolean {
            val cal = Calendar.getInstance()
            val minutes = cal.get(Calendar.HOUR_OF_DAY) * 60 + cal.get(Calendar.MINUTE)
            return minutes >= (22 * 60 + 30) || minutes < (7 * 60 + 30)
        }

        private fun ensureChannels(nm: NotificationManager) {
            if (Build.VERSION.SDK_INT < 26) return
            if (nm.getNotificationChannel(URGENT_CHANNEL) == null) {
                nm.createNotificationChannel(
                    NotificationChannel(URGENT_CHANNEL, "等你确认", NotificationManager.IMPORTANCE_HIGH).apply {
                        description = "Agent 工具审批与追问请求"
                        lockscreenVisibility = Notification.VISIBILITY_PUBLIC
                    },
                )
            }
            if (nm.getNotificationChannel(TASK_DONE_CHANNEL) == null) {
                nm.createNotificationChannel(
                    NotificationChannel(TASK_DONE_CHANNEL, "任务状态", NotificationManager.IMPORTANCE_DEFAULT).apply {
                        description = "任务完成或中断提醒"
                    },
                )
            }
            if (nm.getNotificationChannel(ALERT_CHANNEL) == null) {
                nm.createNotificationChannel(
                    NotificationChannel(ALERT_CHANNEL, "Pilot 找你", NotificationManager.IMPORTANCE_HIGH).apply {
                        description = "电脑或云端上的 Pilot 简报与提醒"
                        lockscreenVisibility = Notification.VISIBILITY_PUBLIC
                    },
                )
            }
            if (nm.getNotificationChannel(SYSTEM_QUIET_CHANNEL) == null) {
                nm.createNotificationChannel(
                    NotificationChannel(SYSTEM_QUIET_CHANNEL, "系统动态", NotificationManager.IMPORTANCE_MIN).apply {
                        description = "路由分配等后台系统调整（静默折叠）"
                        setShowBadge(false)
                    },
                )
            }
        }

        fun showAlertExternal(
            ctx: Context,
            title: String,
            body: String,
            data: Map<String, String>,
            bypassQuiet: Boolean = false,
        ) {
            showAlertInternal(ctx, title, body, data, bypassQuiet)
        }

        private fun showAlertInternal(
            ctx: Context,
            title: String,
            body: String,
            data: Map<String, String>,
            bypassQuiet: Boolean,
        ) {
            val category = classify(title, data)
            val quietEnabled = readFlutterBool(ctx, "notify_quiet", true)
            if (!bypassQuiet) {
                if (category == PushCategory.OPS) {
                    /* 系统运维通知默认静默仅入消息页；用户主动打开 notify_ops 时也只发 IMPORTANCE_MIN 单条折叠 */
                    if (!readFlutterBool(ctx, "notify_ops", false)) return
                } else {
                    val prefKey = when (category) {
                        PushCategory.WAITING -> "notify_waiting"
                        PushCategory.DONE -> "notify_done"
                        PushCategory.PILOT -> "notify_pilot"
                        PushCategory.OPS -> "notify_ops"
                    }
                    if (!readFlutterBool(ctx, prefKey, true)) return
                    if (quietEnabled && inQuietHoursNow()) return
                }
            }

            val nm = ctx.getSystemService(NotificationManager::class.java)
            ensureChannels(nm)

            val sessionId = data["session_id"].orEmpty().trim()
            val action = data["neox_action"].orEmpty().trim()
            val openTarget = when {
                sessionId.isNotEmpty() -> "session"
                action.startsWith("pilot_") || category == PushCategory.PILOT -> "pilot_today"
                else -> "inbox"
            }

            val channelId = when (category) {
                PushCategory.WAITING -> URGENT_CHANNEL
                PushCategory.DONE -> TASK_DONE_CHANNEL
                PushCategory.PILOT -> ALERT_CHANNEL
                PushCategory.OPS -> SYSTEM_QUIET_CHANNEL
            }

            /* 运维类统一覆盖到同一 notifId 并累计当日次数，绝不刷屏 */
            val notifId: Int
            val displayTitle: String
            if (category == PushCategory.OPS) {
                notifId = OPS_NOTIF_ID
                val count = bumpTodayOpsCount(ctx, title)
                displayTitle = if (count > 1) "$title · 今天 ×$count" else title
            } else if (sessionId.isNotEmpty() && category == PushCategory.WAITING) {
                notifId = 6000 + (sessionId.hashCode() and 0x0FFF)
                displayTitle = title
            } else {
                notifId = notifSeq.incrementAndGet()
                displayTitle = title
            }

            val item = JSONObject()
                .put("title", title)
                .put("body", body)
                .put("data", JSONObject(data as Map<*, *>))
                .toString()

            val pi = PendingIntent.getActivity(
                ctx,
                notifId,
                Intent(ctx, MainActivity::class.java)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                    .putExtra(EXTRA_OPEN, openTarget)
                    .putExtra(EXTRA_OPEN_ITEM, item),
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )

            val builder = Notification.Builder(ctx, channelId)
                .setSmallIcon(R.drawable.neox_mark_white)
                .setContentTitle(displayTitle)
                .setContentText(body)
                .setAutoCancel(true)
                .setContentIntent(pi)

            /* 分号分隔的简报拆成 InboxStyle 逐条展示，其余走 BigTextStyle */
            val bullets = splitBriefBullets(body)
            if (bullets.size >= 2) {
                val style = Notification.InboxStyle().setBigContentTitle(displayTitle)
                bullets.take(5).forEach { style.addLine(it) }
                builder.setStyle(style)
            } else if (body.isNotBlank()) {
                builder.setStyle(Notification.BigTextStyle().bigText(body))
            }

            if (category != PushCategory.OPS) {
                builder.setGroup(NOTIF_GROUP)
            }

            /* 审批卡：仅当携带 session_id + request_id 时直接挂「允许 / 拒绝」 */
            val requestId = data["request_id"].orEmpty().trim()
            if (category == PushCategory.WAITING && action == "agent_approval" && sessionId.isNotEmpty() && requestId.isNotEmpty()) {
                val approvePi = PendingIntent.getBroadcast(
                    ctx,
                    notifId * 2 + 1,
                    Intent(ctx, NeoxNotificationActionReceiver::class.java)
                        .setAction(NeoxNotificationActionReceiver.ACTION_APPROVE)
                        .putExtra(NeoxNotificationActionReceiver.EXTRA_NOTIF_ID, notifId)
                        .putExtra(NeoxNotificationActionReceiver.EXTRA_SESSION_ID, sessionId)
                        .putExtra(NeoxNotificationActionReceiver.EXTRA_REQUEST_ID, requestId),
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
                )
                val rejectPi = PendingIntent.getBroadcast(
                    ctx,
                    notifId * 2 + 2,
                    Intent(ctx, NeoxNotificationActionReceiver::class.java)
                        .setAction(NeoxNotificationActionReceiver.ACTION_REJECT)
                        .putExtra(NeoxNotificationActionReceiver.EXTRA_NOTIF_ID, notifId)
                        .putExtra(NeoxNotificationActionReceiver.EXTRA_SESSION_ID, sessionId)
                        .putExtra(NeoxNotificationActionReceiver.EXTRA_REQUEST_ID, requestId),
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
                )
                builder.addAction(Notification.Action.Builder(null, "允许", approvePi).build())
                builder.addAction(Notification.Action.Builder(null, "拒绝", rejectPi).build())
            } else if (category == PushCategory.PILOT) {
                val snoozePi = PendingIntent.getBroadcast(
                    ctx,
                    notifId * 2 + 3,
                    Intent(ctx, NeoxNotificationActionReceiver::class.java)
                        .setAction(NeoxNotificationActionReceiver.ACTION_SNOOZE_30M)
                        .putExtra(NeoxNotificationActionReceiver.EXTRA_NOTIF_ID, notifId)
                        .putExtra(NeoxNotificationActionReceiver.EXTRA_TITLE, title)
                        .putExtra(NeoxNotificationActionReceiver.EXTRA_BODY, body)
                        .putExtra(NeoxNotificationActionReceiver.EXTRA_DATA_JSON, JSONObject(data as Map<*, *>).toString()),
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
                )
                builder.addAction(Notification.Action.Builder(null, "30 分钟后", snoozePi).build())
            }

            nm.notify(notifId, builder.build())
        }

        private fun splitBriefBullets(body: String): List<String> {
            if (!body.contains(';') && !body.contains('；')) return emptyList()
            return body.split(Regex("[;；]+")).map { it.trim() }.filter { it.isNotEmpty() }
        }

        private fun bumpTodayOpsCount(ctx: Context, title: String): Int {
            val prefs = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            val cal = Calendar.getInstance()
            val dayKey = "${cal.get(Calendar.YEAR)}-${cal.get(Calendar.DAY_OF_YEAR)}|$title"
            val prevKey = prefs.getString(KEY_OPS_DAY_KEY, null)
            val next = if (prevKey == dayKey) prefs.getInt(KEY_OPS_DAY_COUNT, 0) + 1 else 1
            prefs.edit().putString(KEY_OPS_DAY_KEY, dayKey).putInt(KEY_OPS_DAY_COUNT, next).apply()
            return next
        }

        /** 推送记一条到待取队列 (最多攒 200 条), App 开着就叫它来取 */
        fun recordInbox(ctx: Context, kind: String, title: String, body: String, data: Map<String, String>) {
            val prefs = ctx.getSharedPreferences(PREFS, MODE_PRIVATE)
            val arr = try { JSONArray(prefs.getString(KEY_INBOX, "[]")) } catch (_: Exception) { JSONArray() }
            arr.put(
                JSONObject()
                    .put("kind", kind)
                    .put("title", title)
                    .put("body", body)
                    .put("ts", System.currentTimeMillis())
                    .put("data", JSONObject(data as Map<*, *>)),
            )
            while (arr.length() > 200) arr.remove(0)
            prefs.edit().putString(KEY_INBOX, arr.toString()).apply()
            bridge?.poke()
        }

        /** 通知栏点击审批「允许/拒绝」后入队并唤醒 Dart 侧发出 control:approve / control:reject */
        fun enqueueApprovalAction(ctx: Context, sessionId: String, requestId: String, approved: Boolean) {
            val prefs = ctx.getSharedPreferences(PREFS, MODE_PRIVATE)
            val arr = try { JSONArray(prefs.getString(KEY_PENDING_ACTIONS, "[]")) } catch (_: Exception) { JSONArray() }
            arr.put(
                JSONObject()
                    .put("kind", if (approved) "approve" else "reject")
                    .put("session_id", sessionId)
                    .put("request_id", requestId)
                    .put("ts", System.currentTimeMillis()),
            )
            prefs.edit().putString(KEY_PENDING_ACTIONS, arr.toString()).apply()
            bridge?.poke()
        }

        /** 点了推送通知进 App: [target] = session / pilot_today / inbox */
        fun requestOpenInbox(ctx: Context, target: String = "inbox", item: String? = null) {
            ctx.getSharedPreferences(PREFS, MODE_PRIVATE)
                .edit()
                .putBoolean(KEY_OPEN_INBOX, true)
                .putString(KEY_OPEN_TARGET, target)
                .putString(KEY_OPEN_ITEM, item)
                .apply()
            bridge?.poke()
        }

        const val EXTRA_OPEN = "neox_open"
        const val EXTRA_OPEN_ITEM = "neox_open_item"
        const val KEY_OPEN_ITEM = "open_item"
        const val KEY_INBOX = "inbox_queue"
        const val KEY_PENDING_ACTIONS = "pending_actions"
        const val KEY_OPEN_INBOX = "open_inbox"
        const val KEY_OPEN_TARGET = "open_target"
        const val KEY_OPS_DAY_KEY = "ops_day_key"
        const val KEY_OPS_DAY_COUNT = "ops_day_count"
        const val OPS_NOTIF_ID = 5901
        const val NOTIF_GROUP = "neox_alerts"
        const val TAG = "NeoxPush"
        const val CHANNEL = "neox.push"
        const val URGENT_CHANNEL = "neox_urgent"
        const val TASK_DONE_CHANNEL = "neox_task_done"
        const val ALERT_CHANNEL = "pilot_push_alerts"
        const val SYSTEM_QUIET_CHANNEL = "neox_system_quiet"
        const val PREFS = "neox_push"
        const val KEY_TOKEN = "fcm_token"
        var bridge: Bridge? = null
    }
}
