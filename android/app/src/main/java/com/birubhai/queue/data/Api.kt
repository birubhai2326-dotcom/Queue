package com.birubhai.queue.data

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.util.concurrent.TimeUnit

class ApiException(val status: Int, message: String) : Exception(message)

class Api(private val baseUrl: String, private val token: () -> String?, private val onSignedOut: () -> Unit) {
    val json = Json { ignoreUnknownKeys = true }
    private val client = OkHttpClient.Builder().callTimeout(30, TimeUnit.SECONDS).build()

    suspend fun call(method: String, path: String, body: JsonObject? = null): String = withContext(Dispatchers.IO) {
        val session = token()
        val requestBody = when {
            method == "GET" -> null
            else -> (body?.toString() ?: "{}").toRequestBody("application/json".toMediaType())
        }
        val request = Request.Builder().url("$baseUrl/api$path").method(method, requestBody)
            .apply { if (session != null) header("Authorization", "Bearer $session") }
            .build()
        try {
            client.newCall(request).execute().use { response ->
                val text = response.body?.string().orEmpty()
                if (!response.isSuccessful) {
                    if (response.code == 401 && session != null) onSignedOut()
                    val message = runCatching { json.parseToJsonElement(text).jsonObject["error"]?.jsonPrimitive?.content }.getOrNull()
                    throw ApiException(response.code, message ?: "Something went wrong. Try again")
                }
                text
            }
        } catch (e: IOException) {
            throw ApiException(0, "No connection. Check your internet and try again")
        }
    }

    suspend inline fun <reified T> get(path: String): T = json.decodeFromString(call("GET", path))
}
