package com.aichenk.webclipboard

import org.json.JSONException
import org.json.JSONObject

data class LinkPolicy(
    val enabled: Boolean, val passwordRequired: Boolean,
    val defaultHours: Long, val maxHours: Long, val limits: CollectionLimits?,
    val supportsShareToken: Boolean
)

data class CollectionLimits(val files: Long, val sizeMiB: Long, val singleFileMiB: Long, val active: Int)
data class Link(val id: String, val url: String, val expiresAt: Long, val hasPassword: Boolean)
data class ShareRecord(val link: Link, val messageId: String, val views: Long)

enum class CollectionStatus(val label: String) {
    ACTIVE("进行中"), CLOSED("已关闭"), FULL("额度已满"), EXPIRED("已过期")
}

data class CollectionOptions(
    val name: String, val description: String, val groupId: String?,
    val hours: Long, val maxFiles: Long, val maxSizeMiB: Long
)

data class CollectionRecord(
    val link: Link, val options: CollectionOptions, val status: CollectionStatus,
    val fileCount: Long, val totalBytes: Long, val endedAt: Long?, val closeReason: String?
) {
    val active get() = status == CollectionStatus.ACTIVE
    val title get() = options.name.ifBlank { "未命名 · ${link.id.take(8)}" }
}

suspend fun ClipboardApi.linkPolicy(receiving: Boolean): LinkPolicy {
    val data = request(url(if (receiving) "collections/config" else "share/config"))
    return with(data) {
        LinkPolicy(
            if (receiving) getBoolean("enabled") else !getBoolean("creationDisabled"),
            getBoolean("passwordRequired"), getLong("defaultExpiresHours"), getLong("maxExpiresHours"),
            if (receiving) CollectionLimits(getLong("maxFiles"), getLong("maxSizeMiB"),
                getLong("uploadMaxFileSizeMiB"), getInt("maxActive")) else null,
            optBoolean("supportsShareToken", false)
        )
    }
}

suspend fun ClipboardApi.createShare(messageId: String, hours: Long, password: String): Link {
    val body = JSONObject().put("messageId", messageId).put("expiresHours", hours)
        .put("password", password.trim())
    return link(request(url("share"), "POST", body.asBody()), receiving = false)
}

suspend fun ClipboardApi.shares(): List<ShareRecord> {
    val rows = request(url("share/list")).getJSONArray("shares")
    return List(rows.length()) { index ->
        val row = rows.getJSONObject(index)
        ShareRecord(link(row, receiving = false), row.getString("messageId"), row.getLong("viewCount"))
    }
}

suspend fun ClipboardApi.revokeShare(id: String) {
    request(url("share", id), "DELETE")
}

suspend fun ClipboardApi.createCollection(options: CollectionOptions, password: String): Link {
    val body = JSONObject().put("name", options.name.trim()).put("description", options.description.trim())
        .put("groupId", options.groupId ?: JSONObject.NULL).put("password", password)
        .put("expiresHours", options.hours).put("maxFiles", options.maxFiles).put("maxSizeMiB", options.maxSizeMiB)
    return link(json(url("collections"), "POST", body.asBody()), receiving = true)
}

suspend fun ClipboardApi.collections(): List<CollectionRecord> {
    val rows = request(url("collections")).getJSONArray("collections")
    return List(rows.length()) { index ->
        val row = rows.getJSONObject(index)
        val value = row.getString("status")
        val status = CollectionStatus.entries.find { it.name.lowercase() == value }
            ?: throw JSONException("无法识别收件状态")
        val options = CollectionOptions(
            row.getString("name"), row.getString("description"), row.nullableString("groupId"),
            row.getLong("expiresHours"), row.getLong("maxFiles"), row.getLong("maxSizeMiB")
        )
        CollectionRecord(
            link(row, receiving = true), options, status, row.getLong("fileCount"), row.getLong("totalBytes"),
            if (row.isNull("endedAt")) null else row.getLong("endedAt"), row.nullableString("closeReason")
        )
    }
}

suspend fun ClipboardApi.closeCollection(id: String) {
    val result = json(url("collections", id, "close"), "POST", JSONObject().asBody())
    if (result.getString("status") != "closed") throw JSONException("服务器未确认关闭链接")
}

suspend fun ClipboardApi.deleteCollection(id: String) {
    request(url("collections", id), "DELETE")
}

private fun ClipboardApi.link(row: JSONObject, receiving: Boolean): Link {
    val id = row.getString(if (receiving) "id" else "shareId")
    val target = account.server.newBuilder().addPathSegment(if (receiving) "collect" else "share")
        .addPathSegment(id).build()
    return Link(id, target.toString(), row.getLong("expiresAt"), row.getBoolean("hasPassword"))
}

private fun JSONObject.nullableString(key: String) = if (isNull(key)) null else getString(key)
