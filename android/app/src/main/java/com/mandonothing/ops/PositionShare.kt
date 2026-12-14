package com.mandonothing.ops

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.content.pm.PackageManager
import android.location.LocationManager
import android.os.CancellationSignal
import android.os.SystemClock
import androidx.core.content.ContextCompat
import androidx.core.location.LocationCompat
import androidx.core.location.LocationManagerCompat
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.time.Instant
import java.util.UUID

internal data class PositionFix(
    val latitude: Double, val longitude: Double, val accuracy: Float,
    val observedMillis: Long, val elapsedNanos: Long, val mock: Boolean,
) {
    fun valid(nowMillis: Long, nowNanos: Long) = !mock &&
        latitude in 22.1..22.6 && longitude in 113.8..114.5 && accuracy > 0 && accuracy <= 100 &&
        observedMillis > 0 && elapsedNanos > 0 &&
        nowMillis - observedMillis in 0..30_000L && nowNanos - elapsedNanos in 0..30_000_000_000L

    fun confirmedBody(nowMillis: Long, nowNanos: Long): JSONObject {
        check(valid(nowMillis, nowNanos))
        return JSONObject().put("latitude", latitude).put("longitude", longitude)
            .put("accuracyMeters", accuracy.toDouble()).put("observedAt", Instant.ofEpochMilli(observedMillis).toString())
            .put("requestId", UUID.randomUUID().toString()).put("confirmed", true)
    }

    fun verify(reply: JSONObject, now: Instant) {
        val expiry = Instant.parse(reply.getString("staleAt"))
        check(reply.getString("status") == "confirmed" && expiry.isAfter(now) &&
            expiry == Instant.ofEpochMilli(observedMillis).plusSeconds(120))
    }
}

/** One foreground attempt, tied to a single signed-in activity and event. Never queued. */
internal class PositionShare(
    private val activity: Activity,
    private val scope: CoroutineScope,
    private val status: (String) -> Unit,
) {
    private var generation = 0
    private var signal: CancellationSignal? = null
    private var dialog: AlertDialog? = null
    private var job: Job? = null

    fun cancel() {
        generation++
        signal?.cancel()
        signal = null
        job?.cancel()
        job = null
        dialog?.dismiss()
        dialog = null
    }

    fun begin(client: OpsClient, event: String, title: String, current: () -> Boolean) {
        if (signal != null || dialog != null || job?.isActive == true) return
        if (!current() || !client.bound || !client.origin.startsWith("https://")) {
            status("请先使用个人设备登录并同步当前活动。")
            return
        }
        if (activity.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
            activity.requestPermissions(arrayOf(Manifest.permission.ACCESS_COARSE_LOCATION,
                Manifest.permission.ACCESS_FINE_LOCATION), PERMISSION)
            return
        }
        val ticket = ++generation
        val attempt = CancellationSignal()
        signal = attempt
        val manager = activity.getSystemService(LocationManager::class.java)
        status("正在获取一次定位，请保持任务页打开…")
        job = scope.launch {
            delay(20_000)
            if (generation == ticket && signal === attempt) {
                cancel()
                status("未取得香港范围内的近期精确定位，未分享。")
            }
        }
        for (provider in listOf(LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER)) {
            if (signal !== attempt) break
            try {
                if (manager == null || !manager.isProviderEnabled(provider)) continue
                LocationManagerCompat.getCurrentLocation(manager, provider, attempt,
                    ContextCompat.getMainExecutor(activity)) { point ->
                    if (point == null || signal !== attempt || ticket != generation || !current()) return@getCurrentLocation
                    val fix = PositionFix(point.latitude, point.longitude, point.accuracy, point.time,
                        point.elapsedRealtimeNanos, LocationCompat.isMock(point))
                    if (!fix.valid(System.currentTimeMillis(), SystemClock.elapsedRealtimeNanos())) return@getCurrentLocation
                    signal = null
                    attempt.cancel()
                    job?.cancel()
                    dialog = AlertDialog.Builder(activity).setTitle("分享当前位置")
                        .setMessage("将本次定位分享给「$title」的授权调度员。\n服务：${client.origin}\n定位精度约 ${kotlin.math.ceil(fix.accuracy).toInt()} 米，从定位时刻起有效 120 秒。不会后台跟踪。")
                        .setNegativeButton("取消", null)
                        .setPositiveButton("仅分享这一次") { _, _ ->
                            if (generation != ticket || !current()) return@setPositiveButton
                            if (!fix.valid(System.currentTimeMillis(), SystemClock.elapsedRealtimeNanos())) {
                                status("定位已过期，请重新获取。")
                                return@setPositiveButton
                            }
                            job = scope.launch {
                                status("正在核实位置回执…")
                                try {
                                    client.sharePosition(event, fix)
                                    if (generation == ticket && current()) status("已确认本次位置。有效期从定位时刻起计 120 秒。")
                                } catch (e: CancellationException) {
                                    throw e
                                } catch (_: Exception) {
                                    if (generation == ticket && current()) status("未确认位置回执，没有自动重发。")
                                }
                            }
                        }
                        .setOnDismissListener { if (generation == ticket) dialog = null }
                        .show()
                    status("")
                }
            } catch (_: IllegalArgumentException) {
                // Provider unavailable; another provider may still return a recent fix.
            } catch (_: SecurityException) {
                cancel()
                status("定位授权不可用，未分享。")
                return
            }
        }
    }

    companion object { const val PERMISSION = 4289 }
}
