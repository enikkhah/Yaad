import fs from 'fs';
import path from 'path';

const pluginRoot = path.resolve(
  process.cwd(),
  'node_modules/@capacitor/local-notifications'
);

const pluginDir = path.join(
  pluginRoot,
  'android/src/main/kotlin/com/capacitorjs/plugins/localnotifications'
);

if (!fs.existsSync(pluginDir)) {
  console.log('[patch-capacitor-notifications] Plugin directory not found, skipping patch.');
  process.exit(0);
}

// Read and log plugin version for diagnostics
let pluginVersion = 'unknown';
try {
  const pkgJsonPath = path.join(pluginRoot, 'package.json');
  if (fs.existsSync(pkgJsonPath)) {
    const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
    pluginVersion = pkg.version || 'unknown';
  }
} catch {
  // ignore
}

const requiredFiles = [
  'NotificationAction.kt',
  'NotificationStorage.kt',
  'LocalNotificationManager.kt',
  'TimedNotificationPublisher.kt',
  'NotificationChannelManager.kt',
  'NotificationDismissReceiver.kt',
  'LocalNotificationRestoreReceiver.kt',
  'LocalNotificationsPlugin.kt',
];

for (const file of requiredFiles) {
  const fullPath = path.join(pluginDir, file);
  if (!fs.existsSync(fullPath)) {
    console.error(
      `[patch-capacitor-notifications] ERROR: Missing expected file "${file}" in @capacitor/local-notifications@${pluginVersion} (${fullPath}).`
    );
    process.exit(1);
  }
}

/**
 * Safely applies a patch to a file's content or verifies that the patch is already applied (idempotent).
 * Supports upgrading from an earlier patch revision via optional legacyAnchors.
 * Exits with code 1 if neither the original anchor nor the patched marker is found.
 */
function applyPatchOrVerify(content, fileName, stepName, origAnchor, replacement, patchedMarker, legacyAnchors = []) {
  if (content.includes(patchedMarker)) {
    return content;
  }
  for (const legacyAnchor of legacyAnchors) {
    if (content.includes(legacyAnchor)) {
      return content.replace(legacyAnchor, replacement);
    }
  }
  if (content.includes(origAnchor)) {
    return content.replace(origAnchor, replacement);
  }
  console.error(
    `[patch-capacitor-notifications] ERROR in ${fileName} (${stepName}): Expected code anchor not found in @capacitor/local-notifications@${pluginVersion}.`
  );
  process.exit(1);
}

// 1. Patch NotificationAction.kt to support foreground boolean property (default false for background action buttons)
const notificationActionContent = `package com.capacitorjs.plugins.localnotifications

import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Logger
import org.json.JSONObject

/**
 * Action types that will be registered for the notifications.
 */
class NotificationAction {

    var id: String? = null
    var title: String? = null
    private var input: Boolean? = null
    private var foreground: Boolean? = null

    constructor()

    constructor(id: String?, title: String?, input: Boolean?, foreground: Boolean? = false) {
        this.id = id
        this.title = title
        this.input = input
        this.foreground = foreground
    }

    fun isInput(): Boolean = input == true

    fun setInput(input: Boolean?) {
        this.input = input
    }

    fun isForeground(): Boolean = foreground == true

    fun setForeground(foreground: Boolean?) {
        this.foreground = foreground
    }

    companion object {
        fun buildTypes(types: JSArray): Map<String, Array<NotificationAction>>? {
            val actionTypeMap = HashMap<String, Array<NotificationAction>>()
            try {
                val objects = types.toList<JSONObject>()
                for (obj in objects) {
                    val jsObject = JSObject.fromJSONObject(obj)
                    val actionGroupId = jsObject.getString("id") ?: return null
                    val actions = jsObject.getJSONArray("actions")
                    if (actions != null) {
                        val typesArray = Array(actions.length()) { i ->
                            val action = JSObject.fromJSONObject(actions.getJSONObject(i))
                            val fg = if (action.has("foreground")) action.getBoolean("foreground", false) ?: false else false
                            NotificationAction(
                                action.getString("id"),
                                action.getString("title"),
                                action.getBool("input"),
                                fg
                            )
                        }
                        actionTypeMap[actionGroupId] = typesArray
                    }
                }
            } catch (e: Exception) {
                Logger.error(Logger.tags("LN"), "Error when building action types", e)
            }
            return actionTypeMap
        }
    }
}
`;

// 2. Patch NotificationStorage.kt to persist foreground flag for action buttons
const notificationStoragePath = path.join(pluginDir, 'NotificationStorage.kt');
let notificationStorageContent = fs.readFileSync(notificationStoragePath, 'utf8');

notificationStorageContent = applyPatchOrVerify(
  notificationStorageContent,
  'NotificationStorage.kt',
  'persist foreground$i',
  `editor.putBoolean("input$i", notificationActions[i].isInput())`,
  `editor.putBoolean("input$i", notificationActions[i].isInput())\n                editor.putBoolean("foreground$i", notificationActions[i].isForeground())`,
  `editor.putBoolean("foreground$i", notificationActions[i].isForeground())`
);

notificationStorageContent = applyPatchOrVerify(
  notificationStorageContent,
  'NotificationStorage.kt',
  'read foreground$i',
  `val input = storage.getBoolean("input$i", false)\n            NotificationAction(id, title, input)`,
  `val input = storage.getBoolean("input$i", false)\n            val foreground = storage.getBoolean("foreground$i", false)\n            NotificationAction(id, title, input, foreground)`,
  `val foreground = storage.getBoolean("foreground$i", false)`
);

// 3. Patch LocalNotificationManager.kt:
// - Do NOT auto-dismiss notification on body tap (DEFAULT_PRESS_ACTION) when ongoing/persistent
// - Ensure USAGE_ALARM on default and custom sound channels
// - Apply VISIBILITY_PUBLIC, CATEGORY_ALARM, PRIORITY_MAX, and 10-minute safety timeout (setTimeoutAfter)
// - Apply FLAG_ONGOING_EVENT, FLAG_NO_CLEAR, and FLAG_INSISTENT when ongoing == true or autoCancel == false
// - Use PendingIntent.getBroadcast for background action buttons so app never opens on action button click
// - Distinguish swipe deleteIntent ("swipe_dismiss") from explicit "dismiss" button
const managerPath = path.join(pluginDir, 'LocalNotificationManager.kt');
let managerContent = fs.readFileSync(managerPath, 'utf8');

const origHandleAction = `        val existing = notificationStorage.getSavedNotification(notificationId.toString())
        if (isSafeToForget(existing)) {
            notificationStorage.deleteNotification(notificationId.toString())
        }
        val dataJson = JSObject()

        val results = RemoteInput.getResultsFromIntent(data)
        if (results != null) {
            val input = results.getCharSequence(REMOTE_INPUT_KEY)
            dataJson.put("inputValue", input?.toString())
        }
        val menuAction = data.getStringExtra(ACTION_INTENT_KEY)

        dismissVisibleNotification(notificationId)`;

const patchedHandleAction = `        val existing = notificationStorage.getSavedNotification(notificationId.toString())
        val dataJson = JSObject()

        val results = RemoteInput.getResultsFromIntent(data)
        if (results != null) {
            val input = results.getCharSequence(REMOTE_INPUT_KEY)
            dataJson.put("inputValue", input?.toString())
        }
        val menuAction = data.getStringExtra(ACTION_INTENT_KEY)

        // Do NOT dismiss or delete persistent/ongoing notification when user taps the notification body ("tap"):
        // Notification must stay in status bar until user explicitly taps Done, Snooze, Edit, or Dismiss!
        val isBodyTapOnPersistent = (menuAction == DEFAULT_PRESS_ACTION || menuAction == null) &&
            (existing?.ongoing == true || existing?.autoCancel == false)
        if (!isBodyTapOnPersistent) {
            if (isSafeToForget(existing)) {
                notificationStorage.deleteNotification(notificationId.toString())
            }
            dismissVisibleNotification(notificationId)
            cancelMuteTimerForNotification(notificationId)
            YaadAlarmPopupActivity.dismissIfMatching(notificationId)
        } else {
            cancelMuteTimerForNotification(notificationId)
            YaadAlarmPopupActivity.dismissIfMatching(notificationId)
            LocalNotificationsPlugin.stopActiveMediaPlayer()
            try {
                val savedJson = notificationStorage.getSavedNotificationAsJSObject(notificationId.toString())
                if (savedJson != null && savedJson.optString("channelId", "") != "yaad_channel_v3_silent") {
                    val muteIntent = Intent(context, NotificationDismissReceiver::class.java)
                    muteIntent.putExtra(NOTIFICATION_INTENT_KEY, notificationId)
                    muteIntent.putExtra(ACTION_INTENT_KEY, "mute_after_1m")
                    muteIntent.putExtra(NOTIFICATION_OBJ_INTENT_KEY, savedJson.toString())
                    context.sendBroadcast(muteIntent)
                }
            } catch (e: Exception) {
            }
        }`;

const legacyHandleActionV1 = `        val existing = notificationStorage.getSavedNotification(notificationId.toString())
        val dataJson = JSObject()

        val results = RemoteInput.getResultsFromIntent(data)
        if (results != null) {
            val input = results.getCharSequence(REMOTE_INPUT_KEY)
            dataJson.put("inputValue", input?.toString())
        }
        val menuAction = data.getStringExtra(ACTION_INTENT_KEY)

        // Do NOT dismiss or delete persistent/ongoing notification when user taps the notification body ("tap"):
        // Notification must stay in status bar until user explicitly taps Done, Snooze, or Dismiss!
        val isBodyTapOnPersistent = (menuAction == DEFAULT_PRESS_ACTION || menuAction == null) &&
            (existing?.ongoing == true || existing?.autoCancel == false)
        if (!isBodyTapOnPersistent) {
            if (isSafeToForget(existing)) {
                notificationStorage.deleteNotification(notificationId.toString())
            }
            dismissVisibleNotification(notificationId)
        }`;

const legacyHandleActionV2 = `        val existing = notificationStorage.getSavedNotification(notificationId.toString())
        val dataJson = JSObject()

        val results = RemoteInput.getResultsFromIntent(data)
        if (results != null) {
            val input = results.getCharSequence(REMOTE_INPUT_KEY)
            dataJson.put("inputValue", input?.toString())
        }
        val menuAction = data.getStringExtra(ACTION_INTENT_KEY)

        // Do NOT dismiss or delete persistent/ongoing notification when user taps the notification body ("tap"):
        // Notification must stay in status bar until user explicitly taps Done, Snooze, Edit, or Dismiss!
        val isBodyTapOnPersistent = (menuAction == DEFAULT_PRESS_ACTION || menuAction == null) &&
            (existing?.ongoing == true || existing?.autoCancel == false)
        if (!isBodyTapOnPersistent) {
            if (isSafeToForget(existing)) {
                notificationStorage.deleteNotification(notificationId.toString())
            }
            dismissVisibleNotification(notificationId)
            cancelMuteTimerForNotification(notificationId)
            YaadAlarmPopupActivity.dismissIfMatching(notificationId)
        }`;

managerContent = applyPatchOrVerify(
  managerContent,
  'LocalNotificationManager.kt',
  'handleNotificationActionPerformed persistent body tap',
  origHandleAction,
  patchedHandleAction,
  'muteIntent.putExtra(ACTION_INTENT_KEY, "mute_after_1m")',
  [
    legacyHandleActionV1,
    legacyHandleActionV2,
    `        val existing = notificationStorage.getSavedNotification(notificationId.toString())
        val dataJson = JSObject()

        val results = RemoteInput.getResultsFromIntent(data)
        if (results != null) {
            val input = results.getCharSequence(REMOTE_INPUT_KEY)
            dataJson.put("inputValue", input?.toString())
        }
        val menuAction = data.getStringExtra(ACTION_INTENT_KEY)

        // Do NOT dismiss or delete persistent/ongoing notification when user taps the notification body ("tap"):
        // Notification must stay in status bar until user explicitly taps Done, Snooze, Edit, or Dismiss!
        val isBodyTapOnPersistent = (menuAction == DEFAULT_PRESS_ACTION || menuAction == null) &&
            (existing?.ongoing == true || existing?.autoCancel == false)
        if (!isBodyTapOnPersistent) {
            if (isSafeToForget(existing)) {
                notificationStorage.deleteNotification(notificationId.toString())
            }
            dismissVisibleNotification(notificationId)
            cancelMuteTimerForNotification(notificationId)
        }`,
  ]
);

const origRequestFallback = `        try {
            val notificationJsonString = data.getStringExtra(NOTIFICATION_OBJ_INTENT_KEY)
            if (notificationJsonString != null) {
                request = JSObject(notificationJsonString)
            }
        } catch (e: JSONException) {
        }
        dataJson.put("notification", request)`;

const patchedRequestFallback = `        try {
            val notificationJsonString = data.getStringExtra(NOTIFICATION_OBJ_INTENT_KEY)
            if (notificationJsonString != null) {
                request = JSObject(notificationJsonString)
            }
        } catch (e: JSONException) {
        }
        if (request == null && existing?.source != null) {
            try {
                request = JSObject(existing.source)
            } catch (e: JSONException) {
            }
        }
        dataJson.put("notification", request)`;

managerContent = applyPatchOrVerify(
  managerContent,
  'LocalNotificationManager.kt',
  'handleNotificationActionPerformed fallback to existing.source',
  origRequestFallback,
  patchedRequestFallback,
  'if (request == null && existing?.source != null)'
);

// Ensure LocalNotificationManager.kt uses AudioAttributes.USAGE_NOTIFICATION so alarm volume is controlled by Phone Notification Volume
if (managerContent.includes('.setUsage(AudioAttributes.USAGE_ALARM)')) {
  managerContent = managerContent.replaceAll(
    '.setUsage(AudioAttributes.USAGE_ALARM)',
    '.setUsage(AudioAttributes.USAGE_NOTIFICATION)'
  );
}
if (!managerContent.includes('.setUsage(AudioAttributes.USAGE_NOTIFICATION)')) {
  console.error(
    `[patch-capacitor-notifications] ERROR in LocalNotificationManager.kt: AudioAttributes.USAGE_NOTIFICATION could not be configured.`
  );
  process.exit(1);
}

const origBuildFlags = `        mBuilder.setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
        mBuilder.setOnlyAlertOnce(true)

        mBuilder.setSmallIcon(localNotification.resolveSmallIcon(context, getDefaultSmallIcon(context)))
        mBuilder.setLargeIcon(localNotification.resolveLargeIcon(context))`;

const legacyBuildFlagsV4 = `        val isSilentChannel = channelId == "yaad_channel_v3_silent" || channelId == "yaad_channel_v2_silent"
        mBuilder.setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
        // Do NOT call setSilent(true) so the notification remains pinned at the TOP of the dropdown shade (Alerting section) after 1 minute
        if (isSilentChannel) {
            mBuilder.setOnlyAlertOnce(true)
            mBuilder.setDefaults(0)
            mBuilder.setSound(null)
        } else {
            mBuilder.setOnlyAlertOnce(!localNotification.ongoing)
        }
        if (localNotification.ongoing) {
            mBuilder.setCategory(NotificationCompat.CATEGORY_ALARM)
            mBuilder.setPriority(NotificationCompat.PRIORITY_MAX)
            mBuilder.setSortKey("0000_yaad_pinned")
        }
        try {
            val appDrawable = context.packageManager.getApplicationIcon(context.applicationInfo)
            val w = if (appDrawable.intrinsicWidth > 0) appDrawable.intrinsicWidth else 192
            val h = if (appDrawable.intrinsicHeight > 0) appDrawable.intrinsicHeight else 192
            val appBitmap = android.graphics.Bitmap.createBitmap(w, h, android.graphics.Bitmap.Config.ARGB_8888)
            val canvas = android.graphics.Canvas(appBitmap)
            appDrawable.setBounds(0, 0, canvas.width, canvas.height)
            appDrawable.draw(canvas)
            mBuilder.setSmallIcon(androidx.core.graphics.drawable.IconCompat.createWithBitmap(appBitmap))
            mBuilder.setLargeIcon(appBitmap)
        } catch (e: Exception) {
        }

        mBuilder.setSmallIcon(localNotification.resolveSmallIcon(context, getDefaultSmallIcon(context)))
        mBuilder.setLargeIcon(localNotification.resolveLargeIcon(context))`;

const legacyBuildFlagsV5 = `        val isSilentChannel = channelId == "yaad_channel_v3_silent" || channelId == "yaad_channel_v2_silent"
        mBuilder.setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
        // Do NOT call setSilent(true) so the notification remains pinned at the TOP of the dropdown shade (Alerting section) after 1 minute
        if (isSilentChannel) {
            mBuilder.setOnlyAlertOnce(true)
            mBuilder.setDefaults(0)
            mBuilder.setSound(null)
        } else {
            mBuilder.setOnlyAlertOnce(!localNotification.ongoing)
        }
        if (localNotification.ongoing) {
            mBuilder.setCategory(NotificationCompat.CATEGORY_ALARM)
            mBuilder.setPriority(NotificationCompat.PRIORITY_MAX)
            mBuilder.setSortKey("0000_yaad_pinned")
        }

        mBuilder.setSmallIcon(localNotification.resolveSmallIcon(context, getDefaultSmallIcon(context)))
        mBuilder.setLargeIcon(localNotification.resolveLargeIcon(context))
        try {
            val appDrawable = context.packageManager.getApplicationIcon(context.applicationInfo)
            val w = if (appDrawable.intrinsicWidth > 0) appDrawable.intrinsicWidth else 192
            val h = if (appDrawable.intrinsicHeight > 0) appDrawable.intrinsicHeight else 192
            val appBitmap = android.graphics.Bitmap.createBitmap(w, h, android.graphics.Bitmap.Config.ARGB_8888)
            val canvas = android.graphics.Canvas(appBitmap)
            appDrawable.setBounds(0, 0, canvas.width, canvas.height)
            appDrawable.draw(canvas)
            mBuilder.setSmallIcon(androidx.core.graphics.drawable.IconCompat.createWithBitmap(appBitmap))
            mBuilder.setLargeIcon(appBitmap)
        } catch (e: Exception) {
            if (context.applicationInfo.icon != 0) {
                mBuilder.setSmallIcon(context.applicationInfo.icon)
            }
        }`;

const legacyBuildFlagsV6 = `        val isSilentChannel = channelId == "yaad_channel_v3_silent" || channelId == "yaad_channel_v2_silent"
        mBuilder.setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
        // Hide duplicate Android header timestamp because notification body already displays the reminder time
        mBuilder.setShowWhen(false)
        // Make notification subject (title) font distinctly larger and bolder than the rest of the notification text
        try {
            val rawTitle = localNotification.title ?: ""
            if (rawTitle.isNotEmpty()) {
                val styledTitle = android.text.SpannableString(rawTitle)
                styledTitle.setSpan(
                    android.text.style.StyleSpan(android.graphics.Typeface.BOLD),
                    0,
                    rawTitle.length,
                    android.text.Spanned.SPAN_EXCLUSIVE_EXCLUSIVE
                )
                styledTitle.setSpan(
                    android.text.style.RelativeSizeSpan(1.22f),
                    0,
                    rawTitle.length,
                    android.text.Spanned.SPAN_EXCLUSIVE_EXCLUSIVE
                )
                mBuilder.setContentTitle(styledTitle)
                val rawBody = localNotification.body ?: ""
                if (rawBody.isNotEmpty()) {
                    val styledBody = android.text.SpannableString(rawBody)
                    styledBody.setSpan(
                        android.text.style.RelativeSizeSpan(0.92f),
                        0,
                        rawBody.length,
                        android.text.Spanned.SPAN_EXCLUSIVE_EXCLUSIVE
                    )
                    mBuilder.setContentText(styledBody)
                    mBuilder.setStyle(
                        NotificationCompat.BigTextStyle()
                            .setBigContentTitle(styledTitle)
                            .bigText(styledBody)
                    )
                }
            }
        } catch (e: Exception) {
        }
        // Do NOT call setSilent(true) so the notification remains pinned at the TOP of the dropdown shade (Alerting section) after 1 minute
        if (isSilentChannel) {
            mBuilder.setOnlyAlertOnce(true)
            mBuilder.setDefaults(0)
            mBuilder.setSound(null)
        } else {
            mBuilder.setOnlyAlertOnce(!localNotification.ongoing)
        }
        if (localNotification.ongoing) {
            mBuilder.setCategory(NotificationCompat.CATEGORY_ALARM)
            mBuilder.setPriority(NotificationCompat.PRIORITY_MAX)
            mBuilder.setSortKey("0000_yaad_pinned")
        }

        // Only set SmallIcon using transparent ic_stat_notification drawable; NEVER set LargeIcon
        // so there is only ONE transparent app logo and no second left logo with a white background
        val notifIconResId = context.resources.getIdentifier("ic_stat_notification", "drawable", context.packageName)
        if (notifIconResId != 0) {
            mBuilder.setSmallIcon(notifIconResId)
        } else {
            mBuilder.setSmallIcon(localNotification.resolveSmallIcon(context, getDefaultSmallIcon(context)))
        }
        mBuilder.setLargeIcon(null as android.graphics.Bitmap?)`;

const legacyBuildFlagsV7 = `        val isSilentChannel = channelId == "yaad_channel_v3_silent" || channelId == "yaad_channel_v2_silent" || channelId == "yaad_channel_v3_trial_info"
        mBuilder.setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
        // Hide duplicate Android header timestamp because notification body already displays the reminder time
        mBuilder.setShowWhen(false)
        // Make notification subject (title) font distinctly larger and bolder than the rest of the notification text
        try {
            val rawTitle = localNotification.title ?: ""
            if (rawTitle.isNotEmpty()) {
                val styledTitle = android.text.SpannableString(rawTitle)
                styledTitle.setSpan(
                    android.text.style.StyleSpan(android.graphics.Typeface.BOLD),
                    0,
                    rawTitle.length,
                    android.text.Spanned.SPAN_EXCLUSIVE_EXCLUSIVE
                )
                styledTitle.setSpan(
                    android.text.style.RelativeSizeSpan(1.22f),
                    0,
                    rawTitle.length,
                    android.text.Spanned.SPAN_EXCLUSIVE_EXCLUSIVE
                )
                mBuilder.setContentTitle(styledTitle)
                val rawBody = localNotification.body ?: ""
                if (rawBody.isNotEmpty()) {
                    val styledBody = android.text.SpannableString(rawBody)
                    styledBody.setSpan(
                        android.text.style.RelativeSizeSpan(0.92f),
                        0,
                        rawBody.length,
                        android.text.Spanned.SPAN_EXCLUSIVE_EXCLUSIVE
                    )
                    mBuilder.setContentText(styledBody)
                    mBuilder.setStyle(
                        NotificationCompat.BigTextStyle()
                            .setBigContentTitle(styledTitle)
                            .bigText(styledBody)
                    )
                }
            }
        } catch (e: Exception) {
        }
        // Do NOT call setSilent(true) so the notification remains pinned at the TOP of the dropdown shade (Alerting section) after 1 minute
        if (isSilentChannel) {
            mBuilder.setOnlyAlertOnce(true)
            mBuilder.setDefaults(0)
            mBuilder.setSound(null)
        } else {
            mBuilder.setOnlyAlertOnce(!localNotification.ongoing)
        }
        if (localNotification.ongoing) {
            mBuilder.setCategory(NotificationCompat.CATEGORY_ALARM)
            mBuilder.setPriority(NotificationCompat.PRIORITY_MAX)
            mBuilder.setSortKey("0000_yaad_pinned")
        }

        // Only set SmallIcon using transparent ic_stat_notification drawable; NEVER set LargeIcon
        // so there is only ONE transparent app logo and no second left logo with a white background
        val notifIconResId = context.resources.getIdentifier("ic_stat_notification", "drawable", context.packageName)
        if (notifIconResId != 0) {
            mBuilder.setSmallIcon(notifIconResId)
        } else {
            mBuilder.setSmallIcon(localNotification.resolveSmallIcon(context, getDefaultSmallIcon(context)))
        }
        mBuilder.setLargeIcon(null as android.graphics.Bitmap?)`;

const patchedBuildFlags = `        val isShadeOnlyTimedChannel = channelId == "yaad_channel_v7_timed_shade"
        val isSilentChannel = isShadeOnlyTimedChannel || channelId == "yaad_channel_v3_silent" || channelId == "yaad_channel_v2_silent" || channelId == "yaad_channel_v3_trial_info"
        mBuilder.setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
        // Hide duplicate Android header timestamp because notification body already displays the reminder time
        mBuilder.setShowWhen(false)
        // Make notification subject (title) font distinctly larger and bolder than the rest of the notification text
        try {
            val rawTitle = localNotification.title ?: ""
            if (rawTitle.isNotEmpty()) {
                val styledTitle = android.text.SpannableString(rawTitle)
                styledTitle.setSpan(
                    android.text.style.StyleSpan(android.graphics.Typeface.BOLD),
                    0,
                    rawTitle.length,
                    android.text.Spanned.SPAN_EXCLUSIVE_EXCLUSIVE
                )
                styledTitle.setSpan(
                    android.text.style.RelativeSizeSpan(1.22f),
                    0,
                    rawTitle.length,
                    android.text.Spanned.SPAN_EXCLUSIVE_EXCLUSIVE
                )
                mBuilder.setContentTitle(styledTitle)
                val rawBody = localNotification.body ?: ""
                if (rawBody.isNotEmpty()) {
                    val styledBody = android.text.SpannableString(rawBody)
                    styledBody.setSpan(
                        android.text.style.RelativeSizeSpan(0.92f),
                        0,
                        rawBody.length,
                        android.text.Spanned.SPAN_EXCLUSIVE_EXCLUSIVE
                    )
                    mBuilder.setContentText(styledBody)
                    mBuilder.setStyle(
                        NotificationCompat.BigTextStyle()
                            .setBigContentTitle(styledTitle)
                            .bigText(styledBody)
                    )
                }
            }
        } catch (e: Exception) {
        }
        // Do NOT call setSilent(true) on legacy silent channel; shade-only channel stays quiet in drawer without heads-up banner
        if (isSilentChannel) {
            mBuilder.setOnlyAlertOnce(true)
            mBuilder.setDefaults(0)
            mBuilder.setSound(null)
        } else {
            mBuilder.setOnlyAlertOnce(!localNotification.ongoing)
        }
        if (isShadeOnlyTimedChannel) {
            mBuilder.setCategory(NotificationCompat.CATEGORY_STATUS)
            mBuilder.setPriority(NotificationCompat.PRIORITY_LOW)
            mBuilder.setSortKey("0000_yaad_pinned")
        } else if (localNotification.ongoing) {
            mBuilder.setCategory(NotificationCompat.CATEGORY_ALARM)
            mBuilder.setPriority(NotificationCompat.PRIORITY_MAX)
            mBuilder.setSortKey("0000_yaad_pinned")
        }

        // Only set SmallIcon using transparent ic_stat_notification drawable; NEVER set LargeIcon
        // so there is only ONE transparent app logo and no second left logo with a white background
        val notifIconResId = context.resources.getIdentifier("ic_stat_notification", "drawable", context.packageName)
        if (notifIconResId != 0) {
            mBuilder.setSmallIcon(notifIconResId)
        } else {
            mBuilder.setSmallIcon(localNotification.resolveSmallIcon(context, getDefaultSmallIcon(context)))
        }
        mBuilder.setLargeIcon(null as android.graphics.Bitmap?)`;

managerContent = applyPatchOrVerify(
  managerContent,
  'LocalNotificationManager.kt',
  'buildNotification visibility, category, priority, single transparent app icon, distinct title font, and top-pinned silent/shade channel handling',
  origBuildFlags,
  patchedBuildFlags,
  'val isShadeOnlyTimedChannel = channelId == "yaad_channel_v7_timed_shade"',
  [legacyBuildFlagsV7, legacyBuildFlagsV6, legacyBuildFlagsV4, legacyBuildFlagsV5]
);

const origBuildNotif = `        createActionIntents(localNotification, mBuilder)
        val buildNotification = mBuilder.build()`;

const legacyBuildNotifV1 = `        createActionIntents(localNotification, mBuilder)
        val buildNotification = mBuilder.build()
        if (localNotification.ongoing || !localNotification.autoCancel) {
            buildNotification.flags = buildNotification.flags or
                Notification.FLAG_ONGOING_EVENT or
                Notification.FLAG_NO_CLEAR or
                Notification.FLAG_INSISTENT
        }`;

const legacyBuildNotifV2 = `        createActionIntents(localNotification, mBuilder)
        val buildNotification = mBuilder.build()
        if (localNotification.ongoing || !localNotification.autoCancel) {
            buildNotification.flags = buildNotification.flags or
                Notification.FLAG_ONGOING_EVENT or
                Notification.FLAG_NO_CLEAR or
                (if (isSilentChannel) Notification.FLAG_ONLY_ALERT_ONCE else Notification.FLAG_INSISTENT)
        }
        if (localNotification.ongoing || !localNotification.autoCancel) {
            buildNotification.flags = buildNotification.flags or
                Notification.FLAG_ONGOING_EVENT or
                Notification.FLAG_NO_CLEAR or
                Notification.FLAG_INSISTENT
        }`;

const legacyBuildNotifV3 = `        createActionIntents(localNotification, mBuilder)
        val buildNotification = mBuilder.build()
        if (localNotification.ongoing || !localNotification.autoCancel) {
            buildNotification.flags = buildNotification.flags or
                Notification.FLAG_ONGOING_EVENT or
                Notification.FLAG_NO_CLEAR or
                (if (isSilentChannel) Notification.FLAG_ONLY_ALERT_ONCE else Notification.FLAG_INSISTENT)
        }`;

const patchedBuildNotif = `        createActionIntents(localNotification, mBuilder)
        if (!isSilentChannel && (localNotification.ongoing || !localNotification.autoCancel)) {
            localNotification.id?.let { notifId ->
                val fullScreenIntent = Intent(context, YaadAlarmPopupActivity::class.java)
                fullScreenIntent.flags = Intent.FLAG_ACTIVITY_NEW_TASK or
                    Intent.FLAG_ACTIVITY_SINGLE_TOP or
                    Intent.FLAG_ACTIVITY_CLEAR_TOP or
                    Intent.FLAG_ACTIVITY_EXCLUDE_FROM_RECENTS or
                    Intent.FLAG_ACTIVITY_NO_USER_ACTION
                fullScreenIntent.putExtra(NOTIFICATION_INTENT_KEY, notifId)
                fullScreenIntent.putExtra(NOTIFICATION_OBJ_INTENT_KEY, localNotification.source)
                fullScreenIntent.putExtra("yaad_wake_screen_once", true)
                var fsFlags = PendingIntent.FLAG_UPDATE_CURRENT
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    fsFlags = fsFlags or PendingIntent.FLAG_MUTABLE
                }
                val fullScreenPendingIntent = YaadAlarmPopupActivity.createBalAllowedActivityPendingIntent(
                    context,
                    notifId + 700000,
                    fullScreenIntent,
                    fsFlags
                )
                mBuilder.setFullScreenIntent(fullScreenPendingIntent, true)
            }
        }
        val buildNotification = mBuilder.build()
        if (localNotification.ongoing || !localNotification.autoCancel) {
            buildNotification.flags = buildNotification.flags or
                Notification.FLAG_ONGOING_EVENT or
                Notification.FLAG_NO_CLEAR or
                (if (isSilentChannel) Notification.FLAG_ONLY_ALERT_ONCE else Notification.FLAG_INSISTENT)
        }`;

const legacyBuildNotifV5 = `        createActionIntents(localNotification, mBuilder)
        if (!isSilentChannel && (localNotification.ongoing || !localNotification.autoCancel)) {
            localNotification.id?.let { notifId ->
                val fullScreenIntent = Intent(context, YaadAlarmPopupActivity::class.java)
                fullScreenIntent.flags = Intent.FLAG_ACTIVITY_NEW_TASK or
                    Intent.FLAG_ACTIVITY_SINGLE_TOP or
                    Intent.FLAG_ACTIVITY_CLEAR_TOP or
                    Intent.FLAG_ACTIVITY_EXCLUDE_FROM_RECENTS or
                    Intent.FLAG_ACTIVITY_NO_USER_ACTION
                fullScreenIntent.putExtra(NOTIFICATION_INTENT_KEY, notifId)
                fullScreenIntent.putExtra(NOTIFICATION_OBJ_INTENT_KEY, localNotification.source)
                fullScreenIntent.putExtra("yaad_wake_screen_once", true)
                var fsFlags = PendingIntent.FLAG_UPDATE_CURRENT
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    fsFlags = fsFlags or PendingIntent.FLAG_MUTABLE
                }
                val fullScreenPendingIntent = PendingIntent.getActivity(
                    context,
                    notifId + 700000,
                    fullScreenIntent,
                    fsFlags
                )
                mBuilder.setFullScreenIntent(fullScreenPendingIntent, true)
            }
        }
        val buildNotification = mBuilder.build()
        if (localNotification.ongoing || !localNotification.autoCancel) {
            buildNotification.flags = buildNotification.flags or
                Notification.FLAG_ONGOING_EVENT or
                Notification.FLAG_NO_CLEAR or
                (if (isSilentChannel) Notification.FLAG_ONLY_ALERT_ONCE else Notification.FLAG_INSISTENT)
        }`;

const legacyBuildNotifV4 = `        createActionIntents(localNotification, mBuilder)
        if (!isSilentChannel && (localNotification.ongoing || !localNotification.autoCancel)) {
            localNotification.id?.let { notifId ->
                val fullScreenIntent = Intent(context, YaadAlarmPopupActivity::class.java)
                fullScreenIntent.flags = Intent.FLAG_ACTIVITY_NEW_TASK or
                    Intent.FLAG_ACTIVITY_SINGLE_TOP or
                    Intent.FLAG_ACTIVITY_CLEAR_TOP or
                    Intent.FLAG_ACTIVITY_EXCLUDE_FROM_RECENTS or
                    Intent.FLAG_ACTIVITY_NO_USER_ACTION
                fullScreenIntent.putExtra(NOTIFICATION_INTENT_KEY, notifId)
                fullScreenIntent.putExtra(NOTIFICATION_OBJ_INTENT_KEY, localNotification.source)
                var fsFlags = PendingIntent.FLAG_UPDATE_CURRENT
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    fsFlags = fsFlags or PendingIntent.FLAG_MUTABLE
                }
                val fullScreenPendingIntent = PendingIntent.getActivity(
                    context,
                    notifId + 700000,
                    fullScreenIntent,
                    fsFlags
                )
                mBuilder.setFullScreenIntent(fullScreenPendingIntent, true)
            }
        }
        val buildNotification = mBuilder.build()
        if (localNotification.ongoing || !localNotification.autoCancel) {
            buildNotification.flags = buildNotification.flags or
                Notification.FLAG_ONGOING_EVENT or
                Notification.FLAG_NO_CLEAR or
                (if (isSilentChannel) Notification.FLAG_ONLY_ALERT_ONCE else Notification.FLAG_INSISTENT)
        }`;

managerContent = applyPatchOrVerify(
  managerContent,
  'LocalNotificationManager.kt',
  'buildNotification fullScreenIntent, FLAG_INSISTENT and silent mode',
  origBuildNotif,
  patchedBuildNotif,
  'YaadAlarmPopupActivity.createBalAllowedActivityPendingIntent(',
  [legacyBuildNotifV5, legacyBuildNotifV4, legacyBuildNotifV2, legacyBuildNotifV3, legacyBuildNotifV1]
);

const origImmediateNotify = `            try {
                val notificationJson = JSObject(localNotification.source ?: "{}")
                LocalNotificationsPlugin.fireReceived(notificationJson)
            } catch (e: JSONException) {
            }
            localNotification.id?.let { notificationManager.notify(it, buildNotification) }`;

const legacyImmediateNotifyV1 = `            if (!isSilentChannel) {
                try {
                    val notificationJson = JSObject(localNotification.source ?: "{}")
                    LocalNotificationsPlugin.fireReceived(notificationJson)
                } catch (e: JSONException) {
                }
            }
            localNotification.id?.let {
                notificationManager.notify(it, buildNotification)
                if (!isSilentChannel && (buildNotification.flags and Notification.FLAG_INSISTENT) != 0) {
                    scheduleMuteAfterOneMinute(it, localNotification.source)
                }
            }`;

const legacyImmediateNotifyV2 = `            if (!isSilentChannel) {
                try {
                    val notificationJson = JSObject(localNotification.source ?: "{}")
                    LocalNotificationsPlugin.fireReceived(notificationJson)
                } catch (e: JSONException) {
                }
            }
            localNotification.id?.let {
                notificationManager.notify(it, buildNotification)
                if (!isSilentChannel && (buildNotification.flags and Notification.FLAG_INSISTENT) != 0) {
                    scheduleMuteAfterOneMinute(it, localNotification.source)
                    YaadAlarmPopupActivity.launch(context, it, localNotification.source)
                }
            }`;

const legacyImmediateNotifyV3 = `            if (!isSilentChannel) {
                try {
                    val notificationJson = JSObject(localNotification.source ?: "{}")
                    LocalNotificationsPlugin.fireReceived(notificationJson)
                } catch (e: JSONException) {
                }
            }
            if (isSilentChannel || !LocalNotificationsPlugin.isAppInForeground(context)) {
                localNotification.id?.let {
                    notificationManager.notify(it, buildNotification)
                    if (!isSilentChannel && (buildNotification.flags and Notification.FLAG_INSISTENT) != 0) {
                        scheduleMuteAfterOneMinute(it, localNotification.source)
                        YaadAlarmPopupActivity.launch(context, it, localNotification.source)
                    }
                }
            }`;

const legacyImmediateNotifyV4 = `            if (!isSilentChannel) {
                try {
                    val notificationJson = JSObject(localNotification.source ?: "{}")
                    LocalNotificationsPlugin.fireReceived(notificationJson)
                } catch (e: JSONException) {
                }
            }
            localNotification.id?.let {
                notificationManager.notify(it, buildNotification)
                if (!isSilentChannel && (buildNotification.flags and Notification.FLAG_INSISTENT) != 0) {
                    scheduleMuteAfterOneMinute(it, localNotification.source)
                    if (!LocalNotificationsPlugin.isAppInForeground(context)) {
                        YaadAlarmPopupActivity.launch(context, it, localNotification.source)
                    }
                }
            }`;

const legacyImmediateNotifyV5 = `            if (!isSilentChannel) {
                try {
                    val notificationJson = JSObject(localNotification.source ?: "{}")
                    LocalNotificationsPlugin.fireReceived(notificationJson)
                } catch (e: JSONException) {
                }
            }
            localNotification.id?.let {
                notificationManager.notify(it, buildNotification)
                if (!isSilentChannel && (buildNotification.flags and Notification.FLAG_INSISTENT) != 0) {
                    scheduleMuteAfterOneMinute(it, localNotification.source)
                    if (!LocalNotificationsPlugin.isAppInForeground(context)) {
                        YaadAlarmPopupActivity.launch(context, it, localNotification.source, wakeScreenOnce = true)
                    }
                    android.os.Handler(android.os.Looper.getMainLooper()).postDelayed({
                        try {
                            buildNotification.fullScreenIntent = null
                            buildNotification.category = androidx.core.app.NotificationCompat.CATEGORY_REMINDER
                            buildNotification.flags = buildNotification.flags or Notification.FLAG_ONLY_ALERT_ONCE
                            notificationManager.notify(it, buildNotification)
                        } catch (e: Exception) {
                        }
                    }, 3_000L)
                }
            }`;

const legacyImmediateNotifyV6 = `            if (!isSilentChannel) {
                try {
                    val notificationJson = JSObject(localNotification.source ?: "{}")
                    LocalNotificationsPlugin.fireReceived(notificationJson)
                } catch (e: JSONException) {
                }
            }
            localNotification.id?.let {
                val appInFg = LocalNotificationsPlugin.isAppInForeground(context)
                if (appInFg) {
                    buildNotification.fullScreenIntent = null
                }
                notificationManager.notify(it, buildNotification)
                if (!isSilentChannel && (buildNotification.flags and Notification.FLAG_INSISTENT) != 0) {
                    scheduleMuteAfterOneMinute(it, localNotification.source)
                    if (!appInFg) {
                        YaadAlarmPopupActivity.launch(context, it, localNotification.source, wakeScreenOnce = true)
                    }
                }
            }`;

const legacyImmediateNotifyV7 = `            if (!isSilentChannel) {
                try {
                    val notificationJson = JSObject(localNotification.source ?: "{}")
                    LocalNotificationsPlugin.fireReceived(notificationJson)
                } catch (e: JSONException) {
                }
            }
            localNotification.id?.let {
                val appInFg = LocalNotificationsPlugin.isAppInForeground(context)
                val isForegroundInsistent = appInFg && !isSilentChannel && (buildNotification.flags and Notification.FLAG_INSISTENT) != 0
                if (appInFg) {
                    buildNotification.fullScreenIntent = null
                }
                if (!isForegroundInsistent) {
                    notificationManager.notify(it, buildNotification)
                }
                if (!isSilentChannel && (buildNotification.flags and Notification.FLAG_INSISTENT) != 0) {
                    scheduleMuteAfterOneMinute(it, localNotification.source)
                    if (!appInFg) {
                        YaadAlarmPopupActivity.launch(context, it, localNotification.source, wakeScreenOnce = true)
                    }
                }
            }`;

const patchedImmediateNotify = `            if (!isSilentChannel) {
                try {
                    val notificationJson = JSObject(localNotification.source ?: "{}")
                    LocalNotificationsPlugin.fireReceived(notificationJson)
                } catch (e: JSONException) {
                }
            }
            localNotification.id?.let {
                val appInFg = LocalNotificationsPlugin.isAppInForeground(context)
                val isInsistentImmediate = !isSilentChannel && (buildNotification.flags and Notification.FLAG_INSISTENT) != 0
                if (appInFg) {
                    buildNotification.fullScreenIntent = null
                }
                if (!isInsistentImmediate) {
                    notificationManager.notify(it, buildNotification)
                } else {
                    scheduleMuteAfterOneMinute(it, localNotification.source)
                    if (!appInFg) {
                        YaadAlarmPopupActivity.launch(context, it, localNotification.source, wakeScreenOnce = true)
                        val appCtx = context.applicationContext
                        val notifIdVal = it
                        val rawSrc = localNotification.source
                        android.os.Handler(android.os.Looper.getMainLooper()).postDelayed({
                            try {
                                if (YaadAlarmPopupActivity.wasNotificationRecentlyHandled(notifIdVal)) {
                                    return@postDelayed
                                }
                                if (LocalNotificationsPlugin.isAppInForeground(appCtx) && !YaadGeofenceService.isScreenOffOrLockedStatic(appCtx)) {
                                    return@postDelayed
                                }
                                if (YaadAlarmPopupActivity.isShowingAnyPopup() && !YaadAlarmPopupActivity.isMinimizedBubbleActive()) {
                                    repostAsQuietTimedShadeNotification(appCtx, notifIdVal, rawSrc)
                                } else {
                                    NotificationManagerCompat.from(appCtx).notify(notifIdVal, buildNotification)
                                }
                            } catch (e: Exception) {
                            }
                        }, 650L)
                    }
                }
            }`;

managerContent = applyPatchOrVerify(
  managerContent,
  'LocalNotificationManager.kt',
  'scheduleMuteAfterOneMinute and YaadAlarmPopupActivity on immediate notify',
  origImmediateNotify,
  patchedImmediateNotify,
  'repostAsQuietTimedShadeNotification(appCtx, notifIdVal, rawSrc)',
  [legacyImmediateNotifyV7, legacyImmediateNotifyV6, legacyImmediateNotifyV5, legacyImmediateNotifyV4, legacyImmediateNotifyV1, legacyImmediateNotifyV2, legacyImmediateNotifyV3]
);

const origOpenIntent = `        // Open intent
        val intent = buildIntent(localNotification, DEFAULT_PRESS_ACTION)
        var flags = PendingIntent.FLAG_CANCEL_CURRENT
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            flags = flags or PendingIntent.FLAG_MUTABLE
        }
        val pendingIntent = PendingIntent.getActivity(context, id, intent, flags)
        mBuilder.setContentIntent(pendingIntent)`;

const legacyNoopOpenIntent = `        // Open intent: use a no-op Broadcast so tapping the notification body does NOT open the app
        // (Only the explicit "edit" action button should open the app)
        var flags = PendingIntent.FLAG_CANCEL_CURRENT
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            flags = flags or PendingIntent.FLAG_MUTABLE
        }
        val bodyTapIntent = Intent(context, NotificationDismissReceiver::class.java)
        bodyTapIntent.putExtra(NOTIFICATION_INTENT_KEY, id)
        bodyTapIntent.putExtra(ACTION_INTENT_KEY, "body_tap_noop")
        val pendingIntent = PendingIntent.getBroadcast(context, id, bodyTapIntent, flags)
        mBuilder.setContentIntent(pendingIntent)`;

const legacyOpenIntentV2 = `        // Open intent: tapping the notification body opens the app directly to the Reminders Timeline (DEFAULT_PRESS_ACTION = "tap")
        val intent = buildIntent(localNotification, DEFAULT_PRESS_ACTION)
        var flags = PendingIntent.FLAG_CANCEL_CURRENT
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            flags = flags or PendingIntent.FLAG_MUTABLE
        }
        val pendingIntent = PendingIntent.getActivity(context, id, intent, flags)
        mBuilder.setContentIntent(pendingIntent)`;

const patchedOpenIntent = `        // Open intent: tapping the notification body reopens YaadAlarmPopupActivity full-screen card (if minimized) or opens Reminders Timeline
        val intent = if (localNotification.ongoing || !localNotification.autoCancel) {
            Intent(context, YaadAlarmPopupActivity::class.java).apply {
                this.flags = Intent.FLAG_ACTIVITY_NEW_TASK or
                    Intent.FLAG_ACTIVITY_SINGLE_TOP or
                    Intent.FLAG_ACTIVITY_CLEAR_TOP or
                    Intent.FLAG_ACTIVITY_EXCLUDE_FROM_RECENTS
                putExtra(NOTIFICATION_INTENT_KEY, id)
                putExtra(NOTIFICATION_OBJ_INTENT_KEY, localNotification.source)
            }
        } else {
            buildIntent(localNotification, DEFAULT_PRESS_ACTION)
        }
        var flags = PendingIntent.FLAG_UPDATE_CURRENT
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            flags = flags or PendingIntent.FLAG_MUTABLE
        }
        val pendingIntent = PendingIntent.getActivity(context, id, intent, flags)
        mBuilder.setContentIntent(pendingIntent)`;

managerContent = applyPatchOrVerify(
  managerContent,
  'LocalNotificationManager.kt',
  'createActionIntents body tap reopens YaadAlarmPopupActivity or Reminders Timeline',
  origOpenIntent,
  patchedOpenIntent,
  '// Open intent: tapping the notification body reopens YaadAlarmPopupActivity full-screen card',
  [legacyOpenIntentV2, legacyNoopOpenIntent]
);

const targetActionLoop = `        // Build action types
        val actionTypeId = localNotification.actionTypeId
        if (actionTypeId != null) {
            val actionGroup = storage.getActionGroup(actionTypeId)
            for (notificationAction in actionGroup) {
                val actionIntent = buildIntent(localNotification, notificationAction.id)
                val actionPendingIntent = PendingIntent.getActivity(
                    context,
                    id + (notificationAction.id?.hashCode() ?: 0),
                    actionIntent,
                    flags
                )
                val actionBuilder = NotificationCompat.Action.Builder(
                    R.drawable.ic_transparent,
                    notificationAction.title,
                    actionPendingIntent
                )
                if (notificationAction.isInput()) {
                    val remoteInput = RemoteInput.Builder(REMOTE_INPUT_KEY).setLabel(notificationAction.title).build()
                    actionBuilder.addRemoteInput(remoteInput)
                }
                mBuilder.addAction(actionBuilder.build())
            }
        }`;

const legacyActionLoopV1 = `        // Build action types (use PendingIntent.getBroadcast when foreground is false so app never opens on button click)
        val actionTypeId = localNotification.actionTypeId
        if (actionTypeId != null) {
            val actionGroup = storage.getActionGroup(actionTypeId)
            for (notificationAction in actionGroup) {
                val isForegroundAction = notificationAction.isForeground() &&
                    notificationAction.id != "done" &&
                    notificationAction.id != "snooze" &&
                    notificationAction.id != "stop" &&
                    notificationAction.id != "dismiss" &&
                    notificationAction.id != "complete"

                val actionPendingIntent = if (isForegroundAction) {
                    val actionIntent = buildIntent(localNotification, notificationAction.id)
                    PendingIntent.getActivity(
                        context,
                        id + (notificationAction.id?.hashCode() ?: 0),
                        actionIntent,
                        flags
                    )
                } else {
                    val broadcastIntent = Intent(context, NotificationDismissReceiver::class.java)
                    broadcastIntent.putExtra(NOTIFICATION_INTENT_KEY, id)
                    broadcastIntent.putExtra(ACTION_INTENT_KEY, notificationAction.id)
                    broadcastIntent.putExtra(NOTIFICATION_OBJ_INTENT_KEY, localNotification.source)
                    PendingIntent.getBroadcast(
                        context,
                        id + (notificationAction.id?.hashCode() ?: 0),
                        broadcastIntent,
                        flags
                    )
                }
                val actionBuilder = NotificationCompat.Action.Builder(
                    R.drawable.ic_transparent,
                    notificationAction.title,
                    actionPendingIntent
                )
                if (!isForegroundAction) {
                    actionBuilder.setShowsUserInterface(false)
                }
                if (notificationAction.isInput()) {
                    val remoteInput = RemoteInput.Builder(REMOTE_INPUT_KEY).setLabel(notificationAction.title).build()
                    actionBuilder.addRemoteInput(remoteInput)
                }
                mBuilder.addAction(actionBuilder.build())
            }
        }`;

const replacementActionLoop = `        // Build action types (ONLY "edit" or explicit foreground actions use PendingIntent.getActivity to open the app)
        val actionTypeId = localNotification.actionTypeId
        if (actionTypeId != null) {
            val actionGroup = storage.getActionGroup(actionTypeId)
            for (notificationAction in actionGroup) {
                val isForegroundAction = (notificationAction.id == "edit" || notificationAction.isForeground()) &&
                    notificationAction.id != "done" &&
                    notificationAction.id != "snooze" &&
                    notificationAction.id != "stop" &&
                    notificationAction.id != "dismiss" &&
                    notificationAction.id != "complete"

                val actionPendingIntent = if (isForegroundAction) {
                    val actionIntent = buildIntent(localNotification, notificationAction.id)
                    PendingIntent.getActivity(
                        context,
                        id + (notificationAction.id?.hashCode() ?: 0),
                        actionIntent,
                        flags
                    )
                } else {
                    val broadcastIntent = Intent(context, NotificationDismissReceiver::class.java)
                    broadcastIntent.putExtra(NOTIFICATION_INTENT_KEY, id)
                    broadcastIntent.putExtra(ACTION_INTENT_KEY, notificationAction.id)
                    broadcastIntent.putExtra(NOTIFICATION_OBJ_INTENT_KEY, localNotification.source)
                    PendingIntent.getBroadcast(
                        context,
                        id + (notificationAction.id?.hashCode() ?: 0),
                        broadcastIntent,
                        flags
                    )
                }
                val actionBuilder = NotificationCompat.Action.Builder(
                    R.drawable.ic_transparent,
                    notificationAction.title,
                    actionPendingIntent
                )
                actionBuilder.setShowsUserInterface(isForegroundAction)
                if (notificationAction.isInput()) {
                    val remoteInput = RemoteInput.Builder(REMOTE_INPUT_KEY).setLabel(notificationAction.title).build()
                    actionBuilder.addRemoteInput(remoteInput)
                }
                mBuilder.addAction(actionBuilder.build())
            }
        }`;

managerContent = applyPatchOrVerify(
  managerContent,
  'LocalNotificationManager.kt',
  'createActionIntents foreground edit and background broadcast actions',
  targetActionLoop,
  replacementActionLoop,
  'actionBuilder.setShowsUserInterface(isForegroundAction)',
  [legacyActionLoopV1]
);

const origDeleteIntent = `        // Dismiss intent
        val dismissIntent = Intent(context, NotificationDismissReceiver::class.java)
        dismissIntent.flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK
        dismissIntent.putExtra(NOTIFICATION_INTENT_KEY, id)
        dismissIntent.putExtra(ACTION_INTENT_KEY, "dismiss")`;

const patchedDeleteIntent = `        // Dismiss intent (when user swipes notification away in shade)
        val dismissIntent = Intent(context, NotificationDismissReceiver::class.java)
        dismissIntent.flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK
        dismissIntent.putExtra(NOTIFICATION_INTENT_KEY, id)
        dismissIntent.putExtra(ACTION_INTENT_KEY, "swipe_dismiss")
        dismissIntent.putExtra(NOTIFICATION_OBJ_INTENT_KEY, localNotification.source)`;

managerContent = applyPatchOrVerify(
  managerContent,
  'LocalNotificationManager.kt',
  'createActionIntents swipe_dismiss deleteIntent',
  origDeleteIntent,
  patchedDeleteIntent,
  'dismissIntent.putExtra(ACTION_INTENT_KEY, "swipe_dismiss")'
);

const origBuildIntentFlags = `        intent.action = Intent.ACTION_MAIN
        intent.addCategory(Intent.CATEGORY_LAUNCHER)
        intent.flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP`;

const patchedBuildIntentFlags = `        intent.action = Intent.ACTION_MAIN
        intent.addCategory(Intent.CATEGORY_LAUNCHER)
        intent.flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP`;

managerContent = applyPatchOrVerify(
  managerContent,
  'LocalNotificationManager.kt',
  'buildIntent FLAG_ACTIVITY_NEW_TASK for Edit action button',
  origBuildIntentFlags,
  patchedBuildIntentFlags,
  'intent.flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP'
);

const origDismissVisible = `    private fun dismissVisibleNotification(notificationId: Int) {
        NotificationManagerCompat.from(context).cancel(notificationId)
    }`;

const legacyDismissVisibleV1 = `    private fun scheduleMuteAfterOneMinute(id: Int, sourceJson: String?) {
        try {
            val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
            val muteIntent = Intent(context, NotificationDismissReceiver::class.java)
            muteIntent.putExtra(NOTIFICATION_INTENT_KEY, id)
            muteIntent.putExtra(ACTION_INTENT_KEY, "mute_after_1m")
            if (sourceJson != null) {
                muteIntent.putExtra(NOTIFICATION_OBJ_INTENT_KEY, sourceJson)
            }
            var flags = PendingIntent.FLAG_UPDATE_CURRENT
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                flags = flags or PendingIntent.FLAG_MUTABLE
            }
            val pi = PendingIntent.getBroadcast(context, id + 500000, muteIntent, flags)
            val triggerAt = System.currentTimeMillis() + 60_000L
            val canExact = Build.VERSION.SDK_INT < Build.VERSION_CODES.S || alarmManager.canScheduleExactAlarms()
            if (canExact) {
                alarmManager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, pi)
            } else {
                alarmManager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, pi)
            }
        } catch (e: Exception) {
            Logger.error(Logger.tags("LN"), "Failed to schedule 1m mute timer", e)
        }
    }

    private fun cancelMuteTimerForNotification(notificationId: Int) {
        try {
            val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
            val muteIntent = Intent(context, NotificationDismissReceiver::class.java)
            var flags = PendingIntent.FLAG_NO_CREATE
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                flags = flags or PendingIntent.FLAG_MUTABLE
            }
            val pi = PendingIntent.getBroadcast(context, notificationId + 500000, muteIntent, flags)
            if (pi != null) {
                alarmManager.cancel(pi)
                pi.cancel()
            }
        } catch (e: Exception) {
        }
    }

    private fun dismissVisibleNotification(notificationId: Int) {
        cancelMuteTimerForNotification(notificationId)
        YaadAlarmPopupActivity.dismissIfMatching(notificationId)
        NotificationManagerCompat.from(context).cancel(notificationId)
    }`;

const patchedDismissVisible = `    fun repostDeliveredAsSilentPinned(localNotification: LocalNotification) {
        val notificationManager = NotificationManagerCompat.from(context)
        if (!notificationManager.areNotificationsEnabled()) return
        buildNotification(notificationManager, localNotification, null)
    }

    private fun scheduleMuteAfterOneMinute(id: Int, sourceJson: String?) {
        try {
            val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
            val muteIntent = Intent(context, NotificationDismissReceiver::class.java)
            muteIntent.putExtra(NOTIFICATION_INTENT_KEY, id)
            muteIntent.putExtra(ACTION_INTENT_KEY, "mute_after_1m")
            muteIntent.putExtra("yaad_schedule_15m_repeat", true)
            if (sourceJson != null) {
                muteIntent.putExtra(NOTIFICATION_OBJ_INTENT_KEY, sourceJson)
            }
            var flags = PendingIntent.FLAG_UPDATE_CURRENT
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                flags = flags or PendingIntent.FLAG_MUTABLE
            }
            val pi = PendingIntent.getBroadcast(context, id + 500000, muteIntent, flags)
            val triggerAt = System.currentTimeMillis() + 60_000L
            val canExact = Build.VERSION.SDK_INT < Build.VERSION_CODES.S || alarmManager.canScheduleExactAlarms()
            if (canExact) {
                alarmManager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, pi)
            } else {
                alarmManager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, pi)
            }
        } catch (e: Exception) {
            Logger.error(Logger.tags("LN"), "Failed to schedule 1m mute timer", e)
        }
    }

    private fun cancelMuteTimerForNotification(notificationId: Int) {
        try {
            val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
            val muteIntent = Intent(context, NotificationDismissReceiver::class.java)
            var flags = PendingIntent.FLAG_NO_CREATE
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                flags = flags or PendingIntent.FLAG_MUTABLE
            }
            val pi = PendingIntent.getBroadcast(context, notificationId + 500000, muteIntent, flags)
            if (pi != null) {
                alarmManager.cancel(pi)
                pi.cancel()
            }
        } catch (e: Exception) {
        }
    }

    private fun dismissVisibleNotification(notificationId: Int) {
        cancelMuteTimerForNotification(notificationId)
        YaadAlarmPopupActivity.dismissIfMatching(notificationId)
        NotificationManagerCompat.from(context).cancel(notificationId)
    }`;

managerContent = applyPatchOrVerify(
  managerContent,
  'LocalNotificationManager.kt',
  'scheduleMuteAfterOneMinute, repostDeliveredAsSilentPinned and cancelMuteTimerForNotification helpers',
  origDismissVisible,
  patchedDismissVisible,
  'fun repostDeliveredAsSilentPinned(localNotification: LocalNotification)',
  [legacyDismissVisibleV1]
);

const origSetExactIfPossible = `        if (useExact) {
            if (schedule.allowWhileIdle()) {
                alarmManager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, trigger, pendingIntent)
            } else {
                alarmManager.setExact(AlarmManager.RTC, trigger, pendingIntent)
            }
        } else {
            if (schedule.allowWhileIdle()) {
                alarmManager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, trigger, pendingIntent)
            } else {
                alarmManager.set(AlarmManager.RTC, trigger, pendingIntent)
            }
        }`;

const legacySetExactIfPossibleV1 = `        if (useExact) {
            try {
                val reqId = localNotification.id ?: 0
                val showIntent = Intent(context, YaadAlarmPopupActivity::class.java).apply {
                    flags = Intent.FLAG_ACTIVITY_NEW_TASK or
                        Intent.FLAG_ACTIVITY_SINGLE_TOP or
                        Intent.FLAG_ACTIVITY_CLEAR_TOP or
                        Intent.FLAG_ACTIVITY_EXCLUDE_FROM_RECENTS
                    putExtra(NOTIFICATION_INTENT_KEY, reqId)
                    putExtra(NOTIFICATION_OBJ_INTENT_KEY, localNotification.source)
                    putExtra("yaad_wake_screen_once", true)
                }
                var showFlags = PendingIntent.FLAG_UPDATE_CURRENT
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    showFlags = showFlags or PendingIntent.FLAG_IMMUTABLE
                }
                val showPi = PendingIntent.getActivity(context, reqId + 800000, showIntent, showFlags)
                alarmManager.setAlarmClock(AlarmManager.AlarmClockInfo(trigger, showPi), pendingIntent)
            } catch (e: Exception) {
                alarmManager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, trigger, pendingIntent)
            }
        } else {
            alarmManager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, trigger, pendingIntent)
        }`;

const patchedSetExactIfPossible = `        val isPersistentAlarm = (localNotification.ongoing || !localNotification.autoCancel) &&
            localNotification.channelId != "yaad_channel_v3_trial_info"
        if (useExact && isPersistentAlarm) {
            try {
                val reqId = localNotification.id ?: 0
                val showIntent = Intent(context, YaadAlarmPopupActivity::class.java).apply {
                    flags = Intent.FLAG_ACTIVITY_NEW_TASK or
                        Intent.FLAG_ACTIVITY_SINGLE_TOP or
                        Intent.FLAG_ACTIVITY_CLEAR_TOP or
                        Intent.FLAG_ACTIVITY_EXCLUDE_FROM_RECENTS
                    putExtra(NOTIFICATION_INTENT_KEY, reqId)
                    putExtra(NOTIFICATION_OBJ_INTENT_KEY, localNotification.source)
                    putExtra("yaad_wake_screen_once", true)
                }
                var showFlags = PendingIntent.FLAG_UPDATE_CURRENT
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    showFlags = showFlags or PendingIntent.FLAG_IMMUTABLE
                }
                val showPi = PendingIntent.getActivity(context, reqId + 800000, showIntent, showFlags)
                alarmManager.setAlarmClock(AlarmManager.AlarmClockInfo(trigger, showPi), pendingIntent)
            } catch (e: Exception) {
                alarmManager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, trigger, pendingIntent)
            }
        } else if (useExact) {
            alarmManager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, trigger, pendingIntent)
        } else {
            alarmManager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, trigger, pendingIntent)
        }`;

managerContent = applyPatchOrVerify(
  managerContent,
  'LocalNotificationManager.kt',
  'setExactIfPossible AlarmManager.setAlarmClock for <2s wake from Doze & Killed state',
  origSetExactIfPossible,
  patchedSetExactIfPossible,
  'val isPersistentAlarm = (localNotification.ongoing || !localNotification.autoCancel)',
  [legacySetExactIfPossibleV1]
);

if (managerContent.includes('private const val DEFAULT_PRESS_ACTION = "tap"')) {
  managerContent = managerContent.replace(
    'private const val DEFAULT_PRESS_ACTION = "tap"',
    'const val DEFAULT_PRESS_ACTION = "tap"'
  );
}

const origManagerCompanion = `        const val DEFAULT_NOTIFICATION_CHANNEL_ID = "default"`;

const patchedManagerCompanion = `        const val DEFAULT_NOTIFICATION_CHANNEL_ID = "default"
        const val TIMED_SHADE_CHANNEL_ID = "yaad_channel_v7_timed_shade"

        fun ensureTimedShadeChannel(context: Context) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                try {
                    val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? android.app.NotificationManager ?: return
                    if (nm.getNotificationChannel(TIMED_SHADE_CHANNEL_ID) == null) {
                        val ch = NotificationChannel(
                            TIMED_SHADE_CHANNEL_ID,
                            "YAAD Reminders (Notification Shade)",
                            android.app.NotificationManager.IMPORTANCE_LOW
                        ).apply {
                            this.description = "Silent reminder cards kept in the notification shade without heads-up banner"
                            enableVibration(false)
                            lockscreenVisibility = android.app.Notification.VISIBILITY_PUBLIC
                            setSound(null, null)
                        }
                        nm.createNotificationChannel(ch)
                    }
                } catch (e: Exception) {
                }
            }
        }

        fun repostAsQuietTimedShadeNotification(
            context: Context,
            notificationId: Int,
            sourceJsonStr: String? = null
        ) {
            if (notificationId == Int.MIN_VALUE) return
            try {
                val appCtx = context.applicationContext
                ensureTimedShadeChannel(appCtx)
                val storage = NotificationStorage(appCtx)
                val baseObj = if (!sourceJsonStr.isNullOrEmpty()) {
                    try { JSObject(sourceJsonStr) } catch (e: Exception) { null }
                } else {
                    storage.getSavedNotificationAsJSObject(notificationId.toString())
                } ?: return
                val shadeJson = JSObject(baseObj.toString())
                shadeJson.put("id", notificationId)
                shadeJson.put("channelId", TIMED_SHADE_CHANNEL_ID)
                shadeJson.remove("sound")
                shadeJson.remove("schedule")
                val shadeNotif = LocalNotification.buildNotificationFromJSObject(shadeJson)
                val mgr = LocalNotificationManager(storage, null, appCtx, CapConfig.loadDefault(appCtx))
                mgr.repostDeliveredAsSilentPinned(shadeNotif)
            } catch (e: Exception) {
            }
        }

        fun demoteTimedNotificationToShadeIfActive(
            context: Context,
            notificationId: Int,
            sourceJsonStr: String? = null
        ) {
            if (notificationId == Int.MIN_VALUE) return
            try {
                val appCtx = context.applicationContext
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    val nm = appCtx.getSystemService(Context.NOTIFICATION_SERVICE) as? android.app.NotificationManager ?: return
                    for (sbn in nm.activeNotifications) {
                        if (sbn.id == notificationId) {
                            val chId = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) sbn.notification?.channelId ?: "" else ""
                            if (chId != TIMED_SHADE_CHANNEL_ID) {
                                NotificationManagerCompat.from(appCtx).cancel(notificationId)
                                repostAsQuietTimedShadeNotification(appCtx, notificationId, sourceJsonStr)
                            }
                            break
                        }
                    }
                }
            } catch (e: Exception) {
            }
        }`;

managerContent = applyPatchOrVerify(
  managerContent,
  'LocalNotificationManager.kt',
  'companion quiet timed shade channel helpers',
  origManagerCompanion,
  patchedManagerCompanion,
  'fun repostAsQuietTimedShadeNotification('
);

// 4. Patch TimedNotificationPublisher.kt:
// - Respect actual ongoing / autoCancel flags without forcing non-ongoing notifications into insistent mode
// - Schedule 60-second mute timer (mute_after_1m) so insistent alarm rings for 1 minute and notification remains open afterward
// - Cancel any previous active notifications for the same reminderId before posting a repeat alarm so cards/sounds never stack
const publisherPath = path.join(pluginDir, 'TimedNotificationPublisher.kt');
const publisherContent = `package com.capacitorjs.plugins.localnotifications

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import androidx.core.app.NotificationManagerCompat
import com.getcapacitor.JSObject
import com.getcapacitor.Logger
import java.text.SimpleDateFormat
import java.util.Date

/**
 * Creates a notification from a timer event. Registered as a broadcast receiver
 * in AndroidManifest.
 */
class TimedNotificationPublisher : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent) {
        val notificationManager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

        val notification: Notification? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            intent.getParcelableExtra(NOTIFICATION_KEY, Notification::class.java)
        } else {
            @Suppress("DEPRECATION")
            intent.getParcelableExtra(NOTIFICATION_KEY)
        }
        if (notification == null) return

        notification.\`when\` = System.currentTimeMillis()

        val id = intent.getIntExtra(LocalNotificationManager.NOTIFICATION_INTENT_KEY, Int.MIN_VALUE)
        if (id == Int.MIN_VALUE) {
            Logger.error(Logger.tags("LN"), "No valid id supplied", null)
        }
        val storage = NotificationStorage(context)
        val notificationJson = storage.getSavedNotificationAsJSObject(id.toString())
        if (notificationJson == null) {
            return
        }

        // Ignore ancient stale notifications (> 15 minutes past due) or legacy repeat notifications,
        // while tolerating minor OEM Doze delays (< 15m) so valid reminders are not silently dropped.
        try {
            val extraCheck = notificationJson.optJSONObject("extra")
            if (extraCheck?.optBoolean("isRepeat", false) == true) {
                storage.deleteNotification(id.toString())
                return
            }
            val scheduleObj = notificationJson.getJSObject("schedule")
            val atStr = scheduleObj?.getString("at")
            var scheduledAtMs = 0L
            if (!atStr.isNullOrEmpty()) {
                val sdf = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", java.util.Locale.US)
                sdf.timeZone = java.util.TimeZone.getTimeZone("UTC")
                scheduledAtMs = sdf.parse(atStr)?.time ?: 0L
            }
            if (scheduledAtMs <= 0L && extraCheck != null) {
                scheduledAtMs = extraCheck.optLong("dueTimestamp", 0L)
            }
            if (scheduledAtMs > 0L && (System.currentTimeMillis() - scheduledAtMs) > 15L * 60L * 1000L) {
                storage.deleteNotification(id.toString())
                return
            }
        } catch (e: Exception) {
        }

        val isOngoing = if (notificationJson.has("ongoing")) {
            notificationJson.getBoolean("ongoing", false) ?: false
        } else {
            (notification.flags and Notification.FLAG_ONGOING_EVENT) != 0
        }
        val isAutoCancel = if (notificationJson != null && notificationJson.has("autoCancel")) {
            notificationJson.getBoolean("autoCancel", true) ?: true
        } else {
            (notification.flags and Notification.FLAG_AUTO_CANCEL) != 0
        }

        if (isOngoing || !isAutoCancel) {
            notification.flags = notification.flags or
                Notification.FLAG_ONGOING_EVENT or
                Notification.FLAG_NO_CLEAR or
                Notification.FLAG_INSISTENT
            if (id != Int.MIN_VALUE) {
                try {
                    val fullScreenIntent = Intent(context, YaadAlarmPopupActivity::class.java).apply {
                        flags = Intent.FLAG_ACTIVITY_NEW_TASK or
                            Intent.FLAG_ACTIVITY_SINGLE_TOP or
                            Intent.FLAG_ACTIVITY_CLEAR_TOP or
                            Intent.FLAG_ACTIVITY_EXCLUDE_FROM_RECENTS or
                            Intent.FLAG_ACTIVITY_NO_USER_ACTION
                        putExtra(LocalNotificationManager.NOTIFICATION_INTENT_KEY, id)
                        putExtra(LocalNotificationManager.NOTIFICATION_OBJ_INTENT_KEY, notificationJson.toString())
                        putExtra("yaad_wake_screen_once", true)
                    }
                    var fsFlags = PendingIntent.FLAG_UPDATE_CURRENT
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                        fsFlags = fsFlags or PendingIntent.FLAG_MUTABLE
                    }
                    notification.fullScreenIntent = YaadAlarmPopupActivity.createBalAllowedActivityPendingIntent(
                        context,
                        id + 700000,
                        fullScreenIntent,
                        fsFlags
                    )
                } catch (e: Exception) {
                }
            }
        }

        // Prevent stacking multiple insistent notifications & overlapping audio streams for the same reminder
        val reminderId = notificationJson?.optJSONObject("extra")?.optString("reminderId", "") ?: ""
        if (reminderId.isNotEmpty() && id != Int.MIN_VALUE) {
            cancelPreviousActiveNotificationsForReminder(storage, notificationManager, id, reminderId)
        }

        // Bundling / Queuing for Simultaneous or Near-Simultaneous Timed Reminders (within +/- 60s window):
        // Prevents multiple full-screen intents from colliding and merges them into a single grouped full-screen alert
        val bundledReminderIdsJs = ArrayList<String>()
        if (reminderId.isNotEmpty() && id != Int.MIN_VALUE && notificationJson != null) {
            try {
                val extraObj = notificationJson.optJSONObject("extra") ?: JSObject()
                val isGeofence = extraObj.optBoolean("geofence", false)
                if (!isGeofence) {
                    val nowMs = System.currentTimeMillis()
                    val bundleArr = org.json.JSONArray()
                    val seenReminderIds = HashSet<String>()

                    fun appendCandidateToBundle(candId: Int, candJson: JSObject) {
                        val cExtra = candJson.optJSONObject("extra")
                        if (cExtra?.optBoolean("geofence", false) == true) return
                        val cRemId = cExtra?.optString("reminderId", "") ?: ""
                        val dedupKey = if (cRemId.isNotEmpty()) cRemId else "notif_\$candId"
                        if (seenReminderIds.contains(dedupKey)) return
                        seenReminderIds.add(dedupKey)
                        if (cRemId.isNotEmpty()) {
                            bundledReminderIdsJs.add(cRemId)
                        }
                        val item = org.json.JSONObject()
                        item.put("notificationId", candId)
                        item.put("reminderId", cRemId)
                        item.put("title", candJson.optString("title", ""))
                        item.put("body", candJson.optString("body", ""))
                        item.put("sourceJson", candJson.toString())
                        bundleArr.put(item)
                    }

                    appendCandidateToBundle(id, notificationJson)

                    // 1. Include any currently active timed reminders already displayed in status bar / full-screen popup
                    for (active in notificationManager.activeNotifications) {
                        if (active.id == id) continue
                        val activeJson = storage.getSavedNotificationAsJSObject(active.id.toString()) ?: continue
                        val activeExtra = activeJson.optJSONObject("extra")
                        if (activeExtra?.optBoolean("geofence", false) == true) continue
                        val activeRemId = activeExtra?.optString("reminderId", "") ?: ""
                        if (activeRemId.isNotEmpty() && activeRemId != reminderId) {
                            appendCandidateToBundle(active.id, activeJson)
                        }
                    }

                    // 2. Include any other saved timed reminders scheduled within +/- 45 seconds of now
                    val sdfIso = java.text.SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", java.util.Locale.US)
                    sdfIso.timeZone = java.util.TimeZone.getTimeZone("UTC")
                    for (savedIdStr in storage.getSavedNotificationIds()) {
                        val sId = savedIdStr.toIntOrNull() ?: continue
                        if (sId == id) continue
                        val sJson = storage.getSavedNotificationAsJSObject(savedIdStr) ?: continue
                        val sExtra = sJson.optJSONObject("extra")
                        if (sExtra?.optBoolean("geofence", false) == true) continue
                        if (sExtra?.optBoolean("isRepeat", false) == true) continue
                        val sRemId = sExtra?.optString("reminderId", "") ?: ""
                        if (sRemId.isEmpty() || sRemId == reminderId) continue
                        val atStr = sJson.optJSONObject("schedule")?.optString("at", "") ?: ""
                        val dueMs = if (atStr.isNotEmpty()) {
                            try { sdfIso.parse(atStr)?.time ?: 0L } catch (e: Exception) { 0L }
                        } else {
                            sExtra?.optLong("dueTimestamp", 0L) ?: 0L
                        }
                        if (dueMs > 0L && kotlin.math.abs(dueMs - nowMs) <= 45_000L) {
                            appendCandidateToBundle(sId, sJson)
                        }
                    }

                    if (bundleArr.length() >= 2) {
                        extraObj.put("bundledReminders", bundleArr)
                        notificationJson.put("extra", extraObj)
                    }
                }
            } catch (e: Exception) {
            }
        }

        val isInsistentAlarm = id != Int.MIN_VALUE && (notification.flags and Notification.FLAG_INSISTENT) != 0
        val appInForeground = LocalNotificationsPlugin.isAppInForeground(context)
        val inPhoneCall = YaadAlarmPopupActivity.isPhoneCallActiveOrRinging(context)

        if (isInsistentAlarm && inPhoneCall) {
            // Phone is currently ringing or in an active call:
            // Do NOT play insistent alarm audio over the phone call and do NOT launch the full-screen activity on top of the dialer.
            // Post the status bar notification quietly and suspend the full-screen popup so it automatically launches when the call ends!
            notification.flags = notification.flags and Notification.FLAG_INSISTENT.inv()
            notification.fullScreenIntent = null
            LocalNotificationsPlugin.fireReceived(notificationJson)
            notificationManager.notify(id, notification)
            YaadAlarmPopupActivity.suspendTimedReminderForPhoneCall(
                context,
                id,
                notificationJson.toString(),
                60_000L,
                false
            )
            if (!rescheduleNotificationIfNeeded(context, intent, id)) {
                storage.deleteNotification(id.toString())
            }
            return
        }

        val wasScreenOffBeforeWake = !YaadAlarmPopupActivity.isScreenCurrentlyInteractive(context) ||
            YaadGeofenceService.isInScreenOffSession
        if (isInsistentAlarm && !appInForeground) {
            acquireScreenWakeLock(context, wasScreenOffBeforeWake)
            try {
                notificationManager.cancel(id)
            } catch (e: Exception) {
            }
        }

        // Launch full-screen popup cleanly without emitting an IMPORTANCE_HIGH heads-up banner over it;
        // post ONLY a quiet IMPORTANCE_LOW shade notification if the full-screen card is showing (or high-importance fallback if launch fails).
        LocalNotificationsPlugin.fireReceived(notificationJson)
        if (appInForeground && reminderId.isNotEmpty()) {
            val safeRemId = reminderId.replace("'", "").replace("\\\\", "")
            val bundledJsArrayLiteral = bundledReminderIdsJs.joinToString(",") {
                "'" + it.replace("'", "").replace("\\\\", "") + "'"
            }
            LocalNotificationsPlugin.evaluateJsInWebView(
                "window.dispatchEvent(new CustomEvent('yaad:native-reminder-due', { detail: { reminderId: '\$safeRemId', notificationId: \$id, bundledReminderIds: [\$bundledJsArrayLiteral] } }));"
            )
        }
        if (appInForeground) {
            notification.fullScreenIntent = null
        }
        if (!isInsistentAlarm) {
            notificationManager.notify(id, notification)
        } else {
            scheduleMuteAfterOneMinute(context, id, notificationJson.toString())
            if (!appInForeground) {
                YaadAlarmPopupActivity.launch(
                    context,
                    id,
                    notificationJson.toString(),
                    wakeScreenOnce = true,
                    forceScreenOffDuration = wasScreenOffBeforeWake
                )
                val appCtx = context.applicationContext
                val notifIdVal = id
                val rawSrc = notificationJson.toString()
                Handler(Looper.getMainLooper()).postDelayed({
                    try {
                        if (YaadAlarmPopupActivity.wasNotificationRecentlyHandled(notifIdVal)) {
                            return@postDelayed
                        }
                        if (LocalNotificationsPlugin.isAppInForeground(appCtx) && !YaadGeofenceService.isScreenOffOrLockedStatic(appCtx)) {
                            return@postDelayed
                        }
                        if (YaadAlarmPopupActivity.isShowingAnyPopup() && !YaadAlarmPopupActivity.isMinimizedBubbleActive()) {
                            LocalNotificationManager.repostAsQuietTimedShadeNotification(appCtx, notifIdVal, rawSrc)
                        } else {
                            NotificationManagerCompat.from(appCtx).notify(notifIdVal, notification)
                        }
                    } catch (e: Exception) {
                    }
                }, 650L)
            }
        }
        if (!rescheduleNotificationIfNeeded(context, intent, id)) {
            storage.deleteNotification(id.toString())
        }
    }

    private fun acquireScreenWakeLock(context: Context, wasScreenOff: Boolean = false) {
        try {
            val pm = context.getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
            @Suppress("DEPRECATION")
            val wl = pm.newWakeLock(
                PowerManager.SCREEN_BRIGHT_WAKE_LOCK or
                    PowerManager.ACQUIRE_CAUSES_WAKEUP or
                    PowerManager.ON_AFTER_RELEASE,
                "yaad:timedReminderScreenWakeUp"
            )
            wl.setReferenceCounted(false)
            val durMs = if (wasScreenOff) YaadAlarmPopupActivity.TIMED_SCREEN_OFF_KEEP_AWAKE_MS else YaadAlarmPopupActivity.SCREEN_ON_KEEP_AWAKE_MS
            wl.acquire(durMs)
        } catch (e: Exception) {
        }
    }

    private fun scheduleMuteAfterOneMinute(context: Context, id: Int, sourceJson: String?) {
        try {
            val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
            val muteIntent = Intent(context, NotificationDismissReceiver::class.java)
            muteIntent.putExtra(LocalNotificationManager.NOTIFICATION_INTENT_KEY, id)
            muteIntent.putExtra(LocalNotificationManager.ACTION_INTENT_KEY, "mute_after_1m")
            muteIntent.putExtra("yaad_schedule_15m_repeat", true)
            if (sourceJson != null) {
                muteIntent.putExtra(LocalNotificationManager.NOTIFICATION_OBJ_INTENT_KEY, sourceJson)
            }
            var flags = PendingIntent.FLAG_UPDATE_CURRENT
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                flags = flags or PendingIntent.FLAG_MUTABLE
            }
            val pi = PendingIntent.getBroadcast(context, id + 500000, muteIntent, flags)
            val triggerAt = System.currentTimeMillis() + 60_000L
            val canExact = Build.VERSION.SDK_INT < Build.VERSION_CODES.S || alarmManager.canScheduleExactAlarms()
            if (canExact) {
                alarmManager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, pi)
            } else {
                alarmManager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, pi)
            }
        } catch (e: Exception) {
            Logger.error(Logger.tags("LN"), "Failed to schedule 1m mute timer in publisher", e)
        }
    }

    private fun cancelPreviousActiveNotificationsForReminder(
        storage: NotificationStorage,
        notificationManager: NotificationManager,
        currentId: Int,
        reminderId: String
    ) {
        try {
            val relatedIds = HashSet<Int>()
            var hash = 0
            for (i in 0 until reminderId.length) {
                hash = (hash * 31 + reminderId[i].code) and 0x7fffffff
            }
            val rawBaseId = if (hash == 0) 1 else hash
            val modBaseId = (hash % 600000000) + 1
            for (bId in listOf(rawBaseId, modBaseId)) {
                relatedIds.add(bId)
                for (index in 0 until 25) {
                    relatedIds.add(((bId.toLong() + 1000L + index.toLong() + 1L) % 600000000L).toInt() + 1)
                    relatedIds.add(((bId.toLong() + 1000L + index.toLong() + 1L) % 2147483647L).toInt())
                }
            }

            for (active in notificationManager.activeNotifications) {
                val activeId = active.id
                if (activeId == currentId) continue
                if (relatedIds.contains(activeId)) {
                    notificationManager.cancel(activeId)
                    continue
                }
                val savedJson = storage.getSavedNotificationAsJSObject(activeId.toString())
                val savedRemId = savedJson?.optJSONObject("extra")?.optString("reminderId", "") ?: ""
                if (savedRemId == reminderId) {
                    notificationManager.cancel(activeId)
                }
            }
        } catch (e: Exception) {
            Logger.error(Logger.tags("LN"), "Failed to cancel previous active notifications for reminder", e)
        }
    }

    private fun rescheduleNotificationIfNeeded(context: Context, intent: Intent, id: Int): Boolean {
        val dateString = intent.getStringExtra(CRON_KEY) ?: return false

        val date = DateMatch.fromMatchString(dateString)
        val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager

        val trigger = date.nextTrigger(Date())
        val clone = intent.clone() as Intent
        var flags = PendingIntent.FLAG_CANCEL_CURRENT
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            flags = flags or PendingIntent.FLAG_MUTABLE
        }
        val pendingIntent = PendingIntent.getBroadcast(context, id, clone, flags)
        val storedNotification = NotificationStorage(context).getSavedNotificationAsJSObject(id.toString())
        val wantsExact = storedNotification?.getBoolean("isExactNotification", true) ?: true
        val canExact = Build.VERSION.SDK_INT < Build.VERSION_CODES.S || alarmManager.canScheduleExactAlarms()
        if (wantsExact && canExact) {
            try {
                val showIntent = Intent(context, YaadAlarmPopupActivity::class.java).apply {
                    this.flags = Intent.FLAG_ACTIVITY_NEW_TASK or
                        Intent.FLAG_ACTIVITY_SINGLE_TOP or
                        Intent.FLAG_ACTIVITY_CLEAR_TOP or
                        Intent.FLAG_ACTIVITY_EXCLUDE_FROM_RECENTS
                    putExtra(LocalNotificationManager.NOTIFICATION_INTENT_KEY, id)
                    putExtra("yaad_wake_screen_once", true)
                }
                var showFlags = PendingIntent.FLAG_UPDATE_CURRENT
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    showFlags = showFlags or PendingIntent.FLAG_IMMUTABLE
                }
                val showPi = PendingIntent.getActivity(context, id + 800000, showIntent, showFlags)
                alarmManager.setAlarmClock(AlarmManager.AlarmClockInfo(trigger, showPi), pendingIntent)
            } catch (e: Exception) {
                alarmManager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, trigger, pendingIntent)
            }
        } else {
            if (wantsExact) {
                Logger.warn("Capacitor/LocalNotification", "Exact alarms not allowed in user settings.  Notification scheduled with non-exact alarm.")
            }
            alarmManager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, trigger, pendingIntent)
        }
        val sdf = SimpleDateFormat("yyyy/MM/dd HH:mm:ss")
        Logger.debug(Logger.tags("LN"), "notification " + id + " will next fire at " + sdf.format(Date(trigger)))
        return true
    }

    companion object {
        const val NOTIFICATION_KEY = "NotificationPublisher.notification"
        const val CRON_KEY = "NotificationPublisher.cron"
    }
}
`;

// 5. Patch NotificationChannelManager.kt to use AudioAttributes.USAGE_NOTIFICATION so notification sound uses the Phone Notification volume stream
const channelManagerPath = path.join(pluginDir, 'NotificationChannelManager.kt');
let channelManagerContent = fs.readFileSync(channelManagerPath, 'utf8');
if (channelManagerContent.includes('.setUsage(AudioAttributes.USAGE_ALARM)')) {
  channelManagerContent = channelManagerContent.replaceAll(
    '.setUsage(AudioAttributes.USAGE_ALARM)',
    '.setUsage(AudioAttributes.USAGE_NOTIFICATION)'
  );
}
if (!channelManagerContent.includes('.setUsage(AudioAttributes.USAGE_NOTIFICATION)')) {
  console.error(
    `[patch-capacitor-notifications] ERROR in NotificationChannelManager.kt: AudioAttributes.USAGE_NOTIFICATION could not be configured.`
  );
  process.exit(1);
}

// 6. Patch NotificationDismissReceiver.kt:
// - Handle "body_tap_noop" (do nothing so tapping notification body never opens app or dismisses notification)
// - Handle "mute_after_1m" (stop insistent alarm audio after 60 seconds while keeping notification & action buttons pinned at top of shade and advancing reminder due time by +15m)
// - Re-post swiped ongoing notifications up to 3 times (preventing accidental swipe dismissal while allowing 4th-swipe emergency escape if ROM hides buttons)
// - Cancel all related notifications (active + scheduled) when an explicit action button is clicked
// - Record exact actionTimestamp and snoozedUntil timestamp so background Snooze syncs accurately when app opens later
const dismissReceiverContent = `package com.capacitorjs.plugins.localnotifications

import android.app.AlarmManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.RemoteInput
import com.getcapacitor.CapConfig
import com.getcapacitor.JSObject
import com.getcapacitor.Logger
import java.util.Date

/**
 * Receiver called when a notification is swiped, muted after 1 minute, or when a background action button (Done, Snooze, Dismiss/Stop) is clicked.
 */
class NotificationDismissReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent) {
        val intExtra = intent.getIntExtra(LocalNotificationManager.NOTIFICATION_INTENT_KEY, Int.MIN_VALUE)
        if (intExtra == Int.MIN_VALUE) {
            Logger.error(Logger.tags("LN"), "Invalid notification operation", null)
            return
        }

        val actionId = intent.getStringExtra(LocalNotificationManager.ACTION_INTENT_KEY) ?: "swipe_dismiss"
        if (actionId == "body_tap_noop") {
            return
        }

        val storage = NotificationStorage(context)
        val prefs = context.getSharedPreferences("YAAD_BG_NOTIFICATION_ACTIONS", Context.MODE_PRIVATE)
        val swipeKey = "swipe_count_\$intExtra"

        var requestJson: JSObject? = null
        val notificationJsonString = intent.getStringExtra(LocalNotificationManager.NOTIFICATION_OBJ_INTENT_KEY)
        if (notificationJsonString != null) {
            try {
                requestJson = JSObject(notificationJsonString)
            } catch (e: Exception) {
            }
        }
        if (requestJson == null) {
            requestJson = storage.getSavedNotificationAsJSObject(intExtra.toString())
        }
        val reminderId = requestJson?.optJSONObject("extra")?.optString("reminderId", "") ?: ""

        // After 1 minute of continuous alarm ringing without user reaction, silence audio,
        // keep notification pinned quietly at top of shade, and schedule +15m repeat alarm.
        if (actionId == "dismiss_popup_only") {
            YaadAlarmPopupActivity.stopAllTimedReminderAudio(context)
            YaadAlarmPopupActivity.dismissIfMatching(intExtra)
            LocalNotificationsPlugin.stopActiveMediaPlayer()
            return
        }

        if (actionId == "mute_after_1m") {
            val shouldSchedule15mRepeat = intent.getBooleanExtra("yaad_schedule_15m_repeat", false)
            YaadAlarmPopupActivity.stopAllTimedReminderAudio(context)
            YaadAlarmPopupActivity.onReminderAudioMutedAfterOneMinute(intExtra)
            LocalNotificationsPlugin.stopActiveMediaPlayer()

            if (requestJson != null) {
                try {
                    if (YaadAlarmPopupActivity.isShowingAnyPopup() && !YaadAlarmPopupActivity.isMinimizedBubbleActive()) {
                        LocalNotificationManager.repostAsQuietTimedShadeNotification(context, intExtra, requestJson.toString())
                    } else {
                        val silentJson = JSObject(requestJson.toString())
                        silentJson.put("id", intExtra)
                        silentJson.put("channelId", "yaad_channel_v3_silent")
                        silentJson.remove("sound")
                        silentJson.remove("schedule")
                        val silentNotif = LocalNotification.buildNotificationFromJSObject(silentJson)
                        val silentManager = LocalNotificationManager(storage, null, context, CapConfig.loadDefault(context))
                        silentManager.repostDeliveredAsSilentPinned(silentNotif)
                    }
                } catch (e: Exception) {
                    Logger.error(Logger.tags("LN"), "Failed to silence pinned notification in-place", e)
                }
            }

            val currentAutoRepeatCount = requestJson?.optJSONObject("extra")?.optInt("autoRepeatCount", 0) ?: 0
            if (!shouldSchedule15mRepeat || currentAutoRepeatCount >= 4) {
                return
            }

            val nowMs = System.currentTimeMillis()
            val muteGuardKey = "muted_1m_ts_\$intExtra"
            val prevMuteTs = prefs.getLong(muteGuardKey, 0L)
            if (nowMs - prevMuteTs < 30_000L) {
                return
            }
            prefs.edit().putLong(muteGuardKey, nowMs).apply()

            try {
                val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
                val muteIntent = Intent(context, NotificationDismissReceiver::class.java)
                var muteFlags = PendingIntent.FLAG_NO_CREATE
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    muteFlags = muteFlags or PendingIntent.FLAG_MUTABLE
                }
                val mutePi = PendingIntent.getBroadcast(context, intExtra + 500000, muteIntent, muteFlags)
                if (mutePi != null) {
                    alarmManager.cancel(mutePi)
                    mutePi.cancel()
                }
            } catch (e: Exception) {
            }

            val nextAutoRepeatCount = currentAutoRepeatCount + 1
            val repeatAtMs = nowMs + 15L * 60L * 1000L
            val dataJson = JSObject()
            dataJson.put("actionId", "mute_after_1m")
            dataJson.put("actionTimestamp", nowMs)
            dataJson.put("snoozedUntil", repeatAtMs)
            dataJson.put("autoRepeatCount", nextAutoRepeatCount)
            if (requestJson != null) {
                dataJson.put("notification", requestJson)
            } else {
                val fallbackNotif = JSObject()
                fallbackNotif.put("id", intExtra)
                dataJson.put("notification", fallbackNotif)
            }

            val dispatched = LocalNotificationsPlugin.fireActionPerformed(dataJson)
            if (!dispatched) {
                LocalNotificationsPlugin.queueBackgroundAction(context, dataJson)
                if (requestJson != null) {
                    try {
                        val repeatJson = JSObject(requestJson.toString())
                        val baseId = if (reminderId.isNotEmpty()) computeBaseId(reminderId) else intExtra
                        var slotIndex = ((repeatAtMs / 60_000L) % 25L).toInt()
                        var repeatNotifId = (((baseId.toLong() + 1000L + slotIndex.toLong() + 1L) % 600000000L).toInt() + 1)
                        if (repeatNotifId == intExtra) {
                            slotIndex = (slotIndex + 1) % 25
                            repeatNotifId = (((baseId.toLong() + 1000L + slotIndex.toLong() + 1L) % 600000000L).toInt() + 1)
                        }
                        repeatJson.put("id", repeatNotifId)
                        val extraObj = repeatJson.optJSONObject("extra") ?: org.json.JSONObject()
                        extraObj.put("isRepeat", false)
                        extraObj.put("isAutoRepeat", true)
                        extraObj.put("autoRepeatCount", nextAutoRepeatCount)
                        extraObj.put("dueTimestamp", repeatAtMs)
                        repeatJson.put("extra", extraObj)
                        val currentChannel = repeatJson.optString("channelId", "")
                        if (currentChannel == "yaad_channel_v3_silent" || currentChannel == "yaad_channel_v2_silent" || currentChannel.isEmpty()) {
                            repeatJson.put("channelId", resolveOriginalSoundChannel(extraObj))
                        }
                        val sdf = java.text.SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", java.util.Locale.US)
                        sdf.timeZone = java.util.TimeZone.getTimeZone("UTC")
                        val scheduleObj = JSObject()
                        scheduleObj.put("at", sdf.format(Date(repeatAtMs)))
                        scheduleObj.put("allowWhileIdle", true)
                        repeatJson.put("schedule", scheduleObj)

                        val localNotif = LocalNotification.buildNotificationFromJSObject(repeatJson)
                        val manager = LocalNotificationManager(storage, null, context, CapConfig.loadDefault(context))
                        manager.schedule(null, listOf(localNotif))
                        storage.appendNotifications(listOf(localNotif))
                    } catch (e: Exception) {
                        Logger.error(Logger.tags("LN"), "Failed to schedule native 15m unanswered repeat", e)
                    }
                }
            }
            return
        }

        // If user swiped the notification from the notification shade, do not re-emit a heads-up banner.
        if (actionId == "swipe_dismiss") {
            prefs.edit().remove(swipeKey).apply()
            val existing = storage.getSavedNotification(intExtra.toString())
            if (LocalNotificationManager.isSafeToForget(existing)) {
                storage.deleteNotification(intExtra.toString())
            }
            return
        }

        // Explicit background action button clicked (done, complete, snooze, stop, dismiss) — NEVER launch MainActivity!
        prefs.edit().remove(swipeKey).apply()
        YaadAlarmPopupActivity.markNotificationRecentlyHandled(intExtra)
        YaadAlarmPopupActivity.stopAllTimedReminderAudio(context)
        YaadAlarmPopupActivity.clearSuspendedPopupForNotification(context, intExtra)
        YaadAlarmPopupActivity.dismissIfMatching(intExtra)
        val notificationManager = NotificationManagerCompat.from(context)
        notificationManager.cancel(intExtra)

        // Cancel all repeating notifications, mute timers, and scheduled alarms associated with this reminder
        cancelAllRelatedNotifications(context, storage, notificationManager, intExtra, reminderId)

        val actionTimeMs = System.currentTimeMillis()
        val snoozeMinutes = intent.getIntExtra("yaad_snooze_minutes", 15).coerceIn(5, 120)
        val snoozedUntilMs = actionTimeMs + snoozeMinutes.toLong() * 60L * 1000L

        val dataJson = JSObject()
        val results = RemoteInput.getResultsFromIntent(intent)
        if (results != null) {
            val input = results.getCharSequence(LocalNotificationManager.REMOTE_INPUT_KEY)
            dataJson.put("inputValue", input?.toString())
        }
        dataJson.put("actionId", actionId)
        dataJson.put("actionTimestamp", actionTimeMs)
        if (actionId == "snooze") {
            dataJson.put("snoozedUntil", snoozedUntilMs)
            dataJson.put("snoozeMinutes", snoozeMinutes)
        }
        if (requestJson != null) {
            dataJson.put("notification", requestJson)
        } else {
            val fallbackNotif = JSObject()
            fallbackNotif.put("id", intExtra)
            dataJson.put("notification", fallbackNotif)
        }

        val dispatched = LocalNotificationsPlugin.fireActionPerformed(dataJson)
        if (!dispatched) {
            // App WebView is not currently active: queue action for next app open
            LocalNotificationsPlugin.queueBackgroundAction(context, dataJson)

            // If user tapped Snooze while app was closed/backgrounded, natively schedule the snoozed notification for 15 minutes later
            if (actionId == "snooze" && requestJson != null) {
                try {
                    val snoozedJson = JSObject(requestJson.toString())
                    if (reminderId.isNotEmpty()) {
                        val baseId = computeBaseId(reminderId)
                        snoozedJson.put("id", baseId)
                    }
                    val origTitle = snoozedJson.getString("title") ?: ""
                    if (origTitle.startsWith("⏰ تکرار آلارم: ")) {
                        snoozedJson.put("title", origTitle.replaceFirst("⏰ تکرار آلارم: ", "🔔 یادآور: "))
                    }
                    // Ensure snoozed notification rings again on its original sound channel rather than silent channel
                    val currentChannel = snoozedJson.optString("channelId", "")
                    if (currentChannel == "yaad_channel_v3_silent" || currentChannel == "yaad_channel_v2_silent" || currentChannel.isEmpty()) {
                        snoozedJson.put("channelId", resolveOriginalSoundChannel(snoozedJson.optJSONObject("extra")))
                    }
                    val sdf = java.text.SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", java.util.Locale.US)
                    sdf.timeZone = java.util.TimeZone.getTimeZone("UTC")
                    val scheduleObj = JSObject()
                    scheduleObj.put("at", sdf.format(Date(snoozedUntilMs)))
                    scheduleObj.put("allowWhileIdle", true)
                    snoozedJson.put("schedule", scheduleObj)

                    val localNotif = LocalNotification.buildNotificationFromJSObject(snoozedJson)
                    val manager = LocalNotificationManager(storage, null, context, CapConfig.loadDefault(context))
                    manager.schedule(null, listOf(localNotif))
                    storage.appendNotifications(listOf(localNotif))
                } catch (e: Exception) {
                    Logger.error(Logger.tags("LN"), "Failed to schedule native background snooze", e)
                }
            }
        }
    }

    private fun resolveOriginalSoundChannel(extraObj: org.json.JSONObject?): String {
        val volume = extraObj?.optDouble("volume", 0.85) ?: 0.85
        val vibrationEnabled = extraObj?.optBoolean("vibrationEnabled", true) ?: true
        if (volume <= 0.01) {
            return if (vibrationEnabled) "yaad_channel_v3_vibrate_only" else "yaad_channel_v3_silent"
        }
        val rawSound = extraObj?.optString("sound", "digital_beep") ?: "digital_beep"
        val normalized = rawSound.replace("-", "_").substringBeforeLast(".")
        val key = when (normalized) {
            "digital_beep", "radar", "marimba", "morning_chime", "urgent_bell", "beep",
            "zen_bowl", "soft_harp", "ocean_drop", "wind_chimes", "warm_pad", "calm_piano" -> normalized
            else -> "digital_beep"
        }
        return if (vibrationEnabled) "yaad_channel_v3_\$key" else "yaad_channel_v3_\${key}_novib"
    }

    private fun computeBaseId(reminderId: String): Int {
        var hash = 0
        for (i in 0 until reminderId.length) {
            hash = (hash * 31 + reminderId[i].code) and 0x7fffffff
        }
        return (hash % 600000000) + 1
    }

    private fun cancelAllRelatedNotifications(
        context: Context,
        storage: NotificationStorage,
        notificationManager: NotificationManagerCompat,
        primaryId: Int,
        reminderId: String
    ) {
        val idsToCancel = HashSet<Int>()
        idsToCancel.add(primaryId)

        // Also compute deterministic baseId (both modulo 600M and raw legacy hash) and 25 repeat IDs if reminderId is present
        if (reminderId.isNotEmpty()) {
            var hash = 0
            for (i in 0 until reminderId.length) {
                hash = (hash * 31 + reminderId[i].code) and 0x7fffffff
            }
            val modBaseId = (hash % 600000000) + 1
            val rawBaseId = if (hash == 0) 1 else hash
            for (bId in listOf(modBaseId, rawBaseId)) {
                idsToCancel.add(bId)
                for (index in 0 until 25) {
                    idsToCancel.add(((bId.toLong() + 1000L + index.toLong() + 1L) % 600000000L).toInt() + 1)
                    idsToCancel.add(((bId.toLong() + 1000L + index.toLong() + 1L) % 2147483647L).toInt())
                }
            }
        }

        // Check all saved notifications in storage for matching reminderId
        for (savedIdStr in storage.getSavedNotificationIds()) {
            val savedId = savedIdStr.toIntOrNull() ?: continue
            val savedJson = storage.getSavedNotificationAsJSObject(savedIdStr)
            val savedRemId = savedJson?.optJSONObject("extra")?.optString("reminderId", "") ?: ""
            if (reminderId.isNotEmpty() && savedRemId == reminderId) {
                idsToCancel.add(savedId)
            }
        }

        // Also check active status bar notifications
        try {
            val sysNotifManager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            if (sysNotifManager != null && reminderId.isNotEmpty()) {
                for (active in sysNotifManager.activeNotifications) {
                    val savedJson = storage.getSavedNotificationAsJSObject(active.id.toString())
                    val savedRemId = savedJson?.optJSONObject("extra")?.optString("reminderId", "") ?: ""
                    if (savedRemId == reminderId) {
                        idsToCancel.add(active.id)
                    }
                }
            }
        } catch (e: Exception) {
        }

        val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        var flags = PendingIntent.FLAG_NO_CREATE
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            flags = flags or PendingIntent.FLAG_MUTABLE
        }

        val prefs = context.getSharedPreferences("YAAD_BG_NOTIFICATION_ACTIONS", Context.MODE_PRIVATE)
        val prefsEditor = prefs.edit()

        for (id in idsToCancel) {
            notificationManager.cancel(id)
            prefsEditor.remove("swipe_count_\$id")
            prefsEditor.remove("muted_1m_ts_\$id")
            val alarmIntent = Intent(context, TimedNotificationPublisher::class.java)
            val pi = PendingIntent.getBroadcast(context, id, alarmIntent, flags)
            if (pi != null) {
                alarmManager.cancel(pi)
                pi.cancel()
            }
            val muteIntent = Intent(context, NotificationDismissReceiver::class.java)
            val mutePi = PendingIntent.getBroadcast(context, id + 500000, muteIntent, flags)
            if (mutePi != null) {
                alarmManager.cancel(mutePi)
                mutePi.cancel()
            }
            storage.deleteNotification(id.toString())
        }
        prefsEditor.apply()
    }
}
`;

// 6b. Patch LocalNotificationRestoreReceiver.kt to also restore YaadGeofenceService on boot / package update / service restart
// and reconcile scheduled reminder timestamps when the phone's timezone or clock changes (travel / DST stability)
const restoreReceiverPath = path.join(pluginDir, 'LocalNotificationRestoreReceiver.kt');
const restoreReceiverContent = `package com.capacitorjs.plugins.localnotifications

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.UserManager
import com.getcapacitor.CapConfig
import java.util.Date
import java.util.TimeZone

class LocalNotificationRestoreReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == YaadAlarmPopupActivity.ACTION_ALARM_CLOCK_LAUNCH_POPUP) {
            try {
                YaadAlarmPopupActivity.launchFromAlarmBroadcast(context.applicationContext, intent)
            } catch (e: Exception) {
            }
            return
        }
        val um = context.getSystemService(UserManager::class.java)
        if (um == null || !um.isUserUnlocked) return

        try {
            YaadGeofenceService.ensureServiceState(context.applicationContext)
        } catch (e: Exception) {
        }
        if (intent.action == YaadGeofenceService.ACTION_RESTART_GEOFENCE_SERVICE) {
            return
        }

        val isTimeOrTzChange =
            intent.action == Intent.ACTION_TIMEZONE_CHANGED ||
            intent.action == Intent.ACTION_TIME_CHANGED

        val storage = NotificationStorage(context)
        val ids = storage.getSavedNotificationIds()
        val currentTz = TimeZone.getDefault()

        val notifications = ArrayList<LocalNotification>(ids.size)
        val updatedNotifications = ArrayList<LocalNotification>()
        for (id in ids) {
            val notification = storage.getSavedNotification(id) ?: continue
            val savedJsObj = storage.getSavedNotificationAsJSObject(id)
            val extraObj = savedJsObj?.optJSONObject("extra")
            if (extraObj?.optBoolean("isRepeat", false) == true) {
                storage.deleteNotification(id)
                continue
            }

            val schedule = notification.schedule
            if (schedule == null) {
                // Never restore schedule-less notifications on boot/time change (prevents spurious ghost notifications!)
                storage.deleteNotification(id)
                continue
            }
            if (schedule.isPerpetual() && notification.cancelled) {
                storage.deleteNotification(id)
                continue
            }
            var at = schedule.at
            if (at == null) {
                if (!schedule.isPerpetual()) {
                    storage.deleteNotification(id)
                    continue
                }
            } else {
                // Reconcile local wall-clock hour when user travels across timezones or DST changes.
                // Note: JS Date.getTimezoneOffset() uses (UTC - Local), whereas Java TimeZone.getOffset() uses (Local - UTC).
                if (savedJsObj != null && extraObj != null) {
                    val currentJavaOffsetMins = currentTz.getOffset(at.time) / 60000
                    val savedTimeZoneId = extraObj.optString("scheduledTimeZone", "")
                    var deltaMins = 0
                    var shouldPersistMeta = false

                    if (extraObj.has("scheduledTzOffsetJavaMinutes")) {
                        val savedJavaOffsetMins = extraObj.optInt("scheduledTzOffsetJavaMinutes", Int.MIN_VALUE)
                        if (savedJavaOffsetMins != Int.MIN_VALUE) {
                            deltaMins = savedJavaOffsetMins - currentJavaOffsetMins
                            shouldPersistMeta = deltaMins != 0
                        }
                    } else if (extraObj.has("scheduledTzOffsetMinutes")) {
                        // Legacy notification stored before scheduledTzOffsetJavaMinutes was introduced:
                        // Never shift if we are still in the same IANA timezone; otherwise derive Java offset safely.
                        if (savedTimeZoneId.isNotEmpty() && savedTimeZoneId == currentTz.id) {
                            deltaMins = 0
                            shouldPersistMeta = true
                        } else if (isTimeOrTzChange && savedTimeZoneId.isNotEmpty()) {
                            val savedTz = TimeZone.getTimeZone(savedTimeZoneId)
                            val savedJavaOffsetMins = savedTz.getOffset(at.time) / 60000
                            deltaMins = savedJavaOffsetMins - currentJavaOffsetMins
                            shouldPersistMeta = true
                        } else if (isTimeOrTzChange) {
                            val legacyJsOffsetMins = extraObj.optInt("scheduledTzOffsetMinutes", Int.MIN_VALUE)
                            if (legacyJsOffsetMins != Int.MIN_VALUE) {
                                val savedJavaOffsetMins = -legacyJsOffsetMins
                                deltaMins = savedJavaOffsetMins - currentJavaOffsetMins
                                shouldPersistMeta = true
                            }
                        }
                    }

                    if (shouldPersistMeta) {
                        if (deltaMins != 0) {
                            val shiftedMs = at.time + (deltaMins.toLong() * 60_000L)
                            at = Date(shiftedMs)
                            schedule.at = at
                            notification.schedule = schedule
                            val schedJsObj = savedJsObj.optJSONObject("schedule")
                            if (schedJsObj != null) {
                                val sdfUtc = java.text.SimpleDateFormat(LocalNotificationSchedule.JS_DATE_FORMAT, java.util.Locale.US)
                                sdfUtc.timeZone = TimeZone.getTimeZone("UTC")
                                schedJsObj.put("at", sdfUtc.format(at))
                                savedJsObj.put("schedule", schedJsObj)
                            }
                        }
                        extraObj.put("scheduledTzOffsetJavaMinutes", currentJavaOffsetMins)
                        extraObj.put("scheduledTzOffsetMinutes", -currentJavaOffsetMins)
                        extraObj.put("scheduledTimeZone", currentTz.id)
                        savedJsObj.put("extra", extraObj)
                        notification.source = savedJsObj.toString()
                        updatedNotifications.add(notification)
                    }
                }

                // Never fire expired past notifications on boot or time change!
                if (!schedule.isPerpetual() && at.before(Date())) {
                    storage.deleteNotification(id)
                    continue
                }
            }

            notifications.add(notification)
        }

        if (updatedNotifications.isNotEmpty()) {
            storage.appendNotifications(updatedNotifications)
        }

        val config = CapConfig.loadDefault(context)
        val localNotificationManager = LocalNotificationManager(storage, null, context, config)
        localNotificationManager.schedule(null, notifications)
    }
}
`;

// 7. Patch LocalNotificationsPlugin.kt to add:
// - Permission aliases (microphone, camera, location) & full Android OS permission checking (display, microphone, camera, location, storage)
// - Stale notification purge on load() before LegacyNotificationMigrator runs
// - Cold-start launch intent handling so tapping "Edit" button when app is closed still delivers localNotificationActionPerformed
// - fireActionPerformed, handleOnResume flush, and deduplicated background action queue
const pluginPath = path.join(pluginDir, 'LocalNotificationsPlugin.kt');
let pluginContent = fs.readFileSync(pluginPath, 'utf8');

const origPluginAnnotation = `@CapacitorPlugin(
    name = "LocalNotifications",
    permissions = [
        Permission(strings = [Manifest.permission.POST_NOTIFICATIONS], alias = LocalNotificationsPlugin.LOCAL_NOTIFICATIONS)
    ]
)`;

const patchedPluginAnnotation = `@CapacitorPlugin(
    name = "LocalNotifications",
    permissions = [
        Permission(strings = [Manifest.permission.POST_NOTIFICATIONS], alias = LocalNotificationsPlugin.LOCAL_NOTIFICATIONS),
        Permission(strings = [Manifest.permission.RECORD_AUDIO], alias = "microphone"),
        Permission(strings = [Manifest.permission.CAMERA], alias = "camera"),
        Permission(strings = [Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION], alias = "location")
    ]
)`;

pluginContent = applyPatchOrVerify(
  pluginContent,
  'LocalNotificationsPlugin.kt',
  '@CapacitorPlugin permissions aliases (microphone, camera, location)',
  origPluginAnnotation,
  patchedPluginAnnotation,
  'Permission(strings = [Manifest.permission.RECORD_AUDIO], alias = "microphone")'
);

const origPluginLoad = `        LegacyNotificationMigrator.run(context, notificationStorage, manager)
    }`;

const legacyPluginLoad = `        LegacyNotificationMigrator.run(context, notificationStorage, manager)
        flushQueuedBackgroundActions()
    }

    private fun flushQueuedBackgroundActions() {
        try {
            val prefs = context.getSharedPreferences(BG_ACTION_PREFS, Context.MODE_PRIVATE)
            val raw = prefs.getString(BG_ACTION_KEY, null) ?: return
            prefs.edit().remove(BG_ACTION_KEY).apply()
            val arr = JSONArray(raw)
            for (i in 0 until arr.length()) {
                val itemStr = arr.optString(i, null) ?: continue
                val itemJson = JSObject(itemStr)
                notifyListeners("localNotificationActionPerformed", itemJson, true)
            }
        } catch (e: Exception) {
        }
    }`;

const legacyPluginLoadV2 = `        LegacyNotificationMigrator.run(context, notificationStorage, manager)
        flushQueuedBackgroundActions()
    }

    override fun handleOnResume() {
        super.handleOnResume()
        flushQueuedBackgroundActions()
    }

    private fun flushQueuedBackgroundActions() {
        try {
            val prefs = context.getSharedPreferences(BG_ACTION_PREFS, Context.MODE_PRIVATE)
            val raw = prefs.getString(BG_ACTION_KEY, null) ?: return
            prefs.edit().remove(BG_ACTION_KEY).apply()
            val arr = JSONArray(raw)
            for (i in 0 until arr.length()) {
                val itemStr = arr.optString(i, null) ?: continue
                val itemJson = JSObject(itemStr)
                notifyListeners("localNotificationActionPerformed", itemJson, true)
            }
        } catch (e: Exception) {
        }
    }`;

const legacyPluginLoadV3 = `        purgeStaleOneShotNotifications()
        LegacyNotificationMigrator.run(context, notificationStorage, manager)
        flushQueuedBackgroundActions()
    }

    private fun purgeStaleOneShotNotifications() {
        try {
            val now = System.currentTimeMillis()
            for (n in notificationStorage.getSavedNotifications()) {
                val id = n.id ?: continue
                val sched = n.schedule ?: continue
                val atDate = sched.at ?: continue
                if (!sched.isPerpetual() && atDate.time < now - 60000L) {
                    notificationStorage.deleteNotification(id.toString())
                }
            }
        } catch (e: Exception) {
        }
    }

    override fun handleOnResume() {
        super.handleOnResume()
        flushQueuedBackgroundActions()
    }

    private fun flushQueuedBackgroundActions() {
        try {
            val prefs = context.getSharedPreferences(BG_ACTION_PREFS, Context.MODE_PRIVATE)
            val raw = prefs.getString(BG_ACTION_KEY, null) ?: return
            prefs.edit().remove(BG_ACTION_KEY).apply()
            val arr = JSONArray(raw)
            for (i in 0 until arr.length()) {
                val itemStr = arr.optString(i, null) ?: continue
                val itemJson = JSObject(itemStr)
                notifyListeners("localNotificationActionPerformed", itemJson, true)
            }
        } catch (e: Exception) {
        }
    }`;

const legacyPluginLoadV4 = `        purgeStaleOneShotNotifications()
        LegacyNotificationMigrator.run(context, notificationStorage, manager)
        flushQueuedBackgroundActions()
        activity?.intent?.let { handleOnNewIntent(it) }
    }

    private fun purgeStaleOneShotNotifications() {
        try {
            val now = System.currentTimeMillis()
            for (n in notificationStorage.getSavedNotifications()) {
                val id = n.id ?: continue
                val sched = n.schedule ?: continue
                val atDate = sched.at ?: continue
                if (!sched.isPerpetual() && atDate.time < now - 60000L) {
                    notificationStorage.deleteNotification(id.toString())
                }
            }
        } catch (e: Exception) {
        }
    }

    override fun handleOnResume() {
        super.handleOnResume()
        flushQueuedBackgroundActions()
    }

    private fun flushQueuedBackgroundActions() {
        try {
            val prefs = context.getSharedPreferences(BG_ACTION_PREFS, Context.MODE_PRIVATE)
            val raw = prefs.getString(BG_ACTION_KEY, null) ?: return
            prefs.edit().remove(BG_ACTION_KEY).apply()
            val arr = JSONArray(raw)
            for (i in 0 until arr.length()) {
                val itemStr = arr.optString(i, null) ?: continue
                val itemJson = JSObject(itemStr)
                notifyListeners("localNotificationActionPerformed", itemJson, true)
            }
        } catch (e: Exception) {
        }
    }`;

const legacyPluginLoadV5 = `        configureWebViewForGoogleOAuth()
        purgeStaleOneShotNotifications()
        LegacyNotificationMigrator.run(context, notificationStorage, manager)
        flushQueuedBackgroundActions()
        activity?.intent?.let { handleOnNewIntent(it) }
    }

    private fun configureWebViewForGoogleOAuth() {
        try {
            val wv = bridge?.webView
            if (wv != null) {
                val ua = wv.settings.userAgentString ?: ""
                if (ua.contains("; wv") || ua.contains("Version/")) {
                    wv.settings.userAgentString = ua
                        .replace("; wv", "")
                        .replace(Regex("Version/\\\\d+\\\\.\\\\d+\\\\s*"), "")
                }
                wv.settings.javaScriptCanOpenWindowsAutomatically = true
            }
        } catch (e: Exception) {
        }
    }

    private fun purgeStaleOneShotNotifications() {
        try {
            val now = System.currentTimeMillis()
            for (n in notificationStorage.getSavedNotifications()) {
                val id = n.id ?: continue
                val sched = n.schedule ?: continue
                val atDate = sched.at ?: continue
                if (!sched.isPerpetual() && atDate.time < now - 60000L) {
                    notificationStorage.deleteNotification(id.toString())
                }
            }
        } catch (e: Exception) {
        }
    }

    override fun handleOnResume() {
        super.handleOnResume()
        flushQueuedBackgroundActions()
    }

    private fun flushQueuedBackgroundActions() {
        try {
            val prefs = context.getSharedPreferences(BG_ACTION_PREFS, Context.MODE_PRIVATE)
            val raw = prefs.getString(BG_ACTION_KEY, null) ?: return
            prefs.edit().remove(BG_ACTION_KEY).apply()
            val arr = JSONArray(raw)
            for (i in 0 until arr.length()) {
                val itemStr = arr.optString(i, null) ?: continue
                val itemJson = JSObject(itemStr)
                notifyListeners("localNotificationActionPerformed", itemJson, true)
            }
        } catch (e: Exception) {
        }
    }`;

const legacyPluginLoadV6 = `        configureWebViewForGoogleOAuth()
        purgeStaleOneShotNotifications()
        LegacyNotificationMigrator.run(context, notificationStorage, manager)
        flushQueuedBackgroundActions()
        activity?.intent?.let { handleOnNewIntent(it) }
    }

    private fun configureWebViewForGoogleOAuth() {
        try {
            activity?.volumeControlStream = android.media.AudioManager.STREAM_NOTIFICATION
            val wv = bridge?.webView
            if (wv != null) {
                val ua = wv.settings.userAgentString ?: ""
                if (ua.contains("; wv") || ua.contains("Version/")) {
                    wv.settings.userAgentString = ua
                        .replace("; wv", "")
                        .replace(Regex("Version/\\\\d+\\\\.\\\\d+\\\\s*"), "")
                }
                wv.settings.javaScriptCanOpenWindowsAutomatically = true
            }
        } catch (e: Exception) {
        }
    }

    private fun purgeStaleOneShotNotifications() {
        try {
            val now = System.currentTimeMillis()
            for (n in notificationStorage.getSavedNotifications()) {
                val id = n.id ?: continue
                val sched = n.schedule ?: continue
                val atDate = sched.at ?: continue
                if (!sched.isPerpetual() && atDate.time < now - 60000L) {
                    notificationStorage.deleteNotification(id.toString())
                }
            }
        } catch (e: Exception) {
        }
    }

    override fun handleOnResume() {
        super.handleOnResume()
        activity?.volumeControlStream = android.media.AudioManager.STREAM_NOTIFICATION
        flushQueuedBackgroundActions()
    }

    private fun flushQueuedBackgroundActions() {
        try {
            val prefs = context.getSharedPreferences(BG_ACTION_PREFS, Context.MODE_PRIVATE)
            val raw = prefs.getString(BG_ACTION_KEY, null) ?: return
            prefs.edit().remove(BG_ACTION_KEY).apply()
            val arr = JSONArray(raw)
            for (i in 0 until arr.length()) {
                val itemStr = arr.optString(i, null) ?: continue
                val itemJson = JSObject(itemStr)
                notifyListeners("localNotificationActionPerformed", itemJson, true)
            }
        } catch (e: Exception) {
        }
    }`;

const legacyPluginLoadV7 = `        configureWebViewForGoogleOAuth()
        purgeStaleOneShotNotifications()
        LegacyNotificationMigrator.run(context, notificationStorage, manager)
        flushQueuedBackgroundActions()
        activity?.intent?.let { handleOnNewIntent(it) }
    }

    private fun configureWebViewForGoogleOAuth() {
        try {
            activity?.volumeControlStream = android.media.AudioManager.STREAM_NOTIFICATION
            val wv = bridge?.webView
            if (wv != null) {
                val ua = wv.settings.userAgentString ?: ""
                if (ua.contains("; wv") || ua.contains("Version/")) {
                    wv.settings.userAgentString = ua
                        .replace("; wv", "")
                        .replace(Regex("Version/\\\\d+\\\\.\\\\d+\\\\s*"), "")
                }
                wv.settings.javaScriptCanOpenWindowsAutomatically = true
                wv.settings.mediaPlaybackRequiresUserGesture = false
            }
        } catch (e: Exception) {
        }
    }

    private fun purgeStaleOneShotNotifications() {
        try {
            val now = System.currentTimeMillis()
            for (n in notificationStorage.getSavedNotifications()) {
                val id = n.id ?: continue
                val sched = n.schedule ?: continue
                val atDate = sched.at ?: continue
                if (!sched.isPerpetual() && atDate.time < now - 60000L) {
                    notificationStorage.deleteNotification(id.toString())
                }
            }
        } catch (e: Exception) {
        }
    }

    override fun handleOnResume() {
        super.handleOnResume()
        activity?.volumeControlStream = android.media.AudioManager.STREAM_NOTIFICATION
        flushQueuedBackgroundActions()
    }

    private fun flushQueuedBackgroundActions() {
        try {
            val prefs = context.getSharedPreferences(BG_ACTION_PREFS, Context.MODE_PRIVATE)
            val raw = prefs.getString(BG_ACTION_KEY, null) ?: return
            prefs.edit().remove(BG_ACTION_KEY).apply()
            val arr = JSONArray(raw)
            for (i in 0 until arr.length()) {
                val itemStr = arr.optString(i, null) ?: continue
                val itemJson = JSObject(itemStr)
                notifyListeners("localNotificationActionPerformed", itemJson, true)
            }
        } catch (e: Exception) {
        }
    }`;

const legacyPluginLoadV8 = `        isAppInForegroundState = true
        configureWebViewForGoogleOAuth()
        purgeStaleOneShotNotifications()
        LegacyNotificationMigrator.run(context, notificationStorage, manager)
        flushQueuedBackgroundActions()
        activity?.intent?.let { handleOnNewIntent(it) }
    }

    private fun configureWebViewForGoogleOAuth() {
        try {
            activity?.volumeControlStream = android.media.AudioManager.STREAM_NOTIFICATION
            val wv = bridge?.webView
            if (wv != null) {
                val ua = wv.settings.userAgentString ?: ""
                if (ua.contains("; wv") || ua.contains("Version/")) {
                    wv.settings.userAgentString = ua
                        .replace("; wv", "")
                        .replace(Regex("Version/\\\\d+\\\\.\\\\d+\\\\s*"), "")
                }
                wv.settings.javaScriptCanOpenWindowsAutomatically = true
                wv.settings.mediaPlaybackRequiresUserGesture = false
            }
        } catch (e: Exception) {
        }
    }

    private fun purgeStaleOneShotNotifications() {
        try {
            val now = System.currentTimeMillis()
            for (n in notificationStorage.getSavedNotifications()) {
                val id = n.id ?: continue
                val sched = n.schedule ?: continue
                val atDate = sched.at ?: continue
                if (!sched.isPerpetual() && atDate.time < now - 60000L) {
                    notificationStorage.deleteNotification(id.toString())
                }
            }
        } catch (e: Exception) {
        }
    }

    override fun handleOnResume() {
        super.handleOnResume()
        isAppInForegroundState = true
        activity?.volumeControlStream = android.media.AudioManager.STREAM_NOTIFICATION
        flushQueuedBackgroundActions()
    }

    override fun handleOnPause() {
        super.handleOnPause()
        isAppInForegroundState = false
    }

    private fun flushQueuedBackgroundActions() {
        try {
            val prefs = context.getSharedPreferences(BG_ACTION_PREFS, Context.MODE_PRIVATE)
            val raw = prefs.getString(BG_ACTION_KEY, null) ?: return
            prefs.edit().remove(BG_ACTION_KEY).apply()
            val arr = JSONArray(raw)
            for (i in 0 until arr.length()) {
                val itemStr = arr.optString(i, null) ?: continue
                val itemJson = JSObject(itemStr)
                notifyListeners("localNotificationActionPerformed", itemJson, true)
            }
        } catch (e: Exception) {
        }
    }`;

const legacyPluginLoadV9 = `        isAppInForegroundState = true
        configureWebViewForGoogleOAuth()
        purgeStaleOneShotNotifications()
        LegacyNotificationMigrator.run(context, notificationStorage, manager)
        flushQueuedBackgroundActions()
        activity?.intent?.let { handleOnNewIntent(it) }
    }

    private inner class YaadNativeAudioBridge(private val appContext: Context) {
        @android.webkit.JavascriptInterface
        fun setMicListeningMute(muted: Boolean) {
            setMicListeningMuteState(appContext, muted)
        }
    }

    private fun configureWebViewForGoogleOAuth() {
        try {
            activity?.volumeControlStream = android.media.AudioManager.STREAM_NOTIFICATION
            val wv = bridge?.webView
            if (wv != null) {
                val ua = wv.settings.userAgentString ?: ""
                if (ua.contains("; wv") || ua.contains("Version/")) {
                    wv.settings.userAgentString = ua
                        .replace("; wv", "")
                        .replace(Regex("Version/\\\\d+\\\\.\\\\d+\\\\s*"), "")
                }
                wv.settings.javaScriptCanOpenWindowsAutomatically = true
                wv.settings.mediaPlaybackRequiresUserGesture = false
                try {
                    wv.removeJavascriptInterface("YaadNativeAudioBridge")
                } catch (e: Exception) {
                }
                wv.addJavascriptInterface(YaadNativeAudioBridge(context.applicationContext), "YaadNativeAudioBridge")
            }
        } catch (e: Exception) {
        }
    }

    private fun purgeStaleOneShotNotifications() {
        try {
            val now = System.currentTimeMillis()
            for (n in notificationStorage.getSavedNotifications()) {
                val id = n.id ?: continue
                val sched = n.schedule ?: continue
                val atDate = sched.at ?: continue
                if (!sched.isPerpetual() && atDate.time < now - 60000L) {
                    notificationStorage.deleteNotification(id.toString())
                }
            }
        } catch (e: Exception) {
        }
    }

    override fun handleOnResume() {
        super.handleOnResume()
        isAppInForegroundState = true
        activity?.volumeControlStream = android.media.AudioManager.STREAM_NOTIFICATION
        flushQueuedBackgroundActions()
    }

    override fun handleOnPause() {
        super.handleOnPause()
        isAppInForegroundState = false
        setMicListeningMuteState(context, false)
    }

    private fun flushQueuedBackgroundActions() {
        try {
            val prefs = context.getSharedPreferences(BG_ACTION_PREFS, Context.MODE_PRIVATE)
            val raw = prefs.getString(BG_ACTION_KEY, null) ?: return
            prefs.edit().remove(BG_ACTION_KEY).apply()
            val arr = JSONArray(raw)
            for (i in 0 until arr.length()) {
                val itemStr = arr.optString(i, null) ?: continue
                val itemJson = JSObject(itemStr)
                notifyListeners("localNotificationActionPerformed", itemJson, true)
            }
        } catch (e: Exception) {
        }
    }`;

const legacyPluginLoadV10 = `        // YAAD clean foreground state & WebView configuration
        isAppInForegroundState = true
        configureWebViewForGoogleOAuth()
        purgeStaleOneShotNotifications()
        LegacyNotificationMigrator.run(context, notificationStorage, manager)
        flushQueuedBackgroundActions()
        activity?.intent?.let { handleOnNewIntent(it) }
    }

    private fun configureWebViewForGoogleOAuth() {
        try {
            activity?.volumeControlStream = android.media.AudioManager.STREAM_NOTIFICATION
            val wv = bridge?.webView
            if (wv != null) {
                val ua = wv.settings.userAgentString ?: ""
                if (ua.contains("; wv") || ua.contains("Version/")) {
                    wv.settings.userAgentString = ua
                        .replace("; wv", "")
                        .replace(Regex("Version/\\\\d+\\\\.\\\\d+\\\\s*"), "")
                }
                wv.settings.javaScriptCanOpenWindowsAutomatically = true
                wv.settings.mediaPlaybackRequiresUserGesture = false
            }
        } catch (e: Exception) {
        }
    }

    private fun purgeStaleOneShotNotifications() {
        try {
            val now = System.currentTimeMillis()
            for (n in notificationStorage.getSavedNotifications()) {
                val id = n.id ?: continue
                val sched = n.schedule ?: continue
                val atDate = sched.at ?: continue
                if (!sched.isPerpetual() && atDate.time < now - 60000L) {
                    notificationStorage.deleteNotification(id.toString())
                }
            }
        } catch (e: Exception) {
        }
    }

    override fun handleOnResume() {
        super.handleOnResume()
        isAppInForegroundState = true
        activity?.volumeControlStream = android.media.AudioManager.STREAM_NOTIFICATION
        flushQueuedBackgroundActions()
    }

    override fun handleOnPause() {
        super.handleOnPause()
        isAppInForegroundState = false
    }

    private fun flushQueuedBackgroundActions() {
        try {
            val prefs = context.getSharedPreferences(BG_ACTION_PREFS, Context.MODE_PRIVATE)
            val raw = prefs.getString(BG_ACTION_KEY, null) ?: return
            prefs.edit().remove(BG_ACTION_KEY).apply()
            val arr = JSONArray(raw)
            for (i in 0 until arr.length()) {
                val itemStr = arr.optString(i, null) ?: continue
                val itemJson = JSObject(itemStr)
                notifyListeners("localNotificationActionPerformed", itemJson, true)
            }
        } catch (e: Exception) {
        }
    }`;

const legacyPluginLoadV11 = `        // YAAD clean foreground state, WebView configuration & Out-of-App Geofence Bridge
        isAppInForegroundState = true
        configureWebViewForGoogleOAuth()
        purgeStaleOneShotNotifications()
        LegacyNotificationMigrator.run(context, notificationStorage, manager)
        flushQueuedBackgroundActions()
        YaadGeofenceService.ensureServiceState(context)
        activity?.intent?.let { handleOnNewIntent(it) }
    }

    private fun configureWebViewForGoogleOAuth() {
        try {
            activity?.volumeControlStream = android.media.AudioManager.STREAM_NOTIFICATION
            val wv = bridge?.webView
            if (wv != null) {
                val ua = wv.settings.userAgentString ?: ""
                if (ua.contains("; wv") || ua.contains("Version/")) {
                    wv.settings.userAgentString = ua
                        .replace("; wv", "")
                        .replace(Regex("Version/\\\\d+\\\\.\\\\d+\\\\s*"), "")
                }
                wv.settings.javaScriptCanOpenWindowsAutomatically = true
                wv.settings.mediaPlaybackRequiresUserGesture = false
                try {
                    wv.removeJavascriptInterface("YaadGeofenceBridge")
                } catch (e: Exception) {
                }
                wv.addJavascriptInterface(object {
                    @android.webkit.JavascriptInterface
                    fun syncGeofences(payloadJson: String) {
                        YaadGeofenceService.updateConfigAndSyncService(context.applicationContext, payloadJson)
                    }
                }, "YaadGeofenceBridge")
            }
        } catch (e: Exception) {
        }
    }

    private fun purgeStaleOneShotNotifications() {
        try {
            val now = System.currentTimeMillis()
            for (n in notificationStorage.getSavedNotifications()) {
                val id = n.id ?: continue
                val sched = n.schedule ?: continue
                val atDate = sched.at ?: continue
                if (!sched.isPerpetual() && atDate.time < now - 60000L) {
                    notificationStorage.deleteNotification(id.toString())
                }
            }
        } catch (e: Exception) {
        }
    }

    override fun handleOnResume() {
        super.handleOnResume()
        isAppInForegroundState = true
        activity?.volumeControlStream = android.media.AudioManager.STREAM_NOTIFICATION
        flushQueuedBackgroundActions()
        YaadGeofenceService.ensureServiceState(context)
    }

    override fun handleOnPause() {
        super.handleOnPause()
        isAppInForegroundState = false
        YaadGeofenceService.ensureServiceState(context)
    }

    private fun flushQueuedBackgroundActions() {
        try {
            val prefs = context.getSharedPreferences(BG_ACTION_PREFS, Context.MODE_PRIVATE)
            val raw = prefs.getString(BG_ACTION_KEY, null) ?: return
            prefs.edit().remove(BG_ACTION_KEY).apply()
            val arr = JSONArray(raw)
            for (i in 0 until arr.length()) {
                val itemStr = arr.optString(i, null) ?: continue
                val itemJson = JSObject(itemStr)
                notifyListeners("localNotificationActionPerformed", itemJson, true)
            }
        } catch (e: Exception) {
        }
    }`;

const legacyPluginLoadV12 = `        // YAAD clean foreground state, WebView configuration & Out-of-App Geofence Bridge v2
        isAppInForegroundState = true
        configureWebViewForGoogleOAuth()
        purgeStaleOneShotNotifications()
        LegacyNotificationMigrator.run(context, notificationStorage, manager)
        flushQueuedBackgroundActions()
        YaadGeofenceService.ensureServiceState(context)
        activity?.intent?.let { handleOnNewIntent(it) }
    }

    private fun configureWebViewForGoogleOAuth() {
        try {
            activity?.volumeControlStream = android.media.AudioManager.STREAM_NOTIFICATION
            val wv = bridge?.webView
            if (wv != null) {
                wv.setBackgroundColor(android.graphics.Color.parseColor("#07070D"))
                val ua = wv.settings.userAgentString ?: ""
                if (ua.contains("; wv") || ua.contains("Version/")) {
                    wv.settings.userAgentString = ua
                        .replace("; wv", "")
                        .replace(Regex("Version/\\\\d+\\\\.\\\\d+\\\\s*"), "")
                }
                wv.settings.javaScriptCanOpenWindowsAutomatically = true
                wv.settings.mediaPlaybackRequiresUserGesture = false
                try {
                    wv.removeJavascriptInterface("YaadGeofenceBridge")
                } catch (e: Exception) {
                }
                wv.addJavascriptInterface(YaadGeofenceService.JsBridge(context.applicationContext), "YaadGeofenceBridge")
            }
        } catch (e: Exception) {
        }
    }

    private fun purgeStaleOneShotNotifications() {
        try {
            val now = System.currentTimeMillis()
            for (n in notificationStorage.getSavedNotifications()) {
                val id = n.id ?: continue
                val savedJs = notificationStorage.getSavedNotificationAsJSObject(id.toString())
                if (savedJs?.optJSONObject("extra")?.optBoolean("isRepeat", false) == true) {
                    notificationStorage.deleteNotification(id.toString())
                    continue
                }
                val sched = n.schedule
                if (sched == null) {
                    notificationStorage.deleteNotification(id.toString())
                    continue
                }
                val atDate = sched.at
                if (atDate == null) {
                    if (!sched.isPerpetual()) {
                        notificationStorage.deleteNotification(id.toString())
                    }
                    continue
                }
                if (!sched.isPerpetual() && atDate.time < now) {
                    notificationStorage.deleteNotification(id.toString())
                }
            }
        } catch (e: Exception) {
        }
    }

    override fun handleOnResume() {
        super.handleOnResume()
        isAppInForegroundState = true
        activity?.volumeControlStream = android.media.AudioManager.STREAM_NOTIFICATION
        flushQueuedBackgroundActions()
        YaadGeofenceService.ensureServiceState(context)
    }

    override fun handleOnPause() {
        super.handleOnPause()
        isAppInForegroundState = false
        YaadGeofenceService.ensureServiceState(context)
    }

    private fun flushQueuedBackgroundActions() {
        try {
            val prefs = context.getSharedPreferences(BG_ACTION_PREFS, Context.MODE_PRIVATE)
            val raw = prefs.getString(BG_ACTION_KEY, null) ?: return
            prefs.edit().remove(BG_ACTION_KEY).apply()
            val arr = JSONArray(raw)
            for (i in 0 until arr.length()) {
                val itemStr = arr.optString(i, null) ?: continue
                val itemJson = JSObject(itemStr)
                notifyListeners("localNotificationActionPerformed", itemJson, true)
            }
        } catch (e: Exception) {
        }
    }`;

const patchedPluginLoad = `        // YAAD clean foreground state, WebView configuration & Out-of-App Geofence Bridge v6
        isAppInForegroundState = true
        configureWebViewForGoogleOAuth()
        purgeStaleOneShotNotifications()
        LegacyNotificationMigrator.run(context, notificationStorage, manager)
        flushQueuedBackgroundActions()
        YaadGeofenceService.ensureServiceState(context)
        activity?.intent?.let { handleOnNewIntent(it) }
    }

    private fun applySavedSystemBars() {
        try {
            val prefs = context.getSharedPreferences("yaad_ui_prefs", Context.MODE_PRIVATE)
            if (!prefs.contains("status_bar_color")) return
            val statusHex = prefs.getString("status_bar_color", "#080A0F") ?: "#080A0F"
            val navHex = prefs.getString("nav_bar_color", "#080A0F") ?: "#080A0F"
            val lightIcons = prefs.getBoolean("light_icons", true)
            applySystemBarsOnUiThread(statusHex, navHex, lightIcons)
        } catch (e: Exception) {
        }
    }

    private fun applySystemBarsOnUiThread(statusHex: String, navHex: String, lightIcons: Boolean) {
        val act = activity ?: return
        act.runOnUiThread {
            try {
                val statusColor = android.graphics.Color.parseColor(statusHex)
                val navColor = android.graphics.Color.parseColor(navHex)
                val win = act.window
                if (win != null) {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                        win.addFlags(android.view.WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS)
                        win.statusBarColor = statusColor
                        win.navigationBarColor = navColor
                    }
                    androidx.core.view.WindowCompat.getInsetsController(win, win.decorView)?.let { controller ->
                        controller.isAppearanceLightStatusBars = !lightIcons
                        controller.isAppearanceLightNavigationBars = !lightIcons
                    }
                }
                bridge?.webView?.setBackgroundColor(statusColor)
            } catch (e: Exception) {
            }
        }
    }

    private fun configureWebViewForGoogleOAuth() {
        try {
            activity?.volumeControlStream = android.media.AudioManager.STREAM_NOTIFICATION
            val wv = bridge?.webView
            if (wv != null) {
                wv.setBackgroundColor(android.graphics.Color.parseColor("#07070D"))
                val ua = wv.settings.userAgentString ?: ""
                if (ua.contains("; wv") || ua.contains("Version/")) {
                    wv.settings.userAgentString = ua
                        .replace("; wv", "")
                        .replace(Regex("Version/\\\\d+\\\\.\\\\d+\\\\s*"), "")
                }
                wv.settings.javaScriptCanOpenWindowsAutomatically = true
                wv.settings.mediaPlaybackRequiresUserGesture = false
                try {
                    wv.removeJavascriptInterface("YaadGeofenceBridge")
                } catch (e: Exception) {
                }
                wv.addJavascriptInterface(YaadGeofenceService.JsBridge(context.applicationContext), "YaadGeofenceBridge")
                try {
                    wv.removeJavascriptInterface("YaadSystemBarsBridge")
                } catch (e: Exception) {
                }
                wv.addJavascriptInterface(object {
                    @android.webkit.JavascriptInterface
                    fun setSystemBars(statusHex: String, navHex: String, lightIcons: Boolean) {
                        try {
                            context.getSharedPreferences("yaad_ui_prefs", Context.MODE_PRIVATE)
                                .edit()
                                .putString("status_bar_color", statusHex)
                                .putString("nav_bar_color", navHex)
                                .putBoolean("light_icons", lightIcons)
                                .apply()
                        } catch (e: Exception) {
                        }
                        applySystemBarsOnUiThread(statusHex, navHex, lightIcons)
                    }

                    @android.webkit.JavascriptInterface
                    fun setAppTheme(themeName: String) {
                        try {
                            val cleaned = themeName.trim()
                            if (cleaned.isNotEmpty()) {
                                context.getSharedPreferences("yaad_ui_prefs", Context.MODE_PRIVATE)
                                    .edit()
                                    .putString("active_theme", cleaned)
                                    .apply()
                            }
                        } catch (e: Exception) {
                        }
                    }
                }, "YaadSystemBarsBridge")
                applySavedSystemBars()
            }
        } catch (e: Exception) {
        }
    }

    private fun purgeStaleOneShotNotifications() {
        try {
            val now = System.currentTimeMillis()
            for (n in notificationStorage.getSavedNotifications()) {
                val id = n.id ?: continue
                val savedJs = notificationStorage.getSavedNotificationAsJSObject(id.toString())
                if (savedJs?.optJSONObject("extra")?.optBoolean("isRepeat", false) == true) {
                    notificationStorage.deleteNotification(id.toString())
                    continue
                }
                val sched = n.schedule
                if (sched == null) {
                    notificationStorage.deleteNotification(id.toString())
                    continue
                }
                val atDate = sched.at
                if (atDate == null) {
                    if (!sched.isPerpetual()) {
                        notificationStorage.deleteNotification(id.toString())
                    }
                    continue
                }
                if (!sched.isPerpetual() && atDate.time < now) {
                    notificationStorage.deleteNotification(id.toString())
                }
            }
        } catch (e: Exception) {
        }
    }

    override fun handleOnResume() {
        super.handleOnResume()
        isAppInForegroundState = true
        activity?.volumeControlStream = android.media.AudioManager.STREAM_NOTIFICATION
        applySavedSystemBars()
        flushQueuedBackgroundActions()
        YaadGeofenceService.ensureServiceState(context)
        YaadGeofenceService.onAppForegrounded(context)
    }

    override fun handleOnPause() {
        super.handleOnPause()
        isAppInForegroundState = false
        if (YaadGeofenceService.isScreenOffOrLockedStatic(context)) {
            YaadGeofenceService.onAppBackgrounded(context)
        }
    }

    override fun handleOnStop() {
        super.handleOnStop()
        isAppInForegroundState = false
        YaadGeofenceService.onAppBackgrounded(context)
    }

    private fun flushQueuedBackgroundActions() {
        try {
            val prefs = context.getSharedPreferences(BG_ACTION_PREFS, Context.MODE_PRIVATE)
            val raw = prefs.getString(BG_ACTION_KEY, null) ?: return
            prefs.edit().remove(BG_ACTION_KEY).apply()
            val arr = JSONArray(raw)
            for (i in 0 until arr.length()) {
                val itemStr = arr.optString(i, null) ?: continue
                val itemJson = JSObject(itemStr)
                notifyListeners("localNotificationActionPerformed", itemJson, true)
            }
        } catch (e: Exception) {
        }
    }`;

const legacyPluginLoadV15 = `        // YAAD clean foreground state, WebView configuration & Out-of-App Geofence Bridge v5
        isAppInForegroundState = true
        configureWebViewForGoogleOAuth()
        purgeStaleOneShotNotifications()
        LegacyNotificationMigrator.run(context, notificationStorage, manager)
        flushQueuedBackgroundActions()
        YaadGeofenceService.ensureServiceState(context)
        activity?.intent?.let { handleOnNewIntent(it) }
    }

    private fun configureWebViewForGoogleOAuth() {
        try {
            activity?.volumeControlStream = android.media.AudioManager.STREAM_NOTIFICATION
            val wv = bridge?.webView
            if (wv != null) {
                wv.setBackgroundColor(android.graphics.Color.parseColor("#07070D"))
                val ua = wv.settings.userAgentString ?: ""
                if (ua.contains("; wv") || ua.contains("Version/")) {
                    wv.settings.userAgentString = ua
                        .replace("; wv", "")
                        .replace(Regex("Version/\\\\d+\\\\.\\\\d+\\\\s*"), "")
                }
                wv.settings.javaScriptCanOpenWindowsAutomatically = true
                wv.settings.mediaPlaybackRequiresUserGesture = false
                try {
                    wv.removeJavascriptInterface("YaadGeofenceBridge")
                } catch (e: Exception) {
                }
                wv.addJavascriptInterface(YaadGeofenceService.JsBridge(context.applicationContext), "YaadGeofenceBridge")
            }
        } catch (e: Exception) {
        }
    }

    private fun purgeStaleOneShotNotifications() {
        try {
            val now = System.currentTimeMillis()
            for (n in notificationStorage.getSavedNotifications()) {
                val id = n.id ?: continue
                val savedJs = notificationStorage.getSavedNotificationAsJSObject(id.toString())
                if (savedJs?.optJSONObject("extra")?.optBoolean("isRepeat", false) == true) {
                    notificationStorage.deleteNotification(id.toString())
                    continue
                }
                val sched = n.schedule
                if (sched == null) {
                    notificationStorage.deleteNotification(id.toString())
                    continue
                }
                val atDate = sched.at
                if (atDate == null) {
                    if (!sched.isPerpetual()) {
                        notificationStorage.deleteNotification(id.toString())
                    }
                    continue
                }
                if (!sched.isPerpetual() && atDate.time < now) {
                    notificationStorage.deleteNotification(id.toString())
                }
            }
        } catch (e: Exception) {
        }
    }

    override fun handleOnResume() {
        super.handleOnResume()
        isAppInForegroundState = true
        activity?.volumeControlStream = android.media.AudioManager.STREAM_NOTIFICATION
        flushQueuedBackgroundActions()
        YaadGeofenceService.ensureServiceState(context)
        YaadGeofenceService.onAppForegrounded(context)
    }

    override fun handleOnPause() {
        super.handleOnPause()
        isAppInForegroundState = false
        if (YaadGeofenceService.isScreenOffOrLockedStatic(context)) {
            YaadGeofenceService.onAppBackgrounded(context)
        }
    }

    override fun handleOnStop() {
        super.handleOnStop()
        isAppInForegroundState = false
        YaadGeofenceService.onAppBackgrounded(context)
    }

    private fun flushQueuedBackgroundActions() {
        try {
            val prefs = context.getSharedPreferences(BG_ACTION_PREFS, Context.MODE_PRIVATE)
            val raw = prefs.getString(BG_ACTION_KEY, null) ?: return
            prefs.edit().remove(BG_ACTION_KEY).apply()
            val arr = JSONArray(raw)
            for (i in 0 until arr.length()) {
                val itemStr = arr.optString(i, null) ?: continue
                val itemJson = JSObject(itemStr)
                notifyListeners("localNotificationActionPerformed", itemJson, true)
            }
        } catch (e: Exception) {
        }
    }`;

const legacyPluginLoadV14 = `        // YAAD clean foreground state, WebView configuration & Out-of-App Geofence Bridge v4
        isAppInForegroundState = true
        configureWebViewForGoogleOAuth()
        purgeStaleOneShotNotifications()
        LegacyNotificationMigrator.run(context, notificationStorage, manager)
        flushQueuedBackgroundActions()
        YaadGeofenceService.ensureServiceState(context)
        activity?.intent?.let { handleOnNewIntent(it) }
    }

    private fun configureWebViewForGoogleOAuth() {
        try {
            activity?.volumeControlStream = android.media.AudioManager.STREAM_NOTIFICATION
            val wv = bridge?.webView
            if (wv != null) {
                wv.setBackgroundColor(android.graphics.Color.parseColor("#07070D"))
                val ua = wv.settings.userAgentString ?: ""
                if (ua.contains("; wv") || ua.contains("Version/")) {
                    wv.settings.userAgentString = ua
                        .replace("; wv", "")
                        .replace(Regex("Version/\\\\d+\\\\.\\\\d+\\\\s*"), "")
                }
                wv.settings.javaScriptCanOpenWindowsAutomatically = true
                wv.settings.mediaPlaybackRequiresUserGesture = false
                try {
                    wv.removeJavascriptInterface("YaadGeofenceBridge")
                } catch (e: Exception) {
                }
                wv.addJavascriptInterface(YaadGeofenceService.JsBridge(context.applicationContext), "YaadGeofenceBridge")
            }
        } catch (e: Exception) {
        }
    }

    private fun purgeStaleOneShotNotifications() {
        try {
            val now = System.currentTimeMillis()
            for (n in notificationStorage.getSavedNotifications()) {
                val id = n.id ?: continue
                val savedJs = notificationStorage.getSavedNotificationAsJSObject(id.toString())
                if (savedJs?.optJSONObject("extra")?.optBoolean("isRepeat", false) == true) {
                    notificationStorage.deleteNotification(id.toString())
                    continue
                }
                val sched = n.schedule
                if (sched == null) {
                    notificationStorage.deleteNotification(id.toString())
                    continue
                }
                val atDate = sched.at
                if (atDate == null) {
                    if (!sched.isPerpetual()) {
                        notificationStorage.deleteNotification(id.toString())
                    }
                    continue
                }
                if (!sched.isPerpetual() && atDate.time < now) {
                    notificationStorage.deleteNotification(id.toString())
                }
            }
        } catch (e: Exception) {
        }
    }

    override fun handleOnResume() {
        super.handleOnResume()
        isAppInForegroundState = true
        activity?.volumeControlStream = android.media.AudioManager.STREAM_NOTIFICATION
        flushQueuedBackgroundActions()
        YaadGeofenceService.ensureServiceState(context)
        YaadGeofenceService.onAppForegrounded(context)
    }

    override fun handleOnPause() {
        super.handleOnPause()
        if (YaadGeofenceService.isScreenOffOrLockedStatic(context)) {
            isAppInForegroundState = false
            YaadGeofenceService.onAppBackgrounded(context)
        }
    }

    override fun handleOnStop() {
        super.handleOnStop()
        isAppInForegroundState = false
        YaadGeofenceService.onAppBackgrounded(context)
    }

    private fun flushQueuedBackgroundActions() {
        try {
            val prefs = context.getSharedPreferences(BG_ACTION_PREFS, Context.MODE_PRIVATE)
            val raw = prefs.getString(BG_ACTION_KEY, null) ?: return
            prefs.edit().remove(BG_ACTION_KEY).apply()
            val arr = JSONArray(raw)
            for (i in 0 until arr.length()) {
                val itemStr = arr.optString(i, null) ?: continue
                val itemJson = JSObject(itemStr)
                notifyListeners("localNotificationActionPerformed", itemJson, true)
            }
        } catch (e: Exception) {
        }
    }`;

const legacyPluginLoadV12b = `        // YAAD clean foreground state, WebView configuration & Out-of-App Geofence Bridge v2
        isAppInForegroundState = true
        configureWebViewForGoogleOAuth()
        purgeStaleOneShotNotifications()
        LegacyNotificationMigrator.run(context, notificationStorage, manager)
        flushQueuedBackgroundActions()
        YaadGeofenceService.ensureServiceState(context)
        activity?.intent?.let { handleOnNewIntent(it) }
    }

    private fun configureWebViewForGoogleOAuth() {
        try {
            activity?.volumeControlStream = android.media.AudioManager.STREAM_NOTIFICATION
            val wv = bridge?.webView
            if (wv != null) {
                val ua = wv.settings.userAgentString ?: ""
                if (ua.contains("; wv") || ua.contains("Version/")) {
                    wv.settings.userAgentString = ua
                        .replace("; wv", "")
                        .replace(Regex("Version/\\\\d+\\\\.\\\\d+\\\\s*"), "")
                }
                wv.settings.javaScriptCanOpenWindowsAutomatically = true
                wv.settings.mediaPlaybackRequiresUserGesture = false
                try {
                    wv.removeJavascriptInterface("YaadGeofenceBridge")
                } catch (e: Exception) {
                }
                wv.addJavascriptInterface(YaadGeofenceService.JsBridge(context.applicationContext), "YaadGeofenceBridge")
            }
        } catch (e: Exception) {
        }
    }

    private fun purgeStaleOneShotNotifications() {
        try {
            val now = System.currentTimeMillis()
            for (n in notificationStorage.getSavedNotifications()) {
                val id = n.id ?: continue
                val sched = n.schedule ?: continue
                val atDate = sched.at ?: continue
                if (!sched.isPerpetual() && atDate.time < now - 60000L) {
                    notificationStorage.deleteNotification(id.toString())
                }
            }
        } catch (e: Exception) {
        }
    }

    override fun handleOnResume() {
        super.handleOnResume()
        isAppInForegroundState = true
        activity?.volumeControlStream = android.media.AudioManager.STREAM_NOTIFICATION
        flushQueuedBackgroundActions()
        YaadGeofenceService.ensureServiceState(context)
    }

    override fun handleOnPause() {
        super.handleOnPause()
        isAppInForegroundState = false
        YaadGeofenceService.ensureServiceState(context)
    }

    private fun flushQueuedBackgroundActions() {
        try {
            val prefs = context.getSharedPreferences(BG_ACTION_PREFS, Context.MODE_PRIVATE)
            val raw = prefs.getString(BG_ACTION_KEY, null) ?: return
            prefs.edit().remove(BG_ACTION_KEY).apply()
            val arr = JSONArray(raw)
            for (i in 0 until arr.length()) {
                val itemStr = arr.optString(i, null) ?: continue
                val itemJson = JSObject(itemStr)
                notifyListeners("localNotificationActionPerformed", itemJson, true)
            }
        } catch (e: Exception) {
        }
    }`;

const legacyPluginLoadV13 = `        // YAAD clean foreground state, WebView configuration & Out-of-App Geofence Bridge v3
        isAppInForegroundState = true
        configureWebViewForGoogleOAuth()
        purgeStaleOneShotNotifications()
        LegacyNotificationMigrator.run(context, notificationStorage, manager)
        flushQueuedBackgroundActions()
        YaadGeofenceService.ensureServiceState(context)
        activity?.intent?.let { handleOnNewIntent(it) }
    }

    private fun configureWebViewForGoogleOAuth() {
        try {
            activity?.volumeControlStream = android.media.AudioManager.STREAM_NOTIFICATION
            val wv = bridge?.webView
            if (wv != null) {
                wv.setBackgroundColor(android.graphics.Color.parseColor("#07070D"))
                val ua = wv.settings.userAgentString ?: ""
                if (ua.contains("; wv") || ua.contains("Version/")) {
                    wv.settings.userAgentString = ua
                        .replace("; wv", "")
                        .replace(Regex("Version/\\\\d+\\\\.\\\\d+\\\\s*"), "")
                }
                wv.settings.javaScriptCanOpenWindowsAutomatically = true
                wv.settings.mediaPlaybackRequiresUserGesture = false
                try {
                    wv.removeJavascriptInterface("YaadGeofenceBridge")
                } catch (e: Exception) {
                }
                wv.addJavascriptInterface(YaadGeofenceService.JsBridge(context.applicationContext), "YaadGeofenceBridge")
            }
        } catch (e: Exception) {
        }
    }

    private fun purgeStaleOneShotNotifications() {
        try {
            val now = System.currentTimeMillis()
            for (n in notificationStorage.getSavedNotifications()) {
                val id = n.id ?: continue
                val savedJs = notificationStorage.getSavedNotificationAsJSObject(id.toString())
                if (savedJs?.optJSONObject("extra")?.optBoolean("isRepeat", false) == true) {
                    notificationStorage.deleteNotification(id.toString())
                    continue
                }
                val sched = n.schedule
                if (sched == null) {
                    notificationStorage.deleteNotification(id.toString())
                    continue
                }
                val atDate = sched.at
                if (atDate == null) {
                    if (!sched.isPerpetual()) {
                        notificationStorage.deleteNotification(id.toString())
                    }
                    continue
                }
                if (!sched.isPerpetual() && atDate.time < now) {
                    notificationStorage.deleteNotification(id.toString())
                }
            }
        } catch (e: Exception) {
        }
    }

    override fun handleOnResume() {
        super.handleOnResume()
        isAppInForegroundState = true
        activity?.volumeControlStream = android.media.AudioManager.STREAM_NOTIFICATION
        flushQueuedBackgroundActions()
        YaadGeofenceService.onAppForegrounded(context)
    }

    override fun handleOnPause() {
        super.handleOnPause()
        if (YaadGeofenceService.isScreenOffOrLockedStatic(context)) {
            isAppInForegroundState = false
            YaadGeofenceService.onAppBackgrounded(context)
        }
    }

    override fun handleOnStop() {
        super.handleOnStop()
        isAppInForegroundState = false
        YaadGeofenceService.onAppBackgrounded(context)
    }

    private fun flushQueuedBackgroundActions() {
        try {
            val prefs = context.getSharedPreferences(BG_ACTION_PREFS, Context.MODE_PRIVATE)
            val raw = prefs.getString(BG_ACTION_KEY, null) ?: return
            prefs.edit().remove(BG_ACTION_KEY).apply()
            val arr = JSONArray(raw)
            for (i in 0 until arr.length()) {
                val itemStr = arr.optString(i, null) ?: continue
                val itemJson = JSObject(itemStr)
                notifyListeners("localNotificationActionPerformed", itemJson, true)
            }
        } catch (e: Exception) {
        }
    }`;

pluginContent = applyPatchOrVerify(
  pluginContent,
  'LocalNotificationsPlugin.kt',
  'load configureWebViewForGoogleOAuth, foreground state tracking, STREAM_NOTIFICATION volume stream, mediaPlaybackRequiresUserGesture, purgeStaleOneShotNotifications, cold-start launch intent, handleOnResume flushQueuedBackgroundActions, YaadGeofenceBridge, and YaadSystemBarsBridge',
  origPluginLoad,
  patchedPluginLoad,
  '// YAAD clean foreground state, WebView configuration & Out-of-App Geofence Bridge v6',
  [legacyPluginLoadV15, legacyPluginLoadV14, legacyPluginLoadV13, legacyPluginLoadV12, legacyPluginLoadV12b, legacyPluginLoad, legacyPluginLoadV2, legacyPluginLoadV3, legacyPluginLoadV4, legacyPluginLoadV5, legacyPluginLoadV6, legacyPluginLoadV7, legacyPluginLoadV8, legacyPluginLoadV9, legacyPluginLoadV10, legacyPluginLoadV11]
);

const origHandleOnNewIntent = `    override fun handleOnNewIntent(data: Intent) {
        super.handleOnNewIntent(data)
        if (Intent.ACTION_MAIN != data.action) {
            return
        }
        val dataJson = manager.handleNotificationActionPerformed(data, notificationStorage)
        if (dataJson != null) {
            notifyListeners("localNotificationActionPerformed", dataJson, true)
        }
    }`;

const legacyHandleOnNewIntentV1 = `    override fun handleOnNewIntent(data: Intent) {
        super.handleOnNewIntent(data)
        if (Intent.ACTION_MAIN != data.action) {
            return
        }
        if (data.getBooleanExtra("yaad_handled_launch_intent", false)) {
            return
        }
        data.putExtra("yaad_handled_launch_intent", true)
        val dataJson = manager.handleNotificationActionPerformed(data, notificationStorage)
        if (dataJson != null) {
            notifyListeners("localNotificationActionPerformed", dataJson, true)
        }
    }`;

const patchedHandleOnNewIntent = `    override fun handleOnNewIntent(data: Intent) {
        super.handleOnNewIntent(data)
        val hasNotifExtra = data.hasExtra(LocalNotificationManager.NOTIFICATION_INTENT_KEY)
        if (Intent.ACTION_MAIN != data.action && !hasNotifExtra) {
            return
        }
        if (hasNotifExtra) {
            bridge?.webView?.post {
                try {
                    bridge?.webView?.evaluateJavascript("window.__yaadOpenedFromNotification = true;", null)
                } catch (e: Exception) {
                }
            }
        }
        if (data.getBooleanExtra("yaad_handled_launch_intent", false)) {
            return
        }
        data.putExtra("yaad_handled_launch_intent", true)
        val dataJson = manager.handleNotificationActionPerformed(data, notificationStorage)
        if (dataJson != null) {
            notifyListeners("localNotificationActionPerformed", dataJson, true)
        }
    }`;

pluginContent = applyPatchOrVerify(
  pluginContent,
  'LocalNotificationsPlugin.kt',
  'handleOnNewIntent deduplication guard and __yaadOpenedFromNotification flag',
  origHandleOnNewIntent,
  patchedHandleOnNewIntent,
  'window.__yaadOpenedFromNotification = true;',
  [legacyHandleOnNewIntentV1]
);

const origPermissionsBlock = `    @PluginMethod
    override fun checkPermissions(call: PluginCall) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            val permissionsResultJSON = JSObject()
            permissionsResultJSON.put("display", getNotificationPermissionText())
            call.resolve(permissionsResultJSON)
        } else {
            super.checkPermissions(call)
        }
    }

    @PluginMethod
    override fun requestPermissions(call: PluginCall) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU || getPermissionState(LOCAL_NOTIFICATIONS) == PermissionState.GRANTED) {
            val permissionsResultJSON = JSObject()
            permissionsResultJSON.put("display", getNotificationPermissionText())
            call.resolve(permissionsResultJSON)
        } else {
            requestPermissionForAlias(LOCAL_NOTIFICATIONS, call, "permissionsCallback")
        }
    }`;

const patchedPermissionsBlock = `    private fun buildAllPermissionsJSON(): JSObject {
        val permissionsResultJSON = JSObject()
        val notifEnabled = manager.areNotificationsEnabled() && (
            Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
                androidx.core.content.ContextCompat.checkSelfPermission(
                    context,
                    Manifest.permission.POST_NOTIFICATIONS
                ) == android.content.pm.PackageManager.PERMISSION_GRANTED
        )
        permissionsResultJSON.put("display", if (notifEnabled) "granted" else "denied")
        val micGranted = androidx.core.content.ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.RECORD_AUDIO
        ) == android.content.pm.PackageManager.PERMISSION_GRANTED
        permissionsResultJSON.put("microphone", if (micGranted) "granted" else "denied")

        val camGranted = androidx.core.content.ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.CAMERA
        ) == android.content.pm.PackageManager.PERMISSION_GRANTED
        permissionsResultJSON.put("camera", if (camGranted) "granted" else "denied")

        val locGranted = androidx.core.content.ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.ACCESS_FINE_LOCATION
        ) == android.content.pm.PackageManager.PERMISSION_GRANTED ||
            androidx.core.content.ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.ACCESS_COARSE_LOCATION
            ) == android.content.pm.PackageManager.PERMISSION_GRANTED
        permissionsResultJSON.put("location", if (locGranted) "granted" else "denied")

        val exactAlarmGranted = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            val am = context.getSystemService(Context.ALARM_SERVICE) as? android.app.AlarmManager
            am?.canScheduleExactAlarms() == true
        } else {
            true
        }
        permissionsResultJSON.put("exactAlarm", if (exactAlarmGranted) "granted" else "denied")

        val fullScreenIntentGranted = if (Build.VERSION.SDK_INT >= 34) {
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? android.app.NotificationManager
            nm?.canUseFullScreenIntent() == true
        } else {
            true
        }
        permissionsResultJSON.put("fullScreenIntent", if (fullScreenIntentGranted) "granted" else "denied")
        return permissionsResultJSON
    }

    @PluginMethod
    override fun checkPermissions(call: PluginCall) {
        call.resolve(buildAllPermissionsJSON())
    }

    @PluginMethod
    override fun requestPermissions(call: PluginCall) {
        val requested = call.getArray("permissions")
        if (requested != null && requested.length() > 0) {
            val firstAlias = requested.optString(0, LOCAL_NOTIFICATIONS)
            if (firstAlias == "microphone" || firstAlias == "camera" || firstAlias == "location") {
                if (getPermissionState(firstAlias) == PermissionState.GRANTED) {
                    call.resolve(buildAllPermissionsJSON())
                } else {
                    requestPermissionForAlias(firstAlias, call, "permissionsCallback")
                }
                return
            }
        }
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU || getPermissionState(LOCAL_NOTIFICATIONS) == PermissionState.GRANTED) {
            call.resolve(buildAllPermissionsJSON())
        } else {
            requestPermissionForAlias(LOCAL_NOTIFICATIONS, call, "permissionsCallback")
        }
    }`;

const legacyPermissionsBlockV2 = `    private fun buildAllPermissionsJSON(): JSObject {
        val permissionsResultJSON = JSObject()
        permissionsResultJSON.put("display", getNotificationPermissionText())
        val micGranted = androidx.core.content.ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.RECORD_AUDIO
        ) == android.content.pm.PackageManager.PERMISSION_GRANTED
        permissionsResultJSON.put("microphone", if (micGranted) "granted" else "denied")

        val camGranted = androidx.core.content.ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.CAMERA
        ) == android.content.pm.PackageManager.PERMISSION_GRANTED
        permissionsResultJSON.put("camera", if (camGranted) "granted" else "denied")

        val locGranted = androidx.core.content.ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.ACCESS_FINE_LOCATION
        ) == android.content.pm.PackageManager.PERMISSION_GRANTED ||
            androidx.core.content.ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.ACCESS_COARSE_LOCATION
            ) == android.content.pm.PackageManager.PERMISSION_GRANTED
        permissionsResultJSON.put("location", if (locGranted) "granted" else "denied")

        val storageGranted = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            android.os.Environment.isExternalStorageManager() ||
                (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                    androidx.core.content.ContextCompat.checkSelfPermission(
                        context,
                        Manifest.permission.READ_MEDIA_IMAGES
                    ) == android.content.pm.PackageManager.PERMISSION_GRANTED)
        } else {
            androidx.core.content.ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.WRITE_EXTERNAL_STORAGE
            ) == android.content.pm.PackageManager.PERMISSION_GRANTED ||
                androidx.core.content.ContextCompat.checkSelfPermission(
                    context,
                    Manifest.permission.READ_EXTERNAL_STORAGE
                ) == android.content.pm.PackageManager.PERMISSION_GRANTED
        }
        permissionsResultJSON.put("storage", if (storageGranted) "granted" else "denied")
        return permissionsResultJSON
    }

    @PluginMethod
    override fun checkPermissions(call: PluginCall) {
        call.resolve(buildAllPermissionsJSON())
    }

    @PluginMethod
    override fun requestPermissions(call: PluginCall) {
        val requested = call.getArray("permissions")
        if (requested != null && requested.length() > 0) {
            val firstAlias = requested.optString(0, LOCAL_NOTIFICATIONS)
            if (firstAlias == "microphone" || firstAlias == "camera" || firstAlias == "location") {
                if (getPermissionState(firstAlias) == PermissionState.GRANTED) {
                    call.resolve(buildAllPermissionsJSON())
                } else {
                    requestPermissionForAlias(firstAlias, call, "permissionsCallback")
                }
                return
            }
        }
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU || getPermissionState(LOCAL_NOTIFICATIONS) == PermissionState.GRANTED) {
            call.resolve(buildAllPermissionsJSON())
        } else {
            requestPermissionForAlias(LOCAL_NOTIFICATIONS, call, "permissionsCallback")
        }
    }`;

const legacyPermissionsBlockV1 = `    private fun buildAllPermissionsJSON(): JSObject {
        val permissionsResultJSON = JSObject()
        permissionsResultJSON.put("display", getNotificationPermissionText())
        val micGranted = androidx.core.content.ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.RECORD_AUDIO
        ) == android.content.pm.PackageManager.PERMISSION_GRANTED
        permissionsResultJSON.put("microphone", if (micGranted) "granted" else "denied")

        val camGranted = androidx.core.content.ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.CAMERA
        ) == android.content.pm.PackageManager.PERMISSION_GRANTED
        permissionsResultJSON.put("camera", if (camGranted) "granted" else "denied")

        val locGranted = androidx.core.content.ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.ACCESS_FINE_LOCATION
        ) == android.content.pm.PackageManager.PERMISSION_GRANTED ||
            androidx.core.content.ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.ACCESS_COARSE_LOCATION
            ) == android.content.pm.PackageManager.PERMISSION_GRANTED
        permissionsResultJSON.put("location", if (locGranted) "granted" else "denied")

        val storageGranted = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            android.os.Environment.isExternalStorageManager()
        } else {
            androidx.core.content.ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.WRITE_EXTERNAL_STORAGE
            ) == android.content.pm.PackageManager.PERMISSION_GRANTED
        }
        permissionsResultJSON.put("storage", if (storageGranted) "granted" else "denied")
        return permissionsResultJSON
    }

    @PluginMethod
    override fun checkPermissions(call: PluginCall) {
        call.resolve(buildAllPermissionsJSON())
    }

    @PluginMethod
    override fun requestPermissions(call: PluginCall) {
        val requested = call.getArray("permissions")
        if (requested != null && requested.length() > 0) {
            val firstAlias = requested.optString(0, LOCAL_NOTIFICATIONS)
            if (firstAlias == "microphone" || firstAlias == "camera" || firstAlias == "location") {
                requestPermissionForAlias(firstAlias, call, "permissionsCallback")
                return
            }
        }
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU || getPermissionState(LOCAL_NOTIFICATIONS) == PermissionState.GRANTED) {
            call.resolve(buildAllPermissionsJSON())
        } else {
            requestPermissionForAlias(LOCAL_NOTIFICATIONS, call, "permissionsCallback")
        }
    }`;

const legacyPermissionsBlockV3 = `    private fun buildAllPermissionsJSON(): JSObject {
        val permissionsResultJSON = JSObject()
        val notifEnabled = manager.areNotificationsEnabled() && (
            Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
                androidx.core.content.ContextCompat.checkSelfPermission(
                    context,
                    Manifest.permission.POST_NOTIFICATIONS
                ) == android.content.pm.PackageManager.PERMISSION_GRANTED
        )
        permissionsResultJSON.put("display", if (notifEnabled) "granted" else "denied")
        val micGranted = androidx.core.content.ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.RECORD_AUDIO
        ) == android.content.pm.PackageManager.PERMISSION_GRANTED
        permissionsResultJSON.put("microphone", if (micGranted) "granted" else "denied")

        val camGranted = androidx.core.content.ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.CAMERA
        ) == android.content.pm.PackageManager.PERMISSION_GRANTED
        permissionsResultJSON.put("camera", if (camGranted) "granted" else "denied")

        val locGranted = androidx.core.content.ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.ACCESS_FINE_LOCATION
        ) == android.content.pm.PackageManager.PERMISSION_GRANTED ||
            androidx.core.content.ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.ACCESS_COARSE_LOCATION
            ) == android.content.pm.PackageManager.PERMISSION_GRANTED
        permissionsResultJSON.put("location", if (locGranted) "granted" else "denied")

        // Strict storage check: on Android 11+ (API 30+), creating backup folder in shared storage requires All Files Access
        val storageGranted = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            android.os.Environment.isExternalStorageManager()
        } else {
            androidx.core.content.ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.WRITE_EXTERNAL_STORAGE
            ) == android.content.pm.PackageManager.PERMISSION_GRANTED ||
                androidx.core.content.ContextCompat.checkSelfPermission(
                    context,
                    Manifest.permission.READ_EXTERNAL_STORAGE
                ) == android.content.pm.PackageManager.PERMISSION_GRANTED
        }
        permissionsResultJSON.put("storage", if (storageGranted) "granted" else "denied")
        return permissionsResultJSON
    }

    @PluginMethod
    override fun checkPermissions(call: PluginCall) {
        call.resolve(buildAllPermissionsJSON())
    }

    @PluginMethod
    override fun requestPermissions(call: PluginCall) {
        val requested = call.getArray("permissions")
        if (requested != null && requested.length() > 0) {
            val firstAlias = requested.optString(0, LOCAL_NOTIFICATIONS)
            if (firstAlias == "microphone" || firstAlias == "camera" || firstAlias == "location") {
                if (getPermissionState(firstAlias) == PermissionState.GRANTED) {
                    call.resolve(buildAllPermissionsJSON())
                } else {
                    requestPermissionForAlias(firstAlias, call, "permissionsCallback")
                }
                return
            }
        }
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU || getPermissionState(LOCAL_NOTIFICATIONS) == PermissionState.GRANTED) {
            call.resolve(buildAllPermissionsJSON())
        } else {
            requestPermissionForAlias(LOCAL_NOTIFICATIONS, call, "permissionsCallback")
        }
    }`;

pluginContent = applyPatchOrVerify(
  pluginContent,
  'LocalNotificationsPlugin.kt',
  'checkPermissions and requestPermissions for all app permissions',
  origPermissionsBlock,
  patchedPermissionsBlock,
  'permissionsResultJSON.put("exactAlarm"',
  [legacyPermissionsBlockV1, legacyPermissionsBlockV2, legacyPermissionsBlockV3]
);

const origPermCallback = `    @PermissionCallback
    private fun permissionsCallback(call: PluginCall) {
        val permissionsResultJSON = JSObject()
        permissionsResultJSON.put("display", getNotificationPermissionText())
        call.resolve(permissionsResultJSON)
    }`;

const patchedPermCallback = `    @PermissionCallback
    private fun permissionsCallback(call: PluginCall) {
        // Resolve all native permissions status after dialog
        call.resolve(buildAllPermissionsJSON())
    }`;

pluginContent = applyPatchOrVerify(
  pluginContent,
  'LocalNotificationsPlugin.kt',
  'permissionsCallback returning buildAllPermissionsJSON',
  origPermCallback,
  patchedPermCallback,
  '// Resolve all native permissions status after dialog'
);

const origDispatchReceived = `    internal fun dispatchReceived(notification: JSObject?) {
        notifyListeners("localNotificationReceived", notification, true)
    }`;

const legacyDispatchReceived = `    internal fun dispatchReceived(notification: JSObject?) {
        notifyListeners("localNotificationReceived", notification, true)
    }

    internal fun dispatchActionPerformed(dataJson: JSObject) {
        notifyListeners("localNotificationActionPerformed", dataJson, true)
    }`;

const legacyDispatchReceivedV2 = `    @PluginMethod
    fun playNotificationSound(call: PluginCall) {
        val soundName = call.getString("sound", "digital_beep.wav") ?: "digital_beep.wav"
        val loop = call.getBoolean("loop", false) ?: false
        try {
            stopActiveMediaPlayer()
            val cleanName = soundName.substringBeforeLast(".")
            val resId = context.resources.getIdentifier(cleanName, "raw", context.packageName)
            val mp = android.media.MediaPlayer()
            val attrs = android.media.AudioAttributes.Builder()
                .setUsage(android.media.AudioAttributes.USAGE_NOTIFICATION)
                .setContentType(android.media.AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build()
            mp.setAudioAttributes(attrs)
            if (resId != 0) {
                val afd = context.resources.openRawResourceFd(resId)
                mp.setDataSource(afd.fileDescriptor, afd.startOffset, afd.length)
                afd.close()
            } else {
                val afd = context.assets.openFd("public/sounds/\$soundName")
                mp.setDataSource(afd.fileDescriptor, afd.startOffset, afd.length)
                afd.close()
            }
            mp.isLooping = loop
            mp.setOnCompletionListener { player ->
                try {
                    player.release()
                } catch (e: Exception) {
                }
                if (activeMediaPlayer === player) {
                    activeMediaPlayer = null
                }
            }
            mp.prepare()
            mp.start()
            activeMediaPlayer = mp
            call.resolve()
        } catch (e: Exception) {
            call.reject("Failed to play notification sound: \${e.message}")
        }
    }

    @PluginMethod
    fun stopNotificationSound(call: PluginCall) {
        stopActiveMediaPlayer()
        call.resolve()
    }

    internal fun dispatchReceived(notification: JSObject?) {
        notifyListeners("localNotificationReceived", notification, true)
    }

    internal fun dispatchActionPerformed(dataJson: JSObject) {
        notifyListeners("localNotificationActionPerformed", dataJson, true)
    }`;

const legacyDispatchReceivedV3 = `    @PluginMethod
    fun setMicListeningMute(call: PluginCall) {
        val muted = call.getBoolean("muted", false) ?: false
        setMicListeningMuteState(context, muted)
        call.resolve()
    }

    @PluginMethod
    fun playNotificationSound(call: PluginCall) {
        val soundName = call.getString("sound", "digital_beep.wav") ?: "digital_beep.wav"
        val loop = call.getBoolean("loop", false) ?: false
        try {
            setMicListeningMuteState(context, false)
            stopActiveMediaPlayer()
            val cleanName = soundName.substringBeforeLast(".")
            val resId = context.resources.getIdentifier(cleanName, "raw", context.packageName)
            val mp = android.media.MediaPlayer()
            val attrs = android.media.AudioAttributes.Builder()
                .setUsage(android.media.AudioAttributes.USAGE_NOTIFICATION)
                .setContentType(android.media.AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build()
            mp.setAudioAttributes(attrs)
            if (resId != 0) {
                val afd = context.resources.openRawResourceFd(resId)
                mp.setDataSource(afd.fileDescriptor, afd.startOffset, afd.length)
                afd.close()
            } else {
                val afd = context.assets.openFd("public/sounds/\$soundName")
                mp.setDataSource(afd.fileDescriptor, afd.startOffset, afd.length)
                afd.close()
            }
            mp.isLooping = loop
            mp.setOnCompletionListener { player ->
                try {
                    player.release()
                } catch (e: Exception) {
                }
                if (activeMediaPlayer === player) {
                    activeMediaPlayer = null
                }
            }
            mp.prepare()
            mp.start()
            activeMediaPlayer = mp
            call.resolve()
        } catch (e: Exception) {
            call.reject("Failed to play notification sound: \${e.message}")
        }
    }

    @PluginMethod
    fun stopNotificationSound(call: PluginCall) {
        stopActiveMediaPlayer()
        call.resolve()
    }

    internal fun dispatchReceived(notification: JSObject?) {
        notifyListeners("localNotificationReceived", notification, true)
    }

    internal fun dispatchActionPerformed(dataJson: JSObject) {
        notifyListeners("localNotificationActionPerformed", dataJson, true)
    }`;

const legacyDispatchReceivedV4 = `    @PluginMethod
    fun playNotificationSound(call: PluginCall) {
        val soundName = call.getString("sound", "digital_beep.wav") ?: "digital_beep.wav"
        val loop = call.getBoolean("loop", false) ?: false
        try {
            // Ensure no status-bar notification sound overlaps with in-app alarm sound
            try {
                androidx.core.app.NotificationManagerCompat.from(context).cancelAll()
            } catch (e: Exception) {
            }
            stopActiveMediaPlayer()
            val cleanName = soundName.substringBeforeLast(".")
            val resId = context.resources.getIdentifier(cleanName, "raw", context.packageName)
            val mp = android.media.MediaPlayer()
            val attrs = android.media.AudioAttributes.Builder()
                .setUsage(android.media.AudioAttributes.USAGE_NOTIFICATION)
                .setContentType(android.media.AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build()
            mp.setAudioAttributes(attrs)
            if (resId != 0) {
                val afd = context.resources.openRawResourceFd(resId)
                mp.setDataSource(afd.fileDescriptor, afd.startOffset, afd.length)
                afd.close()
            } else {
                val afd = context.assets.openFd("public/sounds/\$soundName")
                mp.setDataSource(afd.fileDescriptor, afd.startOffset, afd.length)
                afd.close()
            }
            mp.isLooping = loop
            mp.setOnCompletionListener { player ->
                try {
                    player.release()
                } catch (e: Exception) {
                }
                if (activeMediaPlayer === player) {
                    activeMediaPlayer = null
                }
            }
            mp.prepare()
            mp.start()
            activeMediaPlayer = mp
            call.resolve()
        } catch (e: Exception) {
            call.reject("Failed to play notification sound: \${e.message}")
        }
    }

    @PluginMethod
    fun stopNotificationSound(call: PluginCall) {
        stopActiveMediaPlayer()
        call.resolve()
    }

    internal fun dispatchReceived(notification: JSObject?) {
        notifyListeners("localNotificationReceived", notification, true)
    }

    internal fun dispatchActionPerformed(dataJson: JSObject) {
        notifyListeners("localNotificationActionPerformed", dataJson, true)
    }`;

const legacyDispatchReceivedV5 = `    @PluginMethod
    fun playNotificationSound(call: PluginCall) {
        val soundName = call.getString("sound", "digital_beep.wav") ?: "digital_beep.wav"
        val loop = call.getBoolean("loop", false) ?: false
        val volume = (call.getFloat("volume", 1.0f) ?: 1.0f).coerceIn(0f, 1f)
        try {
            if (loop) {
                // Ensure no status-bar notification sound overlaps with in-app alarm sound
                try {
                    androidx.core.app.NotificationManagerCompat.from(context).cancelAll()
                } catch (e: Exception) {
                }
            }
            stopActiveMediaPlayer()
            val cleanName = soundName.substringBeforeLast(".")
            val resId = context.resources.getIdentifier(cleanName, "raw", context.packageName)
            val mp = android.media.MediaPlayer()
            val am = context.getSystemService(Context.AUDIO_SERVICE) as? android.media.AudioManager
            val notifVol = am?.getStreamVolume(android.media.AudioManager.STREAM_NOTIFICATION) ?: 1
            val useMediaStream = !loop || notifVol <= 0
            val attrs = android.media.AudioAttributes.Builder()
                .setUsage(if (useMediaStream) android.media.AudioAttributes.USAGE_MEDIA else android.media.AudioAttributes.USAGE_NOTIFICATION)
                .setContentType(if (useMediaStream) android.media.AudioAttributes.CONTENT_TYPE_MUSIC else android.media.AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build()
            mp.setAudioAttributes(attrs)
            if (resId != 0) {
                val afd = context.resources.openRawResourceFd(resId)
                mp.setDataSource(afd.fileDescriptor, afd.startOffset, afd.length)
                afd.close()
            } else {
                val afd = try {
                    context.assets.openFd("public/\$soundName")
                } catch (e: Exception) {
                    context.assets.openFd("public/sounds/\$soundName")
                }
                mp.setDataSource(afd.fileDescriptor, afd.startOffset, afd.length)
                afd.close()
            }
            mp.setVolume(volume, volume)
            mp.isLooping = loop
            mp.setOnCompletionListener { player ->
                try {
                    player.release()
                } catch (e: Exception) {
                }
                if (activeMediaPlayer === player) {
                    activeMediaPlayer = null
                }
            }
            mp.prepare()
            mp.start()
            activeMediaPlayer = mp
            call.resolve()
        } catch (e: Exception) {
            call.reject("Failed to play notification sound: \${e.message}")
        }
    }

    @PluginMethod
    fun stopNotificationSound(call: PluginCall) {
        stopActiveMediaPlayer()
        call.resolve()
    }

    internal fun dispatchReceived(notification: JSObject?) {
        notifyListeners("localNotificationReceived", notification, true)
    }

    internal fun dispatchActionPerformed(dataJson: JSObject) {
        notifyListeners("localNotificationActionPerformed", dataJson, true)
    }`;

const legacyDispatchReceivedV6 = `    @PluginMethod
    fun playNotificationSound(call: PluginCall) {
        val soundName = call.getString("sound", "digital_beep.wav") ?: "digital_beep.wav"
        val loop = call.getBoolean("loop", false) ?: false
        val volume = (call.getFloat("volume", 1.0f) ?: 1.0f).coerceIn(0f, 1f)
        try {
            if (loop) {
                // Ensure no status-bar notification sound overlaps with in-app alarm sound
                try {
                    androidx.core.app.NotificationManagerCompat.from(context).cancelAll()
                } catch (e: Exception) {
                }
            }
            stopActiveMediaPlayer()
            val cleanName = soundName.substringBeforeLast(".")
            val resId = context.resources.getIdentifier(cleanName, "raw", context.packageName)
            val mp = android.media.MediaPlayer()
            val am = context.getSystemService(Context.AUDIO_SERVICE) as? android.media.AudioManager
            val notifVol = am?.getStreamVolume(android.media.AudioManager.STREAM_NOTIFICATION) ?: 1
            val useMediaStream = !loop || notifVol <= 0
            val attrs = android.media.AudioAttributes.Builder()
                .setUsage(if (useMediaStream) android.media.AudioAttributes.USAGE_MEDIA else android.media.AudioAttributes.USAGE_NOTIFICATION)
                .setContentType(if (useMediaStream) android.media.AudioAttributes.CONTENT_TYPE_MUSIC else android.media.AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build()
            mp.setAudioAttributes(attrs)
            if (resId != 0) {
                val afd = context.resources.openRawResourceFd(resId)
                mp.setDataSource(afd.fileDescriptor, afd.startOffset, afd.length)
                afd.close()
            } else {
                val afd = try {
                    context.assets.openFd("public/\$soundName")
                } catch (e: Exception) {
                    context.assets.openFd("public/sounds/\$soundName")
                }
                mp.setDataSource(afd.fileDescriptor, afd.startOffset, afd.length)
                afd.close()
            }
            mp.setVolume(volume, volume)
            mp.isLooping = loop
            mp.setOnCompletionListener { player ->
                try {
                    player.release()
                } catch (e: Exception) {
                }
                if (activeMediaPlayer === player) {
                    activeMediaPlayer = null
                }
            }
            mp.prepare()
            mp.start()
            activeMediaPlayer = mp
            call.resolve()
        } catch (e: Exception) {
            call.reject("Failed to play notification sound: \${e.message}")
        }
    }

    @PluginMethod
    fun stopNotificationSound(call: PluginCall) {
        stopActiveMediaPlayer()
        call.resolve()
    }

    @PluginMethod
    fun pickBackupFolder(call: PluginCall) {
        try {
            val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE)
            intent.addFlags(
                Intent.FLAG_GRANT_READ_URI_PERMISSION or
                    Intent.FLAG_GRANT_WRITE_URI_PERMISSION or
                    Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION or
                    Intent.FLAG_GRANT_PREFIX_URI_PERMISSION
            )
            startActivityForResult(call, intent, "backupFolderPickedCallback")
        } catch (e: Exception) {
            val res = JSObject()
            res.put("granted", false)
            res.put("cancelled", false)
            res.put("error", e.message ?: "Failed to open folder picker")
            call.resolve(res)
        }
    }

    @ActivityCallback
    private fun backupFolderPickedCallback(call: PluginCall, result: ActivityResult) {
        val res = JSObject()
        val dataUri = result.data?.data
        if (result.resultCode != android.app.Activity.RESULT_OK || dataUri == null) {
            res.put("granted", false)
            res.put("cancelled", true)
            call.resolve(res)
            return
        }
        try {
            val rawFlags = result.data?.flags ?: 0
            val rwMask = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
            val takeFlags = if ((rawFlags and rwMask) != 0) (rawFlags and rwMask) else rwMask
            try {
                context.contentResolver.takePersistableUriPermission(dataUri, takeFlags)
            } catch (e: Exception) {
                try {
                    context.contentResolver.takePersistableUriPermission(dataUri, rwMask)
                } catch (ignored: Exception) {
                }
            }
            val folderLabel = extractSafFolderLabel(dataUri)
            val prefs = context.getSharedPreferences("yaad_saf_backup_prefs", Context.MODE_PRIVATE)
            prefs.edit()
                .putString("tree_uri", dataUri.toString())
                .putString("folder_label", folderLabel)
                .apply()

            val existingData = readBackupJsonFromTreeUri(dataUri)
            res.put("granted", true)
            res.put("cancelled", false)
            res.put("uri", dataUri.toString())
            res.put("folderName", folderLabel)
            if (existingData != null) {
                res.put("data", existingData)
            }
            call.resolve(res)
        } catch (e: Exception) {
            res.put("granted", false)
            res.put("cancelled", false)
            res.put("error", e.message ?: "Failed to persist folder access")
            call.resolve(res)
        }
    }

    @PluginMethod
    fun getBackupFolderInfo(call: PluginCall) {
        val res = JSObject()
        val treeUri = getPersistedSafTreeUri()
        if (treeUri == null) {
            res.put("granted", false)
            call.resolve(res)
            return
        }
        val prefs = context.getSharedPreferences("yaad_saf_backup_prefs", Context.MODE_PRIVATE)
        val savedLabel = prefs.getString("folder_label", null) ?: extractSafFolderLabel(treeUri)
        res.put("granted", true)
        res.put("uri", treeUri.toString())
        res.put("folderName", savedLabel)
        call.resolve(res)
    }

    @PluginMethod
    fun writeBackupToSafFolder(call: PluginCall) {
        val res = JSObject()
        val payload = call.getString("data")
        val fileName = call.getString("fileName") ?: "yaad_backup.json"
        if (payload == null) {
            res.put("ok", false)
            res.put("reason", "empty_payload")
            call.resolve(res)
            return
        }
        val treeUri = getPersistedSafTreeUri()
        if (treeUri == null) {
            res.put("ok", false)
            res.put("reason", "no_folder")
            call.resolve(res)
            return
        }
        try {
            val written = writeTextToSafFolder(treeUri, fileName, payload)
            res.put("ok", written)
            call.resolve(res)
        } catch (e: Exception) {
            res.put("ok", false)
            res.put("error", e.message ?: "SAF write error")
            call.resolve(res)
        }
    }

    @PluginMethod
    fun readBackupFromSafFolder(call: PluginCall) {
        val res = JSObject()
        val treeUri = getPersistedSafTreeUri()
        if (treeUri == null) {
            res.put("ok", false)
            res.put("reason", "no_folder")
            call.resolve(res)
            return
        }
        try {
            val prefs = context.getSharedPreferences("yaad_saf_backup_prefs", Context.MODE_PRIVATE)
            val savedLabel = prefs.getString("folder_label", null) ?: extractSafFolderLabel(treeUri)
            val content = readBackupJsonFromTreeUri(treeUri)
            res.put("ok", content != null)
            res.put("folderName", savedLabel)
            if (content != null) {
                res.put("data", content)
            }
            call.resolve(res)
        } catch (e: Exception) {
            res.put("ok", false)
            res.put("error", e.message ?: "SAF read error")
            call.resolve(res)
        }
    }

    @PluginMethod
    fun clearBackupFolder(call: PluginCall) {
        val res = JSObject()
        try {
            val prefs = context.getSharedPreferences("yaad_saf_backup_prefs", Context.MODE_PRIVATE)
            val rawUri = prefs.getString("tree_uri", null)
            if (!rawUri.isNullOrEmpty()) {
                try {
                    val uri = Uri.parse(rawUri)
                    context.contentResolver.releasePersistableUriPermission(
                        uri,
                        Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                    )
                } catch (ignored: Exception) {
                }
            }
            prefs.edit().remove("tree_uri").remove("folder_label").apply()
            res.put("ok", true)
        } catch (e: Exception) {
            res.put("ok", false)
        }
        call.resolve(res)
    }

    private fun getPersistedSafTreeUri(): Uri? {
        return try {
            val prefs = context.getSharedPreferences("yaad_saf_backup_prefs", Context.MODE_PRIVATE)
            val rawUri = prefs.getString("tree_uri", null) ?: return null
            val parsed = Uri.parse(rawUri)
            val hasPerm = context.contentResolver.persistedUriPermissions.any { perm ->
                perm.uri == parsed && perm.isReadPermission && perm.isWritePermission
            }
            if (hasPerm) parsed else null
        } catch (e: Exception) {
            null
        }
    }

    private fun extractSafFolderLabel(treeUri: Uri): String {
        return try {
            val docId = android.provider.DocumentsContract.getTreeDocumentId(treeUri) ?: ""
            val afterColon = if (docId.contains(":")) docId.substringAfter(":") else docId
            val cleaned = afterColon.trim().trim('/')
            if (cleaned.isNotEmpty()) cleaned else (treeUri.lastPathSegment ?: "YAAD")
        } catch (e: Exception) {
            "YAAD"
        }
    }

    private fun findSafBackupFileUri(
        treeUri: Uri,
        targetFileName: String,
        fallbackAnyBackupJson: Boolean = false
    ): Uri? {
        return try {
            val treeDocId = android.provider.DocumentsContract.getTreeDocumentId(treeUri)
            val childrenUri = android.provider.DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, treeDocId)
            val projection = arrayOf(
                android.provider.DocumentsContract.Document.COLUMN_DOCUMENT_ID,
                android.provider.DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                android.provider.DocumentsContract.Document.COLUMN_LAST_MODIFIED
            )
            var exactDocId: String? = null
            var bestFallbackDocId: String? = null
            var bestFallbackMod = -1L

            val cursor = context.contentResolver.query(childrenUri, projection, null, null, null)
            cursor?.use { c ->
                val idIdx = c.getColumnIndex(android.provider.DocumentsContract.Document.COLUMN_DOCUMENT_ID)
                val nameIdx = c.getColumnIndex(android.provider.DocumentsContract.Document.COLUMN_DISPLAY_NAME)
                val modIdx = c.getColumnIndex(android.provider.DocumentsContract.Document.COLUMN_LAST_MODIFIED)
                while (c.moveToNext()) {
                    val docId = if (idIdx >= 0) c.getString(idIdx) else null
                    val name = if (nameIdx >= 0) c.getString(nameIdx) else null
                    if (docId.isNullOrEmpty() || name.isNullOrEmpty()) continue
                    if (name.equals(targetFileName, ignoreCase = false) || name.equals(targetFileName, ignoreCase = true)) {
                        exactDocId = docId
                        break
                    }
                    if (fallbackAnyBackupJson && name.lowercase().endsWith(".json") && name.lowercase().contains("yaad")) {
                        val mod = if (modIdx >= 0) c.getLong(modIdx) else 0L
                        if (mod >= bestFallbackMod) {
                            bestFallbackMod = mod
                            bestFallbackDocId = docId
                        }
                    }
                }
            }
            val chosenId = exactDocId ?: bestFallbackDocId ?: return null
            android.provider.DocumentsContract.buildDocumentUriUsingTree(treeUri, chosenId)
        } catch (e: Exception) {
            null
        }
    }

    private fun readSafDocumentText(docUri: Uri): String? {
        return try {
            val input = context.contentResolver.openInputStream(docUri) ?: return null
            input.use { stream ->
                val buffer = java.io.ByteArrayOutputStream()
                val chunk = ByteArray(4096)
                var readLen: Int
                while (true) {
                    readLen = stream.read(chunk)
                    if (readLen <= 0) break
                    buffer.write(chunk, 0, readLen)
                }
                buffer.toString(java.nio.charset.StandardCharsets.UTF_8.name())
            }
        } catch (e: Exception) {
            null
        }
    }

    private fun readBackupJsonFromTreeUri(treeUri: Uri): String? {
        val docUri = findSafBackupFileUri(treeUri, "yaad_backup.json", true) ?: return null
        return readSafDocumentText(docUri)
    }

    private fun writeTextToSafFolder(treeUri: Uri, fileName: String, content: String): Boolean {
        val bytes = content.toByteArray(java.nio.charset.StandardCharsets.UTF_8)
        var targetDocUri = findSafBackupFileUri(treeUri, fileName, false)
        if (targetDocUri != null) {
            for (mode in arrayOf("rwt", "wt")) {
                try {
                    val out = context.contentResolver.openOutputStream(targetDocUri, mode)
                    if (out != null) {
                        out.use { stream ->
                            stream.write(bytes)
                            stream.flush()
                        }
                        return true
                    }
                } catch (ignored: Exception) {
                }
            }
            try {
                android.provider.DocumentsContract.deleteDocument(context.contentResolver, targetDocUri)
                targetDocUri = null
            } catch (ignored: Exception) {
            }
        }

        val treeDocId = android.provider.DocumentsContract.getTreeDocumentId(treeUri)
        val parentDocUri = android.provider.DocumentsContract.buildDocumentUriUsingTree(treeUri, treeDocId)
        val createdUri = android.provider.DocumentsContract.createDocument(
            context.contentResolver,
            parentDocUri,
            "application/json",
            fileName
        ) ?: return false

        val out = context.contentResolver.openOutputStream(createdUri, "w") ?: return false
        out.use { stream ->
            stream.write(bytes)
            stream.flush()
        }
        return true
    }

    internal fun dispatchReceived(notification: JSObject?) {
        notifyListeners("localNotificationReceived", notification, true)
    }

    internal fun dispatchActionPerformed(dataJson: JSObject) {
        notifyListeners("localNotificationActionPerformed", dataJson, true)
    }`;

const patchedDispatchReceived = `    @PluginMethod
    fun playNotificationSound(call: PluginCall) {
        val soundName = call.getString("sound", "digital_beep.wav") ?: "digital_beep.wav"
        val loop = call.getBoolean("loop", false) ?: false
        val volume = (call.getFloat("volume", 1.0f) ?: 1.0f).coerceIn(0f, 1f)
        try {
            if (loop) {
                // Ensure no status-bar notification sound overlaps with in-app alarm sound
                try {
                    androidx.core.app.NotificationManagerCompat.from(context).cancelAll()
                } catch (e: Exception) {
                }
            }
            stopActiveMediaPlayer()
            val cleanName = soundName.substringBeforeLast(".")
            val resId = context.resources.getIdentifier(cleanName, "raw", context.packageName)
            val mp = android.media.MediaPlayer()
            val am = context.getSystemService(Context.AUDIO_SERVICE) as? android.media.AudioManager
            val notifVol = am?.getStreamVolume(android.media.AudioManager.STREAM_NOTIFICATION) ?: 1
            val useMediaStream = !loop || notifVol <= 0
            val attrs = android.media.AudioAttributes.Builder()
                .setUsage(if (useMediaStream) android.media.AudioAttributes.USAGE_MEDIA else android.media.AudioAttributes.USAGE_NOTIFICATION)
                .setContentType(if (useMediaStream) android.media.AudioAttributes.CONTENT_TYPE_MUSIC else android.media.AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build()
            mp.setAudioAttributes(attrs)
            if (resId != 0) {
                val afd = context.resources.openRawResourceFd(resId)
                mp.setDataSource(afd.fileDescriptor, afd.startOffset, afd.length)
                afd.close()
            } else {
                val afd = try {
                    context.assets.openFd("public/\$soundName")
                } catch (e: Exception) {
                    context.assets.openFd("public/sounds/\$soundName")
                }
                mp.setDataSource(afd.fileDescriptor, afd.startOffset, afd.length)
                afd.close()
            }
            mp.setVolume(volume, volume)
            mp.isLooping = loop
            mp.setOnCompletionListener { player ->
                try {
                    player.release()
                } catch (e: Exception) {
                }
                if (activeMediaPlayer === player) {
                    activeMediaPlayer = null
                }
            }
            mp.prepare()
            mp.start()
            activeMediaPlayer = mp
            call.resolve()
        } catch (e: Exception) {
            call.reject("Failed to play notification sound: \${e.message}")
        }
    }

    @PluginMethod
    fun stopNotificationSound(call: PluginCall) {
        stopActiveMediaPlayer()
        call.resolve()
    }

    @PluginMethod
    fun pickBackupFolder(call: PluginCall) {
        try {
            val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE)
            intent.addFlags(
                Intent.FLAG_GRANT_READ_URI_PERMISSION or
                    Intent.FLAG_GRANT_WRITE_URI_PERMISSION or
                    Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION or
                    Intent.FLAG_GRANT_PREFIX_URI_PERMISSION
            )
            startActivityForResult(call, intent, "backupFolderPickedCallback")
        } catch (e: Exception) {
            val res = JSObject()
            res.put("granted", false)
            res.put("cancelled", false)
            res.put("error", e.message ?: "Failed to open folder picker")
            call.resolve(res)
        }
    }

    @ActivityCallback
    private fun backupFolderPickedCallback(call: PluginCall, result: ActivityResult) {
        val res = JSObject()
        val dataUri = result.data?.data
        if (result.resultCode != android.app.Activity.RESULT_OK || dataUri == null) {
            res.put("granted", false)
            res.put("cancelled", true)
            call.resolve(res)
            return
        }
        try {
            val rawFlags = result.data?.flags ?: 0
            val rwMask = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
            val takeFlags = if ((rawFlags and rwMask) != 0) (rawFlags and rwMask) else rwMask
            try {
                context.contentResolver.takePersistableUriPermission(dataUri, takeFlags)
            } catch (e: Exception) {
                try {
                    context.contentResolver.takePersistableUriPermission(dataUri, rwMask)
                } catch (ignored: Exception) {
                }
            }
            val folderLabel = extractSafFolderLabel(dataUri)
            val prefs = context.getSharedPreferences("yaad_saf_backup_prefs", Context.MODE_PRIVATE)
            prefs.edit()
                .putString("tree_uri", dataUri.toString())
                .putString("folder_label", folderLabel)
                .apply()

            val existingData = readBackupJsonFromTreeUri(dataUri)
            val prevData = readBackupPrevJsonFromTreeUri(dataUri)
            res.put("granted", true)
            res.put("cancelled", false)
            res.put("uri", dataUri.toString())
            res.put("folderName", folderLabel)
            if (existingData != null) {
                res.put("data", existingData)
            }
            if (prevData != null) {
                res.put("prevData", prevData)
            }
            call.resolve(res)
        } catch (e: Exception) {
            res.put("granted", false)
            res.put("cancelled", false)
            res.put("error", e.message ?: "Failed to persist folder access")
            call.resolve(res)
        }
    }

    @PluginMethod
    fun getBackupFolderInfo(call: PluginCall) {
        val res = JSObject()
        val treeUri = getPersistedSafTreeUri()
        if (treeUri == null) {
            res.put("granted", false)
            call.resolve(res)
            return
        }
        val prefs = context.getSharedPreferences("yaad_saf_backup_prefs", Context.MODE_PRIVATE)
        val savedLabel = prefs.getString("folder_label", null) ?: extractSafFolderLabel(treeUri)
        res.put("granted", true)
        res.put("uri", treeUri.toString())
        res.put("folderName", savedLabel)
        call.resolve(res)
    }

    @PluginMethod
    fun writeBackupToSafFolder(call: PluginCall) {
        val res = JSObject()
        val payload = call.getString("data")
        val fileName = call.getString("fileName") ?: "yaad_backup.json"
        if (payload == null) {
            res.put("ok", false)
            res.put("reason", "empty_payload")
            call.resolve(res)
            return
        }
        val treeUri = getPersistedSafTreeUri()
        if (treeUri == null) {
            res.put("ok", false)
            res.put("reason", "no_folder")
            call.resolve(res)
            return
        }
        try {
            val written = writeTextToSafFolder(treeUri, fileName, payload)
            res.put("ok", written)
            call.resolve(res)
        } catch (e: Exception) {
            res.put("ok", false)
            res.put("error", e.message ?: "SAF write error")
            call.resolve(res)
        }
    }

    @PluginMethod
    fun readBackupFromSafFolder(call: PluginCall) {
        val res = JSObject()
        val treeUri = getPersistedSafTreeUri()
        if (treeUri == null) {
            res.put("ok", false)
            res.put("reason", "no_folder")
            call.resolve(res)
            return
        }
        try {
            val prefs = context.getSharedPreferences("yaad_saf_backup_prefs", Context.MODE_PRIVATE)
            val savedLabel = prefs.getString("folder_label", null) ?: extractSafFolderLabel(treeUri)
            val content = readBackupJsonFromTreeUri(treeUri)
            val prevContent = readBackupPrevJsonFromTreeUri(treeUri)
            res.put("ok", content != null || prevContent != null)
            res.put("folderName", savedLabel)
            if (content != null) {
                res.put("data", content)
            }
            if (prevContent != null) {
                res.put("prevData", prevContent)
            }
            call.resolve(res)
        } catch (e: Exception) {
            res.put("ok", false)
            res.put("error", e.message ?: "SAF read error")
            call.resolve(res)
        }
    }

    @PluginMethod
    fun clearBackupFolder(call: PluginCall) {
        val res = JSObject()
        try {
            val prefs = context.getSharedPreferences("yaad_saf_backup_prefs", Context.MODE_PRIVATE)
            val rawUri = prefs.getString("tree_uri", null)
            if (!rawUri.isNullOrEmpty()) {
                try {
                    val uri = Uri.parse(rawUri)
                    context.contentResolver.releasePersistableUriPermission(
                        uri,
                        Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                    )
                } catch (ignored: Exception) {
                }
            }
            prefs.edit().remove("tree_uri").remove("folder_label").apply()
            res.put("ok", true)
        } catch (e: Exception) {
            res.put("ok", false)
        }
        call.resolve(res)
    }

    private fun getPersistedSafTreeUri(): Uri? {
        return try {
            val prefs = context.getSharedPreferences("yaad_saf_backup_prefs", Context.MODE_PRIVATE)
            val rawUri = prefs.getString("tree_uri", null) ?: return null
            val parsed = Uri.parse(rawUri)
            val hasPerm = context.contentResolver.persistedUriPermissions.any { perm ->
                perm.uri == parsed && perm.isReadPermission && perm.isWritePermission
            }
            if (hasPerm) parsed else null
        } catch (e: Exception) {
            null
        }
    }

    private fun extractSafFolderLabel(treeUri: Uri): String {
        return try {
            val docId = android.provider.DocumentsContract.getTreeDocumentId(treeUri) ?: ""
            val afterColon = if (docId.contains(":")) docId.substringAfter(":") else docId
            val cleaned = afterColon.trim().trim('/')
            if (cleaned.isNotEmpty()) cleaned else (treeUri.lastPathSegment ?: "YAAD")
        } catch (e: Exception) {
            "YAAD"
        }
    }

    private fun findSafBackupFileUri(
        treeUri: Uri,
        targetFileName: String,
        fallbackAnyBackupJson: Boolean = false
    ): Uri? {
        return try {
            val treeDocId = android.provider.DocumentsContract.getTreeDocumentId(treeUri)
            val childrenUri = android.provider.DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, treeDocId)
            val projection = arrayOf(
                android.provider.DocumentsContract.Document.COLUMN_DOCUMENT_ID,
                android.provider.DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                android.provider.DocumentsContract.Document.COLUMN_LAST_MODIFIED
            )
            var exactDocId: String? = null
            var bestFallbackDocId: String? = null
            var bestFallbackMod = -1L

            val cursor = context.contentResolver.query(childrenUri, projection, null, null, null)
            cursor?.use { c ->
                val idIdx = c.getColumnIndex(android.provider.DocumentsContract.Document.COLUMN_DOCUMENT_ID)
                val nameIdx = c.getColumnIndex(android.provider.DocumentsContract.Document.COLUMN_DISPLAY_NAME)
                val modIdx = c.getColumnIndex(android.provider.DocumentsContract.Document.COLUMN_LAST_MODIFIED)
                while (c.moveToNext()) {
                    val docId = if (idIdx >= 0) c.getString(idIdx) else null
                    val name = if (nameIdx >= 0) c.getString(nameIdx) else null
                    if (docId.isNullOrEmpty() || name.isNullOrEmpty()) continue
                    if (name.equals(targetFileName, ignoreCase = false) || name.equals(targetFileName, ignoreCase = true)) {
                        exactDocId = docId
                        break
                    }
                    if (
                        fallbackAnyBackupJson &&
                        !name.equals("yaad_backup.prev.json", ignoreCase = true) &&
                        name.lowercase().endsWith(".json") &&
                        name.lowercase().contains("yaad")
                    ) {
                        val mod = if (modIdx >= 0) c.getLong(modIdx) else 0L
                        if (mod >= bestFallbackMod) {
                            bestFallbackMod = mod
                            bestFallbackDocId = docId
                        }
                    }
                }
            }
            val chosenId = exactDocId ?: bestFallbackDocId ?: return null
            android.provider.DocumentsContract.buildDocumentUriUsingTree(treeUri, chosenId)
        } catch (e: Exception) {
            null
        }
    }

    private fun readSafDocumentText(docUri: Uri): String? {
        return try {
            val input = context.contentResolver.openInputStream(docUri) ?: return null
            input.use { stream ->
                val buffer = java.io.ByteArrayOutputStream()
                val chunk = ByteArray(4096)
                var readLen: Int
                while (true) {
                    readLen = stream.read(chunk)
                    if (readLen <= 0) break
                    buffer.write(chunk, 0, readLen)
                }
                buffer.toString(java.nio.charset.StandardCharsets.UTF_8.name())
            }
        } catch (e: Exception) {
            null
        }
    }

    private fun isValidJsonBackupText(text: String?): Boolean {
        if (text.isNullOrBlank()) return false
        return try {
            val trimmed = text.trim()
            if (!trimmed.startsWith("{")) return false
            val obj = org.json.JSONObject(trimmed)
            obj.has("reminders") || obj.has("ideas") || obj.has("savedLocations") || obj.has("occasions")
        } catch (e: Exception) {
            false
        }
    }

    private fun readBackupJsonFromTreeUri(treeUri: Uri): String? {
        val primaryUri = findSafBackupFileUri(treeUri, "yaad_backup.json", false)
        if (primaryUri != null) {
            val primaryText = readSafDocumentText(primaryUri)
            if (isValidJsonBackupText(primaryText)) {
                return primaryText
            }
        }
        val prevUri = findSafBackupFileUri(treeUri, "yaad_backup.prev.json", false)
        if (prevUri != null) {
            val prevText = readSafDocumentText(prevUri)
            if (isValidJsonBackupText(prevText)) {
                return prevText
            }
        }
        val fallbackUri = findSafBackupFileUri(treeUri, "yaad_backup.json", true)
        if (fallbackUri != null) {
            val fallbackText = readSafDocumentText(fallbackUri)
            if (isValidJsonBackupText(fallbackText)) {
                return fallbackText
            }
        }
        return null
    }

    private fun readBackupPrevJsonFromTreeUri(treeUri: Uri): String? {
        val prevUri = findSafBackupFileUri(treeUri, "yaad_backup.prev.json", false) ?: return null
        val prevText = readSafDocumentText(prevUri)
        return if (isValidJsonBackupText(prevText)) prevText else null
    }

    private fun writeSingleSafDocument(treeUri: Uri, targetName: String, bytes: ByteArray): Boolean {
        val targetDocUri = findSafBackupFileUri(treeUri, targetName, false)
        if (targetDocUri != null) {
            for (mode in arrayOf("rwt", "wt")) {
                try {
                    val out = context.contentResolver.openOutputStream(targetDocUri, mode)
                    if (out != null) {
                        out.use { stream ->
                            stream.write(bytes)
                            stream.flush()
                        }
                        return true
                    }
                } catch (ignored: Exception) {
                }
            }
            return false
        }

        val treeDocId = android.provider.DocumentsContract.getTreeDocumentId(treeUri)
        val parentDocUri = android.provider.DocumentsContract.buildDocumentUriUsingTree(treeUri, treeDocId)
        val createdUri = android.provider.DocumentsContract.createDocument(
            context.contentResolver,
            parentDocUri,
            "application/json",
            targetName
        ) ?: return false

        val out = context.contentResolver.openOutputStream(createdUri, "w") ?: return false
        out.use { stream ->
            stream.write(bytes)
            stream.flush()
        }
        return true
    }

    private fun writeTextToSafFolder(treeUri: Uri, fileName: String, content: String): Boolean {
        val prevBackupFileName = "yaad_backup.prev.json"
        val existingDocUri = findSafBackupFileUri(treeUri, fileName, false)
        if (existingDocUri != null && fileName.equals("yaad_backup.json", ignoreCase = true)) {
            val currentText = readSafDocumentText(existingDocUri)
            if (isValidJsonBackupText(currentText)) {
                val prevBytes = currentText!!.toByteArray(java.nio.charset.StandardCharsets.UTF_8)
                writeSingleSafDocument(treeUri, prevBackupFileName, prevBytes)
            }
        }
        val bytes = content.toByteArray(java.nio.charset.StandardCharsets.UTF_8)
        return writeSingleSafDocument(treeUri, fileName, bytes)
    }

    internal fun dispatchReceived(notification: JSObject?) {
        notifyListeners("localNotificationReceived", notification, true)
    }

    internal fun dispatchActionPerformed(dataJson: JSObject) {
        notifyListeners("localNotificationActionPerformed", dataJson, true)
    }`;

pluginContent = applyPatchOrVerify(
  pluginContent,
  'LocalNotificationsPlugin.kt',
  'playNotificationSound, stopNotificationSound, SAF backup folder methods, and dispatchActionPerformed',
  origDispatchReceived,
  patchedDispatchReceived,
  'val prevBackupFileName = "yaad_backup.prev.json"',
  [legacyDispatchReceivedV6, legacyDispatchReceivedV5, legacyDispatchReceived, legacyDispatchReceivedV2, legacyDispatchReceivedV3, legacyDispatchReceivedV4]
);

const origDispatchActionForVoice = `    internal fun dispatchActionPerformed(dataJson: JSObject) {
        notifyListeners("localNotificationActionPerformed", dataJson, true)
    }`;

const patchedDispatchActionWithVoice = `    internal fun dispatchActionPerformed(dataJson: JSObject) {
        notifyListeners("localNotificationActionPerformed", dataJson, true)
    }

    @PluginMethod
    fun startVoiceRecognition(call: PluginCall) {
        val lang = call.getString("language", "fa-IR") ?: "fa-IR"
        val prompt = call.getString("prompt", "") ?: ""
        try {
            val intent = Intent(android.speech.RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
            intent.putExtra(
                android.speech.RecognizerIntent.EXTRA_LANGUAGE_MODEL,
                android.speech.RecognizerIntent.LANGUAGE_MODEL_FREE_FORM
            )
            intent.putExtra(android.speech.RecognizerIntent.EXTRA_LANGUAGE, lang)
            intent.putExtra(android.speech.RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, lang)
            intent.putExtra(android.speech.RecognizerIntent.EXTRA_ONLY_RETURN_LANGUAGE_PREFERENCE, false)
            intent.putExtra(android.speech.RecognizerIntent.EXTRA_MAX_RESULTS, 3)
            if (prompt.isNotBlank()) {
                intent.putExtra(android.speech.RecognizerIntent.EXTRA_PROMPT, prompt)
            }
            if (intent.resolveActivity(context.packageManager) == null) {
                val res = JSObject()
                res.put("ok", false)
                res.put("unavailable", true)
                res.put("error", "No speech recognition service available on this device")
                call.resolve(res)
                return
            }
            startActivityForResult(call, intent, "voiceRecognitionCallback")
        } catch (e: android.content.ActivityNotFoundException) {
            val res = JSObject()
            res.put("ok", false)
            res.put("unavailable", true)
            res.put("error", e.message ?: "Speech recognition unavailable")
            call.resolve(res)
        } catch (e: Exception) {
            val res = JSObject()
            res.put("ok", false)
            res.put("error", e.message ?: "Failed to launch voice recognition")
            call.resolve(res)
        }
    }

    @ActivityCallback
    private fun voiceRecognitionCallback(call: PluginCall, result: ActivityResult) {
        val res = JSObject()
        if (result.resultCode != android.app.Activity.RESULT_OK || result.data == null) {
            res.put("ok", false)
            res.put("cancelled", true)
            call.resolve(res)
            return
        }
        try {
            val matches = result.data?.getStringArrayListExtra(android.speech.RecognizerIntent.EXTRA_RESULTS)
            val best = matches?.firstOrNull()?.trim() ?: ""
            if (best.isEmpty()) {
                res.put("ok", false)
                res.put("cancelled", false)
                res.put("error", "No speech recognized")
                call.resolve(res)
                return
            }
            val arr = JSArray()
            matches?.forEach { m ->
                if (!m.isNullOrBlank()) arr.put(m.trim())
            }
            res.put("ok", true)
            res.put("transcript", best)
            res.put("matches", arr)
            call.resolve(res)
        } catch (e: Exception) {
            res.put("ok", false)
            res.put("error", e.message ?: "Failed to parse voice result")
            call.resolve(res)
        }
    }`;

pluginContent = applyPatchOrVerify(
  pluginContent,
  'LocalNotificationsPlugin.kt',
  'startVoiceRecognition native speech bridge',
  origDispatchActionForVoice,
  patchedDispatchActionWithVoice,
  'fun startVoiceRecognition(call: PluginCall)'
);

const origVoiceEndForTts = `        } catch (e: Exception) {
            res.put("ok", false)
            res.put("error", e.message ?: "Failed to parse voice result")
            call.resolve(res)
        }
    }`;

const patchedVoiceEndWithTts = `        } catch (e: Exception) {
            res.put("ok", false)
            res.put("error", e.message ?: "Failed to parse voice result")
            call.resolve(res)
        }
    }

    private var assistantTts: android.speech.tts.TextToSpeech? = null
    @Volatile
    private var assistantTtsReady: Boolean = false

    @PluginMethod
    fun speakAssistantPrompt(call: PluginCall) {
        val text = call.getString("text", "")?.trim() ?: ""
        val langTag = call.getString("language", "fa-IR") ?: "fa-IR"
        val gender = call.getString("gender", "female") ?: "female"
        val rate = call.getFloat("rate", 1.0f) ?: 1.0f

        if (text.isEmpty()) {
            val res = JSObject()
            res.put("ok", false)
            call.resolve(res)
            return
        }

        val resolved = java.util.concurrent.atomic.AtomicBoolean(false)
        fun finishSpeak(ok: Boolean, err: String? = null) {
            if (resolved.compareAndSet(false, true)) {
                val r = JSObject()
                r.put("ok", ok)
                if (err != null) r.put("error", err)
                call.resolve(r)
            }
        }

        val runSpeak = { tts: android.speech.tts.TextToSpeech ->
            try {
                val targetLocale = if (langTag.lowercase().startsWith("en")) {
                    java.util.Locale.US
                } else {
                    java.util.Locale("fa", "IR")
                }
                var langStatus = tts.setLanguage(targetLocale)
                if ((langStatus == android.speech.tts.TextToSpeech.LANG_MISSING_DATA ||
                    langStatus == android.speech.tts.TextToSpeech.LANG_NOT_SUPPORTED) &&
                    targetLocale.language == "fa"
                ) {
                    langStatus = tts.setLanguage(java.util.Locale("fa"))
                }

                var matchedGenderVoice = false
                if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.LOLLIPOP) {
                    try {
                        val voices = tts.voices
                        if (voices != null && voices.isNotEmpty()) {
                            val langPrefix = targetLocale.language.lowercase()
                            val langVoices = voices.filter { v ->
                                !v.isNetworkConnectionRequired && v.locale?.language?.lowercase() == langPrefix
                            }.ifEmpty {
                                voices.filter { v -> v.locale?.language?.lowercase() == langPrefix }
                            }
                            val maleRegex = Regex("(male|man|boy|m-local|-m-|_m_|en-us-x-tpd|en-us-x-iom|en-us-x-iol|en-gb-x-rjs|en-gb-x-gbd|dariush|reza|ali|david|mark|alex|daniel|guy|tarek|hamed)", RegexOption.IGNORE_CASE)
                            val femaleRegex = Regex("(female|woman|girl|f-local|-f-|_f_|en-us-x-tpf|en-us-x-sfg|en-us-x-iob|en-us-x-tpc|en-gb-x-gba|en-gb-x-gbb|sara|darya|mina|zahra|aria|jenny|samantha|zira|salma|noura)", RegexOption.IGNORE_CASE)
                            val wanted = if (gender == "male") {
                                langVoices.firstOrNull { v -> maleRegex.containsMatchIn(v.name ?: "") && !femaleRegex.containsMatchIn(v.name ?: "") }
                                    ?: langVoices.firstOrNull { v -> !femaleRegex.containsMatchIn(v.name ?: "") }
                            } else {
                                langVoices.firstOrNull { v -> femaleRegex.containsMatchIn(v.name ?: "") }
                            }
                            if (wanted != null) {
                                tts.voice = wanted
                                matchedGenderVoice = true
                            }
                        }
                    } catch (e: Exception) {
                    }
                }

                val safeRate = rate.coerceIn(0.75f, 1.3f)
                if (gender == "male") {
                    tts.setPitch(if (matchedGenderVoice) 1.05f else 0.94f)
                    tts.setSpeechRate(safeRate)
                } else {
                    tts.setPitch(if (matchedGenderVoice) 1.22f else 1.34f)
                    tts.setSpeechRate((safeRate * 1.02f).coerceIn(0.8f, 1.3f))
                }

                val utteranceId = "yaad_tts_" + System.currentTimeMillis()
                tts.setOnUtteranceProgressListener(object : android.speech.tts.UtteranceProgressListener() {
                    override fun onStart(id: String?) {}
                    override fun onDone(id: String?) {
                        finishSpeak(true)
                    }
                    @Deprecated("Deprecated in Java")
                    override fun onError(id: String?) {
                        finishSpeak(false, "TTS playback error")
                    }
                    override fun onError(id: String?, errorCode: Int) {
                        finishSpeak(false, "TTS error code: " + errorCode)
                    }
                })

                tts.stop()
                val speakCode = if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.LOLLIPOP) {
                    tts.speak(text, android.speech.tts.TextToSpeech.QUEUE_FLUSH, null, utteranceId)
                } else {
                    @Suppress("DEPRECATION")
                    tts.speak(text, android.speech.tts.TextToSpeech.QUEUE_FLUSH, null)
                }
                if (speakCode == android.speech.tts.TextToSpeech.ERROR) {
                    finishSpeak(false, "TextToSpeech.speak failed")
                }
            } catch (e: Exception) {
                finishSpeak(false, e.message ?: "TTS error")
            }
        }

        android.os.Handler(android.os.Looper.getMainLooper()).post {
            try {
                val existing = assistantTts
                if (existing != null && assistantTtsReady) {
                    runSpeak(existing)
                    return@post
                }
                if (existing != null) {
                    try {
                        existing.stop()
                        existing.shutdown()
                    } catch (e: Exception) {
                    }
                    assistantTts = null
                    assistantTtsReady = false
                }
                var createdTts: android.speech.tts.TextToSpeech? = null
                createdTts = android.speech.tts.TextToSpeech(context.applicationContext) { status ->
                    if (status == android.speech.tts.TextToSpeech.SUCCESS && createdTts != null) {
                        assistantTtsReady = true
                        runSpeak(createdTts!!)
                    } else {
                        assistantTtsReady = false
                        finishSpeak(false, "TextToSpeech init failed")
                    }
                }
                assistantTts = createdTts
            } catch (e: Exception) {
                finishSpeak(false, e.message ?: "Failed to init TTS")
            }
        }
    }

    @PluginMethod
    fun stopAssistantSpeech(call: PluginCall) {
        try {
            assistantTts?.stop()
        } catch (e: Exception) {
        }
        val res = JSObject()
        res.put("ok", true)
        call.resolve(res)
    }`;

pluginContent = applyPatchOrVerify(
  pluginContent,
  'LocalNotificationsPlugin.kt',
  'speakAssistantPrompt native Android TTS with male/female voice support',
  origVoiceEndForTts,
  patchedVoiceEndWithTts,
  'fun speakAssistantPrompt(call: PluginCall)'
);

const origCompanionFire = `        fun fireReceived(notification: JSObject?) {
            getLocalNotificationsInstance()?.dispatchReceived(notification)
        }`;

const legacyCompanionFire = `        private const val BG_ACTION_PREFS = "YAAD_BG_NOTIFICATION_ACTIONS"
        private const val BG_ACTION_KEY = "queued_actions"

        fun fireReceived(notification: JSObject?) {
            getLocalNotificationsInstance()?.dispatchReceived(notification)
        }

        fun fireActionPerformed(dataJson: JSObject): Boolean {
            val instance = getLocalNotificationsInstance()
            if (instance != null) {
                instance.dispatchActionPerformed(dataJson)
                return true
            }
            return false
        }

        fun queueBackgroundAction(context: Context, dataJson: JSObject) {
            try {
                val prefs = context.getSharedPreferences(BG_ACTION_PREFS, Context.MODE_PRIVATE)
                val existing = prefs.getString(BG_ACTION_KEY, "[]")
                val arr = JSONArray(existing)
                arr.put(dataJson.toString())
                prefs.edit().putString(BG_ACTION_KEY, arr.toString()).apply()
            } catch (e: Exception) {
            }
        }`;

const legacyCompanionFireV2 = `        private const val BG_ACTION_PREFS = "YAAD_BG_NOTIFICATION_ACTIONS"
        private const val BG_ACTION_KEY = "queued_actions"

        fun fireReceived(notification: JSObject?) {
            getLocalNotificationsInstance()?.dispatchReceived(notification)
        }

        fun fireActionPerformed(dataJson: JSObject): Boolean {
            val instance = getLocalNotificationsInstance()
            val act = instance?.activity
            if (instance != null && act != null && !act.isFinishing && !act.isDestroyed) {
                instance.dispatchActionPerformed(dataJson)
                return true
            }
            return false
        }

        fun queueBackgroundAction(context: Context, dataJson: JSObject) {
            try {
                val prefs = context.getSharedPreferences(BG_ACTION_PREFS, Context.MODE_PRIVATE)
                val existing = prefs.getString(BG_ACTION_KEY, "[]")
                val arr = JSONArray(existing)
                val newRemId = dataJson.optJSONObject("notification")?.optJSONObject("extra")?.optString("reminderId", "") ?: ""
                val filteredArr = JSONArray()
                for (i in 0 until arr.length()) {
                    val itemStr = arr.optString(i, null) ?: continue
                    if (newRemId.isNotEmpty()) {
                        try {
                            val prevObj = JSObject(itemStr)
                            val prevRemId = prevObj.optJSONObject("notification")?.optJSONObject("extra")?.optString("reminderId", "") ?: ""
                            if (prevRemId == newRemId) continue
                        } catch (e: Exception) {
                        }
                    }
                    filteredArr.put(itemStr)
                }
                filteredArr.put(dataJson.toString())
                prefs.edit().putString(BG_ACTION_KEY, filteredArr.toString()).apply()
            } catch (e: Exception) {
            }
        }`;

const legacyCompanionFireV3 = `        private const val BG_ACTION_PREFS = "YAAD_BG_NOTIFICATION_ACTIONS"
        private const val BG_ACTION_KEY = "queued_actions"
        private var activeMediaPlayer: android.media.MediaPlayer? = null

        fun stopActiveMediaPlayer() {
            try {
                activeMediaPlayer?.let { mp ->
                    if (mp.isPlaying) {
                        mp.stop()
                    }
                    mp.release()
                }
            } catch (e: Exception) {
            } finally {
                activeMediaPlayer = null
            }
        }

        fun fireReceived(notification: JSObject?) {
            getLocalNotificationsInstance()?.dispatchReceived(notification)
        }

        fun fireActionPerformed(dataJson: JSObject): Boolean {
            val instance = getLocalNotificationsInstance()
            val act = instance?.activity
            if (instance != null && act != null && !act.isFinishing && !act.isDestroyed) {
                instance.dispatchActionPerformed(dataJson)
                return true
            }
            return false
        }

        fun queueBackgroundAction(context: Context, dataJson: JSObject) {
            try {
                val prefs = context.getSharedPreferences(BG_ACTION_PREFS, Context.MODE_PRIVATE)
                val existing = prefs.getString(BG_ACTION_KEY, "[]")
                val arr = JSONArray(existing)
                val newRemId = dataJson.optJSONObject("notification")?.optJSONObject("extra")?.optString("reminderId", "") ?: ""
                val filteredArr = JSONArray()
                for (i in 0 until arr.length()) {
                    val itemStr = arr.optString(i, null) ?: continue
                    if (newRemId.isNotEmpty()) {
                        try {
                            val prevObj = JSObject(itemStr)
                            val prevRemId = prevObj.optJSONObject("notification")?.optJSONObject("extra")?.optString("reminderId", "") ?: ""
                            if (prevRemId == newRemId) continue
                        } catch (e: Exception) {
                        }
                    }
                    filteredArr.put(itemStr)
                }
                filteredArr.put(dataJson.toString())
                prefs.edit().putString(BG_ACTION_KEY, filteredArr.toString()).apply()
            } catch (e: Exception) {
            }
        }`;

const legacyCompanionFireV4 = `        private const val BG_ACTION_PREFS = "YAAD_BG_NOTIFICATION_ACTIONS"
        private const val BG_ACTION_KEY = "queued_actions"
        private var activeMediaPlayer: android.media.MediaPlayer? = null
        private var isAppInForegroundState: Boolean = false

        fun isAppInForeground(context: Context): Boolean {
            if (!isAppInForegroundState) return false
            val instance = getLocalNotificationsInstance() ?: return false
            val act = instance.activity ?: return false
            if (act.isFinishing || act.isDestroyed) return false
            try {
                val pm = context.getSystemService(Context.POWER_SERVICE) as? android.os.PowerManager
                if (pm != null && !pm.isInteractive) return false
                val km = context.getSystemService(Context.KEYGUARD_SERVICE) as? android.app.KeyguardManager
                if (km != null && km.isKeyguardLocked) return false
            } catch (e: Exception) {
            }
            return true
        }

        fun stopActiveMediaPlayer() {
            try {
                activeMediaPlayer?.let { mp ->
                    if (mp.isPlaying) {
                        mp.stop()
                    }
                    mp.release()
                }
            } catch (e: Exception) {
            } finally {
                activeMediaPlayer = null
            }
        }

        fun fireReceived(notification: JSObject?) {
            getLocalNotificationsInstance()?.dispatchReceived(notification)
        }

        fun fireActionPerformed(dataJson: JSObject): Boolean {
            val instance = getLocalNotificationsInstance()
            val act = instance?.activity
            if (instance != null && act != null && !act.isFinishing && !act.isDestroyed) {
                instance.dispatchActionPerformed(dataJson)
                return true
            }
            return false
        }

        fun queueBackgroundAction(context: Context, dataJson: JSObject) {
            try {
                val prefs = context.getSharedPreferences(BG_ACTION_PREFS, Context.MODE_PRIVATE)
                val existing = prefs.getString(BG_ACTION_KEY, "[]")
                val arr = JSONArray(existing)
                val newRemId = dataJson.optJSONObject("notification")?.optJSONObject("extra")?.optString("reminderId", "") ?: ""
                val filteredArr = JSONArray()
                for (i in 0 until arr.length()) {
                    val itemStr = arr.optString(i, null) ?: continue
                    if (newRemId.isNotEmpty()) {
                        try {
                            val prevObj = JSObject(itemStr)
                            val prevRemId = prevObj.optJSONObject("notification")?.optJSONObject("extra")?.optString("reminderId", "") ?: ""
                            if (prevRemId == newRemId) continue
                        } catch (e: Exception) {
                        }
                    }
                    filteredArr.put(itemStr)
                }
                filteredArr.put(dataJson.toString())
                prefs.edit().putString(BG_ACTION_KEY, filteredArr.toString()).apply()
            } catch (e: Exception) {
            }
        }`;

const legacyCompanionFireV5 = `        private const val BG_ACTION_PREFS = "YAAD_BG_NOTIFICATION_ACTIONS"
        private const val BG_ACTION_KEY = "queued_actions"
        private var activeMediaPlayer: android.media.MediaPlayer? = null
        private var isAppInForegroundState: Boolean = false
        private var isMicListeningMuted: Boolean = false

        @Synchronized
        fun setMicListeningMuteState(context: Context, muted: Boolean) {
            try {
                val am = context.getSystemService(Context.AUDIO_SERVICE) as? android.media.AudioManager ?: return
                if (muted && !isMicListeningMuted) {
                    isMicListeningMuted = true
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                        try {
                            am.adjustStreamVolume(
                                android.media.AudioManager.STREAM_NOTIFICATION,
                                android.media.AudioManager.ADJUST_MUTE,
                                0
                            )
                        } catch (e: Exception) {
                        }
                        try {
                            am.adjustStreamVolume(
                                android.media.AudioManager.STREAM_SYSTEM,
                                android.media.AudioManager.ADJUST_MUTE,
                                0
                            )
                        } catch (e: Exception) {
                        }
                        try {
                            am.adjustStreamVolume(
                                android.media.AudioManager.STREAM_MUSIC,
                                android.media.AudioManager.ADJUST_MUTE,
                                0
                            )
                        } catch (e: Exception) {
                        }
                    }
                } else if (!muted && isMicListeningMuted) {
                    isMicListeningMuted = false
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                        try {
                            am.adjustStreamVolume(
                                android.media.AudioManager.STREAM_NOTIFICATION,
                                android.media.AudioManager.ADJUST_UNMUTE,
                                0
                            )
                        } catch (e: Exception) {
                        }
                        try {
                            am.adjustStreamVolume(
                                android.media.AudioManager.STREAM_SYSTEM,
                                android.media.AudioManager.ADJUST_UNMUTE,
                                0
                            )
                        } catch (e: Exception) {
                        }
                        try {
                            am.adjustStreamVolume(
                                android.media.AudioManager.STREAM_MUSIC,
                                android.media.AudioManager.ADJUST_UNMUTE,
                                0
                            )
                        } catch (e: Exception) {
                        }
                    }
                }
            } catch (e: Exception) {
            }
        }

        fun isAppInForeground(context: Context): Boolean {
            if (!isAppInForegroundState) return false
            val instance = getLocalNotificationsInstance() ?: return false
            val act = instance.activity ?: return false
            if (act.isFinishing || act.isDestroyed) return false
            try {
                val pm = context.getSystemService(Context.POWER_SERVICE) as? android.os.PowerManager
                if (pm != null && !pm.isInteractive) return false
                val km = context.getSystemService(Context.KEYGUARD_SERVICE) as? android.app.KeyguardManager
                if (km != null && km.isKeyguardLocked) return false
            } catch (e: Exception) {
            }
            return true
        }

        fun stopActiveMediaPlayer() {
            try {
                activeMediaPlayer?.let { mp ->
                    if (mp.isPlaying) {
                        mp.stop()
                    }
                    mp.release()
                }
            } catch (e: Exception) {
            } finally {
                activeMediaPlayer = null
            }
        }

        fun fireReceived(notification: JSObject?) {
            getLocalNotificationsInstance()?.dispatchReceived(notification)
        }

        fun fireActionPerformed(dataJson: JSObject): Boolean {
            val instance = getLocalNotificationsInstance()
            val act = instance?.activity
            if (instance != null && act != null && !act.isFinishing && !act.isDestroyed) {
                instance.dispatchActionPerformed(dataJson)
                return true
            }
            return false
        }

        fun queueBackgroundAction(context: Context, dataJson: JSObject) {
            try {
                val prefs = context.getSharedPreferences(BG_ACTION_PREFS, Context.MODE_PRIVATE)
                val existing = prefs.getString(BG_ACTION_KEY, "[]")
                val arr = JSONArray(existing)
                val newRemId = dataJson.optJSONObject("notification")?.optJSONObject("extra")?.optString("reminderId", "") ?: ""
                val filteredArr = JSONArray()
                for (i in 0 until arr.length()) {
                    val itemStr = arr.optString(i, null) ?: continue
                    if (newRemId.isNotEmpty()) {
                        try {
                            val prevObj = JSObject(itemStr)
                            val prevRemId = prevObj.optJSONObject("notification")?.optJSONObject("extra")?.optString("reminderId", "") ?: ""
                            if (prevRemId == newRemId) continue
                        } catch (e: Exception) {
                        }
                    }
                    filteredArr.put(itemStr)
                }
                filteredArr.put(dataJson.toString())
                prefs.edit().putString(BG_ACTION_KEY, filteredArr.toString()).apply()
            } catch (e: Exception) {
            }
        }`;

const legacyCompanionFireV6 = `        private const val BG_ACTION_PREFS = "YAAD_BG_NOTIFICATION_ACTIONS"
        private const val BG_ACTION_KEY = "queued_actions"
        private var activeMediaPlayer: android.media.MediaPlayer? = null
        private var isAppInForegroundState: Boolean = false
        private var isMicListeningMuted: Boolean = false
        private val savedMicMuteStreamVolumes = HashMap<Int, Int>()
        private val micMuteTargetStreams = intArrayOf(
            android.media.AudioManager.STREAM_MUSIC,
            android.media.AudioManager.STREAM_NOTIFICATION,
            android.media.AudioManager.STREAM_SYSTEM,
            android.media.AudioManager.STREAM_RING,
            android.media.AudioManager.STREAM_DTMF
        )

        @Synchronized
        fun setMicListeningMuteState(context: Context, muted: Boolean) {
            try {
                val am = context.getSystemService(Context.AUDIO_SERVICE) as? android.media.AudioManager ?: return
                if (muted) {
                    if (!isMicListeningMuted) {
                        isMicListeningMuted = true
                        savedMicMuteStreamVolumes.clear()
                        for (stream in micMuteTargetStreams) {
                            try {
                                val currentVol = am.getStreamVolume(stream)
                                savedMicMuteStreamVolumes[stream] = currentVol
                            } catch (e: Exception) {
                            }
                        }
                    }
                    for (stream in micMuteTargetStreams) {
                        try {
                            am.setStreamVolume(stream, 0, 0)
                        } catch (e: Exception) {
                        }
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                            try {
                                am.adjustStreamVolume(
                                    stream,
                                    android.media.AudioManager.ADJUST_MUTE,
                                    0
                                )
                            } catch (e: Exception) {
                            }
                        }
                    }
                } else if (!muted && isMicListeningMuted) {
                    isMicListeningMuted = false
                    for (stream in micMuteTargetStreams) {
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                            try {
                                am.adjustStreamVolume(
                                    stream,
                                    android.media.AudioManager.ADJUST_UNMUTE,
                                    0
                                )
                            } catch (e: Exception) {
                            }
                        }
                        try {
                            val savedVol = savedMicMuteStreamVolumes[stream]
                            if (savedVol != null && savedVol > 0) {
                                am.setStreamVolume(stream, savedVol, 0)
                            }
                        } catch (e: Exception) {
                        }
                    }
                    savedMicMuteStreamVolumes.clear()
                }
            } catch (e: Exception) {
            }
        }

        fun isAppInForeground(context: Context): Boolean {
            if (!isAppInForegroundState) return false
            val instance = getLocalNotificationsInstance() ?: return false
            val act = instance.activity ?: return false
            if (act.isFinishing || act.isDestroyed) return false
            try {
                val pm = context.getSystemService(Context.POWER_SERVICE) as? android.os.PowerManager
                if (pm != null && !pm.isInteractive) return false
                val km = context.getSystemService(Context.KEYGUARD_SERVICE) as? android.app.KeyguardManager
                if (km != null && km.isKeyguardLocked) return false
            } catch (e: Exception) {
            }
            return true
        }

        fun stopActiveMediaPlayer() {
            try {
                activeMediaPlayer?.let { mp ->
                    if (mp.isPlaying) {
                        mp.stop()
                    }
                    mp.release()
                }
            } catch (e: Exception) {
            } finally {
                activeMediaPlayer = null
            }
        }

        fun fireReceived(notification: JSObject?) {
            getLocalNotificationsInstance()?.dispatchReceived(notification)
        }

        fun fireActionPerformed(dataJson: JSObject): Boolean {
            val instance = getLocalNotificationsInstance()
            val act = instance?.activity
            if (instance != null && act != null && !act.isFinishing && !act.isDestroyed) {
                instance.dispatchActionPerformed(dataJson)
                return true
            }
            return false
        }

        fun queueBackgroundAction(context: Context, dataJson: JSObject) {
            try {
                val prefs = context.getSharedPreferences(BG_ACTION_PREFS, Context.MODE_PRIVATE)
                val existing = prefs.getString(BG_ACTION_KEY, "[]")
                val arr = JSONArray(existing)
                val newRemId = dataJson.optJSONObject("notification")?.optJSONObject("extra")?.optString("reminderId", "") ?: ""
                val filteredArr = JSONArray()
                for (i in 0 until arr.length()) {
                    val itemStr = arr.optString(i, null) ?: continue
                    if (newRemId.isNotEmpty()) {
                        try {
                            val prevObj = JSObject(itemStr)
                            val prevRemId = prevObj.optJSONObject("notification")?.optJSONObject("extra")?.optString("reminderId", "") ?: ""
                            if (prevRemId == newRemId) continue
                        } catch (e: Exception) {
                        }
                    }
                    filteredArr.put(itemStr)
                }
                filteredArr.put(dataJson.toString())
                prefs.edit().putString(BG_ACTION_KEY, filteredArr.toString()).apply()
            } catch (e: Exception) {
            }
        }`;

const legacyCompanionFireV7 = `        private const val BG_ACTION_PREFS = "YAAD_BG_NOTIFICATION_ACTIONS"
        private const val BG_ACTION_KEY = "queued_actions"
        private var activeMediaPlayer: android.media.MediaPlayer? = null
        private var isAppInForegroundState: Boolean = false

        fun isAppInForeground(context: Context): Boolean {
            val instance = getLocalNotificationsInstance() ?: return false
            val act = instance.activity ?: return false
            if (act.isFinishing || act.isDestroyed) return false
            if (!isAppInForegroundState && !act.hasWindowFocus()) return false
            try {
                val pm = context.getSystemService(Context.POWER_SERVICE) as? android.os.PowerManager
                if (pm != null && !pm.isInteractive) return false
                val km = context.getSystemService(Context.KEYGUARD_SERVICE) as? android.app.KeyguardManager
                if (km != null && km.isKeyguardLocked) return false
            } catch (e: Exception) {
            }
            return true
        }

        fun stopActiveMediaPlayer() {
            try {
                activeMediaPlayer?.let { mp ->
                    if (mp.isPlaying) {
                        mp.stop()
                    }
                    mp.release()
                }
            } catch (e: Exception) {
            } finally {
                activeMediaPlayer = null
            }
        }

        fun fireReceived(notification: JSObject?) {
            getLocalNotificationsInstance()?.dispatchReceived(notification)
        }

        fun fireActionPerformed(dataJson: JSObject): Boolean {
            val instance = getLocalNotificationsInstance()
            val act = instance?.activity
            if (instance != null && act != null && !act.isFinishing && !act.isDestroyed) {
                instance.dispatchActionPerformed(dataJson)
                return true
            }
            return false
        }

        fun queueBackgroundAction(context: Context, dataJson: JSObject) {
            try {
                val prefs = context.getSharedPreferences(BG_ACTION_PREFS, Context.MODE_PRIVATE)
                val existing = prefs.getString(BG_ACTION_KEY, "[]")
                val arr = JSONArray(existing)
                val newRemId = dataJson.optJSONObject("notification")?.optJSONObject("extra")?.optString("reminderId", "") ?: ""
                val filteredArr = JSONArray()
                for (i in 0 until arr.length()) {
                    val itemStr = arr.optString(i, null) ?: continue
                    if (newRemId.isNotEmpty()) {
                        try {
                            val prevObj = JSObject(itemStr)
                            val prevRemId = prevObj.optJSONObject("notification")?.optJSONObject("extra")?.optString("reminderId", "") ?: ""
                            if (prevRemId == newRemId) continue
                        } catch (e: Exception) {
                        }
                    }
                    filteredArr.put(itemStr)
                }
                filteredArr.put(dataJson.toString())
                prefs.edit().putString(BG_ACTION_KEY, filteredArr.toString()).apply()
            } catch (e: Exception) {
            }
        }`;

const legacyCompanionFireV8 = `        private const val BG_ACTION_PREFS = "YAAD_BG_NOTIFICATION_ACTIONS"
        private const val BG_ACTION_KEY = "queued_actions"
        private var activeMediaPlayer: android.media.MediaPlayer? = null
        private var isAppInForegroundState: Boolean = false

        fun isAppInForeground(context: Context): Boolean {
            val instance = getLocalNotificationsInstance() ?: return false
            val act = instance.activity ?: return false
            if (act.isFinishing || act.isDestroyed) return false
            if (!isAppInForegroundState && !act.hasWindowFocus()) return false
            try {
                val pm = context.getSystemService(Context.POWER_SERVICE) as? android.os.PowerManager
                if (pm != null && !pm.isInteractive) return false
                val km = context.getSystemService(Context.KEYGUARD_SERVICE) as? android.app.KeyguardManager
                if (km != null && km.isKeyguardLocked) return false
            } catch (e: Exception) {
            }
            return true
        }

        fun evaluateJsInWebView(jsCode: String) {
            try {
                val instance = getLocalNotificationsInstance() ?: return
                val wv = instance.bridge?.webView ?: return
                wv.post {
                    try {
                        wv.evaluateJavascript(jsCode, null)
                    } catch (e: Exception) {
                    }
                }
            } catch (e: Exception) {
            }
        }

        fun stopActiveMediaPlayer() {
            try {
                activeMediaPlayer?.let { mp ->
                    if (mp.isPlaying) {
                        mp.stop()
                    }
                    mp.release()
                }
            } catch (e: Exception) {
            } finally {
                activeMediaPlayer = null
            }
        }

        fun fireReceived(notification: JSObject?) {
            getLocalNotificationsInstance()?.dispatchReceived(notification)
        }

        fun fireActionPerformed(dataJson: JSObject): Boolean {
            val instance = getLocalNotificationsInstance()
            val act = instance?.activity
            if (instance != null && act != null && !act.isFinishing && !act.isDestroyed) {
                instance.dispatchActionPerformed(dataJson)
                return true
            }
            return false
        }

        fun queueBackgroundAction(context: Context, dataJson: JSObject) {
            try {
                val prefs = context.getSharedPreferences(BG_ACTION_PREFS, Context.MODE_PRIVATE)
                val existing = prefs.getString(BG_ACTION_KEY, "[]")
                val arr = JSONArray(existing)
                val newRemId = dataJson.optJSONObject("notification")?.optJSONObject("extra")?.optString("reminderId", "") ?: ""
                val filteredArr = JSONArray()
                for (i in 0 until arr.length()) {
                    val itemStr = arr.optString(i, null) ?: continue
                    if (newRemId.isNotEmpty()) {
                        try {
                            val prevObj = JSObject(itemStr)
                            val prevRemId = prevObj.optJSONObject("notification")?.optJSONObject("extra")?.optString("reminderId", "") ?: ""
                            if (prevRemId == newRemId) continue
                        } catch (e: Exception) {
                        }
                    }
                    filteredArr.put(itemStr)
                }
                filteredArr.put(dataJson.toString())
                prefs.edit().putString(BG_ACTION_KEY, filteredArr.toString()).apply()
            } catch (e: Exception) {
            }
        }`;

const legacyCompanionFireV9 = `        private const val BG_ACTION_PREFS = "YAAD_BG_NOTIFICATION_ACTIONS"
        private const val BG_ACTION_KEY = "queued_actions"
        private var activeMediaPlayer: android.media.MediaPlayer? = null
        @Volatile
        private var isAppInForegroundState: Boolean = false

        fun onAppTaskRemoved() {
            isAppInForegroundState = false
        }

        fun isAppInForeground(context: Context): Boolean {
            if (!isAppInForegroundState) return false
            val instance = getLocalNotificationsInstance() ?: return false
            val act = instance.activity ?: return false
            if (act.isFinishing || act.isDestroyed) return false
            try {
                val pm = context.getSystemService(Context.POWER_SERVICE) as? android.os.PowerManager
                if (pm != null && !pm.isInteractive) return false
                val km = context.getSystemService(Context.KEYGUARD_SERVICE) as? android.app.KeyguardManager
                if (km != null && km.isKeyguardLocked) return false
            } catch (e: Exception) {
            }
            return true
        }

        fun evaluateJsInWebView(jsCode: String) {
            try {
                val instance = getLocalNotificationsInstance() ?: return
                val wv = instance.bridge?.webView ?: return
                wv.post {
                    try {
                        wv.evaluateJavascript(jsCode, null)
                    } catch (e: Exception) {
                    }
                }
            } catch (e: Exception) {
            }
        }

        fun stopActiveMediaPlayer() {
            try {
                activeMediaPlayer?.let { mp ->
                    if (mp.isPlaying) {
                        mp.stop()
                    }
                    mp.release()
                }
            } catch (e: Exception) {
            } finally {
                activeMediaPlayer = null
            }
        }

        fun fireReceived(notification: JSObject?) {
            getLocalNotificationsInstance()?.dispatchReceived(notification)
        }

        fun fireActionPerformed(dataJson: JSObject): Boolean {
            val instance = getLocalNotificationsInstance()
            val act = instance?.activity
            if (instance != null && act != null && !act.isFinishing && !act.isDestroyed) {
                instance.dispatchActionPerformed(dataJson)
                return true
            }
            return false
        }

        fun queueBackgroundAction(context: Context, dataJson: JSObject) {
            try {
                val prefs = context.getSharedPreferences(BG_ACTION_PREFS, Context.MODE_PRIVATE)
                val existing = prefs.getString(BG_ACTION_KEY, "[]")
                val arr = JSONArray(existing)
                val newRemId = dataJson.optJSONObject("notification")?.optJSONObject("extra")?.optString("reminderId", "") ?: ""
                val filteredArr = JSONArray()
                for (i in 0 until arr.length()) {
                    val itemStr = arr.optString(i, null) ?: continue
                    if (newRemId.isNotEmpty()) {
                        try {
                            val prevObj = JSObject(itemStr)
                            val prevRemId = prevObj.optJSONObject("notification")?.optJSONObject("extra")?.optString("reminderId", "") ?: ""
                            if (prevRemId == newRemId) continue
                        } catch (e: Exception) {
                        }
                    }
                    filteredArr.put(itemStr)
                }
                filteredArr.put(dataJson.toString())
                prefs.edit().putString(BG_ACTION_KEY, filteredArr.toString()).apply()
            } catch (e: Exception) {
            }
        }`;

const legacyCompanionFireV10 = `        private const val BG_ACTION_PREFS = "YAAD_BG_NOTIFICATION_ACTIONS"
        private const val BG_ACTION_KEY = "queued_actions"
        private var activeMediaPlayer: android.media.MediaPlayer? = null
        @Volatile
        private var isAppInForegroundState: Boolean = false

        fun onAppTaskRemoved() {
            isAppInForegroundState = false
        }

        fun isAppInForeground(context: Context): Boolean {
            if (!isAppInForegroundState) return false
            if (YaadAlarmPopupActivity.isShowingAnyPopup() && !YaadAlarmPopupActivity.isMinimizedBubbleActive()) return false
            if (YaadGeofenceService.isScreenOffOrLockedStatic(context)) return false
            val instance = getLocalNotificationsInstance() ?: return false
            val act = instance.activity ?: return false
            if (act.isFinishing || act.isDestroyed) return false
            try {
                val pm = context.getSystemService(Context.POWER_SERVICE) as? android.os.PowerManager
                if (pm != null && !pm.isInteractive) return false
                val km = context.getSystemService(Context.KEYGUARD_SERVICE) as? android.app.KeyguardManager
                if (km != null && km.isKeyguardLocked) return false
            } catch (e: Exception) {
            }
            return true
        }

        fun evaluateJsInWebView(jsCode: String) {
            try {
                val instance = getLocalNotificationsInstance() ?: return
                val wv = instance.bridge?.webView ?: return
                wv.post {
                    try {
                        wv.evaluateJavascript(jsCode, null)
                    } catch (e: Exception) {
                    }
                }
            } catch (e: Exception) {
            }
        }

        fun stopActiveMediaPlayer() {
            try {
                activeMediaPlayer?.let { mp ->
                    if (mp.isPlaying) {
                        mp.stop()
                    }
                    mp.release()
                }
            } catch (e: Exception) {
            } finally {
                activeMediaPlayer = null
            }
        }

        fun fireReceived(notification: JSObject?) {
            getLocalNotificationsInstance()?.dispatchReceived(notification)
        }

        fun fireActionPerformed(dataJson: JSObject): Boolean {
            val instance = getLocalNotificationsInstance()
            val act = instance?.activity
            if (instance != null && act != null && !act.isFinishing && !act.isDestroyed) {
                instance.dispatchActionPerformed(dataJson)
                return true
            }
            return false
        }

        fun queueBackgroundAction(context: Context, dataJson: JSObject) {
            try {
                val prefs = context.getSharedPreferences(BG_ACTION_PREFS, Context.MODE_PRIVATE)
                val existing = prefs.getString(BG_ACTION_KEY, "[]")
                val arr = JSONArray(existing)
                val newRemId = dataJson.optJSONObject("notification")?.optJSONObject("extra")?.optString("reminderId", "") ?: ""
                val filteredArr = JSONArray()
                for (i in 0 until arr.length()) {
                    val itemStr = arr.optString(i, null) ?: continue
                    if (newRemId.isNotEmpty()) {
                        try {
                            val prevObj = JSObject(itemStr)
                            val prevRemId = prevObj.optJSONObject("notification")?.optJSONObject("extra")?.optString("reminderId", "") ?: ""
                            if (prevRemId == newRemId) continue
                        } catch (e: Exception) {
                        }
                    }
                    filteredArr.put(itemStr)
                }
                filteredArr.put(dataJson.toString())
                prefs.edit().putString(BG_ACTION_KEY, filteredArr.toString()).apply()
            } catch (e: Exception) {
            }
        }`;

const patchedCompanionFire = `        private const val BG_ACTION_PREFS = "YAAD_BG_NOTIFICATION_ACTIONS"
        private const val BG_ACTION_KEY = "queued_actions"
        private var activeMediaPlayer: android.media.MediaPlayer? = null
        @Volatile
        private var isAppInForegroundState: Boolean = false

        fun onAppTaskRemoved() {
            isAppInForegroundState = false
        }

        fun isAppInForeground(context: Context): Boolean {
            if (YaadAlarmPopupActivity.isShowingAnyPopup() && !YaadAlarmPopupActivity.isMinimizedBubbleActive()) return false
            if (YaadGeofenceService.isScreenOffOrLockedStatic(context)) return false
            val instance = getLocalNotificationsInstance() ?: return false
            val act = instance.activity ?: return false
            if (act.isFinishing || act.isDestroyed) return false
            if (!isAppInForegroundState || !act.hasWindowFocus()) return false
            try {
                val pm = context.getSystemService(Context.POWER_SERVICE) as? android.os.PowerManager
                if (pm != null && !pm.isInteractive) return false
                val km = context.getSystemService(Context.KEYGUARD_SERVICE) as? android.app.KeyguardManager
                if (km != null && km.isKeyguardLocked) return false
            } catch (e: Exception) {
            }
            return true
        }

        fun evaluateJsInWebView(jsCode: String) {
            try {
                val instance = getLocalNotificationsInstance() ?: return
                val wv = instance.bridge?.webView ?: return
                wv.post {
                    try {
                        wv.evaluateJavascript(jsCode, null)
                    } catch (e: Exception) {
                    }
                }
            } catch (e: Exception) {
            }
        }

        fun stopActiveMediaPlayer() {
            try {
                activeMediaPlayer?.let { mp ->
                    if (mp.isPlaying) {
                        mp.stop()
                    }
                    mp.release()
                }
            } catch (e: Exception) {
            } finally {
                activeMediaPlayer = null
            }
        }

        fun fireReceived(notification: JSObject?) {
            getLocalNotificationsInstance()?.dispatchReceived(notification)
        }

        fun fireActionPerformed(dataJson: JSObject): Boolean {
            val instance = getLocalNotificationsInstance()
            val act = instance?.activity
            if (
                instance != null &&
                act != null &&
                !act.isFinishing &&
                !act.isDestroyed &&
                isAppInForegroundState &&
                !YaadGeofenceService.isScreenOffOrLockedStatic(act)
            ) {
                instance.dispatchActionPerformed(dataJson)
                return true
            }
            return false
        }

        fun queueBackgroundAction(context: Context, dataJson: JSObject) {
            try {
                val prefs = context.getSharedPreferences(BG_ACTION_PREFS, Context.MODE_PRIVATE)
                val existing = prefs.getString(BG_ACTION_KEY, "[]")
                val arr = JSONArray(existing)
                val newRemId = dataJson.optJSONObject("notification")?.optJSONObject("extra")?.optString("reminderId", "") ?: ""
                val filteredArr = JSONArray()
                for (i in 0 until arr.length()) {
                    val itemStr = arr.optString(i, null) ?: continue
                    if (newRemId.isNotEmpty()) {
                        try {
                            val prevObj = JSObject(itemStr)
                            val prevRemId = prevObj.optJSONObject("notification")?.optJSONObject("extra")?.optString("reminderId", "") ?: ""
                            if (prevRemId == newRemId) continue
                        } catch (e: Exception) {
                        }
                    }
                    filteredArr.put(itemStr)
                }
                filteredArr.put(dataJson.toString())
                prefs.edit().putString(BG_ACTION_KEY, filteredArr.toString()).apply()
            } catch (e: Exception) {
            }
        }`;

const legacyCompanionFireV11 = `        private const val BG_ACTION_PREFS = "YAAD_BG_NOTIFICATION_ACTIONS"
        private const val BG_ACTION_KEY = "queued_actions"
        private var activeMediaPlayer: android.media.MediaPlayer? = null
        @Volatile
        private var isAppInForegroundState: Boolean = false

        fun onAppTaskRemoved() {
            isAppInForegroundState = false
        }

        fun isAppInForeground(context: Context): Boolean {
            if (YaadAlarmPopupActivity.isShowingAnyPopup() && !YaadAlarmPopupActivity.isMinimizedBubbleActive()) return false
            if (YaadGeofenceService.isScreenOffOrLockedStatic(context)) return false
            val instance = getLocalNotificationsInstance() ?: return false
            val act = instance.activity ?: return false
            if (act.isFinishing || act.isDestroyed) return false
            if (!isAppInForegroundState && !act.hasWindowFocus()) return false
            try {
                val pm = context.getSystemService(Context.POWER_SERVICE) as? android.os.PowerManager
                if (pm != null && !pm.isInteractive) return false
                val km = context.getSystemService(Context.KEYGUARD_SERVICE) as? android.app.KeyguardManager
                if (km != null && km.isKeyguardLocked) return false
            } catch (e: Exception) {
            }
            return true
        }

        fun evaluateJsInWebView(jsCode: String) {
            try {
                val instance = getLocalNotificationsInstance() ?: return
                val wv = instance.bridge?.webView ?: return
                wv.post {
                    try {
                        wv.evaluateJavascript(jsCode, null)
                    } catch (e: Exception) {
                    }
                }
            } catch (e: Exception) {
            }
        }

        fun stopActiveMediaPlayer() {
            try {
                activeMediaPlayer?.let { mp ->
                    if (mp.isPlaying) {
                        mp.stop()
                    }
                    mp.release()
                }
            } catch (e: Exception) {
            } finally {
                activeMediaPlayer = null
            }
        }

        fun fireReceived(notification: JSObject?) {
            getLocalNotificationsInstance()?.dispatchReceived(notification)
        }

        fun fireActionPerformed(dataJson: JSObject): Boolean {
            val instance = getLocalNotificationsInstance()
            val act = instance?.activity
            if (instance != null && act != null && !act.isFinishing && !act.isDestroyed) {
                instance.dispatchActionPerformed(dataJson)
                return true
            }
            return false
        }

        fun queueBackgroundAction(context: Context, dataJson: JSObject) {
            try {
                val prefs = context.getSharedPreferences(BG_ACTION_PREFS, Context.MODE_PRIVATE)
                val existing = prefs.getString(BG_ACTION_KEY, "[]")
                val arr = JSONArray(existing)
                val newRemId = dataJson.optJSONObject("notification")?.optJSONObject("extra")?.optString("reminderId", "") ?: ""
                val filteredArr = JSONArray()
                for (i in 0 until arr.length()) {
                    val itemStr = arr.optString(i, null) ?: continue
                    if (newRemId.isNotEmpty()) {
                        try {
                            val prevObj = JSObject(itemStr)
                            val prevRemId = prevObj.optJSONObject("notification")?.optJSONObject("extra")?.optString("reminderId", "") ?: ""
                            if (prevRemId == newRemId) continue
                        } catch (e: Exception) {
                        }
                    }
                    filteredArr.put(itemStr)
                }
                filteredArr.put(dataJson.toString())
                prefs.edit().putString(BG_ACTION_KEY, filteredArr.toString()).apply()
            } catch (e: Exception) {
            }
        }`;

pluginContent = applyPatchOrVerify(
  pluginContent,
  'LocalNotificationsPlugin.kt',
  'companion isAppInForeground, onAppTaskRemoved, evaluateJsInWebView, stopActiveMediaPlayer, fireActionPerformed, and deduplicated queueBackgroundAction',
  origCompanionFire,
  patchedCompanionFire,
  'if (!isAppInForegroundState || !act.hasWindowFocus()) return false',
  [legacyCompanionFireV11, legacyCompanionFireV10, legacyCompanionFireV9, legacyCompanionFireV8, legacyCompanionFire, legacyCompanionFireV2, legacyCompanionFireV3, legacyCompanionFireV4, legacyCompanionFireV5, legacyCompanionFireV6, legacyCompanionFireV7]
);

// 8. Create standalone YaadAlarmPopupActivity.kt (Out-of-app minimal theme-matched 1-minute notification card)
const popupActivityPath = path.join(pluginDir, 'YaadAlarmPopupActivity.kt');
const popupActivityContent = `package com.capacitorjs.plugins.localnotifications

import android.animation.ObjectAnimator
import android.animation.PropertyValuesHolder
import android.animation.ValueAnimator
import android.app.Activity
import android.app.AlarmManager
import android.app.KeyguardManager
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.res.Configuration
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ColorFilter
import android.graphics.DashPathEffect
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PixelFormat
import android.graphics.Typeface
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.Drawable
import android.graphics.drawable.GradientDrawable
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.MediaPlayer
import android.media.RingtoneManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.CountDownTimer
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.VibrationEffect
import android.os.Vibrator
import android.text.SpannableString
import android.text.Spanned
import android.text.TextUtils
import android.text.style.ForegroundColorSpan
import android.text.style.RelativeSizeSpan
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.Window
import android.view.WindowManager
import android.view.animation.AccelerateDecelerateInterpolator
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.core.app.NotificationManagerCompat
import com.getcapacitor.CapConfig
import com.getcapacitor.JSObject
import java.lang.ref.WeakReference

/**
 * Standalone out-of-app minimal notification card that displays for 1 minute alongside the alarm
 * without opening the main YAAD app (unless the user explicitly clicks the "Edit" / "Open" button).
 * Supports both standard Reminders and distinct Submarine Radar Geofence alerts (with pulsing GPS logo).
 * Automatically yields to incoming/active phone calls and restores the full-screen alert after the call ends.
 */
class YaadAlarmPopupActivity : Activity() {

    private var notificationId: Int = Int.MIN_VALUE
    private var sourceJson: String? = null
    private var requestJson: JSObject? = null
    private var countDownTimer: CountDownTimer? = null
    private var remainingCountdownMillis: Long = 60_000L
    private var progressFillView: View? = null
    private var progressTrackView: FrameLayout? = null
    private var timerTextView: TextView? = null
    private var distanceBadgeTextView: TextView? = null
    private var geofenceSubtitleTextView: TextView? = null
    private val multiCardDistanceTextViews = HashMap<String, TextView>()
    private val multiCardSubtitleTextViews = HashMap<String, TextView>()
    private var isCurrentlyMultiCardUi: Boolean = false
    private var livePolarRadarView: LivePolarRadarView? = null
    private var isPersian: Boolean = true
    private var isGeofencePopup: Boolean = false
    private var isSub10mArrival: Boolean = false
    private var selectedGeofenceSnoozeMinutes: Int = 5
    private var selectedTimedSnoozeMinutes: Int = 5
    private var geofenceItemId: String = ""
    private var reminderId: String = ""
    private var targetLatitude: Double = Double.NaN
    private var targetLongitude: Double = Double.NaN
    private var cleanLocationTitle: String = ""
    private var sonarRingAnimator: ObjectAnimator? = null
    private var sonarOuterRingAnimator: ObjectAnimator? = null
    private var gpsPinPulseAnimator: ObjectAnimator? = null
    private var radarPulseAnimator: ValueAnimator? = null
    private var screenWakeLock: PowerManager.WakeLock? = null
    private var screenKeepAwakeDeadlineMs: Long = 0L
    private var lastKeepAwakeAppliedAtMs: Long = 0L
    private var launchedFromScreenOffMode: Boolean = false
    private val uiHandler = Handler(Looper.getMainLooper())
    private var hasContentViewSet: Boolean = false
    private var isYieldingForPhoneCall: Boolean = false
    private var audioModeListenerObj: Any? = null
    private var isMinimizedToFloatingBubble: Boolean = false
    private var floatingBubbleX: Int = -1
    private var floatingBubbleY: Int = -1
    private var floatingBubbleDistanceTv: TextView? = null
    private var currentPalette: ThemePalette? = null

    private val releaseScreenKeepAwakeRunnable = Runnable {
        expireScreenKeepAwakeWindowOnly()
    }

    private val activeCallWatchdogRunnable = object : Runnable {
        override fun run() {
            if (isFinishing || isDestroyed || isYieldingForPhoneCall) return
            if (isPhoneCallActiveOrRinging(this@YaadAlarmPopupActivity)) {
                suspendAndYieldForIncomingCall()
                return
            }
            uiHandler.postDelayed(this, 1500L)
        }
    }

    data class ThemePalette(
        val isDark: Boolean,
        val isMonoline: Boolean,
        val backdropBg: Int,
        val cardBg: Int,
        val cardBorder: Int,
        val subCardBg: Int,
        val subCardTopBg: Int,
        val subCardBorder: Int,
        val innerBoxBg: Int,
        val innerBoxBorder: Int,
        val progressTrackBg: Int,
        val titleColor: Int,
        val bodyColor: Int,
        val mutedColor: Int,
        val accentColor: Int,
        val statusSubtleColor: Int,
        val distBoxBg: Int,
        val distBoxBorder: Int,
        val distValueColor: Int,
        val distUnitColor: Int,
        val doneBtnBg: Int,
        val doneBtnText: Int,
        val secondaryBtnBg: Int,
        val secondaryBtnBorder: Int,
        val secondaryBtnText: Int,
        val snoozeBtnBorder: Int,
        val editBtnBg: Int,
        val editBtnBorder: Int,
        val editBtnText: Int,
        val directionsBtnBg: Int,
        val directionsBtnBorder: Int,
        val directionsBtnText: Int,
        val muteActiveBg: Int,
        val muteActiveBorder: Int,
        val muteActiveText: Int,
        val muteDisabledBg: Int,
        val muteDisabledBorder: Int,
        val muteDisabledText: Int,
        val closeBtnBg: Int,
        val closeBtnBorder: Int,
        val closeBtnText: Int,
        val minBtnBg: Int,
        val minBtnBorder: Int,
        val minBtnText: Int,
        val bubbleBg: Int,
        val bubbleBorder: Int,
        val bubbleBadgeText: Int,
        val bubbleCloseBg: Int,
        val bubbleCloseBorder: Int,
        val bubbleCloseText: Int,
        val radarBg: Int,
        val radarGuideStroke: Int,
        val radarCrosshairStroke: Int,
        val radarBoundaryStroke: Int,
        val radarRadiusText: Int,
        val radarCenterFill: Int,
        val radarCenterStroke: Int,
        val radarTargetTitle: Int,
        val radarNorthColor: Int,
        val radarEnterTrail: Int,
        val radarExitTrail: Int,
        val radarPinBg: Int,
        val radarPinAccent: Int,
        val radarWaveSecondary: Int
    )

    private data class NativePolarPoint(
        val distance: Int,
        val bearingDeg: Float
    )

    /**
     * Live Polar Trajectory Radar View matching the user's sketch:
     * - Top 'N' + Red Triangle ▲ North indicator
     * - Outer bright green geofence boundary circle with a top-left arc gap showing the radius ("5000 m")
     * - Central 5% target zone filled teal/cyan circle with bright green border + target name above it
     * - Live dotted trajectory trail with directional chevrons ('enter' in amber/gold, 'exit' in sky-blue)
     * - Moving pulsing golden Clock-Pin character icon at the user's live polar coordinate (d, θ)
     */
    private inner class LivePolarRadarView(
        context: Context,
        private var targetName: String,
        private var radiusMeters: Int,
        initialDist: Int,
        initialBearing: Float,
        private var radarMode: String,
        private var isVisualOnlyMode: Boolean,
        private var palette: ThemePalette
    ) : View(context) {

        private val trailPoints = ArrayList<NativePolarPoint>()
        var pulseProgress: Float = 0f
            set(value) {
                field = value
                invalidate()
            }

        private val bgPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
        private val guidePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeWidth = dp(1f).toFloat()
        }
        private val crosshairPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeWidth = dp(1f).toFloat()
        }
        private val dotGridPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.FILL
            color = Color.parseColor("#141923")
        }
        private val boundaryPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeCap = Paint.Cap.ROUND
        }
        private val centerFillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
        private val centerStrokePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }
        private val northFillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            strokeJoin = Paint.Join.ROUND
        }
        private val northTextPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            textAlign = Paint.Align.CENTER
            textSize = dp(13f).toFloat()
            typeface = Typeface.create("sans-serif-black", Typeface.BOLD)
        }
        private val radiusArcTextPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            textAlign = Paint.Align.CENTER
            textSize = dp(11.5f).toFloat()
            typeface = Typeface.create(Typeface.MONOSPACE, Typeface.BOLD)
        }
        private val targetNamePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            textAlign = Paint.Align.CENTER
            textSize = dp(11f).toFloat()
            typeface = Typeface.DEFAULT_BOLD
        }
        private val dotPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
        private val chevronPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeWidth = dp(2.1f).toFloat()
            strokeCap = Paint.Cap.ROUND
            strokeJoin = Paint.Join.ROUND
        }
        private val modeTextPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            textAlign = Paint.Align.CENTER
            textSize = dp(11.5f).toFloat()
            typeface = Typeface.create("sans-serif-black", Typeface.BOLD)
        }
        private val pinBackdropPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
        private val pinFillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
        private val pinStrokePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeCap = Paint.Cap.ROUND
            strokeJoin = Paint.Join.ROUND
        }
        private val wavePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeWidth = dp(1.6f).toFloat()
        }
        private val sweepPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.FILL
        }
        private val workPath = Path()
        private val clipPath = Path()
        private val arcRect = android.graphics.RectF()

        init {
            applyPalette(palette)
            seedInitialTrail(initialDist, initialBearing)
        }

        fun applyPalette(newPalette: ThemePalette) {
            palette = newPalette
            bgPaint.color = newPalette.radarBg
            guidePaint.color = newPalette.radarGuideStroke
            crosshairPaint.color = newPalette.radarCrosshairStroke
            boundaryPaint.color = newPalette.radarBoundaryStroke
            boundaryPaint.strokeWidth = dp(if (newPalette.isMonoline) 1.6f else 2.6f).toFloat()
            boundaryPaint.pathEffect = if (newPalette.isMonoline) {
                DashPathEffect(floatArrayOf(dp(5f).toFloat(), dp(4f).toFloat()), 0f)
            } else {
                null
            }
            centerFillPaint.color = newPalette.radarCenterFill
            centerStrokePaint.color = newPalette.radarCenterStroke
            centerStrokePaint.strokeWidth = dp(if (newPalette.isMonoline) 1.4f else 2.6f).toFloat()
            northFillPaint.style = if (newPalette.isMonoline) Paint.Style.STROKE else Paint.Style.FILL
            northFillPaint.strokeWidth = dp(1.5f).toFloat()
            northFillPaint.color = newPalette.radarNorthColor
            northTextPaint.color = newPalette.radarNorthColor
            radiusArcTextPaint.color = newPalette.radarRadiusText
            targetNamePaint.color = newPalette.radarTargetTitle
            pinBackdropPaint.color = newPalette.radarPinBg
            pinFillPaint.color = newPalette.radarPinAccent
            pinStrokePaint.color = newPalette.radarPinAccent
            wavePaint.color = if (newPalette.isMonoline) newPalette.radarWaveSecondary else newPalette.radarPinAccent
            invalidate()
        }

        private fun seedInitialTrail(dist: Int, bearing: Float) {
            trailPoints.clear()
            val safeR = radiusMeters.coerceAtLeast(20)
            val safeD = dist.coerceAtLeast(0)
            val isExit = radarMode == "exit" || radarMode == "both_exit"
            val anchorDist = if (isExit) (safeR * 0.03f).toInt().coerceAtLeast(2) else safeR
            val anchorBearing = if (isExit) (bearing + 195f) % 360f else (bearing + 332f) % 360f
            if (kotlin.math.abs(safeD - anchorDist) > (safeR * 0.06f).toInt().coerceAtLeast(5)) {
                val q1Dist = anchorDist + ((safeD - anchorDist) * 0.33f).toInt()
                val q2Dist = anchorDist + ((safeD - anchorDist) * 0.67f).toInt()
                val q1Bearing = if (isExit) (bearing + 340f) % 360f else (bearing + 342f) % 360f
                val q2Bearing = (bearing + 352f) % 360f
                trailPoints.add(NativePolarPoint(anchorDist, anchorBearing))
                trailPoints.add(NativePolarPoint(q1Dist, q1Bearing))
                trailPoints.add(NativePolarPoint(q2Dist, q2Bearing))
            }
            trailPoints.add(NativePolarPoint(safeD, bearing))
        }

        fun updateLiveState(
            newDist: Int,
            newRadius: Int,
            newBearing: Float,
            newMode: String,
            visualOnly: Boolean
        ) {
            val safeR = newRadius.coerceAtLeast(20)
            val safeD = newDist.coerceAtLeast(0)
            val modeChanged = (newMode == "exit" || newMode == "both_exit") != (radarMode == "exit" || radarMode == "both_exit")
            radiusMeters = safeR
            radarMode = newMode
            isVisualOnlyMode = visualOnly

            if (modeChanged || trailPoints.isEmpty()) {
                seedInitialTrail(safeD, newBearing)
                invalidate()
                return
            }

            val refOuterR = dp(150f).toFloat()
            val refCenterR = refOuterR * 0.145f
            val last = trailPoints.last()
            val lastPt = polarToPixel(last.distance, last.bearingDeg, 0f, 0f, refCenterR, refOuterR)
            val nextPt = polarToPixel(safeD, newBearing, 0f, 0f, refCenterR, refOuterR)
            val pixelStep = kotlin.math.hypot((nextPt.first - lastPt.first).toDouble(), (nextPt.second - lastPt.second).toDouble()).toFloat()

            if (pixelStep < dp(10f).toFloat()) {
                trailPoints[trailPoints.size - 1] = NativePolarPoint(safeD, newBearing)
            } else {
                trailPoints.add(NativePolarPoint(safeD, newBearing))
                while (trailPoints.size > 24) {
                    trailPoints.removeAt(0)
                }
            }
            invalidate()
        }

        private fun polarToPixel(
            distMeters: Int,
            bearingDeg: Float,
            cx: Float,
            cy: Float,
            centerR: Float,
            outerR: Float
        ): Pair<Float, Float> {
            val safeR = radiusMeters.coerceAtLeast(20).toFloat()
            val ratio = distMeters.coerceAtLeast(0).toFloat() / safeR
            val pixelR = when {
                ratio <= 0.05f -> (ratio / 0.05f) * (centerR * 0.45f)
                ratio <= 1.0f -> {
                    val t = (ratio - 0.05f) / 0.95f
                    centerR + t * (outerR - centerR)
                }
                else -> {
                    val extra = (ratio - 1.0f).coerceAtMost(0.08f)
                    outerR + (extra / 0.08f) * dp(5f).toFloat()
                }
            }
            val rad = Math.toRadians((bearingDeg - 90f).toDouble())
            val x = cx + (pixelR * kotlin.math.cos(rad)).toFloat()
            val y = cy + (pixelR * kotlin.math.sin(rad)).toFloat()
            return Pair(x, y)
        }

        override fun onDraw(canvas: Canvas) {
            super.onDraw(canvas)
            val w = width.toFloat()
            val h = height.toFloat()
            val outerR = (w / 2f) - dp(6f).toFloat()
            val cx = w / 2f
            val cy = h - outerR - dp(6f).toFloat()
            val centerR = outerR * 0.145f

            // 0. Radar Circle Background + Optional Monoline Dot-Matrix + Guides & Crosshairs
            canvas.drawCircle(cx, cy, outerR, bgPaint)
            if (palette.isMonoline) {
                canvas.save()
                clipPath.reset()
                clipPath.addCircle(cx, cy, outerR, Path.Direction.CW)
                canvas.clipPath(clipPath)
                val gridStep = dp(14f).toFloat().coerceAtLeast(14f)
                val dotR = dp(0.9f).toFloat().coerceAtLeast(1f)
                var gy = cy - outerR
                while (gy <= cy + outerR) {
                    var gx = cx - outerR
                    while (gx <= cx + outerR) {
                        canvas.drawCircle(gx, gy, dotR, dotGridPaint)
                        gx += gridStep
                    }
                    gy += gridStep
                }
                if (!isVisualOnlyMode) {
                    val sweepStart = (pulseProgress * 360f) - 90f
                    arcRect.set(cx - outerR, cy - outerR, cx + outerR, cy + outerR)
                    sweepPaint.color = Color.argb(18, 241, 245, 249)
                    canvas.drawArc(arcRect, sweepStart, 42f, true, sweepPaint)
                }
                canvas.restore()
                canvas.drawCircle(cx, cy, centerR + (outerR - centerR) * 0.34f, guidePaint)
                canvas.drawCircle(cx, cy, centerR + (outerR - centerR) * 0.67f, guidePaint)
            } else {
                canvas.drawCircle(cx, cy, (outerR + centerR) * 0.52f, guidePaint)
            }
            canvas.drawLine(cx, cy - outerR, cx, cy + outerR, crosshairPaint)
            canvas.drawLine(cx - outerR, cy, cx + outerR, cy, crosshairPaint)

            // 1. North Indicator ('N' + Triangle ▲)
            val northTopY = cy - outerR - dp(19f).toFloat()
            canvas.drawText("N", cx, northTopY, northTextPaint)
            workPath.reset()
            workPath.fillType = Path.FillType.WINDING
            val triTopY = northTopY + dp(2.5f).toFloat()
            val triBotY = triTopY + dp(12f).toFloat()
            val triHalfW = dp(7f).toFloat()
            workPath.moveTo(cx, triTopY)
            workPath.lineTo(cx - triHalfW, triBotY)
            workPath.lineTo(cx + triHalfW, triBotY)
            workPath.close()
            canvas.drawPath(workPath, northFillPaint)

            // 2. Outer Geofence Boundary Circle with Top-Left Arc Gap for Radius Label
            arcRect.set(cx - outerR, cy - outerR, cx + outerR, cy + outerR)
            canvas.drawArc(arcRect, 244f, 324f, false, boundaryPaint)

            val safeRadVal = radiusMeters.coerceAtLeast(20)
            val radLabel = if (isPersian) "\${toPersianDigits(safeRadVal.toString())} متر" else "\${safeRadVal} m"
            val midAngleRad = Math.toRadians(226.0)
            val lblX = cx + (outerR * kotlin.math.cos(midAngleRad)).toFloat()
            val lblY = cy + (outerR * kotlin.math.sin(midAngleRad)).toFloat()
            canvas.save()
            canvas.translate(lblX, lblY)
            canvas.rotate(-44f)
            canvas.drawText(radLabel, 0f, dp(4f).toFloat(), radiusArcTextPaint)
            canvas.restore()

            // 3. Central 10% Target Zone Circle + Optional Monoline Center Pulse + Target Name
            if (palette.isMonoline && !isVisualOnlyMode) {
                val p = pulseProgress.coerceIn(0f, 1f)
                wavePaint.alpha = ((1f - p) * 140f).toInt().coerceIn(0, 255)
                canvas.drawCircle(cx, cy, centerR + p * dp(12f).toFloat(), wavePaint)
            }
            canvas.drawCircle(cx, cy, centerR, centerFillPaint)
            canvas.drawCircle(cx, cy, centerR, centerStrokePaint)
            val shortTitle = if (targetName.length > 20) targetName.take(20) + "…" else targetName
            canvas.drawText(shortTitle, cx, cy - centerR - dp(6f).toFloat(), targetNamePaint)

            // 4. Live Dotted Trajectory Trail + Directional Chevrons + Arc-Length Midpoint Label
            val isExit = radarMode == "exit" || radarMode == "both_exit"
            val trailColor = if (isExit) palette.radarExitTrail else palette.radarEnterTrail
            dotPaint.color = trailColor
            chevronPaint.color = trailColor
            modeTextPaint.color = trailColor

            val xyList = trailPoints.map { polarToPixel(it.distance, it.bearingDeg, cx, cy, centerR, outerR) }
            if (xyList.size >= 2) {
                val dotSpacing = dp(7f).toFloat()
                val dotR = dp(1.7f).toFloat()
                var totalPathLen = 0f
                val segLengths = FloatArray(xyList.size - 1)
                for (i in 1 until xyList.size) {
                    val p0 = xyList[i - 1]
                    val p1 = xyList[i]
                    val dx = p1.first - p0.first
                    val dy = p1.second - p0.second
                    val segLen = kotlin.math.hypot(dx.toDouble(), dy.toDouble()).toFloat()
                    segLengths[i - 1] = segLen
                    totalPathLen += segLen
                    val steps = (segLen / dotSpacing).toInt().coerceAtLeast(1)
                    for (s in 0..steps) {
                        val t = s.toFloat() / steps.toFloat()
                        canvas.drawCircle(p0.first + dx * t, p0.second + dy * t, dotR, dotPaint)
                    }
                    if (segLen >= dp(18f).toFloat()) {
                        val mx = (p0.first + p1.first) * 0.5f
                        val my = (p0.second + p1.second) * 0.5f
                        val angDeg = Math.toDegrees(kotlin.math.atan2(dy.toDouble(), dx.toDouble())).toFloat()
                        canvas.save()
                        canvas.translate(mx, my)
                        canvas.rotate(angDeg)
                        val chSize = dp(4.2f).toFloat()
                        canvas.drawLine(-chSize, -chSize * 0.85f, chSize * 0.8f, 0f, chevronPaint)
                        canvas.drawLine(chSize * 0.8f, 0f, -chSize, chSize * 0.85f, chevronPaint)
                        canvas.restore()
                    }
                }

                var halfRem = totalPathLen * 0.5f
                var midPt = xyList[xyList.size / 2]
                for (idx in segLengths.indices) {
                    val sl = segLengths[idx]
                    if (halfRem <= sl && sl > 0f) {
                        val r = halfRem / sl
                        val a = xyList[idx]
                        val b = xyList[idx + 1]
                        midPt = Pair(a.first + (b.first - a.first) * r, a.second + (b.second - a.second) * r)
                        break
                    }
                    halfRem -= sl
                }

                var lx = midPt.first + (if (isExit) dp(20f).toFloat() else -dp(24f).toFloat())
                var ly = midPt.second - dp(10f).toFloat()
                val distFromCenter = kotlin.math.hypot((lx - cx).toDouble(), (ly - cy).toDouble()).toFloat()
                if (distFromCenter < centerR + dp(24f).toFloat()) {
                    lx = cx + (if (isExit) dp(48f).toFloat() else -dp(48f).toFloat())
                    ly = cy - dp(26f).toFloat()
                }
                canvas.drawText(
                    if (isExit) "exit" else "enter",
                    lx.coerceIn(cx - outerR + dp(20f).toFloat(), cx + outerR - dp(20f).toFloat()),
                    ly.coerceIn(cy - outerR + dp(20f).toFloat(), cy + outerR - dp(14f).toFloat()),
                    modeTextPaint
                )
            }

            // 5. YAAD Location-Clock Pin at User's Live Position (themed to active ThemePalette)
            val userPt = if (xyList.isNotEmpty()) xyList.last() else Pair(cx, cy - outerR)
            val ux = userPt.first
            val uy = userPt.second

            canvas.save()
            canvas.translate(ux, uy)

            if (!isVisualOnlyMode) {
                val p = pulseProgress.coerceIn(0f, 1f)
                val waveR1 = dp(12f).toFloat() + p * dp(16f).toFloat()
                wavePaint.alpha = ((1f - p) * 215f).toInt().coerceIn(0, 255)
                canvas.drawCircle(0f, 0f, waveR1, wavePaint)

                val p2 = (p + 0.5f) % 1f
                val waveR2 = dp(12f).toFloat() + p2 * dp(16f).toFloat()
                wavePaint.alpha = ((1f - p2) * 185f).toInt().coerceIn(0, 255)
                canvas.drawCircle(0f, 0f, waveR2, wavePaint)

                val scale = 1f + 0.13f * kotlin.math.sin(p * Math.PI).toFloat()
                canvas.scale(scale, scale, 0f, 0f)
            }

            val logoSize = dp(30f).toFloat()
            val s = logoSize / 1024f
            canvas.save()
            canvas.translate(-logoSize * 0.5f, -logoSize * 0.5f)

            workPath.reset()
            workPath.fillType = Path.FillType.WINDING
            workPath.moveTo(512f * s, 95f * s)
            workPath.cubicTo(675f * s, 95f * s, 812f * s, 225f * s, 812f * s, 393.2f * s)
            workPath.cubicTo(812f * s, 555f * s, 662f * s, 752f * s, 512f * s, 910f * s)
            workPath.cubicTo(362f * s, 752f * s, 212f * s, 555f * s, 212f * s, 393.2f * s)
            workPath.cubicTo(212f * s, 225f * s, 349f * s, 95f * s, 512f * s, 95f * s)
            workPath.close()
            canvas.drawPath(workPath, pinBackdropPaint)

            if (palette.isMonoline) {
                pinStrokePaint.strokeWidth = 68f * s
                canvas.drawPath(workPath, pinStrokePaint)
            } else {
                workPath.reset()
                workPath.fillType = Path.FillType.EVEN_ODD
                workPath.moveTo(512f * s, 51.2f * s)
                workPath.cubicTo(700.9f * s, 51.2f * s, 854f * s, 204.3f * s, 854f * s, 393.2f * s)
                workPath.cubicTo(854f * s, 576.0f * s, 692.0f * s, 788.0f * s, 545.5f * s, 956.5f * s)
                workPath.cubicTo(527.8f * s, 976.8f * s, 496.2f * s, 976.8f * s, 478.5f * s, 956.5f * s)
                workPath.cubicTo(332.0f * s, 788.0f * s, 170f * s, 576.0f * s, 170f * s, 393.2f * s)
                workPath.cubicTo(170f * s, 204.3f * s, 323.1f * s, 51.2f * s, 512f * s, 51.2f * s)
                workPath.close()

                workPath.moveTo(512f * s, 135.2f * s)
                workPath.cubicTo(369.5f * s, 135.2f * s, 254f * s, 250.7f * s, 254f * s, 393.2f * s)
                workPath.cubicTo(254f * s, 538.0f * s, 388.0f * s, 722.0f * s, 512f * s, 863.0f * s)
                workPath.cubicTo(636.0f * s, 722.0f * s, 770f * s, 538.0f * s, 770f * s, 393.2f * s)
                workPath.cubicTo(770f * s, 250.7f * s, 654.5f * s, 135.2f * s, 512f * s, 135.2f * s)
                workPath.close()
                canvas.drawPath(workPath, pinFillPaint)
            }

            pinStrokePaint.strokeWidth = 72f * s
            canvas.drawLine(512f * s, 237f * s, 512f * s, 393.2f * s, pinStrokePaint)
            canvas.drawLine(512f * s, 393.2f * s, 625f * s, 458.5f * s, pinStrokePaint)

            canvas.restore()
            canvas.restore()
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        requestWindowFeature(Window.FEATURE_NO_TITLE)

        val shouldWakeScreenOnce = intent?.getBooleanExtra("yaad_wake_screen_once", true) != false
        val fromScreenOff = (intent?.getBooleanExtra("yaad_launched_from_screen_off", false) == true) ||
            !isScreenCurrentlyInteractive(this)
        val rawSrc = intent?.getStringExtra(LocalNotificationManager.NOTIFICATION_OBJ_INTENT_KEY)
        val isGeoIntent = try {
            rawSrc != null && JSObject(rawSrc).optJSONObject("extra")?.optBoolean("geofence", false) == true
        } catch (e: Exception) {
            false
        }
        val requestedDurationMs = if (fromScreenOff) {
            if (isGeoIntent) SCREEN_OFF_KEEP_AWAKE_MS else TIMED_SCREEN_OFF_KEEP_AWAKE_MS
        } else {
            (intent?.getLongExtra("yaad_keep_screen_on_duration_ms", SCREEN_ON_KEEP_AWAKE_MS) ?: SCREEN_ON_KEEP_AWAKE_MS)
                .coerceAtLeast(SCREEN_ON_KEEP_AWAKE_MS)
        }

        applyScreenKeepAwake(requestedDurationMs, shouldWakeScreenOnce, fromScreenOff && isGeoIntent)
        window.setDimAmount(0.82f)
        setFinishOnTouchOutside(false)
        volumeControlStream = AudioManager.STREAM_NOTIFICATION

        activeInstance = WeakReference(this)
        registerCallInterceptionListeners()
        bindFromIntent(intent)
        uiHandler.removeCallbacks(activeCallWatchdogRunnable)
        uiHandler.postDelayed(activeCallWatchdogRunnable, 200L)
    }

    override fun onNewIntent(intent: Intent?) {
        super.onNewIntent(intent)
        if (intent != null) {
            setIntent(intent)
            bindFromIntent(intent)
        }
    }

    override fun onResume() {
        super.onResume()
        val remAwakeMs = screenKeepAwakeDeadlineMs - System.currentTimeMillis()
        if (remAwakeMs > 0L && !isFinishing && !isDestroyed && !isYieldingForPhoneCall) {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
                    setShowWhenLocked(true)
                    setTurnScreenOn(true)
                }
                @Suppress("DEPRECATION")
                window.addFlags(
                    WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or
                        WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON or
                        WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
                )
            } catch (e: Exception) {
            }
            if (screenWakeLock?.isHeld != true) {
                acquireScreenWakeLockForDuration(remAwakeMs)
            }
            uiHandler.removeCallbacks(releaseScreenKeepAwakeRunnable)
            uiHandler.postDelayed(releaseScreenKeepAwakeRunnable, remAwakeMs)
        }
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus && !isMinimizedToFloatingBubble && !isFinishing && !isDestroyed) {
            try {
                if (isGeofencePopup) {
                    YaadGeofenceService.demoteActiveBannerToShadeNow(this, notificationId)
                } else if (notificationId != Int.MIN_VALUE) {
                    LocalNotificationManager.demoteTimedNotificationToShadeIfActive(this, notificationId, sourceJson)
                }
            } catch (e: Exception) {
            }
        }
    }

    override fun onPause() {
        super.onPause()
        val now = System.currentTimeMillis()
        // If another system UI (such as Android Incoming Call / InCallUI) just paused our lockscreen popup because a phone call started,
        // immediately suspend our alert and yield the lockscreen window so the user can answer/decline the call unimpeded!
        if (!isFinishing && !isDestroyed && !isYieldingForPhoneCall && isPhoneCallActiveOrRinging(this)) {
            suspendAndYieldForIncomingCall()
            return
        }
        if (isFinishing || isDestroyed || isYieldingForPhoneCall || now - lastKeepAwakeAppliedAtMs >= 2_500L) {
            releaseScreenWakeLock()
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
                setTurnScreenOn(false)
            }
            @Suppress("DEPRECATION")
            window.clearFlags(
                WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON or
                    WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
            )
        }
    }

    override fun onStop() {
        super.onStop()
    }

    @Suppress("DEPRECATION")
    override fun onBackPressed() {
        if (!isMinimizedToFloatingBubble && !isFinishing && !isDestroyed) {
            performMinimizeToFloatingButton()
            return
        }
        @Suppress("DEPRECATION")
        super.onBackPressed()
    }

    private fun registerCallInterceptionListeners() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && audioModeListenerObj == null) {
            try {
                val am = getSystemService(Context.AUDIO_SERVICE) as? AudioManager
                if (am != null) {
                    val listener = AudioManager.OnModeChangedListener { mode ->
                        if (
                            mode == AudioManager.MODE_RINGTONE ||
                            mode == AudioManager.MODE_IN_CALL ||
                            mode == AudioManager.MODE_IN_COMMUNICATION ||
                            mode == AudioManager.MODE_CALL_SCREENING
                        ) {
                            runOnUiThread {
                                suspendAndYieldForIncomingCall()
                            }
                        }
                    }
                    am.addOnModeChangedListener(mainExecutor, listener)
                    audioModeListenerObj = listener
                }
            } catch (e: Exception) {
            }
        }
    }

    private fun unregisterCallInterceptionListeners() {
        uiHandler.removeCallbacks(activeCallWatchdogRunnable)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && audioModeListenerObj != null) {
            try {
                val am = getSystemService(Context.AUDIO_SERVICE) as? AudioManager
                val listener = audioModeListenerObj as? AudioManager.OnModeChangedListener
                if (am != null && listener != null) {
                    am.removeOnModeChangedListener(listener)
                }
            } catch (e: Exception) {
            }
            audioModeListenerObj = null
        }
    }

    /**
     * Immediately pauses the active full-screen alert (Geofence or Timed Reminder), stops its sound so the phone's ringtone
     * and call audio work normally, closes this lockscreen overlay so Android's native Incoming Call UI is 100% accessible,
     * and starts the post-call watcher to automatically bring the full-screen alert back once the call ends.
     */
    internal fun suspendAndYieldForIncomingCall() {
        if (isYieldingForPhoneCall || isFinishing || isDestroyed) return
        isYieldingForPhoneCall = true

        countDownTimer?.cancel()
        stopPulseAnimators()
        releaseScreenWakeLock()

        if (isGeofencePopup) {
            suspendGeofencePopupForPhoneCall(
                this,
                notificationId,
                sourceJson,
                geofenceItemId
            )
        } else if (notificationId != Int.MIN_VALUE) {
            suspendTimedReminderForPhoneCall(
                this,
                notificationId,
                sourceJson,
                remainingCountdownMillis.coerceIn(5_000L, 60_000L),
                isReminderAudioMuted
            )
            silenceActiveTimedNotificationForCall()
        }

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
                setShowWhenLocked(false)
                setTurnScreenOn(false)
            }
            @Suppress("DEPRECATION")
            window.clearFlags(
                WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or
                    WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON or
                    WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON or
                    WindowManager.LayoutParams.FLAG_DIM_BEHIND
            )
            window.setDimAmount(0f)
        } catch (e: Exception) {
        }

        finish()
        overridePendingTransition(0, 0)
    }

    private fun silenceActiveTimedNotificationForCall() {
        try {
            stopAllTimedReminderAudio(this)
            LocalNotificationsPlugin.stopActiveMediaPlayer()
            if (notificationId != Int.MIN_VALUE && requestJson != null) {
                LocalNotificationManager.repostAsQuietTimedShadeNotification(this, notificationId, sourceJson)
            }
        } catch (e: Exception) {
        }
    }

    private fun dp(value: Float): Int {
        return TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_DIP,
            value,
            resources.displayMetrics
        ).toInt()
    }

    private fun toPersianDigits(input: String): String {
        val persian = charArrayOf('۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹')
        val sb = StringBuilder(input.length)
        for (ch in input) {
            if (ch in '0'..'9') {
                sb.append(persian[ch - '0'])
            } else {
                sb.append(ch)
            }
        }
        return sb.toString()
    }

    private fun resolveActiveThemeName(extraTheme: String?): String {
        try {
            val saved = getSharedPreferences("yaad_ui_prefs", Context.MODE_PRIVATE)
                .getString("active_theme", "")
                ?.trim()
                ?: ""
            if (saved.isNotEmpty() && saved != "geofence-radar" && saved != "geofence-sub10m") {
                return saved
            }
        } catch (e: Exception) {
        }
        val cleaned = extraTheme?.trim() ?: ""
        if (cleaned.isNotEmpty() && cleaned != "geofence-radar" && cleaned != "geofence-sub10m") {
            return cleaned
        }
        return "dark-gold"
    }

    private fun resolvePalette(themeName: String): ThemePalette {
        val resolvedName = resolveActiveThemeName(themeName)
        return when (resolvedName) {
            "monoline_carbon" -> ThemePalette(
                isDark = true,
                isMonoline = true,
                backdropBg = Color.parseColor("#080A0F"),
                cardBg = Color.parseColor("#11161F"),
                cardBorder = Color.parseColor("#1E293B"),
                subCardBg = Color.parseColor("#080A0F"),
                subCardTopBg = Color.parseColor("#080A0F"),
                subCardBorder = Color.parseColor("#1E293B"),
                innerBoxBg = Color.parseColor("#080A0F"),
                innerBoxBorder = Color.parseColor("#1E293B"),
                progressTrackBg = Color.parseColor("#1E293B"),
                titleColor = Color.parseColor("#F1F5F9"),
                bodyColor = Color.parseColor("#F1F5F9"),
                mutedColor = Color.parseColor("#94A3B8"),
                accentColor = Color.parseColor("#F1F5F9"),
                statusSubtleColor = Color.parseColor("#94A3B8"),
                distBoxBg = Color.parseColor("#080A0F"),
                distBoxBorder = Color.parseColor("#1E293B"),
                distValueColor = Color.parseColor("#F1F5F9"),
                distUnitColor = Color.parseColor("#94A3B8"),
                doneBtnBg = Color.parseColor("#F1F5F9"),
                doneBtnText = Color.parseColor("#080A0F"),
                secondaryBtnBg = Color.parseColor("#080A0F"),
                secondaryBtnBorder = Color.parseColor("#1E293B"),
                secondaryBtnText = Color.parseColor("#F1F5F9"),
                snoozeBtnBorder = Color.parseColor("#334155"),
                editBtnBg = Color.parseColor("#080A0F"),
                editBtnBorder = Color.parseColor("#334155"),
                editBtnText = Color.parseColor("#F1F5F9"),
                directionsBtnBg = Color.parseColor("#080A0F"),
                directionsBtnBorder = Color.parseColor("#334155"),
                directionsBtnText = Color.parseColor("#F1F5F9"),
                muteActiveBg = Color.parseColor("#080A0F"),
                muteActiveBorder = Color.parseColor("#334155"),
                muteActiveText = Color.parseColor("#F1F5F9"),
                muteDisabledBg = Color.parseColor("#080A0F"),
                muteDisabledBorder = Color.parseColor("#1E293B"),
                muteDisabledText = Color.parseColor("#94A3B8"),
                closeBtnBg = Color.parseColor("#080A0F"),
                closeBtnBorder = Color.parseColor("#1E293B"),
                closeBtnText = Color.parseColor("#F1F5F9"),
                minBtnBg = Color.parseColor("#080A0F"),
                minBtnBorder = Color.parseColor("#1E293B"),
                minBtnText = Color.parseColor("#F1F5F9"),
                bubbleBg = Color.parseColor("#F511161F"),
                bubbleBorder = Color.parseColor("#334155"),
                bubbleBadgeText = Color.parseColor("#F1F5F9"),
                bubbleCloseBg = Color.parseColor("#11161F"),
                bubbleCloseBorder = Color.parseColor("#F1F5F9"),
                bubbleCloseText = Color.parseColor("#F1F5F9"),
                radarBg = Color.parseColor("#080A0F"),
                radarGuideStroke = Color.argb(56, 241, 245, 249),
                radarCrosshairStroke = Color.argb(41, 241, 245, 249),
                radarBoundaryStroke = Color.argb(115, 241, 245, 249),
                radarRadiusText = Color.parseColor("#F1F5F9"),
                radarCenterFill = Color.argb(224, 8, 10, 15),
                radarCenterStroke = Color.argb(72, 241, 245, 249),
                radarTargetTitle = Color.parseColor("#F1F5F9"),
                radarNorthColor = Color.parseColor("#F1F5F9"),
                radarEnterTrail = Color.parseColor("#F1F5F9"),
                radarExitTrail = Color.parseColor("#F1F5F9"),
                radarPinBg = Color.parseColor("#080A0F"),
                radarPinAccent = Color.parseColor("#F1F5F9"),
                radarWaveSecondary = Color.argb(90, 241, 245, 249)
            )
            "dark-slate" -> ThemePalette(
                isDark = true,
                isMonoline = false,
                backdropBg = Color.parseColor("#EB0A1628"),
                cardBg = Color.parseColor("#11223D"),
                cardBorder = Color.parseColor("#0EA5E9"),
                subCardBg = Color.parseColor("#0E1F38"),
                subCardTopBg = Color.parseColor("#162D4F"),
                subCardBorder = Color.parseColor("#1E3A5F"),
                innerBoxBg = Color.parseColor("#0A1628"),
                innerBoxBorder = Color.parseColor("#1E3A5F"),
                progressTrackBg = Color.argb(46, 14, 165, 233),
                titleColor = Color.parseColor("#EFF6FF"),
                bodyColor = Color.parseColor("#BAE6FD"),
                mutedColor = Color.parseColor("#7DD3FC"),
                accentColor = Color.parseColor("#38BDF8"),
                statusSubtleColor = Color.parseColor("#7DD3FC"),
                distBoxBg = Color.parseColor("#0A1628"),
                distBoxBorder = Color.parseColor("#38BDF8"),
                distValueColor = Color.parseColor("#EFF6FF"),
                distUnitColor = Color.parseColor("#38BDF8"),
                doneBtnBg = Color.parseColor("#0284C7"),
                doneBtnText = Color.parseColor("#FFFFFF"),
                secondaryBtnBg = Color.parseColor("#193154"),
                secondaryBtnBorder = Color.parseColor("#274875"),
                secondaryBtnText = Color.parseColor("#EFF6FF"),
                snoozeBtnBorder = Color.parseColor("#7DD3FC"),
                editBtnBg = Color.parseColor("#0E1F38"),
                editBtnBorder = Color.parseColor("#0EA5E9"),
                editBtnText = Color.parseColor("#38BDF8"),
                directionsBtnBg = Color.parseColor("#0C4A6E"),
                directionsBtnBorder = Color.parseColor("#38BDF8"),
                directionsBtnText = Color.parseColor("#E0F2FE"),
                muteActiveBg = Color.parseColor("#193154"),
                muteActiveBorder = Color.parseColor("#38BDF8"),
                muteActiveText = Color.parseColor("#BAE6FD"),
                muteDisabledBg = Color.parseColor("#0E1F38"),
                muteDisabledBorder = Color.parseColor("#1E3A5F"),
                muteDisabledText = Color.parseColor("#7DD3FC"),
                closeBtnBg = Color.parseColor("#3B0A14"),
                closeBtnBorder = Color.parseColor("#F43F5E"),
                closeBtnText = Color.parseColor("#FCA5A5"),
                minBtnBg = Color.parseColor("#0E1F38"),
                minBtnBorder = Color.parseColor("#0EA5E9"),
                minBtnText = Color.parseColor("#BAE6FD"),
                bubbleBg = Color.parseColor("#F511223D"),
                bubbleBorder = Color.parseColor("#38BDF8"),
                bubbleBadgeText = Color.parseColor("#EFF6FF"),
                bubbleCloseBg = Color.parseColor("#E11D48"),
                bubbleCloseBorder = Color.parseColor("#38BDF8"),
                bubbleCloseText = Color.parseColor("#FFFFFF"),
                radarBg = Color.parseColor("#071120"),
                radarGuideStroke = Color.argb(46, 56, 189, 248),
                radarCrosshairStroke = Color.argb(34, 56, 189, 248),
                radarBoundaryStroke = Color.parseColor("#0EA5E9"),
                radarRadiusText = Color.parseColor("#7DD3FC"),
                radarCenterFill = Color.argb(72, 14, 165, 233),
                radarCenterStroke = Color.parseColor("#38BDF8"),
                radarTargetTitle = Color.parseColor("#EFF6FF"),
                radarNorthColor = Color.parseColor("#EF4444"),
                radarEnterTrail = Color.parseColor("#FBBF24"),
                radarExitTrail = Color.parseColor("#38BDF8"),
                radarPinBg = Color.parseColor("#0A1628"),
                radarPinAccent = Color.parseColor("#38BDF8"),
                radarWaveSecondary = Color.parseColor("#7DD3FC")
            )
            "system" -> {
                val isNight = (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
                if (isNight) {
                    ThemePalette(
                        isDark = true,
                        isMonoline = false,
                        backdropBg = Color.parseColor("#EB14171A"),
                        cardBg = Color.parseColor("#1C2126"),
                        cardBorder = Color.parseColor("#14B8A6"),
                        subCardBg = Color.parseColor("#191E23"),
                        subCardTopBg = Color.parseColor("#252C33"),
                        subCardBorder = Color.parseColor("#2B333C"),
                        innerBoxBg = Color.parseColor("#14171A"),
                        innerBoxBorder = Color.parseColor("#2B333C"),
                        progressTrackBg = Color.argb(46, 20, 184, 166),
                        titleColor = Color.parseColor("#F1F5F9"),
                        bodyColor = Color.parseColor("#CBD5E1"),
                        mutedColor = Color.parseColor("#94A3B8"),
                        accentColor = Color.parseColor("#2DD4BF"),
                        statusSubtleColor = Color.parseColor("#5EEAD4"),
                        distBoxBg = Color.parseColor("#14171A"),
                        distBoxBorder = Color.parseColor("#14B8A6"),
                        distValueColor = Color.parseColor("#F1F5F9"),
                        distUnitColor = Color.parseColor("#2DD4BF"),
                        doneBtnBg = Color.parseColor("#0D9488"),
                        doneBtnText = Color.parseColor("#FFFFFF"),
                        secondaryBtnBg = Color.parseColor("#252C33"),
                        secondaryBtnBorder = Color.parseColor("#333D47"),
                        secondaryBtnText = Color.parseColor("#F1F5F9"),
                        snoozeBtnBorder = Color.parseColor("#94A3B8"),
                        editBtnBg = Color.parseColor("#191E23"),
                        editBtnBorder = Color.parseColor("#14B8A6"),
                        editBtnText = Color.parseColor("#2DD4BF"),
                        directionsBtnBg = Color.parseColor("#172536"),
                        directionsBtnBorder = Color.parseColor("#38BDF8"),
                        directionsBtnText = Color.parseColor("#BAE6FD"),
                        muteActiveBg = Color.parseColor("#252C33"),
                        muteActiveBorder = Color.parseColor("#14B8A6"),
                        muteActiveText = Color.parseColor("#5EEAD4"),
                        muteDisabledBg = Color.parseColor("#191E23"),
                        muteDisabledBorder = Color.parseColor("#2B333C"),
                        muteDisabledText = Color.parseColor("#94A3B8"),
                        closeBtnBg = Color.parseColor("#3B0A14"),
                        closeBtnBorder = Color.parseColor("#F43F5E"),
                        closeBtnText = Color.parseColor("#FCA5A5"),
                        minBtnBg = Color.parseColor("#191E23"),
                        minBtnBorder = Color.parseColor("#14B8A6"),
                        minBtnText = Color.parseColor("#CBD5E1"),
                        bubbleBg = Color.parseColor("#F51C2126"),
                        bubbleBorder = Color.parseColor("#14B8A6"),
                        bubbleBadgeText = Color.parseColor("#F1F5F9"),
                        bubbleCloseBg = Color.parseColor("#E11D48"),
                        bubbleCloseBorder = Color.parseColor("#14B8A6"),
                        bubbleCloseText = Color.parseColor("#FFFFFF"),
                        radarBg = Color.parseColor("#111417"),
                        radarGuideStroke = Color.argb(46, 20, 184, 166),
                        radarCrosshairStroke = Color.argb(34, 20, 184, 166),
                        radarBoundaryStroke = Color.parseColor("#14B8A6"),
                        radarRadiusText = Color.parseColor("#5EEAD4"),
                        radarCenterFill = Color.argb(66, 20, 184, 166),
                        radarCenterStroke = Color.parseColor("#2DD4BF"),
                        radarTargetTitle = Color.parseColor("#F1F5F9"),
                        radarNorthColor = Color.parseColor("#EF4444"),
                        radarEnterTrail = Color.parseColor("#2DD4BF"),
                        radarExitTrail = Color.parseColor("#38BDF8"),
                        radarPinBg = Color.parseColor("#14171A"),
                        radarPinAccent = Color.parseColor("#14B8A6"),
                        radarWaveSecondary = Color.parseColor("#5EEAD4")
                    )
                } else {
                    ThemePalette(
                        isDark = false,
                        isMonoline = false,
                        backdropBg = Color.parseColor("#EBF3F5F7"),
                        cardBg = Color.parseColor("#FFFFFF"),
                        cardBorder = Color.parseColor("#0D9488"),
                        subCardBg = Color.parseColor("#F3F5F7"),
                        subCardTopBg = Color.parseColor("#E6F4F1"),
                        subCardBorder = Color.parseColor("#DCE3EA"),
                        innerBoxBg = Color.parseColor("#F3F5F7"),
                        innerBoxBorder = Color.parseColor("#DCE3EA"),
                        progressTrackBg = Color.parseColor("#E2E8F0"),
                        titleColor = Color.parseColor("#0F172A"),
                        bodyColor = Color.parseColor("#334155"),
                        mutedColor = Color.parseColor("#64748B"),
                        accentColor = Color.parseColor("#0D9488"),
                        statusSubtleColor = Color.parseColor("#0F766E"),
                        distBoxBg = Color.parseColor("#F0FDFA"),
                        distBoxBorder = Color.parseColor("#0D9488"),
                        distValueColor = Color.parseColor("#0F172A"),
                        distUnitColor = Color.parseColor("#0D9488"),
                        doneBtnBg = Color.parseColor("#0D9488"),
                        doneBtnText = Color.parseColor("#FFFFFF"),
                        secondaryBtnBg = Color.parseColor("#E8EEF3"),
                        secondaryBtnBorder = Color.parseColor("#CBD5E1"),
                        secondaryBtnText = Color.parseColor("#0F172A"),
                        snoozeBtnBorder = Color.parseColor("#94A3B8"),
                        editBtnBg = Color.parseColor("#F0FDFA"),
                        editBtnBorder = Color.parseColor("#0D9488"),
                        editBtnText = Color.parseColor("#0F766E"),
                        directionsBtnBg = Color.parseColor("#EFF6FF"),
                        directionsBtnBorder = Color.parseColor("#0284C7"),
                        directionsBtnText = Color.parseColor("#0369A1"),
                        muteActiveBg = Color.parseColor("#CCFBF1"),
                        muteActiveBorder = Color.parseColor("#0D9488"),
                        muteActiveText = Color.parseColor("#0F766E"),
                        muteDisabledBg = Color.parseColor("#F1F5F9"),
                        muteDisabledBorder = Color.parseColor("#CBD5E1"),
                        muteDisabledText = Color.parseColor("#64748B"),
                        closeBtnBg = Color.parseColor("#FEE2E2"),
                        closeBtnBorder = Color.parseColor("#DC2626"),
                        closeBtnText = Color.parseColor("#991B1B"),
                        minBtnBg = Color.parseColor("#E8EEF3"),
                        minBtnBorder = Color.parseColor("#0D9488"),
                        minBtnText = Color.parseColor("#0F172A"),
                        bubbleBg = Color.parseColor("#F5FFFFFF"),
                        bubbleBorder = Color.parseColor("#0D9488"),
                        bubbleBadgeText = Color.parseColor("#0F766E"),
                        bubbleCloseBg = Color.parseColor("#DC2626"),
                        bubbleCloseBorder = Color.parseColor("#0D9488"),
                        bubbleCloseText = Color.parseColor("#FFFFFF"),
                        radarBg = Color.parseColor("#F3F5F7"),
                        radarGuideStroke = Color.argb(56, 13, 148, 136),
                        radarCrosshairStroke = Color.argb(41, 13, 148, 136),
                        radarBoundaryStroke = Color.parseColor("#0D9488"),
                        radarRadiusText = Color.parseColor("#0F766E"),
                        radarCenterFill = Color.argb(56, 13, 148, 136),
                        radarCenterStroke = Color.parseColor("#0D9488"),
                        radarTargetTitle = Color.parseColor("#0F172A"),
                        radarNorthColor = Color.parseColor("#DC2626"),
                        radarEnterTrail = Color.parseColor("#0D9488"),
                        radarExitTrail = Color.parseColor("#0284C7"),
                        radarPinBg = Color.parseColor("#FFFFFF"),
                        radarPinAccent = Color.parseColor("#0D9488"),
                        radarWaveSecondary = Color.parseColor("#14B8A6")
                    )
                }
            }
            "light-clean" -> ThemePalette(
                isDark = false,
                isMonoline = false,
                backdropBg = Color.parseColor("#EBFAFAF9"),
                cardBg = Color.parseColor("#FFFFFF"),
                cardBorder = Color.parseColor("#4F46E5"),
                subCardBg = Color.parseColor("#F5F5F4"),
                subCardTopBg = Color.parseColor("#EEF2FF"),
                subCardBorder = Color.parseColor("#D6D3D1"),
                innerBoxBg = Color.parseColor("#F5F5F4"),
                innerBoxBorder = Color.parseColor("#D6D3D1"),
                progressTrackBg = Color.parseColor("#E7E5E4"),
                titleColor = Color.parseColor("#1C1917"),
                bodyColor = Color.parseColor("#44403C"),
                mutedColor = Color.parseColor("#78716C"),
                accentColor = Color.parseColor("#4F46E5"),
                statusSubtleColor = Color.parseColor("#4338CA"),
                distBoxBg = Color.parseColor("#EEF2FF"),
                distBoxBorder = Color.parseColor("#4F46E5"),
                distValueColor = Color.parseColor("#1C1917"),
                distUnitColor = Color.parseColor("#4F46E5"),
                doneBtnBg = Color.parseColor("#4F46E5"),
                doneBtnText = Color.parseColor("#FFFFFF"),
                secondaryBtnBg = Color.parseColor("#F5F5F4"),
                secondaryBtnBorder = Color.parseColor("#D6D3D1"),
                secondaryBtnText = Color.parseColor("#1C1917"),
                snoozeBtnBorder = Color.parseColor("#A8A29E"),
                editBtnBg = Color.parseColor("#EEF2FF"),
                editBtnBorder = Color.parseColor("#4F46E5"),
                editBtnText = Color.parseColor("#4338CA"),
                directionsBtnBg = Color.parseColor("#EFF6FF"),
                directionsBtnBorder = Color.parseColor("#2563EB"),
                directionsBtnText = Color.parseColor("#1D4ED8"),
                muteActiveBg = Color.parseColor("#E0E7FF"),
                muteActiveBorder = Color.parseColor("#4F46E5"),
                muteActiveText = Color.parseColor("#4338CA"),
                muteDisabledBg = Color.parseColor("#F5F5F4"),
                muteDisabledBorder = Color.parseColor("#D6D3D1"),
                muteDisabledText = Color.parseColor("#78716C"),
                closeBtnBg = Color.parseColor("#FEE2E2"),
                closeBtnBorder = Color.parseColor("#DC2626"),
                closeBtnText = Color.parseColor("#991B1B"),
                minBtnBg = Color.parseColor("#F5F5F4"),
                minBtnBorder = Color.parseColor("#4F46E5"),
                minBtnText = Color.parseColor("#1C1917"),
                bubbleBg = Color.parseColor("#F5FFFFFF"),
                bubbleBorder = Color.parseColor("#4F46E5"),
                bubbleBadgeText = Color.parseColor("#4338CA"),
                bubbleCloseBg = Color.parseColor("#DC2626"),
                bubbleCloseBorder = Color.parseColor("#4F46E5"),
                bubbleCloseText = Color.parseColor("#FFFFFF"),
                radarBg = Color.parseColor("#F5F5F4"),
                radarGuideStroke = Color.argb(51, 79, 70, 229),
                radarCrosshairStroke = Color.argb(36, 79, 70, 229),
                radarBoundaryStroke = Color.parseColor("#4F46E5"),
                radarRadiusText = Color.parseColor("#4338CA"),
                radarCenterFill = Color.argb(46, 79, 70, 229),
                radarCenterStroke = Color.parseColor("#4F46E5"),
                radarTargetTitle = Color.parseColor("#1C1917"),
                radarNorthColor = Color.parseColor("#DC2626"),
                radarEnterTrail = Color.parseColor("#4F46E5"),
                radarExitTrail = Color.parseColor("#0284C7"),
                radarPinBg = Color.parseColor("#FFFFFF"),
                radarPinAccent = Color.parseColor("#4F46E5"),
                radarWaveSecondary = Color.parseColor("#818CF8")
            )
            "jade_warm_light" -> ThemePalette(
                isDark = false,
                isMonoline = false,
                backdropBg = Color.parseColor("#EBF7F6F0"),
                cardBg = Color.parseColor("#FFFFFF"),
                cardBorder = Color.parseColor("#168779"),
                subCardBg = Color.parseColor("#EFEFE8"),
                subCardTopBg = Color.parseColor("#DDEFEA"),
                subCardBorder = Color.parseColor("#DDE1DA"),
                innerBoxBg = Color.parseColor("#EFEFE8"),
                innerBoxBorder = Color.parseColor("#DDE1DA"),
                progressTrackBg = Color.parseColor("#DDE1DA"),
                titleColor = Color.parseColor("#202A29"),
                bodyColor = Color.parseColor("#3D4B49"),
                mutedColor = Color.parseColor("#5C6B68"),
                accentColor = Color.parseColor("#168779"),
                statusSubtleColor = Color.parseColor("#11695E"),
                distBoxBg = Color.parseColor("#DDEFEA"),
                distBoxBorder = Color.parseColor("#168779"),
                distValueColor = Color.parseColor("#202A29"),
                distUnitColor = Color.parseColor("#168779"),
                doneBtnBg = Color.parseColor("#168779"),
                doneBtnText = Color.parseColor("#FFFFFF"),
                secondaryBtnBg = Color.parseColor("#EFEFE8"),
                secondaryBtnBorder = Color.parseColor("#DDE1DA"),
                secondaryBtnText = Color.parseColor("#202A29"),
                snoozeBtnBorder = Color.parseColor("#94A3B8"),
                editBtnBg = Color.parseColor("#DDEFEA"),
                editBtnBorder = Color.parseColor("#168779"),
                editBtnText = Color.parseColor("#11695E"),
                directionsBtnBg = Color.parseColor("#E6F2F8"),
                directionsBtnBorder = Color.parseColor("#0284C7"),
                directionsBtnText = Color.parseColor("#0369A1"),
                muteActiveBg = Color.parseColor("#DDEFEA"),
                muteActiveBorder = Color.parseColor("#168779"),
                muteActiveText = Color.parseColor("#11695E"),
                muteDisabledBg = Color.parseColor("#EFEFE8"),
                muteDisabledBorder = Color.parseColor("#DDE1DA"),
                muteDisabledText = Color.parseColor("#5C6B68"),
                closeBtnBg = Color.parseColor("#FEE2E2"),
                closeBtnBorder = Color.parseColor("#DC2626"),
                closeBtnText = Color.parseColor("#991B1B"),
                minBtnBg = Color.parseColor("#EFEFE8"),
                minBtnBorder = Color.parseColor("#168779"),
                minBtnText = Color.parseColor("#202A29"),
                bubbleBg = Color.parseColor("#F5FFFFFF"),
                bubbleBorder = Color.parseColor("#168779"),
                bubbleBadgeText = Color.parseColor("#11695E"),
                bubbleCloseBg = Color.parseColor("#DC2626"),
                bubbleCloseBorder = Color.parseColor("#168779"),
                bubbleCloseText = Color.parseColor("#FFFFFF"),
                radarBg = Color.parseColor("#EFEFE8"),
                radarGuideStroke = Color.argb(56, 22, 135, 121),
                radarCrosshairStroke = Color.argb(41, 22, 135, 121),
                radarBoundaryStroke = Color.parseColor("#168779"),
                radarRadiusText = Color.parseColor("#11695E"),
                radarCenterFill = Color.argb(56, 22, 135, 121),
                radarCenterStroke = Color.parseColor("#168779"),
                radarTargetTitle = Color.parseColor("#202A29"),
                radarNorthColor = Color.parseColor("#DC2626"),
                radarEnterTrail = Color.parseColor("#168779"),
                radarExitTrail = Color.parseColor("#0284C7"),
                radarPinBg = Color.parseColor("#FFFFFF"),
                radarPinAccent = Color.parseColor("#168779"),
                radarWaveSecondary = Color.parseColor("#2DD4BF")
            )
            "midnight_blue_silver" -> ThemePalette(
                isDark = true,
                isMonoline = false,
                backdropBg = Color.parseColor("#EB101722"),
                cardBg = Color.parseColor("#202B3A"),
                cardBorder = Color.parseColor("#9CBCE0"),
                subCardBg = Color.parseColor("#172130"),
                subCardTopBg = Color.parseColor("#293648"),
                subCardBorder = Color.parseColor("#39475A"),
                innerBoxBg = Color.parseColor("#172130"),
                innerBoxBorder = Color.parseColor("#39475A"),
                progressTrackBg = Color.parseColor("#39475A"),
                titleColor = Color.parseColor("#F0F3F7"),
                bodyColor = Color.parseColor("#C5D9EE"),
                mutedColor = Color.parseColor("#B1BBC9"),
                accentColor = Color.parseColor("#9CBCE0"),
                statusSubtleColor = Color.parseColor("#C5D9EE"),
                distBoxBg = Color.parseColor("#101722"),
                distBoxBorder = Color.parseColor("#9CBCE0"),
                distValueColor = Color.parseColor("#F0F3F7"),
                distUnitColor = Color.parseColor("#9CBCE0"),
                doneBtnBg = Color.parseColor("#9CBCE0"),
                doneBtnText = Color.parseColor("#101722"),
                secondaryBtnBg = Color.parseColor("#172130"),
                secondaryBtnBorder = Color.parseColor("#39475A"),
                secondaryBtnText = Color.parseColor("#F0F3F7"),
                snoozeBtnBorder = Color.parseColor("#9CBCE0"),
                editBtnBg = Color.parseColor("#293648"),
                editBtnBorder = Color.parseColor("#9CBCE0"),
                editBtnText = Color.parseColor("#C5D9EE"),
                directionsBtnBg = Color.parseColor("#172130"),
                directionsBtnBorder = Color.parseColor("#9CBCE0"),
                directionsBtnText = Color.parseColor("#C5D9EE"),
                muteActiveBg = Color.parseColor("#293648"),
                muteActiveBorder = Color.parseColor("#9CBCE0"),
                muteActiveText = Color.parseColor("#F0F3F7"),
                muteDisabledBg = Color.parseColor("#172130"),
                muteDisabledBorder = Color.parseColor("#39475A"),
                muteDisabledText = Color.parseColor("#B1BBC9"),
                closeBtnBg = Color.parseColor("#3B121D"),
                closeBtnBorder = Color.parseColor("#F43F5E"),
                closeBtnText = Color.parseColor("#FCA5A5"),
                minBtnBg = Color.parseColor("#172130"),
                minBtnBorder = Color.parseColor("#9CBCE0"),
                minBtnText = Color.parseColor("#F0F3F7"),
                bubbleBg = Color.parseColor("#F5202B3A"),
                bubbleBorder = Color.parseColor("#9CBCE0"),
                bubbleBadgeText = Color.parseColor("#F0F3F7"),
                bubbleCloseBg = Color.parseColor("#E11D48"),
                bubbleCloseBorder = Color.parseColor("#9CBCE0"),
                bubbleCloseText = Color.parseColor("#FFFFFF"),
                radarBg = Color.parseColor("#101722"),
                radarGuideStroke = Color.argb(56, 156, 188, 224),
                radarCrosshairStroke = Color.argb(38, 156, 188, 224),
                radarBoundaryStroke = Color.parseColor("#9CBCE0"),
                radarRadiusText = Color.parseColor("#C5D9EE"),
                radarCenterFill = Color.argb(61, 156, 188, 224),
                radarCenterStroke = Color.parseColor("#C5D9EE"),
                radarTargetTitle = Color.parseColor("#F0F3F7"),
                radarNorthColor = Color.parseColor("#EF4444"),
                radarEnterTrail = Color.parseColor("#C5D9EE"),
                radarExitTrail = Color.parseColor("#60A5FA"),
                radarPinBg = Color.parseColor("#101722"),
                radarPinAccent = Color.parseColor("#9CBCE0"),
                radarWaveSecondary = Color.parseColor("#C5D9EE")
            )
            "sketch-contrast" -> ThemePalette(
                isDark = true,
                isMonoline = false,
                backdropBg = Color.parseColor("#EB1D1322"),
                cardBg = Color.parseColor("#2A1B30"),
                cardBorder = Color.parseColor("#EC4899"),
                subCardBg = Color.parseColor("#1D1322"),
                subCardTopBg = Color.parseColor("#392442"),
                subCardBorder = Color.parseColor("#523360"),
                innerBoxBg = Color.parseColor("#1D1322"),
                innerBoxBorder = Color.parseColor("#523360"),
                progressTrackBg = Color.parseColor("#462A53"),
                titleColor = Color.parseColor("#FDF2F8"),
                bodyColor = Color.parseColor("#F5D0FE"),
                mutedColor = Color.parseColor("#D8B4E2"),
                accentColor = Color.parseColor("#F472B6"),
                statusSubtleColor = Color.parseColor("#F9A8D4"),
                distBoxBg = Color.parseColor("#1D1322"),
                distBoxBorder = Color.parseColor("#EC4899"),
                distValueColor = Color.parseColor("#FDF2F8"),
                distUnitColor = Color.parseColor("#F472B6"),
                doneBtnBg = Color.parseColor("#DB2777"),
                doneBtnText = Color.parseColor("#FFFFFF"),
                secondaryBtnBg = Color.parseColor("#392442"),
                secondaryBtnBorder = Color.parseColor("#5E3A6E"),
                secondaryBtnText = Color.parseColor("#FDF2F8"),
                snoozeBtnBorder = Color.parseColor("#F472B6"),
                editBtnBg = Color.parseColor("#392442"),
                editBtnBorder = Color.parseColor("#F472B6"),
                editBtnText = Color.parseColor("#F9A8D4"),
                directionsBtnBg = Color.parseColor("#1D1322"),
                directionsBtnBorder = Color.parseColor("#C084FC"),
                directionsBtnText = Color.parseColor("#E9D5FF"),
                muteActiveBg = Color.parseColor("#392442"),
                muteActiveBorder = Color.parseColor("#EC4899"),
                muteActiveText = Color.parseColor("#F9A8D4"),
                muteDisabledBg = Color.parseColor("#1D1322"),
                muteDisabledBorder = Color.parseColor("#523360"),
                muteDisabledText = Color.parseColor("#D8B4E2"),
                closeBtnBg = Color.parseColor("#451226"),
                closeBtnBorder = Color.parseColor("#F43F5E"),
                closeBtnText = Color.parseColor("#FDA4AF"),
                minBtnBg = Color.parseColor("#392442"),
                minBtnBorder = Color.parseColor("#F472B6"),
                minBtnText = Color.parseColor("#FDF2F8"),
                bubbleBg = Color.parseColor("#F52A1B30"),
                bubbleBorder = Color.parseColor("#EC4899"),
                bubbleBadgeText = Color.parseColor("#FDF2F8"),
                bubbleCloseBg = Color.parseColor("#DB2777"),
                bubbleCloseBorder = Color.parseColor("#F472B6"),
                bubbleCloseText = Color.parseColor("#FFFFFF"),
                radarBg = Color.parseColor("#160E1A"),
                radarGuideStroke = Color.argb(56, 236, 72, 153),
                radarCrosshairStroke = Color.argb(38, 236, 72, 153),
                radarBoundaryStroke = Color.parseColor("#EC4899"),
                radarRadiusText = Color.parseColor("#F9A8D4"),
                radarCenterFill = Color.argb(64, 236, 72, 153),
                radarCenterStroke = Color.parseColor("#F472B6"),
                radarTargetTitle = Color.parseColor("#F5D0FE"),
                radarNorthColor = Color.parseColor("#F43F5E"),
                radarEnterTrail = Color.parseColor("#F472B6"),
                radarExitTrail = Color.parseColor("#C084FC"),
                radarPinBg = Color.parseColor("#160E1A"),
                radarPinAccent = Color.parseColor("#F472B6"),
                radarWaveSecondary = Color.parseColor("#F9A8D4")
            )
            else -> ThemePalette(
                isDark = true,
                isMonoline = false,
                backdropBg = Color.parseColor("#EB07070D"),
                cardBg = Color.parseColor("#101222"),
                cardBorder = Color.parseColor("#FF8C00"),
                subCardBg = Color.parseColor("#0E0F1B"),
                subCardTopBg = Color.parseColor("#191C33"),
                subCardBorder = Color.parseColor("#22253E"),
                innerBoxBg = Color.parseColor("#07070D"),
                innerBoxBorder = Color.parseColor("#22253E"),
                progressTrackBg = Color.parseColor("#1E2036"),
                titleColor = Color.parseColor("#F3F4F8"),
                bodyColor = Color.parseColor("#C7CBF0"),
                mutedColor = Color.parseColor("#8A90BD"),
                accentColor = Color.parseColor("#FF8C00"),
                statusSubtleColor = Color.parseColor("#FDBA74"),
                distBoxBg = Color.parseColor("#07070D"),
                distBoxBorder = Color.parseColor("#FF8C00"),
                distValueColor = Color.parseColor("#FEF08A"),
                distUnitColor = Color.parseColor("#FDBA74"),
                doneBtnBg = Color.parseColor("#FF8C00"),
                doneBtnText = Color.parseColor("#FFFFFF"),
                secondaryBtnBg = Color.parseColor("#191C33"),
                secondaryBtnBorder = Color.parseColor("#282C4A"),
                secondaryBtnText = Color.parseColor("#F3F4F8"),
                snoozeBtnBorder = Color.parseColor("#CBD5E1"),
                editBtnBg = Color.parseColor("#191C33"),
                editBtnBorder = Color.parseColor("#6366F1"),
                editBtnText = Color.parseColor("#818CF8"),
                directionsBtnBg = Color.parseColor("#14172C"),
                directionsBtnBorder = Color.parseColor("#818CF8"),
                directionsBtnText = Color.parseColor("#C7CBF0"),
                muteActiveBg = Color.parseColor("#261910"),
                muteActiveBorder = Color.parseColor("#FF8C00"),
                muteActiveText = Color.parseColor("#FDE68A"),
                muteDisabledBg = Color.parseColor("#191C33"),
                muteDisabledBorder = Color.parseColor("#282C4A"),
                muteDisabledText = Color.parseColor("#8A90BD"),
                closeBtnBg = Color.parseColor("#3B0A14"),
                closeBtnBorder = Color.parseColor("#F43F5E"),
                closeBtnText = Color.parseColor("#FCA5A5"),
                minBtnBg = Color.parseColor("#191C33"),
                minBtnBorder = Color.parseColor("#FF8C00"),
                minBtnText = Color.parseColor("#F3F4F8"),
                bubbleBg = Color.parseColor("#F5101222"),
                bubbleBorder = Color.parseColor("#FF8C00"),
                bubbleBadgeText = Color.parseColor("#FDE68A"),
                bubbleCloseBg = Color.parseColor("#E11D48"),
                bubbleCloseBorder = Color.parseColor("#FF8C00"),
                bubbleCloseText = Color.parseColor("#FFFFFF"),
                radarBg = Color.parseColor("#07070D"),
                radarGuideStroke = Color.argb(51, 99, 102, 241),
                radarCrosshairStroke = Color.argb(36, 99, 102, 241),
                radarBoundaryStroke = Color.parseColor("#6366F1"),
                radarRadiusText = Color.parseColor("#818CF8"),
                radarCenterFill = Color.argb(71, 99, 102, 241),
                radarCenterStroke = Color.parseColor("#818CF8"),
                radarTargetTitle = Color.parseColor("#C7CBF0"),
                radarNorthColor = Color.parseColor("#EF4444"),
                radarEnterTrail = Color.parseColor("#FF8C00"),
                radarExitTrail = Color.parseColor("#38BDF8"),
                radarPinBg = Color.parseColor("#07070D"),
                radarPinAccent = Color.parseColor("#FF8C00"),
                radarWaveSecondary = Color.parseColor("#FDBA74")
            )
        }
    }

    private fun makeMonolineBackdropDrawable(): Drawable {
        val step = dp(16f).toFloat().coerceAtLeast(16f)
        val dotRadius = dp(1f).toFloat().coerceAtLeast(1.2f)
        val bgColor = Color.parseColor("#080A0F")
        val dotPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.FILL
            color = Color.parseColor("#141923")
        }
        return object : Drawable() {
            override fun draw(canvas: Canvas) {
                canvas.drawColor(bgColor)
                val b = this.bounds
                var y = b.top + step * 0.5f
                while (y < b.bottom) {
                    var x = b.left + step * 0.5f
                    while (x < b.right) {
                        canvas.drawCircle(x, y, dotRadius, dotPaint)
                        x += step
                    }
                    y += step
                }
            }
            override fun setAlpha(alpha: Int) {
                dotPaint.alpha = alpha
            }
            override fun setColorFilter(colorFilter: ColorFilter?) {
                dotPaint.colorFilter = colorFilter
            }
            @Suppress("OVERRIDE_DEPRECATION")
            override fun getOpacity(): Int = PixelFormat.OPAQUE
        }
    }

    private fun makeMonolinePinDrawable(): Drawable {
        val strokePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeCap = Paint.Cap.ROUND
            strokeJoin = Paint.Join.ROUND
            color = Color.parseColor("#F1F5F9")
        }
        val path = Path()
        return object : Drawable() {
            override fun draw(canvas: Canvas) {
                val b = this.bounds
                val side = minOf(b.width(), b.height()).toFloat()
                if (side <= 0f) return
                val s = side / 1024f
                canvas.save()
                canvas.translate(b.left + (b.width() - side) * 0.5f, b.top + (b.height() - side) * 0.5f)
                strokePaint.strokeWidth = 68f * s
                path.reset()
                path.moveTo(512f * s, 95f * s)
                path.cubicTo(680f * s, 95f * s, 816f * s, 228f * s, 816f * s, 393.2f * s)
                path.cubicTo(816f * s, 562f * s, 668f * s, 762f * s, 512f * s, 932f * s)
                path.cubicTo(356f * s, 762f * s, 208f * s, 562f * s, 208f * s, 393.2f * s)
                path.cubicTo(208f * s, 228f * s, 344f * s, 95f * s, 512f * s, 95f * s)
                path.close()
                canvas.drawPath(path, strokePaint)
                canvas.drawLine(512f * s, 240f * s, 512f * s, 393.2f * s, strokePaint)
                canvas.drawLine(512f * s, 393.2f * s, 622f * s, 456f * s, strokePaint)
                canvas.restore()
            }
            override fun setAlpha(alpha: Int) {
                strokePaint.alpha = alpha
            }
            override fun setColorFilter(colorFilter: ColorFilter?) {
                strokePaint.colorFilter = colorFilter
            }
            @Suppress("OVERRIDE_DEPRECATION")
            override fun getOpacity(): Int = PixelFormat.TRANSLUCENT
        }
    }

    private fun makeRoundedDrawable(bgColor: Int, borderColor: Int, strokeDp: Float, radiusDp: Float): GradientDrawable {
        val gd = GradientDrawable()
        gd.shape = GradientDrawable.RECTANGLE
        gd.setColor(bgColor)
        gd.cornerRadius = dp(radiusDp).toFloat()
        if (strokeDp > 0f) {
            gd.setStroke(dp(strokeDp), borderColor)
        }
        return gd
    }

    private fun makeOvalDrawable(bgColor: Int, borderColor: Int, strokeDp: Float): GradientDrawable {
        val gd = GradientDrawable()
        gd.shape = GradientDrawable.OVAL
        gd.setColor(bgColor)
        if (strokeDp > 0f) {
            gd.setStroke(dp(strokeDp), borderColor)
        }
        return gd
    }

    private fun formatDistanceLabel(distanceMeters: Int, sub10m: Boolean): String {
        val safeDist = distanceMeters.coerceAtLeast(0)
        val distText = if (isPersian) toPersianDigits(safeDist.toString()) else safeDist.toString()
        return if (isPersian) "\$distText متر" else "\$distText m"
    }

    private fun formatStyledDistanceLabel(distanceMeters: Int, sub10m: Boolean, palette: ThemePalette? = currentPalette): CharSequence {
        val safeDist = distanceMeters.coerceAtLeast(0)
        val distText = if (isPersian) toPersianDigits(safeDist.toString()) else safeDist.toString()
        val unitText = if (isPersian) " متر" else " m"
        val fullText = "\$distText\$unitText"
        val valColor = palette?.distValueColor ?: Color.parseColor("#FEF08A")
        val unitColor = palette?.distUnitColor ?: Color.parseColor("#6EE7B7")
        val ss = SpannableString(fullText)
        ss.setSpan(RelativeSizeSpan(1.32f), 0, distText.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        ss.setSpan(ForegroundColorSpan(valColor), 0, distText.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        ss.setSpan(ForegroundColorSpan(unitColor), distText.length, fullText.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        return ss
    }

    private fun formatRadiusLabel(radiusMeters: Int): String {
        val safeRad = radiusMeters.coerceAtLeast(10)
        val radText = if (isPersian) toPersianDigits(safeRad.toString()) else safeRad.toString()
        return if (isPersian) "شعاع حصار: \$radText متر" else "Geofence Radius: \$radText m"
    }

    private fun bindFromIntent(data: Intent?) {
        if (data == null) {
            finish()
            return
        }
        notificationId = data.getIntExtra(LocalNotificationManager.NOTIFICATION_INTENT_KEY, Int.MIN_VALUE)
        activeNotificationId = notificationId
        sourceJson = data.getStringExtra(LocalNotificationManager.NOTIFICATION_OBJ_INTENT_KEY)

        val storage = NotificationStorage(this)
        if (sourceJson != null) {
            try {
                requestJson = JSObject(sourceJson)
            } catch (e: Exception) {
            }
        }
        if (requestJson == null && notificationId != Int.MIN_VALUE) {
            requestJson = storage.getSavedNotificationAsJSObject(notificationId.toString())
            if (sourceJson == null && requestJson != null) {
                sourceJson = requestJson.toString()
            }
        }

        val extraObj = requestJson?.optJSONObject("extra")
        val themeName = resolveActiveThemeName(extraObj?.optString("theme", "dark-gold"))
        val lang = extraObj?.optString("language", "fa")?.takeIf { it.isNotEmpty() } ?: "fa"
        isPersian = lang != "en"
        isGeofencePopup = extraObj?.optBoolean("geofence", false) == true
        isSub10mArrival = extraObj?.optBoolean("sub10m", false) == true
        selectedGeofenceSnoozeMinutes = 5
        selectedTimedSnoozeMinutes = 5
        geofenceItemId = extraObj?.optString("geofenceItemId", "") ?: ""
        reminderId = extraObj?.optString("reminderId", "") ?: ""
        val initialDistance = extraObj?.optInt("distance", 0) ?: 0
        val radiusMeters = extraObj?.optInt("radius", 200) ?: 200
        targetLatitude = extraObj?.optDouble("latitude", Double.NaN) ?: Double.NaN
        targetLongitude = extraObj?.optDouble("longitude", Double.NaN) ?: Double.NaN

        val rawTitle = requestJson?.getString("title") ?: (if (isPersian) "یادآور" else "Reminder")
        val cleanTitleBase = rawTitle
            .replaceFirst("🔔 یادآور: ", "")
            .replaceFirst("یادآور: ", "")
            .replaceFirst("🔔 ", "")
            .replaceFirst("📍 اعلام حصار مکانی: ", "")
            .replaceFirst("📍 رادار حصار مکانی: ", "")
            .replaceFirst("🎯 مقصد ثبت‌شده: ", "")
            .replaceFirst("📍 مکان: ", "")
            .replaceFirst("🎯 مقصد: ", "")
            .replaceFirst("🎯 ", "")
            .replaceFirst("📍 ", "")
            .substringBefore("  |  ")
            .trim()
        val cleanTitle = if (isGeofencePopup) {
            cleanTitleBase
                .substringBefore("  •  ")
                .substringBefore(" • ")
                .trim()
        } else {
            cleanTitleBase
        }
        cleanLocationTitle = cleanTitle

        // If launched via Status Bar Notification "✎ ویرایش" ("Edit") action button,
        // ensure a minimal transition view is attached so onCreate never finishes before layout,
        // dismiss keyguard if locked, stop sonar audio, open the app, and navigate to Geofence Radius section.
        if (data.getBooleanExtra("yaad_direct_geofence_edit", false)) {
            ensureTransitionBackdropView()
            performEditAction(isDirectTrampoline = true)
            return
        }

        // If launched via Status Bar Notification "🧭 مسیریابی" ("Directions") action button,
        // ensure a minimal transition view is attached, dismiss keyguard if locked, stop sonar audio, and launch Google Maps.
        if (data.getBooleanExtra("yaad_direct_geofence_directions", false)) {
            ensureTransitionBackdropView()
            performDirectionsAction(isDirectTrampoline = true)
            return
        }

        // If a phone call is currently ringing or off-hook at the moment this full-screen popup is launched,
        // immediately suspend the popup and yield to Android's native phone call UI, then restore after the call ends!
        if (isPhoneCallActiveOrRinging(this)) {
            suspendAndYieldForIncomingCall()
            return
        }

        val bodyText = requestJson?.getString("body") ?: ""

        val palette = resolvePalette(themeName)
        currentPalette = palette
        val fromScreenOff = data.getBooleanExtra("yaad_launched_from_screen_off", false) ||
            !isScreenCurrentlyInteractive(this)
        val keepAwakeDurationMs = if (fromScreenOff) {
            if (isGeofencePopup) SCREEN_OFF_KEEP_AWAKE_MS else TIMED_SCREEN_OFF_KEEP_AWAKE_MS
        } else {
            data.getLongExtra("yaad_keep_screen_on_duration_ms", SCREEN_ON_KEEP_AWAKE_MS)
                .coerceAtLeast(SCREEN_ON_KEEP_AWAKE_MS)
        }

        val forceExpand = data.getBooleanExtra("yaad_force_expand_popup", false)
        if (forceExpand) {
            isMinimizedToFloatingBubble = false
            isMinimizedBubbleState = false
            isOverlayHiddenForForegroundApp = false
            hideFloatingOverlayBubble(this)
            if (isGeofencePopup) {
                try {
                    YaadGeofenceService.setGeofenceItemMinimizedState(this, geofenceItemId, false, notifyWebView = true)
                } catch (e: Exception) {
                }
            }
        } else if (
            data.getBooleanExtra("yaad_keep_minimized_bubble", false) ||
            (isGeofencePopup && YaadGeofenceService.isGeofenceItemMinimized(this, geofenceItemId))
        ) {
            isMinimizedToFloatingBubble = true
            isMinimizedBubbleState = true
        }

        if (isMinimizedToFloatingBubble && !forceExpand) {
            val minPalette = resolvePalette(themeName)
            currentPalette = minPalette
            if (attachFloatingOverlayAndCloseActivity(minPalette, initialDistance, promptOverlayIfMissing = false)) {
                return
            }
            enterFloatingWindowMode()
            buildFloatingBubbleUI(minPalette, initialDistance)
            hasContentViewSet = true
            return
        }

        restoreFullScreenWindowMode()

        if (isGeofencePopup) {
            countDownTimer?.cancel()
            if (data.getBooleanExtra("yaad_wake_screen_once", true)) {
                applyScreenKeepAwake(keepAwakeDurationMs, wakeScreenNow = true, fromScreenOff = fromScreenOff)
                data.removeExtra("yaad_wake_screen_once")
            }
            val isVisualOnlyBanner = (extraObj?.optBoolean("visualOnlyBanner", false) == true) ||
                (extraObj?.optBoolean("visualOnly", false) == true)
            val visualBannerText = extraObj?.optString("visualBannerText", "")?.takeIf { it.isNotEmpty() }
                ?: (extraObj?.optString("visualBannerMessage", "") ?: "")
            val multiItemsArr = extraObj?.optJSONArray("multiCards") ?: try {
                val multiItemsJsonStr = extraObj?.optString("multiItemsJson", "[]") ?: "[]"
                org.json.JSONArray(multiItemsJsonStr)
            } catch (e: Exception) {
                org.json.JSONArray()
            }
            if (multiItemsArr.length() >= 2) {
                buildMultiCardGeofenceUI(palette, multiItemsArr)
            } else {
                buildFullScreenGeofenceUI(
                    palette,
                    cleanTitle,
                    if (isVisualOnlyBanner && visualBannerText.isNotEmpty()) visualBannerText else bodyText,
                    initialDistance,
                    radiusMeters
                )
            }
            // IMPORTANT: Do NOT start any auto-close CountDownTimer!
            // Full-screen geofence page MUST stay open until explicit user reaction (Stop, Directions, or Edit).
        } else {
            if (data.getBooleanExtra("yaad_wake_screen_once", true)) {
                applyScreenKeepAwake(keepAwakeDurationMs, wakeScreenNow = true, fromScreenOff = false)
                data.removeExtra("yaad_wake_screen_once")
            }
            // Merge into activeBundledTimedReminders so simultaneous or near-simultaneous reminders
            // are grouped into a single Full-Screen UI instead of stacking multiple activities on top of each other
            try {
                if (notificationId != Int.MIN_VALUE && requestJson != null) {
                    val remId = extraObj?.optString("reminderId", "") ?: ""
                    // Remove any older entry with the same reminderId
                    if (remId.isNotEmpty()) {
                        val toRemove = ArrayList<Int>()
                        for ((kId, kJson) in activeBundledTimedReminders) {
                            val kRemId = kJson.optJSONObject("extra")?.optString("reminderId", "") ?: ""
                            if (kRemId == remId && kId != notificationId) {
                                toRemove.add(kId)
                            }
                        }
                        for (rKey in toRemove) {
                            activeBundledTimedReminders.remove(rKey)
                        }
                    }
                    activeBundledTimedReminders[notificationId] = requestJson!!
                }
                val bundledArr = extraObj?.optJSONArray("bundledReminders")
                if (bundledArr != null) {
                    for (i in 0 until bundledArr.length()) {
                        val bObj = bundledArr.optJSONObject(i) ?: continue
                        val bNotifId = bObj.optInt("notificationId", Int.MIN_VALUE)
                        if (bNotifId == Int.MIN_VALUE) continue
                        val bSourceStr = bObj.optString("sourceJson", "")
                        val bJson = if (bSourceStr.isNotEmpty()) {
                            try { JSObject(bSourceStr) } catch (e: Exception) { null }
                        } else {
                            storage.getSavedNotificationAsJSObject(bNotifId.toString())
                        }
                        if (bJson != null) {
                            activeBundledTimedReminders[bNotifId] = bJson
                        }
                    }
                }
            } catch (e: Exception) {
            }

            if (activeBundledTimedReminders.size >= 2) {
                buildBundledTimedRemindersUI(palette)
            } else {
                buildMinimalCardUI(palette, cleanTitle, bodyText, initialDistance)
            }
            val resumeRemainingMs = data.getLongExtra("yaad_resume_remaining_ms", 60_000L).coerceIn(5_000L, 60_000L)
            val resumeAudioMuted = data.getBooleanExtra("yaad_resume_audio_muted", false)
            if (resumeAudioMuted) {
                muteReminderAudioOnly()
            } else {
                val chIdStr = requestJson?.optString("channelId", "") ?: ""
                startTimedReminderAudioForPopup(this, extraObj, chIdStr, notificationId)
                LocalNotificationManager.demoteTimedNotificationToShadeIfActive(this, notificationId, sourceJson)
                startOneMinuteCountdown(resumeRemainingMs)
            }
        }
    }

    /**
     * Keeps the screen bright and awake for:
     * - 1 minute (60_000 ms) when the out-of-app alert occurs while the screen is ON (in Android launcher, other apps, or lockscreen),
     * - 21 minutes (21 * 60_000 ms) when the out-of-app alert occurs while the screen is OFF (or when screen is turned off),
     * and releases immediately upon any user reaction!
     */
    private fun applyScreenKeepAwake(durationMs: Long, wakeScreenNow: Boolean, fromScreenOff: Boolean = false) {
        val now = System.currentTimeMillis()
        lastKeepAwakeAppliedAtMs = now
        if (fromScreenOff || durationMs >= SCREEN_OFF_KEEP_AWAKE_MS) {
            launchedFromScreenOffMode = true
        }
        val effectiveDurationMs = if (launchedFromScreenOffMode) {
            SCREEN_OFF_KEEP_AWAKE_MS
        } else {
            durationMs.coerceIn(SCREEN_ON_KEEP_AWAKE_MS, SCREEN_OFF_KEEP_AWAKE_MS)
        }
        screenKeepAwakeDeadlineMs = kotlin.math.max(screenKeepAwakeDeadlineMs, now + effectiveDurationMs)
        val remainingMs = (screenKeepAwakeDeadlineMs - now).coerceAtLeast(1_000L)

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
                setShowWhenLocked(true)
                setTurnScreenOn(wakeScreenNow)
            }
            @Suppress("DEPRECATION")
            var winFlags = WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or
                WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON or
                WindowManager.LayoutParams.FLAG_DIM_BEHIND
            if (wakeScreenNow) {
                @Suppress("DEPRECATION")
                winFlags = winFlags or WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
            }
            window.addFlags(winFlags)
        } catch (e: Exception) {
        }

        if (wakeScreenNow) {
            acquireScreenWakeLockForDuration(remainingMs)
        }
        uiHandler.removeCallbacks(releaseScreenKeepAwakeRunnable)
        uiHandler.postDelayed(releaseScreenKeepAwakeRunnable, remainingMs)
    }

    private fun acquireScreenWakeLockForDuration(durationMs: Long) {
        try {
            val pm = getSystemService(Context.POWER_SERVICE) as? android.os.PowerManager ?: return
            screenWakeLock?.let { existing ->
                if (existing.isHeld) {
                    try {
                        existing.release()
                    } catch (e: Exception) {
                    }
                }
            }
            @Suppress("DEPRECATION")
            val wl = pm.newWakeLock(
                android.os.PowerManager.SCREEN_BRIGHT_WAKE_LOCK or
                    android.os.PowerManager.ACQUIRE_CAUSES_WAKEUP or
                    android.os.PowerManager.ON_AFTER_RELEASE,
                "yaad:geofenceLockScreenWakeLock"
            )
            wl.setReferenceCounted(false)
            wl.acquire(durationMs.coerceIn(1_000L, SCREEN_OFF_KEEP_AWAKE_MS))
            screenWakeLock = wl
        } catch (e: Exception) {
        }
    }

    private fun expireScreenKeepAwakeWindowOnly() {
        screenKeepAwakeDeadlineMs = 0L
        releaseScreenWakeLock()
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
                setTurnScreenOn(false)
            }
            @Suppress("DEPRECATION")
            window.clearFlags(
                WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON or
                    WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
            )
        } catch (e: Exception) {
        }
    }

    private fun releaseScreenWakeLock() {
        uiHandler.removeCallbacks(releaseScreenKeepAwakeRunnable)
        try {
            screenWakeLock?.let { wl ->
                if (wl.isHeld) wl.release()
            }
        } catch (e: Exception) {
        }
        screenWakeLock = null
    }

    private fun stopPulseAnimators() {
        try {
            sonarRingAnimator?.cancel()
            sonarRingAnimator = null
            sonarOuterRingAnimator?.cancel()
            sonarOuterRingAnimator = null
            gpsPinPulseAnimator?.cancel()
            gpsPinPulseAnimator = null
            radarPulseAnimator?.cancel()
            radarPulseAnimator = null
        } catch (e: Exception) {
        }
    }

    private fun applyAdaptivePulseDuration(distanceMeters: Int, radiusMeters: Int, mode: String = "enter") {
        try {
            val intervalMs = YaadGeofenceService.computeSonarIntervalMs(distanceMeters, radiusMeters, mode).coerceAtLeast(200L)
            val animDur = if (intervalMs <= 200L) 220L else 1350L
            sonarOuterRingAnimator?.duration = intervalMs
            sonarRingAnimator?.duration = intervalMs
            gpsPinPulseAnimator?.duration = intervalMs
            if (radarPulseAnimator?.duration != animDur) {
                radarPulseAnimator?.duration = animDur
            }
        } catch (e: Exception) {
        }
    }

    /**
     * Multi-Card Compact Stack UI for 2+ Simultaneous Geofence Alerts on Lockscreen:
     * Ultra-concise: displays ONLY Location Name, Short Status Phrase, Distance, and 4 concise buttons (Mute, Stop, Directions, Edit).
     */
    private fun buildMultiCardGeofenceUI(palette: ThemePalette, itemsArr: org.json.JSONArray) {
        stopPulseAnimators()
        geofenceSubtitleTextView = null
        livePolarRadarView = null
        multiCardDistanceTextViews.clear()
        multiCardSubtitleTextViews.clear()
        isCurrentlyMultiCardUi = true

        val root = FrameLayout(this)
        root.layoutParams = ViewGroup.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        )
        if (palette.isMonoline) {
            root.background = makeMonolineBackdropDrawable()
        } else {
            root.setBackgroundColor(palette.backdropBg)
        }
        root.setPadding(dp(12f), dp(24f), dp(12f), dp(16f))

        val outerContainer = LinearLayout(this)
        outerContainer.orientation = LinearLayout.VERTICAL
        outerContainer.layoutDirection = if (isPersian) View.LAYOUT_DIRECTION_RTL else View.LAYOUT_DIRECTION_LTR
        outerContainer.background = makeRoundedDrawable(palette.cardBg, palette.cardBorder, 2.2f, 24f)
        outerContainer.setPadding(dp(14f), dp(12f), dp(14f), dp(14f))
        outerContainer.layoutParams = FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        )

        val multiCountStr = if (isPersian) toPersianDigits(itemsArr.length().toString()) else itemsArr.length().toString()
        val multiCenterTitle = if (palette.isMonoline) {
            if (isPersian) "\$multiCountStr یادآور مکانی فعال" else "\$multiCountStr Active Geofences"
        } else {
            if (isPersian) "📍 \$multiCountStr یادآور مکانی فعال" else "📍 \$multiCountStr Active Geofences"
        }
        val multiControlBar = buildTopWindowControlBar(
            centerLabel = multiCenterTitle,
            palette = palette,
            onCloseCompletely = {
                for (idx in 0 until itemsArr.length()) {
                    val obj = itemsArr.optJSONObject(idx) ?: continue
                    val idStr = obj.optString("id", "")
                    val nId = obj.optInt("notificationId", notificationId)
                    YaadGeofenceService.acknowledgeGeofenceItemForCycle(this, idStr, nId)
                }
                YaadGeofenceService.acknowledgeGeofenceItemForCycle(this, geofenceItemId, notificationId)
                releaseScreenWakeLock()
                finish()
                overridePendingTransition(0, 0)
            },
            onMinimizeTemporarily = {
                performMinimizeGeofencePopupAction()
            }
        )
        outerContainer.addView(multiControlBar)

        val scrollView = android.widget.ScrollView(this)
        scrollView.layoutParams = LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            0,
            1f
        )

        val listLinear = LinearLayout(this)
        listLinear.orientation = LinearLayout.VERTICAL
        listLinear.layoutParams = ViewGroup.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        )

        val muteBtnViews = ArrayList<TextView>()
        fun updateAllMuteLabels() {
            val isMuted = YaadGeofenceService.isGeofenceAudioMuted()
            val label = if (isMuted) {
                if (palette.isMonoline) {
                    if (isPersian) "وصل صدا" else "Unmute"
                } else {
                    if (isPersian) "🔊 وصل صدا" else "🔊 Unmute"
                }
            } else {
                if (palette.isMonoline) {
                    if (isPersian) "قطع صدا" else "Mute"
                } else {
                    if (isPersian) "🔇 قطع صدا" else "🔇 Mute"
                }
            }
            for (tv in muteBtnViews) {
                tv.text = label
                tv.setTextColor(if (isMuted) palette.muteDisabledText else palette.muteActiveText)
                tv.background = makeRoundedDrawable(
                    if (isMuted) palette.muteDisabledBg else palette.muteActiveBg,
                    if (isMuted) palette.muteDisabledBorder else palette.muteActiveBorder,
                    1.2f,
                    14f
                )
            }
        }

        for (i in 0 until itemsArr.length()) {
            val itemObj = itemsArr.optJSONObject(i) ?: continue
            val itemId = itemObj.optString("id", "")
            val itemNotifId = itemObj.optInt("notificationId", notificationId)
            val itemTitle = itemObj.optString("title", cleanLocationTitle)
            val itemBody = itemObj.optString("subtitle", itemObj.optString("body", ""))
            val itemDist = itemObj.optInt("distance", 0)
            val itemRadius = itemObj.optInt("radius", 200)
            val itemLat = itemObj.optDouble("latitude", targetLatitude)
            val itemLon = itemObj.optDouble("longitude", targetLongitude)
            val isTopPriority = (i == 0)

            val card = LinearLayout(this)
            card.orientation = LinearLayout.VERTICAL
            card.setPadding(dp(14f), dp(12f), dp(14f), dp(12f))
            card.background = makeRoundedDrawable(
                if (isTopPriority) palette.subCardTopBg else palette.subCardBg,
                if (isTopPriority) palette.cardBorder else palette.subCardBorder,
                if (isTopPriority) 2.0f else 1.2f,
                18f
            )
            val cardLp = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
            cardLp.bottomMargin = dp(10f)
            card.layoutParams = cardLp

            // 1. Location Name + Distance & Radius Row
            val headerRow = LinearLayout(this)
            headerRow.orientation = LinearLayout.HORIZONTAL
            headerRow.gravity = Gravity.CENTER_VERTICAL
            headerRow.layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )

            val titleRow = TextView(this)
            titleRow.text = itemTitle
            titleRow.setTextColor(palette.titleColor)
            titleRow.setTextSize(TypedValue.COMPLEX_UNIT_SP, 24f)
            titleRow.typeface = Typeface.create("sans-serif-black", Typeface.BOLD)
            titleRow.maxLines = 2
            titleRow.ellipsize = TextUtils.TruncateAt.END
            titleRow.setPadding(0, 0, dp(8f), 0)
            titleRow.layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
            headerRow.addView(titleRow)

            val distTv = TextView(this)
            distTv.text = formatStyledDistanceLabel(itemDist, false, palette)
            distTv.setTextColor(palette.distValueColor)
            distTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
            distTv.typeface = Typeface.create("sans-serif-black", Typeface.BOLD)
            distTv.setPadding(dp(12f), dp(6f), dp(12f), dp(6f))
            distTv.background = makeRoundedDrawable(
                palette.distBoxBg,
                palette.distBoxBorder,
                1.5f,
                12f
            )
            if (isTopPriority) {
                distanceBadgeTextView = distTv
            }
            if (itemId.isNotEmpty()) {
                multiCardDistanceTextViews[itemId] = distTv
            }
            headerRow.addView(distTv)
            card.addView(headerRow)

            // Radius Badge
            val radiusRowTv = TextView(this)
            radiusRowTv.text = formatRadiusLabel(itemRadius)
            radiusRowTv.setTextColor(palette.statusSubtleColor)
            radiusRowTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            radiusRowTv.setTypeface(Typeface.DEFAULT_BOLD)
            val radiusLp = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
            radiusLp.topMargin = dp(4f)
            radiusRowTv.layoutParams = radiusLp
            card.addView(radiusRowTv)

            // 2. Concise Status Phrase
            val cleanCardBody = itemBody.replace("\\n", " ").trim()
            val statusTv = TextView(this)
            statusTv.text = cleanCardBody
            statusTv.setTextColor(palette.bodyColor)
            statusTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
            statusTv.setTypeface(Typeface.DEFAULT_BOLD)
            statusTv.maxLines = 2
            statusTv.ellipsize = TextUtils.TruncateAt.END
            statusTv.visibility = if (cleanCardBody.isNotEmpty()) View.VISIBLE else View.GONE
            val statusLp = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
            statusLp.topMargin = dp(4f)
            statusTv.layoutParams = statusLp
            if (itemId.isNotEmpty()) {
                multiCardSubtitleTextViews[itemId] = statusTv
            }
            card.addView(statusTv)

            // Prominent Pass-Through Snooze Button ("الان نه (Snooze)") with +/- 5m step controls
            var cardSnoozeMinutes = 5
            val snoozeRow = LinearLayout(this)
            snoozeRow.orientation = LinearLayout.HORIZONTAL
            snoozeRow.layoutDirection = View.LAYOUT_DIRECTION_LTR
            snoozeRow.gravity = Gravity.CENTER_VERTICAL
            val snoozeRowLp = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
            snoozeRowLp.topMargin = dp(8f)
            snoozeRow.layoutParams = snoozeRowLp

            lateinit var passThroughSnoozeBtn: TextView
            lateinit var snoozeMinusBtn: TextView
            lateinit var snoozePlusBtn: TextView

            fun updateCardSnoozeUI() {
                passThroughSnoozeBtn.text = formatGeofenceSnoozeLabel(cardSnoozeMinutes)
                snoozeMinusBtn.isEnabled = cardSnoozeMinutes > 5
                snoozeMinusBtn.alpha = if (cardSnoozeMinutes <= 5) 0.4f else 1f
                snoozePlusBtn.isEnabled = cardSnoozeMinutes < 120
                snoozePlusBtn.alpha = if (cardSnoozeMinutes >= 120) 0.4f else 1f
            }

            snoozeMinusBtn = buildActionButton(
                text = "−",
                bgColor = palette.secondaryBtnBg,
                borderColor = palette.secondaryBtnBorder,
                textColor = palette.secondaryBtnText,
                strokeDp = 1.2f
            ) {
                if (cardSnoozeMinutes > 5) {
                    cardSnoozeMinutes = (cardSnoozeMinutes - 5).coerceAtLeast(5)
                    updateCardSnoozeUI()
                }
            }
            snoozeMinusBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17f)
            snoozeMinusBtn.setPadding(0, dp(9f), 0, dp(9f))
            val minusCardLp = LinearLayout.LayoutParams(dp(40f), ViewGroup.LayoutParams.WRAP_CONTENT)
            minusCardLp.setMargins(0, 0, dp(5f), 0)
            snoozeMinusBtn.layoutParams = minusCardLp

            passThroughSnoozeBtn = buildActionButton(
                text = formatGeofenceSnoozeLabel(cardSnoozeMinutes),
                bgColor = palette.secondaryBtnBg,
                borderColor = palette.snoozeBtnBorder,
                textColor = palette.secondaryBtnText,
                strokeDp = 2.0f
            ) {
                YaadGeofenceService.setGeofenceItemMinimizedState(this, itemId, false, notifyWebView = true)
                YaadGeofenceService.snoozeGeofenceItemForPassingThrough(this, itemId, cardSnoozeMinutes * 60_000L, itemNotifId)
                if (itemsArr.length() <= 1) {
                    releaseScreenWakeLock()
                    finish()
                    overridePendingTransition(0, 0)
                }
            }
            passThroughSnoozeBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13.5f)
            passThroughSnoozeBtn.setPadding(dp(8f), dp(10f), dp(8f), dp(10f))
            passThroughSnoozeBtn.layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)

            snoozePlusBtn = buildActionButton(
                text = "+",
                bgColor = palette.secondaryBtnBg,
                borderColor = palette.secondaryBtnBorder,
                textColor = palette.secondaryBtnText,
                strokeDp = 1.2f
            ) {
                if (cardSnoozeMinutes < 120) {
                    cardSnoozeMinutes = (cardSnoozeMinutes + 5).coerceAtMost(120)
                    updateCardSnoozeUI()
                }
            }
            snoozePlusBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17f)
            snoozePlusBtn.setPadding(0, dp(9f), 0, dp(9f))
            val plusCardLp = LinearLayout.LayoutParams(dp(40f), ViewGroup.LayoutParams.WRAP_CONTENT)
            plusCardLp.setMargins(dp(5f), 0, 0, 0)
            snoozePlusBtn.layoutParams = plusCardLp

            updateCardSnoozeUI()
            snoozeRow.addView(snoozeMinusBtn)
            snoozeRow.addView(passThroughSnoozeBtn)
            snoozeRow.addView(snoozePlusBtn)
            card.addView(snoozeRow)

            // 3. 4 Concise Buttons (قطع صدا, توقف, مسیریابی, ویرایش)
            val btnRow = LinearLayout(this)
            btnRow.orientation = LinearLayout.HORIZONTAL
            btnRow.gravity = Gravity.CENTER
            val btnRowLp = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
            btnRowLp.topMargin = dp(6f)
            btnRow.layoutParams = btnRowLp

            val muteBtn = buildActionButton(
                text = if (palette.isMonoline) (if (isPersian) "قطع صدا" else "Mute") else (if (isPersian) "🔇 قطع صدا" else "🔇 Mute"),
                bgColor = palette.muteActiveBg,
                borderColor = palette.muteActiveBorder,
                textColor = palette.muteActiveText,
                strokeDp = 1.2f
            ) {
                YaadGeofenceService.toggleGeofenceAudioMute(this)
                updateAllMuteLabels()
            }
            muteBtnViews.add(muteBtn)

            val stopBtn = buildActionButton(
                text = if (palette.isMonoline) (if (isPersian) "توقف" else "Stop") else (if (isPersian) "⏹ توقف" else "⏹ Stop"),
                bgColor = palette.doneBtnBg,
                borderColor = Color.TRANSPARENT,
                textColor = palette.doneBtnText,
                strokeDp = 0f
            ) {
                YaadGeofenceService.stopGeofenceOperationForItem(this, itemId, itemNotifId)
                if (itemsArr.length() <= 1) {
                    releaseScreenWakeLock()
                    finish()
                    overridePendingTransition(0, 0)
                }
            }

            val dirBtn = buildActionButton(
                text = if (palette.isMonoline) (if (isPersian) "مسیریابی" else "Directions") else (if (isPersian) "🧭 مسیریابی" else "🧭 Directions"),
                bgColor = palette.directionsBtnBg,
                borderColor = palette.directionsBtnBorder,
                textColor = palette.directionsBtnText,
                strokeDp = 1.2f
            ) {
                YaadGeofenceService.pauseGeofenceItemTemporarily(this, itemId, 30 * 60_000L, itemNotifId)
                YaadGeofenceService.launchGoogleMapsDirections(this, itemLat, itemLon, itemTitle)
                releaseScreenWakeLock()
                finish()
                overridePendingTransition(0, 0)
            }

            val edBtn = buildActionButton(
                text = if (palette.isMonoline) (if (isPersian) "ویرایش" else "Edit") else (if (isPersian) "✎ ویرایش" else "✎ Edit"),
                bgColor = palette.editBtnBg,
                borderColor = palette.editBtnBorder,
                textColor = palette.editBtnText,
                strokeDp = 1.2f
            ) {
                geofenceItemId = itemId
                notificationId = itemNotifId
                try {
                    val prevExtra = requestJson?.optJSONObject("extra")
                    val itemReq = JSObject()
                    itemReq.put("id", itemNotifId)
                    itemReq.put("title", itemTitle)
                    val newExtra = JSObject()
                    newExtra.put("geofence", true)
                    newExtra.put("geofenceItemId", itemId)
                    newExtra.put("theme", resolveActiveThemeName(prevExtra?.optString("theme", "dark-gold")))
                    newExtra.put("language", prevExtra?.optString("language", "fa") ?: "fa")
                    itemReq.put("extra", newExtra)
                    requestJson = itemReq
                    sourceJson = itemReq.toString()
                } catch (e: Exception) {
                }
                performEditAction(isDirectTrampoline = false)
            }

            val m = dp(2.5f)
            (muteBtn.layoutParams as LinearLayout.LayoutParams).setMargins(m, 0, m, 0)
            (stopBtn.layoutParams as LinearLayout.LayoutParams).setMargins(m, 0, m, 0)
            (dirBtn.layoutParams as LinearLayout.LayoutParams).setMargins(m, 0, m, 0)
            (edBtn.layoutParams as LinearLayout.LayoutParams).setMargins(m, 0, m, 0)

            btnRow.addView(muteBtn)
            btnRow.addView(stopBtn)
            btnRow.addView(dirBtn)
            btnRow.addView(edBtn)
            card.addView(btnRow)

            listLinear.addView(card)
        }

        updateAllMuteLabels()
        scrollView.addView(listLinear)
        outerContainer.addView(scrollView)
        root.addView(outerContainer)
        setContentView(root)
    }

    /**
     * Dedicated Full-Screen Geofence Alert for Screen-Off / Lock-Screen state (Ultra-Concise Form):
     * Displays ONLY:
     * 1. Location Name + Short Status Phrase
     * 2. Pulsing App Logo + Live Distance
     * 3. 4 Concise Buttons ("قطع صدا", "توقف", "مسیریابی", "ویرایش")
     */
    private fun buildFullScreenGeofenceUI(
        palette: ThemePalette,
        titleStr: String,
        bodyStr: String,
        initialDistance: Int,
        radiusMeters: Int
    ) {
        stopPulseAnimators()
        geofenceSubtitleTextView = null
        multiCardDistanceTextViews.clear()
        multiCardSubtitleTextViews.clear()
        isCurrentlyMultiCardUi = false

        val root = FrameLayout(this)
        root.layoutParams = ViewGroup.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        )
        if (palette.isMonoline) {
            root.background = makeMonolineBackdropDrawable()
        } else {
            root.setBackgroundColor(palette.backdropBg)
        }
        root.setPadding(dp(6f), dp(14f), dp(6f), dp(10f))

        val cardContainer = LinearLayout(this)
        cardContainer.orientation = LinearLayout.VERTICAL
        cardContainer.layoutDirection = if (isPersian) View.LAYOUT_DIRECTION_RTL else View.LAYOUT_DIRECTION_LTR
        cardContainer.background = makeRoundedDrawable(palette.cardBg, palette.cardBorder, 2.2f, 24f)
        cardContainer.elevation = dp(20f).toFloat()
        cardContainer.layoutParams = FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        )

        val content = LinearLayout(this)
        content.orientation = LinearLayout.VERTICAL
        content.gravity = Gravity.CENTER_HORIZONTAL
        content.setPadding(dp(8f), dp(8f), dp(8f), dp(10f))
        content.layoutParams = LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        )

        // Top Window Control Bar: Left = Close Completely (✕), Right = Minimize Temporarily (—)
        val geoBarTitle = if (palette.isMonoline) {
            if (isPersian) "رادار هوشمند یاد" else "YAAD Live Radar"
        } else {
            if (isPersian) "📍 رادار هوشمند یاد" else "📍 YAAD Live Radar"
        }
        val geoControlBar = buildTopWindowControlBar(
            centerLabel = geoBarTitle,
            palette = palette,
            onCloseCompletely = {
                countDownTimer?.cancel()
                stopPulseAnimators()
                releaseScreenWakeLock()
                YaadGeofenceService.setGeofenceItemMinimizedState(this, geofenceItemId, false, notifyWebView = true)
                YaadGeofenceService.acknowledgeGeofenceItemForCycle(
                    this,
                    geofenceItemId,
                    notificationId,
                    notifyWebView = true,
                    acknowledgeAllActive = true
                )
                finish()
                overridePendingTransition(0, 0)
            },
            onMinimizeTemporarily = {
                performMinimizeGeofencePopupAction()
            }
        )
        content.addView(geoControlBar)

        // 1. TOP SECTION: Location Name + Short Status Phrase (Distinct Prominent Typography)
        val topTitleBox = LinearLayout(this)
        topTitleBox.orientation = LinearLayout.VERTICAL
        topTitleBox.gravity = Gravity.CENTER
        topTitleBox.setPadding(dp(12f), dp(10f), dp(12f), dp(10f))
        topTitleBox.background = makeRoundedDrawable(
            palette.subCardTopBg,
            palette.cardBorder,
            1.8f,
            16f
        )
        topTitleBox.layoutParams = LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        )

        val titleTv = TextView(this)
        titleTv.text = titleStr
        titleTv.gravity = Gravity.CENTER
        titleTv.setTextColor(palette.titleColor)
        titleTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 28f)
        titleTv.typeface = Typeface.create("sans-serif-black", Typeface.BOLD)
        titleTv.maxLines = 2
        titleTv.ellipsize = TextUtils.TruncateAt.END
        topTitleBox.addView(titleTv)

        val cleanBody = bodyStr.substringAfter("\\n").trim().ifEmpty { bodyStr.trim() }
        val bodyTv = TextView(this)
        bodyTv.text = cleanBody
        bodyTv.gravity = Gravity.CENTER
        bodyTv.setTextColor(palette.statusSubtleColor)
        bodyTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f)
        bodyTv.setTypeface(Typeface.DEFAULT_BOLD)
        bodyTv.maxLines = 2
        bodyTv.ellipsize = TextUtils.TruncateAt.END
        bodyTv.visibility = if (cleanBody.isNotEmpty()) View.VISIBLE else View.GONE
        val bodyParams = LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        )
        bodyParams.topMargin = dp(3f)
        bodyTv.layoutParams = bodyParams
        geofenceSubtitleTextView = bodyTv
        topTitleBox.addView(bodyTv)
        content.addView(topTitleBox)

        // 2. CENTER SECTION: Expanded Live Polar Trajectory Radar Graph (20px/dp from screen edges) + Compact Distance Box
        val centerArea = LinearLayout(this)
        centerArea.orientation = LinearLayout.VERTICAL
        centerArea.gravity = Gravity.CENTER
        centerArea.clipChildren = false
        centerArea.clipToPadding = false
        centerArea.layoutParams = LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            0,
            1f
        )

        val extraObj = requestJson?.optJSONObject("extra")
        val initialBearing = extraObj?.optDouble("bearingDeg", 300.0)?.toFloat() ?: 300f
        val initialMode = extraObj?.optString("sonarMode", "enter") ?: "enter"
        val isVisualOnlyBanner = (extraObj?.optBoolean("visualOnlyBanner", false) == true) ||
            (extraObj?.optBoolean("visualOnly", false) == true)

        val screenW = resources.displayMetrics.widthPixels
        val maxRadarByH = (resources.displayMetrics.heightPixels * 0.36f).toInt()
        val radarW = minOf(screenW - dp(32f), maxRadarByH).coerceAtLeast(dp(205f))
        val radarH = radarW + dp(16f)
        val radarView = LivePolarRadarView(
            this,
            titleStr,
            radiusMeters,
            initialDistance,
            initialBearing,
            initialMode,
            isVisualOnlyBanner,
            palette
        )
        radarView.layoutParams = LinearLayout.LayoutParams(radarW, radarH)
        livePolarRadarView = radarView

        val initialIntervalMs = YaadGeofenceService.computeSonarIntervalMs(initialDistance, radiusMeters, initialMode)
        val initialAnimDur = if (initialIntervalMs <= 200L) 220L else 1350L
        radarPulseAnimator = ValueAnimator.ofFloat(0f, 1f).apply {
            duration = initialAnimDur
            repeatCount = ValueAnimator.INFINITE
            repeatMode = ValueAnimator.RESTART
            addUpdateListener { anim ->
                radarView.pulseProgress = anim.animatedValue as Float
            }
            start()
        }

        centerArea.addView(radarView)

        // Prominent Distance + Geofence Radius Box
        val distanceCard = LinearLayout(this)
        distanceCard.orientation = LinearLayout.VERTICAL
        distanceCard.gravity = Gravity.CENTER
        distanceCard.setPadding(dp(16f), dp(8f), dp(16f), dp(8f))
        distanceCard.background = makeRoundedDrawable(
            palette.distBoxBg,
            palette.distBoxBorder,
            1.8f,
            16f
        )
        val distanceCardParams = LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        )
        distanceCardParams.topMargin = dp(6f)
        distanceCard.layoutParams = distanceCardParams

        val liveDistTv = TextView(this)
        liveDistTv.text = formatStyledDistanceLabel(initialDistance.coerceAtLeast(0), isSub10mArrival, palette)
        liveDistTv.gravity = Gravity.CENTER
        liveDistTv.setTextColor(palette.distValueColor)
        liveDistTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 24f)
        liveDistTv.typeface = Typeface.create("sans-serif-black", Typeface.BOLD)
        distanceBadgeTextView = liveDistTv
        distanceCard.addView(liveDistTv)

        val radiusTv = TextView(this)
        radiusTv.text = formatRadiusLabel(radiusMeters)
        radiusTv.gravity = Gravity.CENTER
        radiusTv.setTextColor(palette.statusSubtleColor)
        radiusTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.5f)
        radiusTv.setTypeface(Typeface.DEFAULT_BOLD)
        val radiusTvParams = LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        )
        radiusTvParams.topMargin = dp(2f)
        radiusTv.layoutParams = radiusTvParams
        distanceCard.addView(radiusTv)

        centerArea.addView(distanceCard)
        content.addView(centerArea)

        // 3. BOTTOM SECTION: Prominent "الان نه (Snooze)" Button (+/- 5m steps) + 4 Compact Buttons ("قطع صدا", "توقف", "مسیریابی", "ویرایش") in 2x2 grid
        val snoozeRow = LinearLayout(this)
        snoozeRow.orientation = LinearLayout.HORIZONTAL
        snoozeRow.layoutDirection = View.LAYOUT_DIRECTION_LTR
        snoozeRow.gravity = Gravity.CENTER_VERTICAL
        val snoozeRowParams = LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        )
        snoozeRowParams.topMargin = dp(6f)
        snoozeRow.layoutParams = snoozeRowParams

        val btnMargin = dp(3f)

        lateinit var passThroughSnoozeBtn: TextView
        lateinit var snoozeMinusBtn: TextView
        lateinit var snoozePlusBtn: TextView

        fun updateSingleSnoozeUI() {
            passThroughSnoozeBtn.text = formatGeofenceSnoozeLabel(selectedGeofenceSnoozeMinutes)
            snoozeMinusBtn.isEnabled = selectedGeofenceSnoozeMinutes > 5
            snoozeMinusBtn.alpha = if (selectedGeofenceSnoozeMinutes <= 5) 0.4f else 1f
            snoozePlusBtn.isEnabled = selectedGeofenceSnoozeMinutes < 120
            snoozePlusBtn.alpha = if (selectedGeofenceSnoozeMinutes >= 120) 0.4f else 1f
        }

        snoozeMinusBtn = buildActionButton(
            text = "−",
            bgColor = palette.secondaryBtnBg,
            borderColor = palette.secondaryBtnBorder,
            textColor = palette.secondaryBtnText,
            strokeDp = 1.2f
        ) {
            if (selectedGeofenceSnoozeMinutes > 5) {
                selectedGeofenceSnoozeMinutes = (selectedGeofenceSnoozeMinutes - 5).coerceAtLeast(5)
                updateSingleSnoozeUI()
            }
        }
        snoozeMinusBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17f)
        snoozeMinusBtn.setPadding(0, dp(9f), 0, dp(9f))
        val singleMinusLp = LinearLayout.LayoutParams(dp(42f), ViewGroup.LayoutParams.WRAP_CONTENT)
        singleMinusLp.setMargins(btnMargin, 0, dp(4f), 0)
        snoozeMinusBtn.layoutParams = singleMinusLp

        passThroughSnoozeBtn = buildActionButton(
            text = formatGeofenceSnoozeLabel(selectedGeofenceSnoozeMinutes),
            bgColor = palette.secondaryBtnBg,
            borderColor = palette.snoozeBtnBorder,
            textColor = palette.secondaryBtnText,
            strokeDp = 2.0f
        ) {
            performSnoozeGeofenceAction(selectedGeofenceSnoozeMinutes)
        }
        passThroughSnoozeBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13.5f)
        passThroughSnoozeBtn.setPadding(dp(8f), dp(10f), dp(8f), dp(10f))
        passThroughSnoozeBtn.layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)

        snoozePlusBtn = buildActionButton(
            text = "+",
            bgColor = palette.secondaryBtnBg,
            borderColor = palette.secondaryBtnBorder,
            textColor = palette.secondaryBtnText,
            strokeDp = 1.2f
        ) {
            if (selectedGeofenceSnoozeMinutes < 120) {
                selectedGeofenceSnoozeMinutes = (selectedGeofenceSnoozeMinutes + 5).coerceAtMost(120)
                updateSingleSnoozeUI()
            }
        }
        snoozePlusBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17f)
        snoozePlusBtn.setPadding(0, dp(9f), 0, dp(9f))
        val singlePlusLp = LinearLayout.LayoutParams(dp(42f), ViewGroup.LayoutParams.WRAP_CONTENT)
        singlePlusLp.setMargins(dp(4f), 0, btnMargin, 0)
        snoozePlusBtn.layoutParams = singlePlusLp

        updateSingleSnoozeUI()
        snoozeRow.addView(snoozeMinusBtn)
        snoozeRow.addView(passThroughSnoozeBtn)
        snoozeRow.addView(snoozePlusBtn)
        content.addView(snoozeRow)

        val row1 = LinearLayout(this)
        row1.orientation = LinearLayout.HORIZONTAL
        row1.gravity = Gravity.CENTER
        val row1Params = LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        )
        row1Params.topMargin = dp(5f)
        row1.layoutParams = row1Params

        val muteAudioBtn = buildActionButton(
            text = if (palette.isMonoline) (if (isPersian) "قطع صدا" else "Mute") else (if (isPersian) "🔇 قطع صدا" else "🔇 Mute"),
            bgColor = palette.muteActiveBg,
            borderColor = palette.muteActiveBorder,
            textColor = palette.muteActiveText,
            strokeDp = 1.2f
        ) {}
        fun refreshMuteBtnState() {
            val isMuted = YaadGeofenceService.isGeofenceAudioMuted()
            muteAudioBtn.text = if (isMuted) {
                if (palette.isMonoline) (if (isPersian) "وصل صدا" else "Unmute") else (if (isPersian) "🔊 وصل صدا" else "🔊 Unmute")
            } else {
                if (palette.isMonoline) (if (isPersian) "قطع صدا" else "Mute") else (if (isPersian) "🔇 قطع صدا" else "🔇 Mute")
            }
            muteAudioBtn.setTextColor(if (isMuted) palette.muteDisabledText else palette.muteActiveText)
            muteAudioBtn.background = makeRoundedDrawable(
                if (isMuted) palette.muteDisabledBg else palette.muteActiveBg,
                if (isMuted) palette.muteDisabledBorder else palette.muteActiveBorder,
                1.2f,
                14f
            )
        }
        refreshMuteBtnState()
        muteAudioBtn.setOnClickListener {
            YaadGeofenceService.toggleGeofenceAudioMute(this)
            refreshMuteBtnState()
        }
        muteAudioBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f)
        muteAudioBtn.setPadding(dp(6f), dp(8f), dp(6f), dp(8f))

        val gotItBtn = buildActionButton(
            text = if (palette.isMonoline) (if (isPersian) "توقف" else "Stop") else (if (isPersian) "⏹ توقف" else "⏹ Stop"),
            bgColor = palette.doneBtnBg,
            borderColor = Color.TRANSPARENT,
            textColor = palette.doneBtnText,
            strokeDp = 0f
        ) {
            performBackgroundAction("done")
        }
        gotItBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f)
        gotItBtn.setPadding(dp(6f), dp(8f), dp(6f), dp(8f))

        (muteAudioBtn.layoutParams as LinearLayout.LayoutParams).setMargins(btnMargin, 0, btnMargin, 0)
        (gotItBtn.layoutParams as LinearLayout.LayoutParams).setMargins(btnMargin, 0, btnMargin, 0)
        row1.addView(muteAudioBtn)
        row1.addView(gotItBtn)
        content.addView(row1)

        val row2 = LinearLayout(this)
        row2.orientation = LinearLayout.HORIZONTAL
        row2.gravity = Gravity.CENTER
        val row2Params = LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        )
        row2Params.topMargin = dp(5f)
        row2.layoutParams = row2Params

        val directionsBtn = buildActionButton(
            text = if (palette.isMonoline) (if (isPersian) "مسیریابی" else "Directions") else (if (isPersian) "🧭 مسیریابی" else "🧭 Directions"),
            bgColor = palette.directionsBtnBg,
            borderColor = palette.directionsBtnBorder,
            textColor = palette.directionsBtnText,
            strokeDp = 1.2f
        ) {
            performDirectionsAction()
        }
        directionsBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f)
        directionsBtn.setPadding(dp(6f), dp(8f), dp(6f), dp(8f))

        val editBtn = buildActionButton(
            text = if (palette.isMonoline) (if (isPersian) "ویرایش" else "Edit") else (if (isPersian) "✎ ویرایش" else "✎ Edit"),
            bgColor = palette.editBtnBg,
            borderColor = palette.editBtnBorder,
            textColor = palette.editBtnText,
            strokeDp = 1.2f
        ) {
            performEditAction()
        }
        editBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f)
        editBtn.setPadding(dp(6f), dp(8f), dp(6f), dp(8f))

        (directionsBtn.layoutParams as LinearLayout.LayoutParams).setMargins(btnMargin, 0, btnMargin, 0)
        (editBtn.layoutParams as LinearLayout.LayoutParams).setMargins(btnMargin, 0, btnMargin, 0)
        row2.addView(directionsBtn)
        row2.addView(editBtn)
        content.addView(row2)

        cardContainer.addView(content)
        root.addView(cardContainer)
        setContentView(root)
    }

    private var reminderAudioMutedView: TextView? = null
    private var isReminderAudioMuted: Boolean = false

    /**
     * Bundled Multi-Reminder Full-Screen UI for 2+ Simultaneous Timed Reminders:
     * Prevents overlapping full-screen intents and merges all simultaneous due reminders into one grouped card
     * with individual (Done, +15m, Edit) and batch (Done All, Snooze All 15m) controls.
     */
    private fun buildBundledTimedRemindersUI(palette: ThemePalette) {
        stopPulseAnimators()
        isReminderAudioMuted = false

        val items = ArrayList<Pair<Int, JSObject>>()
        for ((kId, kJson) in activeBundledTimedReminders) {
            items.add(Pair(kId, kJson))
        }
        if (items.size <= 1) {
            val singlePair = items.firstOrNull()
            if (singlePair != null) {
                notificationId = singlePair.first
                activeNotificationId = singlePair.first
                requestJson = singlePair.second
                sourceJson = singlePair.second.toString()
            }
            val rawT = requestJson?.getString("title") ?: (if (isPersian) "یادآور" else "Reminder")
            val cleanT = rawT
                .replaceFirst("🔔 یادآور: ", "")
                .replaceFirst("یادآور: ", "")
                .replaceFirst("🔔 ", "")
                .trim()
            val bodyT = requestJson?.getString("body") ?: ""
            buildMinimalCardUI(palette, cleanT, bodyT, 0)
            return
        }

        val root = FrameLayout(this)
        root.layoutParams = ViewGroup.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        )
        if (palette.isMonoline) {
            root.background = makeMonolineBackdropDrawable()
        } else {
            root.setBackgroundColor(palette.backdropBg)
        }
        root.setPadding(dp(12f), dp(22f), dp(12f), dp(16f))

        val cardContainer = LinearLayout(this)
        cardContainer.orientation = LinearLayout.VERTICAL
        cardContainer.layoutDirection = if (isPersian) View.LAYOUT_DIRECTION_RTL else View.LAYOUT_DIRECTION_LTR
        cardContainer.background = makeRoundedDrawable(palette.cardBg, palette.cardBorder, 2.2f, 26f)
        cardContainer.elevation = dp(22f).toFloat()
        cardContainer.layoutParams = FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        )

        // 1. 60s audio countdown top progress bar
        val track = FrameLayout(this)
        val trackParams = LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            dp(5f)
        )
        trackParams.setMargins(dp(18f), dp(14f), dp(18f), 0)
        track.layoutParams = trackParams
        track.background = makeRoundedDrawable(palette.progressTrackBg, Color.TRANSPARENT, 0f, 3f)

        val fill = View(this)
        fill.layoutParams = FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        )
        fill.background = makeRoundedDrawable(palette.accentColor, Color.TRANSPARENT, 0f, 3f)
        track.addView(fill)
        progressTrackView = track
        progressFillView = fill
        cardContainer.addView(track)

        val content = LinearLayout(this)
        content.orientation = LinearLayout.VERTICAL
        content.setPadding(dp(16f), dp(14f), dp(16f), dp(16f))
        content.layoutParams = LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        )

        // Top Window Control Bar: Left = Close Completely (✕), Right = Minimize Temporarily (—)
        val countText = if (isPersian) toPersianDigits(items.size.toString()) else items.size.toString()
        val bundledCenterLabel = if (palette.isMonoline) {
            if (isPersian) "\$countText یادآور همزمان" else "\$countText Simultaneous Reminders"
        } else {
            if (isPersian) "🔔 \$countText یادآور همزمان" else "🔔 \$countText Simultaneous Reminders"
        }
        val bundledControlBar = buildTopWindowControlBar(
            centerLabel = bundledCenterLabel,
            palette = palette,
            onCloseCompletely = {
                countDownTimer?.cancel()
                releaseScreenWakeLock()
                YaadGeofenceService.notifyTimedAlarmClosedOutsideApp(this, "*")
                for ((itemNotifId, itemJson) in items) {
                    dispatchBackgroundActionForSpecificNotification(itemNotifId, itemJson.toString(), "stop")
                }
                activeBundledTimedReminders.clear()
                finish()
                overridePendingTransition(0, 0)
            },
            onMinimizeTemporarily = {
                performMinimizeToFloatingButton()
            }
        )
        content.addView(bundledControlBar)

        // Header Row: Bundled status + Mute Audio button
        val headerRow = LinearLayout(this)
        headerRow.orientation = LinearLayout.HORIZONTAL
        headerRow.gravity = Gravity.CENTER_VERTICAL
        headerRow.layoutParams = LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        )

        val brandTv = TextView(this)
        brandTv.text = if (isPersian) "مدیریت یکجا یا تکی یادآورها" else "Manage Individually or All at Once"
        brandTv.setTextColor(palette.titleColor)
        brandTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
        brandTv.typeface = Typeface.create("sans-serif-black", Typeface.BOLD)
        brandTv.layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        headerRow.addView(brandTv)

        val muteBtn = TextView(this)
        muteBtn.text = if (palette.isMonoline) (if (isPersian) "قطع صدا" else "Mute") else (if (isPersian) "🔇 قطع صدا" else "🔇 Mute")
        muteBtn.setTextColor(palette.muteActiveText)
        muteBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
        muteBtn.setTypeface(Typeface.DEFAULT_BOLD)
        muteBtn.setPadding(dp(10f), dp(6f), dp(10f), dp(6f))
        muteBtn.background = makeRoundedDrawable(
            palette.muteActiveBg,
            palette.muteActiveBorder,
            1.2f,
            12f
        )
        muteBtn.setOnClickListener {
            muteReminderAudioOnly()
        }
        reminderAudioMutedView = muteBtn
        headerRow.addView(muteBtn)
        content.addView(headerRow)

        val subHeaderTv = TextView(this)
        subHeaderTv.text = if (isPersian) {
            "چند یادآور در این لحظه سررسید شده‌اند؛ می‌توانید هر کدام را جداگانه یا همه را یکجا مدیریت کنید:"
        } else {
            "Multiple reminders are due right now; manage them individually or all at once:"
        }
        subHeaderTv.setTextColor(palette.mutedColor)
        subHeaderTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.5f)
        val subLp = LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        )
        subLp.topMargin = dp(6f)
        subLp.bottomMargin = dp(10f)
        subHeaderTv.layoutParams = subLp
        content.addView(subHeaderTv)

        // Scrollable list of bundled reminder cards
        val scrollView = android.widget.ScrollView(this)
        scrollView.layoutParams = LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            0,
            1f
        )

        val listLinear = LinearLayout(this)
        listLinear.orientation = LinearLayout.VERTICAL
        listLinear.layoutParams = ViewGroup.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        )

        for ((index, pair) in items.withIndex()) {
            val itemNotifId = pair.first
            val itemJson = pair.second
            val rawItemTitle = itemJson.optString("title", if (isPersian) "یادآور" else "Reminder")
            val cleanItemTitle = rawItemTitle
                .replaceFirst("🔔 یادآور: ", "")
                .replaceFirst("یادآور: ", "")
                .replaceFirst("🔔 ", "")
                .trim()
            val itemBody = itemJson.optString("body", "")

            val itemCard = LinearLayout(this)
            itemCard.orientation = LinearLayout.VERTICAL
            itemCard.setPadding(dp(14f), dp(12f), dp(14f), dp(12f))
            itemCard.background = makeRoundedDrawable(
                palette.subCardBg,
                palette.subCardBorder,
                1.3f,
                18f
            )
            val cardLp = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
            cardLp.bottomMargin = dp(10f)
            itemCard.layoutParams = cardLp

            val idxStr = if (isPersian) toPersianDigits((index + 1).toString()) else (index + 1).toString()
            val itemTitleTv = TextView(this)
            itemTitleTv.text = "\$idxStr. \$cleanItemTitle"
            itemTitleTv.setTextColor(palette.titleColor)
            itemTitleTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16.5f)
            itemTitleTv.typeface = Typeface.create("sans-serif-black", Typeface.BOLD)
            itemTitleTv.maxLines = 2
            itemTitleTv.ellipsize = TextUtils.TruncateAt.END
            itemCard.addView(itemTitleTv)

            if (itemBody.isNotEmpty()) {
                val itemBodyTv = TextView(this)
                itemBodyTv.text = itemBody
                itemBodyTv.setTextColor(palette.bodyColor)
                itemBodyTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f)
                itemBodyTv.maxLines = 2
                itemBodyTv.ellipsize = TextUtils.TruncateAt.END
                val bLp = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                )
                bLp.topMargin = dp(4f)
                itemBodyTv.layoutParams = bLp
                itemCard.addView(itemBodyTv)
            }

            // Per-item quick buttons: Done & Edit row + Snooze (+/- 5m steps, default 5m) row
            val itemBtnRow = LinearLayout(this)
            itemBtnRow.orientation = LinearLayout.HORIZONTAL
            itemBtnRow.gravity = Gravity.CENTER
            val itemBtnLp = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
            itemBtnLp.topMargin = dp(10f)
            itemBtnRow.layoutParams = itemBtnLp

            val itemDoneBtn = buildActionButton(
                text = if (palette.isMonoline) (if (isPersian) "انجام شد" else "Done") else (if (isPersian) "✓ انجام شد" else "✓ Done"),
                bgColor = palette.doneBtnBg,
                borderColor = Color.TRANSPARENT,
                textColor = palette.doneBtnText,
                strokeDp = 0f
            ) {
                dispatchBackgroundActionForSpecificNotification(itemNotifId, itemJson.toString(), "done")
                activeBundledTimedReminders.remove(itemNotifId)
                if (activeBundledTimedReminders.isEmpty()) {
                    countDownTimer?.cancel()
                    releaseScreenWakeLock()
                    finish()
                    overridePendingTransition(0, 0)
                } else {
                    buildBundledTimedRemindersUI(palette)
                }
            }
            itemDoneBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f)
            itemDoneBtn.setPadding(dp(8f), dp(9f), dp(8f), dp(9f))

            val itemEditBtn = buildActionButton(
                text = if (palette.isMonoline) (if (isPersian) "ویرایش" else "Edit") else (if (isPersian) "✎ ویرایش" else "✎ Edit"),
                bgColor = palette.editBtnBg,
                borderColor = palette.editBtnBorder,
                textColor = palette.editBtnText,
                strokeDp = 1.1f
            ) {
                notificationId = itemNotifId
                requestJson = itemJson
                sourceJson = itemJson.toString()
                reminderId = itemJson.optJSONObject("extra")?.optString("reminderId", "") ?: ""
                activeBundledTimedReminders.remove(itemNotifId)
                performEditAction()
            }
            itemEditBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f)
            itemEditBtn.setPadding(dp(8f), dp(9f), dp(8f), dp(9f))

            val m = dp(3f)
            (itemDoneBtn.layoutParams as LinearLayout.LayoutParams).setMargins(m, 0, m, 0)
            (itemEditBtn.layoutParams as LinearLayout.LayoutParams).setMargins(m, 0, m, 0)

            itemBtnRow.addView(itemDoneBtn)
            itemBtnRow.addView(itemEditBtn)
            itemCard.addView(itemBtnRow)

            // Per-item Snooze row with - / + 5-minute stepper (default 5m)
            var itemSnoozeMinutes = 5
            val itemSnoozeRow = LinearLayout(this)
            itemSnoozeRow.orientation = LinearLayout.HORIZONTAL
            itemSnoozeRow.layoutDirection = View.LAYOUT_DIRECTION_LTR
            itemSnoozeRow.gravity = Gravity.CENTER_VERTICAL
            val itemSnoozeRowLp = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
            itemSnoozeRowLp.topMargin = dp(6f)
            itemSnoozeRow.layoutParams = itemSnoozeRowLp

            lateinit var itemSnoozeBtn: TextView
            lateinit var itemSnoozeMinusBtn: TextView
            lateinit var itemSnoozePlusBtn: TextView

            fun updateItemSnoozeUI() {
                itemSnoozeBtn.text = formatTimedSnoozeLabel(itemSnoozeMinutes)
                itemSnoozeMinusBtn.isEnabled = itemSnoozeMinutes > 5
                itemSnoozeMinusBtn.alpha = if (itemSnoozeMinutes <= 5) 0.4f else 1f
                itemSnoozePlusBtn.isEnabled = itemSnoozeMinutes < 120
                itemSnoozePlusBtn.alpha = if (itemSnoozeMinutes >= 120) 0.4f else 1f
            }

            itemSnoozeMinusBtn = buildActionButton(
                text = "−",
                bgColor = palette.secondaryBtnBg,
                borderColor = palette.secondaryBtnBorder,
                textColor = palette.secondaryBtnText,
                strokeDp = 1.1f
            ) {
                if (itemSnoozeMinutes > 5) {
                    itemSnoozeMinutes = (itemSnoozeMinutes - 5).coerceAtLeast(5)
                    updateItemSnoozeUI()
                }
            }
            itemSnoozeMinusBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
            itemSnoozeMinusBtn.setPadding(0, dp(8f), 0, dp(8f))
            val itemMinusLp = LinearLayout.LayoutParams(dp(38f), ViewGroup.LayoutParams.WRAP_CONTENT)
            itemMinusLp.setMargins(m, 0, dp(4f), 0)
            itemSnoozeMinusBtn.layoutParams = itemMinusLp

            itemSnoozeBtn = buildActionButton(
                text = formatTimedSnoozeLabel(itemSnoozeMinutes),
                bgColor = palette.secondaryBtnBg,
                borderColor = palette.snoozeBtnBorder,
                textColor = palette.secondaryBtnText,
                strokeDp = 2.0f
            ) {
                dispatchBackgroundActionForSpecificNotification(itemNotifId, itemJson.toString(), "snooze", itemSnoozeMinutes)
                activeBundledTimedReminders.remove(itemNotifId)
                if (activeBundledTimedReminders.isEmpty()) {
                    countDownTimer?.cancel()
                    releaseScreenWakeLock()
                    finish()
                    overridePendingTransition(0, 0)
                } else {
                    buildBundledTimedRemindersUI(palette)
                }
            }
            itemSnoozeBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f)
            itemSnoozeBtn.setPadding(dp(8f), dp(9f), dp(8f), dp(9f))
            itemSnoozeBtn.layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)

            itemSnoozePlusBtn = buildActionButton(
                text = "+",
                bgColor = palette.secondaryBtnBg,
                borderColor = palette.secondaryBtnBorder,
                textColor = palette.secondaryBtnText,
                strokeDp = 1.1f
            ) {
                if (itemSnoozeMinutes < 120) {
                    itemSnoozeMinutes = (itemSnoozeMinutes + 5).coerceAtMost(120)
                    updateItemSnoozeUI()
                }
            }
            itemSnoozePlusBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
            itemSnoozePlusBtn.setPadding(0, dp(8f), 0, dp(8f))
            val itemPlusLp = LinearLayout.LayoutParams(dp(38f), ViewGroup.LayoutParams.WRAP_CONTENT)
            itemPlusLp.setMargins(dp(4f), 0, m, 0)
            itemSnoozePlusBtn.layoutParams = itemPlusLp

            updateItemSnoozeUI()
            itemSnoozeRow.addView(itemSnoozeMinusBtn)
            itemSnoozeRow.addView(itemSnoozeBtn)
            itemSnoozeRow.addView(itemSnoozePlusBtn)
            itemCard.addView(itemSnoozeRow)

            listLinear.addView(itemCard)
        }

        scrollView.addView(listLinear)
        content.addView(scrollView)

        // Master Batch Actions at bottom: Done All & Snooze All (+/- 5m steps, default 5m)
        val doneAllBtn = buildActionButton(
            text = if (palette.isMonoline) (if (isPersian) "انجام همه (\$countText مورد)" else "Complete All (\$countText)") else (if (isPersian) "✓ انجام همه (\$countText مورد)" else "✓ Complete All (\$countText)"),
            bgColor = palette.doneBtnBg,
            borderColor = Color.TRANSPARENT,
            textColor = palette.doneBtnText,
            strokeDp = 0f
        ) {
            countDownTimer?.cancel()
            releaseScreenWakeLock()
            for ((itemNotifId, itemJson) in items) {
                dispatchBackgroundActionForSpecificNotification(itemNotifId, itemJson.toString(), "done")
            }
            activeBundledTimedReminders.clear()
            finish()
            overridePendingTransition(0, 0)
        }
        doneAllBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14.5f)
        doneAllBtn.setPadding(dp(12f), dp(12f), dp(12f), dp(12f))
        val doneAllLp = LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        )
        doneAllLp.topMargin = dp(10f)
        doneAllBtn.layoutParams = doneAllLp
        content.addView(doneAllBtn)

        var batchSnoozeMinutes = 5
        val snoozeAllRow = LinearLayout(this)
        snoozeAllRow.orientation = LinearLayout.HORIZONTAL
        snoozeAllRow.layoutDirection = View.LAYOUT_DIRECTION_LTR
        snoozeAllRow.gravity = Gravity.CENTER_VERTICAL
        val snoozeAllLp = LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        )
        snoozeAllLp.topMargin = dp(8f)
        snoozeAllRow.layoutParams = snoozeAllLp

        lateinit var snoozeAllBtn: TextView
        lateinit var batchMinusBtn: TextView
        lateinit var batchPlusBtn: TextView

        fun updateBatchSnoozeUI() {
            snoozeAllBtn.text = formatBundledBatchSnoozeLabel(batchSnoozeMinutes)
            batchMinusBtn.isEnabled = batchSnoozeMinutes > 5
            batchMinusBtn.alpha = if (batchSnoozeMinutes <= 5) 0.4f else 1f
            batchPlusBtn.isEnabled = batchSnoozeMinutes < 120
            batchPlusBtn.alpha = if (batchSnoozeMinutes >= 120) 0.4f else 1f
        }

        batchMinusBtn = buildActionButton(
            text = "−",
            bgColor = palette.secondaryBtnBg,
            borderColor = palette.secondaryBtnBorder,
            textColor = palette.secondaryBtnText,
            strokeDp = 1.2f
        ) {
            if (batchSnoozeMinutes > 5) {
                batchSnoozeMinutes = (batchSnoozeMinutes - 5).coerceAtLeast(5)
                updateBatchSnoozeUI()
            }
        }
        batchMinusBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17f)
        batchMinusBtn.setPadding(0, dp(10f), 0, dp(10f))
        val batchMinusLp = LinearLayout.LayoutParams(dp(42f), ViewGroup.LayoutParams.WRAP_CONTENT)
        batchMinusLp.setMargins(0, 0, dp(5f), 0)
        batchMinusBtn.layoutParams = batchMinusLp

        snoozeAllBtn = buildActionButton(
            text = formatBundledBatchSnoozeLabel(batchSnoozeMinutes),
            bgColor = palette.secondaryBtnBg,
            borderColor = palette.snoozeBtnBorder,
            textColor = palette.secondaryBtnText,
            strokeDp = 2.0f
        ) {
            countDownTimer?.cancel()
            releaseScreenWakeLock()
            for ((itemNotifId, itemJson) in items) {
                dispatchBackgroundActionForSpecificNotification(itemNotifId, itemJson.toString(), "snooze", batchSnoozeMinutes)
            }
            activeBundledTimedReminders.clear()
            finish()
            overridePendingTransition(0, 0)
        }
        snoozeAllBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13.5f)
        snoozeAllBtn.setPadding(dp(10f), dp(11f), dp(10f), dp(11f))
        snoozeAllBtn.layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)

        batchPlusBtn = buildActionButton(
            text = "+",
            bgColor = palette.secondaryBtnBg,
            borderColor = palette.secondaryBtnBorder,
            textColor = palette.secondaryBtnText,
            strokeDp = 1.2f
        ) {
            if (batchSnoozeMinutes < 120) {
                batchSnoozeMinutes = (batchSnoozeMinutes + 5).coerceAtMost(120)
                updateBatchSnoozeUI()
            }
        }
        batchPlusBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17f)
        batchPlusBtn.setPadding(0, dp(10f), 0, dp(10f))
        val batchPlusLp = LinearLayout.LayoutParams(dp(42f), ViewGroup.LayoutParams.WRAP_CONTENT)
        batchPlusLp.setMargins(dp(5f), 0, 0, 0)
        batchPlusBtn.layoutParams = batchPlusLp

        updateBatchSnoozeUI()
        snoozeAllRow.addView(batchMinusBtn)
        snoozeAllRow.addView(snoozeAllBtn)
        snoozeAllRow.addView(batchPlusBtn)
        content.addView(snoozeAllRow)

        cardContainer.addView(content)
        root.addView(cardContainer)
        setContentView(root)
    }

    private fun dispatchBackgroundActionForSpecificNotification(
        targetNotifId: Int,
        targetSourceJson: String?,
        actionId: String,
        snoozeMinutes: Int = 5
    ) {
        try {
            val broadcastIntent = Intent(this, NotificationDismissReceiver::class.java)
            broadcastIntent.putExtra(LocalNotificationManager.NOTIFICATION_INTENT_KEY, targetNotifId)
            broadcastIntent.putExtra(LocalNotificationManager.ACTION_INTENT_KEY, actionId)
            if (actionId == "snooze") {
                broadcastIntent.putExtra("yaad_snooze_minutes", snoozeMinutes.coerceIn(5, 120))
            }
            if (targetSourceJson != null) {
                broadcastIntent.putExtra(LocalNotificationManager.NOTIFICATION_OBJ_INTENT_KEY, targetSourceJson)
            }
            sendBroadcast(broadcastIntent)
        } catch (e: Exception) {
        }
    }

    private fun buildMinimalCardUI(palette: ThemePalette, titleStr: String, bodyStr: String, initialDistance: Int) {
        stopPulseAnimators()
        isReminderAudioMuted = false

        val root = FrameLayout(this)
        root.layoutParams = ViewGroup.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        )
        if (palette.isMonoline) {
            root.background = makeMonolineBackdropDrawable()
        } else {
            root.setBackgroundColor(palette.backdropBg)
        }
        root.setPadding(dp(14f), dp(24f), dp(14f), dp(20f))

        val cardContainer = LinearLayout(this)
        cardContainer.orientation = LinearLayout.VERTICAL
        cardContainer.layoutDirection = if (isPersian) View.LAYOUT_DIRECTION_RTL else View.LAYOUT_DIRECTION_LTR
        cardContainer.background = makeRoundedDrawable(palette.cardBg, palette.cardBorder, 2.2f, 28f)
        cardContainer.elevation = dp(22f).toFloat()

        val cardParams = FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        )
        cardParams.gravity = Gravity.CENTER
        cardContainer.layoutParams = cardParams

        // 1. 60s audio countdown top progress bar inside full-screen card
        val track = FrameLayout(this)
        val trackParams = LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            dp(5f)
        )
        trackParams.setMargins(dp(20f), dp(16f), dp(20f), 0)
        track.layoutParams = trackParams
        track.background = makeRoundedDrawable(palette.progressTrackBg, Color.TRANSPARENT, 0f, 3f)

        val fill = View(this)
        val fillParams = FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        )
        fill.layoutParams = fillParams
        fill.background = makeRoundedDrawable(palette.accentColor, Color.TRANSPARENT, 0f, 3f)
        track.addView(fill)
        progressTrackView = track
        progressFillView = fill
        cardContainer.addView(track)

        // Inner content container
        val content = LinearLayout(this)
        content.orientation = LinearLayout.VERTICAL
        content.gravity = Gravity.CENTER_HORIZONTAL
        content.setPadding(dp(20f), dp(14f), dp(20f), dp(22f))

        // Top Window Control Bar: Left = Close Completely (✕), Right = Minimize Temporarily (—)
        distanceBadgeTextView = null
        val minimalBarTitle = if (palette.isMonoline) {
            if (isPersian) "یادآور هوشمند یاد" else "YAAD Smart Reminder"
        } else {
            if (isPersian) "🔔 یادآور هوشمند یاد" else "🔔 YAAD Smart Reminder"
        }
        val minimalControlBar = buildTopWindowControlBar(
            centerLabel = minimalBarTitle,
            palette = palette,
            onCloseCompletely = {
                YaadGeofenceService.notifyTimedAlarmClosedOutsideApp(this, reminderId.ifEmpty { "*" })
                performBackgroundAction("stop")
            },
            onMinimizeTemporarily = {
                performMinimizeToFloatingButton()
            }
        )
        content.addView(minimalControlBar)

        // Scrollable middle region (Emblem + Title + Body) capped smoothly so massive titles never push buttons off-screen
        val middleScroll = object : android.widget.ScrollView(this) {
            override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
                val maxByRatio = (resources.displayMetrics.heightPixels * 0.38f).toInt()
                val maxBySafe = (resources.displayMetrics.heightPixels - dp(350f)).coerceAtLeast(dp(115f))
                val maxScrollH = minOf(maxByRatio, maxBySafe)
                val cappedHeightSpec = View.MeasureSpec.makeMeasureSpec(maxScrollH, View.MeasureSpec.AT_MOST)
                super.onMeasure(widthMeasureSpec, cappedHeightSpec)
            }
        }
        middleScroll.isVerticalScrollBarEnabled = true
        val middleScrollLp = LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        )
        middleScrollLp.topMargin = dp(8f)
        middleScroll.layoutParams = middleScrollLp

        val middleLinear = LinearLayout(this)
        middleLinear.orientation = LinearLayout.VERTICAL
        middleLinear.gravity = Gravity.CENTER_HORIZONTAL
        middleLinear.layoutParams = ViewGroup.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        )

        // Centered Pulsing App Icon Emblem
        try {
            val emblemFrame = FrameLayout(this)
            val emblemSize = dp(68f)
            val emblemLp = LinearLayout.LayoutParams(emblemSize, emblemSize)
            emblemLp.topMargin = dp(6f)
            emblemFrame.layoutParams = emblemLp
            emblemFrame.background = if (palette.isMonoline) {
                makeOvalDrawable(palette.innerBoxBg, palette.cardBorder, 1.5f)
            } else {
                makeOvalDrawable(
                    Color.argb(38, Color.red(palette.accentColor), Color.green(palette.accentColor), Color.blue(palette.accentColor)),
                    palette.accentColor,
                    1.8f
                )
            }

            val appIconView = android.widget.ImageView(this)
            if (palette.isMonoline) {
                appIconView.setImageDrawable(makeMonolinePinDrawable())
            } else {
                val notifIconResId = resources.getIdentifier("ic_stat_notification", "drawable", packageName)
                if (notifIconResId != 0) {
                    appIconView.setImageResource(notifIconResId)
                } else {
                    val appDrawable = packageManager.getApplicationIcon(applicationInfo)
                    appIconView.setImageDrawable(appDrawable)
                }
            }
            appIconView.scaleType = android.widget.ImageView.ScaleType.FIT_CENTER
            val iconSize = dp(38f)
            val iconParams = FrameLayout.LayoutParams(iconSize, iconSize)
            iconParams.gravity = Gravity.CENTER
            appIconView.layoutParams = iconParams
            emblemFrame.addView(appIconView)
            middleLinear.addView(emblemFrame)

            gpsPinPulseAnimator = ObjectAnimator.ofPropertyValuesHolder(
                emblemFrame,
                PropertyValuesHolder.ofFloat(View.SCALE_X, 1.0f, 1.12f, 1.0f),
                PropertyValuesHolder.ofFloat(View.SCALE_Y, 1.0f, 1.12f, 1.0f)
            ).apply {
                duration = 1200L
                repeatCount = ValueAnimator.INFINITE
                interpolator = AccelerateDecelerateInterpolator()
                start()
            }
        } catch (e: Exception) {
        }

        // Subject (Title) - Distinct larger, extra-bold typography inside a highlighted scrollable box
        val titleTv = TextView(this)
        titleTv.text = titleStr
        titleTv.gravity = Gravity.CENTER
        titleTv.setTextColor(palette.titleColor)
        titleTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 21f)
        titleTv.typeface = Typeface.create("sans-serif-black", Typeface.BOLD)
        titleTv.setPadding(dp(16f), dp(12f), dp(16f), dp(12f))
        titleTv.background = makeRoundedDrawable(
            palette.innerBoxBg,
            palette.innerBoxBorder,
            1.4f,
            16f
        )
        val titleParams = LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        )
        titleParams.topMargin = dp(14f)
        titleTv.layoutParams = titleParams
        titleTv.setOnClickListener {
            performTapOpenTimelineAction()
        }
        middleLinear.addView(titleTv)

        // Body / Saved Content
        if (bodyStr.isNotEmpty()) {
            val bodyTv = TextView(this)
            bodyTv.text = bodyStr
            bodyTv.gravity = Gravity.CENTER
            bodyTv.setTextColor(palette.bodyColor)
            bodyTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14.5f)
            bodyTv.typeface = Typeface.DEFAULT_BOLD
            val bodyParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
            bodyParams.topMargin = dp(10f)
            bodyTv.layoutParams = bodyParams
            bodyTv.setOnClickListener {
                performTapOpenTimelineAction()
            }
            middleLinear.addView(bodyTv)
        }

        middleScroll.addView(middleLinear)
        content.addView(middleScroll)

        // Mute Audio button (قطع صدا) so user can silence the alarm audio while keeping the card open
        val muteBtn = buildActionButton(
            text = if (palette.isMonoline) (if (isPersian) "قطع صدا" else "Mute Audio") else (if (isPersian) "🔇 قطع صدا" else "🔇 Mute Audio"),
            bgColor = palette.muteActiveBg,
            borderColor = palette.muteActiveBorder,
            textColor = palette.muteActiveText,
            strokeDp = 1.2f
        ) {
            muteReminderAudioOnly()
        }
        val muteLp = LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        )
        muteLp.topMargin = dp(16f)
        muteBtn.layoutParams = muteLp
        reminderAudioMutedView = muteBtn
        content.addView(muteBtn)

        // Primary Done Button (✓ انجام شد)
        val doneBtn = buildActionButton(
            text = if (palette.isMonoline) (if (isPersian) "انجام شد" else "Done") else (if (isPersian) "✓ انجام شد" else "✓ Done"),
            bgColor = palette.doneBtnBg,
            borderColor = Color.TRANSPARENT,
            textColor = palette.doneBtnText,
            strokeDp = 0f
        ) {
            performBackgroundAction("done")
        }
        doneBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
        doneBtn.setPadding(dp(12f), dp(13f), dp(12f), dp(13f))
        val doneLp = LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        )
        doneLp.topMargin = dp(10f)
        doneBtn.layoutParams = doneLp
        content.addView(doneBtn)

        // Secondary Row 1: Snooze (+/- 5m steps, default 5m)
        val snoozeRow = LinearLayout(this)
        snoozeRow.orientation = LinearLayout.HORIZONTAL
        snoozeRow.layoutDirection = View.LAYOUT_DIRECTION_LTR
        snoozeRow.gravity = Gravity.CENTER_VERTICAL
        val snoozeRowParams = LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        )
        snoozeRowParams.topMargin = dp(10f)
        snoozeRow.layoutParams = snoozeRowParams

        lateinit var snoozeBtn: TextView
        lateinit var timedMinusBtn: TextView
        lateinit var timedPlusBtn: TextView

        fun updateTimedSnoozeUI() {
            snoozeBtn.text = formatTimedSnoozeLabel(selectedTimedSnoozeMinutes)
            timedMinusBtn.isEnabled = selectedTimedSnoozeMinutes > 5
            timedMinusBtn.alpha = if (selectedTimedSnoozeMinutes <= 5) 0.4f else 1f
            timedPlusBtn.isEnabled = selectedTimedSnoozeMinutes < 120
            timedPlusBtn.alpha = if (selectedTimedSnoozeMinutes >= 120) 0.4f else 1f
        }

        timedMinusBtn = buildActionButton(
            text = "−",
            bgColor = palette.secondaryBtnBg,
            borderColor = palette.secondaryBtnBorder,
            textColor = palette.secondaryBtnText,
            strokeDp = 1.2f
        ) {
            if (selectedTimedSnoozeMinutes > 5) {
                selectedTimedSnoozeMinutes = (selectedTimedSnoozeMinutes - 5).coerceAtLeast(5)
                updateTimedSnoozeUI()
            }
        }
        timedMinusBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17f)
        timedMinusBtn.setPadding(0, dp(10f), 0, dp(10f))
        val timedMinusLp = LinearLayout.LayoutParams(dp(44f), ViewGroup.LayoutParams.WRAP_CONTENT)
        timedMinusLp.setMargins(0, 0, dp(6f), 0)
        timedMinusBtn.layoutParams = timedMinusLp

        snoozeBtn = buildActionButton(
            text = formatTimedSnoozeLabel(selectedTimedSnoozeMinutes),
            bgColor = palette.secondaryBtnBg,
            borderColor = palette.snoozeBtnBorder,
            textColor = palette.secondaryBtnText,
            strokeDp = 2.0f
        ) {
            performBackgroundAction("snooze", selectedTimedSnoozeMinutes)
        }
        snoozeBtn.layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)

        timedPlusBtn = buildActionButton(
            text = "+",
            bgColor = palette.secondaryBtnBg,
            borderColor = palette.secondaryBtnBorder,
            textColor = palette.secondaryBtnText,
            strokeDp = 1.2f
        ) {
            if (selectedTimedSnoozeMinutes < 120) {
                selectedTimedSnoozeMinutes = (selectedTimedSnoozeMinutes + 5).coerceAtMost(120)
                updateTimedSnoozeUI()
            }
        }
        timedPlusBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17f)
        timedPlusBtn.setPadding(0, dp(10f), 0, dp(10f))
        val timedPlusLp = LinearLayout.LayoutParams(dp(44f), ViewGroup.LayoutParams.WRAP_CONTENT)
        timedPlusLp.setMargins(dp(6f), 0, 0, 0)
        timedPlusBtn.layoutParams = timedPlusLp

        updateTimedSnoozeUI()
        snoozeRow.addView(timedMinusBtn)
        snoozeRow.addView(snoozeBtn)
        snoozeRow.addView(timedPlusBtn)
        content.addView(snoozeRow)

        // Secondary Row 2: Edit (✎ ویرایش)
        val editBtn = buildActionButton(
            text = if (palette.isMonoline) (if (isPersian) "ویرایش" else "Edit") else (if (isPersian) "✎ ویرایش" else "✎ Edit"),
            bgColor = palette.editBtnBg,
            borderColor = palette.editBtnBorder,
            textColor = palette.editBtnText,
            strokeDp = 1.2f
        ) {
            performEditAction()
        }
        val editParams = LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        )
        editParams.topMargin = dp(8f)
        editBtn.layoutParams = editParams
        content.addView(editBtn)

        cardContainer.addView(content)
        root.addView(cardContainer)
        setContentView(root)
    }

    private fun buildTopWindowControlBar(
        centerLabel: String,
        palette: ThemePalette,
        onCloseCompletely: () -> Unit,
        onMinimizeTemporarily: () -> Unit
    ): LinearLayout {
        val bar = LinearLayout(this)
        bar.orientation = LinearLayout.HORIZONTAL
        bar.layoutDirection = View.LAYOUT_DIRECTION_LTR
        bar.gravity = Gravity.CENTER_VERTICAL
        val barLp = LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        )
        barLp.bottomMargin = dp(6f)
        bar.layoutParams = barLp

        // Top-Left: Close Completely (✕)
        val closeBtn = TextView(this)
        closeBtn.text = "✕"
        closeBtn.gravity = Gravity.CENTER
        closeBtn.setTextColor(palette.closeBtnText)
        closeBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
        closeBtn.setTypeface(Typeface.DEFAULT_BOLD)
        closeBtn.background = makeRoundedDrawable(
            palette.closeBtnBg,
            palette.closeBtnBorder,
            1.2f,
            12f
        )
        val btnSize = dp(34f)
        closeBtn.layoutParams = LinearLayout.LayoutParams(btnSize, btnSize)
        closeBtn.contentDescription = if (isPersian) "بستن کامل" else "Close completely"
        closeBtn.setOnClickListener { onCloseCompletely() }
        bar.addView(closeBtn)

        // Center Title / Brand Badge
        val centerTv = TextView(this)
        centerTv.text = centerLabel
        centerTv.gravity = Gravity.CENTER
        centerTv.setTextColor(palette.accentColor)
        centerTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f)
        centerTv.setTypeface(Typeface.DEFAULT_BOLD)
        centerTv.maxLines = 1
        centerTv.ellipsize = TextUtils.TruncateAt.END
        centerTv.setPadding(dp(8f), 0, dp(8f), 0)
        centerTv.layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        centerTv.setOnClickListener {
            performTapOpenTimelineAction()
        }
        bar.addView(centerTv)

        // Top-Right: Minimize Temporarily (—)
        val minBtn = TextView(this)
        minBtn.text = "—"
        minBtn.gravity = Gravity.CENTER
        minBtn.setTextColor(palette.minBtnText)
        minBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
        minBtn.setTypeface(Typeface.DEFAULT_BOLD)
        minBtn.background = makeRoundedDrawable(
            palette.minBtnBg,
            palette.minBtnBorder,
            1.2f,
            12f
        )
        minBtn.layoutParams = LinearLayout.LayoutParams(btnSize, btnSize)
        minBtn.contentDescription = if (isPersian) "مینیمایز (بستن موقت)" else "Minimize temporarily"
        minBtn.setOnClickListener { onMinimizeTemporarily() }
        bar.addView(minBtn)

        return bar
    }

    private fun performMinimizeGeofencePopupAction() {
        performMinimizeToFloatingButton()
    }

    private fun performMinimizeToFloatingButton() {
        stopPulseAnimators()
        releaseScreenWakeLock()
        if (isGeofencePopup) {
            try {
                YaadGeofenceService.setGeofenceAudioMuteState(this, true)
                YaadGeofenceService.setGeofenceItemMinimizedState(this, geofenceItemId, true, notifyWebView = true)
            } catch (e: Exception) {
            }
        } else {
            muteReminderAudioOnly()
        }
        isMinimizedToFloatingBubble = true
        isMinimizedBubbleState = true
        isOverlayHiddenForForegroundApp = false
        val effectiveTheme = resolveActiveThemeName(requestJson?.optJSONObject("extra")?.optString("theme", "dark-gold"))
        val palette = resolvePalette(effectiveTheme)
        currentPalette = palette
        val curDist = requestJson?.optJSONObject("extra")?.optInt("distance", 0) ?: 0

        enterFloatingWindowMode()
        buildFloatingBubbleUI(palette, curDist)
    }

    private fun attachFloatingOverlayAndCloseActivity(
        palette: ThemePalette,
        curDist: Int,
        promptOverlayIfMissing: Boolean
    ): Boolean {
        return false
    }

    private fun enterFloatingWindowMode() {
        try {
            val totalW = dp(78f)
            val totalH = dp(82f)
            if (floatingBubbleX < 0) {
                floatingBubbleX = dp(16f)
            }
            if (floatingBubbleY < 0) {
                floatingBubbleY = dp(110f)
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
                setShowWhenLocked(true)
            }
            window.setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
            window.setDimAmount(0f)
            @Suppress("DEPRECATION")
            window.clearFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND)
            @Suppress("DEPRECATION")
            window.addFlags(
                WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or
                    WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
                    WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
            )
            window.setLayout(totalW, totalH)
            val wlp = window.attributes
            wlp.width = totalW
            wlp.height = totalH
            wlp.gravity = Gravity.BOTTOM or Gravity.LEFT
            wlp.x = floatingBubbleX
            wlp.y = floatingBubbleY
            wlp.dimAmount = 0f
            window.attributes = wlp
        } catch (e: Exception) {
        }
    }

    private fun restoreFullScreenWindowMode() {
        try {
            floatingBubbleDistanceTv = null
            window.setDimAmount(0.82f)
            @Suppress("DEPRECATION")
            window.clearFlags(
                WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
                    WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
            )
            @Suppress("DEPRECATION")
            window.addFlags(
                WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or
                    WindowManager.LayoutParams.FLAG_DIM_BEHIND
            )
            window.setLayout(
                WindowManager.LayoutParams.MATCH_PARENT,
                WindowManager.LayoutParams.MATCH_PARENT
            )
            val wlp = window.attributes
            wlp.width = WindowManager.LayoutParams.MATCH_PARENT
            wlp.height = WindowManager.LayoutParams.MATCH_PARENT
            wlp.gravity = Gravity.CENTER
            wlp.x = 0
            wlp.y = 0
            wlp.dimAmount = 0.82f
            window.attributes = wlp
        } catch (e: Exception) {
        }
    }

    private fun restoreFromFloatingButtonMode() {
        isMinimizedToFloatingBubble = false
        isMinimizedBubbleState = false
        if (isGeofencePopup) {
            try {
                YaadGeofenceService.setGeofenceItemMinimizedState(this, geofenceItemId, false, notifyWebView = true)
            } catch (e: Exception) {
            }
        }
        restoreFullScreenWindowMode()
        intent?.removeExtra("yaad_keep_minimized_bubble")
        intent?.putExtra("yaad_force_expand_popup", true)
        intent?.putExtra("yaad_wake_screen_once", false)
        bindFromIntent(intent)
    }

    private fun buildFloatingBubbleUI(palette: ThemePalette, initialDistance: Int) {
        stopPulseAnimators()
        distanceBadgeTextView = null
        livePolarRadarView = null

        val totalW = dp(78f)
        val totalH = dp(82f)
        val root = FrameLayout(this)
        root.layoutDirection = View.LAYOUT_DIRECTION_LTR
        root.clipChildren = false
        root.clipToPadding = false
        root.layoutParams = FrameLayout.LayoutParams(totalW, totalH, Gravity.TOP or Gravity.LEFT)
        root.setBackgroundColor(Color.TRANSPARENT)

        val bubbleBtn = LinearLayout(this)
        bubbleBtn.orientation = LinearLayout.VERTICAL
        bubbleBtn.gravity = Gravity.CENTER
        bubbleBtn.setPadding(dp(6f), dp(6f), dp(6f), dp(5f))
        val bubbleBgColor = palette.bubbleBg
        val bubbleBorderColor = palette.bubbleBorder
        bubbleBtn.background = makeRoundedDrawable(bubbleBgColor, bubbleBorderColor, 2.2f, 22f)
        bubbleBtn.elevation = dp(12f).toFloat()
        // Both bubbleBtn and closeBadge use Gravity.TOP or Gravity.LEFT so they are locked to the exact same origin!
        // bubbleBtn starts at (6dp, 6dp); closeBadge (22dp x 22dp) is at (0dp, 0dp) so its center (11dp, 11dp) sits directly on the top-left border line of bubbleBtn!
        val bubbleLp = FrameLayout.LayoutParams(dp(70f), dp(74f))
        bubbleLp.gravity = Gravity.TOP or Gravity.LEFT
        bubbleLp.setMargins(dp(6f), dp(6f), 0, 0)
        bubbleBtn.layoutParams = bubbleLp

        try {
            val iconView = android.widget.ImageView(this)
            if (palette.isMonoline) {
                iconView.setImageDrawable(makeMonolinePinDrawable())
            } else {
                val appDrawable = packageManager.getApplicationIcon(applicationInfo)
                iconView.setImageDrawable(appDrawable)
            }
            iconView.scaleType = android.widget.ImageView.ScaleType.FIT_CENTER
            val iconLp = LinearLayout.LayoutParams(dp(34f), dp(34f))
            iconView.layoutParams = iconLp
            bubbleBtn.addView(iconView)
        } catch (e: Exception) {
        }

        val badgeTv = TextView(this)
        badgeTv.text = if (isGeofencePopup) {
            formatDistanceLabel(initialDistance, isSub10mArrival)
        } else {
            if (isPersian) "یادآور" else "Alert"
        }
        badgeTv.gravity = Gravity.CENTER
        badgeTv.setTextColor(palette.bubbleBadgeText)
        badgeTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 9.5f)
        badgeTv.setTypeface(Typeface.DEFAULT_BOLD)
        badgeTv.setSingleLine(true)
        badgeTv.ellipsize = TextUtils.TruncateAt.END
        val badgeLp = LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        )
        badgeLp.topMargin = dp(3f)
        badgeTv.layoutParams = badgeLp
        bubbleBtn.addView(badgeTv)
        floatingBubbleDistanceTv = badgeTv

        var downRawX = 0f
        var downRawY = 0f
        var startWinX = 0
        var startWinY = 0
        var movedSignificantly = false
        val touchSlopPx = dp(10f)

        bubbleBtn.setOnTouchListener { _, event ->
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    downRawX = event.rawX
                    downRawY = event.rawY
                    val wlp = window.attributes
                    startWinX = wlp.x
                    startWinY = wlp.y
                    movedSignificantly = false
                    true
                }
                MotionEvent.ACTION_MOVE -> {
                    val dx = (event.rawX - downRawX).toInt()
                    val dy = (event.rawY - downRawY).toInt()
                    if (kotlin.math.abs(dx) > touchSlopPx || kotlin.math.abs(dy) > touchSlopPx) {
                        movedSignificantly = true
                    }
                    if (movedSignificantly) {
                        try {
                            val dm = resources.displayMetrics
                            val maxX = (dm.widthPixels - totalW).coerceAtLeast(0)
                            val maxY = (dm.heightPixels - dp(120f)).coerceAtLeast(0)
                            floatingBubbleX = (startWinX + dx).coerceIn(0, maxX)
                            floatingBubbleY = (startWinY - dy).coerceIn(0, maxY)
                            val wlp = window.attributes
                            wlp.x = floatingBubbleX
                            wlp.y = floatingBubbleY
                            window.attributes = wlp
                        } catch (e: Exception) {
                        }
                    }
                    true
                }
                MotionEvent.ACTION_UP -> {
                    if (!movedSignificantly) {
                        restoreFromFloatingButtonMode()
                    }
                    true
                }
                else -> false
            }
        }

        root.addView(bubbleBtn)

        val closeBadge = TextView(this)
        closeBadge.text = "✕"
        closeBadge.gravity = Gravity.CENTER
        closeBadge.setTextColor(palette.bubbleCloseText)
        closeBadge.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11f)
        closeBadge.setTypeface(Typeface.DEFAULT_BOLD)
        closeBadge.background = makeOvalDrawable(
            palette.bubbleCloseBg,
            palette.bubbleCloseBorder,
            1.8f
        )
        closeBadge.elevation = dp(16f).toFloat()
        val closeLp = FrameLayout.LayoutParams(dp(22f), dp(22f))
        closeLp.gravity = Gravity.TOP or Gravity.LEFT
        closeLp.setMargins(0, 0, 0, 0)
        closeBadge.layoutParams = closeLp
        closeBadge.setOnClickListener {
            isMinimizedToFloatingBubble = false
            isMinimizedBubbleState = false
            countDownTimer?.cancel()
            stopPulseAnimators()
            releaseScreenWakeLock()
            if (isGeofencePopup) {
                YaadGeofenceService.setGeofenceItemMinimizedState(this, geofenceItemId, false, notifyWebView = true)
                YaadGeofenceService.acknowledgeGeofenceItemForCycle(
                    this,
                    geofenceItemId,
                    notificationId,
                    notifyWebView = true,
                    acknowledgeAllActive = true
                )
                finish()
                overridePendingTransition(0, 0)
            } else {
                YaadGeofenceService.notifyTimedAlarmClosedOutsideApp(this, reminderId.ifEmpty { "*" })
                if (activeBundledTimedReminders.isNotEmpty()) {
                    for ((itemNotifId, itemJson) in activeBundledTimedReminders.entries.toList()) {
                        dispatchBackgroundActionForSpecificNotification(itemNotifId, itemJson.toString(), "stop")
                    }
                    activeBundledTimedReminders.clear()
                }
                performBackgroundAction("stop")
            }
        }
        root.addView(closeBadge)

        setContentView(root, ViewGroup.LayoutParams(totalW, totalH))
        window.setLayout(totalW, totalH)
    }

    private fun buildActionButton(
        text: String,
        bgColor: Int,
        borderColor: Int,
        textColor: Int,
        strokeDp: Float,
        onClick: () -> Unit
    ): TextView {
        val btn = TextView(this)
        btn.text = text
        btn.gravity = Gravity.CENTER
        btn.setTextColor(textColor)
        btn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
        btn.setTypeface(Typeface.DEFAULT_BOLD)
        btn.setSingleLine(true)
        btn.ellipsize = TextUtils.TruncateAt.END
        btn.setPadding(dp(8f), dp(12f), dp(8f), dp(12f))
        btn.background = makeRoundedDrawable(bgColor, borderColor, strokeDp, 14f)
        btn.layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        btn.setOnClickListener { onClick() }
        return btn
    }

    private fun muteReminderAudioOnly() {
        stopAllTimedReminderAudio(this)
        expireScreenKeepAwakeWindowOnly()
        if (isReminderAudioMuted) return
        isReminderAudioMuted = true
        countDownTimer?.cancel()
        try {
            val lp = progressFillView?.layoutParams
            if (lp != null) {
                lp.width = 0
                progressFillView?.layoutParams = lp
            }
            reminderAudioMutedView?.let { mv ->
                mv.text = if (currentPalette?.isMonoline == true) {
                    if (isPersian) "صدا قطع شد (در انتظار واکنش شما)" else "Audio Muted (Awaiting Action)"
                } else {
                    if (isPersian) "🔕 صدا قطع شد (در انتظار واکنش شما)" else "🔕 Audio Muted (Awaiting Action)"
                }
                currentPalette?.let { p ->
                    mv.setTextColor(p.muteDisabledText)
                    mv.background = makeRoundedDrawable(p.muteDisabledBg, p.muteDisabledBorder, 1.2f, 14f)
                }
                mv.alpha = 0.78f
            }
        } catch (e: Exception) {
        }
        try {
            val broadcastIntent = Intent(this, NotificationDismissReceiver::class.java)
            broadcastIntent.putExtra(LocalNotificationManager.NOTIFICATION_INTENT_KEY, notificationId)
            broadcastIntent.putExtra(LocalNotificationManager.ACTION_INTENT_KEY, "mute_after_1m")
            broadcastIntent.putExtra("yaad_schedule_15m_repeat", true)
            if (sourceJson != null) {
                broadcastIntent.putExtra(LocalNotificationManager.NOTIFICATION_OBJ_INTENT_KEY, sourceJson)
            }
            sendBroadcast(broadcastIntent)
        } catch (e: Exception) {
        }
    }

    private fun startOneMinuteCountdown(initialDurationMs: Long = 60_000L) {
        countDownTimer?.cancel()
        val safeDurationMs = initialDurationMs.coerceIn(5_000L, 60_000L)
        remainingCountdownMillis = safeDurationMs
        countDownTimer = object : CountDownTimer(safeDurationMs, 1_000L) {
            override fun onTick(millisUntilFinished: Long) {
                remainingCountdownMillis = millisUntilFinished
                val secs = ((millisUntilFinished + 999L) / 1000L).toInt().coerceIn(0, 60)
                val formatted = String.format("00:%02d", secs)
                timerTextView?.text = if (isPersian) toPersianDigits(formatted) else formatted
                val trackWidth = progressTrackView?.width ?: 0
                if (trackWidth > 0) {
                    val newWidth = ((millisUntilFinished.toFloat() / 60_000f) * trackWidth).toInt().coerceAtLeast(0)
                    val lp = progressFillView?.layoutParams
                    if (lp != null) {
                        lp.width = newWidth
                        progressFillView?.layoutParams = lp
                    }
                }
            }

            override fun onFinish() {
                remainingCountdownMillis = 0L
                // Only mute the alarm audio after 60 seconds; NEVER close the full-screen Activity until the user reacts!
                muteReminderAudioOnly()
            }
        }.start()
    }

    private fun stopGeofenceAlertIfNeeded(cancelStatusBarNotif: Boolean, stopOperationCompletely: Boolean = false) {
        if (!isGeofencePopup) return
        try {
            if (stopOperationCompletely) {
                YaadGeofenceService.stopGeofenceOperationForItem(
                    this,
                    geofenceItemId,
                    if (cancelStatusBarNotif) notificationId else Int.MIN_VALUE
                )
            } else {
                YaadGeofenceService.stopGeofenceAudio(
                    this,
                    if (cancelStatusBarNotif) notificationId else Int.MIN_VALUE
                )
            }
        } catch (e: Exception) {
        }
    }

    private fun formatGeofenceSnoozeLabel(minutes: Int): String {
        val safeMins = minutes.coerceIn(5, 120)
        return if (isPersian) {
            "⏱ الان نه (\${toPersianDigits(safeMins.toString())} دقیقه)"
        } else {
            "⏱ Not Now (\${safeMins}m Snooze)"
        }
    }

    private fun formatTimedSnoozeLabel(minutes: Int): String {
        val safeMins = minutes.coerceIn(5, 120)
        return if (isPersian) {
            "⏱ تعویق \${toPersianDigits(safeMins.toString())} دقیقه"
        } else {
            "⏱ Snooze \${safeMins}m"
        }
    }

    private fun formatBundledBatchSnoozeLabel(minutes: Int): String {
        val safeMins = minutes.coerceIn(5, 120)
        return if (isPersian) {
            "⏱ تعویق همه (\${toPersianDigits(safeMins.toString())} دقیقه)"
        } else {
            "⏱ Snooze All \${safeMins}m"
        }
    }

    private fun performSnoozeGeofenceAction(snoozeMinutes: Int = selectedGeofenceSnoozeMinutes) {
        val safeDurationMs = snoozeMinutes.coerceIn(5, 120) * 60_000L
        isMinimizedToFloatingBubble = false
        isMinimizedBubbleState = false
        countDownTimer?.cancel()
        stopPulseAnimators()
        releaseScreenWakeLock()
        clearSuspendedGeofenceIfMatching(geofenceItemId)
        try {
            YaadGeofenceService.setGeofenceItemMinimizedState(this, geofenceItemId, false, notifyWebView = true)
            YaadGeofenceService.snoozeGeofenceItemForPassingThrough(
                this,
                geofenceItemId,
                safeDurationMs,
                notificationId
            )
        } catch (e: Exception) {
        }
        finish()
        overridePendingTransition(0, 0)
    }

    private fun performBackgroundAction(actionId: String, snoozeMinutes: Int = 5) {
        countDownTimer?.cancel()
        stopPulseAnimators()
        releaseScreenWakeLock()
        clearSuspendedPopupForNotification(this, notificationId)
        if (isGeofencePopup) {
            clearSuspendedGeofenceIfMatching(geofenceItemId)
            if (actionId == "snooze") {
                performSnoozeGeofenceAction()
                return
            }
            stopGeofenceAlertIfNeeded(
                cancelStatusBarNotif = (actionId == "done"),
                stopOperationCompletely = (actionId == "done")
            )
            finish()
            overridePendingTransition(0, 0)
            return
        }
        markNotificationRecentlyHandled(notificationId)
        stopAllTimedReminderAudio(this)
        try {
            val broadcastIntent = Intent(this, NotificationDismissReceiver::class.java)
            broadcastIntent.putExtra(LocalNotificationManager.NOTIFICATION_INTENT_KEY, notificationId)
            broadcastIntent.putExtra(LocalNotificationManager.ACTION_INTENT_KEY, actionId)
            if (actionId == "snooze") {
                broadcastIntent.putExtra("yaad_snooze_minutes", snoozeMinutes.coerceIn(5, 120))
            }
            if (sourceJson != null) {
                broadcastIntent.putExtra(LocalNotificationManager.NOTIFICATION_OBJ_INTENT_KEY, sourceJson)
            }
            sendBroadcast(broadcastIntent)
        } catch (e: Exception) {
        }
        finish()
        overridePendingTransition(0, 0)
    }

    private fun ensureTransitionBackdropView() {
        if (hasContentViewSet) return
        try {
            hasContentViewSet = true
            window.clearFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND)
            window.setDimAmount(0f)
            val v = View(this)
            v.setBackgroundColor(Color.parseColor("#07070D"))
            setContentView(v)
        } catch (e: Exception) {
        }
    }

    private fun finishAfterHandoff() {
        try {
            window.clearFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND)
            window.setDimAmount(0f)
        } catch (e: Exception) {
        }
        releaseScreenWakeLock()
        uiHandler.postDelayed({
            try {
                if (!isFinishing && !isDestroyed) {
                    finish()
                    overridePendingTransition(0, 0)
                }
            } catch (e: Exception) {
            }
        }, 180L)
    }

    private fun runAfterKeyguardUnlockIfNeeded(isDirectTrampoline: Boolean, onReady: () -> Unit) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val km = getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager
                if (km != null && km.isKeyguardLocked) {
                    km.requestDismissKeyguard(
                        this,
                        object : KeyguardManager.KeyguardDismissCallback() {
                            override fun onDismissSucceeded() {
                                runOnUiThread {
                                    if (!isFinishing && !isDestroyed) {
                                        onReady()
                                    }
                                }
                            }

                            override fun onDismissCancelled() {
                                runOnUiThread {
                                    if (isDirectTrampoline && !isFinishing && !isDestroyed) {
                                        finishAfterHandoff()
                                    }
                                }
                            }

                            override fun onDismissError() {
                                runOnUiThread {
                                    if (!isFinishing && !isDestroyed) {
                                        onReady()
                                    }
                                }
                            }
                        }
                    )
                    return
                }
            }
        } catch (e: Exception) {
        }
        onReady()
    }

    private fun buildMainActivityLaunchIntent(actionId: String): Intent? {
        return try {
            val intent = packageManager.getLaunchIntentForPackage(packageName)
                ?: Intent().apply {
                    setClassName(packageName, "\$packageName.MainActivity")
                }
            intent.action = Intent.ACTION_MAIN
            intent.addCategory(Intent.CATEGORY_LAUNCHER)
            intent.flags = Intent.FLAG_ACTIVITY_NEW_TASK or
                Intent.FLAG_ACTIVITY_SINGLE_TOP or
                Intent.FLAG_ACTIVITY_CLEAR_TOP
            intent.putExtra(LocalNotificationManager.NOTIFICATION_INTENT_KEY, notificationId)
            intent.putExtra(LocalNotificationManager.ACTION_INTENT_KEY, actionId)
            if (sourceJson != null) {
                intent.putExtra(LocalNotificationManager.NOTIFICATION_OBJ_INTENT_KEY, sourceJson)
            }
            intent.putExtra("yaad_from_popup", true)
            intent
        } catch (e: Exception) {
            null
        }
    }

    private fun performDirectionsAction(isDirectTrampoline: Boolean = false) {
        countDownTimer?.cancel()
        stopPulseAnimators()
        YaadGeofenceService.pauseGeofenceItemTemporarily(
            this,
            geofenceItemId,
            30 * 60_000L,
            notificationId
        )
        try {
            if (notificationId != Int.MIN_VALUE) {
                NotificationManagerCompat.from(this).cancel(notificationId)
            }
        } catch (e: Exception) {
        }
        runAfterKeyguardUnlockIfNeeded(isDirectTrampoline) {
            YaadGeofenceService.launchGoogleMapsDirections(
                this,
                targetLatitude,
                targetLongitude,
                cleanLocationTitle
            )
            finishAfterHandoff()
        }
    }

    private fun performTapOpenTimelineAction() {
        countDownTimer?.cancel()
        stopPulseAnimators()
        if (isGeofencePopup) {
            stopGeofenceAlertIfNeeded(cancelStatusBarNotif = true)
        } else {
            stopAllTimedReminderAudio(this)
        }
        try {
            val broadcastIntent = Intent(this, NotificationDismissReceiver::class.java)
            broadcastIntent.putExtra(LocalNotificationManager.NOTIFICATION_INTENT_KEY, notificationId)
            broadcastIntent.putExtra(LocalNotificationManager.ACTION_INTENT_KEY, "mute_after_1m")
            if (sourceJson != null) {
                broadcastIntent.putExtra(LocalNotificationManager.NOTIFICATION_OBJ_INTENT_KEY, sourceJson)
            }
            sendBroadcast(broadcastIntent)
        } catch (e: Exception) {
        }

        val dataJson = JSObject()
        dataJson.put("actionId", "tap")
        dataJson.put("actionTimestamp", System.currentTimeMillis())
        if (requestJson != null) {
            dataJson.put("notification", requestJson)
        }

        runAfterKeyguardUnlockIfNeeded(isDirectTrampoline = false) {
            val launchIntent = buildMainActivityLaunchIntent("tap")
            if (launchIntent != null) {
                try {
                    startActivity(launchIntent)
                } catch (e: Exception) {
                    LocalNotificationsPlugin.queueBackgroundAction(this, dataJson)
                }
            } else {
                LocalNotificationsPlugin.queueBackgroundAction(this, dataJson)
            }
            finishAfterHandoff()
        }
    }

    private fun performEditAction(isDirectTrampoline: Boolean = false) {
        countDownTimer?.cancel()
        stopPulseAnimators()
        if (isGeofencePopup) {
            YaadGeofenceService.pauseGeofenceItemTemporarily(
                this,
                geofenceItemId,
                30 * 60_000L,
                notificationId
            )
        } else {
            markNotificationRecentlyHandled(notificationId)
            stopAllTimedReminderAudio(this)
        }
        try {
            if (notificationId != Int.MIN_VALUE) {
                NotificationManagerCompat.from(this).cancel(notificationId)
                val alarmManager = getSystemService(Context.ALARM_SERVICE) as AlarmManager
                val muteIntent = Intent(this, NotificationDismissReceiver::class.java)
                var flags = PendingIntent.FLAG_NO_CREATE
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    flags = flags or PendingIntent.FLAG_MUTABLE
                }
                val mutePi = PendingIntent.getBroadcast(this, notificationId + 500000, muteIntent, flags)
                if (mutePi != null) {
                    alarmManager.cancel(mutePi)
                    mutePi.cancel()
                }
            }
        } catch (e: Exception) {
        }

        val dataJson = JSObject()
        dataJson.put("actionId", "edit")
        dataJson.put("actionTimestamp", System.currentTimeMillis())
        if (requestJson != null) {
            dataJson.put("notification", requestJson)
        }

        runAfterKeyguardUnlockIfNeeded(isDirectTrampoline) {
            val launchIntent = buildMainActivityLaunchIntent("edit")
            if (launchIntent != null) {
                try {
                    startActivity(launchIntent)
                } catch (e: Exception) {
                    LocalNotificationsPlugin.queueBackgroundAction(this, dataJson)
                }
            } else {
                LocalNotificationsPlugin.queueBackgroundAction(this, dataJson)
            }
            finishAfterHandoff()
        }
    }

    override fun onDestroy() {
        unregisterCallInterceptionListeners()
        countDownTimer?.cancel()
        stopPulseAnimators()
        releaseScreenWakeLock()
        if (!isGeofencePopup) {
            stopAllTimedReminderAudio(this)
        }
        val keepingFloatingOverlay = isMinimizedBubbleState && (overlayBubbleRootView != null || isOverlayHiddenForForegroundApp)
        if (activeInstance?.get() === this) {
            activeInstance = null
            if (!keepingFloatingOverlay) {
                isMinimizedBubbleState = false
                if (!isYieldingForPhoneCall) {
                    activeBundledTimedReminders.clear()
                }
            }
        }
        super.onDestroy()
    }

    companion object {
        private const val CALL_SUSPEND_PREFS = "YAAD_CALL_SUSPEND_PREFS"
        const val ACTION_ALARM_CLOCK_LAUNCH_POPUP = "com.capacitorjs.plugins.localnotifications.ALARM_CLOCK_LAUNCH_POPUP"
        const val SCREEN_ON_KEEP_AWAKE_MS = 60_000L          // 1 minute keep-awake when screen is ON (in Android launcher, other apps, or lockscreen)
        const val TIMED_SCREEN_OFF_KEEP_AWAKE_MS = 65_000L   // 65 seconds keep-awake for timed reminders when screen is OFF
        const val SCREEN_OFF_KEEP_AWAKE_MS = 21 * 60_000L   // 21 minutes keep-awake when screen is OFF (geofence)
        private var activeInstance: WeakReference<YaadAlarmPopupActivity>? = null
        private var activeNotificationId: Int = Int.MIN_VALUE
        private val activeBundledTimedReminders = java.util.LinkedHashMap<Int, JSObject>()
        @Volatile
        private var isMinimizedBubbleState: Boolean = false
        @Volatile
        private var pendingAlarmClockTriggerAtMs: Long = 0L
        @Volatile
        private var pendingAlarmClockNotifId: Int = Int.MIN_VALUE

        @Volatile
        private var overlayBubbleRootView: View? = null
        @Volatile
        private var overlayBubbleDistanceTv: TextView? = null
        @Volatile
        private var overlayBubbleLp: WindowManager.LayoutParams? = null
        @Volatile
        private var overlayNotifId: Int = Int.MIN_VALUE
        @Volatile
        private var overlaySourceJson: String? = null
        @Volatile
        private var overlayIsGeofence: Boolean = false
        @Volatile
        private var overlayIsSub10m: Boolean = false
        @Volatile
        private var overlayGeofenceItemId: String = ""
        @Volatile
        private var overlayReminderId: String = ""
        @Volatile
        private var overlayIsPersian: Boolean = true
        @Volatile
        private var overlayAccentColor: Int = Color.parseColor("#10B981")
        @Volatile
        private var overlayDistanceMeters: Int = 0
        @Volatile
        private var overlayBundledCount: Int = 1
        @Volatile
        private var savedBubbleX: Int = -1
        @Volatile
        private var savedBubbleY: Int = -1
        @Volatile
        private var isOverlayHiddenForForegroundApp: Boolean = false
        private val recentlyHandledNotifMap = java.util.concurrent.ConcurrentHashMap<Int, Long>()
        @Volatile
        private var timedPopupMediaPlayer: MediaPlayer? = null
        @Volatile
        private var timedPopupVibrator: Vibrator? = null
        @Volatile
        private var timedPopupAudioNotifId: Int = Int.MIN_VALUE

        fun markNotificationRecentlyHandled(notificationId: Int) {
            if (notificationId != Int.MIN_VALUE) {
                recentlyHandledNotifMap[notificationId] = System.currentTimeMillis()
            }
        }

        fun wasNotificationRecentlyHandled(notificationId: Int): Boolean {
            if (notificationId == Int.MIN_VALUE) return false
            val ts = recentlyHandledNotifMap[notificationId] ?: return false
            return (System.currentTimeMillis() - ts) < 30_000L
        }

        fun stopAllTimedReminderAudio(context: Context? = null) {
            timedPopupAudioNotifId = Int.MIN_VALUE
            try {
                timedPopupMediaPlayer?.let { mp ->
                    try {
                        if (mp.isPlaying) {
                            mp.stop()
                        }
                    } catch (e: Exception) {
                    }
                    try {
                        mp.release()
                    } catch (e: Exception) {
                    }
                }
            } catch (e: Exception) {
            } finally {
                timedPopupMediaPlayer = null
            }
            try {
                timedPopupVibrator?.cancel()
            } catch (e: Exception) {
            } finally {
                timedPopupVibrator = null
            }
            if (context != null) {
                try {
                    @Suppress("DEPRECATION")
                    val vib = context.applicationContext.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
                    vib?.cancel()
                } catch (e: Exception) {
                }
            }
        }

        fun startTimedReminderAudioForPopup(
            context: Context,
            extraObj: org.json.JSONObject?,
            channelIdStr: String,
            targetNotifId: Int
        ) {
            val appCtx = context.applicationContext
            if (isPhoneCallActiveOrRinging(appCtx)) return
            if (timedPopupAudioNotifId == targetNotifId && timedPopupMediaPlayer?.isPlaying == true) {
                return
            }
            stopAllTimedReminderAudio(appCtx)
            LocalNotificationsPlugin.stopActiveMediaPlayer()

            val volume = (extraObj?.optDouble("volume", 0.85) ?: 0.85).toFloat().coerceIn(0f, 1f)
            val vibrationEnabled = (extraObj?.optBoolean("vibrationEnabled", true) ?: true) &&
                !channelIdStr.endsWith("_novib") &&
                channelIdStr != "yaad_channel_v3_silent"
            val isSilent = volume <= 0.01f ||
                channelIdStr == "yaad_channel_v3_silent" ||
                channelIdStr == "yaad_channel_v2_silent" ||
                channelIdStr == "yaad_channel_v3_vibrate_only" ||
                channelIdStr == "yaad_channel_v7_timed_shade"

            timedPopupAudioNotifId = targetNotifId

            if (!isSilent) {
                val rawSoundFromExtra = extraObj?.optString("sound", "") ?: ""
                val soundFromChannel = if (channelIdStr.startsWith("yaad_channel_v3_")) {
                    channelIdStr.removePrefix("yaad_channel_v3_").removeSuffix("_novib")
                } else {
                    ""
                }
                val resolvedSound = rawSoundFromExtra.ifEmpty { soundFromChannel }.ifEmpty { "digital_beep" }
                val cleanName = resolvedSound.replace("-", "_").substringBeforeLast(".")
                try {
                    val mp = MediaPlayer()
                    try {
                        val attrs = AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                            .build()
                        mp.setAudioAttributes(attrs)
                        var dataSourceSet = false
                        val resId = appCtx.resources.getIdentifier(cleanName, "raw", appCtx.packageName)
                        if (resId != 0) {
                            val afd = appCtx.resources.openRawResourceFd(resId)
                            mp.setDataSource(afd.fileDescriptor, afd.startOffset, afd.length)
                            afd.close()
                            dataSourceSet = true
                        } else {
                            try {
                                val afd = appCtx.assets.openFd("public/\$cleanName.wav")
                                mp.setDataSource(afd.fileDescriptor, afd.startOffset, afd.length)
                                afd.close()
                                dataSourceSet = true
                            } catch (e: Exception) {
                            }
                            if (!dataSourceSet) {
                                val fallbackUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
                                    ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM)
                                if (fallbackUri != null) {
                                    mp.setDataSource(appCtx, fallbackUri)
                                    dataSourceSet = true
                                }
                            }
                        }
                        if (dataSourceSet) {
                            mp.setVolume(volume, volume)
                            mp.isLooping = true
                            mp.prepare()
                            mp.start()
                            timedPopupMediaPlayer = mp
                        } else {
                            mp.release()
                        }
                    } catch (innerErr: Exception) {
                        try { mp.release() } catch (_: Exception) {}
                    }
                } catch (e: Exception) {
                }
            }

            if (vibrationEnabled) {
                try {
                    @Suppress("DEPRECATION")
                    val vib = appCtx.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
                    if (vib != null && vib.hasVibrator()) {
                        val pattern = longArrayOf(0L, 450L, 250L, 450L, 900L)
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                            val effect = VibrationEffect.createWaveform(pattern, 0)
                            val vibAttrs = AudioAttributes.Builder()
                                .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                                .build()
                            @Suppress("DEPRECATION")
                            vib.vibrate(effect, vibAttrs)
                        } else {
                            @Suppress("DEPRECATION")
                            vib.vibrate(pattern, 0)
                        }
                        timedPopupVibrator = vib
                    }
                } catch (e: Exception) {
                }
            }
        }

        fun isShowingAnyPopup(): Boolean {
            val act = activeInstance?.get() ?: return false
            return !act.isFinishing && !act.isDestroyed
        }

        fun isMinimizedBubbleActive(): Boolean {
            return isMinimizedBubbleState && (isShowingAnyPopup() || overlayBubbleRootView != null || isOverlayHiddenForForegroundApp)
        }

        fun canDrawSystemOverlays(context: Context): Boolean {
            return false
        }

        fun hasActiveFloatingOverlay(geofenceOnly: Boolean = false): Boolean {
            val hasOverlay = overlayBubbleRootView != null || isOverlayHiddenForForegroundApp
            if (!hasOverlay) return false
            return if (geofenceOnly) overlayIsGeofence else true
        }

        private fun dpStatic(context: Context, value: Float): Int {
            return TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_DIP,
                value,
                context.resources.displayMetrics
            ).toInt()
        }

        private fun toPersianStatic(input: String): String {
            val persian = charArrayOf('۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹')
            val sb = StringBuilder(input.length)
            for (ch in input) {
                if (ch in '0'..'9') {
                    sb.append(persian[ch - '0'])
                } else {
                    sb.append(ch)
                }
            }
            return sb.toString()
        }

        private fun makeRoundedStatic(context: Context, bgColor: Int, borderColor: Int, strokeDp: Float, radiusDp: Float): GradientDrawable {
            val gd = GradientDrawable()
            gd.shape = GradientDrawable.RECTANGLE
            gd.setColor(bgColor)
            gd.cornerRadius = dpStatic(context, radiusDp).toFloat()
            if (strokeDp > 0f) {
                gd.setStroke(dpStatic(context, strokeDp), borderColor)
            }
            return gd
        }

        private fun makeOvalStatic(context: Context, bgColor: Int, borderColor: Int, strokeDp: Float): GradientDrawable {
            val gd = GradientDrawable()
            gd.shape = GradientDrawable.OVAL
            gd.setColor(bgColor)
            if (strokeDp > 0f) {
                gd.setStroke(dpStatic(context, strokeDp), borderColor)
            }
            return gd
        }

        private fun formatOverlayLabelStatic(
            isGeo: Boolean,
            distMeters: Int,
            bundledCount: Int,
            persian: Boolean
        ): String {
            if (isGeo) {
                val safeDist = distMeters.coerceAtLeast(0)
                val distText = if (persian) toPersianStatic(safeDist.toString()) else safeDist.toString()
                return if (persian) "\$distText متر" else "\$distText m"
            }
            if (bundledCount >= 2) {
                val cntText = if (persian) toPersianStatic(bundledCount.toString()) else bundledCount.toString()
                return if (persian) "\$cntText یادآور" else "\$cntText Alarms"
            }
            return if (persian) "یادآور" else "Alert"
        }

        private fun removeOverlayViewOnMain(appCtx: Context) {
            val existing = overlayBubbleRootView
            overlayBubbleRootView = null
            overlayBubbleDistanceTv = null
            overlayBubbleLp = null
            if (existing != null) {
                try {
                    val wm = appCtx.getSystemService(Context.WINDOW_SERVICE) as? WindowManager
                    wm?.removeViewImmediate(existing)
                } catch (e: Exception) {
                    try {
                        val wm = appCtx.getSystemService(Context.WINDOW_SERVICE) as? WindowManager
                        wm?.removeView(existing)
                    } catch (ignore: Exception) {
                    }
                }
            }
        }

        fun showFloatingOverlayBubble(
            context: Context,
            notifId: Int,
            srcJson: String?,
            isGeofence: Boolean,
            isSub10m: Boolean,
            geoItemId: String,
            remId: String,
            persian: Boolean,
            accentColor: Int,
            distanceMeters: Int,
            bundledCount: Int = 1
        ): Boolean {
            return false
        }

        fun hideFloatingOverlayBubble(context: Context? = null, clearState: Boolean = true) {
            val appCtx = context?.applicationContext ?: callMonitorAppContext ?: return
            if (clearState) {
                isOverlayHiddenForForegroundApp = false
                overlayNotifId = Int.MIN_VALUE
                overlaySourceJson = null
                overlayGeofenceItemId = ""
                overlayReminderId = ""
            }
            callMonitorHandler.post {
                removeOverlayViewOnMain(appCtx)
            }
        }

        fun setFloatingOverlayHiddenForInApp(context: Context, hidden: Boolean) {
            val appCtx = context.applicationContext
            if (hidden) {
                if (overlayBubbleRootView != null) {
                    isOverlayHiddenForForegroundApp = true
                    callMonitorHandler.post {
                        removeOverlayViewOnMain(appCtx)
                    }
                }
            } else {
                restoreFloatingOverlayOnBackground(appCtx)
            }
        }

        fun restoreFloatingOverlayOnBackground(context: Context) {
            val appCtx = context.applicationContext
            if (
                isMinimizedBubbleState &&
                isOverlayHiddenForForegroundApp &&
                overlayBubbleRootView == null &&
                overlayNotifId != Int.MIN_VALUE &&
                canDrawSystemOverlays(appCtx)
            ) {
                if (overlayIsGeofence && !YaadGeofenceService.isGeofenceItemMinimized(appCtx, overlayGeofenceItemId)) {
                    isMinimizedBubbleState = false
                    isOverlayHiddenForForegroundApp = false
                    return
                }
                showFloatingOverlayBubble(
                    context = appCtx,
                    notifId = overlayNotifId,
                    srcJson = overlaySourceJson,
                    isGeofence = overlayIsGeofence,
                    isSub10m = overlayIsSub10m,
                    geoItemId = overlayGeofenceItemId,
                    remId = overlayReminderId,
                    persian = overlayIsPersian,
                    accentColor = overlayAccentColor,
                    distanceMeters = overlayDistanceMeters,
                    bundledCount = overlayBundledCount
                )
            }
        }

        private fun expandFromFloatingOverlay(context: Context) {
            val appCtx = context.applicationContext
            val targetNotifId = overlayNotifId
            val targetSrcJson = overlaySourceJson
            val wasGeo = overlayIsGeofence
            val targetGeoId = overlayGeofenceItemId
            isMinimizedBubbleState = false
            isOverlayHiddenForForegroundApp = false
            if (wasGeo) {
                try {
                    YaadGeofenceService.setGeofenceItemMinimizedState(appCtx, targetGeoId, false, notifyWebView = true)
                } catch (e: Exception) {
                }
            }
            if (targetNotifId != Int.MIN_VALUE) {
                launch(
                    appCtx,
                    targetNotifId,
                    targetSrcJson,
                    wakeScreenOnce = false,
                    forceExpandPopup = true
                )
            }
            callMonitorHandler.postDelayed({
                hideFloatingOverlayBubble(appCtx, clearState = true)
            }, 250L)
        }

        private fun closeFromFloatingOverlay(context: Context) {
            val appCtx = context.applicationContext
            val wasGeo = overlayIsGeofence
            val targetGeoId = overlayGeofenceItemId
            val targetRemId = overlayReminderId
            val targetNotifId = overlayNotifId
            val targetSrcJson = overlaySourceJson
            isMinimizedBubbleState = false
            hideFloatingOverlayBubble(appCtx, clearState = true)
            if (wasGeo) {
                try {
                    YaadGeofenceService.setGeofenceItemMinimizedState(appCtx, targetGeoId, false, notifyWebView = true)
                    YaadGeofenceService.acknowledgeGeofenceItemForCycle(
                        appCtx,
                        targetGeoId,
                        targetNotifId,
                        notifyWebView = true,
                        acknowledgeAllActive = true
                    )
                } catch (e: Exception) {
                }
            } else {
                try {
                    YaadGeofenceService.notifyTimedAlarmClosedOutsideApp(appCtx, targetRemId.ifEmpty { "*" })
                    val idsToStop = ArrayList<Pair<Int, String?>>()
                    if (activeBundledTimedReminders.isNotEmpty()) {
                        for ((itemNotifId, itemJson) in activeBundledTimedReminders.entries.toList()) {
                            idsToStop.add(Pair(itemNotifId, itemJson.toString()))
                        }
                        activeBundledTimedReminders.clear()
                    } else if (targetNotifId != Int.MIN_VALUE) {
                        idsToStop.add(Pair(targetNotifId, targetSrcJson))
                    }
                    for ((nId, sJson) in idsToStop) {
                        val bIntent = Intent(appCtx, NotificationDismissReceiver::class.java).apply {
                            putExtra(LocalNotificationManager.NOTIFICATION_INTENT_KEY, nId)
                            putExtra(LocalNotificationManager.ACTION_INTENT_KEY, "stop")
                            if (sJson != null) {
                                putExtra(LocalNotificationManager.NOTIFICATION_OBJ_INTENT_KEY, sJson)
                            }
                        }
                        appCtx.sendBroadcast(bIntent)
                    }
                } catch (e: Exception) {
                }
            }
        }

        fun isScreenCurrentlyInteractive(context: Context): Boolean {
            return try {
                val pm = context.getSystemService(Context.POWER_SERVICE) as? PowerManager
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.KITKAT_WATCH) {
                    pm?.isInteractive != false
                } else {
                    @Suppress("DEPRECATION")
                    pm?.isScreenOn != false
                }
            } catch (e: Exception) {
                true
            }
        }

        /**
         * Creates an Activity PendingIntent with Android 14+ (API 34/35) BAL (Background Activity Launch)
         * creator and sender privileges explicitly enabled so fullScreenIntent, Notification contentIntent,
         * and AlarmClock showIntent can always launch YaadAlarmPopupActivity from outside the app.
         */
        fun createBalAllowedActivityPendingIntent(
            context: Context,
            requestCode: Int,
            intent: Intent,
            flags: Int
        ): PendingIntent {
            if (Build.VERSION.SDK_INT >= 34) {
                try {
                    val opts = android.app.ActivityOptions.makeBasic()
                    try {
                        val creatorMethod = android.app.ActivityOptions::class.java.getMethod(
                            "setPendingIntentCreatorBackgroundActivityStartMode",
                            Int::class.javaPrimitiveType
                        )
                        creatorMethod.invoke(opts, 1) // MODE_BACKGROUND_ACTIVITY_START_ALLOWED = 1
                    } catch (ignore: Exception) {
                    }
                    try {
                        val senderMethod = android.app.ActivityOptions::class.java.getMethod(
                            "setPendingIntentBackgroundActivityStartMode",
                            Int::class.javaPrimitiveType
                        )
                        senderMethod.invoke(opts, 1) // MODE_BACKGROUND_ACTIVITY_START_ALLOWED = 1
                    } catch (ignore: Exception) {
                    }
                    return PendingIntent.getActivity(context, requestCode, intent, flags, opts.toBundle())
                } catch (e: Exception) {
                }
            }
            return PendingIntent.getActivity(context, requestCode, intent, flags)
        }

        private fun attachTemporaryOverlayBridgeWindowIfPermitted(context: Context) {
            // Disabled: SYSTEM_ALERT_WINDOW permission removed for Play/Bazaar/Myket compliance
        }

        fun launchFromAlarmBroadcast(context: Context, broadcastIntent: Intent) {
            try {
                pendingAlarmClockTriggerAtMs = 0L
                val notifId = broadcastIntent.getIntExtra(LocalNotificationManager.NOTIFICATION_INTENT_KEY, Int.MIN_VALUE)
                if (notifId == Int.MIN_VALUE) return
                val srcJson = broadcastIntent.getStringExtra(LocalNotificationManager.NOTIFICATION_OBJ_INTENT_KEY)
                val wakeOnce = broadcastIntent.getBooleanExtra("yaad_wake_screen_once", true)
                val wasScreenOff = broadcastIntent.getBooleanExtra("yaad_launched_from_screen_off", false)
                val keepAwakeMs = broadcastIntent.getLongExtra(
                    "yaad_keep_screen_on_duration_ms",
                    if (wasScreenOff) SCREEN_OFF_KEEP_AWAKE_MS else SCREEN_ON_KEEP_AWAKE_MS
                )
                val remMs = broadcastIntent.getLongExtra("yaad_resume_remaining_ms", 60_000L)
                val audioMuted = broadcastIntent.getBooleanExtra("yaad_resume_audio_muted", false)

                if (isShowingAnyPopup() && activeNotificationId == notifId) {
                    return
                }

                if (wakeOnce) {
                    try {
                        val pm = context.getSystemService(Context.POWER_SERVICE) as? PowerManager
                        if (pm != null) {
                            @Suppress("DEPRECATION")
                            val wl = pm.newWakeLock(
                                PowerManager.SCREEN_BRIGHT_WAKE_LOCK or
                                    PowerManager.ACQUIRE_CAUSES_WAKEUP or
                                    PowerManager.ON_AFTER_RELEASE,
                                "yaad:alarmBroadcastWakeLock"
                            )
                            wl.setReferenceCounted(false)
                            wl.acquire(keepAwakeMs)
                        }
                    } catch (e: Exception) {
                    }
                }

                val actIntent = Intent(context, YaadAlarmPopupActivity::class.java).apply {
                    flags = Intent.FLAG_ACTIVITY_NEW_TASK or
                        Intent.FLAG_ACTIVITY_SINGLE_TOP or
                        Intent.FLAG_ACTIVITY_CLEAR_TOP or
                        Intent.FLAG_ACTIVITY_EXCLUDE_FROM_RECENTS or
                        Intent.FLAG_ACTIVITY_NO_USER_ACTION
                    putExtra(LocalNotificationManager.NOTIFICATION_INTENT_KEY, notifId)
                    putExtra("yaad_wake_screen_once", wakeOnce)
                    putExtra("yaad_launched_from_screen_off", wasScreenOff)
                    putExtra("yaad_keep_screen_on_duration_ms", keepAwakeMs)
                    putExtra("yaad_resume_remaining_ms", remMs)
                    putExtra("yaad_resume_audio_muted", audioMuted)
                    if (srcJson != null) {
                        putExtra(LocalNotificationManager.NOTIFICATION_OBJ_INTENT_KEY, srcJson)
                    }
                }
                attachTemporaryOverlayBridgeWindowIfPermitted(context)
                try {
                    context.startActivity(actIntent)
                } catch (e: Exception) {
                }
                try {
                    var piFlags = PendingIntent.FLAG_UPDATE_CURRENT
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                        piFlags = piFlags or PendingIntent.FLAG_IMMUTABLE
                    }
                    val pi = createBalAllowedActivityPendingIntent(context, notifId + 760000, actIntent, piFlags)
                    if (Build.VERSION.SDK_INT >= 34) {
                        val opts = android.app.ActivityOptions.makeBasic()
                        try {
                            val method = android.app.ActivityOptions::class.java.getMethod(
                                "setPendingIntentBackgroundActivityStartMode",
                                Int::class.javaPrimitiveType
                            )
                            method.invoke(opts, 1)
                        } catch (ignore: Exception) {
                        }
                        pi.send(context, 0, null, null, null, null, opts.toBundle())
                    } else {
                        pi.send()
                    }
                } catch (e: Exception) {
                }
            } catch (e: Exception) {
            }
        }

        @Volatile
        internal var lastBroadcastCallActive: Boolean = false
        @Volatile
        private var isPopupSuspendedForCall: Boolean = false
        @Volatile
        private var suspendedNotifId: Int = Int.MIN_VALUE
        @Volatile
        private var suspendedSourceJson: String? = null
        @Volatile
        private var suspendedIsGeofence: Boolean = false
        @Volatile
        private var suspendedGeofenceItemId: String = ""
        @Volatile
        private var suspendedRemainingMs: Long = 60_000L
        @Volatile
        private var suspendedAudioMuted: Boolean = false
        private val suspendedBundledMap = java.util.LinkedHashMap<Int, JSObject>()

        private val callMonitorHandler = Handler(Looper.getMainLooper())
        private var callMonitorWakeLock: PowerManager.WakeLock? = null
        private var isCallMonitorRunning: Boolean = false
        private var consecutiveCallIdleTicks: Int = 0
        private var callMonitorAppContext: Context? = null

        @Volatile
        private var lastPhoneCallCheckTimeMs: Long = 0L
        @Volatile
        private var lastPhoneCallCachedResult: Boolean = false

        /**
         * Reliably detects whether the phone is currently ringing (incoming cellular or VoIP call)
         * or in an active phone/communication call across all Android versions without requiring runtime permissions.
         * Uses a short 1200ms cache to avoid excessive Binder IPC across main and audio threads.
         */
        fun isPhoneCallActiveOrRinging(context: Context): Boolean {
            if (lastBroadcastCallActive) return true
            val now = System.currentTimeMillis()
            if (now - lastPhoneCallCheckTimeMs < 1200L) {
                return lastPhoneCallCachedResult
            }
            var active = false
            try {
                val am = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
                if (am != null) {
                    val mode = am.mode
                    if (
                        mode == AudioManager.MODE_RINGTONE ||
                        mode == AudioManager.MODE_IN_CALL ||
                        mode == AudioManager.MODE_IN_COMMUNICATION ||
                        mode == 4 // AudioManager.MODE_CALL_SCREENING
                    ) {
                        active = true
                    }
                }
            } catch (e: Exception) {
            }

            val finalRes = active || lastBroadcastCallActive
            lastPhoneCallCachedResult = finalRes
            lastPhoneCallCheckTimeMs = now
            return finalRes
        }

        fun yieldActivePopupForPhoneCall(context: Context) {
            val appCtx = context.applicationContext
            if (overlayBubbleRootView != null || isOverlayHiddenForForegroundApp) {
                val wasGeo = overlayIsGeofence
                val nId = overlayNotifId
                val sJson = overlaySourceJson
                val gId = overlayGeofenceItemId
                hideFloatingOverlayBubble(appCtx, clearState = true)
                isMinimizedBubbleState = false
                if (wasGeo) {
                    suspendGeofencePopupForPhoneCall(appCtx, nId, sJson, gId)
                } else if (nId != Int.MIN_VALUE) {
                    suspendTimedReminderForPhoneCall(appCtx, nId, sJson, 60_000L, true)
                }
            }
            val act = activeInstance?.get() ?: return
            act.runOnUiThread {
                try {
                    if (!act.isFinishing && !act.isDestroyed) {
                        act.suspendAndYieldForIncomingCall()
                    }
                } catch (e: Exception) {
                }
            }
        }

        fun suspendGeofencePopupForPhoneCall(
            context: Context,
            notificationId: Int,
            sourceJson: String?,
            geofenceItemId: String
        ) {
            val appCtx = context.applicationContext
            isPopupSuspendedForCall = true
            suspendedIsGeofence = true
            suspendedNotifId = notificationId
            suspendedSourceJson = sourceJson
            suspendedGeofenceItemId = geofenceItemId
            try {
                appCtx.getSharedPreferences(CALL_SUSPEND_PREFS, Context.MODE_PRIVATE)
                    .edit()
                    .putBoolean("active", true)
                    .putBoolean("is_geofence", true)
                    .putInt("notif_id", notificationId)
                    .putString("source_json", sourceJson ?: "")
                    .putString("geofence_item_id", geofenceItemId)
                    .apply()
            } catch (e: Exception) {
            }
            try {
                YaadGeofenceService.pauseSonarForPhoneCall(appCtx)
            } catch (e: Exception) {
            }
            startCallEndMonitor(appCtx)
        }

        fun suspendTimedReminderForPhoneCall(
            context: Context,
            notificationId: Int,
            sourceJson: String?,
            remainingMs: Long = 60_000L,
            audioMuted: Boolean = false
        ) {
            val appCtx = context.applicationContext
            isPopupSuspendedForCall = true
            suspendedIsGeofence = false
            suspendedNotifId = notificationId
            suspendedSourceJson = sourceJson
            suspendedRemainingMs = remainingMs.coerceIn(5_000L, 60_000L)
            suspendedAudioMuted = audioMuted
            suspendedBundledMap.clear()
            suspendedBundledMap.putAll(activeBundledTimedReminders)

            // Cancel the 1m auto-mute alarm while call is in progress; we will reschedule the remaining time when the call ends
            try {
                if (notificationId != Int.MIN_VALUE) {
                    val alarmManager = appCtx.getSystemService(Context.ALARM_SERVICE) as? AlarmManager
                    val muteIntent = Intent(appCtx, NotificationDismissReceiver::class.java)
                    var flags = PendingIntent.FLAG_NO_CREATE
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                        flags = flags or PendingIntent.FLAG_MUTABLE
                    }
                    val mutePi = PendingIntent.getBroadcast(appCtx, notificationId + 500000, muteIntent, flags)
                    if (mutePi != null && alarmManager != null) {
                        alarmManager.cancel(mutePi)
                        mutePi.cancel()
                    }
                }
            } catch (e: Exception) {
            }

            try {
                appCtx.getSharedPreferences(CALL_SUSPEND_PREFS, Context.MODE_PRIVATE)
                    .edit()
                    .putBoolean("active", true)
                    .putBoolean("is_geofence", false)
                    .putInt("notif_id", notificationId)
                    .putString("source_json", sourceJson ?: "")
                    .putLong("remaining_ms", suspendedRemainingMs)
                    .putBoolean("audio_muted", audioMuted)
                    .apply()
            } catch (e: Exception) {
            }
            startCallEndMonitor(appCtx)
        }

        fun clearSuspendedPopupForNotification(context: Context?, notificationId: Int) {
            suspendedBundledMap.remove(notificationId)
            if (suspendedNotifId == notificationId || notificationId == Int.MIN_VALUE) {
                if (!suspendedIsGeofence && suspendedBundledMap.isNotEmpty()) {
                    val nextEntry = suspendedBundledMap.entries.first()
                    suspendedNotifId = nextEntry.key
                    suspendedSourceJson = nextEntry.value.toString()
                    return
                }
                isPopupSuspendedForCall = false
                suspendedNotifId = Int.MIN_VALUE
                suspendedSourceJson = null
                suspendedGeofenceItemId = ""
                if (context != null) {
                    try {
                        context.applicationContext
                            .getSharedPreferences(CALL_SUSPEND_PREFS, Context.MODE_PRIVATE)
                            .edit()
                            .clear()
                            .apply()
                    } catch (e: Exception) {
                    }
                }
            }
        }

        fun clearSuspendedGeofenceIfMatching(itemId: String) {
            val cleanTarget = itemId.removePrefix("loc_").removePrefix("rem_")
            val cleanSuspended = suspendedGeofenceItemId.removePrefix("loc_").removePrefix("rem_")
            if (
                suspendedIsGeofence &&
                (itemId.isEmpty() || suspendedGeofenceItemId.isEmpty() || cleanTarget == cleanSuspended)
            ) {
                isPopupSuspendedForCall = false
                suspendedNotifId = Int.MIN_VALUE
                suspendedSourceJson = null
                suspendedGeofenceItemId = ""
                callMonitorAppContext?.let { ctx ->
                    try {
                        ctx.getSharedPreferences(CALL_SUSPEND_PREFS, Context.MODE_PRIVATE)
                            .edit()
                            .clear()
                            .apply()
                    } catch (e: Exception) {
                    }
                }
            }
        }

        private val callMonitorRunnable = object : Runnable {
            override fun run() {
                val appCtx = callMonitorAppContext
                if (appCtx == null) {
                    isCallMonitorRunning = false
                    releaseCallMonitorWakeLock()
                    return
                }

                val callStillActive = isPhoneCallActiveOrRinging(appCtx)
                if (callStillActive) {
                    consecutiveCallIdleTicks = 0
                    yieldActivePopupForPhoneCall(appCtx)
                    callMonitorHandler.postDelayed(this, 400L)
                    return
                }

                consecutiveCallIdleTicks++
                // Wait 2 consecutive idle ticks (~800ms) so the transition from RINGING -> IN_CALL or InCallUI closing animation completes cleanly
                if (consecutiveCallIdleTicks < 2) {
                    callMonitorHandler.postDelayed(this, 400L)
                    return
                }

                isCallMonitorRunning = false
                consecutiveCallIdleTicks = 0
                releaseCallMonitorWakeLock()
                restoreSuspendedPopupAfterCall(appCtx)
            }
        }

        private fun startCallEndMonitor(context: Context) {
            val appCtx = context.applicationContext
            callMonitorAppContext = appCtx
            consecutiveCallIdleTicks = 0
            try {
                if (callMonitorWakeLock?.isHeld != true) {
                    val pm = appCtx.getSystemService(Context.POWER_SERVICE) as? PowerManager
                    if (pm != null) {
                        val wl = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "yaad:callRestoreMonitorWakeLock")
                        wl.setReferenceCounted(false)
                        wl.acquire(30 * 60_000L)
                        callMonitorWakeLock = wl
                    }
                }
            } catch (e: Exception) {
            }
            if (!isCallMonitorRunning) {
                isCallMonitorRunning = true
                callMonitorHandler.removeCallbacks(callMonitorRunnable)
                callMonitorHandler.postDelayed(callMonitorRunnable, 400L)
            }
        }

        private fun releaseCallMonitorWakeLock() {
            try {
                callMonitorWakeLock?.let { wl ->
                    if (wl.isHeld) wl.release()
                }
            } catch (e: Exception) {
            }
            callMonitorWakeLock = null
        }

        fun restoreSuspendedPopupAfterCall(context: Context) {
            val appCtx = context.applicationContext
            if (isPhoneCallActiveOrRinging(appCtx)) {
                startCallEndMonitor(appCtx)
                return
            }

            val prefs = appCtx.getSharedPreferences(CALL_SUSPEND_PREFS, Context.MODE_PRIVATE)
            val hasPrefsSuspended = prefs.getBoolean("active", false)
            if (!isPopupSuspendedForCall && !hasPrefsSuspended) {
                // Also check if YaadGeofenceService has an active unacknowledged geofence alert that was paused by the call
                YaadGeofenceService.restoreGeofenceAlertAfterPhoneCall(appCtx)
                return
            }

            val wasGeofence = if (isPopupSuspendedForCall) suspendedIsGeofence else prefs.getBoolean("is_geofence", false)
            val notifId = if (isPopupSuspendedForCall) suspendedNotifId else prefs.getInt("notif_id", Int.MIN_VALUE)
            val srcJson = if (isPopupSuspendedForCall) suspendedSourceJson else prefs.getString("source_json", null)
            val remMs = if (isPopupSuspendedForCall) suspendedRemainingMs else prefs.getLong("remaining_ms", 60_000L)
            val wasMuted = if (isPopupSuspendedForCall) suspendedAudioMuted else prefs.getBoolean("audio_muted", false)

            isPopupSuspendedForCall = false
            suspendedNotifId = Int.MIN_VALUE
            suspendedSourceJson = null
            suspendedGeofenceItemId = ""
            try {
                prefs.edit().clear().apply()
            } catch (e: Exception) {
            }

            if (wasGeofence) {
                YaadGeofenceService.restoreGeofenceAlertAfterPhoneCall(appCtx)
                return
            }

            if (notifId == Int.MIN_VALUE || srcJson.isNullOrEmpty()) return

            // Verify timed reminder notification wasn't already dismissed/completed from status bar during the call
            var isStillActiveInStatusBar = false
            try {
                val nm = appCtx.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                if (nm != null) {
                    for (active in nm.activeNotifications) {
                        if (active.id == notifId || suspendedBundledMap.containsKey(active.id)) {
                            isStillActiveInStatusBar = true
                            break
                        }
                    }
                }
            } catch (e: Exception) {
                isStillActiveInStatusBar = true
            }

            val storage = NotificationStorage(appCtx)
            val savedNotif = storage.getSavedNotification(notifId.toString())
            if (!isStillActiveInStatusBar && (savedNotif == null || savedNotif.cancelled)) {
                suspendedBundledMap.clear()
                return
            }

            if (suspendedBundledMap.isNotEmpty()) {
                activeBundledTimedReminders.clear()
                activeBundledTimedReminders.putAll(suspendedBundledMap)
                suspendedBundledMap.clear()
            }

            // Re-post insistent notification audio and schedule remaining countdown if not muted
            if (!wasMuted && remMs > 2_000L) {
                try {
                    val restoredJson = JSObject(srcJson)
                    restoredJson.remove("schedule")
                    val currentCh = restoredJson.optString("channelId", "")
                    if (currentCh == "yaad_channel_v2_silent" || currentCh.isEmpty()) {
                        restoredJson.put("channelId", "yaad_channel_v2_default")
                    }
                    val localNotif = LocalNotification.buildNotificationFromJSObject(restoredJson)
                    val manager = LocalNotificationManager(storage, null, appCtx, CapConfig.loadDefault(appCtx))
                    manager.schedule(null, listOf(localNotif))

                    val alarmManager = appCtx.getSystemService(Context.ALARM_SERVICE) as? AlarmManager
                    if (alarmManager != null) {
                        val muteIntent = Intent(appCtx, NotificationDismissReceiver::class.java).apply {
                            putExtra(LocalNotificationManager.NOTIFICATION_INTENT_KEY, notifId)
                            putExtra(LocalNotificationManager.ACTION_INTENT_KEY, "mute_after_1m")
                            putExtra(LocalNotificationManager.NOTIFICATION_OBJ_INTENT_KEY, srcJson)
                        }
                        var piFlags = PendingIntent.FLAG_UPDATE_CURRENT
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                            piFlags = piFlags or PendingIntent.FLAG_MUTABLE
                        }
                        val pi = PendingIntent.getBroadcast(appCtx, notifId + 500000, muteIntent, piFlags)
                        val triggerAt = System.currentTimeMillis() + remMs
                        val canExact = Build.VERSION.SDK_INT < Build.VERSION_CODES.S || alarmManager.canScheduleExactAlarms()
                        if (canExact) {
                            alarmManager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, pi)
                        } else {
                            alarmManager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, pi)
                        }
                    }
                } catch (e: Exception) {
                }
            }

            launch(
                appCtx,
                notifId,
                srcJson,
                wakeScreenOnce = true,
                resumeRemainingMs = remMs,
                resumeAudioMuted = wasMuted
            )
        }

        fun isShowingGeofencePopup(): Boolean {
            val act = activeInstance?.get() ?: return false
            return !act.isFinishing && !act.isDestroyed && act.isGeofencePopup
        }

        fun updateLiveGeofenceDistance(
            distanceMeters: Int,
            radiusMeters: Int,
            sub10m: Boolean,
            bearingDeg: Float = 300f,
            sonarMode: String = "enter",
            visualOnly: Boolean = false,
            multiCardsJson: String = "",
            subtitleText: String = ""
        ) {
            overlayDistanceMeters = distanceMeters
            if (overlayBubbleRootView != null && overlayIsGeofence) {
                callMonitorHandler.post {
                    try {
                        val bCount = if (multiCardsJson.isNotEmpty()) {
                            try { org.json.JSONArray(multiCardsJson).length().coerceAtLeast(1) } catch (e: Exception) { 1 }
                        } else 1
                        overlayBubbleDistanceTv?.text = formatOverlayLabelStatic(
                            isGeo = true,
                            distMeters = distanceMeters,
                            bundledCount = bCount,
                            persian = overlayIsPersian
                        )
                    } catch (e: Exception) {
                    }
                }
            }
            val act = activeInstance?.get() ?: return
            if (!act.isGeofencePopup) return
            act.runOnUiThread {
                try {
                    if (!act.isFinishing && !act.isDestroyed) {
                        val formattedDist = act.formatDistanceLabel(
                            distanceMeters,
                            sub10m || act.isSub10mArrival
                        )
                        if (multiCardsJson.isNotEmpty()) {
                            val arr = try {
                                org.json.JSONArray(multiCardsJson)
                            } catch (e: Exception) {
                                null
                            }
                            if (arr != null && arr.length() >= 2) {
                                val incomingIds = HashSet<String>()
                                for (idx in 0 until arr.length()) {
                                    val cid = arr.optJSONObject(idx)?.optString("id", "") ?: ""
                                    if (cid.isNotEmpty()) incomingIds.add(cid)
                                }
                                if (!act.isCurrentlyMultiCardUi || act.multiCardDistanceTextViews.keys != incomingIds) {
                                    val effTheme = act.resolveActiveThemeName(act.requestJson?.optJSONObject("extra")?.optString("theme", "dark-gold"))
                                    val p = act.resolvePalette(effTheme)
                                    act.currentPalette = p
                                    act.buildMultiCardGeofenceUI(p, arr)
                                } else {
                                    for (idx in 0 until arr.length()) {
                                        val cObj = arr.optJSONObject(idx) ?: continue
                                        val cid = cObj.optString("id", "")
                                        val cDist = cObj.optInt("distance", distanceMeters)
                                        val cSub = cObj.optString("subtitle", cObj.optString("body", ""))
                                            .replace("\\n", " ")
                                            .trim()
                                        val cSub10m = cObj.optBoolean("sub10m", false)
                                        act.multiCardDistanceTextViews[cid]?.text = act.formatStyledDistanceLabel(cDist, cSub10m, act.currentPalette)
                                        act.multiCardSubtitleTextViews[cid]?.let { subTv ->
                                            if (cSub.isNotEmpty()) {
                                                subTv.text = cSub
                                                subTv.visibility = View.VISIBLE
                                            } else {
                                                subTv.visibility = View.GONE
                                            }
                                        }
                                    }
                                }
                                act.floatingBubbleDistanceTv?.text = formattedDist
                                return@runOnUiThread
                            }
                        }

                        if (act.isCurrentlyMultiCardUi) {
                            val effTheme = act.resolveActiveThemeName(act.requestJson?.optJSONObject("extra")?.optString("theme", "dark-gold"))
                            val p = act.resolvePalette(effTheme)
                            act.currentPalette = p
                            val singleTitle = act.cleanLocationTitle.ifEmpty {
                                act.requestJson?.optString("title", "") ?: ""
                            }
                            val singleBody = subtitleText.ifEmpty {
                                act.requestJson?.optString("body", "") ?: ""
                            }
                            act.buildFullScreenGeofenceUI(
                                p,
                                singleTitle,
                                singleBody,
                                distanceMeters,
                                radiusMeters
                            )
                            return@runOnUiThread
                        }

                        act.distanceBadgeTextView?.text = act.formatStyledDistanceLabel(
                            distanceMeters,
                            sub10m || act.isSub10mArrival,
                            act.currentPalette
                        )
                        if (subtitleText.isNotEmpty()) {
                            val cleanSub = subtitleText.substringAfter("\\n").trim().ifEmpty { subtitleText.trim() }
                            act.geofenceSubtitleTextView?.let { subTv ->
                                if (cleanSub.isNotEmpty()) {
                                    subTv.text = cleanSub
                                    subTv.visibility = View.VISIBLE
                                }
                            }
                        }
                        act.floatingBubbleDistanceTv?.text = formattedDist
                        act.livePolarRadarView?.updateLiveState(
                            distanceMeters,
                            radiusMeters,
                            bearingDeg,
                            sonarMode,
                            visualOnly
                        )
                        act.applyAdaptivePulseDuration(distanceMeters, radiusMeters, sonarMode)
                    }
                } catch (e: Exception) {
                }
            }
        }

        fun onReminderAudioMutedAfterOneMinute(notificationId: Int) {
            val act = activeInstance?.get() ?: return
            if (activeNotificationId == notificationId || notificationId == Int.MIN_VALUE) {
                act.runOnUiThread {
                    try {
                        if (!act.isFinishing && !act.isDestroyed && !act.isGeofencePopup) {
                            act.isReminderAudioMuted = true
                            act.countDownTimer?.cancel()
                            val lp = act.progressFillView?.layoutParams
                            if (lp != null) {
                                lp.width = 0
                                act.progressFillView?.layoutParams = lp
                            }
                            act.reminderAudioMutedView?.let { mv ->
                                mv.text = if (act.currentPalette?.isMonoline == true) {
                                    if (act.isPersian) "صدا قطع شد (در انتظار واکنش شما)" else "Audio Muted (Awaiting Action)"
                                } else {
                                    if (act.isPersian) "🔕 صدا قطع شد (در انتظار واکنش شما)" else "🔕 Audio Muted (Awaiting Action)"
                                }
                                act.currentPalette?.let { p ->
                                    mv.setTextColor(p.muteDisabledText)
                                    mv.background = act.makeRoundedDrawable(p.muteDisabledBg, p.muteDisabledBorder, 1.2f, 14f)
                                }
                                mv.alpha = 0.78f
                            }
                        }
                    } catch (e: Exception) {
                    }
                }
            }
        }

        fun dismissIfMatching(notificationId: Int) {
            markNotificationRecentlyHandled(notificationId)
            activeBundledTimedReminders.remove(notificationId)
            if (
                (overlayBubbleRootView != null || isOverlayHiddenForForegroundApp) &&
                (notificationId == Int.MIN_VALUE || overlayNotifId == notificationId || activeBundledTimedReminders.isEmpty())
            ) {
                isMinimizedBubbleState = false
                hideFloatingOverlayBubble(clearState = true)
            }
            val act = activeInstance?.get() ?: run {
                if (activeBundledTimedReminders.isEmpty()) {
                    stopAllTimedReminderAudio()
                }
                return
            }
            if (!act.isGeofencePopup && activeBundledTimedReminders.isNotEmpty()) {
                act.runOnUiThread {
                    try {
                        if (!act.isFinishing && !act.isDestroyed) {
                            val themeName = act.resolveActiveThemeName(act.requestJson?.optJSONObject("extra")?.optString("theme", "dark-gold"))
                            val p = act.resolvePalette(themeName)
                            act.currentPalette = p
                            act.buildBundledTimedRemindersUI(p)
                        }
                    } catch (e: Exception) {
                    }
                }
                return
            }
            if (activeNotificationId == notificationId || notificationId == Int.MIN_VALUE || activeBundledTimedReminders.isEmpty()) {
                isMinimizedBubbleState = false
                stopAllTimedReminderAudio(act)
                act.runOnUiThread {
                    try {
                        if (!act.isFinishing && !act.isDestroyed) {
                            act.isMinimizedToFloatingBubble = false
                            act.countDownTimer?.cancel()
                            act.stopPulseAnimators()
                            act.releaseScreenWakeLock()
                            act.finish()
                            act.overridePendingTransition(0, 0)
                        }
                    } catch (e: Exception) {
                    }
                }
            }
        }

        fun launch(
            context: Context,
            notificationId: Int,
            sourceJson: String?,
            wakeScreenOnce: Boolean = true,
            resumeRemainingMs: Long = 60_000L,
            resumeAudioMuted: Boolean = false,
            forceScreenOffDuration: Boolean = false,
            forceExpandPopup: Boolean = false
        ) {
            val isGeo = try {
                sourceJson != null && JSObject(sourceJson).optJSONObject("extra")?.optBoolean("geofence", false) == true
            } catch (e: Exception) {
                false
            }
            if (isPhoneCallActiveOrRinging(context)) {
                if (isGeo) {
                    val gItemId = try {
                        if (sourceJson != null) JSObject(sourceJson).optJSONObject("extra")?.optString("geofenceItemId", "") ?: "" else ""
                    } catch (e: Exception) {
                        ""
                    }
                    suspendGeofencePopupForPhoneCall(context, notificationId, sourceJson, gItemId)
                } else {
                    suspendTimedReminderForPhoneCall(context, notificationId, sourceJson, resumeRemainingMs, resumeAudioMuted)
                }
                return
            }

            // Evaluate screen-off state BEFORE acquiring any wake lock so keep-awake duration is accurate
            val wasScreenOff = forceScreenOffDuration ||
                !isScreenCurrentlyInteractive(context) ||
                YaadGeofenceService.isInScreenOffSession
            val keepScreenOnDurationMs = if (wasScreenOff) {
                if (isGeo) SCREEN_OFF_KEEP_AWAKE_MS else TIMED_SCREEN_OFF_KEEP_AWAKE_MS
            } else {
                SCREEN_ON_KEEP_AWAKE_MS
            }

            if (wakeScreenOnce) {
                try {
                    val pm = context.getSystemService(Context.POWER_SERVICE) as? PowerManager
                    if (pm != null) {
                        @Suppress("DEPRECATION")
                        val wl = pm.newWakeLock(
                            PowerManager.SCREEN_BRIGHT_WAKE_LOCK or
                                PowerManager.ACQUIRE_CAUSES_WAKEUP or
                                PowerManager.ON_AFTER_RELEASE,
                            "yaad:popupDirectLaunchWakeLock"
                        )
                        wl.setReferenceCounted(false)
                        wl.acquire(keepScreenOnDurationMs)
                    }
                } catch (e: Exception) {
                }
            }

            val intent = Intent(context, YaadAlarmPopupActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or
                    Intent.FLAG_ACTIVITY_SINGLE_TOP or
                    Intent.FLAG_ACTIVITY_CLEAR_TOP or
                    Intent.FLAG_ACTIVITY_EXCLUDE_FROM_RECENTS or
                    Intent.FLAG_ACTIVITY_NO_USER_ACTION
                putExtra(LocalNotificationManager.NOTIFICATION_INTENT_KEY, notificationId)
                putExtra("yaad_wake_screen_once", wakeScreenOnce)
                putExtra("yaad_launched_from_screen_off", wasScreenOff)
                putExtra("yaad_keep_screen_on_duration_ms", keepScreenOnDurationMs)
                putExtra("yaad_resume_remaining_ms", resumeRemainingMs)
                putExtra("yaad_resume_audio_muted", resumeAudioMuted)
                if (forceExpandPopup) {
                    putExtra("yaad_force_expand_popup", true)
                }
                if (sourceJson != null) {
                    putExtra(LocalNotificationManager.NOTIFICATION_OBJ_INTENT_KEY, sourceJson)
                }
            }

            // If an instance of YaadAlarmPopupActivity is already alive, update its intent on UI thread immediately
            val existingAct = activeInstance?.get()
            if (existingAct != null && !existingAct.isFinishing && !existingAct.isDestroyed) {
                existingAct.runOnUiThread {
                    try {
                        existingAct.onNewIntent(intent)
                    } catch (e: Exception) {
                    }
                }
                return
            }

            val appCtx = context.applicationContext
            attachTemporaryOverlayBridgeWindowIfPermitted(appCtx)

            try {
                context.startActivity(intent)
            } catch (e: Exception) {
                triggerAlarmClockFallbackLaunch(
                    appCtx,
                    notificationId,
                    sourceJson,
                    wakeScreenOnce,
                    wasScreenOff,
                    keepScreenOnDurationMs,
                    resumeRemainingMs,
                    resumeAudioMuted
                )
                return
            }

            // Verify within 60ms that activeInstance is alive; if not, fire the BAL-exempt PendingIntent + AlarmClock launch immediately!
            callMonitorHandler.postDelayed({
                val cur = activeInstance?.get()
                if (cur == null || cur.isFinishing || cur.isDestroyed) {
                    triggerAlarmClockFallbackLaunch(
                        appCtx,
                        notificationId,
                        sourceJson,
                        wakeScreenOnce,
                        wasScreenOff,
                        keepScreenOnDurationMs,
                        resumeRemainingMs,
                        resumeAudioMuted
                    )
                }
            }, 60L)
        }

        private fun triggerAlarmClockFallbackLaunch(
            context: Context,
            notificationId: Int,
            sourceJson: String?,
            wakeScreenOnce: Boolean,
            wasScreenOff: Boolean,
            keepScreenOnDurationMs: Long,
            resumeRemainingMs: Long,
            resumeAudioMuted: Boolean
        ) {
            try {
                val appCtx = context.applicationContext
                attachTemporaryOverlayBridgeWindowIfPermitted(appCtx)

                val fallbackIntent = Intent(appCtx, YaadAlarmPopupActivity::class.java).apply {
                    flags = Intent.FLAG_ACTIVITY_NEW_TASK or
                        Intent.FLAG_ACTIVITY_SINGLE_TOP or
                        Intent.FLAG_ACTIVITY_CLEAR_TOP or
                        Intent.FLAG_ACTIVITY_EXCLUDE_FROM_RECENTS or
                        Intent.FLAG_ACTIVITY_NO_USER_ACTION
                    putExtra(LocalNotificationManager.NOTIFICATION_INTENT_KEY, notificationId)
                    putExtra("yaad_wake_screen_once", wakeScreenOnce)
                    putExtra("yaad_launched_from_screen_off", wasScreenOff)
                    putExtra("yaad_keep_screen_on_duration_ms", keepScreenOnDurationMs)
                    putExtra("yaad_resume_remaining_ms", resumeRemainingMs)
                    putExtra("yaad_resume_audio_muted", resumeAudioMuted)
                    if (sourceJson != null) {
                        putExtra(LocalNotificationManager.NOTIFICATION_OBJ_INTENT_KEY, sourceJson)
                    }
                }
                var actPiFlags = PendingIntent.FLAG_UPDATE_CURRENT
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    actPiFlags = actPiFlags or PendingIntent.FLAG_IMMUTABLE
                }
                val showPi = createBalAllowedActivityPendingIntent(
                    appCtx,
                    notificationId + 750000,
                    fallbackIntent,
                    actPiFlags
                )
                try {
                    if (Build.VERSION.SDK_INT >= 34) {
                        val opts = android.app.ActivityOptions.makeBasic()
                        try {
                            val method = android.app.ActivityOptions::class.java.getMethod(
                                "setPendingIntentBackgroundActivityStartMode",
                                Int::class.javaPrimitiveType
                            )
                            method.invoke(opts, 1) // MODE_BACKGROUND_ACTIVITY_START_ALLOWED = 1
                        } catch (ignore: Exception) {
                        }
                        showPi.send(appCtx, 0, null, null, null, null, opts.toBundle())
                    } else {
                        showPi.send()
                    }
                } catch (sendEx: Exception) {
                }

                // Schedule AlarmManager.setAlarmClock with LocalNotificationRestoreReceiver broadcast operation + showPi.
                // AlarmManager.setAlarmClock is exempt from Doze and grants explicit BAL whitelist token to the receiver!
                // Throttle so an already-pending AlarmClock for the same notification isn't reset before firing.
                val now = System.currentTimeMillis()
                if (pendingAlarmClockNotifId == notificationId && now < pendingAlarmClockTriggerAtMs + 800L) {
                    return
                }
                val alarmManager = appCtx.getSystemService(Context.ALARM_SERVICE) as? AlarmManager
                if (alarmManager != null) {
                    val bcastIntent = Intent(appCtx, LocalNotificationRestoreReceiver::class.java).apply {
                        action = ACTION_ALARM_CLOCK_LAUNCH_POPUP
                        putExtra(LocalNotificationManager.NOTIFICATION_INTENT_KEY, notificationId)
                        putExtra("yaad_wake_screen_once", wakeScreenOnce)
                        putExtra("yaad_launched_from_screen_off", wasScreenOff)
                        putExtra("yaad_keep_screen_on_duration_ms", keepScreenOnDurationMs)
                        putExtra("yaad_resume_remaining_ms", resumeRemainingMs)
                        putExtra("yaad_resume_audio_muted", resumeAudioMuted)
                        if (sourceJson != null) {
                            putExtra(LocalNotificationManager.NOTIFICATION_OBJ_INTENT_KEY, sourceJson)
                        }
                    }
                    var bcastFlags = PendingIntent.FLAG_UPDATE_CURRENT
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                        bcastFlags = bcastFlags or PendingIntent.FLAG_IMMUTABLE
                    }
                    val operationPi = PendingIntent.getBroadcast(
                        appCtx,
                        notificationId + 770000,
                        bcastIntent,
                        bcastFlags
                    )
                    val triggerAt = now + 25L
                    pendingAlarmClockNotifId = notificationId
                    pendingAlarmClockTriggerAtMs = triggerAt
                    alarmManager.setAlarmClock(AlarmManager.AlarmClockInfo(triggerAt, showPi), operationPi)
                }
            } catch (ex: Exception) {
            }
        }
    }
}
`;

// 9. Create YaadGeofenceService.kt for Out-of-App Background Geofence Monitoring
const geofenceServicePath = path.join(pluginDir, 'YaadGeofenceService.kt');
const geofenceServiceContent = `package com.capacitorjs.plugins.localnotifications

import android.Manifest
import android.app.AlarmManager
import android.app.KeyguardManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.graphics.Color
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioTrack
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.provider.Settings
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.getcapacitor.JSObject
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.PI
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt

class YaadGeofenceService : Service(), LocationListener {

    private var locationManager: LocationManager? = null
    private val mainHandler = Handler(Looper.getMainLooper())
    private var isTrackingRegistered = false
    private var isScreenReceiverRegistered = false
    private var serviceCpuWakeLock: PowerManager.WakeLock? = null
    private var lastGpsFixTimeMs: Long = 0L
    private var lastAcceptedLocationTimeMs: Long = 0L
    private var lastAcceptedLat: Double = Double.NaN
    private var lastAcceptedLon: Double = Double.NaN
    private var lastAcceptedAccuracy: Float = Float.MAX_VALUE
    private var lastEvaluatedFixTimeMs: Long = 0L
    private var stillSinceMs: Long = 0L
    private var isStationaryMode: Boolean = false
    private var lastMaxZoneSpeedMps: Double = 0.0

    private fun acquireServiceCpuWakeLock() {
        try {
            if (serviceCpuWakeLock?.isHeld == true) return
            val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
            val wl = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "yaad:geofenceServiceCpuWakeLock")
            wl.setReferenceCounted(false)
            wl.acquire(4 * 60 * 60 * 1000L)
            serviceCpuWakeLock = wl
        } catch (e: Exception) {
        }
    }

    private fun releaseServiceCpuWakeLock() {
        try {
            serviceCpuWakeLock?.let { wl ->
                if (wl.isHeld) wl.release()
            }
        } catch (e: Exception) {
        }
        serviceCpuWakeLock = null
    }

    /**
     * BroadcastReceiver for Screen-Off & Screen-On on Lockscreen:
     * When a geofence alert is active and has NOT been closed with ✕, stopped, snoozed, edited, or navigated,
     * turning off or locking the phone screen (ACTION_SCREEN_OFF or ACTION_SCREEN_ON while locked)
     * immediately launches the full-screen geofence alert on the lockscreen!
     */
    private val screenStateReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            val action = intent?.action ?: return
            if (action == Intent.ACTION_SCREEN_OFF) {
                isInScreenOffSession = true
                mainHandler.postDelayed({
                    try {
                        relaunchActivePopupOnLockscreenIfNeeded(wakeScreen = true, allowWhenUnlockedOutOfApp = true)
                    } catch (e: Exception) {
                    }
                }, 80L)
            } else if (action == Intent.ACTION_SCREEN_ON) {
                mainHandler.postDelayed({
                    try {
                        relaunchActivePopupOnLockscreenIfNeeded(wakeScreen = false, allowWhenUnlockedOutOfApp = isInScreenOffSession)
                    } catch (e: Exception) {
                    }
                }, 80L)
            } else if (action == Intent.ACTION_USER_PRESENT) {
                isInScreenOffSession = false
            }
        }
    }

    private val periodicCheckRunnable = object : Runnable {
        override fun run() {
            try {
                if (!shouldRun(applicationContext)) {
                    stopGeofenceAudio(applicationContext)
                    cancelGpsDisabledWarningNotification(applicationContext)
                    releaseServiceCpuWakeLock()
                    stopSelf()
                    return
                }
                acquireServiceCpuWakeLock()
                val inCallNow = YaadAlarmPopupActivity.isPhoneCallActiveOrRinging(applicationContext)
                if (inCallNow != wasInPhoneCallLastTick) {
                    wasInPhoneCallLastTick = inCallNow
                    LocalNotificationsPlugin.evaluateJsInWebView(
                        "window.dispatchEvent(new CustomEvent('yaad:phone-call-state', { detail: { active: \$inCallNow } }));"
                    )
                    if (inCallNow) {
                        pauseSonarForPhoneCall(applicationContext)
                        YaadAlarmPopupActivity.yieldActivePopupForPhoneCall(applicationContext)
                    }
                }
                val gpsEnabledNow = isDeviceLocationEnabled(applicationContext)
                if (!gpsEnabledNow) {
                    if (wasDeviceLocationEnabledLastTick) {
                        wasDeviceLocationEnabledLastTick = false
                        stopGeofenceAudio(applicationContext)
                        cancelAllGeofenceAlertNotifications(applicationContext)
                        YaadAlarmPopupActivity.dismissIfMatching(Int.MIN_VALUE)
                        LocalNotificationsPlugin.evaluateJsInWebView(
                            "window.dispatchEvent(new CustomEvent('yaad:gps-disabled'));"
                        )
                    }
                } else {
                    if (!wasDeviceLocationEnabledLastTick) {
                        wasDeviceLocationEnabledLastTick = true
                        startLocationUpdates(checkLastKnown = false)
                        requestImmediateCurrentLocationUpdate(force = true)
                    }
                    val nowMs = System.currentTimeMillis()
                    val staleThresholdMs = minOf(maxOf(currentGpsIntervalMs + 1000L, 3000L), 6000L)
                    if (lastAcceptedLat.isNaN() || nowMs - lastAcceptedLocationTimeMs > staleThresholdMs) {
                        requestImmediateCurrentLocationUpdate(force = false)
                    }
                    checkLastKnownLocations()
                }
            } catch (e: Exception) {
            }
            // 750ms check cycle for <= 1s geofence alert response
            mainHandler.postDelayed(this, 750L)
        }
    }

    override fun onCreate() {
        super.onCreate()
        locationManager = getSystemService(Context.LOCATION_SERVICE) as? LocationManager
        registerScreenStateReceiver()
        acquireServiceCpuWakeLock()
    }

    private fun registerScreenStateReceiver() {
        if (isScreenReceiverRegistered) return
        try {
            val filter = IntentFilter().apply {
                addAction(Intent.ACTION_SCREEN_OFF)
                addAction(Intent.ACTION_SCREEN_ON)
                addAction(Intent.ACTION_USER_PRESENT)
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                registerReceiver(screenStateReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
            } else {
                registerReceiver(screenStateReceiver, filter)
            }
            isScreenReceiverRegistered = true
        } catch (e: Exception) {
        }
    }

    private fun unregisterScreenStateReceiver() {
        if (!isScreenReceiverRegistered) return
        try {
            unregisterReceiver(screenStateReceiver)
        } catch (e: Exception) {
        }
        isScreenReceiverRegistered = false
    }

    private fun relaunchActivePopupOnLockscreenIfNeeded(
        wakeScreen: Boolean = false,
        allowWhenUnlockedOutOfApp: Boolean = false
    ) {
        if (YaadAlarmPopupActivity.isPhoneCallActiveOrRinging(this)) return
        if (activeGeofenceNotificationId == Int.MIN_VALUE || activeGeofenceItemId.isEmpty()) {
            // If no active candidate is cached yet, evaluate last known location immediately
            val prevLaunchAttemptMs = lastOutOfAppPopupLaunchAttemptMs
            checkLastKnownLocations()
            if (activeGeofenceNotificationId == Int.MIN_VALUE || activeGeofenceItemId.isEmpty()) return
            if (!wakeScreen && lastOutOfAppPopupLaunchAttemptMs > prevLaunchAttemptMs) return
        }
        val screenOffOrLocked = isInScreenOffSession || !isScreenInteractive() || isDeviceKeyguardLocked()
        if (!wakeScreen && !allowWhenUnlockedOutOfApp && !screenOffOrLocked) return
        // Note: When wakeScreen == true (triggered by ACTION_SCREEN_OFF), we MUST still wake the screen and
        // upgrade the keep-screen-on duration to 21 minutes even if YaadAlarmPopupActivity was already open!
        if (!wakeScreen && YaadAlarmPopupActivity.isShowingGeofencePopup()) return

        val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        if (!prefs.getBoolean(KEY_ENABLED, false)) return
        val now = System.currentTimeMillis()
        val cleanId = activeGeofenceItemId.removePrefix("loc_").removePrefix("rem_")
        for (sfx in listOf(activeGeofenceItemId, cleanId, "loc_\$cleanId", "rem_\$cleanId")) {
            val pausedUntil = prefs.getLong("paused_until_\$sfx", 0L)
            if (pausedUntil > now) return
            if (prefs.getBoolean("completed_cycle_\$sfx", false)) return
        }

        val wasScreenOff = wakeScreen || isInScreenOffSession || !isScreenInteractive()
        val keepAwakeDurationMs = if (wasScreenOff) {
            YaadAlarmPopupActivity.SCREEN_OFF_KEEP_AWAKE_MS
        } else {
            YaadAlarmPopupActivity.SCREEN_ON_KEEP_AWAKE_MS
        }

        if (wasScreenOff) {
            wakeScreenForLockscreenAlert(keepAwakeDurationMs)
        }

        val isVisualOnly = activeGeofenceEventType == "visual_banner"
        val (notifTitle, notifBody) = buildStatusBarTitleAndBody(
            title = activeGeofenceTitle,
            statusPhrase = activeGeofenceDescription,
            distance = liveSonarDistanceMeters,
            radius = activeGeofenceRadius,
            isEn = activeGeofenceIsEn,
            visualOnlyBanner = isVisualOnly,
            visualBannerText = activeGeofenceCustomMessage
        )
        val sourceJsonStr = buildAndPostStatusBarNotification(
            notificationId = activeGeofenceNotificationId,
            id = activeGeofenceItemId,
            notifTitle = notifTitle,
            notifBody = notifBody,
            isSub10m = activeGeofenceEventType == "arrived_under_10m",
            distance = liveSonarDistanceMeters,
            radius = activeGeofenceRadius,
            targetLat = activeGeofenceLat,
            targetLon = activeGeofenceLon,
            isEn = activeGeofenceIsEn,
            isLiveUpdate = false,
            showFullScreen = true,
            postToStatusBar = true,
            visualOnlyBanner = isVisualOnly,
            visualBannerText = activeGeofenceCustomMessage,
            multiCardsJson = lastActiveMultiCardsJson,
            wasScreenOff = wasScreenOff,
            keepScreenOnDurationMs = keepAwakeDurationMs
        )
        YaadAlarmPopupActivity.launch(
            this,
            activeGeofenceNotificationId,
            sourceJsonStr,
            wakeScreenOnce = true,
            forceScreenOffDuration = wasScreenOff
        )
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val action = intent?.action
        if (action == ACTION_DISABLE_GEOFENCE_RADAR) {
            disableGeofenceRadarFromBackground(applicationContext)
            stopLocationUpdates()
            releaseServiceCpuWakeLock()
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                    stopForeground(STOP_FOREGROUND_REMOVE)
                } else {
                    @Suppress("DEPRECATION")
                    stopForeground(true)
                }
            } catch (e: Exception) {
            }
            stopSelf()
            return START_NOT_STICKY
        }
        if (action == ACTION_STOP_GEOFENCE_ALERT) {
            val notifId = intent?.getIntExtra(EXTRA_NOTIFICATION_ID, Int.MIN_VALUE) ?: Int.MIN_VALUE
            val targetItemId = intent?.getStringExtra(EXTRA_GEOFENCE_ITEM_ID) ?: activeGeofenceItemId
            stopGeofenceOperationForItem(applicationContext, targetItemId, notifId)
            if (!shouldRun(applicationContext) || !hasLocationPermission(applicationContext)) {
                stopLocationUpdates()
                releaseServiceCpuWakeLock()
                stopSelf()
                return START_NOT_STICKY
            }
            return START_STICKY
        }
        if (action == ACTION_SNOOZE_GEOFENCE_ALERT) {
            val notifId = intent?.getIntExtra(EXTRA_NOTIFICATION_ID, Int.MIN_VALUE) ?: Int.MIN_VALUE
            val targetItemId = intent?.getStringExtra(EXTRA_GEOFENCE_ITEM_ID) ?: activeGeofenceItemId
            setGeofenceItemMinimizedState(applicationContext, targetItemId, false, notifyWebView = true)
            snoozeGeofenceItemForPassingThrough(applicationContext, targetItemId, 5 * 60_000L, notifId)
            if (!shouldRun(applicationContext) || !hasLocationPermission(applicationContext)) {
                stopLocationUpdates()
                releaseServiceCpuWakeLock()
                stopSelf()
                return START_NOT_STICKY
            }
            return START_STICKY
        }

        if (!shouldRun(applicationContext) || !hasLocationPermission(applicationContext)) {
            stopGeofenceAudio(applicationContext)
            cancelGpsDisabledWarningNotification(applicationContext)
            stopLocationUpdates()
            releaseServiceCpuWakeLock()
            stopSelf()
            return START_NOT_STICKY
        }

        acquireServiceCpuWakeLock()
        registerScreenStateReceiver()
        promoteToForegroundService()
        startLocationUpdates()
        if (action == ACTION_APP_BACKGROUNDED_CHECK) {
            mainHandler.post {
                try {
                    if (isDeviceLocationEnabled(applicationContext)) {
                        val nowMs = System.currentTimeMillis()
                        if (lastAcceptedLat.isNaN() || nowMs - lastAcceptedLocationTimeMs > 3000L) {
                            requestImmediateCurrentLocationUpdate(force = true)
                        }
                        val prevLaunchAttemptMs = lastOutOfAppPopupLaunchAttemptMs
                        checkLastKnownLocations()
                        if (lastOutOfAppPopupLaunchAttemptMs <= prevLaunchAttemptMs) {
                            relaunchActivePopupOnLockscreenIfNeeded(
                                wakeScreen = !isScreenInteractive(),
                                allowWhenUnlockedOutOfApp = true
                            )
                        }
                    }
                } catch (e: Exception) {
                }
            }
        }
        mainHandler.removeCallbacks(periodicCheckRunnable)
        mainHandler.post(periodicCheckRunnable)
        return START_STICKY
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        super.onTaskRemoved(rootIntent)
        LocalNotificationsPlugin.onAppTaskRemoved()
        try {
            if (shouldRun(applicationContext) && hasLocationPermission(applicationContext)) {
                acquireServiceCpuWakeLock()
                ensureServiceState(applicationContext)
                val am = getSystemService(Context.ALARM_SERVICE) as? android.app.AlarmManager
                if (am != null) {
                    val restartIntent = Intent(applicationContext, LocalNotificationRestoreReceiver::class.java).apply {
                        action = ACTION_RESTART_GEOFENCE_SERVICE
                    }
                    var piFlags = PendingIntent.FLAG_UPDATE_CURRENT
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                        piFlags = piFlags or PendingIntent.FLAG_IMMUTABLE
                    }
                    val pi = PendingIntent.getBroadcast(applicationContext, 991122, restartIntent, piFlags)
                    val triggerAt = System.currentTimeMillis() + 500L
                    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S || am.canScheduleExactAlarms()) {
                        am.setExactAndAllowWhileIdle(android.app.AlarmManager.RTC_WAKEUP, triggerAt, pi)
                    } else {
                        am.setAndAllowWhileIdle(android.app.AlarmManager.RTC_WAKEUP, triggerAt, pi)
                    }
                }
            }
        } catch (e: Exception) {
        }
    }

    private fun promoteToForegroundService() {
        try {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val ch = NotificationChannel(
                    RADAR_SERVICE_CHANNEL_ID,
                    "Geofence Radar Service",
                    NotificationManager.IMPORTANCE_LOW
                ).apply {
                    description = "Active location boundary monitoring"
                    setShowBadge(false)
                    setSound(null, null)
                    enableVibration(false)
                }
                nm.createNotificationChannel(ch)
            }

            val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            val isEn = prefs.getString(KEY_LANGUAGE, "fa") == "en"
            val title = if (isEn) "YAAD Geofence Radar Active" else "رادار حصار مکانی یاد فعال است"
            val text = if (isEn) "Monitoring your saved location boundaries" else "در حال پایش محدوده مکان‌های ثبت‌شده"
            val turnOffLabel = if (isEn) "⏹ Turn Off Radar" else "⏹ خاموش کردن رادار"

            val launchIntent = packageManager.getLaunchIntentForPackage(packageName)?.apply {
                addFlags(
                    Intent.FLAG_ACTIVITY_NEW_TASK or
                        Intent.FLAG_ACTIVITY_SINGLE_TOP or
                        Intent.FLAG_ACTIVITY_CLEAR_TOP
                )
            }
            val piFlags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            } else {
                PendingIntent.FLAG_UPDATE_CURRENT
            }
            val contentPi = if (launchIntent != null) {
                PendingIntent.getActivity(this, 909100, launchIntent, piFlags)
            } else null

            val disableRadarIntent = Intent(this, YaadGeofenceService::class.java).apply {
                action = ACTION_DISABLE_GEOFENCE_RADAR
            }
            val disableRadarPi = PendingIntent.getService(this, 909105, disableRadarIntent, piFlags)

            val smallIconRes = resources.getIdentifier("ic_stat_icon_config_sample", "drawable", packageName)
                .takeIf { it != 0 } ?: applicationInfo.icon

            val notif = NotificationCompat.Builder(this, RADAR_SERVICE_CHANNEL_ID)
                .setSmallIcon(smallIconRes)
                .setContentTitle(title)
                .setContentText(text)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setSilent(true)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .setCategory(NotificationCompat.CATEGORY_SERVICE)
                .addAction(0, turnOffLabel, disableRadarPi)
                .apply {
                    if (contentPi != null) setContentIntent(contentPi)
                }
                .build()

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(
                    RADAR_FOREGROUND_NOTIFICATION_ID,
                    notif,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION
                )
            } else {
                startForeground(RADAR_FOREGROUND_NOTIFICATION_ID, notif)
            }
        } catch (e: Exception) {
        }
    }

    private var currentGpsIntervalMs: Long = 1000L
    private var lastWebViewDispatchedTimeMs: Long = 0L
    private var lastWebViewDispatchedLat: Double = Double.NaN
    private var lastWebViewDispatchedLon: Double = Double.NaN
    @Volatile
    private var lastImmediateCurrentLocRequestMs: Long = 0L
    @Volatile
    private var wasDeviceLocationEnabledLastTick: Boolean = true

    private fun startLocationUpdates(
        intervalMs: Long = currentGpsIntervalMs,
        checkLastKnown: Boolean = true,
        requestImmediate: Boolean = checkLastKnown
    ) {
        val lm = locationManager ?: return
        if (!hasLocationPermission(this)) return
        try {
            currentGpsIntervalMs = intervalMs.coerceIn(1000L, 20_000L)
            if (isTrackingRegistered) {
                try {
                    lm.removeUpdates(this)
                } catch (e: Exception) {
                }
                isTrackingRegistered = false
            }
            var anyRegistered = false
            // 1. Adaptive satellite GPS_PROVIDER
            try {
                if (lm.allProviders.contains(LocationManager.GPS_PROVIDER)) {
                    lm.requestLocationUpdates(
                        LocationManager.GPS_PROVIDER,
                        currentGpsIntervalMs,
                        0.0f,
                        this,
                        Looper.getMainLooper()
                    )
                    anyRegistered = true
                }
            } catch (e: Exception) {
            }
            // 2. Adaptive NETWORK_PROVIDER for indoor/urban response
            try {
                if (lm.allProviders.contains(LocationManager.NETWORK_PROVIDER)) {
                    lm.requestLocationUpdates(
                        LocationManager.NETWORK_PROVIDER,
                        currentGpsIntervalMs,
                        0.0f,
                        this,
                        Looper.getMainLooper()
                    )
                    anyRegistered = true
                }
            } catch (e: Exception) {
            }
            // 3. FUSED provider (Android 12+ LocationManager.FUSED_PROVIDER = "fused")
            try {
                if (lm.allProviders.contains("fused")) {
                    lm.requestLocationUpdates(
                        "fused",
                        currentGpsIntervalMs,
                        0.0f,
                        this,
                        Looper.getMainLooper()
                    )
                    anyRegistered = true
                }
            } catch (e: Exception) {
            }
            // 4. PASSIVE_PROVIDER (>= 1000ms under Zone Detector)
            try {
                if (lm.allProviders.contains(LocationManager.PASSIVE_PROVIDER)) {
                    val passiveIntervalMs = 1000L
                    lm.requestLocationUpdates(
                        LocationManager.PASSIVE_PROVIDER,
                        passiveIntervalMs,
                        0.0f,
                        this,
                        Looper.getMainLooper()
                    )
                    anyRegistered = true
                }
            } catch (e: Exception) {
            }
            isTrackingRegistered = anyRegistered
            if (isDeviceLocationEnabled(this)) {
                if (requestImmediate) {
                    requestImmediateCurrentLocationUpdate(force = true)
                }
                if (checkLastKnown) {
                    checkLastKnownLocations()
                }
            }
        } catch (e: SecurityException) {
        } catch (e: Exception) {
        }
    }

    private fun requestImmediateCurrentLocationUpdate(force: Boolean = false) {
        val lm = locationManager ?: return
        if (!hasLocationPermission(this) || !isDeviceLocationEnabled(this)) return
        val now = System.currentTimeMillis()
        if (!force && now - lastImmediateCurrentLocRequestMs < 2500L) return
        lastImmediateCurrentLocRequestMs = now

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val exec = ContextCompat.getMainExecutor(this)
            for (provider in listOf("fused", LocationManager.NETWORK_PROVIDER, LocationManager.GPS_PROVIDER)) {
                try {
                    if (lm.allProviders.contains(provider) && lm.isProviderEnabled(provider)) {
                        lm.getCurrentLocation(
                            provider,
                            null,
                            exec,
                            java.util.function.Consumer<Location?> { loc ->
                                if (loc != null && isDeviceLocationEnabled(this)) {
                                    if (shouldAcceptNativeLocation(loc, allowSameTimestampTick = false)) {
                                        evaluateLocationAgainstGeofences(loc, isNewFixSample = true)
                                    }
                                }
                            }
                        )
                    }
                } catch (e: Exception) {
                }
            }
        } else {
            for (provider in listOf(LocationManager.NETWORK_PROVIDER, LocationManager.GPS_PROVIDER)) {
                try {
                    if (lm.allProviders.contains(provider) && lm.isProviderEnabled(provider)) {
                        @Suppress("DEPRECATION")
                        lm.requestSingleUpdate(provider, this, Looper.getMainLooper())
                    }
                } catch (e: Exception) {
                }
            }
        }
    }

    private fun updateZoneDetectorLocationInterval(
        minMarginMeters: Double,
        hasAnyActivePhase: Boolean,
        location: Location,
        isNewFixSample: Boolean,
        nowMs: Long,
        hasArmedInsideExit: Boolean = false
    ) {
        val acc = if (location.hasAccuracy() && location.accuracy > 0f) location.accuracy.toDouble() else 20.0
        val rawSpeed = if (location.hasSpeed() && acc <= 65.0) {
            location.speed.toDouble().coerceIn(0.0, 65.0)
        } else {
            lastMaxZoneSpeedMps
        }
        val effSpeedMps = maxOf(rawSpeed, lastMaxZoneSpeedMps)

        if (isNewFixSample && (location.hasSpeed() || lastMaxZoneSpeedMps > 0.0)) {
            if (effSpeedMps < STILL_SPEED) {
                if (stillSinceMs == 0L) {
                    stillSinceMs = nowMs
                }
                isStationaryMode = (nowMs - stillSinceMs) >= (STILL_AFTER_S * 1000.0).toLong()
            } else if (effSpeedMps > 0.85) {
                stillSinceMs = 0L
                isStationaryMode = false
            }
        } else if (stillSinceMs > 0L && (nowMs - stillSinceMs) >= (STILL_AFTER_S * 1000.0).toLong()) {
            isStationaryMode = true
        }

        val ttcSec = if (minMarginMeters.isFinite()) {
            minMarginMeters / maxOf(effSpeedMps, 1.0)
        } else {
            Double.POSITIVE_INFINITY
        }

        val baseIntervalMs = when {
            hasAnyActivePhase || hasArmedInsideExit || minMarginMeters <= 150.0 || ttcSec <= 75.0 || (effSpeedMps >= 15.0 && ttcSec <= 120.0) -> 1000L
            minMarginMeters <= 400.0 || ttcSec <= 110.0 -> 2000L
            minMarginMeters <= 1200.0 || ttcSec <= 180.0 -> 4000L
            else -> 10_000L
        }
        val stillIntervalMs = (STILL_INTERVAL_S * 1000.0).toLong()
        val desiredIntervalMs = if (isStationaryMode && !hasAnyActivePhase && !hasArmedInsideExit && minMarginMeters > 100.0) {
            maxOf(baseIntervalMs, stillIntervalMs)
        } else {
            baseIntervalMs
        }.coerceAtLeast(1000L)

        if (desiredIntervalMs != currentGpsIntervalMs && isTrackingRegistered) {
            startLocationUpdates(desiredIntervalMs, checkLastKnown = false, requestImmediate = false)
        }
    }

    private fun stopLocationUpdates() {
        if (!isTrackingRegistered) return
        try {
            locationManager?.removeUpdates(this)
        } catch (e: Exception) {
        }
        isTrackingRegistered = false
    }

    private fun shouldAcceptNativeLocation(loc: Location, allowSameTimestampTick: Boolean = false): Boolean {
        val now = System.currentTimeMillis()
        val locTime = if (loc.time > 0L) loc.time else now
        if (!allowSameTimestampTick && locTime < lastAcceptedLocationTimeMs - 2000L) {
            return false
        }

        val acc = if (loc.hasAccuracy() && loc.accuracy > 0f) loc.accuracy else 20f
        val isGps = loc.provider == LocationManager.GPS_PROVIDER
        val isFused = loc.provider == "fused"
        if (isGps) {
            lastGpsFixTimeMs = now
        } else if (isFused) {
            // Allow Android fused provider unless a strictly better GPS fix arrived within 4s
            if (now - lastGpsFixTimeMs < 4_000L && acc > lastAcceptedAccuracy + 10f) {
                return false
            }
        } else {
            // Prevent indoor ("زیر سقف") ping-pong between fine satellite GPS and coarse cell/Wi-Fi NETWORK_PROVIDER
            if (now - lastGpsFixTimeMs < 10_000L && acc > lastAcceptedAccuracy + 12f) {
                if (!lastAcceptedLat.isNaN() && !lastAcceptedLon.isNaN()) {
                    val netJump = calculateHaversineMeters(
                        lastAcceptedLat,
                        lastAcceptedLon,
                        loc.latitude,
                        loc.longitude
                    )
                    if (netJump < (acc + lastAcceptedAccuracy + 35f).toInt()) {
                        return false
                    }
                } else {
                    return false
                }
            }
        }

        if (!lastAcceptedLat.isNaN() && !lastAcceptedLon.isNaN()) {
            val ageMs = (now - lastAcceptedLocationTimeMs).coerceAtLeast(0L)
            val jumpMeters = calculateHaversineMeters(
                lastAcceptedLat,
                lastAcceptedLon,
                loc.latitude,
                loc.longitude
            )
            val hasMovingGpsSpeed = isGps || (loc.hasSpeed() && acc <= 85f && loc.speed >= 2.0f)
            val deltaSec = maxOf(0.5, (locTime - lastAcceptedLocationTimeMs) / 1000.0)
            val plausibleMovingStep = jumpMeters >= 20 && jumpMeters <= maxOf(120, (deltaSec * 45.0 + acc).toInt())
            if (ageMs < 10_000L && lastAcceptedAccuracy <= 25f && acc > 75f && !hasMovingGpsSpeed && !plausibleMovingStep && jumpMeters < (acc + lastAcceptedAccuracy + 25f).toInt()) {
                return false
            }
            val elapsedSec = maxOf(ageMs / 1000.0, deltaSec)
            val plausibleMaxJumpM = maxOf(120, (elapsedSec * 45.0 + acc).toInt())
            if (ageMs < 8_000L && lastAcceptedAccuracy <= 25f && acc > 85f && (jumpMeters > plausibleMaxJumpM || acc > 120f)) {
                return false
            }
        }

        lastAcceptedLocationTimeMs = locTime
        lastAcceptedLat = loc.latitude
        lastAcceptedLon = loc.longitude
        lastAcceptedAcc = acc
        lastAcceptedAccuracy = acc
        return true
    }

    private var lastAcceptedAcc: Float = Float.MAX_VALUE

    private fun checkLastKnownLocations() {
        val lm = locationManager ?: return
        if (!hasLocationPermission(this)) return
        if (!isDeviceLocationEnabled(this)) return
        try {
            val now = System.currentTimeMillis()
            var gpsLoc: Location? = null
            var netLoc: Location? = null
            var fusedLoc: Location? = null
            var passiveLoc: Location? = null
            try {
                if (lm.allProviders.contains(LocationManager.GPS_PROVIDER)) {
                    gpsLoc = lm.getLastKnownLocation(LocationManager.GPS_PROVIDER)
                }
            } catch (e: Exception) {
            }
            try {
                if (lm.allProviders.contains(LocationManager.NETWORK_PROVIDER)) {
                    netLoc = lm.getLastKnownLocation(LocationManager.NETWORK_PROVIDER)
                }
            } catch (e: Exception) {
            }
            try {
                if (lm.allProviders.contains("fused")) {
                    fusedLoc = lm.getLastKnownLocation("fused")
                }
            } catch (e: Exception) {
            }
            try {
                if (lm.allProviders.contains(LocationManager.PASSIVE_PROVIDER)) {
                    passiveLoc = lm.getLastKnownLocation(LocationManager.PASSIVE_PROVIDER)
                }
            } catch (e: Exception) {
            }

            // Prefer satellite GPS_PROVIDER dynamically across the active polling window; switch to newer fused (<=40m) if GPS stalls
            val gpsFreshWindowMs = maxOf(6_000L, currentGpsIntervalMs + 2_000L)
            val gpsFresh = gpsLoc != null && (now - gpsLoc.time <= gpsFreshWindowMs)
            val fusedNewerAndGood = fusedLoc != null &&
                fusedLoc.accuracy <= 40f &&
                (gpsLoc == null || fusedLoc.time > gpsLoc.time + 3_000L)
            val primaryChosen = if (gpsFresh && !fusedNewerAndGood) {
                gpsLoc
            } else if (fusedNewerAndGood) {
                fusedLoc
            } else if (gpsLoc != null && netLoc != null) {
                val netTooCoarseOverGps = netLoc.accuracy > 65f && gpsLoc.accuracy <= 35f && (now - gpsLoc.time <= 25_000L)
                if (netTooCoarseOverGps || (gpsLoc.time >= netLoc.time - 8_000L && gpsLoc.accuracy <= netLoc.accuracy + 20f)) {
                    gpsLoc
                } else {
                    netLoc
                }
            } else {
                gpsLoc ?: fusedLoc ?: netLoc ?: passiveLoc
            }

            var chosen = primaryChosen
            if (chosen == null || (fusedLoc != null && fusedLoc.time > chosen.time + 3_000L && fusedLoc.accuracy <= 40f)) {
                if (fusedLoc != null && (gpsLoc == null || now - gpsLoc.time > gpsFreshWindowMs || fusedLoc.time > gpsLoc.time + 3_000L)) {
                    chosen = fusedLoc
                }
            }
            if (chosen == null) {
                chosen = passiveLoc
            }

            // Fallback to the latest fresh WebView-synced position only if LocationManager has no cached fix yet
            if (chosen == null) {
                val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                val syncedLat = java.lang.Double.longBitsToDouble(
                    prefs.getLong(KEY_LAST_SYNCED_LAT_BITS, java.lang.Double.doubleToRawLongBits(Double.NaN))
                )
                val syncedLon = java.lang.Double.longBitsToDouble(
                    prefs.getLong(KEY_LAST_SYNCED_LON_BITS, java.lang.Double.doubleToRawLongBits(Double.NaN))
                )
                val syncedTime = prefs.getLong(KEY_LAST_SYNCED_TIME, 0L)
                if (!syncedLat.isNaN() && !syncedLon.isNaN() && syncedTime > 0L && (now - syncedTime) <= 3 * 60_000L) {
                    val syncedAcc = prefs.getFloat(KEY_LAST_SYNCED_ACC, 20f)
                    chosen = Location("webview_synced").apply {
                        latitude = syncedLat
                        longitude = syncedLon
                        accuracy = syncedAcc
                        time = syncedTime
                    }
                }
            }

            if (chosen != null) {
                val chosenTime = chosen.time
                val isNewFix = chosenTime > lastEvaluatedFixTimeMs
                if (shouldAcceptNativeLocation(chosen, allowSameTimestampTick = true)) {
                    evaluateLocationAgainstGeofences(chosen, isNewFixSample = isNewFix)
                }
            }
        } catch (e: SecurityException) {
        } catch (e: Exception) {
        }
    }

    override fun onLocationChanged(location: Location) {
        if (!isDeviceLocationEnabled(this)) return
        if (shouldAcceptNativeLocation(location, allowSameTimestampTick = false)) {
            evaluateLocationAgainstGeofences(location, isNewFixSample = true)
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) {}

    override fun onProviderEnabled(provider: String) {
        wasDeviceLocationEnabledLastTick = true
        startLocationUpdates()
    }

    override fun onProviderDisabled(provider: String) {
        if (!isDeviceLocationEnabled(this)) {
            wasDeviceLocationEnabledLastTick = false
            stopGeofenceAudio(applicationContext)
            cancelAllGeofenceAlertNotifications(applicationContext)
            YaadAlarmPopupActivity.dismissIfMatching(Int.MIN_VALUE)
            LocalNotificationsPlugin.evaluateJsInWebView(
                "window.dispatchEvent(new CustomEvent('yaad:gps-disabled'));"
            )
        }
    }

    private fun isDeviceKeyguardLocked(): Boolean {
        return try {
            val km = getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager
            km?.isKeyguardLocked == true
        } catch (e: Exception) {
            false
        }
    }

    private fun isScreenInteractive(): Boolean {
        return try {
            val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.KITKAT_WATCH) {
                pm?.isInteractive == true
            } else {
                @Suppress("DEPRECATION")
                pm?.isScreenOn == true
            }
        } catch (e: Exception) {
            true
        }
    }

    private fun isScreenOffOrLocked(): Boolean {
        return isInScreenOffSession || !isScreenInteractive() || isDeviceKeyguardLocked()
    }

    private fun toPersianDigits(input: String): String {
        val persian = charArrayOf('۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹')
        val sb = StringBuilder(input.length)
        for (ch in input) {
            if (ch in '0'..'9') {
                sb.append(persian[ch - '0'])
            } else {
                sb.append(ch)
            }
        }
        return sb.toString()
    }

    private fun evaluateLocationAgainstGeofences(location: Location, isNewFixSample: Boolean = true) {
        evaluateLocationAgainstGeofencesZoneDetector(location, isNewFixSample)
    }

    private fun evaluateLocationAgainstGeofencesZoneDetector(location: Location, isNewFixSample: Boolean) {
        try {
            val appInForeground = LocalNotificationsPlugin.isAppInForeground(this)
            val screenOffOrLocked = isScreenOffOrLocked()
            val now = System.currentTimeMillis()
            val fixTimeMs = if (location.time > 0L) location.time else now
            val tSec = now / 1000.0
            if (isNewFixSample && location.time > lastEvaluatedFixTimeMs) {
                lastEvaluatedFixTimeMs = location.time
            }

            if (appInForeground) {
                if (!screenOffOrLocked) {
                    cancelAllGeofenceAlertNotifications(this)
                    if (YaadAlarmPopupActivity.isShowingGeofencePopup()) {
                        YaadAlarmPopupActivity.dismissIfMatching(Int.MIN_VALUE)
                    }
                }
                if (isNewFixSample || lastWebViewDispatchedLat.isNaN()) {
                    val lat = location.latitude
                    val lon = location.longitude
                    val acc = location.accuracy
                    val movedMeters = if (!lastWebViewDispatchedLat.isNaN() && !lastWebViewDispatchedLon.isNaN()) {
                        calculateHaversineMeters(lastWebViewDispatchedLat, lastWebViewDispatchedLon, lat, lon)
                    } else {
                        Int.MAX_VALUE
                    }
                    if (now - lastWebViewDispatchedTimeMs >= 850L || movedMeters >= 2) {
                        lastWebViewDispatchedTimeMs = now
                        lastWebViewDispatchedLat = lat
                        lastWebViewDispatchedLon = lon
                        val spdJs = if (location.hasSpeed()) location.speed.toDouble().toString() else "null"
                        LocalNotificationsPlugin.evaluateJsInWebView(
                            "window.dispatchEvent(new CustomEvent('yaad:native-location', { detail: { latitude: \$lat, longitude: \$lon, accuracy: \$acc, speed: \$spdJs, timestamp: \$fixTimeMs } }));"
                        )
                    }
                }
            }

            val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            val isEn = prefs.getString(KEY_LANGUAGE, "fa") == "en"
            val rawItems = prefs.getString(KEY_ITEMS_JSON, "[]") ?: "[]"
            val arr = JSONArray(rawItems)
            if (arr.length() == 0) return

            val accuracyMeters = if (location.hasAccuracy() && location.accuracy > 0f) location.accuracy.toDouble() else 20.0
            val editor = prefs.edit()
            var prefsModified = false

            data class ZoneAlertCandidate(
                val id: String,
                val title: String,
                val statusPhrase: String,
                val eventType: String,
                val sonarMode: String,
                val distance: Int,
                val radius: Int,
                val targetDistance: Int,
                val targetLat: Double,
                val targetLon: Double,
                val visualOnlyBanner: Boolean,
                val visualBannerText: String,
                val is5Hz: Boolean,
                val playAudio: Boolean
            )

            val activeCandidates = ArrayList<ZoneAlertCandidate>()
            var minMarginMeters = Double.POSITIVE_INFINITY
            var hasAnyActivePhase = false
            var hasArmedInsideExit = false
            var maxObservedSpeedMps = 0.0
            val hasGpsSpeed = location.hasSpeed()
            val gpsSpeedMps = if (hasGpsSpeed) location.speed.toDouble() else 0.0
            val isOutOfAppSession = !appInForeground || screenOffOrLocked

            for (i in 0 until arr.length()) {
                val item = arr.optJSONObject(i) ?: continue
                val id = item.optString("id", "")
                if (id.isEmpty()) continue

                val pausedUntilKey = "paused_until_\$id"
                val pausedUntil = prefs.getLong(pausedUntilKey, 0L)
                val isPaused = pausedUntil > now
                if (pausedUntil in 1..now) {
                    val cleanId = id.removePrefix("loc_").removePrefix("rem_")
                    for (sfx in listOf(id, cleanId, "loc_\$cleanId", "rem_\$cleanId")) {
                        editor.remove("paused_until_\$sfx")
                        editor.remove("cooldown_until_\$sfx")
                        editor.putBoolean("completed_cycle_\$sfx", false)
                        editor.putBoolean("sonar_done_\$sfx", false)
                        editor.putBoolean("zd_ui_done_\$sfx", false)
                        editor.remove("five_hz_start_\$sfx")
                        editor.remove("banner_start_\$sfx")
                        editor.remove("banner_text_\$sfx")
                        val prefix = "\${sfx}_"
                        for (k in wokenAlertPhaseSet.toList()) {
                            if (k.startsWith(prefix)) wokenAlertPhaseSet.remove(k)
                        }
                    }
                    prefsModified = true
                }

                val title = item.optString("title", "")
                val itemType = item.optString("type", "location")
                val rawCustomMessage = item.optString("customMessage", "").trim()
                val customAnnouncement = if (rawCustomMessage.isNotEmpty() && (itemType == "location" || rawCustomMessage != title)) rawCustomMessage else ""
                val playAudioEnabled = item.optBoolean("playAudio", true)
                val targetLat = item.optDouble("latitude", Double.NaN)
                val targetLon = item.optDouble("longitude", Double.NaN)
                if (targetLat.isNaN() || targetLon.isNaN()) continue

                val radius = item.optInt("radius", 200).coerceAtLeast(20)
                val rMeters = radius.toDouble()
                val rcMeters = computeZoneRc(rMeters)
                val exitWarnMeters = rcMeters
                val rawTriggerOn = item.optString("triggerOn", "enter")
                val triggerOn = when (rawTriggerOn) {
                    "exit" -> "exit"
                    "both" -> "both"
                    else -> "enter"
                }
                val matchExit = triggerOn == "exit" || triggerOn == "both"
                val matchEnter = triggerOn == "enter" || triggerOn == "both"

                val rawDistanceDouble = calculateHaversineMetersDouble(
                    location.latitude,
                    location.longitude,
                    targetLat,
                    targetLon
                )

                val state = loadZoneFenceState(prefs, id)
                val prevEnterPhase = state.enterPhase
                val shouldRunStep = !state.hasInit || (
                    isNewFixSample &&
                        (fixTimeMs > state.lastFixMs || (location.provider != LocationManager.PASSIVE_PROVIDER && fixTimeMs != state.lastFixMs)) &&
                        (fixTimeMs != state.lastFixMs || kotlin.math.abs(rawDistanceDouble - state.lastRawD) > 0.01)
                )

                var emittedEvent = ""
                if (shouldRunStep) {
                    state.lastFixMs = fixTimeMs
                    state.lastRawD = rawDistanceDouble
                    val res = zoneDetectorStep(
                        state = state,
                        d = rawDistanceDouble,
                        acc = accuracyMeters,
                        t = tSec,
                        rMeters = rMeters,
                        matchEnter = matchEnter,
                        matchExit = matchExit,
                        hasGpsSpeed = hasGpsSpeed,
                        gpsSpeedMps = gpsSpeedMps,
                        fixSec = fixTimeMs / 1000.0
                    )
                    emittedEvent = res.event
                    if (res.stateDirty) {
                        saveZoneFenceState(editor, id, state)
                        prefsModified = true
                    }
                }
                if (state.lastEffSpeed > maxObservedSpeedMps) {
                    maxObservedSpeedMps = state.lastEffSpeed
                }

                val evalDm = if (state.hasInit && state.lastDm.isFinite()) state.lastDm else rawDistanceDouble
                val distanceInt = evalDm.roundToInt()
                val fenceMargin = when {
                    matchExit && !matchEnter -> minOf(kotlin.math.abs(evalDm - exitWarnMeters), kotlin.math.abs(evalDm - rMeters))
                    matchEnter && !matchExit -> minOf(kotlin.math.abs(evalDm - rcMeters), kotlin.math.abs(evalDm - rMeters))
                    else -> minOf(kotlin.math.abs(evalDm - rcMeters), kotlin.math.abs(evalDm - exitWarnMeters), kotlin.math.abs(evalDm - rMeters))
                }
                if (fenceMargin < minMarginMeters) {
                    minMarginMeters = fenceMargin
                }
                if (state.exitPhase == "ACTIVE" || state.enterPhase == "ACTIVE" || state.enterPhase == "PRE_ACTIVE") {
                    hasAnyActivePhase = true
                }
                if (matchExit && state.pos == "IN" && (state.exitArmed || state.exitPhase == "ACTIVE")) {
                    hasArmedInsideExit = true
                }

                val fiveHzKey = "five_hz_start_\$id"
                val bannerStartKey = "banner_start_\$id"
                val bannerTextKey = "banner_text_\$id"
                val sonarDoneKey = "sonar_done_\$id"
                val completedCycleKey = "completed_cycle_\$id"
                val uiDoneKey = "zd_ui_done_\$id"

                if (emittedEvent == "EXIT_CANCEL" && matchExit) {
                    editor.remove(fiveHzKey)
                    editor.remove(bannerStartKey)
                    editor.remove(bannerTextKey)
                    editor.putBoolean(sonarDoneKey, false)
                    editor.putBoolean(completedCycleKey, false)
                    editor.putBoolean(uiDoneKey, false)
                    wokenAlertPhaseSet.remove("\${id}_exit")
                    prefsModified = true
                    val notifIdToClose = geofenceNotifId(id)
                    if (activeGeofenceNotificationId == notifIdToClose) {
                        stopGeofenceAudio(applicationContext, notifIdToClose)
                        YaadAlarmPopupActivity.dismissIfMatching(notifIdToClose)
                    } else {
                        NotificationManagerCompat.from(this).cancel(notifIdToClose)
                    }
                } else if (emittedEvent == "ENTER_CANCEL" && matchEnter) {
                    editor.remove(fiveHzKey)
                    editor.remove(bannerStartKey)
                    editor.remove(bannerTextKey)
                    editor.putBoolean(sonarDoneKey, false)
                    editor.putBoolean(completedCycleKey, false)
                    editor.putBoolean(uiDoneKey, false)
                    wokenAlertPhaseSet.remove("\${id}_enter")
                    prefsModified = true
                    val notifIdToClose = geofenceNotifId(id)
                    if (activeGeofenceNotificationId == notifIdToClose) {
                        stopGeofenceAudio(applicationContext, notifIdToClose)
                        YaadAlarmPopupActivity.dismissIfMatching(notifIdToClose)
                    } else {
                        NotificationManagerCompat.from(this).cancel(notifIdToClose)
                    }
                } else if (emittedEvent == "EXIT_START" && matchExit) {
                    editor.remove(fiveHzKey)
                    editor.remove(bannerStartKey)
                    editor.remove(bannerTextKey)
                    editor.putBoolean(sonarDoneKey, false)
                    editor.putBoolean(completedCycleKey, false)
                    editor.putBoolean(uiDoneKey, false)
                    wokenAlertPhaseSet.remove("\${id}_exit")
                    prefsModified = true
                } else if (emittedEvent == "ENTER_PRE" && matchEnter) {
                    editor.remove(fiveHzKey)
                    editor.remove(bannerStartKey)
                    editor.remove(bannerTextKey)
                    editor.putBoolean(sonarDoneKey, false)
                    editor.putBoolean(completedCycleKey, false)
                    editor.putBoolean(uiDoneKey, false)
                    wokenAlertPhaseSet.remove("\${id}_enter")
                    prefsModified = true
                } else if (emittedEvent == "ENTER" && matchEnter) {
                    val alreadyStoppedInPre = prevEnterPhase == "PRE_ACTIVE" &&
                        (prefs.getBoolean(uiDoneKey, false) || prefs.getBoolean(completedCycleKey, false))
                    if (!alreadyStoppedInPre) {
                        editor.remove(fiveHzKey)
                        editor.remove(bannerStartKey)
                        editor.remove(bannerTextKey)
                        editor.putBoolean(sonarDoneKey, false)
                        editor.putBoolean(completedCycleKey, false)
                        editor.putBoolean(uiDoneKey, false)
                        if (prevEnterPhase != "PRE_ACTIVE" || !YaadAlarmPopupActivity.isShowingGeofencePopup()) {
                            wokenAlertPhaseSet.remove("\${id}_enter")
                        }
                        prefsModified = true
                    }
                } else if (emittedEvent == "EXIT_CROSS" && matchExit) {
                    editor.putLong(fiveHzKey, now)
                    editor.remove(bannerStartKey)
                    editor.remove(bannerTextKey)
                    editor.putBoolean(sonarDoneKey, false)
                    editor.putBoolean(completedCycleKey, false)
                    editor.putBoolean(uiDoneKey, false)
                    wokenAlertPhaseSet.remove("\${id}_exit")
                    prefsModified = true
                } else if (emittedEvent == "ARRIVED" && matchEnter) {
                    val alreadyStoppedInPre = prevEnterPhase == "PRE_ACTIVE" &&
                        (prefs.getBoolean(uiDoneKey, false) || prefs.getBoolean(completedCycleKey, false))
                    if (!alreadyStoppedInPre) {
                        editor.putLong(fiveHzKey, now)
                        editor.remove(bannerStartKey)
                        editor.remove(bannerTextKey)
                        editor.putBoolean(sonarDoneKey, false)
                        editor.putBoolean(completedCycleKey, false)
                        editor.putBoolean(uiDoneKey, false)
                        if (prevEnterPhase != "PRE_ACTIVE" || !YaadAlarmPopupActivity.isShowingGeofencePopup()) {
                            wokenAlertPhaseSet.remove("\${id}_enter")
                        }
                        prefsModified = true
                    }
                }

                // Clear uiDone & cycle flags when returning cleanly to NONE for the active direction(s)
                val directionIdle = (!matchExit || state.exitPhase == "NONE") && (!matchEnter || state.enterPhase == "NONE")
                if (directionIdle && (prefs.getBoolean(uiDoneKey, false) || prefs.getBoolean(completedCycleKey, false) || prefs.getBoolean(sonarDoneKey, false) || prefs.getLong(fiveHzKey, 0L) > 0L || prefs.getLong(bannerStartKey, 0L) > 0L)) {
                    editor.putBoolean(uiDoneKey, false)
                    editor.putBoolean(completedCycleKey, false)
                    editor.putBoolean(sonarDoneKey, false)
                    editor.remove(fiveHzKey)
                    editor.remove(bannerStartKey)
                    editor.remove(bannerTextKey)
                    wokenAlertPhaseSet.remove("\${id}_exit")
                    wokenAlertPhaseSet.remove("\${id}_enter")
                    prefsModified = true
                }

                if (isPaused || !isOutOfAppSession) {
                    continue
                }

                val uiDone = prefs.getBoolean(uiDoneKey, false) || prefs.getBoolean(completedCycleKey, false)
                if (uiDone) {
                    continue
                }

                var fiveHzStart = prefs.getLong(fiveHzKey, 0L)
                val bannerStart = prefs.getLong(bannerStartKey, 0L)
                val bannerText = prefs.getString(bannerTextKey, "") ?: ""
                val sonarDone = prefs.getBoolean(sonarDoneKey, false)

                val activeExitTerminal = matchExit && (state.exitPhase == "CROSSED" || (fiveHzStart > 0L && state.exitPhase != "ACTIVE" && state.enterPhase == "NONE"))
                val activeEnterTerminal = matchEnter && state.enterPhase == "ARRIVED"

                if (bannerStart > 0L && (activeExitTerminal || activeEnterTerminal)) {
                    val elapsedBannerMs = (now - bannerStart).coerceAtLeast(0L)
                    if (elapsedBannerMs >= 10_000L) {
                        editor.remove(bannerStartKey)
                        editor.remove(bannerTextKey)
                        editor.remove(fiveHzKey)
                        editor.putBoolean(completedCycleKey, true)
                        editor.putBoolean(sonarDoneKey, true)
                        editor.putBoolean(uiDoneKey, true)
                        prefsModified = true
                        val notifIdToClose = geofenceNotifId(id)
                        stopGeofenceAudio(applicationContext, notifIdToClose)
                        YaadAlarmPopupActivity.dismissIfMatching(notifIdToClose)
                        continue
                    } else {
                        val isExitBanner = state.exitPhase == "CROSSED" && matchExit
                        val targetDist = if (isExitBanner) 0 else distanceInt
                        activeCandidates.add(
                            ZoneAlertCandidate(
                                id = id,
                                title = title,
                                statusPhrase = bannerText,
                                eventType = "visual_banner",
                                sonarMode = if (isExitBanner) "exit" else "enter",
                                distance = distanceInt,
                                radius = radius,
                                targetDistance = targetDist,
                                targetLat = targetLat,
                                targetLon = targetLon,
                                visualOnlyBanner = true,
                                visualBannerText = bannerText,
                                is5Hz = false,
                                playAudio = false
                            )
                        )
                        continue
                    }
                }

                if (matchExit && state.exitPhase == "CROSSED") {
                    if (fiveHzStart == 0L && !sonarDone) {
                        fiveHzStart = now
                        editor.putLong(fiveHzKey, now)
                        prefsModified = true
                    }
                    if (fiveHzStart > 0L) {
                        val exitedMsg = if (customAnnouncement.isNotEmpty()) customAnnouncement else if (isEn) "Exited geofence «\$title»" else "خارج شدن از حصار مکانی «\$title»"
                        val elapsed5Hz = (now - fiveHzStart).coerceAtLeast(0L)
                        if (elapsed5Hz < 10_000L) {
                            activeCandidates.add(
                                ZoneAlertCandidate(
                                    id = id,
                                    title = title,
                                    statusPhrase = exitedMsg,
                                    eventType = "exit",
                                    sonarMode = "exit",
                                    distance = distanceInt,
                                    radius = radius,
                                    targetDistance = 0,
                                    targetLat = targetLat,
                                    targetLon = targetLon,
                                    visualOnlyBanner = false,
                                    visualBannerText = exitedMsg,
                                    is5Hz = true,
                                    playAudio = playAudioEnabled
                                )
                            )
                        } else {
                            editor.remove(fiveHzKey)
                            editor.putLong(bannerStartKey, now)
                            editor.putString(bannerTextKey, exitedMsg)
                            editor.putBoolean(sonarDoneKey, true)
                            prefsModified = true
                            activeCandidates.add(
                                ZoneAlertCandidate(
                                    id = id,
                                    title = title,
                                    statusPhrase = exitedMsg,
                                    eventType = "visual_banner",
                                    sonarMode = "exit",
                                    distance = distanceInt,
                                    radius = radius,
                                    targetDistance = 0,
                                    targetLat = targetLat,
                                    targetLon = targetLon,
                                    visualOnlyBanner = true,
                                    visualBannerText = exitedMsg,
                                    is5Hz = false,
                                    playAudio = false
                                )
                            )
                        }
                        continue
                    }
                }

                if (matchEnter && state.enterPhase == "ARRIVED") {
                    if (fiveHzStart == 0L && !sonarDone) {
                        fiveHzStart = now
                        editor.putLong(fiveHzKey, now)
                        prefsModified = true
                    }
                    if (fiveHzStart > 0L) {
                        val centerMsg = if (customAnnouncement.isNotEmpty()) customAnnouncement else if (isEn) "Arrived at central zone of «\$title»" else "رسیدن به ناحیه مرکزی «\$title»"
                        val elapsed5Hz = (now - fiveHzStart).coerceAtLeast(0L)
                        if (elapsed5Hz < 10_000L) {
                            activeCandidates.add(
                                ZoneAlertCandidate(
                                    id = id,
                                    title = title,
                                    statusPhrase = centerMsg,
                                    eventType = "arrived_under_10m",
                                    sonarMode = "enter",
                                    distance = distanceInt,
                                    radius = radius,
                                    targetDistance = distanceInt,
                                    targetLat = targetLat,
                                    targetLon = targetLon,
                                    visualOnlyBanner = false,
                                    visualBannerText = centerMsg,
                                    is5Hz = true,
                                    playAudio = playAudioEnabled
                                )
                            )
                        } else {
                            editor.remove(fiveHzKey)
                            editor.putLong(bannerStartKey, now)
                            editor.putString(bannerTextKey, centerMsg)
                            editor.putBoolean(sonarDoneKey, true)
                            prefsModified = true
                            activeCandidates.add(
                                ZoneAlertCandidate(
                                    id = id,
                                    title = title,
                                    statusPhrase = centerMsg,
                                    eventType = "visual_banner",
                                    sonarMode = "enter",
                                    distance = distanceInt,
                                    radius = radius,
                                    targetDistance = distanceInt,
                                    targetLat = targetLat,
                                    targetLon = targetLon,
                                    visualOnlyBanner = true,
                                    visualBannerText = centerMsg,
                                    is5Hz = false,
                                    playAudio = false
                                )
                            )
                        }
                        continue
                    }
                }

                if (matchExit && state.exitPhase == "ACTIVE" && !sonarDone) {
                    val exitingMsg = if (customAnnouncement.isNotEmpty()) customAnnouncement else if (isEn) "Exiting «\$title»" else "در حال خروج از حصار مکانی «\$title»"
                    val distToBoundary = maxOf(0, radius - distanceInt)
                    activeCandidates.add(
                        ZoneAlertCandidate(
                            id = id,
                            title = title,
                            statusPhrase = exitingMsg,
                            eventType = "exit",
                            sonarMode = "exit",
                            distance = distanceInt,
                            radius = radius,
                            targetDistance = distToBoundary,
                            targetLat = targetLat,
                            targetLon = targetLon,
                            visualOnlyBanner = false,
                            visualBannerText = exitingMsg,
                            is5Hz = false,
                            playAudio = playAudioEnabled
                        )
                    )
                } else if (matchEnter && (state.enterPhase == "ACTIVE" || state.enterPhase == "PRE_ACTIVE") && !sonarDone) {
                    val isPreEnter = state.enterPhase == "PRE_ACTIVE"
                    val statusMsg = if (customAnnouncement.isNotEmpty()) {
                        customAnnouncement
                    } else if (isPreEnter) {
                        if (isEn) "Approaching «\$title» (~20s to border)" else "نزدیک شدن به «\$title» (حدود ۲۰ ثانیه تا مرز)"
                    } else {
                        if (isEn) "Entered «\$title»" else "ورود به حصار مکانی «\$title»"
                    }
                    activeCandidates.add(
                        ZoneAlertCandidate(
                            id = id,
                            title = title,
                            statusPhrase = statusMsg,
                            eventType = "enter",
                            sonarMode = "enter",
                            distance = distanceInt,
                            radius = radius,
                            targetDistance = distanceInt,
                            targetLat = targetLat,
                            targetLon = targetLon,
                            visualOnlyBanner = false,
                            visualBannerText = statusMsg,
                            is5Hz = false,
                            playAudio = playAudioEnabled
                        )
                    )
                }
            }

            if (prefsModified) {
                editor.apply()
            }

            lastMaxZoneSpeedMps = maxObservedSpeedMps

            updateZoneDetectorLocationInterval(
                minMarginMeters = minMarginMeters,
                hasAnyActivePhase = hasAnyActivePhase || activeCandidates.isNotEmpty(),
                location = location,
                isNewFixSample = isNewFixSample,
                nowMs = now,
                hasArmedInsideExit = hasArmedInsideExit
            )

            if (appInForeground && !screenOffOrLocked) {
                if (sonarLoopActive) {
                    sonarLoopActive = false
                    try {
                        sonarThread?.interrupt()
                    } catch (e: Exception) {
                    }
                    sonarThread = null
                }
                return
            }

            if (activeCandidates.isEmpty()) {
                wokenAlertPhaseSet.clear()
                if (sonarLoopActive || activeGeofenceNotificationId != Int.MIN_VALUE) {
                    stopGeofenceAudio(applicationContext)
                } else {
                    activeGeofenceNotificationId = Int.MIN_VALUE
                    activeGeofenceItemId = ""
                    lastActiveMultiCardsJson = ""
                }
                return
            }

            activeCandidates.sortBy { it.targetDistance }

            val topSonarCandidate = activeCandidates.firstOrNull { !it.visualOnlyBanner && it.playAudio }
            val topOverall = activeCandidates.first()

            val multiCardsArr = JSONArray()
            for (cand in activeCandidates) {
                val cardObj = JSONObject().apply {
                    put("id", cand.id)
                    put("notificationId", geofenceNotifId(cand.id))
                    put("title", cand.title)
                    put("subtitle", cand.statusPhrase)
                    put("distance", cand.distance)
                    put("radius", cand.radius)
                    put("latitude", cand.targetLat)
                    put("longitude", cand.targetLon)
                    put("sub10m", cand.is5Hz && cand.sonarMode == "enter")
                    put("visualOnlyBanner", cand.visualOnlyBanner)
                    put("visualBannerText", cand.visualBannerText)
                }
                multiCardsArr.put(cardObj)
            }
            val multiCardsStr = if (activeCandidates.size > 1) multiCardsArr.toString() else ""
            lastActiveMultiCardsJson = multiCardsStr

            val topBearingDeg = computeBearingDeg(
                topOverall.targetLat,
                topOverall.targetLon,
                location.latitude,
                location.longitude
            )

            activeGeofenceNotificationId = geofenceNotifId(topOverall.id)
            activeGeofenceItemId = topOverall.id
            activeGeofenceTitle = topOverall.title
            activeGeofenceDescription = topOverall.statusPhrase
            activeGeofenceCustomMessage = topOverall.visualBannerText
            activeGeofenceEventType = topOverall.eventType
            activeGeofenceRadius = topOverall.radius
            activeGeofenceLat = topOverall.targetLat
            activeGeofenceLon = topOverall.targetLon
            activeGeofenceBearingDeg = topBearingDeg
            activeGeofenceSonarMode = topOverall.sonarMode
            activeGeofenceIsEn = isEn
            liveSonarDistanceMeters = topOverall.distance
            liveSonarRadiusMeters = topOverall.radius

            if (YaadAlarmPopupActivity.isPhoneCallActiveOrRinging(this)) {
                pauseSonarForPhoneCall(this)
                YaadAlarmPopupActivity.yieldActivePopupForPhoneCall(this)
                YaadAlarmPopupActivity.suspendGeofencePopupForPhoneCall(
                    this,
                    activeGeofenceNotificationId,
                    null,
                    activeGeofenceItemId
                )
                return
            }

            for ((idx, cand) in activeCandidates.withIndex()) {
                val candBearing = computeBearingDeg(
                    cand.targetLat,
                    cand.targetLon,
                    location.latitude,
                    location.longitude
                )
                fireOutOfAppGeofenceAlert(
                    id = cand.id,
                    title = cand.title,
                    statusPhrase = cand.statusPhrase,
                    eventType = cand.eventType,
                    sonarMode = cand.sonarMode,
                    is5Hz = cand.is5Hz,
                    distance = cand.distance,
                    radius = cand.radius,
                    targetLat = cand.targetLat,
                    targetLon = cand.targetLon,
                    bearingDeg = candBearing,
                    isEn = isEn,
                    visualOnlyBanner = cand.visualOnlyBanner,
                    visualBannerText = cand.visualBannerText,
                    isTopPriority = (idx == 0),
                    multiCardsJson = multiCardsStr
                )
            }

            if (topSonarCandidate != null && !geofenceAudioMuted) {
                updateLiveSonarDistance(topSonarCandidate.distance, topSonarCandidate.radius, topSonarCandidate.sonarMode)
                YaadAlarmPopupActivity.updateLiveGeofenceDistance(
                    topOverall.distance,
                    topOverall.radius,
                    topOverall.is5Hz,
                    topBearingDeg,
                    topOverall.sonarMode,
                    topOverall.visualOnlyBanner,
                    multiCardsJson = multiCardsStr,
                    subtitleText = topOverall.statusPhrase
                )
                if (!sonarLoopActive) {
                    val notifId = geofenceNotifId(topSonarCandidate.id)
                    startNativeSubmarineSonarLoop(
                        applicationContext,
                        topSonarCandidate.distance,
                        topSonarCandidate.radius,
                        notifId,
                        topSonarCandidate.sonarMode
                    )
                }
            } else {
                if (sonarLoopActive) {
                    sonarLoopActive = false
                    try {
                        sonarThread?.interrupt()
                    } catch (e: Exception) {
                    }
                    sonarThread = null
                }
                YaadAlarmPopupActivity.updateLiveGeofenceDistance(
                    topOverall.distance,
                    topOverall.radius,
                    topOverall.is5Hz,
                    topBearingDeg,
                    topOverall.sonarMode,
                    topOverall.visualOnlyBanner,
                    multiCardsJson = multiCardsStr,
                    subtitleText = topOverall.statusPhrase
                )
            }
        } catch (e: Exception) {
        }
    }


    private fun computeBearingDeg(
        targetLat: Double,
        targetLon: Double,
        userLat: Double,
        userLon: Double
    ): Float {
        if (targetLat.isNaN() || targetLon.isNaN() || userLat.isNaN() || userLon.isNaN()) return 300f
        val phi1 = Math.toRadians(targetLat)
        val phi2 = Math.toRadians(userLat)
        val dLon = Math.toRadians(userLon - targetLon)
        val y = sin(dLon) * cos(phi2)
        val x = cos(phi1) * sin(phi2) - sin(phi1) * cos(phi2) * cos(dLon)
        val deg = (Math.toDegrees(atan2(y, x)) + 360.0) % 360.0
        return deg.toFloat()
    }

    private fun updateActiveStatusBarNotificationDistance(newDistance: Int) {
        val notifId = activeGeofenceNotificationId
        if (notifId == Int.MIN_VALUE || activeGeofenceItemId.isEmpty()) return
        lastNotifiedStatusBarDistance = newDistance
        // Do NOT re-post status-bar notification on distance ticks; once a bannered notification
        // has moved to the notification drawer list after ~3s, it must never be re-emitted.
    }

    private fun fireOutOfAppGeofenceAlert(
        id: String,
        title: String,
        statusPhrase: String,
        eventType: String,
        sonarMode: String = "enter",
        is5Hz: Boolean = false,
        distance: Int,
        radius: Int,
        targetLat: Double,
        targetLon: Double,
        bearingDeg: Float = 300f,
        isEn: Boolean,
        visualOnlyBanner: Boolean = false,
        visualBannerText: String = "",
        isTopPriority: Boolean = true,
        multiCardsJson: String = ""
    ) {
        try {
            val screenCurrentlyInteractive = isScreenInteractive()
            val screenOffOrLocked = isInScreenOffSession || !screenCurrentlyInteractive || isDeviceKeyguardLocked()
            if (LocalNotificationsPlugin.isAppInForeground(this) && !screenOffOrLocked) {
                return
            }
            val wasScreenOffBeforeWake = isInScreenOffSession || !screenCurrentlyInteractive
            val keepAwakeDurationMs = if (wasScreenOffBeforeWake) {
                YaadAlarmPopupActivity.SCREEN_OFF_KEEP_AWAKE_MS
            } else {
                YaadAlarmPopupActivity.SCREEN_ON_KEEP_AWAKE_MS
            }

            val isSub10m = eventType == "arrived_under_10m"
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val alertChannelId = "yaad_channel_v7_geofence_lockscreen"
            val shadeChannelId = "yaad_channel_v7_geofence_shade"
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                if (nm.getNotificationChannel(alertChannelId) == null) {
                    val ch = NotificationChannel(
                        alertChannelId,
                        "YAAD Geofence Radar & Lockscreen Alerts",
                        NotificationManager.IMPORTANCE_HIGH
                    ).apply {
                        this.description = "Geofence radar and target arrival alerts on lockscreen and status bar"
                        enableVibration(true)
                        vibrationPattern = longArrayOf(0, 450, 180, 450)
                        lockscreenVisibility = android.app.Notification.VISIBILITY_PUBLIC
                        setSound(null, null)
                    }
                    nm.createNotificationChannel(ch)
                }
                if (nm.getNotificationChannel(shadeChannelId) == null) {
                    val shadeCh = NotificationChannel(
                        shadeChannelId,
                        "YAAD Geofence Active List",
                        NotificationManager.IMPORTANCE_LOW
                    ).apply {
                        this.description = "Active geofence notifications in the notification drawer after 3s heads-up"
                        enableVibration(false)
                        lockscreenVisibility = android.app.Notification.VISIBILITY_PUBLIC
                        setSound(null, null)
                    }
                    nm.createNotificationChannel(shadeCh)
                }
            }

            val (notifTitle, notifBody) = buildStatusBarTitleAndBody(
                title = title,
                statusPhrase = statusPhrase,
                distance = distance,
                radius = radius,
                isEn = isEn,
                visualOnlyBanner = visualOnlyBanner,
                visualBannerText = visualBannerText
            )

            val notificationId = geofenceNotifId(id)

            if (isTopPriority) {
                activeGeofenceNotificationId = notificationId
                activeGeofenceItemId = id
                activeGeofenceTitle = title
                activeGeofenceDescription = statusPhrase
                activeGeofenceCustomMessage = visualBannerText
                activeGeofenceEventType = eventType
                activeGeofenceRadius = radius
                activeGeofenceLat = targetLat
                activeGeofenceLon = targetLon
                activeGeofenceBearingDeg = bearingDeg
                activeGeofenceSonarMode = sonarMode
                activeGeofenceIsEn = isEn
                lastNotifiedStatusBarDistance = distance
            }

            val popupAlreadyShowing = YaadAlarmPopupActivity.isShowingGeofencePopup()
            val wakePhaseKey = "\${id}_\${sonarMode}"
            val nowWakeMs = System.currentTimeMillis()
            // Emit the status-bar banner and full-screen alert ONCE per geofence enter/exit cycle
            // so bannered notifications never re-emit after going into the notification list!
            val isFirstWakeForPhase = isTopPriority && wokenAlertPhaseSet.add(wakePhaseKey)
            if (isFirstWakeForPhase) {
                lastPhaseWakeTimestampMap[wakePhaseKey] = nowWakeMs
            }

            val shouldLaunchFullScreenPopup = isTopPriority && isFirstWakeForPhase

            if (shouldLaunchFullScreenPopup && wasScreenOffBeforeWake) {
                wakeScreenForLockscreenAlert(keepAwakeDurationMs)
            }

            val shouldPostNotif = shouldLaunchFullScreenPopup
            val shouldUseLiveUpdate = !shouldLaunchFullScreenPopup

            val sourceJsonStr = buildAndPostStatusBarNotification(
                notificationId = notificationId,
                id = id,
                notifTitle = notifTitle,
                notifBody = notifBody,
                isSub10m = isSub10m,
                distance = distance,
                radius = radius,
                targetLat = targetLat,
                targetLon = targetLon,
                bearingDeg = bearingDeg,
                sonarMode = sonarMode,
                isEn = isEn,
                isLiveUpdate = shouldUseLiveUpdate,
                showFullScreen = shouldLaunchFullScreenPopup,
                postToStatusBar = shouldPostNotif,
                visualOnlyBanner = visualOnlyBanner,
                visualBannerText = visualBannerText,
                multiCardsJson = multiCardsJson,
                wasScreenOff = wasScreenOffBeforeWake,
                keepScreenOnDurationMs = keepAwakeDurationMs
            )

            if (shouldLaunchFullScreenPopup) {
                lastOutOfAppPopupLaunchAttemptMs = nowWakeMs
                YaadAlarmPopupActivity.launch(
                    this,
                    notificationId,
                    sourceJsonStr,
                    wakeScreenOnce = true,
                    forceScreenOffDuration = wasScreenOffBeforeWake
                )
            }
        } catch (e: Exception) {
        }
    }

    private fun wakeScreenForLockscreenAlert(durationMs: Long = YaadAlarmPopupActivity.SCREEN_OFF_KEEP_AWAKE_MS) {
        try {
            val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
            @Suppress("DEPRECATION")
            val wl = pm.newWakeLock(
                PowerManager.SCREEN_BRIGHT_WAKE_LOCK or
                    PowerManager.ACQUIRE_CAUSES_WAKEUP or
                    PowerManager.ON_AFTER_RELEASE,
                "yaad:geofenceScreenWakeUp"
            )
            wl.setReferenceCounted(false)
            wl.acquire(durationMs.coerceIn(YaadAlarmPopupActivity.SCREEN_ON_KEEP_AWAKE_MS, YaadAlarmPopupActivity.SCREEN_OFF_KEEP_AWAKE_MS))
        } catch (e: Exception) {
        }
    }

    private fun buildAndPostStatusBarNotification(
        notificationId: Int,
        id: String,
        notifTitle: String,
        notifBody: String,
        isSub10m: Boolean,
        distance: Int,
        radius: Int,
        targetLat: Double,
        targetLon: Double,
        bearingDeg: Float = activeGeofenceBearingDeg,
        sonarMode: String = activeGeofenceSonarMode,
        isEn: Boolean,
        isLiveUpdate: Boolean,
        showFullScreen: Boolean,
        postToStatusBar: Boolean = true,
        visualOnlyBanner: Boolean = false,
        visualBannerText: String = "",
        multiCardsJson: String = "",
        wasScreenOff: Boolean = false,
        keepScreenOnDurationMs: Long = YaadAlarmPopupActivity.SCREEN_ON_KEEP_AWAKE_MS
    ): String {
        val alertChannelId = "yaad_channel_v7_geofence_lockscreen"
        val shadeChannelId = "yaad_channel_v7_geofence_shade"
        val targetChannelId = if (showFullScreen) alertChannelId else shadeChannelId

        val extraJson = JSObject().apply {
            put("geofence", true)
            put("geofenceItemId", id)
            put("sub10m", isSub10m)
            put("distance", distance)
            put("radius", radius)
            put("latitude", targetLat)
            put("longitude", targetLon)
            put("bearingDeg", bearingDeg.toDouble())
            put("sonarMode", sonarMode)
            put("language", if (isEn) "en" else "fa")
            put("theme", getActiveAppTheme(this@YaadGeofenceService))
            put("visualOnlyBanner", visualOnlyBanner)
            put("visualOnly", visualOnlyBanner)
            put("visualBannerText", visualBannerText)
            put("visualBannerMessage", visualBannerText)
            if (multiCardsJson.isNotEmpty()) {
                try {
                    put("multiCards", JSONArray(multiCardsJson))
                    put("multiItemsJson", multiCardsJson)
                } catch (e: Exception) {
                }
            }
        }
        val sourceObj = JSObject().apply {
            put("id", notificationId)
            put("title", notifTitle)
            put("body", notifBody)
            put("extra", extraJson)
        }
        val sourceJsonStr = sourceObj.toString()

        if (!postToStatusBar) {
            return sourceJsonStr
        }

        val now = System.currentTimeMillis()
        // Do not overwrite an active fullScreenIntent notification with a silent live update within 5.2 seconds of firing
        if (isLiveUpdate && !showFullScreen && now - lastFullScreenNotificationPostMs < 5_200L) {
            return sourceJsonStr
        }

        val piFlags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        } else {
            PendingIntent.FLAG_UPDATE_CURRENT
        }

        val popupIntent = Intent(this, YaadAlarmPopupActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or
                Intent.FLAG_ACTIVITY_SINGLE_TOP or
                Intent.FLAG_ACTIVITY_CLEAR_TOP or
                Intent.FLAG_ACTIVITY_EXCLUDE_FROM_RECENTS or
                Intent.FLAG_ACTIVITY_NO_USER_ACTION
            putExtra(LocalNotificationManager.NOTIFICATION_INTENT_KEY, notificationId)
            putExtra(LocalNotificationManager.NOTIFICATION_OBJ_INTENT_KEY, sourceJsonStr)
            putExtra("yaad_wake_screen_once", true)
            putExtra("yaad_launched_from_screen_off", wasScreenOff)
            putExtra("yaad_keep_screen_on_duration_ms", keepScreenOnDurationMs)
        }
        val fullScreenPi = YaadAlarmPopupActivity.createBalAllowedActivityPendingIntent(
            this,
            notificationId + 100000,
            popupIntent,
            piFlags
        )

        val stopIntent = Intent(this, YaadGeofenceService::class.java).apply {
            action = ACTION_STOP_GEOFENCE_ALERT
            putExtra(EXTRA_NOTIFICATION_ID, notificationId)
            putExtra(EXTRA_GEOFENCE_ITEM_ID, id)
        }
        val stopPi = PendingIntent.getService(
            this,
            notificationId + 200000,
            stopIntent,
            piFlags
        )

        val snoozeIntent = Intent(this, YaadGeofenceService::class.java).apply {
            action = ACTION_SNOOZE_GEOFENCE_ALERT
            putExtra(EXTRA_NOTIFICATION_ID, notificationId)
            putExtra(EXTRA_GEOFENCE_ITEM_ID, id)
        }
        val snoozePi = PendingIntent.getService(
            this,
            notificationId + 250000,
            snoozeIntent,
            piFlags
        )

        val directionsIntent = Intent(this, YaadAlarmPopupActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or
                Intent.FLAG_ACTIVITY_SINGLE_TOP or
                Intent.FLAG_ACTIVITY_CLEAR_TOP or
                Intent.FLAG_ACTIVITY_EXCLUDE_FROM_RECENTS
            putExtra(LocalNotificationManager.NOTIFICATION_INTENT_KEY, notificationId)
            putExtra(LocalNotificationManager.NOTIFICATION_OBJ_INTENT_KEY, sourceJsonStr)
            putExtra("yaad_direct_geofence_directions", true)
        }
        val directionsPi = YaadAlarmPopupActivity.createBalAllowedActivityPendingIntent(
            this,
            notificationId + 400000,
            directionsIntent,
            piFlags
        )

        val editIntent = (packageManager.getLaunchIntentForPackage(packageName) ?: Intent(this, YaadAlarmPopupActivity::class.java)).apply {
            action = Intent.ACTION_MAIN
            addCategory(Intent.CATEGORY_LAUNCHER)
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or
                Intent.FLAG_ACTIVITY_SINGLE_TOP or
                Intent.FLAG_ACTIVITY_CLEAR_TOP
            putExtra(LocalNotificationManager.NOTIFICATION_INTENT_KEY, notificationId)
            putExtra(LocalNotificationManager.ACTION_INTENT_KEY, "edit")
            putExtra(LocalNotificationManager.NOTIFICATION_OBJ_INTENT_KEY, sourceJsonStr)
            putExtra("yaad_direct_geofence_edit", true)
        }
        val editPi = YaadAlarmPopupActivity.createBalAllowedActivityPendingIntent(
            this,
            notificationId + 300000,
            editIntent,
            piFlags
        )

        val smallIconRes = resources.getIdentifier("ic_stat_icon_config_sample", "drawable", packageName)
            .takeIf { it != 0 } ?: applicationInfo.icon

        val distFormatted = if (isEn) "\${distance}m" else "\${toPersianDigits(distance.toString())} متر"
        val headerTitle = if (notifTitle.contains("•")) notifTitle else "\$notifTitle  •  \$distFormatted"

        // Never post or keep any status-bar / heads-up notification when the user is inside the unlocked app!
        if (LocalNotificationsPlugin.isAppInForeground(this) && !isScreenOffOrLocked()) {
            cancelAllGeofenceAlertNotifications(this)
            return sourceJsonStr
        }

        val themeAccentColor = getThemeNotificationAccentColor(this)
        val alertBuilder = NotificationCompat.Builder(this, targetChannelId)
            .setSmallIcon(smallIconRes)
            .setContentTitle(headerTitle)
            .setContentText(notifBody)
            .setStyle(NotificationCompat.BigTextStyle().bigText(notifBody).setBigContentTitle(headerTitle))
            .setColor(themeAccentColor)
            .setColorized(true)
            .setPriority(if (showFullScreen) NotificationCompat.PRIORITY_MAX else NotificationCompat.PRIORITY_LOW)
            .setCategory(if (showFullScreen) NotificationCompat.CATEGORY_ALARM else NotificationCompat.CATEGORY_STATUS)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setOngoing(false)
            .setOnlyAlertOnce(!showFullScreen)
            .setAutoCancel(true)
            .setGroup(GEOFENCE_MULTI_GROUP_KEY)
            .setDeleteIntent(snoozePi)
            .setContentIntent(fullScreenPi)
            .addAction(
                0,
                if (isEn) "⏱ Not Now (5m)" else "⏱ الان نه (۵ دقیقه)",
                snoozePi
            )
            .addAction(
                0,
                if (isEn) "⏹ Stop" else "⏹ توقف",
                stopPi
            )
            .addAction(
                0,
                if (isEn) "🧭 Directions" else "🧭 مسیریابی",
                directionsPi
            )

        if (showFullScreen) {
            alertBuilder.setVibrate(longArrayOf(0, 450, 180, 450))
            alertBuilder.setFullScreenIntent(fullScreenPi, true)
        }

        val shadeBuilder = NotificationCompat.Builder(this, shadeChannelId)
            .setSmallIcon(smallIconRes)
            .setContentTitle(headerTitle)
            .setContentText(notifBody)
            .setStyle(NotificationCompat.BigTextStyle().bigText(notifBody).setBigContentTitle(headerTitle))
            .setColor(themeAccentColor)
            .setColorized(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setCategory(NotificationCompat.CATEGORY_STATUS)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setOngoing(false)
            .setOnlyAlertOnce(true)
            .setAutoCancel(true)
            .setGroup(GEOFENCE_MULTI_GROUP_KEY)
            .setDeleteIntent(snoozePi)
            .setContentIntent(fullScreenPi)
            .addAction(
                0,
                if (isEn) "⏱ Not Now (5m)" else "⏱ الان نه (۵ دقیقه)",
                snoozePi
            )
            .addAction(
                0,
                if (isEn) "⏹ Stop" else "⏹ توقف",
                stopPi
            )
            .addAction(
                0,
                if (isEn) "🧭 Directions" else "🧭 مسیریابی",
                directionsPi
            )

        val nmCompat = NotificationManagerCompat.from(this)
        if (showFullScreen) {
            lastFullScreenNotificationPostMs = now
            lastLiveStatusBarUpdatePostMs = now
            val alertNotif = alertBuilder.build()
            val shadeNotif = shadeBuilder.build()
            val appCtx = applicationContext

            cancelPendingBannerTimers()
            cachedShadeNotificationId = notificationId
            cachedShadeNotification = shadeNotif

            if (wasScreenOff || isScreenOffOrLockedStatic(appCtx)) {
                try {
                    if (YaadAlarmPopupActivity.isShowingGeofencePopup() && !YaadAlarmPopupActivity.isMinimizedBubbleActive()) {
                        nmCompat.notify(notificationId, shadeNotif)
                    } else {
                        // Screen off / locked: fire FullScreenIntent notification immediately (0ms delay)
                        // so OEM lockscreens wake up and present YaadAlarmPopupActivity right away.
                        nmCompat.notify(notificationId, alertNotif)
                        scheduleGeofenceBannerDemote(appCtx, notificationId)
                    }
                } catch (e: Exception) {
                }
            } else {
                // Screen unlocked on Home / another app: brief 220ms wait so YaadAlarmPopupActivity.launch()
                // + BAL AlarmClock fallback can present cleanly without heads-up flicker.
                val postCheckRunnable = Runnable {
                    try {
                        if (LocalNotificationsPlugin.isAppInForeground(appCtx) && !isScreenOffOrLockedStatic(appCtx)) {
                            cancelAllGeofenceAlertNotifications(appCtx)
                            return@Runnable
                        }
                        if (activeGeofenceNotificationId != notificationId) {
                            return@Runnable
                        }
                        if (YaadAlarmPopupActivity.isShowingGeofencePopup() && !YaadAlarmPopupActivity.isMinimizedBubbleActive()) {
                            nmCompat.notify(notificationId, shadeNotif)
                        } else {
                            nmCompat.notify(notificationId, alertNotif)
                            scheduleGeofenceBannerDemote(appCtx, notificationId)
                        }
                    } catch (e: Exception) {
                    }
                }
                delayedBannerPostRunnable = postCheckRunnable
                bannerHandler.postDelayed(postCheckRunnable, 220L)
            }
        }

        if (showFullScreen && multiCardsJson.isNotEmpty()) {
            val summaryTitle = if (isEn) "Active Geofence Alerts" else "اعلان‌های حصار مکانی"
            val summaryNotif = NotificationCompat.Builder(this, shadeChannelId)
                .setSmallIcon(smallIconRes)
                .setContentTitle(summaryTitle)
                .setStyle(NotificationCompat.InboxStyle().setSummaryText(summaryTitle))
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .setGroup(GEOFENCE_MULTI_GROUP_KEY)
                .setGroupSummary(true)
                .setAutoCancel(true)
                .setOnlyAlertOnce(true)
                .build()
            nmCompat.notify(GEOFENCE_GROUP_SUMMARY_ID, summaryNotif)
        }

        return sourceJsonStr
    }

    private fun calculateHaversineMetersDouble(
        lat1: Double,
        lon1: Double,
        lat2: Double,
        lon2: Double
    ): Double {
        val r = 6371000.0
        val phi1 = Math.toRadians(lat1)
        val phi2 = Math.toRadians(lat2)
        val dPhi = Math.toRadians(lat2 - lat1)
        val dLambda = Math.toRadians(lon2 - lon1)

        val a = sin(dPhi / 2) * sin(dPhi / 2) +
            cos(phi1) * cos(phi2) * sin(dLambda / 2) * sin(dLambda / 2)
        val c = 2 * atan2(sqrt(a), sqrt(1 - a))
        return r * c
    }

    private fun calculateHaversineMeters(
        lat1: Double,
        lon1: Double,
        lat2: Double,
        lon2: Double
    ): Int {
        return calculateHaversineMetersDouble(lat1, lon1, lat2, lon2).roundToInt()
    }

    override fun onDestroy() {
        mainHandler.removeCallbacks(periodicCheckRunnable)
        cancelPendingBannerTimers()
        unregisterScreenStateReceiver()
        stopLocationUpdates()
        releaseServiceCpuWakeLock()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    companion object {
        private const val PREFS_NAME = "YAAD_GEOFENCE_PREFS"
        private const val KEY_ENABLED = "geofence_enabled"
        private const val KEY_LANGUAGE = "geofence_lang"
        private const val KEY_ITEMS_JSON = "geofence_items_json"
        private const val KEY_STOPPED_ITEMS_QUEUE = "geofence_stopped_items_queue"
        private const val KEY_ACKNOWLEDGED_ITEMS_QUEUE = "geofence_acknowledged_items_queue"
        private const val KEY_TIMED_ALARM_CLOSED_OUTSIDE_QUEUE = "timed_alarm_closed_outside_queue"
        private const val KEY_RADAR_DISABLED_FROM_BG = "geofence_radar_disabled_from_bg"
        private const val KEY_LAST_SYNCED_LAT_BITS = "geofence_last_synced_lat_bits"
        private const val KEY_LAST_SYNCED_LON_BITS = "geofence_last_synced_lon_bits"
        private const val KEY_LAST_SYNCED_ACC = "geofence_last_synced_acc"
        private const val KEY_LAST_SYNCED_TIME = "geofence_last_synced_time"
        private const val RADAR_SERVICE_CHANNEL_ID = "yaad_geofence_radar_service_v1"
        private const val RADAR_FOREGROUND_NOTIFICATION_ID = 889911
        private const val GPS_WARNING_NOTIFICATION_ID = 889912
        private const val GEOFENCE_MULTI_GROUP_KEY = "YAAD_GEOFENCE_MULTI_GROUP"
        private const val GEOFENCE_GROUP_SUMMARY_ID = 889915
        const val ACTION_STOP_GEOFENCE_ALERT = "com.capacitorjs.plugins.localnotifications.STOP_GEOFENCE_ALERT"
        const val ACTION_SNOOZE_GEOFENCE_ALERT = "com.capacitorjs.plugins.localnotifications.SNOOZE_GEOFENCE_ALERT"
        const val ACTION_DISABLE_GEOFENCE_RADAR = "com.capacitorjs.plugins.localnotifications.DISABLE_GEOFENCE_RADAR"
        const val ACTION_RESTART_GEOFENCE_SERVICE = "com.capacitorjs.plugins.localnotifications.RESTART_GEOFENCE_SERVICE"
        const val ACTION_APP_BACKGROUNDED_CHECK = "com.capacitorjs.plugins.localnotifications.APP_BACKGROUNDED_CHECK"
        const val EXTRA_NOTIFICATION_ID = "extra_geofence_notif_id"
        const val EXTRA_GEOFENCE_ITEM_ID = "extra_geofence_item_id"

        @Volatile
        internal var isInScreenOffSession: Boolean = false
        @Volatile
        private var lastFullScreenNotificationPostMs: Long = 0L
        @Volatile
        private var lastLiveStatusBarUpdatePostMs: Long = 0L

        fun isScreenOffOrLockedStatic(context: Context): Boolean {
            return try {
                if (isInScreenOffSession) return true
                val pm = context.getSystemService(Context.POWER_SERVICE) as? PowerManager
                val interactive = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.KITKAT_WATCH) {
                    pm?.isInteractive != false
                } else {
                    @Suppress("DEPRECATION")
                    pm?.isScreenOn != false
                }
                if (!interactive) return true
                val km = context.getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager
                km?.isKeyguardLocked == true
            } catch (e: Exception) {
                false
            }
        }

        private val bannerHandler = Handler(Looper.getMainLooper())
        private var delayedBannerPostRunnable: Runnable? = null
        private var demoteBannerRunnable: Runnable? = null
        @Volatile
        private var cachedShadeNotificationId: Int = Int.MIN_VALUE
        @Volatile
        private var cachedShadeNotification: android.app.Notification? = null

        fun cancelPendingBannerTimers() {
            try {
                delayedBannerPostRunnable?.let { bannerHandler.removeCallbacks(it) }
            } catch (e: Exception) {
            }
            delayedBannerPostRunnable = null
            try {
                demoteBannerRunnable?.let { bannerHandler.removeCallbacks(it) }
            } catch (e: Exception) {
            }
            demoteBannerRunnable = null
        }

        private fun scheduleGeofenceBannerDemote(context: Context, notifId: Int) {
            try {
                demoteBannerRunnable?.let { bannerHandler.removeCallbacks(it) }
            } catch (e: Exception) {
            }
            val appCtx = context.applicationContext
            val r = Runnable {
                demoteActiveBannerToShadeNow(appCtx, notifId)
            }
            demoteBannerRunnable = r
            bannerHandler.postDelayed(r, 5_000L)
        }

        fun demoteActiveBannerToShadeNow(context: Context, targetNotifId: Int = activeGeofenceNotificationId) {
            try {
                val appCtx = context.applicationContext
                if (LocalNotificationsPlugin.isAppInForeground(appCtx) && !isScreenOffOrLockedStatic(appCtx)) {
                    cancelAllGeofenceAlertNotifications(appCtx)
                    return
                }
                val notifId = if (targetNotifId != Int.MIN_VALUE) targetNotifId else cachedShadeNotificationId
                if (notifId == Int.MIN_VALUE) return
                val shadeNotif = if (cachedShadeNotificationId == notifId) cachedShadeNotification else null
                if (shadeNotif == null) return
                cancelPendingBannerTimers()
                var alreadyOnShadeChannel = false
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    val nm = appCtx.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                    if (nm != null) {
                        for (sbn in nm.activeNotifications) {
                            if (sbn.id == notifId && sbn.notification?.channelId == "yaad_channel_v7_geofence_shade") {
                                alreadyOnShadeChannel = true
                                break
                            }
                        }
                    }
                }
                if (!alreadyOnShadeChannel) {
                    val nmCompat = NotificationManagerCompat.from(appCtx)
                    nmCompat.cancel(notifId)
                    nmCompat.notify(notifId, shadeNotif)
                }
            } catch (e: Exception) {
            }
        }

        fun cancelAllGeofenceAlertNotifications(context: Context) {
            cancelPendingBannerTimers()
            cachedShadeNotificationId = Int.MIN_VALUE
            cachedShadeNotification = null
            try {
                val nmCompat = NotificationManagerCompat.from(context)
                if (activeGeofenceNotificationId != Int.MIN_VALUE) {
                    nmCompat.cancel(activeGeofenceNotificationId)
                }
                nmCompat.cancel(GEOFENCE_GROUP_SUMMARY_ID)
                val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                if (nm != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    for (sbn in nm.activeNotifications) {
                        if (sbn.id >= 700_000_000 && sbn.id != RADAR_FOREGROUND_NOTIFICATION_ID && sbn.id != GPS_WARNING_NOTIFICATION_ID) {
                            nmCompat.cancel(sbn.id)
                        }
                    }
                }
            } catch (e: Exception) {
            }
        }

        private val minimizedGeofenceItemMap = java.util.concurrent.ConcurrentHashMap<String, Boolean>()

        fun setGeofenceItemMinimizedState(
            context: Context,
            rawItemId: String,
            minimized: Boolean,
            notifyWebView: Boolean = true
        ) {
            try {
                val targetId = rawItemId.ifEmpty { activeGeofenceItemId }
                val cleanId = targetId.removePrefix("loc_").removePrefix("rem_")
                val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                val editor = prefs.edit()
                if (cleanId.isNotEmpty()) {
                    for (sfx in listOf(targetId, cleanId, "loc_\$cleanId", "rem_\$cleanId")) {
                        minimizedGeofenceItemMap[sfx] = minimized
                        editor.putBoolean("minimized_bubble_\$sfx", minimized)
                    }
                    if (!minimized) {
                        minimizedGeofenceItemMap.remove("__global__")
                        editor.remove("minimized_bubble___global__")
                    }
                } else {
                    minimizedGeofenceItemMap["__global__"] = minimized
                    editor.putBoolean("minimized_bubble___global__", minimized)
                }
                editor.apply()
                if (minimized) {
                    setGeofenceAudioMuteState(context, true)
                } else {
                    YaadAlarmPopupActivity.hideFloatingOverlayBubble(context, clearState = true)
                }
                if (notifyWebView) {
                    val safeId = targetId.replace("'", "").replace("\\\\", "")
                    LocalNotificationsPlugin.evaluateJsInWebView(
                        "window.dispatchEvent(new CustomEvent('yaad:set-geofence-minimized', { detail: { itemId: '\$safeId', minimized: \$minimized } }));"
                    )
                }
            } catch (e: Exception) {
            }
        }

        fun isGeofenceItemMinimized(context: Context, rawItemId: String = ""): Boolean {
            return try {
                val targetId = rawItemId.ifEmpty { activeGeofenceItemId }
                val cleanId = targetId.removePrefix("loc_").removePrefix("rem_")
                val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                if (cleanId.isNotEmpty()) {
                    minimizedGeofenceItemMap[cleanId]?.let { return it }
                    minimizedGeofenceItemMap[targetId]?.let { return it }
                    if (prefs.contains("minimized_bubble_\$cleanId")) {
                        val v = prefs.getBoolean("minimized_bubble_\$cleanId", false)
                        minimizedGeofenceItemMap[cleanId] = v
                        return v
                    }
                    if (prefs.contains("minimized_bubble_\$targetId")) {
                        val v = prefs.getBoolean("minimized_bubble_\$targetId", false)
                        minimizedGeofenceItemMap[targetId] = v
                        return v
                    }
                    return false
                }
                minimizedGeofenceItemMap["__global__"]?.let { return it }
                val g = prefs.getBoolean("minimized_bubble___global__", false)
                minimizedGeofenceItemMap["__global__"] = g
                g
            } catch (e: Exception) {
                false
            }
        }

        fun onAppForegrounded(context: Context) {
            try {
                if (!isScreenOffOrLockedStatic(context)) {
                    isInScreenOffSession = false
                    cancelAllGeofenceAlertNotifications(context)
                    if (YaadAlarmPopupActivity.isShowingGeofencePopup()) {
                        YaadAlarmPopupActivity.dismissIfMatching(Int.MIN_VALUE)
                    }
                    if (YaadAlarmPopupActivity.hasActiveFloatingOverlay(geofenceOnly = true)) {
                        YaadAlarmPopupActivity.setFloatingOverlayHiddenForInApp(context, true)
                    }
                    val curItemId = activeGeofenceItemId
                    val isMin = isGeofenceItemMinimized(context, curItemId)
                    val safeId = curItemId.replace("'", "").replace("\\\\", "")
                    LocalNotificationsPlugin.evaluateJsInWebView(
                        "window.dispatchEvent(new CustomEvent('yaad:set-geofence-minimized', { detail: { itemId: '\$safeId', minimized: \$isMin } }));"
                    )
                }
            } catch (e: Exception) {
            }
        }

        fun onAppBackgrounded(context: Context) {
            try {
                val appCtx = context.applicationContext
                if (YaadAlarmPopupActivity.hasActiveFloatingOverlay(geofenceOnly = true)) {
                    YaadAlarmPopupActivity.setFloatingOverlayHiddenForInApp(appCtx, false)
                }
                if (shouldRun(appCtx) && hasLocationPermission(appCtx)) {
                    val intent = Intent(appCtx, YaadGeofenceService::class.java).apply {
                        action = ACTION_APP_BACKGROUNDED_CHECK
                    }
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        ContextCompat.startForegroundService(appCtx, intent)
                    } else {
                        appCtx.startService(intent)
                    }
                }
            } catch (e: Exception) {
            }
        }

        /**
         * Generates an isolated Notification ID in the 700,000,000+ range for Geofences
         * so it NEVER collides with Time Reminder notification IDs (1..600,000,000).
         */
        fun geofenceNotifId(id: String): Int {
            return 700_000_000 + (id.hashCode() and 0x07ffffff)
        }

        const val USE_ZONE_DETECTOR = true
        private const val HYS_K = 0.75
        private const val H_MIN = 5.0
        private const val H_MAX = 25.0
        private const val H_FRAC = 0.25
        private const val CONFIRM_SAMPLES = 2
        private const val CONFIRM_SECONDS = 1.5
        private const val CONFIRM_SECONDS_POOR = 2.5
        private const val POOR_ACC = 28.0
        private const val MEDIAN_N = 3
        private const val ACC_ABS_MAX = 100.0
        private const val C_FRAC = 0.10
        private const val C_FLOOR = 40.0
        private const val C_CAP = 0.35
        private const val EXIT_WARN_FRAC = 0.10
        private const val EXIT_TTC_SECONDS = 20.0
        private const val EXIT_MAX_LOOKAHEAD_M = 500.0
        private const val EXIT_MIN_OUTWARD_MPS = 1.2
        private const val PRE_ENTER_MAX_LOOKAHEAD_M = 500.0
        private const val PRE_ENTER_TTC_SECONDS = 20.0
        private const val PRE_ENTER_MIN_CLOSING_MPS = 1.2
        private const val MIN_DWELL_S = 8.0
        private const val BACK_MIN = 20.0
        private const val BACK_ACC = 2.0
        private const val BACK_FRAC = 0.03
        private const val EMA_TAU_S = 3.5
        private const val CANCEL_BLOCK_S = 15.0
        private const val CANCEL_RESET_S = 900.0
        private const val STILL_SPEED = 0.6
        private const val STILL_AFTER_S = 20.0
        private const val STILL_INTERVAL_S = 2.5

        private data class ZoneSpeedProfile(
            val confirmGoodS: Double,
            val confirmPoorS: Double,
            val minDwellS: Double,
            val emaTauS: Double,
            val cancelBlockS: Double,
            val isSlowOrStill: Boolean
        )

        private data class ZoneFenceState(
            var hasInit: Boolean = false,
            var pos: String = "OUT",
            var inC: Boolean = false,
            var exitArmed: Boolean = false,
            var exitPhase: String = "NONE",
            var enterArmed: Boolean = false,
            var enterPhase: String = "NONE",
            var lastPosChange: Double = 0.0,
            var blockUntil: Double = 0.0,
            var cancels: Int = 0,
            var lastCancelT: Double = 0.0,
            var rearmT0: Double = Double.NaN,
            var anchor: Double = Double.NaN,
            var armedByDwell: Boolean = false,
            val rawHist: MutableList<Double> = ArrayList(),
            var ema: Double = Double.NaN,
            var emaT: Double = Double.NaN,
            var emaMax: Double = Double.NaN,
            var lastDm: Double = Double.NaN,
            var lastRawD: Double = Double.NaN,
            var lastFixMs: Long = 0L,
            var cEnterCnt: Int = 0,
            var cEnterT0: Double = 0.0,
            var cExitCnt: Int = 0,
            var cExitT0: Double = 0.0,
            var bOutCnt: Int = 0,
            var bOutT0: Double = 0.0,
            var bInCnt: Int = 0,
            var bInT0: Double = 0.0,
            var preInCnt: Int = 0,
            var preInT0: Double = 0.0,
            var preCancelCnt: Int = 0,
            var preCancelT0: Double = 0.0,
            var exStartCnt: Int = 0,
            var exStartT0: Double = 0.0,
            var tbCnt: Int = 0,
            var tbT0: Double = 0.0,
            val spdHist: MutableList<Double> = ArrayList(),
            val dopHist: MutableList<Double> = ArrayList(),
            val inwardRateHist: MutableList<Double> = ArrayList(),
            val outwardRateHist: MutableList<Double> = ArrayList(),
            var latchedPreEnterRadiusM: Double = 0.0,
            var latchedExitWarnDistM: Double = 0.0,
            var lastCloseD: Double = Double.NaN,
            var lastCloseT: Double = Double.NaN,
            var lastCloseAcc: Double = Double.NaN,
            var lastSpdD: Double = Double.NaN,
            var lastSpdT: Double = Double.NaN,
            var lastSpdAcc: Double = Double.NaN,
            var lastDopT: Double = Double.NaN,
            var stillSinceS: Double = Double.NaN,
            var isStationary: Boolean = false,
            var lastEffSpeed: Double = 0.0
        )

        private data class ZoneStepResult(
            val event: String,
            val dm: Double,
            val rc: Double,
            val stateDirty: Boolean
        )

        private fun computeZoneRc(rMeters: Double): Double {
            return minOf(maxOf(C_FRAC * rMeters, C_FLOOR), C_CAP * rMeters)
        }

        private fun computeHystMargin(acc: Double, zoneRadius: Double): Double {
            return minOf(maxOf(HYS_K * acc, H_MIN), H_MAX, H_FRAC * zoneRadius)
        }

        private fun computeZoneSpeedProfile(effSpeed: Double, isStationary: Boolean): ZoneSpeedProfile {
            return when {
                !isStationary && effSpeed > 7.0 -> ZoneSpeedProfile(
                    confirmGoodS = 0.8,
                    confirmPoorS = 1.0,
                    minDwellS = 3.0,
                    emaTauS = 1.8,
                    cancelBlockS = 15.0,
                    isSlowOrStill = false
                )
                !isStationary && effSpeed >= 2.0 -> ZoneSpeedProfile(
                    confirmGoodS = 1.0,
                    confirmPoorS = 1.5,
                    minDwellS = 5.0,
                    emaTauS = 3.0,
                    cancelBlockS = 15.0,
                    isSlowOrStill = false
                )
                else -> ZoneSpeedProfile(
                    confirmGoodS = CONFIRM_SECONDS,
                    confirmPoorS = CONFIRM_SECONDS_POOR,
                    minDwellS = MIN_DWELL_S,
                    emaTauS = EMA_TAU_S,
                    cancelBlockS = CANCEL_BLOCK_S,
                    isSlowOrStill = true
                )
            }
        }

        private fun movingEvidence(
            state: ZoneFenceState,
            t: Double,
            acc: Double,
            disp: Double,
            minDopMps: Double = 1.0
        ): Boolean {
            val hasFreshDop = state.lastDopT.isFinite() &&
                state.dopHist.isNotEmpty() &&
                (t - state.lastDopT) <= 5.0 &&
                (t - state.lastDopT) >= -1.0
            if (hasFreshDop) {
                val sortedDop = state.dopHist.sorted()
                val medianDop = sortedDop[sortedDop.size / 2]
                return medianDop >= minDopMps
            }
            return disp >= maxOf(30.0, 3.0 * acc)
        }

        private fun updateConfirm(
            cond: Boolean,
            cnt: Int,
            t0: Double,
            acc: Double,
            t: Double,
            reqGoodS: Double = CONFIRM_SECONDS,
            reqPoorS: Double = CONFIRM_SECONDS_POOR
        ): Pair<Boolean, Pair<Int, Double>> {
            if (!cond) {
                return Pair(false, Pair(0, 0.0))
            }
            val newCnt = cnt + 1
            val newT0 = if (cnt == 0) t else t0
            val reqS = if (acc > POOR_ACC) reqPoorS else reqGoodS
            val ok = newCnt >= CONFIRM_SAMPLES && (t - newT0) >= reqS
            return Pair(ok, Pair(newCnt, newT0))
        }

        private fun putOptFiniteDouble(obj: JSONObject, key: String, value: Double) {
            if (value.isFinite()) {
                obj.put(key, value)
            } else {
                obj.put(key, JSONObject.NULL)
            }
        }

        private fun loadZoneFenceState(prefs: android.content.SharedPreferences, id: String): ZoneFenceState {
            val st = ZoneFenceState()
            val raw = prefs.getString("zd_state_\$id", null) ?: return st
            try {
                val obj = JSONObject(raw)
                st.hasInit = obj.optBoolean("has_init", false)
                st.pos = obj.optString("pos", "OUT")
                st.inC = obj.optBoolean("inC", false)
                st.exitArmed = obj.optBoolean("exit_armed", false)
                st.exitPhase = obj.optString("exit_phase", "NONE")
                st.enterArmed = obj.optBoolean("enter_armed", false)
                st.enterPhase = obj.optString("enter_phase", "NONE")
                st.lastPosChange = obj.optDouble("last_pos_change", 0.0)
                st.blockUntil = obj.optDouble("block_until", 0.0)
                st.cancels = obj.optInt("cancels", 0)
                st.lastCancelT = obj.optDouble("last_cancel_t", 0.0)
                st.rearmT0 = if (obj.isNull("rearm_t0")) Double.NaN else obj.optDouble("rearm_t0", Double.NaN)
                st.anchor = if (obj.isNull("anchor")) Double.NaN else obj.optDouble("anchor", Double.NaN)
                st.armedByDwell = obj.optBoolean("armed_by_dwell", false)
                val histArr = obj.optJSONArray("raw_hist")
                if (histArr != null) {
                    for (idx in 0 until histArr.length()) {
                        val v = histArr.optDouble(idx, Double.NaN)
                        if (v.isFinite()) st.rawHist.add(v)
                    }
                }
                st.ema = if (obj.isNull("ema")) Double.NaN else obj.optDouble("ema", Double.NaN)
                st.emaT = if (obj.isNull("ema_t")) Double.NaN else obj.optDouble("ema_t", Double.NaN)
                st.emaMax = if (obj.isNull("ema_max")) Double.NaN else obj.optDouble("ema_max", Double.NaN)
                st.lastDm = if (obj.isNull("last_dm")) Double.NaN else obj.optDouble("last_dm", Double.NaN)
                st.lastRawD = if (obj.isNull("last_raw_d")) Double.NaN else obj.optDouble("last_raw_d", Double.NaN)
                st.lastFixMs = obj.optLong("last_fix_ms", 0L)
                st.cEnterCnt = obj.optInt("c_enter_cnt", 0)
                st.cEnterT0 = obj.optDouble("c_enter_t0", 0.0)
                st.cExitCnt = obj.optInt("c_exit_cnt", 0)
                st.cExitT0 = obj.optDouble("c_exit_t0", 0.0)
                st.bOutCnt = obj.optInt("b_out_cnt", 0)
                st.bOutT0 = obj.optDouble("b_out_t0", 0.0)
                st.bInCnt = obj.optInt("b_in_cnt", 0)
                st.bInT0 = obj.optDouble("b_in_t0", 0.0)
                st.preInCnt = obj.optInt("pre_in_cnt", 0)
                st.preInT0 = obj.optDouble("pre_in_t0", 0.0)
                st.preCancelCnt = obj.optInt("pre_cancel_cnt", 0)
                st.preCancelT0 = obj.optDouble("pre_cancel_t0", 0.0)
                st.exStartCnt = obj.optInt("ex_start_cnt", 0)
                st.exStartT0 = obj.optDouble("ex_start_t0", 0.0)
                st.tbCnt = obj.optInt("tb_cnt", 0)
                st.tbT0 = obj.optDouble("tb_t0", 0.0)
                val spdArr = obj.optJSONArray("spd_hist")
                if (spdArr != null) {
                    for (idx in 0 until spdArr.length()) {
                        val v = spdArr.optDouble(idx, Double.NaN)
                        if (v.isFinite()) st.spdHist.add(v)
                    }
                }
                val dopArr = obj.optJSONArray("dop_hist")
                if (dopArr != null) {
                    for (idx in 0 until dopArr.length()) {
                        val v = dopArr.optDouble(idx, Double.NaN)
                        if (v.isFinite()) st.dopHist.add(v)
                    }
                    while (st.dopHist.size > MEDIAN_N) {
                        st.dopHist.removeAt(0)
                    }
                }
                val inwardArr = obj.optJSONArray("inward_rate_hist")
                if (inwardArr != null) {
                    for (idx in 0 until inwardArr.length()) {
                        val v = inwardArr.optDouble(idx, Double.NaN)
                        if (v.isFinite()) st.inwardRateHist.add(v)
                    }
                }
                val outwardArr = obj.optJSONArray("outward_rate_hist")
                if (outwardArr != null) {
                    for (idx in 0 until outwardArr.length()) {
                        val v = outwardArr.optDouble(idx, Double.NaN)
                        if (v.isFinite()) st.outwardRateHist.add(v)
                    }
                }
                st.latchedPreEnterRadiusM = obj.optDouble("latched_pre_enter_r", 0.0)
                st.latchedExitWarnDistM = obj.optDouble("latched_exit_warn_d", 0.0)
                st.lastCloseD = if (obj.isNull("last_close_d")) Double.NaN else obj.optDouble("last_close_d", Double.NaN)
                st.lastCloseT = if (obj.isNull("last_close_t")) Double.NaN else obj.optDouble("last_close_t", Double.NaN)
                st.lastCloseAcc = if (obj.isNull("last_close_acc")) Double.NaN else obj.optDouble("last_close_acc", Double.NaN)
                st.lastSpdD = if (obj.isNull("last_spd_d")) Double.NaN else obj.optDouble("last_spd_d", Double.NaN)
                st.lastSpdT = if (obj.isNull("last_spd_t")) Double.NaN else obj.optDouble("last_spd_t", Double.NaN)
                st.lastSpdAcc = if (obj.isNull("last_spd_acc")) Double.NaN else obj.optDouble("last_spd_acc", Double.NaN)
                st.lastDopT = if (obj.isNull("last_dop_t")) Double.NaN else obj.optDouble("last_dop_t", Double.NaN)
                st.stillSinceS = if (obj.isNull("still_since_s")) Double.NaN else obj.optDouble("still_since_s", Double.NaN)
                st.isStationary = obj.optBoolean("is_stationary", false)
                st.lastEffSpeed = obj.optDouble("last_eff_speed", 0.0)
            } catch (e: Exception) {
            }
            return st
        }

        private fun saveZoneFenceState(editor: android.content.SharedPreferences.Editor, id: String, st: ZoneFenceState) {
            try {
                val obj = JSONObject()
                obj.put("has_init", st.hasInit)
                obj.put("pos", st.pos)
                obj.put("inC", st.inC)
                obj.put("exit_armed", st.exitArmed)
                obj.put("exit_phase", st.exitPhase)
                obj.put("enter_armed", st.enterArmed)
                obj.put("enter_phase", st.enterPhase)
                putOptFiniteDouble(obj, "last_pos_change", st.lastPosChange)
                putOptFiniteDouble(obj, "block_until", st.blockUntil)
                obj.put("cancels", st.cancels)
                putOptFiniteDouble(obj, "last_cancel_t", st.lastCancelT)
                putOptFiniteDouble(obj, "rearm_t0", st.rearmT0)
                putOptFiniteDouble(obj, "anchor", st.anchor)
                obj.put("armed_by_dwell", st.armedByDwell)
                val histArr = JSONArray()
                for (v in st.rawHist) {
                    if (v.isFinite()) histArr.put(v)
                }
                obj.put("raw_hist", histArr)
                putOptFiniteDouble(obj, "ema", st.ema)
                putOptFiniteDouble(obj, "ema_t", st.emaT)
                putOptFiniteDouble(obj, "ema_max", st.emaMax)
                putOptFiniteDouble(obj, "last_dm", st.lastDm)
                putOptFiniteDouble(obj, "last_raw_d", st.lastRawD)
                obj.put("last_fix_ms", st.lastFixMs)
                obj.put("c_enter_cnt", st.cEnterCnt)
                putOptFiniteDouble(obj, "c_enter_t0", st.cEnterT0)
                obj.put("c_exit_cnt", st.cExitCnt)
                putOptFiniteDouble(obj, "c_exit_t0", st.cExitT0)
                obj.put("b_out_cnt", st.bOutCnt)
                putOptFiniteDouble(obj, "b_out_t0", st.bOutT0)
                obj.put("b_in_cnt", st.bInCnt)
                putOptFiniteDouble(obj, "b_in_t0", st.bInT0)
                obj.put("pre_in_cnt", st.preInCnt)
                putOptFiniteDouble(obj, "pre_in_t0", st.preInT0)
                obj.put("pre_cancel_cnt", st.preCancelCnt)
                putOptFiniteDouble(obj, "pre_cancel_t0", st.preCancelT0)
                obj.put("ex_start_cnt", st.exStartCnt)
                putOptFiniteDouble(obj, "ex_start_t0", st.exStartT0)
                obj.put("tb_cnt", st.tbCnt)
                putOptFiniteDouble(obj, "tb_t0", st.tbT0)
                val spdArr = JSONArray()
                for (v in st.spdHist) {
                    if (v.isFinite()) spdArr.put(v)
                }
                obj.put("spd_hist", spdArr)
                val dopArr = JSONArray()
                for (v in st.dopHist) {
                    if (v.isFinite()) dopArr.put(v)
                }
                obj.put("dop_hist", dopArr)
                val inwardArr = JSONArray()
                for (v in st.inwardRateHist) {
                    if (v.isFinite()) inwardArr.put(v)
                }
                obj.put("inward_rate_hist", inwardArr)
                val outwardArr = JSONArray()
                for (v in st.outwardRateHist) {
                    if (v.isFinite()) outwardArr.put(v)
                }
                obj.put("outward_rate_hist", outwardArr)
                putOptFiniteDouble(obj, "latched_pre_enter_r", st.latchedPreEnterRadiusM)
                putOptFiniteDouble(obj, "latched_exit_warn_d", st.latchedExitWarnDistM)
                putOptFiniteDouble(obj, "last_close_d", st.lastCloseD)
                putOptFiniteDouble(obj, "last_close_t", st.lastCloseT)
                putOptFiniteDouble(obj, "last_close_acc", st.lastCloseAcc)
                putOptFiniteDouble(obj, "last_spd_d", st.lastSpdD)
                putOptFiniteDouble(obj, "last_spd_t", st.lastSpdT)
                putOptFiniteDouble(obj, "last_spd_acc", st.lastSpdAcc)
                putOptFiniteDouble(obj, "last_dop_t", st.lastDopT)
                putOptFiniteDouble(obj, "still_since_s", st.stillSinceS)
                obj.put("is_stationary", st.isStationary)
                putOptFiniteDouble(obj, "last_eff_speed", st.lastEffSpeed)
                editor.putString("zd_state_\$id", obj.toString())
            } catch (e: Exception) {
            }
        }

        private fun recordZoneCancel(st: ZoneFenceState, t: Double, baseBlockS: Double = CANCEL_BLOCK_S) {
            if (st.cancels > 0 && st.lastCancelT > 0.0 && (t - st.lastCancelT) >= CANCEL_RESET_S) {
                st.cancels = 0
            }
            val shift = minOf(st.cancels, 1)
            st.blockUntil = t + baseBlockS * (1 shl shift).toDouble()
            st.cancels = st.cancels + 1
            st.lastCancelT = t
        }

        private fun zoneDetectorStep(
            state: ZoneFenceState,
            d: Double,
            acc: Double,
            t: Double,
            rMeters: Double,
            matchEnter: Boolean = true,
            matchExit: Boolean = true,
            hasGpsSpeed: Boolean = false,
            gpsSpeedMps: Double = 0.0,
            fixSec: Double = t
        ): ZoneStepResult {
            val rc = computeZoneRc(rMeters)
            val exitWarn = rc
            val accLimit = minOf(ACC_ABS_MAX, maxOf(50.0, rMeters / 2.0))
            if (acc > accLimit) {
                val fallbackDm = if (state.lastDm.isFinite()) state.lastDm else d
                return ZoneStepResult("", fallbackDm, rc, false)
            }

            // Use physical GPS fix timestamp for speed/closing-rate/EMA physics so cached deliveries never corrupt velocity
            val sampleSec = if (fixSec.isFinite() && fixSec > 0.0) fixSec else t

            // 0. Speed estimation (GPS Doppler speed with |Δd|/Δt fallback) + signed inward/outward rates
            var candSpeed = Double.NaN
            var isDopplerSpeed = false
            if (hasGpsSpeed && gpsSpeedMps.isFinite() && gpsSpeedMps >= 0.0 && acc <= 55.0) {
                val dopVal = gpsSpeedMps.coerceIn(0.0, 65.0)
                candSpeed = dopVal
                isDopplerSpeed = true
                state.dopHist.add(dopVal)
                while (state.dopHist.size > MEDIAN_N) {
                    state.dopHist.removeAt(0)
                }
                if (!state.lastDopT.isFinite() || sampleSec >= state.lastDopT) {
                    state.lastDopT = sampleSec
                }
            } else if (state.lastSpdT.isFinite() && (sampleSec - state.lastSpdT) >= 0.4 && acc <= 55.0 && state.lastSpdAcc <= 55.0) {
                val v = kotlin.math.abs(d - state.lastSpdD) / (sampleSec - state.lastSpdT)
                if (v <= 60.0) {
                    candSpeed = v
                }
            }
            if (acc <= 55.0 && (!state.lastSpdT.isFinite() || sampleSec >= state.lastSpdT)) {
                state.lastSpdD = d
                state.lastSpdT = sampleSec
                state.lastSpdAcc = acc
            }
            if (candSpeed.isFinite()) {
                state.spdHist.add(candSpeed)
                while (state.spdHist.size > MEDIAN_N) {
                    state.spdHist.removeAt(0)
                }
                val stationaryClearThresh = if (isDopplerSpeed) 0.85 else 1.5
                if (candSpeed <= STILL_SPEED) {
                    if (!state.stillSinceS.isFinite()) {
                        state.stillSinceS = sampleSec
                    }
                    if ((sampleSec - state.stillSinceS) >= STILL_AFTER_S) {
                        state.isStationary = true
                    }
                } else if (candSpeed > stationaryClearThresh) {
                    state.stillSinceS = Double.NaN
                    state.isStationary = false
                }
            }

            var candInwardRate = Double.NaN
            if (state.lastCloseT.isFinite() && (sampleSec - state.lastCloseT) >= 0.4 && acc <= 55.0 && state.lastCloseAcc <= 55.0) {
                val dtClose = sampleSec - state.lastCloseT
                val rawRate = (state.lastCloseD - d) / dtClose
                if (kotlin.math.abs(rawRate) <= 60.0) {
                    candInwardRate = rawRate
                }
            }
            if (acc <= 55.0 && (!state.lastCloseT.isFinite() || sampleSec >= state.lastCloseT)) {
                state.lastCloseD = d
                state.lastCloseT = sampleSec
                state.lastCloseAcc = acc
            }
            if (candInwardRate.isFinite()) {
                val cappedIn = if (hasGpsSpeed && acc <= 55.0 && candInwardRate > 0.0) {
                    minOf(candInwardRate, maxOf(gpsSpeedMps * 1.35 + 1.5, 2.5))
                } else {
                    candInwardRate
                }
                state.inwardRateHist.add(cappedIn)
                while (state.inwardRateHist.size > MEDIAN_N) {
                    state.inwardRateHist.removeAt(0)
                }
                val rawOutRate = -candInwardRate
                val cappedOut = if (hasGpsSpeed && acc <= 55.0 && rawOutRate > 0.0) {
                    minOf(rawOutRate, maxOf(gpsSpeedMps * 1.35 + 1.5, 2.5))
                } else {
                    rawOutRate
                }
                state.outwardRateHist.add(cappedOut)
                while (state.outwardRateHist.size > MEDIAN_N) {
                    state.outwardRateHist.removeAt(0)
                }
            }
            val inwardClosingMps = if (state.inwardRateHist.isEmpty()) {
                0.0
            } else {
                val sortedIn = state.inwardRateHist.sorted()
                sortedIn[sortedIn.size / 2]
            }
            val rawMedianOutwardMps = if (state.outwardRateHist.isEmpty()) {
                0.0
            } else {
                val sortedOut = state.outwardRateHist.sorted()
                sortedOut[sortedOut.size / 2]
            }

            val medianSpd = if (state.spdHist.isEmpty()) {
                0.0
            } else {
                val sortedSpd = state.spdHist.sorted()
                sortedSpd[sortedSpd.size / 2]
            }
            val effSpeed = if (hasGpsSpeed && acc <= 55.0 && candSpeed.isFinite() && candSpeed >= 1.5) {
                maxOf(medianSpd, candSpeed)
            } else {
                medianSpd
            }
            val effOutwardMps = if (rawMedianOutwardMps >= 0.4) {
                maxOf(rawMedianOutwardMps, minOf(effSpeed, rawMedianOutwardMps * 1.25))
            } else {
                0.0
            }
            state.lastEffSpeed = effSpeed
            val profile = computeZoneSpeedProfile(effSpeed, state.isStationary)

            // 1. Median-3 + speed-adaptive EMA
            state.rawHist.add(d)
            while (state.rawHist.size > MEDIAN_N) {
                state.rawHist.removeAt(0)
            }
            val dm = if (state.rawHist.size < MEDIAN_N) {
                d
            } else {
                val sorted = state.rawHist.sorted()
                sorted[1]
            }
            state.lastDm = dm

            if (!state.ema.isFinite() || !state.emaT.isFinite()) {
                state.ema = dm
                state.emaT = sampleSec
                state.emaMax = dm
            } else {
                val dt = maxOf(0.0, sampleSec - state.emaT)
                val alpha = if (dt > 0.0) 1.0 - exp(-dt / profile.emaTauS) else 0.0
                state.ema = state.ema + alpha * (dm - state.ema)
                if (sampleSec >= state.emaT) {
                    state.emaT = sampleSec
                }
            }

            if (state.cancels > 0 && state.lastCancelT > 0.0 && (t - state.lastCancelT) >= CANCEL_RESET_S) {
                state.cancels = 0
            }

            // 2. Hysteresis margins & 10% central zone exit threshold
            val hb = computeHystMargin(acc, rMeters)
            val hc = computeHystMargin(acc, rc)
            val effectiveExitWarn = exitWarn

            // 3. First valid fix
            if (!state.hasInit) {
                state.hasInit = true
                state.pos = if (dm <= rMeters) "IN" else "OUT"
                state.inC = matchEnter && (dm <= rc)
                state.exitArmed = matchExit && (state.pos == "IN")
                state.exitPhase = "NONE"
                state.enterArmed = matchEnter && (state.pos == "OUT")
                state.enterPhase = "NONE"
                state.lastPosChange = t - MIN_DWELL_S
                state.blockUntil = 0.0
                state.cancels = 0
                state.lastCancelT = 0.0
                state.rearmT0 = Double.NaN
                state.anchor = if (matchExit && state.pos == "IN") dm else Double.NaN
                state.armedByDwell = false
                state.latchedPreEnterRadiusM = 0.0
                state.latchedExitWarnDistM = 0.0
                state.emaMax = state.ema
                return ZoneStepResult("", dm, rc, true)
            }

            var event = ""

            // 4. Centre zone (10% central zone rc) — ONLY for Enter mode, NEVER used in Exit mode
            if (matchEnter) {
                val cEnterRes = updateConfirm(
                    !state.inC && dm <= rc - minOf(hc, 12.0),
                    state.cEnterCnt,
                    state.cEnterT0,
                    acc,
                    t,
                    minOf(profile.confirmGoodS, 1.0),
                    minOf(profile.confirmPoorS, 1.5)
                )
                state.cEnterCnt = cEnterRes.second.first
                state.cEnterT0 = cEnterRes.second.second

                val cExitRes = updateConfirm(
                    state.inC && dm >= rc + hc,
                    state.cExitCnt,
                    state.cExitT0,
                    acc,
                    t,
                    profile.confirmGoodS,
                    profile.confirmPoorS
                )
                state.cExitCnt = cExitRes.second.first
                state.cExitT0 = cExitRes.second.second

                if (!state.inC && cEnterRes.first) {
                    state.inC = true
                    state.cEnterCnt = 0
                    state.cEnterT0 = 0.0
                    if (state.enterPhase == "ACTIVE" || state.enterPhase == "PRE_ACTIVE") {
                        state.enterPhase = "ARRIVED"
                        state.enterArmed = false
                        event = "ARRIVED"
                    }
                } else if (state.inC && cExitRes.first) {
                    state.inC = false
                    state.cExitCnt = 0
                    state.cExitT0 = 0.0
                }
            } else {
                state.inC = false
                state.cEnterCnt = 0
                state.cEnterT0 = 0.0
                state.cExitCnt = 0
                state.cExitT0 = 0.0
            }

            // 5. Outer Boundary (R)
            val exitStartedFromInterior = matchExit && (
                state.exitPhase == "ACTIVE" ||
                    (state.exitArmed && state.anchor.isFinite() && state.anchor <= effectiveExitWarn + minOf(hb, 8.0))
                )
            val dispForLeave = if (state.anchor.isFinite()) dm - state.anchor else 0.0
            val leaveMovingOk = movingEvidence(state, sampleSec, acc, dispForLeave, 0.8)
            val canLeaveBoundary = state.pos == "IN" && if (matchExit) {
                state.exitPhase == "ACTIVE" || leaveMovingOk
            } else {
                (t - state.lastPosChange) >= profile.minDwellS ||
                    (state.anchor.isFinite() && (dm - state.anchor) >= maxOf(12.0, 1.1 * acc)) ||
                    effOutwardMps >= 0.7
            }
            val outReqGoodS = if (exitStartedFromInterior || effSpeed >= 2.0) 0.8 else minOf(profile.confirmGoodS, 1.2)
            val outReqPoorS = if (exitStartedFromInterior || effSpeed >= 2.0) 1.2 else minOf(profile.confirmPoorS, 1.8)
            val bOutRes = updateConfirm(
                canLeaveBoundary && dm >= rMeters + minOf(hb, 10.0),
                state.bOutCnt,
                state.bOutT0,
                acc,
                t,
                outReqGoodS,
                outReqPoorS
            )
            state.bOutCnt = bOutRes.second.first
            state.bOutT0 = bOutRes.second.second

            val reachRadius = rMeters - 2.0 * minOf(hb, 10.0)
            val enterRawAccLimit = minOf(65.0, maxOf(35.0, rMeters * 0.05))
            val boundaryReachCond = state.pos == "OUT" && (
                dm <= reachRadius || (d <= reachRadius && acc <= enterRawAccLimit)
                )
            val clearDeepEnter = matchEnter &&
                state.pos == "OUT" &&
                d <= reachRadius - maxOf(20.0, acc) &&
                acc <= enterRawAccLimit &&
                (!state.isStationary || effSpeed >= 2.0 || inwardClosingMps >= 1.2)
            val inReqGoodS = minOf(profile.confirmGoodS, 1.0)
            val inReqPoorS = minOf(profile.confirmPoorS, 1.5)
            val bInRes = updateConfirm(
                boundaryReachCond,
                state.bInCnt,
                state.bInT0,
                acc,
                t,
                inReqGoodS,
                inReqPoorS
            )
            state.bInCnt = bInRes.second.first
            state.bInT0 = bInRes.second.second

            if (state.pos == "IN" && bOutRes.first) {
                state.pos = "OUT"
                state.lastPosChange = t
                state.rearmT0 = Double.NaN
                state.anchor = Double.NaN
                state.armedByDwell = false
                state.latchedExitWarnDistM = 0.0
                state.bOutCnt = 0
                state.bOutT0 = 0.0
                state.exStartCnt = 0
                state.exStartT0 = 0.0
                state.preInCnt = 0
                state.preInT0 = 0.0
                state.preCancelCnt = 0
                state.preCancelT0 = 0.0
                state.latchedPreEnterRadiusM = 0.0
                if (matchEnter) {
                    state.enterArmed = true
                    if (state.enterPhase == "ACTIVE" || state.enterPhase == "PRE_ACTIVE") {
                        state.enterPhase = "NONE"
                        event = "ENTER_CANCEL"
                    } else if (state.enterPhase == "ARRIVED") {
                        state.enterPhase = "NONE"
                    }
                }
                if (matchExit && (state.exitPhase == "ACTIVE" || state.exitArmed)) {
                    state.exitPhase = "CROSSED"
                    event = "EXIT_CROSS"
                }
                state.exitArmed = false
            } else if (state.pos == "OUT" && (bInRes.first || clearDeepEnter)) {
                state.pos = "IN"
                state.lastPosChange = t
                state.bInCnt = 0
                state.bInT0 = 0.0
                state.preInCnt = 0
                state.preInT0 = 0.0
                state.preCancelCnt = 0
                state.preCancelT0 = 0.0
                state.latchedPreEnterRadiusM = 0.0
                if (matchExit) {
                    state.exitArmed = true
                    state.exitPhase = "NONE"
                    state.latchedExitWarnDistM = 0.0
                    state.anchor = dm
                    state.exStartCnt = 0
                    state.exStartT0 = 0.0
                }
                if (matchEnter && (state.enterArmed || state.enterPhase == "PRE_ACTIVE")) {
                    state.enterPhase = "ACTIVE"
                    state.enterArmed = false
                    event = "ENTER"
                    if (state.inC) {
                        state.enterPhase = "ARRIVED"
                        event = "ARRIVED"
                    }
                }
            }

            // 5B. Hybrid Enter Layer 1: 20s speed-proportional pre-entry (500m..1000m scaled with R), latched like expanded boundary
            val maxPreLookaheadM = minOf(1000.0, maxOf(PRE_ENTER_MAX_LOOKAHEAD_M, rMeters * 0.25))
            val effectiveInwardMps = if (inwardClosingMps >= PRE_ENTER_MIN_CLOSING_MPS) {
                maxOf(inwardClosingMps, minOf(effSpeed, inwardClosingMps * 1.25))
            } else {
                0.0
            }
            val preEnterLeadMeters = minOf(
                maxPreLookaheadM,
                effectiveInwardMps * PRE_ENTER_TTC_SECONDS
            )

            if (matchEnter && state.pos == "OUT" && state.enterArmed && state.enterPhase == "NONE") {
                val preEnterThresh = rMeters + preEnterLeadMeters
                val preEnterCond = effectiveInwardMps >= PRE_ENTER_MIN_CLOSING_MPS &&
                    preEnterLeadMeters >= 20.0 &&
                    d <= preEnterThresh &&
                    acc <= 65.0
                val preReqGoodS = if (effSpeed >= 7.0) 1.0 else 1.5
                val preRes = updateConfirm(
                    preEnterCond,
                    state.preInCnt,
                    state.preInT0,
                    acc,
                    t,
                    preReqGoodS,
                    2.0
                )
                state.preInCnt = preRes.second.first
                state.preInT0 = preRes.second.second
                if (preRes.first) {
                    state.enterPhase = "PRE_ACTIVE"
                    state.latchedPreEnterRadiusM = maxOf(
                        rMeters + 20.0,
                        minOf(rMeters + maxPreLookaheadM, rMeters + preEnterLeadMeters)
                    )
                    state.preInCnt = 0
                    state.preInT0 = 0.0
                    state.preCancelCnt = 0
                    state.preCancelT0 = 0.0
                    event = "ENTER_PRE"
                }
            } else {
                state.preInCnt = 0
                state.preInT0 = 0.0
            }

            // Stabilized PRE_ACTIVE: NEVER cancel for traffic lights/stops/curves inside latched expanded boundary!
            // Only cancel if user physically exits the latched expanded boundary (R + latchedLead + margin).
            if (matchEnter && state.pos == "OUT" && state.enterPhase == "PRE_ACTIVE") {
                if (preEnterLeadMeters >= 20.0) {
                    state.latchedPreEnterRadiusM = maxOf(
                        state.latchedPreEnterRadiusM,
                        minOf(rMeters + maxPreLookaheadM, rMeters + preEnterLeadMeters)
                    )
                }
                val latchedOuterLimit = (if (state.latchedPreEnterRadiusM > rMeters) state.latchedPreEnterRadiusM else rMeters + 20.0) + maxOf(hb, 20.0)
                val leftExpandedFence = dm > latchedOuterLimit && d > latchedOuterLimit
                val preCancelRes = updateConfirm(
                    leftExpandedFence,
                    state.preCancelCnt,
                    state.preCancelT0,
                    acc,
                    t,
                    4.0,
                    5.0
                )
                state.preCancelCnt = preCancelRes.second.first
                state.preCancelT0 = preCancelRes.second.second
                if (preCancelRes.first) {
                    state.enterPhase = "NONE"
                    state.enterArmed = true
                    state.latchedPreEnterRadiusM = 0.0
                    state.preCancelCnt = 0
                    state.preCancelT0 = 0.0
                    event = "ENTER_CANCEL"
                }
            } else {
                state.preCancelCnt = 0
                state.preCancelT0 = 0.0
            }

            // Track conservative inside anchor for Exit mode relative to the 10% central zone
            if (matchExit && state.pos == "IN" && state.exitPhase == "NONE") {
                if (!state.anchor.isFinite()) {
                    state.anchor = dm
                } else if (acc <= 35.0 && dm <= effectiveExitWarn) {
                    state.anchor = minOf(state.anchor, dm)
                } else if (acc <= 35.0 && !state.isStationary && dm < state.anchor) {
                    state.anchor = dm
                }
            }

            // 6. Exit: EXIT_START begins outside the 10% central zone (dm > effectiveExitWarn = rc)
            if (
                matchExit &&
                state.pos == "IN" &&
                state.exitArmed &&
                state.exitPhase == "NONE" &&
                t >= state.blockUntil &&
                maxOf(dm, d) > effectiveExitWarn
            ) {
                val hasFreshDop = state.lastDopT.isFinite() &&
                    state.dopHist.isNotEmpty() &&
                    (sampleSec - state.lastDopT) <= 5.0 &&
                    (sampleSec - state.lastDopT) >= -1.0
                val evalDistForDisp = if (profile.isSlowOrStill && !exitStartedFromInterior && !hasFreshDop && acc > 20.0) state.ema else dm
                val dispFromAnchor = if (state.anchor.isFinite()) {
                    evalDistForDisp - state.anchor
                } else {
                    0.0
                }
                val movingOk = movingEvidence(state, sampleSec, acc, dispFromAnchor, 1.0)
                val outwardProgressOk = if (hasFreshDop) {
                    dispFromAnchor >= maxOf(4.0, 0.4 * acc) ||
                        effOutwardMps >= 0.6 ||
                        (exitStartedFromInterior && maxOf(dm, d) > effectiveExitWarn)
                } else {
                    dispFromAnchor >= maxOf(12.0, minOf(35.0, 0.04 * rMeters), 1.2 * acc)
                }

                val exStartReqGoodS = if (movingOk) 0.8 else minOf(profile.confirmGoodS, 1.5)
                val exStartReqPoorS = if (movingOk) 1.2 else minOf(profile.confirmPoorS, 2.5)

                val exStartRes = updateConfirm(
                    outwardProgressOk && movingOk,
                    state.exStartCnt,
                    state.exStartT0,
                    acc,
                    t,
                    exStartReqGoodS,
                    exStartReqPoorS
                )
                state.exStartCnt = exStartRes.second.first
                state.exStartT0 = exStartRes.second.second
                if (exStartRes.first) {
                    state.exitPhase = "ACTIVE"
                    state.exitArmed = false
                    state.armedByDwell = false
                    state.latchedExitWarnDistM = effectiveExitWarn
                    state.emaMax = state.ema
                    state.exStartCnt = 0
                    state.exStartT0 = 0.0
                    state.tbCnt = 0
                    state.tbT0 = 0.0
                    event = "EXIT_START"
                }
            } else {
                state.exStartCnt = 0
                state.exStartT0 = 0.0
            }

            // 7. Turn back while Exit ACTIVE (moves cleanly back below latched threshold or drops significantly from emaMax)
            if (matchExit && state.exitPhase == "ACTIVE") {
                if (!state.emaMax.isFinite() || state.ema > state.emaMax) {
                    state.emaMax = state.ema
                }
                val latchedExitRef = if (state.latchedExitWarnDistM > 0.0) {
                    minOf(exitWarn, state.latchedExitWarnDistM)
                } else {
                    effectiveExitWarn
                }
                val backThresh = maxOf(BACK_MIN, BACK_ACC * acc, BACK_FRAC * rMeters)
                val dropFromMax = state.emaMax - state.ema
                val tbCond = dm < latchedExitRef - minOf(hb, 15.0) || dropFromMax >= backThresh
                val tbRes = updateConfirm(
                    tbCond,
                    state.tbCnt,
                    state.tbT0,
                    acc,
                    t,
                    profile.confirmGoodS,
                    profile.confirmPoorS
                )
                state.tbCnt = tbRes.second.first
                state.tbT0 = tbRes.second.second
                if (tbRes.first) {
                    state.exitPhase = "NONE"
                    state.exitArmed = true
                    state.latchedExitWarnDistM = 0.0
                    state.anchor = state.ema
                    state.tbCnt = 0
                    state.tbT0 = 0.0
                    recordZoneCancel(state, t, profile.cancelBlockS)
                    event = "EXIT_CANCEL"
                }
            } else {
                state.tbCnt = 0
                state.tbT0 = 0.0
            }

            return ZoneStepResult(event, dm, rc, true)
        }

        private val lastPhaseWakeTimestampMap = java.util.concurrent.ConcurrentHashMap<String, Long>()
        private val wokenAlertPhaseSet = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()

        @Volatile
        private var sonarLoopActive: Boolean = false
        @Volatile
        private var geofenceAudioMuted: Boolean = false
        @Volatile
        private var sonarPausedByPhoneCall: Boolean = false
        @Volatile
        private var wasInPhoneCallLastTick: Boolean = false
        @Volatile
        private var liveSonarDistanceMeters: Int = 100
        @Volatile
        private var liveSonarRadiusMeters: Int = 200
        @Volatile
        private var liveSonarMode: String = "enter"
        @Volatile
        private var activeGeofenceNotificationId: Int = Int.MIN_VALUE
        @Volatile
        private var activeGeofenceItemId: String = ""
        @Volatile
        private var activeGeofenceTitle: String = ""
        @Volatile
        private var activeGeofenceDescription: String = ""
        @Volatile
        private var activeGeofenceCustomMessage: String = ""
        @Volatile
        private var activeGeofenceEventType: String = "enter"
        @Volatile
        private var activeGeofenceRadius: Int = 200
        @Volatile
        private var activeGeofenceLat: Double = Double.NaN
        @Volatile
        private var activeGeofenceLon: Double = Double.NaN
        @Volatile
        private var activeGeofenceBearingDeg: Float = 300f
        @Volatile
        private var activeGeofenceSonarMode: String = "enter"
        @Volatile
        private var activeGeofenceIsEn: Boolean = false
        @Volatile
        private var lastActiveMultiCardsJson: String = ""
        @Volatile
        private var lastNotifiedStatusBarDistance: Int = Int.MIN_VALUE
        @Volatile
        private var lastOutOfAppPopupLaunchAttemptMs: Long = 0L
        @Volatile
        private var gpsWarningPosted: Boolean = false

        private var sonarThread: Thread? = null
        private var sonarWakeLock: PowerManager.WakeLock? = null

        fun getActiveAppTheme(context: Context): String {
            return try {
                val saved = context.getSharedPreferences("yaad_ui_prefs", Context.MODE_PRIVATE)
                    .getString("active_theme", "")
                    ?.trim()
                    ?: ""
                if (saved.isNotEmpty() && saved != "geofence-radar" && saved != "geofence-sub10m") {
                    saved
                } else {
                    "dark-gold"
                }
            } catch (e: Exception) {
                "dark-gold"
            }
        }

        fun getThemeNotificationAccentColor(context: Context): Int {
            return when (getActiveAppTheme(context)) {
                "monoline_carbon" -> 0xFF080A0F.toInt()
                "dark-slate" -> 0xFF0F172A.toInt()
                "system" -> {
                    val nightMode = context.resources.configuration.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK
                    if (nightMode == android.content.res.Configuration.UI_MODE_NIGHT_YES) 0xFF18181B.toInt() else 0xFFD97706.toInt()
                }
                "light-clean" -> 0xFF4F46E5.toInt()
                "jade_warm_light" -> 0xFF168779.toInt()
                "midnight_blue_silver" -> 0xFF202B3A.toInt()
                "sketch-contrast" -> 0xFFEC4899.toInt()
                else -> 0xFFFF8C00.toInt()
            }
        }

        fun isGeofenceAudioMuted(): Boolean = geofenceAudioMuted

        fun pauseSonarForPhoneCall(context: Context) {
            sonarPausedByPhoneCall = true
            sonarLoopActive = false
            try {
                sonarThread?.interrupt()
            } catch (e: Exception) {
            }
            sonarThread = null
        }

        fun restoreGeofenceAlertAfterPhoneCall(context: Context) {
            val appCtx = context.applicationContext
            sonarPausedByPhoneCall = false
            if (activeGeofenceNotificationId == Int.MIN_VALUE || activeGeofenceItemId.isEmpty()) return
            if (!shouldRun(appCtx)) return

            try {
                val prefs = appCtx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                val now = System.currentTimeMillis()
                val cleanId = activeGeofenceItemId.removePrefix("loc_").removePrefix("rem_")
                for (sfx in listOf(activeGeofenceItemId, cleanId, "loc_\$cleanId", "rem_\$cleanId")) {
                    if (prefs.getLong("paused_until_\$sfx", 0L) > now) return
                    if (prefs.getBoolean("completed_cycle_\$sfx", false)) return
                }

                val isVisualOnly = activeGeofenceEventType == "visual_banner"
                val sonarDone = prefs.getBoolean("sonar_done_\$activeGeofenceItemId", false)
                if (!geofenceAudioMuted && !isVisualOnly && !sonarDone && !sonarLoopActive) {
                    startNativeSubmarineSonarLoop(
                        appCtx,
                        liveSonarDistanceMeters,
                        liveSonarRadiusMeters,
                        activeGeofenceNotificationId,
                        activeGeofenceSonarMode
                    )
                }

                // Relaunch the full-screen geofence alert if app is not in foreground or if screen is locked/off
                val screenOffOrLocked = isScreenOffOrLockedStatic(appCtx)
                if (!LocalNotificationsPlugin.isAppInForeground(appCtx) || screenOffOrLocked) {
                    val distText = if (activeGeofenceIsEn) "\${liveSonarDistanceMeters}m" else "\${toPersianDigitsStatic(liveSonarDistanceMeters.toString())} متر"
                    val radText = if (activeGeofenceIsEn) "Radius: \${activeGeofenceRadius}m" else "شعاع حصار: \${toPersianDigitsStatic(activeGeofenceRadius.toString())} متر"
                    val phrase = if (isVisualOnly && activeGeofenceCustomMessage.isNotEmpty()) activeGeofenceCustomMessage else activeGeofenceDescription
                    val notifTitle = "\$activeGeofenceTitle  •  \$distText"
                    val notifBody = if (phrase.isNotEmpty()) "\$phrase  |  \$radText" else radText

                    val extraJson = JSObject().apply {
                        put("geofence", true)
                        put("geofenceItemId", activeGeofenceItemId)
                        put("sub10m", activeGeofenceEventType == "arrived_under_10m")
                        put("distance", liveSonarDistanceMeters)
                        put("radius", activeGeofenceRadius)
                        put("latitude", activeGeofenceLat)
                        put("longitude", activeGeofenceLon)
                        put("bearingDeg", activeGeofenceBearingDeg.toDouble())
                        put("sonarMode", activeGeofenceSonarMode)
                        put("language", if (activeGeofenceIsEn) "en" else "fa")
                        put("theme", getActiveAppTheme(appCtx))
                        put("visualOnlyBanner", isVisualOnly)
                        put("visualOnly", isVisualOnly)
                        put("visualBannerText", activeGeofenceCustomMessage)
                        put("visualBannerMessage", activeGeofenceCustomMessage)
                        if (lastActiveMultiCardsJson.isNotEmpty()) {
                            try {
                                put("multiCards", JSONArray(lastActiveMultiCardsJson))
                                put("multiItemsJson", lastActiveMultiCardsJson)
                            } catch (e: Exception) {
                            }
                        }
                    }
                    val sourceObj = JSObject().apply {
                        put("id", activeGeofenceNotificationId)
                        put("title", notifTitle)
                        put("body", notifBody)
                        put("extra", extraJson)
                    }
                    YaadAlarmPopupActivity.launch(
                        appCtx,
                        activeGeofenceNotificationId,
                        sourceObj.toString(),
                        wakeScreenOnce = true
                    )
                }
            } catch (e: Exception) {
            }
        }

        private fun toPersianDigitsStatic(input: String): String {
            val persian = charArrayOf('۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹')
            val sb = StringBuilder(input.length)
            for (ch in input) {
                if (ch in '0'..'9') {
                    sb.append(persian[ch - '0'])
                } else {
                    sb.append(ch)
                }
            }
            return sb.toString()
        }

        private fun buildStatusBarTitleAndBody(
            title: String,
            statusPhrase: String,
            distance: Int,
            radius: Int,
            isEn: Boolean,
            visualOnlyBanner: Boolean = false,
            visualBannerText: String = ""
        ): Pair<String, String> {
            val distText = if (isEn) "\${distance}m" else "\${toPersianDigitsStatic(distance.toString())} متر"
            val radText = if (isEn) "Radius: \${radius}m" else "شعاع حصار: \${toPersianDigitsStatic(radius.toString())} متر"
            val phrase = if (visualOnlyBanner && visualBannerText.isNotEmpty()) visualBannerText else statusPhrase
            val notifTitle = "\$title  •  \$distText"
            val notifBody = if (phrase.isNotEmpty()) "\$phrase  |  \$radText" else radText
            return Pair(notifTitle, notifBody)
        }

        fun setGeofenceAudioMuteState(context: Context, muted: Boolean): Boolean {
            geofenceAudioMuted = muted
            if (geofenceAudioMuted) {
                sonarLoopActive = false
                try {
                    sonarThread?.interrupt()
                } catch (e: Exception) {
                }
                sonarThread = null
            } else if (
                activeGeofenceNotificationId != Int.MIN_VALUE &&
                activeGeofenceEventType != "visual_banner" &&
                !YaadAlarmPopupActivity.isPhoneCallActiveOrRinging(context)
            ) {
                val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                val sonarDone = prefs.getBoolean("sonar_done_\$activeGeofenceItemId", false)
                if (!sonarDone) {
                    startNativeSubmarineSonarLoop(
                        context.applicationContext,
                        liveSonarDistanceMeters,
                        liveSonarRadiusMeters,
                        activeGeofenceNotificationId,
                        liveSonarMode
                    )
                }
            }
            return geofenceAudioMuted
        }

        fun toggleGeofenceAudioMute(context: Context): Boolean {
            return setGeofenceAudioMuteState(context, !geofenceAudioMuted)
        }

        fun isDeviceLocationEnabled(context: Context): Boolean {
            return try {
                val lm = context.getSystemService(Context.LOCATION_SERVICE) as? LocationManager ?: return true
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                    lm.isLocationEnabled
                } else {
                    lm.isProviderEnabled(LocationManager.GPS_PROVIDER) ||
                        lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER)
                }
            } catch (e: Exception) {
                true
            }
        }

        fun openDeviceLocationSettings(context: Context) {
            try {
                val intent = Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                context.startActivity(intent)
            } catch (e: Exception) {
            }
        }

        fun launchGoogleMapsDirections(context: Context, lat: Double, lon: Double, label: String) {
            try {
                val uriStr = if (!lat.isNaN() && !lon.isNaN()) {
                    "https://www.google.com/maps/dir/?api=1&destination=\$lat,\$lon&travelmode=driving"
                } else {
                    "https://www.google.com/maps/search/?api=1&query=" + Uri.encode(label)
                }
                val mapIntent = Intent(Intent.ACTION_VIEW, Uri.parse(uriStr)).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                context.startActivity(mapIntent)
            } catch (e: Exception) {
            }
        }

        fun cancelGpsDisabledWarningNotification(context: Context) {
            if (!gpsWarningPosted) return
            gpsWarningPosted = false
            try {
                NotificationManagerCompat.from(context).cancel(GPS_WARNING_NOTIFICATION_ID)
            } catch (e: Exception) {
            }
        }

        fun resetSavedGeofenceState(context: Context, itemId: String) {
            try {
                val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                val editor = prefs.edit()
                if (itemId.isNotEmpty()) {
                    val cleanId = itemId.removePrefix("loc_").removePrefix("rem_")
                    val suffixes = listOf(itemId, cleanId, "loc_\$cleanId", "rem_\$cleanId")
                    for (sfx in suffixes) {
                        minimizedGeofenceItemMap.remove(sfx)
                        val prefix = "\${sfx}_"
                        for (k in lastPhaseWakeTimestampMap.keys().toList()) {
                            if (k.startsWith(prefix)) lastPhaseWakeTimestampMap.remove(k)
                        }
                        for (k in wokenAlertPhaseSet.toList()) {
                            if (k.startsWith(prefix)) wokenAlertPhaseSet.remove(k)
                        }
                        editor.remove("inside_\$sfx")
                        editor.remove("armed_exit_\$sfx")
                        editor.remove("sonar_done_\$sfx")
                        editor.remove("u10m_\$sfx")
                        editor.remove("last_trig_\$sfx")
                        editor.remove("last_u10m_trig_\$sfx")
                        editor.remove("five_hz_start_\$sfx")
                        editor.remove("banner_start_\$sfx")
                        editor.remove("banner_text_\$sfx")
                        editor.remove("entry_toast_start_\$sfx")
                        editor.remove("completed_cycle_\$sfx")
                        editor.remove("latched_mode_\$sfx")
                        editor.remove("paused_until_\$sfx")
                        editor.remove("cooldown_until_\$sfx")
                        editor.remove("zd_state_\$sfx")
                        editor.remove("zd_ui_done_\$sfx")
                        editor.remove("minimized_bubble_\$sfx")
                    }
                } else {
                    minimizedGeofenceItemMap.clear()
                    lastPhaseWakeTimestampMap.clear()
                    wokenAlertPhaseSet.clear()
                    for (key in prefs.all.keys.toList()) {
                        if (
                            key.startsWith("inside_") ||
                            key.startsWith("armed_exit_") ||
                            key.startsWith("sonar_done_") ||
                            key.startsWith("u10m_") ||
                            key.startsWith("last_trig_") ||
                            key.startsWith("last_u10m_trig_") ||
                            key.startsWith("five_hz_start_") ||
                            key.startsWith("banner_start_") ||
                            key.startsWith("banner_text_") ||
                            key.startsWith("entry_toast_start_") ||
                            key.startsWith("completed_cycle_") ||
                            key.startsWith("latched_mode_") ||
                            key.startsWith("paused_until_") ||
                            key.startsWith("cooldown_until_") ||
                            key.startsWith("zd_state_") ||
                            key.startsWith("zd_ui_done_") ||
                            key.startsWith("minimized_bubble_")
                        ) {
                            editor.remove(key)
                        }
                    }
                }
                editor.apply()
            } catch (e: Exception) {
            }
        }

        fun disableGeofenceRadarFromBackground(context: Context) {
            geofenceAudioMuted = false
            val oldNotifId = activeGeofenceNotificationId
            YaadAlarmPopupActivity.clearSuspendedGeofenceIfMatching("")
            stopGeofenceAudio(context, oldNotifId)
            YaadAlarmPopupActivity.dismissIfMatching(oldNotifId)
            cancelGpsDisabledWarningNotification(context)
            try {
                val nm = NotificationManagerCompat.from(context)
                nm.cancel(RADAR_FOREGROUND_NOTIFICATION_ID)
                nm.cancel(GEOFENCE_GROUP_SUMMARY_ID)
            } catch (e: Exception) {
            }
            try {
                val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                prefs.edit()
                    .putBoolean(KEY_ENABLED, false)
                    .putBoolean(KEY_RADAR_DISABLED_FROM_BG, true)
                    .apply()
                LocalNotificationsPlugin.evaluateJsInWebView(
                    "window.dispatchEvent(new CustomEvent('yaad:disable-geofence-radar'));"
                )
            } catch (e: Exception) {
            }
        }

        fun consumeRadarDisabledFromBackground(context: Context): Boolean {
            return try {
                val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                val wasDisabled = prefs.getBoolean(KEY_RADAR_DISABLED_FROM_BG, false)
                if (wasDisabled) {
                    prefs.edit().putBoolean(KEY_RADAR_DISABLED_FROM_BG, false).apply()
                }
                wasDisabled
            } catch (e: Exception) {
                false
            }
        }

        fun acknowledgeGeofenceItemForCycle(
            context: Context,
            rawItemId: String,
            notificationIdToCancel: Int = Int.MIN_VALUE,
            notifyWebView: Boolean = true,
            acknowledgeAllActive: Boolean = false
        ) {
            val targetId = rawItemId.ifEmpty { activeGeofenceItemId }
            val idsToAcknowledge = LinkedHashSet<String>()
            if (targetId.isNotEmpty()) idsToAcknowledge.add(targetId)
            if (activeGeofenceItemId.isNotEmpty()) idsToAcknowledge.add(activeGeofenceItemId)
            if (acknowledgeAllActive && lastActiveMultiCardsJson.isNotEmpty()) {
                try {
                    val arr = JSONArray(lastActiveMultiCardsJson)
                    for (i in 0 until arr.length()) {
                        val obj = arr.optJSONObject(i) ?: continue
                        val cid = obj.optString("id", "")
                        if (cid.isNotEmpty()) idsToAcknowledge.add(cid)
                    }
                } catch (e: Exception) {
                }
            }
            geofenceAudioMuted = false
            YaadAlarmPopupActivity.clearSuspendedGeofenceIfMatching(if (acknowledgeAllActive) "" else targetId)
            stopGeofenceAudio(context, notificationIdToCancel)
            cancelAllGeofenceAlertNotifications(context)
            YaadAlarmPopupActivity.dismissIfMatching(notificationIdToCancel)

            try {
                val now = System.currentTimeMillis()
                val cooldownUntil = now + 3 * 60_000L
                val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                if (acknowledgeAllActive && idsToAcknowledge.isEmpty()) {
                    try {
                        val rawItems = prefs.getString(KEY_ITEMS_JSON, "[]") ?: "[]"
                        val arr = JSONArray(rawItems)
                        for (i in 0 until arr.length()) {
                            val obj = arr.optJSONObject(i) ?: continue
                            val cid = obj.optString("id", "")
                            if (cid.isNotEmpty()) idsToAcknowledge.add(cid)
                        }
                    } catch (e: Exception) {
                    }
                }
                val ackQueueRaw = prefs.getString(KEY_ACKNOWLEDGED_ITEMS_QUEUE, "[]") ?: "[]"
                val ackQueueArr = try {
                    JSONArray(ackQueueRaw)
                } catch (e: Exception) {
                    JSONArray()
                }
                val editor = prefs.edit()
                for (itemKey in idsToAcknowledge) {
                    val cleanId = itemKey.removePrefix("loc_").removePrefix("rem_")
                    ackQueueArr.put(itemKey)
                    for (sfx in listOf(itemKey, cleanId, "loc_\$cleanId", "rem_\$cleanId")) {
                        editor.putBoolean("completed_cycle_\$sfx", true)
                        editor.putBoolean("sonar_done_\$sfx", true)
                        editor.putBoolean("zd_ui_done_\$sfx", true)
                        editor.putLong("cooldown_until_\$sfx", cooldownUntil)
                        editor.remove("five_hz_start_\$sfx")
                        editor.remove("banner_start_\$sfx")
                        editor.remove("banner_text_\$sfx")
                    }
                }
                if (acknowledgeAllActive) {
                    ackQueueArr.put("*")
                }
                editor.putString(KEY_ACKNOWLEDGED_ITEMS_QUEUE, ackQueueArr.toString())
                editor.apply()

                if (notifyWebView) {
                    val dispatchId = if (acknowledgeAllActive || targetId.isEmpty()) "*" else targetId.replace("'", "").replace("\\\\", "")
                    LocalNotificationsPlugin.evaluateJsInWebView(
                        "window.dispatchEvent(new CustomEvent('yaad:acknowledge-geofence-item', { detail: { itemId: '\$dispatchId' } }));"
                    )
                }
            } catch (e: Exception) {
            }
        }

        fun consumeQueuedAcknowledgedItems(context: Context): String {
            return try {
                val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                val raw = prefs.getString(KEY_ACKNOWLEDGED_ITEMS_QUEUE, "[]") ?: "[]"
                if (raw != "[]") {
                    prefs.edit().putString(KEY_ACKNOWLEDGED_ITEMS_QUEUE, "[]").apply()
                }
                raw
            } catch (e: Exception) {
                "[]"
            }
        }

        fun notifyTimedAlarmClosedOutsideApp(context: Context, reminderId: String) {
            try {
                val targetRemId = reminderId.ifEmpty { "*" }
                val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                val queueRaw = prefs.getString(KEY_TIMED_ALARM_CLOSED_OUTSIDE_QUEUE, "[]") ?: "[]"
                val queueArr = try {
                    JSONArray(queueRaw)
                } catch (e: Exception) {
                    JSONArray()
                }
                queueArr.put(targetRemId)
                prefs.edit().putString(KEY_TIMED_ALARM_CLOSED_OUTSIDE_QUEUE, queueArr.toString()).apply()
                val safeRemId = targetRemId.replace("'", "").replace("\\\\", "")
                LocalNotificationsPlugin.evaluateJsInWebView(
                    "window.dispatchEvent(new CustomEvent('yaad:close-timed-alarm', { detail: { reminderId: '\$safeRemId' } }));"
                )
            } catch (e: Exception) {
            }
        }

        fun consumeTimedAlarmClosedOutsideQueue(context: Context): String {
            return try {
                val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                val raw = prefs.getString(KEY_TIMED_ALARM_CLOSED_OUTSIDE_QUEUE, "[]") ?: "[]"
                if (raw != "[]") {
                    prefs.edit().putString(KEY_TIMED_ALARM_CLOSED_OUTSIDE_QUEUE, "[]").apply()
                }
                raw
            } catch (e: Exception) {
                "[]"
            }
        }

        fun stopGeofenceOperationForItem(
            context: Context,
            rawItemId: String,
            notificationIdToCancel: Int = Int.MIN_VALUE
        ) {
            val targetId = rawItemId.ifEmpty { activeGeofenceItemId }
            geofenceAudioMuted = false
            YaadAlarmPopupActivity.clearSuspendedGeofenceIfMatching(targetId)
            stopGeofenceAudio(context, notificationIdToCancel)
            YaadAlarmPopupActivity.dismissIfMatching(notificationIdToCancel)

            if (targetId.isEmpty()) return

            try {
                val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                val rawItems = prefs.getString(KEY_ITEMS_JSON, "[]") ?: "[]"
                val arr = JSONArray(rawItems)
                val filteredArr = JSONArray()
                val cleanTarget = targetId.removePrefix("loc_").removePrefix("rem_")
                for (i in 0 until arr.length()) {
                    val obj = arr.optJSONObject(i) ?: continue
                    val oid = obj.optString("id", "")
                    val cleanOid = oid.removePrefix("loc_").removePrefix("rem_")
                    if (oid != targetId && cleanOid != cleanTarget) {
                        filteredArr.put(obj)
                    }
                }

                val queueRaw = prefs.getString(KEY_STOPPED_ITEMS_QUEUE, "[]") ?: "[]"
                val queueArr = try {
                    JSONArray(queueRaw)
                } catch (e: Exception) {
                    JSONArray()
                }
                queueArr.put(targetId)

                val editor = prefs.edit()
                for (sfx in listOf(targetId, cleanTarget, "loc_\$cleanTarget", "rem_\$cleanTarget")) {
                    editor.putBoolean("completed_cycle_\$sfx", true)
                    editor.putBoolean("sonar_done_\$sfx", true)
                }
                editor
                    .putString(KEY_ITEMS_JSON, filteredArr.toString())
                    .putString(KEY_STOPPED_ITEMS_QUEUE, queueArr.toString())
                    .putBoolean(KEY_ENABLED, filteredArr.length() > 0 && prefs.getBoolean(KEY_ENABLED, false))
                    .apply()

                LocalNotificationsPlugin.evaluateJsInWebView(
                    "window.dispatchEvent(new CustomEvent('yaad:stop-geofence-item', { detail: { itemId: '\$targetId' } }));"
                )
            } catch (e: Exception) {
            }
        }

        fun snoozeGeofenceItemForPassingThrough(
            context: Context,
            rawItemId: String,
            durationMs: Long = 5 * 60_000L,
            notificationIdToCancel: Int = Int.MIN_VALUE,
            notifyWebView: Boolean = true
        ) {
            val targetId = rawItemId.ifEmpty { activeGeofenceItemId }
            geofenceAudioMuted = false
            setGeofenceItemMinimizedState(context, targetId, false, notifyWebView = true)
            YaadAlarmPopupActivity.clearSuspendedGeofenceIfMatching(targetId)
            stopGeofenceAudio(context, notificationIdToCancel)
            YaadAlarmPopupActivity.dismissIfMatching(notificationIdToCancel)
            if (targetId.isEmpty()) return

            try {
                val now = System.currentTimeMillis()
                val safeDurationMs = durationMs.coerceAtLeast(60_000L)
                val resumeAt = now + safeDurationMs
                val cleanId = targetId.removePrefix("loc_").removePrefix("rem_")
                val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                val editor = prefs.edit()
                for (sfx in listOf(targetId, cleanId, "loc_\$cleanId", "rem_\$cleanId")) {
                    editor.putLong("paused_until_\$sfx", resumeAt)
                    editor.putLong("cooldown_until_\$sfx", resumeAt)
                    editor.putBoolean("completed_cycle_\$sfx", false)
                    editor.putBoolean("sonar_done_\$sfx", false)
                    editor.putBoolean("zd_ui_done_\$sfx", false)
                    editor.remove("five_hz_start_\$sfx")
                    editor.remove("banner_start_\$sfx")
                    editor.remove("banner_text_\$sfx")
                    editor.remove("latched_mode_\$sfx")
                    val prefix = "\${sfx}_"
                    for (k in wokenAlertPhaseSet.toList()) {
                        if (k.startsWith(prefix)) wokenAlertPhaseSet.remove(k)
                    }
                }
                editor.apply()

                if (notifyWebView) {
                    LocalNotificationsPlugin.evaluateJsInWebView(
                        "window.dispatchEvent(new CustomEvent('yaad:snooze-geofence-item', { detail: { itemId: '\$targetId', durationMs: \$safeDurationMs } }));"
                    )
                }
            } catch (e: Exception) {
            }
        }

        fun pauseGeofenceItemTemporarily(
            context: Context,
            rawItemId: String,
            durationMs: Long = 30 * 60_000L,
            notificationIdToCancel: Int = Int.MIN_VALUE
        ) {
            val targetId = rawItemId.ifEmpty { activeGeofenceItemId }
            YaadAlarmPopupActivity.clearSuspendedGeofenceIfMatching(targetId)
            stopGeofenceAudio(context, notificationIdToCancel)
            YaadAlarmPopupActivity.dismissIfMatching(notificationIdToCancel)
            if (targetId.isEmpty()) return

            try {
                val now = System.currentTimeMillis()
                val resumeAt = now + durationMs.coerceAtLeast(3_000L)
                val cleanId = targetId.removePrefix("loc_").removePrefix("rem_")
                val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                val editor = prefs.edit()
                for (sfx in listOf(targetId, cleanId, "loc_\$cleanId", "rem_\$cleanId")) {
                    editor.putLong("paused_until_\$sfx", resumeAt)
                }
                editor.apply()
            } catch (e: Exception) {
            }
        }

        fun resumeGeofenceItemFromPause(
            context: Context,
            rawItemId: String = ""
        ) {
            try {
                val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                val editor = prefs.edit()
                if (rawItemId.isNotEmpty()) {
                    val cleanId = rawItemId.removePrefix("loc_").removePrefix("rem_")
                    for (sfx in listOf(rawItemId, cleanId, "loc_\$cleanId", "rem_\$cleanId")) {
                        editor.remove("paused_until_\$sfx")
                    }
                } else {
                    for (key in prefs.all.keys.toList()) {
                        if (key.startsWith("paused_until_")) {
                            editor.remove(key)
                        }
                    }
                }
                editor.apply()
            } catch (e: Exception) {
            }
        }

        fun consumeQueuedStoppedItems(context: Context): String {
            return try {
                val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                val raw = prefs.getString(KEY_STOPPED_ITEMS_QUEUE, "[]") ?: "[]"
                if (raw != "[]") {
                    prefs.edit().putString(KEY_STOPPED_ITEMS_QUEUE, "[]").apply()
                }
                raw
            } catch (e: Exception) {
                "[]"
            }
        }

        fun computeSonarIntervalMs(distanceMeters: Int, radiusMeters: Int, mode: String = "enter"): Long {
            val safeRadius = radiusMeters.coerceAtLeast(20)
            val clampedDist = distanceMeters.coerceAtLeast(0)
            val centerMeters = computeZoneRc(safeRadius.toDouble()).roundToInt()

            return if (mode == "exit" || mode == "both_exit") {
                if (clampedDist > safeRadius) 200L else 6000L
            } else {
                if (clampedDist <= centerMeters) 200L else 6000L
            }
        }

        fun updateLiveSonarDistance(distanceMeters: Int, radiusMeters: Int, mode: String = liveSonarMode) {
            liveSonarDistanceMeters = distanceMeters
            if (radiusMeters > 0) {
                liveSonarRadiusMeters = radiusMeters
            }
            liveSonarMode = mode
        }

        fun stopGeofenceAudio(context: Context? = null, notificationIdToCancel: Int = Int.MIN_VALUE) {
            cancelPendingBannerTimers()
            cachedShadeNotificationId = Int.MIN_VALUE
            cachedShadeNotification = null
            sonarLoopActive = false
            try {
                sonarThread?.interrupt()
            } catch (e: Exception) {
            }
            sonarThread = null
            try {
                sonarWakeLock?.let { wl ->
                    if (wl.isHeld) wl.release()
                }
            } catch (e: Exception) {
            }
            sonarWakeLock = null

            if (context != null) {
                try {
                    val nm = NotificationManagerCompat.from(context)
                    if (notificationIdToCancel != Int.MIN_VALUE) {
                        nm.cancel(notificationIdToCancel)
                    }
                    if (activeGeofenceNotificationId != Int.MIN_VALUE) {
                        nm.cancel(activeGeofenceNotificationId)
                    }
                } catch (e: Exception) {
                }
            }
            activeGeofenceNotificationId = Int.MIN_VALUE
            activeGeofenceItemId = ""
            lastActiveMultiCardsJson = ""
            lastNotifiedStatusBarDistance = Int.MIN_VALUE
        }

        private fun acquireTemporaryWakeLock(context: Context, timeoutMs: Long) {
            try {
                val pm = context.getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
                sonarWakeLock?.let { if (it.isHeld) it.release() }
                val wl = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "yaad:geofenceSonarWakeLock")
                wl.setReferenceCounted(false)
                wl.acquire(timeoutMs)
                sonarWakeLock = wl
            } catch (e: Exception) {
            }
        }

        private val cachedSonarPcmMap = java.util.concurrent.ConcurrentHashMap<String, ShortArray>()
        @Volatile
        private var isSinglePingPlaying: Boolean = false

        private fun synthesizeSonarPingPcm(dist: Int, rad: Int, sampleRate: Int = 24000, mode: String = "enter"): ShortArray {
            val safeRad = rad.coerceAtLeast(1)
            val currentIntervalMs = computeSonarIntervalMs(dist, safeRad, mode)
            val is5Hz = currentIntervalMs <= 200L
            val isExitMode = mode == "exit" || mode == "both_exit"
            val cacheKey = "\${isExitMode}_\${is5Hz}_\$sampleRate"
            cachedSonarPcmMap[cacheKey]?.let { return it }

            val pingDurationSec = if (is5Hz) 0.14 else 0.44
            val numSamples = (sampleRate * pingDurationSec).toInt()
            val pcmBuffer = ShortArray(numSamples)

            val baseFreq = if (isExitMode) {
                if (is5Hz) 780.0 else 680.0
            } else {
                if (is5Hz) 1540.0 else 1380.0
            }
            val harmonicRatio = if (isExitMode) 0.5 else 1.5
            val echoDelaySamples = ((if (is5Hz) 0.055 else 0.13) * sampleRate).toInt()
            val decayRate = if (is5Hz) 24.0 else 10.0

            for (i in 0 until numSamples) {
                val timeSec = i.toDouble() / sampleRate.toDouble()
                val attack1 = (timeSec / (if (is5Hz) 0.004 else 0.008)).coerceIn(0.0, 1.0)
                val env1 = attack1 * exp(-timeSec * decayRate)
                val sig1 = sin(2.0 * PI * baseFreq * timeSec) * 0.72 +
                    sin(2.0 * PI * (baseFreq * harmonicRatio) * timeSec) * (if (isExitMode) 0.24 else 0.16)

                var sig2 = 0.0
                if (i >= echoDelaySamples) {
                    val echoTime = (i - echoDelaySamples).toDouble() / sampleRate.toDouble()
                    val attack2 = (echoTime / 0.006).coerceIn(0.0, 1.0)
                    val env2 = attack2 * exp(-echoTime * (decayRate * 1.1)) * 0.36
                    sig2 = sin(2.0 * PI * (baseFreq * 0.992) * echoTime) * env2
                }

                val combined = ((sig1 * env1) + sig2).coerceIn(-0.98, 0.98)
                pcmBuffer[i] = (combined * Short.MAX_VALUE).toInt().toShort()
            }
            cachedSonarPcmMap[cacheKey] = pcmBuffer
            return pcmBuffer
        }

        fun playSingleSubmarineSonarPing(distanceMeters: Int, radiusMeters: Int, mode: String = liveSonarMode) {
            if (geofenceAudioMuted || isSinglePingPlaying) return
            if (sonarPausedByPhoneCall) {
                sonarPausedByPhoneCall = false
            }
            isSinglePingPlaying = true
            Thread {
                try {
                    if (geofenceAudioMuted || sonarPausedByPhoneCall) return@Thread
                    val sampleRate = 24000
                    val pcm = synthesizeSonarPingPcm(distanceMeters, radiusMeters, sampleRate, mode)
                    playPcmBufferOnce(pcm, sampleRate)
                } catch (e: Exception) {
                } finally {
                    isSinglePingPlaying = false
                }
            }.apply {
                isDaemon = true
                start()
            }
        }

        fun startNativeSubmarineSonarLoop(
            context: Context,
            initialDistance: Int,
            radius: Int,
            notificationId: Int,
            mode: String = "enter"
        ) {
            if (geofenceAudioMuted || YaadAlarmPopupActivity.isPhoneCallActiveOrRinging(context)) {
                if (YaadAlarmPopupActivity.isPhoneCallActiveOrRinging(context)) {
                    sonarPausedByPhoneCall = true
                }
                return
            }
            sonarPausedByPhoneCall = false
            // Stop any previous sonar audio thread WITHOUT canceling the active status-bar / full-screen notification!
            sonarLoopActive = false
            try {
                sonarThread?.interrupt()
            } catch (e: Exception) {
            }
            sonarThread = null
            liveSonarDistanceMeters = initialDistance
            liveSonarRadiusMeters = radius.coerceAtLeast(1)
            liveSonarMode = mode
            activeGeofenceNotificationId = notificationId
            sonarLoopActive = true
            acquireTemporaryWakeLock(context, 15 * 60_000L)

            val appCtx = context.applicationContext
            val t = Thread {
                val sampleRate = 24000
                while (sonarLoopActive && !geofenceAudioMuted && !sonarPausedByPhoneCall) {
                    if (YaadAlarmPopupActivity.isPhoneCallActiveOrRinging(appCtx)) {
                        sonarPausedByPhoneCall = true
                        break
                    }
                    var pingDurationMs = 450L
                    try {
                        val dist = liveSonarDistanceMeters
                        val rad = liveSonarRadiusMeters.coerceAtLeast(1)
                        val curMode = liveSonarMode
                        val pcmBuffer = synthesizeSonarPingPcm(dist, rad, sampleRate, curMode)
                        pingDurationMs = ((pcmBuffer.size.toLong() * 1000L) / sampleRate.toLong()) + 20L
                        if (!geofenceAudioMuted && !sonarPausedByPhoneCall) {
                            playPcmBufferOnce(pcmBuffer, sampleRate)
                        }
                    } catch (ie: InterruptedException) {
                        break
                    } catch (e: Exception) {
                    }

                    var sleptMs = pingDurationMs
                    while (sonarLoopActive && !geofenceAudioMuted && !sonarPausedByPhoneCall) {
                        val targetWaitMs = computeSonarIntervalMs(liveSonarDistanceMeters, liveSonarRadiusMeters, liveSonarMode)
                        if (sleptMs >= targetWaitMs) break
                        try {
                            Thread.sleep(20L)
                            sleptMs += 20L
                        } catch (ie: InterruptedException) {
                            break
                        }
                    }
                }
                sonarLoopActive = false
            }.apply {
                name = "yaad-submarine-sonar"
                isDaemon = true
                start()
            }
            sonarThread = t
        }

        private fun playPcmBufferOnce(pcmBuffer: ShortArray, sampleRate: Int) {
            if (geofenceAudioMuted || sonarPausedByPhoneCall) return
            var track: AudioTrack? = null
            try {
                val byteSize = pcmBuffer.size * 2
                track = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    AudioTrack.Builder()
                        .setAudioAttributes(
                            AudioAttributes.Builder()
                                .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                                .build()
                        )
                        .setAudioFormat(
                            AudioFormat.Builder()
                                .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                                .setSampleRate(sampleRate)
                                .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                                .build()
                        )
                        .setBufferSizeInBytes(byteSize)
                        .setTransferMode(AudioTrack.MODE_STATIC)
                        .build()
                } else {
                    @Suppress("DEPRECATION")
                    AudioTrack(
                        AudioManager.STREAM_NOTIFICATION,
                        sampleRate,
                        AudioFormat.CHANNEL_OUT_MONO,
                        AudioFormat.ENCODING_PCM_16BIT,
                        byteSize,
                        AudioTrack.MODE_STATIC
                    )
                }
                track.write(pcmBuffer, 0, pcmBuffer.size)
                track.play()
                val durationMs = ((pcmBuffer.size.toLong() * 1000L) / sampleRate.toLong()) + 25L
                Thread.sleep(durationMs)
            } catch (e: Exception) {
            } finally {
                try {
                    track?.stop()
                } catch (e: Exception) {
                }
                try {
                    track?.release()
                } catch (e: Exception) {
                }
            }
        }

        fun hasLocationPermission(context: Context): Boolean {
            val fine = ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.ACCESS_FINE_LOCATION
            ) == PackageManager.PERMISSION_GRANTED
            val coarse = ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.ACCESS_COARSE_LOCATION
            ) == PackageManager.PERMISSION_GRANTED
            return fine || coarse
        }

        fun shouldRun(context: Context): Boolean {
            return try {
                val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                val enabled = prefs.getBoolean(KEY_ENABLED, false)
                val raw = prefs.getString(KEY_ITEMS_JSON, "[]") ?: "[]"
                enabled && JSONArray(raw).length() > 0
            } catch (e: Exception) {
                false
            }
        }

        fun updateConfigAndSyncService(context: Context, payloadJson: String) {
            try {
                val obj = JSONObject(payloadJson)
                val enabled = obj.optBoolean("enabled", false)
                val lang = obj.optString("language", "fa")
                val itemsArr = obj.optJSONArray("items") ?: JSONArray()
                val lastPosObj = obj.optJSONObject("lastPosition")

                val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                val oldItemsRaw = prefs.getString(KEY_ITEMS_JSON, "[]") ?: "[]"
                val oldMap = HashMap<String, String>()
                try {
                    val oldArr = JSONArray(oldItemsRaw)
                    for (i in 0 until oldArr.length()) {
                        val o = oldArr.optJSONObject(i) ?: continue
                        val oid = o.optString("id", "")
                        if (oid.isNotEmpty()) {
                            oldMap[oid] = "\${o.optInt("radius", 200)}_\${o.optString("triggerOn", "enter")}_\${o.optDouble("latitude", 0.0)}_\${o.optDouble("longitude", 0.0)}_\${o.optString("title", "")}_\${o.optString("description", "")}_\${o.optString("customMessage", "")}_\${o.optBoolean("playAudio", true)}"
                        }
                    }
                } catch (e: Exception) {
                }

                val editor = prefs.edit()
                if (lastPosObj != null) {
                    val syncLat = lastPosObj.optDouble("latitude", Double.NaN)
                    val syncLon = lastPosObj.optDouble("longitude", Double.NaN)
                    if (!syncLat.isNaN() && !syncLon.isNaN()) {
                        val syncAcc = lastPosObj.optDouble("accuracy", 20.0).toFloat()
                        val syncTime = lastPosObj.optLong("timestamp", System.currentTimeMillis())
                        editor.putLong(KEY_LAST_SYNCED_LAT_BITS, java.lang.Double.doubleToRawLongBits(syncLat))
                        editor.putLong(KEY_LAST_SYNCED_LON_BITS, java.lang.Double.doubleToRawLongBits(syncLon))
                        editor.putFloat(KEY_LAST_SYNCED_ACC, syncAcc)
                        editor.putLong(KEY_LAST_SYNCED_TIME, syncTime)
                    }
                }

                var activeItemStillPresent = false
                var activeItemConfigChanged = false
                val newIds = HashSet<String>()
                fun clearNativeKeysForItem(rawId: String) {
                    val clean = rawId.removePrefix("loc_").removePrefix("rem_")
                    for (sfx in listOf(rawId, clean, "loc_\$clean", "rem_\$clean")) {
                        minimizedGeofenceItemMap.remove(sfx)
                        val prefix = "\${sfx}_"
                        for (k in lastPhaseWakeTimestampMap.keys().toList()) {
                            if (k.startsWith(prefix)) lastPhaseWakeTimestampMap.remove(k)
                        }
                        for (k in wokenAlertPhaseSet.toList()) {
                            if (k.startsWith(prefix)) wokenAlertPhaseSet.remove(k)
                        }
                        editor.remove("inside_\$sfx")
                        editor.remove("armed_exit_\$sfx")
                        editor.remove("sonar_done_\$sfx")
                        editor.remove("u10m_\$sfx")
                        editor.remove("last_trig_\$sfx")
                        editor.remove("last_u10m_trig_\$sfx")
                        editor.remove("five_hz_start_\$sfx")
                        editor.remove("banner_start_\$sfx")
                        editor.remove("banner_text_\$sfx")
                        editor.remove("entry_toast_start_\$sfx")
                        editor.remove("completed_cycle_\$sfx")
                        editor.remove("latched_mode_\$sfx")
                        editor.remove("paused_until_\$sfx")
                        editor.remove("cooldown_until_\$sfx")
                        editor.remove("zd_state_\$sfx")
                        editor.remove("zd_ui_done_\$sfx")
                        editor.remove("minimized_bubble_\$sfx")
                    }
                }

                for (i in 0 until itemsArr.length()) {
                    val n = itemsArr.optJSONObject(i) ?: continue
                    val nid = n.optString("id", "")
                    if (nid.isEmpty()) continue
                    newIds.add(nid)
                    val sig = "\${n.optInt("radius", 200)}_\${n.optString("triggerOn", "enter")}_\${n.optDouble("latitude", 0.0)}_\${n.optDouble("longitude", 0.0)}_\${n.optString("title", "")}_\${n.optString("description", "")}_\${n.optString("customMessage", "")}_\${n.optBoolean("playAudio", true)}"
                    val configChanged = !oldMap.containsKey(nid) || oldMap[nid] != sig
                    if (configChanged) {
                        clearNativeKeysForItem(nid)
                    }
                    if (nid == activeGeofenceItemId) {
                        activeItemStillPresent = true
                        if (configChanged) {
                            activeItemConfigChanged = true
                        }
                        activeGeofenceTitle = n.optString("title", activeGeofenceTitle)
                        activeGeofenceRadius = n.optInt("radius", activeGeofenceRadius).coerceAtLeast(20)
                        activeGeofenceLat = n.optDouble("latitude", activeGeofenceLat)
                        activeGeofenceLon = n.optDouble("longitude", activeGeofenceLon)
                        liveSonarRadiusMeters = activeGeofenceRadius
                        lastNotifiedStatusBarDistance = Int.MIN_VALUE
                    }
                }

                // Prune SharedPreferences and runtime maps for ALL removed/deleted/completed/backup-replaced items
                for (oldId in oldMap.keys) {
                    if (!newIds.contains(oldId)) {
                        clearNativeKeysForItem(oldId)
                    }
                }

                if (!enabled || itemsArr.length() == 0) {
                    minimizedGeofenceItemMap.clear()
                    lastPhaseWakeTimestampMap.clear()
                    wokenAlertPhaseSet.clear()
                    editor.remove("minimized_bubble___global__")
                    val oldNotifId = activeGeofenceNotificationId
                    stopGeofenceAudio(context, oldNotifId)
                    cancelAllGeofenceAlertNotifications(context)
                    YaadAlarmPopupActivity.dismissIfMatching(Int.MIN_VALUE)
                } else if (activeGeofenceItemId.isNotEmpty() && (!activeItemStillPresent || activeItemConfigChanged)) {
                    val oldNotifId = activeGeofenceNotificationId
                    stopGeofenceAudio(context, oldNotifId)
                    YaadAlarmPopupActivity.dismissIfMatching(oldNotifId)
                }

                if (enabled && itemsArr.length() > 0) {
                    editor.putBoolean(KEY_RADAR_DISABLED_FROM_BG, false)
                }

                editor
                    .putBoolean(KEY_ENABLED, enabled && itemsArr.length() > 0)
                    .putString(KEY_LANGUAGE, lang)
                    .putString(KEY_ITEMS_JSON, itemsArr.toString())
                    .apply()

                ensureServiceState(context)
            } catch (e: Exception) {
            }
        }

        fun ensureServiceState(context: Context) {
            try {
                val appCtx = context.applicationContext
                if (LocalNotificationsPlugin.isAppInForeground(appCtx) && !isScreenOffOrLockedStatic(appCtx)) {
                    cancelAllGeofenceAlertNotifications(appCtx)
                }
                val serviceIntent = Intent(appCtx, YaadGeofenceService::class.java)
                if (shouldRun(appCtx) && hasLocationPermission(appCtx)) {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        ContextCompat.startForegroundService(appCtx, serviceIntent)
                    } else {
                        appCtx.startService(serviceIntent)
                    }
                } else {
                    stopGeofenceAudio(appCtx)
                    cancelGpsDisabledWarningNotification(appCtx)
                    appCtx.stopService(serviceIntent)
                }
            } catch (e: Exception) {
            }
        }
    }

    class JsBridge(private val appContext: Context) {
        @android.webkit.JavascriptInterface
        fun setAppTheme(themeName: String) {
            try {
                appContext.getSharedPreferences("yaad_ui_prefs", Context.MODE_PRIVATE)
                    .edit()
                    .putString("active_theme", themeName.trim())
                    .apply()
            } catch (e: Exception) {
            }
        }

        @android.webkit.JavascriptInterface
        fun syncGeofences(payloadJson: String) {
            updateConfigAndSyncService(appContext, payloadJson)
        }

        @android.webkit.JavascriptInterface
        fun stopGeofenceAlertAudio() {
            stopGeofenceAudio(appContext)
        }

        @android.webkit.JavascriptInterface
        fun dismissActiveGeofenceStatusBarNotification() {
            cancelAllGeofenceAlertNotifications(appContext)
        }

        @android.webkit.JavascriptInterface
        fun setGeofenceMinimized(itemId: String, minimized: Boolean) {
            setGeofenceItemMinimizedState(appContext, itemId, minimized, notifyWebView = false)
        }

        @android.webkit.JavascriptInterface
        fun isGeofenceMinimized(itemId: String): Boolean {
            return isGeofenceItemMinimized(appContext, itemId)
        }

        @android.webkit.JavascriptInterface
        fun setGeofenceAudioMuted(itemId: String, muted: Boolean) {
            setGeofenceAudioMuteState(appContext, muted)
        }

        @android.webkit.JavascriptInterface
        fun playSonarPing(distanceMeters: Int, radiusMeters: Int) {
            playSingleSubmarineSonarPing(distanceMeters, radiusMeters, liveSonarMode)
        }

        @android.webkit.JavascriptInterface
        fun playSonarPing(distanceMeters: Int, radiusMeters: Int, mode: String) {
            playSingleSubmarineSonarPing(distanceMeters, radiusMeters, mode)
        }

        @android.webkit.JavascriptInterface
        fun consumeStoppedGeofenceItems(): String {
            return consumeQueuedStoppedItems(appContext)
        }

        @android.webkit.JavascriptInterface
        fun consumeAcknowledgedGeofenceItems(): String {
            return consumeQueuedAcknowledgedItems(appContext)
        }

        @android.webkit.JavascriptInterface
        fun consumeTimedAlarmClosedOutside(): String {
            return consumeTimedAlarmClosedOutsideQueue(appContext)
        }

        @android.webkit.JavascriptInterface
        fun consumeRadarDisabledFromBackground(): Boolean {
            return consumeRadarDisabledFromBackground(appContext)
        }

        @android.webkit.JavascriptInterface
        fun isRadarDisabledFromBackground(): Boolean {
            return try {
                val prefs = appContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                prefs.getBoolean(KEY_RADAR_DISABLED_FROM_BG, false)
            } catch (e: Exception) {
                false
            }
        }

        @android.webkit.JavascriptInterface
        fun updateUserPosition(lat: Double, lon: Double, accuracy: Double, timestamp: Long) {
            try {
                if (lat.isNaN() || lon.isNaN()) return
                if (!isDeviceLocationEnabled(appContext)) return
                val prefs = appContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                val now = System.currentTimeMillis()
                val safeTs = if (timestamp > 0L) timestamp else now
                prefs.edit()
                    .putLong(KEY_LAST_SYNCED_LAT_BITS, java.lang.Double.doubleToRawLongBits(lat))
                    .putLong(KEY_LAST_SYNCED_LON_BITS, java.lang.Double.doubleToRawLongBits(lon))
                    .putFloat(KEY_LAST_SYNCED_ACC, accuracy.toFloat().coerceAtLeast(1f))
                    .putLong(KEY_LAST_SYNCED_TIME, safeTs)
                    .apply()
            } catch (e: Exception) {
            }
        }

        @android.webkit.JavascriptInterface
        fun acknowledgeGeofenceItem(itemId: String) {
            setGeofenceItemMinimizedState(appContext, itemId, false, notifyWebView = false)
            acknowledgeGeofenceItemForCycle(appContext, itemId, notifyWebView = false)
        }

        @android.webkit.JavascriptInterface
        fun isLocationEnabled(): Boolean {
            return isDeviceLocationEnabled(appContext)
        }

        @android.webkit.JavascriptInterface
        fun openLocationSettings() {
            openDeviceLocationSettings(appContext)
        }

        @android.webkit.JavascriptInterface
        fun resetGeofenceState(itemId: String) {
            setGeofenceItemMinimizedState(appContext, itemId, false, notifyWebView = false)
            resetSavedGeofenceState(appContext, itemId)
        }

        @android.webkit.JavascriptInterface
        fun openGoogleMapsNavigation(lat: Double, lon: Double, label: String) {
            launchGoogleMapsDirections(appContext, lat, lon, label)
        }

        @android.webkit.JavascriptInterface
        fun pauseGeofenceItemTemporarily(itemId: String, durationMs: Long) {
            pauseGeofenceItemTemporarily(appContext, itemId, durationMs)
        }

        @android.webkit.JavascriptInterface
        fun snoozeGeofenceItem(itemId: String, durationMs: Long) {
            snoozeGeofenceItemForPassingThrough(appContext, itemId, durationMs, notifyWebView = false)
        }

        @android.webkit.JavascriptInterface
        fun resumeGeofenceItemFromPause(itemId: String) {
            resumeGeofenceItemFromPause(appContext, itemId)
        }

        @android.webkit.JavascriptInterface
        fun hasBackgroundLocationPermission(): Boolean {
            if (!hasLocationPermission(appContext)) return false
            return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ContextCompat.checkSelfPermission(
                    appContext,
                    Manifest.permission.ACCESS_BACKGROUND_LOCATION
                ) == PackageManager.PERMISSION_GRANTED
            } else {
                true
            }
        }

        @android.webkit.JavascriptInterface
        fun openBackgroundLocationSettings() {
            try {
                val intent = Intent(
                    Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                    Uri.fromParts("package", appContext.packageName, null)
                ).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                appContext.startActivity(intent)
            } catch (e: Exception) {
                openDeviceLocationSettings(appContext)
            }
        }

        @android.webkit.JavascriptInterface
        fun hasExactAlarmPermission(): Boolean {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return true
            return try {
                val am = appContext.getSystemService(Context.ALARM_SERVICE) as? AlarmManager
                am?.canScheduleExactAlarms() == true
            } catch (e: Exception) {
                false
            }
        }

        @android.webkit.JavascriptInterface
        fun openExactAlarmSettings() {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    val intent = Intent(
                        Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM,
                        Uri.fromParts("package", appContext.packageName, null)
                    ).apply {
                        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    }
                    appContext.startActivity(intent)
                    return
                }
            } catch (e: Exception) {
            }
            openBackgroundLocationSettings()
        }

        @android.webkit.JavascriptInterface
        fun hasFullScreenIntentPermission(): Boolean {
            if (Build.VERSION.SDK_INT < 34) return true
            return try {
                val nm = appContext.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                nm?.canUseFullScreenIntent() == true
            } catch (e: Exception) {
                false
            }
        }

        @android.webkit.JavascriptInterface
        fun openFullScreenIntentSettings() {
            try {
                if (Build.VERSION.SDK_INT >= 34) {
                    val intent = Intent(
                        "android.settings.MANAGE_APP_USE_FULL_SCREEN_INTENT",
                        Uri.fromParts("package", appContext.packageName, null)
                    ).apply {
                        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    }
                    appContext.startActivity(intent)
                    return
                }
            } catch (e: Exception) {
            }
            openBackgroundLocationSettings()
        }

        @android.webkit.JavascriptInterface
        fun openBatteryOptimizationSettings() {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    val intent = Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS).apply {
                        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    }
                    appContext.startActivity(intent)
                    return
                }
            } catch (e: Exception) {
            }
            openBackgroundLocationSettings()
        }

        @android.webkit.JavascriptInterface
        fun getInstallerPackageName(): String {
            return try {
                val pm = appContext.packageManager
                val pkg = appContext.packageName
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    val info = pm.getInstallSourceInfo(pkg)
                    val installing = info.installingPackageName?.trim() ?: ""
                    val initiating = info.initiatingPackageName?.trim() ?: ""
                    val originating = info.originatingPackageName?.trim() ?: ""
                    when {
                        installing == "com.farsitel.bazaar" || installing == "ir.mservices.market" -> installing
                        initiating == "com.farsitel.bazaar" || initiating == "ir.mservices.market" -> initiating
                        originating == "com.farsitel.bazaar" || originating == "ir.mservices.market" -> originating
                        installing.isNotEmpty() -> installing
                        initiating.isNotEmpty() -> initiating
                        else -> originating
                    }
                } else {
                    @Suppress("DEPRECATION")
                    (pm.getInstallerPackageName(pkg) ?: "").trim()
                }
            } catch (e: Exception) {
                ""
            }
        }
    }
}
`;

// 10. Patch plugin AndroidManifest.xml to register YaadAlarmPopupActivity, YaadGeofenceService, LocalNotificationRestoreReceiver, and required permissions
const manifestPath = path.join(pluginRoot, 'android/src/main/AndroidManifest.xml');
if (fs.existsSync(manifestPath)) {
  let manifestContent = fs.readFileSync(manifestPath, 'utf8');
  if (!manifestContent.includes('YaadAlarmPopupActivity')) {
    manifestContent = manifestContent.replace(
      '<application>',
      `<application>
        <activity
            android:name="com.capacitorjs.plugins.localnotifications.YaadAlarmPopupActivity"
            android:theme="@android:style/Theme.Translucent.NoTitleBar"
            android:exported="false"
            android:launchMode="singleTop"
            android:taskAffinity=""
            android:excludeFromRecents="true"
            android:showOnLockScreen="true"
            android:showWhenLocked="true"
            android:turnScreenOn="true"
            android:configChanges="orientation|screenSize|keyboardHidden|uiMode" />`
    );
  } else if (!manifestContent.includes('android:showWhenLocked="true"')) {
    manifestContent = manifestContent.replace(
      'android:showOnLockScreen="true"',
      'android:showOnLockScreen="true"\n            android:showWhenLocked="true"'
    );
  }
  if (!manifestContent.includes('YaadGeofenceService')) {
    manifestContent = manifestContent.replace(
      '<application>',
      `<application>
        <service
            android:name="com.capacitorjs.plugins.localnotifications.YaadGeofenceService"
            android:enabled="true"
            android:exported="false"
            android:stopWithTask="false"
            android:foregroundServiceType="location" />`
    );
  } else if (!manifestContent.includes('android:stopWithTask="false"')) {
    manifestContent = manifestContent.replace(
      'android:name="com.capacitorjs.plugins.localnotifications.YaadGeofenceService"',
      'android:name="com.capacitorjs.plugins.localnotifications.YaadGeofenceService"\n            android:stopWithTask="false"'
    );
  }
  if (!manifestContent.includes('com.capacitorjs.plugins.localnotifications.RESTART_GEOFENCE_SERVICE')) {
    manifestContent = manifestContent.replace(
      '<action android:name="android.intent.action.BOOT_COMPLETED" />',
      `<action android:name="android.intent.action.BOOT_COMPLETED" />
                <action android:name="android.intent.action.MY_PACKAGE_REPLACED" />
                <action android:name="android.intent.action.TIMEZONE_CHANGED" />
                <action android:name="android.intent.action.TIME_SET" />
                <action android:name="com.capacitorjs.plugins.localnotifications.RESTART_GEOFENCE_SERVICE" />
                <action android:name="com.capacitorjs.plugins.localnotifications.ALARM_CLOCK_LAUNCH_POPUP" />`
    );
  } else if (!manifestContent.includes('com.capacitorjs.plugins.localnotifications.ALARM_CLOCK_LAUNCH_POPUP')) {
    manifestContent = manifestContent.replace(
      '<action android:name="com.capacitorjs.plugins.localnotifications.RESTART_GEOFENCE_SERVICE" />',
      `<action android:name="com.capacitorjs.plugins.localnotifications.RESTART_GEOFENCE_SERVICE" />
                <action android:name="com.capacitorjs.plugins.localnotifications.ALARM_CLOCK_LAUNCH_POPUP" />`
    );
  }
  if (!manifestContent.includes('android.permission.USE_FULL_SCREEN_INTENT')) {
    manifestContent = manifestContent.replace(
      '</manifest>',
      `    <uses-permission android:name="android.permission.USE_FULL_SCREEN_INTENT"/>\n</manifest>`
    );
  }
  if (!manifestContent.includes('android.permission.WAKE_LOCK')) {
    manifestContent = manifestContent.replace(
      '</manifest>',
      `    <uses-permission android:name="android.permission.WAKE_LOCK"/>\n</manifest>`
    );
  }
  if (!manifestContent.includes('android.permission.FOREGROUND_SERVICE')) {
    manifestContent = manifestContent.replace(
      '</manifest>',
      `    <uses-permission android:name="android.permission.FOREGROUND_SERVICE"/>\n    <uses-permission android:name="android.permission.FOREGROUND_SERVICE_LOCATION"/>\n    <uses-permission android:name="android.permission.ACCESS_BACKGROUND_LOCATION"/>\n</manifest>`
    );
  }
  const disallowedPluginPerms = [
    'android.permission.SYSTEM_ALERT_WINDOW',
    'android.permission.READ_PHONE_STATE',
    'android.permission.DISABLE_KEYGUARD',
    'android.permission.MANAGE_EXTERNAL_STORAGE',
    'android.permission.READ_MEDIA_IMAGES',
    'android.permission.READ_EXTERNAL_STORAGE',
    'android.permission.WRITE_EXTERNAL_STORAGE',
    'android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS',
  ];
  for (const perm of disallowedPluginPerms) {
    manifestContent = manifestContent.replace(
      new RegExp(`\\s*<uses-permission[^>]*android:name="${perm.replace(/\./g, '\\.')}"[^>]*\\/?>`, 'g'),
      ''
    );
  }
  manifestContent = manifestContent.replace(
    /\s*<uses-permission[^>]*android:name="android\.permission\.SCHEDULE_EXACT_ALARM"[^>]*\/?>/g,
    ''
  );
  manifestContent = manifestContent.replace(
    '</manifest>',
    '    <uses-permission android:name="android.permission.SCHEDULE_EXACT_ALARM" android:maxSdkVersion="32"/>\n</manifest>'
  );
  if (!manifestContent.includes('android.permission.USE_EXACT_ALARM')) {
    manifestContent = manifestContent.replace(
      '</manifest>',
      '    <uses-permission android:name="android.permission.USE_EXACT_ALARM"/>\n</manifest>'
    );
  }
  fs.writeFileSync(manifestPath, manifestContent, 'utf8');
}

fs.writeFileSync(path.join(pluginDir, 'NotificationAction.kt'), notificationActionContent, 'utf8');
fs.writeFileSync(notificationStoragePath, notificationStorageContent, 'utf8');
fs.writeFileSync(managerPath, managerContent, 'utf8');
fs.writeFileSync(publisherPath, publisherContent, 'utf8');
fs.writeFileSync(channelManagerPath, channelManagerContent, 'utf8');
fs.writeFileSync(path.join(pluginDir, 'NotificationDismissReceiver.kt'), dismissReceiverContent, 'utf8');
fs.writeFileSync(restoreReceiverPath, restoreReceiverContent, 'utf8');
fs.writeFileSync(pluginPath, pluginContent, 'utf8');
fs.writeFileSync(popupActivityPath, popupActivityContent, 'utf8');
fs.writeFileSync(geofenceServicePath, geofenceServiceContent, 'utf8');

// 11. Automated Kotlin Syntax, String Literal & Balanced Delimiter Validator
// Ensures any generated/patched Kotlin file is 100% free of unescaped quotes or mismatched braces before GitHub Actions runs
function validateKotlinFiles(dir) {
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.kt'));
  for (const file of files) {
    const fullPath = path.join(dir, file);
    const src = fs.readFileSync(fullPath, 'utf8');
    let inString = false;
    let inTripleString = false;
    let inLineComment = false;
    let inBlockComment = false;
    let braceDepth = 0;
    let parenDepth = 0;
    let lineNum = 1;

    for (let i = 0; i < src.length; i++) {
      const ch = src[i];
      const next = src[i + 1] || '';
      const next2 = src[i + 2] || '';

      if (ch === '\n') {
        if (inString && !inTripleString) {
          throw new Error(`[KotlinValidator] Unclosed string literal in ${file} at line ${lineNum}`);
        }
        inLineComment = false;
        lineNum++;
        continue;
      }
      if (inLineComment) continue;

      if (inBlockComment) {
        if (ch === '*' && next === '/') {
          inBlockComment = false;
          i++;
        }
        continue;
      }

      if (!inString && !inTripleString) {
        if (ch === '/' && next === '/') {
          inLineComment = true;
          i++;
          continue;
        }
        if (ch === '/' && next === '*') {
          inBlockComment = true;
          i++;
          continue;
        }
        if (ch === '"' && next === '"' && next2 === '"') {
          inTripleString = true;
          i += 2;
          continue;
        }
        if (ch === '"') {
          inString = true;
          continue;
        }
        if (ch === "'") {
          // Skip char literal
          i++;
          if (src[i] === '\\') i++;
          if (src[i + 1] === "'") i++;
          continue;
        }
        if (ch === '{') braceDepth++;
        else if (ch === '}') {
          braceDepth--;
          if (braceDepth < 0) {
            throw new Error(`[KotlinValidator] Unexpected closing brace '}' in ${file} at line ${lineNum}`);
          }
        } else if (ch === '(') parenDepth++;
        else if (ch === ')') {
          parenDepth--;
          if (parenDepth < 0) {
            throw new Error(`[KotlinValidator] Unexpected closing paren ')' in ${file} at line ${lineNum}`);
          }
        }
      } else if (inTripleString) {
        if (ch === '"' && next === '"' && next2 === '"') {
          inTripleString = false;
          i += 2;
        }
      } else if (inString) {
        if (ch === '\\') {
          i++;
          continue;
        }
        if (ch === '"') {
          inString = false;
          // Check for accidental unescaped quote inside string like "foo "$bar" baz"
          const afterQuote = src.slice(i + 1).match(/^[ \t]*(\$[A-Za-z_])/);
          if (afterQuote) {
            throw new Error(
              `[KotlinValidator] Unescaped quote before ${afterQuote[1]} in ${file} at line ${lineNum}`
            );
          }
        }
      }
    }

    if (braceDepth !== 0) {
      throw new Error(`[KotlinValidator] Unbalanced braces (depth=${braceDepth}) in ${file}`);
    }
    if (parenDepth !== 0) {
      throw new Error(`[KotlinValidator] Unbalanced parentheses (depth=${parenDepth}) in ${file}`);
    }

    // Check property declarations for missing '=' (e.g. `private var foo: Double.NaN` instead of `= Double.NaN`)
    const lines = src.split('\n');
    const isYaadCustomClass = file === 'YaadAlarmPopupActivity.kt' || file === 'YaadGeofenceService.kt';
    for (let idx = 0; idx < lines.length; idx++) {
      const trimmed = lines[idx].trim();
      if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) continue;
      if (isYaadCustomClass && /^(?:private|protected|internal)\s+(?:var|val)\s+\w+\s*:\s*[^=]+$/.test(trimmed)) {
        const prevLine = (lines[idx - 1] || '').trim();
        const nextLine = (lines[idx + 1] || '').trim();
        if (
          !trimmed.endsWith(',') &&
          !trimmed.endsWith(')') &&
          !prevLine.endsWith('(') &&
          !prevLine.endsWith(',') &&
          !nextLine.startsWith('=') &&
          !nextLine.startsWith('get(')
        ) {
          throw new Error(
            `[KotlinValidator] Uninitialized class property or missing '=' in ${file} at line ${idx + 1}: "${trimmed}"`
          );
        }
      }
      if (/^(?:(?:private|public|protected|internal)\s+)?(?:var|val)\s+\w+\s*:\s*(?:Double|Float|Int|Long|Boolean)\.[A-Za-z0-9_]+$/.test(trimmed)) {
        throw new Error(
          `[KotlinValidator] Missing '= Type' in property declaration in ${file} at line ${idx + 1}: "${trimmed}"`
        );
      }
    }

    // Verify all commonly used Capacitor / JSON / Android classes and all unqualified PascalCase types are imported
    const importLines = lines.filter((l) => l.trim().startsWith('import ')).join('\n');
    const codeLines = lines
      .filter((l) => {
        const t = l.trim();
        return !t.startsWith('import ') && !t.startsWith('//') && !t.startsWith('*');
      })
      .join('\n');
    for (const sym of [
      'JSObject',
      'JSArray',
      'JSONObject',
      'JSONArray',
      'JSONException',
      'CapConfig',
      'Logger',
      'TimeZone',
      'SimpleDateFormat',
      'PowerManager',
      'AlarmManager',
      'PendingIntent',
      'NotificationManagerCompat',
      'Settings',
      'PixelFormat',
    ]) {
      const unqualifiedRegex = new RegExp(`(?<!\\.)\\b${sym}\\b`);
      if (unqualifiedRegex.test(codeLines) && !importLines.includes(sym)) {
        throw new Error(`[KotlinValidator] Missing import for '${sym}' in ${file}`);
      }
    }
  }

  // Full cross-file check for any unimported PascalCase class references
  const packageClasses = new Set([
    'R',
    'BuildConfig',
  ]);
  for (const file of files) {
    const txt = fs.readFileSync(path.join(dir, file), 'utf8');
    for (const m of txt.matchAll(/\b(?:class|object|interface|enum\s+class)\s+([A-Z][A-Za-z0-9_]*)/g)) {
      packageClasses.add(m[1]);
    }
  }
  const kotlinJavaBuiltins = new Set([
    'Any', 'Unit', 'Boolean', 'Byte', 'Short', 'Int', 'Long', 'Float', 'Double', 'Char', 'String', 'CharSequence',
    'Array', 'IntArray', 'LongArray', 'FloatArray', 'DoubleArray', 'BooleanArray', 'ByteArray', 'ShortArray', 'CharArray',
    'List', 'MutableList', 'ArrayList', 'Map', 'MutableMap', 'HashMap', 'LinkedHashMap', 'Set', 'MutableSet', 'HashSet', 'LinkedHashSet',
    'Pair', 'Triple', 'Regex', 'Exception', 'RuntimeException', 'IllegalArgumentException', 'IllegalStateException',
    'SecurityException', 'InterruptedException', 'NumberFormatException', 'ClassCastException', 'NullPointerException',
    'IndexOutOfBoundsException', 'UnsupportedOperationException', 'Throwable', 'Error', 'Number', 'Comparable',
    'Iterable', 'Iterator', 'Collection', 'System', 'Math', 'Thread', 'Runnable', 'StringBuilder', 'Object', 'Class',
    'Integer', 'Volatile', 'Synchronized', 'Suppress', 'Deprecated', 'JvmStatic', 'JvmOverloads', 'Override', 'Throws', 'RegexOption',
  ]);
  for (const file of files) {
    const txt = fs.readFileSync(path.join(dir, file), 'utf8');
    const imports = new Set();
    for (const m of txt.matchAll(/^import\s+[\w.]+\.([A-Z][A-Za-z0-9_]*)/gm)) {
      imports.add(m[1]);
    }
    const localTypes = new Set();
    for (const m of txt.matchAll(/\b(?:class|object|interface|enum\s+class)\s+([A-Z][A-Za-z0-9_]*)/g)) {
      localTypes.add(m[1]);
    }
    // Strip comments and string literals using a state machine so "://" inside strings is never treated as a comment
    let out = '';
    let sInStr = false;
    let sInTriple = false;
    let sInLine = false;
    let sInBlock = false;
    for (let i = 0; i < txt.length; i++) {
      const c = txt[i];
      const n1 = txt[i + 1] || '';
      const n2 = txt[i + 2] || '';
      if (c === '\n') {
        sInLine = false;
        out += '\n';
        continue;
      }
      if (sInLine) continue;
      if (sInBlock) {
        if (c === '*' && n1 === '/') {
          sInBlock = false;
          i++;
        }
        continue;
      }
      if (!sInStr && !sInTriple) {
        if (c === '/' && n1 === '/') {
          sInLine = true;
          i++;
          continue;
        }
        if (c === '/' && n1 === '*') {
          sInBlock = true;
          i++;
          continue;
        }
        if (c === '"' && n1 === '"' && n2 === '"') {
          sInTriple = true;
          i += 2;
          out += '""';
          continue;
        }
        if (c === '"') {
          sInStr = true;
          out += '""';
          continue;
        }
        if (c === "'") {
          i++;
          if (txt[i] === '\\') i++;
          if (txt[i + 1] === "'") i++;
          out += "''";
          continue;
        }
        out += c;
      } else if (sInTriple) {
        if (c === '"' && n1 === '"' && n2 === '"') {
          sInTriple = false;
          i += 2;
        }
      } else if (sInStr) {
        if (c === '\\') {
          i++;
          continue;
        }
        if (c === '"') {
          sInStr = false;
        }
      }
    }
    for (const m of out.matchAll(/(?<![.\w])([A-Z][a-z][A-Za-z0-9_]*)\b/g)) {
      const id = m[1];
      if (!imports.has(id) && !packageClasses.has(id) && !localTypes.has(id) && !kotlinJavaBuiltins.has(id)) {
        throw new Error(`[KotlinValidator] Unresolved/unimported class reference '${id}' in ${file}`);
      }
    }

    // Also verify balanced braces/parens/brackets and that all standalone lowercase identifiers are declared
    let braceDepth = 0;
    let parenDepth = 0;
    let bracketDepth = 0;
    for (let i = 0; i < out.length; i++) {
      const ch = out[i];
      if (ch === '{') braceDepth++;
      else if (ch === '}') braceDepth--;
      else if (ch === '(') parenDepth++;
      else if (ch === ')') parenDepth--;
      else if (ch === '[') bracketDepth++;
      else if (ch === ']') bracketDepth--;
      if (braceDepth < 0 || parenDepth < 0 || bracketDepth < 0) {
        throw new Error(`[KotlinValidator] Unbalanced delimiter in ${file}`);
      }
    }
    if (braceDepth !== 0 || parenDepth !== 0 || bracketDepth !== 0) {
      throw new Error(
        `[KotlinValidator] Unclosed delimiter in ${file} (braces=${braceDepth}, parens=${parenDepth}, brackets=${bracketDepth})`
      );
    }

    const declaredLower = new Set([
      'package', 'import', 'class', 'interface', 'object', 'fun', 'val', 'var', 'if', 'else', 'when',
      'for', 'while', 'do', 'try', 'catch', 'finally', 'return', 'break', 'continue', 'throw', 'this',
      'super', 'true', 'false', 'null', 'in', 'is', 'as', 'by', 'get', 'set', 'init', 'constructor',
      'companion', 'private', 'protected', 'public', 'internal', 'open', 'override', 'abstract', 'final',
      'enum', 'data', 'sealed', 'inner', 'inline', 'noinline', 'crossinline', 'reified', 'vararg',
      'lateinit', 'const', 'suspend', 'tailrec', 'operator', 'infix', 'external', 'annotation', 'out',
      'where', 'typeof', 'it', 'field', 'value', 'and', 'or', 'xor', 'shl', 'shr', 'ushr', 'inv',
      'until', 'downTo', 'step', 'to', 'listOf', 'mutableListOf', 'arrayListOf', 'mapOf', 'mutableMapOf',
      'hashMapOf', 'linkedMapOf', 'setOf', 'mutableSetOf', 'hashSetOf', 'linkedSetOf', 'emptyList',
      'emptyMap', 'emptySet', 'arrayOf', 'intArrayOf', 'longArrayOf', 'floatArrayOf', 'doubleArrayOf',
      'booleanArrayOf', 'byteArrayOf', 'shortArrayOf', 'charArrayOf', 'arrayOfNulls', 'synchronized',
      'run', 'let', 'apply', 'also', 'with', 'takeIf', 'takeUnless', 'repeat', 'require', 'check',
      'error', 'print', 'println', 'maxOf', 'minOf', 'coerceIn', 'coerceAtLeast', 'coerceAtMost',
      // Android Activity / Service / View / Context / NotificationChannel inherited or apply-receiver members
      'window', 'intent', 'resources', 'packageName', 'packageManager', 'applicationInfo',
      'applicationContext', 'contentResolver', 'mainLooper', 'isFinishing', 'isDestroyed',
      'setContentView', 'finish', 'overridePendingTransition', 'getSystemService', 'startActivity',
      'sendBroadcast', 'registerReceiver', 'unregisterReceiver', 'runOnUiThread', 'getSharedPreferences',
      'startService', 'stopService', 'startForeground', 'stopForeground', 'onCreate', 'onStart',
      'onResume', 'onPause', 'onStop', 'onDestroy', 'onNewIntent', 'onBind', 'onStartCommand',
      'onReceive', 'onDraw', 'onMeasure', 'onSizeChanged', 'setShowWhenLocked', 'setTurnScreenOn',
      'setFinishOnTouchOutside', 'invalidate', 'postInvalidate', 'requestLayout', 'width', 'height',
      'paddingLeft', 'paddingTop', 'paddingRight', 'paddingBottom', 'clipChildren', 'clipToPadding',
      'alpha', 'elevation', 'visibility', 'layoutParams', 'layoutDirection', 'orientation', 'gravity',
      'background', 'text', 'textSize', 'textColor', 'typeface', 'maxLines', 'ellipsize', 'scaleType',
      'color', 'style', 'strokeWidth', 'strokeCap', 'strokeJoin', 'textAlign', 'isAntiAlias',
      'isDaemon', 'name', 'flags', 'action', 'categories', 'data', 'extras', 'bridge', 'activity',
      'context', 'plugin', 'call', 'description', 'enableVibration', 'vibrationPattern',
      'lockscreenVisibility', 'setSound', 'enableLights', 'lightColor', 'setShowBadge',
      'duration', 'repeatCount', 'repeatMode', 'interpolator', 'addUpdateListener', 'start',
      'put', 'putExtra', 'addFlags', 'addCategory', 'setAction', 'setPackage', 'setData',
      'requestWindowFeature', 'setIntent', 'mainExecutor', 'setClassName', 'stopSelf',
      'addAction', 'setContentIntent',
      // Standard math/kotlin top-level imports
      'sin', 'cos', 'tan', 'atan2', 'sqrt', 'exp', 'ln', 'abs', 'roundToInt', 'roundToLong',
    ]);
    for (const m of out.matchAll(/\b(?:val|var|fun)\s+([a-zA-Z_][a-zA-Z0-9_]*)/g)) {
      declaredLower.add(m[1]);
    }
    for (const m of out.matchAll(/\b(?:val|var)\s*\(\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*,\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\)/g)) {
      declaredLower.add(m[1]);
      declaredLower.add(m[2]);
    }
    for (const m of out.matchAll(/\b([a-zA-Z_][a-zA-Z0-9_]*)\s*:\s*(?:[A-Za-z_][\w.<>?*]*|\([^)]*\)\s*->)/g)) {
      declaredLower.add(m[1]);
    }
    for (const m of out.matchAll(/for\s*\(\s*\(?([a-zA-Z_][a-zA-Z0-9_]*)(?:\s*,\s*([a-zA-Z_][a-zA-Z0-9_]*))?\)?\s+in\b/g)) {
      declaredLower.add(m[1]);
      if (m[2]) declaredLower.add(m[2]);
    }
    for (const m of out.matchAll(/\{\s*\(?([a-zA-Z_][a-zA-Z0-9_]*)(?:\s*,\s*([a-zA-Z_][a-zA-Z0-9_]*))?\)?\s*->/g)) {
      declaredLower.add(m[1]);
      if (m[2]) declaredLower.add(m[2]);
    }
    for (const otherFile of files) {
      const otherTxt = fs.readFileSync(path.join(dir, otherFile), 'utf8');
      for (const m of otherTxt.matchAll(/\bconst\s+val\s+([a-zA-Z_][a-zA-Z0-9_]*)/g)) {
        declaredLower.add(m[1]);
      }
    }
    if (file === 'YaadAlarmPopupActivity.kt' || file === 'YaadGeofenceService.kt') {
      const preSanitized = txt.replace(/\$\{[^{}]*\}/g, '0');
      let cleanCode = '';
      let inStr = false;
      let inLineComment = false;
      let inBlockComment = false;
      for (let i = 0; i < preSanitized.length; i++) {
        const c = preSanitized[i];
        const n1 = preSanitized[i + 1] || '';
        if (c === '\n') {
          inLineComment = false;
          cleanCode += '\n';
          continue;
        }
        if (inLineComment) continue;
        if (inBlockComment) {
          if (c === '*' && n1 === '/') {
            inBlockComment = false;
            i++;
          }
          continue;
        }
        if (!inStr) {
          if (c === '/' && n1 === '/') {
            inLineComment = true;
            i++;
            continue;
          }
          if (c === '/' && n1 === '*') {
            inBlockComment = true;
            i++;
            continue;
          }
          if (c === '"') {
            inStr = true;
            cleanCode += '""';
            continue;
          }
          if (c === "'") {
            i++;
            if (preSanitized[i] === '\\') i++;
            if (preSanitized[i + 1] === "'") i++;
            cleanCode += "''";
            continue;
          }
          cleanCode += c;
        } else {
          if (c === '\\') {
            i++;
            continue;
          }
          if (c === '"') {
            inStr = false;
          }
        }
      }
      // Collapse multiline dot chains (e.g. "foo\n  .bar()") so ".bar" is recognized as a member access
      const normalizedOut = cleanCode.replace(/(\??\.)\s+/g, '$1').replace(/\s+(\??\.)/g, '$1');
      const outLines = normalizedOut.split('\n');
      for (let lineIdx = 0; lineIdx < outLines.length; lineIdx++) {
        const lineStr = outLines[lineIdx];
        if (/^\s*(?:package|import)\b/.test(lineStr)) continue;
        for (const m of lineStr.matchAll(/(?<![.\w@])([a-z][A-Za-z0-9_]*)\b(?!\s*=[^=])/g)) {
          const id = m[1];
          const afterIdx = m.index + id.length;
          const rest = lineStr.slice(afterIdx);
          const beforeChar = m.index > 0 ? lineStr[m.index - 1] : '';
          if (/[0-9]/.test(beforeChar)) continue;
          if (['android', 'androidx', 'kotlin', 'java', 'javax', 'org', 'com', 'dalvik'].includes(id) && rest.startsWith('.')) {
            continue;
          }
          if (!declaredLower.has(id)) {
            throw new Error(`[KotlinValidator] Undeclared identifier '${id}' in ${file} (around normalized line ${lineIdx + 1})`);
          }
        }
      }
    }

    // Verify companion objects do not call instance-only methods directly, and cross-class Class.method() calls exist on companion objects
    const fileLines = txt.split('\n');
    let clsDepth = 0;
    let compStart = -1;
    let compEnd = -1;
    let compDepth = -1;
    const instFuns = new Set();
    const compFuns = new Set();
    for (let li = 0; li < fileLines.length; li++) {
      const stripped = fileLines[li].replace(/"([^"\\]|\\.)*"/g, '""').replace(/\/\/.*$/, '').trim();
      if (compStart === -1 && /\bcompanion\s+object\b/.test(stripped)) {
        compStart = li;
        compDepth = clsDepth;
      }
      const o = (stripped.match(/\{/g) || []).length;
      const c = (stripped.match(/\}/g) || []).length;
      if (compStart === -1 && clsDepth === 1) {
        const mf = stripped.match(/^(?:override\s+|private\s+|internal\s+|public\s+|protected\s+|suspend\s+)*fun\s+([A-Za-z0-9_]+)\s*\(/);
        if (mf) instFuns.add(mf[1]);
      }
      if (compStart !== -1 && compEnd === -1 && clsDepth === compDepth + 1) {
        const mf = stripped.match(/^(?:private\s+|internal\s+|public\s+|protected\s+|suspend\s+|@JvmStatic\s+)*fun\s+([A-Za-z0-9_]+)\s*\(/);
        if (mf) compFuns.add(mf[1]);
      }
      clsDepth += o - c;
      if (compStart !== -1 && compEnd === -1 && clsDepth <= compDepth) {
        compEnd = li;
      }
    }
    if (compStart !== -1) {
      const endBound = compEnd === -1 ? fileLines.length - 1 : compEnd;
      for (let li = compStart; li <= endBound; li++) {
        const cleaned = fileLines[li].replace(/"([^"\\]|\\.)*"/g, '""').replace(/\/\/.*$/, '');
        for (const fn of instFuns) {
          if (compFuns.has(fn)) continue;
          const callRe = new RegExp(`(?<![.\\w])${fn}\\s*\\(`);
          if (callRe.test(cleaned)) {
            throw new Error(
              `[KotlinValidator] Companion object in ${file} line ${li + 1} calls instance-only fun '${fn}()'`
            );
          }
        }
      }
    }
  }

  // Verify cross-file ClassName.method() calls target declared companion/object functions
  const classStaticMembers = {};
  for (const file of files) {
    const txt = fs.readFileSync(path.join(dir, file), 'utf8');
    const fLines = txt.split('\n');
    let clsName = null;
    let isObj = false;
    let inComp = false;
    let d = 0;
    let cd = -1;
    for (let li = 0; li < fLines.length; li++) {
      const t = fLines[li].replace(/"([^"\\]|\\.)*"/g, '""').replace(/\/\/.*$/, '').trim();
      const cm = t.match(/^(?:open\s+|abstract\s+|data\s+)?(class|object)\s+([A-Z][A-Za-z0-9_]*)/);
      if (cm && d === 0) {
        clsName = cm[2];
        isObj = cm[1] === 'object';
        classStaticMembers[clsName] = classStaticMembers[clsName] || new Set();
      }
      if (/\bcompanion\s+object\b/.test(t)) {
        inComp = true;
        cd = d;
      }
      const o = (t.match(/\{/g) || []).length;
      const c = (t.match(/\}/g) || []).length;
      if (clsName) {
        const fm = t.match(/^(?:@[\w.]+\s+)*(?:override\s+|private\s+|internal\s+|public\s+|protected\s+|suspend\s+|@JvmStatic\s+)*fun\s+([A-Za-z0-9_]+)\s*\(/);
        if (fm && ((isObj && d === 1) || (!isObj && inComp && d === cd + 1))) {
          classStaticMembers[clsName].add(fm[1]);
        }
      }
      d += o - c;
      if (inComp && d <= cd) inComp = false;
    }
  }
  for (const file of files) {
    const txt = fs.readFileSync(path.join(dir, file), 'utf8');
    const fLines = txt.split('\n');
    for (let li = 0; li < fLines.length; li++) {
      const cleaned = fLines[li].replace(/"([^"\\]|\\.)*"/g, '""').replace(/\/\/.*$/, '');
      for (const [cls, members] of Object.entries(classStaticMembers)) {
        const re = new RegExp(`\\b${cls}\\.([a-z][A-Za-z0-9_]*)\\s*\\(`, 'g');
        let m;
        while ((m = re.exec(cleaned)) !== null) {
          if (!members.has(m[1])) {
            throw new Error(
              `[KotlinValidator] Missing companion/object method '${cls}.${m[1]}()' referenced in ${file}:${li + 1}`
            );
          }
        }
      }
    }
  }
}

validateKotlinFiles(pluginDir);

if (!geofenceServiceContent.includes('const val USE_ZONE_DETECTOR = true') || !geofenceServiceContent.includes('fun zoneDetectorStep(')) {
  throw new Error('[patch-capacitor-notifications] Zone detector verification marker missing in YaadGeofenceService.kt');
}

console.log(
  `[patch-capacitor-notifications] Successfully patched and verified @capacitor/local-notifications@${pluginVersion} (with YaadAlarmPopupActivity, YaadGeofenceService & Kotlin syntax check).`
);

