package com.aichenk.webclipboard

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import okhttp3.Call
import okhttp3.Callback
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.ResponseBody
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resumeWithException

data class Account(val server: HttpUrl, val userId: String = "", val password: String = "")
data class Group(val id: String, val name: String, val neverExpire: Boolean = false) {
    val label get() = if (neverExpire) "$name ∞" else name
}

data class GroupList(val items: List<Group>, val counts: MessageCounts, val maxGroups: Int?)
enum class AuthMode(val label: String) {
    PUBLIC("无需密码"), SINGLE("访问密码"), MULTI("多用户")
}

fun parseServer(input: String): HttpUrl? {
    val raw = input.trim()
    val url = (if ("://" in raw) raw else "https://$raw").toHttpUrlOrNull() ?: return null
    if (url.username.isNotEmpty() || url.password.isNotEmpty() || url.query != null || url.fragment != null) {
        return null
    }
    return if (url.encodedPath.endsWith('/')) url else url.newBuilder().addPathSegment("").build()
}

internal val http = OkHttpClient.Builder()
    .followRedirects(false)
    .retryOnConnectionFailure(false)
    .readTimeout(90, TimeUnit.SECONDS)
    .writeTimeout(90, TimeUnit.SECONDS)
    .build()

class ClipboardApi(val account: Account) {
    val client = http.newBuilder().addInterceptor { chain ->
        val request = chain.request()
        val builder = request.newBuilder()
        if (account.userId.isNotEmpty()) builder.header("x-user-id", account.userId)
        if (account.password.isNotEmpty()) builder.header("x-access-password", account.password)
        chain.proceed(builder.build())
    }.build()

    suspend fun authMode(): AuthMode {
        val result = request(url("auth/status"))
        return when (result.getString("mode")) {
            "single" -> if (result.getBoolean("requirePassword")) AuthMode.SINGLE else AuthMode.PUBLIC
            "multi" -> AuthMode.MULTI
            else -> throw IOException("无法识别服务器的认证模式")
        }
    }

    suspend fun connect(): List<Group> {
        if (account.password.isNotEmpty()) {
            val login = JSONObject().put("userId", account.userId).put("password", account.password)
            request(url("auth"), "POST", login.asBody(), http)
        }
        return groups().items
    }

    suspend fun groups(): GroupList {
        val data = request(url("groups"))
        return data.readGroups(maxGroups = data.getInt("maxGroups"))
    }

    suspend fun saveGroup(id: String?, name: String, neverExpire: Boolean): GroupList {
        val body = JSONObject().put("name", name.trim()).put("neverExpire", neverExpire).asBody()
        val data = if (id == null) request(url("groups"), "POST", body)
            else request(url("groups", id), "PATCH", body)
        return data.readGroups()
    }

    suspend fun deleteGroup(id: String) = request(url("groups", id), "DELETE").readGroups()

    suspend fun reorderGroups(ids: List<String>): GroupList {
        val body = JSONObject().put("groupIds", JSONArray(ids))
        return request(url("groups/order"), "PUT", body.asBody()).readGroups()
    }

    suspend fun messages(
        feed: Feed, filters: Filters, before: Message? = null, limit: Int? = null
    ): Page = withContext(Dispatchers.Default) {
        val query = url(if (feed == Feed.Favorites) "favorites" else "messages").newBuilder()
        if (feed is Feed.GroupFeed) query.addQueryParameter("groupId", feed.id)
        if (feed is Feed.Received) query.addQueryParameter("collectionId", feed.id)
        if (filters.keyword.isNotBlank()) query.addQueryParameter("keyword", filters.keyword.trim())
        if (filters.category != Category.ALL) query.addQueryParameter("category", filters.category.name.lowercase())
        if (filters.source != Source.ALL) query.addQueryParameter("source", filters.source.name.lowercase())
        if (feed == Feed.Favorites) query.addQueryParameter("paged", "true")
        if (limit != null) query.addQueryParameter("limit", limit.toString())
        if (before != null) {
            query.addQueryParameter("before", before.timestamp.toString())
            query.addQueryParameter("beforeId", before.id)
            before.resumeId?.let { query.addQueryParameter("resumeId", it) }
        }
        val result = request(query.build())
        val rows = result.getJSONArray("messages")
        val messages = List(rows.length()) {
            val message = rows.getJSONObject(it).toMessage(account.server)
            if (it == 0 && !result.isNull("nextId")) message.copy(resumeId = result.getString("nextId")) else message
        }
        val hasMore = if (feed == Feed.Favorites) result.optBoolean("hasMore") else result.getBoolean("hasMore")
        Page(messages, hasMore, result.getInt("total"), result.readCounts())
    }

    suspend fun sendText(text: String, group: Group?) {
        val json = JSONObject().put("type", "text").put("content", text).put("groupId", group?.id)
        request(url("messages"), "POST", json.asBody()).getJSONObject("message")
    }

