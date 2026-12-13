package com.mandonothing.ops

import android.app.Activity
import android.content.Context
import android.os.Bundle
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import kotlinx.coroutines.*
import java.io.File

internal fun exerciseClient(context: Context): OperatorClient {
    val token = File(context.filesDir, "exercise-token").readText().trim()
    require(token.matches(Regex("[a-f0-9]{64}")))
    return OperatorClient("http://127.0.0.1:18481", token, true)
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
        setContentView(layout)
        fun load() {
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
