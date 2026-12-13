package com.mandonothing.ops

import android.app.Activity
import android.content.Context
import android.os.Bundle
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import kotlinx.coroutines.*
import java.io.File
import com.mandonothing.ops.exercise.BuildConfig
import org.json.JSONObject
import android.widget.EditText

internal class DrillClient(token: String) : OperatorClient(
    if (BuildConfig.HANDOFF) "http://127.0.0.1:18491" else "http://127.0.0.1:18481", token, true
) {
    suspend fun messages() = request(fieldPath("hk-exercise", "messages")).getJSONArray("items")
    suspend fun reply(text: String) = request(fieldPath("hk-exercise", "messages"),
        JSONObject().put("body", text).put("nonce", java.util.UUID.randomUUID().toString()))
    suspend fun release(version: Int, person: String) = request(fieldPath("hk-exercise", "release"),
        JSONObject().put("revision", version).put("candidate", person))
}

internal fun exerciseClient(context: Context): DrillClient {
    val token = File(context.filesDir, "exercise-token").readText().trim()
    require(token.matches(Regex("[a-f0-9]{64}")))
    return DrillClient(token)
}

class ExerciseActivity : Activity() {
    private val scope = MainScope()
    override fun onDestroy() { scope.cancel(); super.onDestroy() }
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val layout = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(48,100,48,48) }
        val heading = TextView(this).apply { text = "Protocol X　/　隔离演练"; textSize = 24f }
        val status = TextView(this).apply { textSize = 19f; setPadding(0,48,0,48) }
        val accept = Button(this).apply { text = "确认接单"; isEnabled = false }
        val refresh = Button(this).apply { text = "刷新任务" }
        listOf(heading, status, accept, refresh).forEach { layout.addView(it) }
        val release = Button(this).apply { visibility = android.view.View.GONE }
        if (BuildConfig.HANDOFF) {
            heading.text = "Protocol X　/　交接演练 HK-01"
            val log = TextView(this).apply { textSize = 16f }
            val input = EditText(this).apply { hint = "回复指挥席" }
            val send = Button(this).apply { text = "发送演练消息" }
            listOf(release, log, input, send).forEach { layout.addView(it) }
            scope.launch {
                while (isActive) {
                    log.text = try {
                        val rows = exerciseClient(this@ExerciseActivity).messages()
                        (maxOf(0, rows.length()-3) until rows.length()).joinToString("\n") {
                            val row = rows.getJSONObject(it)
                            (if (row.getString("senderActor") == "desk") "指挥席  " else "我  ") + row.getString("body").take(65)
                        }
                    } catch (_: Exception) { "频道未连接" }
                    delay(2500)
                }
            }
            send.setOnClickListener {
                val text = input.text.toString().trim()
                if (text.isNotEmpty()) scope.launch {
                    send.isEnabled = false
                    try {
                        exerciseClient(this@ExerciseActivity).reply(text)
                        input.text.clear()
                    } catch (_: Exception) { status.text = "发送未确认，请检查会话" }
                    finally { send.isEnabled = true }
                }
            }
        }
        setContentView(android.widget.ScrollView(this).apply { addView(layout) })
        fun load() {
            release.visibility = android.view.View.GONE
            accept.isEnabled = false
            scope.launch {
                try {
                    val client = exerciseClient(this@ExerciseActivity)
                    val outbox = PendingAcceptance(this@ExerciseActivity)
                    val task = client.inbox("hk-exercise").getJSONArray("tasks").getJSONObject(0)
                    val ref = task.getJSONObject("ref")
                    val version = task.getInt("version")
                    status.text = task.getString("title") + "\n" + ref.getString("id") +
                        "  ·  v" + version + "\n" + task.getString("status")
                    if (BuildConfig.HANDOFF && !task.isNull("candidate")) {
                        val candidate = task.getString("candidate")
                        release.text = "已停止执行，交给 " + candidate
                        release.visibility = android.view.View.VISIBLE
                        release.setOnClickListener {
                            android.app.AlertDialog.Builder(this@ExerciseActivity)
                                .setMessage("确认已停止原任务？")
                                .setNegativeButton("取消", null)
                                .setPositiveButton("确认交接") { _, _ -> scope.launch {
                                    release.visibility = android.view.View.GONE
                                    try {
                                        client.release(version, candidate)
                                        status.text = "已交接，等待对方接单"
                                    } catch (_: Exception) { status.text = "交接未确认，请刷新" }
                                } }.show()
                        }
                    }
                    accept.text = if (outbox.pending()) "重试原接单请求" else "确认接单"
                    accept.isEnabled = outbox.pending() || task.getString("status") == "assigned"
                    accept.setOnClickListener {
                        accept.isEnabled = false
                        scope.launch {
                            try {
                                if (!outbox.pending()) outbox.enqueue(ref, version)
                                outbox.submit(client)
                            } catch (_: Exception) {
                                status.text = "原接单请求未确认。刷新后重试，版本冲突时交由指挥席核查。"
                                return@launch
                            }
                            load()
                        }
                    }
                } catch (_: Exception) { status.text = "未连接到本地演练服务，请检查测试绑定。" }
            }
        }
        refresh.setOnClickListener { load() }
        load()
    }
}