    suspend fun upload(body: RequestBody) {
        request(url("messages/upload"), "POST", body).getJSONObject("message")
    }

    suspend fun favorite(message: Message) {
        val endpoint = url("messages", message.id, "favorite")
        if (message.favorite) request(endpoint, "DELETE")
        else request(endpoint, "POST", ByteArray(0).toRequestBody())
    }

    suspend fun delete(message: Message) {
        request(url("messages", message.id), "DELETE")
    }

    suspend fun remark(id: String, text: String) {
        request(url("messages", id, "remark"), "PATCH", JSONObject().put("remark", text.trim()).asBody())
    }

    suspend fun move(id: String, groupId: String?) {
        val body = JSONObject().put("groupId", groupId ?: JSONObject.NULL)
        request(url("messages", id, "group"), "PATCH", body.asBody())
    }

    suspend fun batch(action: BatchAction, ids: Set<String>, groupId: String? = null) {
        val value = action.name.lowercase()
        val body = JSONObject().put("action", value).put("ids", JSONArray(ids))
        if (action == BatchAction.MOVE) body.put("groupId", groupId ?: JSONObject.NULL)
        val result = json(url("messages/batch"), "POST", body.asBody())
        if (result.getString("action") != value) throw IOException("服务器未确认批量操作")
        result.getJSONArray(if (action == BatchAction.DELETE) "ids" else "messages")
    }

    suspend fun <T> download(message: Message, save: (ResponseBody) -> T): T {
        val target = when (val content = message.content) {
            is Content.Image -> content.original
            is Content.File -> url("messages", message.id, "file-download")
            is Content.Text -> error("文字消息没有附件")
        }
        val call = client.newCall(Request.Builder().url(target).build())
        // 取消时立即中断网络，但等 IO 线程关闭输入、输出流后才让调用者清理文件。
        return withContext(Dispatchers.IO) {
            suspendCancellableCoroutine { continuation ->
                continuation.invokeOnCancellation { call.cancel() }
                continuation.resumeWith(runCatching { call.execute().readBody(save) })
            }
        }
    }

    internal fun url(path: String, vararg segments: String): HttpUrl {
        val builder = account.server.newBuilder().addPathSegments("api/$path")
        for (segment in segments) builder.addPathSegment(segment)
        return builder.build()
    }

    internal suspend fun request(
        target: HttpUrl, method: String = "GET", body: RequestBody? = null, transport: OkHttpClient = client
    ): JSONObject {
        val result = json(target, method, body, transport)
        if (method != "GET" && !result.getBoolean("success")) {
            throw IOException(result.optString("error", "服务器未确认操作成功"))
        }
        return result
    }

    internal suspend fun json(
        target: HttpUrl, method: String, body: RequestBody?, transport: OkHttpClient = client
    ): JSONObject {
        val request = Request.Builder().url(target).method(method, body).build()
        return transport.newCall(request).readJson()
    }
}

internal fun JSONObject.asBody() = toString().toRequestBody("application/json; charset=utf-8".toMediaType())

// 只有 GET /groups 返回上限，写入分组时只返回更新后的列表和计数。
private fun JSONObject.readGroups(maxGroups: Int? = null): GroupList {
    val groups = getJSONArray("groups")
    val items = List(groups.length()) { index ->
        val group = groups.getJSONObject(index)
        Group(group.getString("id"), group.getString("name"), group.getBoolean("neverExpire"))
    }
    return GroupList(items, readCounts(), maxGroups)
}

private fun JSONObject.readCounts(): MessageCounts {
    val counts = getJSONObject("counts")
    val groups = counts.getJSONObject("groups")
    return MessageCounts(counts.getInt("messages"), counts.getInt("favorites"),
        groups.keys().asSequence().associateWith { groups.getInt(it) })
}

private suspend fun Call.readJson(): JSONObject = suspendCancellableCoroutine { continuation ->
    continuation.invokeOnCancellation { cancel() }
    enqueue(object : Callback {
        override fun onFailure(call: Call, e: IOException) = continuation.resumeWithException(e)

        override fun onResponse(call: Call, response: Response) {
            continuation.resumeWith(runCatching { response.readBody { JSONObject(it.string()) } })
        }
    })
}

private fun <T> Response.readBody(consume: (ResponseBody) -> T): T = use {
    val content = checkNotNull(body)
    if (!isSuccessful) {
        val text = content.string()
        val reason = when {
            isRedirect -> "请填写重定向后的服务器地址"
            text.trimStart().startsWith("{") -> JSONObject(text).optString("error")
            code == 413 -> "内容超过服务器或代理的大小限制"
            else -> ""
        }
        throw IOException("HTTP $code  $reason".trimEnd())
    }
    consume(content)
}
