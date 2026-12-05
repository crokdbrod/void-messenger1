package org.kordon.p2p.screencapture

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.media.projection.MediaProjectionManager
import androidx.activity.result.ActivityResult
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin

/**
 * Tauri v2 Android Plugin scaffold for system screen capture via MediaProjection.
 * Android WebView blocks navigator.mediaDevices.getDisplayMedia(); this plugin
 * requests the OS MediaProjection token and hands it off to a ForegroundService
 * + native WebRTC ScreenCapturerAndroid track.
 */
@TauriPlugin
class ScreenCapturePlugin(private val activity: Activity) : Plugin(activity) {

    @Command
    fun requestProjection(invoke: Invoke) {
        val manager =
            activity.getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
        val intent: Intent = manager.createScreenCaptureIntent()
        startActivityForResult(invoke, intent, "onProjectionResult")
    }

    @ActivityCallback
    fun onProjectionResult(invoke: Invoke, result: ActivityResult) {
        val data = result.data
        if (result.resultCode == Activity.RESULT_OK && data != null) {
            val ret = JSObject()
            ret.put("granted", true)
            ret.put("resultCode", result.resultCode)
            // Start MediaProjection ForegroundService here and bind ScreenCapturerAndroid
            invoke.resolve(ret)
        } else {
            invoke.reject("Пользователь отклонил системный захват экрана")
        }
    }
}
