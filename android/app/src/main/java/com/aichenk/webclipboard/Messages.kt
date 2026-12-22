package com.aichenk.webclipboard

import okhttp3.HttpUrl
import org.json.JSONException
import org.json.JSONObject

sealed interface Feed {
    data object All : Feed
    data object Favorites : Feed
    data class GroupFeed(val id: String) : Feed
    data class Received(val id: String, val name: String) : Feed
}

enum class Category(val label: String) {
    ALL("全部类型"), TEXT("文字"), IMAGE("图片"), VIDEO("视频"), FILE("文件")
}

enum class Source(val label: String) { ALL("全部来源"), SELF("自己发送"), COLLECTION("来自收文件") }

data class Filters(
    val keyword: String = "",
    val category: Category = Category.ALL,
    val source: Source = Source.ALL
)

enum class BatchAction(val label: String) {
    MOVE("移动"), FAVORITE("收藏"), UNFAVORITE("取消收藏"), DELETE("删除")
}

data class Origin(val name: String, val uploader: String)

data class Message(
    val id: String,
    val timestamp: Long,
    val groupId: String?,
    val favorite: Boolean,
    val remark: String,
    val origin: Origin?,
    val content: Content,
    val resumeId: String? = null
)

sealed interface Content {
    data class Text(val value: String) : Content
    data class Image(val thumbnail: String, val original: HttpUrl, val name: String?) : Content
    data class File(val name: String, val size: Long, val mime: String) : Content
}

data class MessageCounts(val messages: Int, val favorites: Int, val groups: Map<String, Int>)
data class Page(val messages: List<Message>, val hasMore: Boolean, val total: Int, val counts: MessageCounts)

// 新消息会挤掉固定条数窗口中的旧消息。按原首条 ID 回溯，首条已删除时用时间兜底。
internal suspend fun Page.keepHistoryFrom(oldest: Message, loadBefore: suspend (Message) -> Page): Page {
    var page = this
    val pages = mutableListOf(messages)
    while (page.hasMore && page.messages.first().timestamp >= oldest.timestamp &&
        page.messages.none { it.id == oldest.id }) {
        page = loadBefore(page.messages.first())
        pages.add(page.messages)
    }
    val rows = pages.asReversed().flatten().distinctBy { it.id }
    val boundary = rows.indexOfFirst { it.id == oldest.id }
    val start = if (boundary >= 0) boundary else rows.indexOfFirst { it.timestamp >= oldest.timestamp }.coerceAtLeast(0)
    return copy(messages = rows.drop(start), hasMore = page.hasMore || start > 0)
}

fun JSONObject.toMessage(server: HttpUrl): Message {
    val id = getString("id")
    val content = when (getString("type")) {
        "text" -> Content.Text(getString("content"))
        "image" -> {
            val original = server.newBuilder().addPathSegments("api/messages")
                .addPathSegment(id).addPathSegment("image-original").build()
            val image = getJSONObject("content")
            val thumbnail = image.getString("thumbnail")
            val source = when {
                thumbnail.startsWith("/uploads/") ->
                    server.newBuilder().addPathSegments(thumbnail.removePrefix("/")).build().toString()
                thumbnail.startsWith("data:image/") || thumbnail.isEmpty() -> original.toString()
                else -> throw JSONException("无效的图片路径")
            }
            Content.Image(source, original, if (image.isNull("name")) null else image.getString("name"))
        }
        "file" -> with(getJSONObject("content")) {
            Content.File(getString("name"), getLong("size"), getString("mimeType"))
        }
        else -> throw JSONException("未知的消息类型")
    }
    val origin = if (isNull("collectionSource")) null else with(getJSONObject("collectionSource")) {
        Origin(getString("name"), getString("uploaderName"))
    }
    return Message(
        id, getLong("timestamp"), if (isNull("groupId")) null else getString("groupId"),
        getBoolean("favorite"), getString("remark"), origin, content
    )
}
