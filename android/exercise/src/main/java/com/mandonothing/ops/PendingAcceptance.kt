package com.mandonothing.ops

import android.content.Context
import java.security.MessageDigest
import org.json.JSONObject

/** One pending exercise command. Retry the same binding, reference, key and reviewed version. */
internal class PendingAcceptance(context: Context) {
    private val store = context.getSharedPreferences("exercise-outbox", Context.MODE_PRIVATE)
    private val token = java.io.File(context.filesDir, "exercise-token").readText().trim()
    private val binding = MessageDigest.getInstance("SHA-256").digest(token.toByteArray())
        .joinToString("") { "%02x".format(it) }

    fun pending() = store.contains("command")

    fun enqueue(ref: JSONObject, version: Int) {
        require(!pending() && version > 0)
        val record = JSONObject().put("binding", binding).put("ref", ref).put("version", version)
            .put("key", "px-" + ref.getString("id") + "-" + version)
        check(store.edit().putString("command", record.toString()).commit())
    }

    suspend fun submit(client: OperatorClient): JSONObject {
        val item = JSONObject(checkNotNull(store.getString("command", null)))
        check(item.getString("binding") == binding)
        val ref = item.getJSONObject("ref")
        val version = item.getInt("version")
        if (!store.getBoolean("received", false)) {
            val receipt = client.markReceived("hk-exercise", ref.getString("id"), version)
            check(receipt.getString("task_id") == ref.getString("id") && receipt.getInt("version") == version)
            check(store.edit().putBoolean("received", true).commit())
        }
        val result = client.action("hk-exercise", "acknowledge", ref, version, item.getString("key"), JSONObject())
        check(result.getInt("version") == version + 1 && result.getString("status") == "acknowledged")
        check(store.edit().remove("command").remove("received").commit())
        return result
    }
}
