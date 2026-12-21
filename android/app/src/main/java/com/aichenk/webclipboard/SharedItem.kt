package com.aichenk.webclipboard

import android.content.ContentResolver
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.net.Uri
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import androidx.core.content.IntentCompat
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.MultipartBody
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okio.BufferedSink
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream

sealed interface SharedItem {
    data class Text(val content: String) : SharedItem
    data class Attachment(val uri: Uri, val mimeHint: String?) : SharedItem
}

fun readShare(intent: Intent): List<SharedItem> {
    val uris = when (intent.action) {
        Intent.ACTION_VIEW -> listOfNotNull(intent.data)
        Intent.ACTION_SEND -> listOfNotNull(
            IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)
        )
        Intent.ACTION_SEND_MULTIPLE ->
            IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java).orEmpty()
        else -> return emptyList()
    }.ifEmpty {
        val clip = intent.clipData ?: return@ifEmpty emptyList()
        (0 until clip.itemCount).mapNotNull { clip.getItemAt(it).uri }
    }
    if (uris.isNotEmpty()) {
        if (uris.any { it.scheme != ContentResolver.SCHEME_CONTENT || it.authority.isNullOrEmpty() }) {
            return emptyList()
        }
        return uris.distinct().map { SharedItem.Attachment(it, intent.type) }
    }
    if (intent.action != Intent.ACTION_SEND) return emptyList()
    val text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT) ?: intent.clipData?.getItemAt(0)?.text
    return if (text.isNullOrBlank()) emptyList() else listOf(SharedItem.Text(text.toString()))
}

data class SharedFile(val uri: Uri, val name: String, val size: Long?, val mediaType: MediaType)

suspend fun ContentResolver.describe(item: SharedItem.Attachment): SharedFile = withContext(Dispatchers.IO) {
    val uri = item.uri
    val columns = arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE)
    var name: String? = null
    var size: Long? = null
    query(uri, columns, null, null, null)?.use { cursor ->
        if (cursor.moveToFirst()) {
            val nameIndex = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
            val sizeIndex = cursor.getColumnIndex(OpenableColumns.SIZE)
            if (nameIndex >= 0) name = cursor.getString(nameIndex)
            if (sizeIndex >= 0 && !cursor.isNull(sizeIndex)) size = cursor.getLong(sizeIndex).takeIf { it >= 0 }
        }
    }
    val filename = name?.takeIf { it.isNotBlank() } ?: "attachment"
    val extension = filename.substringAfterLast('.', "").lowercase()
    val type = getType(uri)?.takeUnless { it == "application/octet-stream" || '*' in it }
        ?: MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension)
        ?: item.mimeHint?.takeUnless { '*' in it }
    SharedFile(uri, filename, size, type?.toMediaTypeOrNull() ?: "application/octet-stream".toMediaType())
}

suspend fun ClipboardApi.sendFile(
    resolver: ContentResolver,
    file: SharedFile,
    group: Group?,
    progress: (Int) -> Unit
) = withContext(Dispatchers.IO) {
    val thumbnail = if (file.mediaType.type == "image") createThumbnail(resolver, file.uri) else null
    val input = resolver.openInputStream(file.uri) ?: throw IOException("无法打开文件，请重新分享")
    input.use {
        val form = MultipartBody.Builder().setType(MultipartBody.FORM)
            .addFormDataPart("type", if (thumbnail != null) "image" else "file")
            .addFormDataPart("file", file.name, StreamBody(file, it, progress))
        if (group != null) form.addFormDataPart("groupId", group.id)
        if (thumbnail != null) form.addFormDataPart("thumbnail", "thumbnail.png", thumbnail)
        upload(form.build())
    }
}

private fun createThumbnail(resolver: ContentResolver, uri: Uri): RequestBody? {
    val bitmap = try {
        ImageDecoder.decodeBitmap(ImageDecoder.createSource(resolver, uri)) { decoder, info, _ ->
            decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
            val scale = 480f / maxOf(info.size.width, info.size.height)
            if (scale < 1f) {
                decoder.setTargetSize(
                    (info.size.width * scale).toInt().coerceAtLeast(1),
                    (info.size.height * scale).toInt().coerceAtLeast(1)
                )
            }
        }
    } catch (_: ImageDecoder.DecodeException) {
        // 系统不能解码的格式保留原件，按普通文件发送。
        return null
    }
    val bytes = ByteArrayOutputStream()
    if (!bitmap.compress(Bitmap.CompressFormat.PNG, 100, bytes)) return null
    return bytes.toByteArray().toRequestBody("image/png".toMediaType())
}

private class StreamBody(
    val file: SharedFile,
    val input: InputStream,
    val progress: (Int) -> Unit
) : RequestBody() {
    override fun contentType() = file.mediaType
    override fun contentLength() = file.size ?: -1L
    override fun isOneShot() = true

    override fun writeTo(sink: BufferedSink) {
        val buffer = ByteArray(64 * 1024)
        var sent = 0L
        while (true) {
            val count = input.read(buffer)
            if (count == -1) break
            sink.write(buffer, 0, count)
            sent += count
            if (file.size != null && file.size > 0) progress((sent * 100 / file.size).toInt().coerceAtMost(100))
        }
    }
}
