package com.mandonothing.ops

import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test

class OperatorTest {
    @Test fun acceptAndReplay() {
        runBlocking {
            val client = exerciseClient(InstrumentationRegistry.getInstrumentation().targetContext)
            if (com.mandonothing.ops.exercise.BuildConfig.HANDOFF) {
                val rows = client.messages()
                val message = rows.getJSONObject(rows.length()-1)
                assertEquals("desk", message.getString("senderActor"))
                client.reply("S21 演练回执 " + message.getString("body").takeLast(8))
            }
            val event = "hk-exercise"
            suspend fun read() = client.inbox(event).getJSONArray("tasks").getJSONObject(0)
            val task = read()
            val ref = task.getJSONObject("ref")
            val id = ref.getString("id")
            val version = task.getInt("version")
            assertEquals("assigned", task.getString("status"))
            val context = InstrumentationRegistry.getInstrumentation().targetContext
            val queue = PendingAcceptance(context)
            queue.enqueue(ref,version)
            val interrupted = OperatorClient("http://127.0.0.1:1", "", true)
            try {
                queue.submit(interrupted)
                error("Expected a disconnected transport")
            } catch (_: java.io.IOException) {
                check(PendingAcceptance(context).pending())
            }
            try {
                client.markReceived(event, id, version + 1)
                error("A stale device receipt was accepted")
            } catch (failure: OpsException) { assertEquals(409,failure.status) }
            val stored = PendingAcceptance(context).submit(client)
            check(!queue.pending())
            suspend fun accept() = client.action(event,"acknowledge",ref,version,"px-$id-$version",JSONObject())
            val receipt = stored.getString("id")
            assertEquals(receipt, accept().getString("id"))
            val after = read()
            assertEquals(id, after.getJSONObject("ref").getString("id"))
            assertEquals(version+1,after.getInt("version"))
            assertEquals("acknowledged",after.getString("status"))
        }
    }
}
