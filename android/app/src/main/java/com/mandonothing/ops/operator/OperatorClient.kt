package com.mandonothing.ops

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URI
import java.net.URLEncoder
import java.nio.charset.StandardCharsets

internal open class OperatorClient(address: String, private val accessCode: String, allowLocalHttp: Boolean) {
    private val base = URI(address.trim()).also { uri ->
        val local = uri.host in setOf("localhost", "127.0.0.1", "10.0.2.2")
        require(uri.host != null && uri.userInfo == null && uri.rawQuery == null && uri.rawFragment == null)
        require(uri.scheme == "https" || (allowLocalHttp && local && uri.scheme == "http"))
    }.toString().trimEnd('/')

    val origin: String get() = base
    suspend fun inbox(eventId: String) = request(fieldPath(eventId, "inbox"))
    suspend fun markReceived(eventId: String, taskId: String, expectedVersion: Int? = null) =
        request(fieldPath(eventId, "received"), JSONObject().put("task_id", taskId).apply {
            if (expectedVersion != null) put("expected_version", expectedVersion)
        })
    suspend fun action(
        eventId: String,
        actionType: String,
        ref: JSONObject,
        version: Int,
        key: String,
        parameters: JSONObject,
        proposalId: String? = null,
    ) =
        request(eventPath(eventId, "actions"), JSONObject()
            .put("action_type", actionType)
            .put("target_ref", ref)
            .put("expected_version", version)
            .put("idempotency_key", key)
            .put("parameters", parameters).apply { if (proposalId != null) put("proposal_id", proposalId) })

    protected fun segment(value: String) = URLEncoder.encode(value, StandardCharsets.UTF_8.name()).replace("+", "%20")
    protected fun eventPath(eventId: String, suffix: String) = "/api/events/${segment(eventId)}/$suffix"
    protected fun fieldPath(eventId: String, suffix: String) = "/api/field/events/${segment(eventId)}/$suffix"
    protected suspend fun request(
        path: String,
        body: JSONObject? = null,
        timeoutMs: Int = 8_000,
        idempotencyKey: String? = null,
    ): JSONObject =
        withContext(Dispatchers.IO) {
            val http = connection(path, timeoutMs)
            try {
                http.setRequestProperty("Accept", "application/json")
                if (idempotencyKey != null) http.setRequestProperty("Idempotency-Key", idempotencyKey)
                if (body != null) {
                    http.requestMethod = "POST"
                    http.doOutput = true
                    http.setRequestProperty("Content-Type", "application/json; charset=utf-8")
                    val bytes = body.toString().toByteArray(StandardCharsets.UTF_8)
                    http.setFixedLengthStreamingMode(bytes.size)
                    http.outputStream.use { it.write(bytes) }
                }
                val status = http.responseCode
                if (status !in 200..299) throw responseError(http, status)
                http.inputStream.bufferedReader(Charsets.UTF_8).use { JSONObject(it.readText()) }
            } finally {
                http.disconnect()
            }
        }

    protected fun responseError(http: HttpURLConnection, status: Int): OpsException {
        val error = http.errorStream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() }
        val failure = error?.let { runCatching { JSONObject(it) }.getOrNull() }
        val detail = failure?.optString("detail")
        val message = detail?.takeIf { it.isNotBlank() && !it.startsWith("[") }
        var unknownAgreementKey = false
        var unknownRnsIdentity = false
        if (status == 422) {
            val errors = failure?.optJSONArray("detail")
            val count = errors?.length() ?: 0
            for (i in 0 until count) {
                val field = errors?.optJSONObject(i) ?: continue
                val location = field.optJSONArray("loc") ?: continue
                if (field.optString("type") == "extra_forbidden" &&
                    location.length() == 2 && location.optString(0) == "body"
                ) {
                    when (location.optString(1)) {
                        "agreement_key" -> unknownAgreementKey = true
                        "rns_identity" -> unknownRnsIdentity = true
                    }
                }
            }
        }
        val conflictPayload = if (status == 409) failure else null
        return OpsException(
            status = status,
            message = message ?: "请求失败（HTTP $status）",
            unknownAgreementKey = unknownAgreementKey,
            unknownRnsIdentity = unknownRnsIdentity,
            conflictPayload = conflictPayload,
        )
    }

    protected fun connection(path: String, timeoutMs: Int) = (URI(base + path).toURL().openConnection() as HttpURLConnection).apply {
        connectTimeout = timeoutMs
        readTimeout = timeoutMs
        instanceFollowRedirects = false
        if (accessCode.isNotEmpty()) setRequestProperty("Authorization", "Bearer $accessCode")
    }
}

internal class OpsException(
    val status: Int,
    message: String,
    val unknownAgreementKey: Boolean = false,
    val unknownRnsIdentity: Boolean = false,
    val conflictPayload: JSONObject? = null,
) : IOException(message)
