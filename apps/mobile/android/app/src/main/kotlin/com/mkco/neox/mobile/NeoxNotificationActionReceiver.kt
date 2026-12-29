package com.mkco.neox.mobile

import android.app.AlarmManager
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import android.util.Log
import org.json.JSONObject

/**
 * 通知栏一步快捷操作广播接收器 (4.3.3):
 *   - ACTION_SNOOZE_30M: 取消当前提醒/简报通知，安排 30 分钟后再次提醒（无需打开 App）
 *   - ACTION_FIRE_SNOOZED: 30 分钟后由 AlarmManager 唤醒，重新展示对应卡片
 *   - ACTION_APPROVE / ACTION_REJECT: 取消当前审批通知，将决定存入待发队列并通知 Dart 立即回传桌面
 */
class NeoxNotificationActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val action = intent.action ?: return
        val nm = context.getSystemService(NotificationManager::class.java)
        val notifId = intent.getIntExtra(EXTRA_NOTIF_ID, -1)

        when (action) {
            ACTION_SNOOZE_30M -> {
                if (notifId >= 0) nm.cancel(notifId)
                val title = intent.getStringExtra(EXTRA_TITLE).orEmpty().ifBlank { "提醒" }
                val body = intent.getStringExtra(EXTRA_BODY).orEmpty()
                val rawData = intent.getStringExtra(EXTRA_DATA_JSON)
                val fireIntent = Intent(context, NeoxNotificationActionReceiver::class.java)
                    .setAction(ACTION_FIRE_SNOOZED)
                    .putExtra(EXTRA_TITLE, title)
                    .putExtra(EXTRA_BODY, body)
                    .putExtra(EXTRA_DATA_JSON, rawData)
                val reqCode = ((System.currentTimeMillis() / 1000L) % 100000L).toInt() + 20000
                val pi = PendingIntent.getBroadcast(
                    context,
                    reqCode,
                    fireIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
                )
                val am = context.getSystemService(AlarmManager::class.java)
                val triggerAt = System.currentTimeMillis() + 30L * 60L * 1000L
                try {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                        am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, pi)
                    } else {
                        am.set(AlarmManager.RTC_WAKEUP, triggerAt, pi)
                    }
                    Log.i(TAG, "snoozed 30m: $title")
                } catch (e: Throwable) {
                    Log.w(TAG, "snooze alarm failed: ${e.message}")
                }
            }

            ACTION_FIRE_SNOOZED -> {
                val title = intent.getStringExtra(EXTRA_TITLE).orEmpty().ifBlank { "提醒" }
                val body = intent.getStringExtra(EXTRA_BODY).orEmpty()
                val dataMap = mutableMapOf<String, String>()
                val rawData = intent.getStringExtra(EXTRA_DATA_JSON)
                if (!rawData.isNullOrBlank()) {
                    try {
                        val obj = JSONObject(rawData)
                        val keys = obj.keys()
                        while (keys.hasNext()) {
                            val k = keys.next()
                            dataMap[k] = obj.optString(k, "")
                        }
                    } catch (_: Throwable) {
                    }
                }
                if (!dataMap.containsKey("neox_action")) {
                    dataMap["neox_action"] = "pilot_reminder"
                }
                NeoxPushService.showAlertExternal(
                    ctx = context,
                    title = title,
                    body = body,
                    data = dataMap,
                    bypassQuiet = true,
                )
            }

            ACTION_APPROVE, ACTION_REJECT -> {
                if (notifId >= 0) nm.cancel(notifId)
                val sessionId = intent.getStringExtra(EXTRA_SESSION_ID).orEmpty()
                val requestId = intent.getStringExtra(EXTRA_REQUEST_ID).orEmpty()
                if (sessionId.isEmpty()) return
                val approved = action == ACTION_APPROVE
                NeoxPushService.enqueueApprovalAction(
                    ctx = context,
                    sessionId = sessionId,
                    requestId = requestId,
                    approved = approved,
                )
                /* 如果 App 未在后台存活（bridge 为空），顺手拉起主界面完成连电脑与回传 */
                if (NeoxPushService.bridge == null) {
                    val item = JSONObject()
                        .put("title", if (approved) "已允许" else "已拒绝")
                        .put("body", "")
                        .put(
                            "data",
                            JSONObject()
                                .put("session_id", sessionId)
                                .put("request_id", requestId)
                                .put("neox_action", "agent_approval"),
                        )
                        .toString()
                    val launch = Intent(context, MainActivity::class.java)
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                        .putExtra(NeoxPushService.EXTRA_OPEN, "session")
                        .putExtra(NeoxPushService.EXTRA_OPEN_ITEM, item)
                    try {
                        context.startActivity(launch)
                    } catch (e: Throwable) {
                        Log.w(TAG, "launch for approval failed: ${e.message}")
                    }
                }
            }
        }
    }

    companion object {
        const val TAG = "NeoxNotifAction"
        const val ACTION_SNOOZE_30M = "com.mevrel.mobile.action.SNOOZE_30M"
        const val ACTION_FIRE_SNOOZED = "com.mevrel.mobile.action.FIRE_SNOOZED"
        const val ACTION_APPROVE = "com.mevrel.mobile.action.APPROVE"
        const val ACTION_REJECT = "com.mevrel.mobile.action.REJECT"
        const val EXTRA_NOTIF_ID = "notif_id"
        const val EXTRA_TITLE = "title"
        const val EXTRA_BODY = "body"
        const val EXTRA_DATA_JSON = "data_json"
        const val EXTRA_SESSION_ID = "session_id"
        const val EXTRA_REQUEST_ID = "request_id"
    }
}
