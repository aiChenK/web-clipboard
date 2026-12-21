package com.aichenk.webclipboard

import android.content.ClipData
import android.content.ComponentName
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.DocumentsContract
import android.provider.MediaStore
import android.util.Log
import android.webkit.MimeTypeMap
import androidx.core.content.FileProvider
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.job
import kotlinx.coroutines.withContext
import okhttp3.ResponseBody
import java.io.File
import java.io.IOException
import java.util.concurrent.TimeUnit

sealed interface DownloadAction {
    data object Album : DownloadAction
    data class Save(val uri: Uri) : DownloadAction
    data object Open : DownloadAction
    data object Share : DownloadAction
}

suspend fun ClipboardApi.export(context: Context, message: Message, action: DownloadAction): Intent? {
    val transfer = currentCoroutineContext().job
    if (action is DownloadAction.Save) {
        // ACTION_CREATE_DOCUMENT 在下载开始前就已创建新文档。
        var complete = false
        try {
            download(message) { body ->
                context.writeFile(body, action.uri)
                transfer.ensureActive()
                complete = true
            }
        } finally {
            if (!complete) withContext(NonCancellable + Dispatchers.IO) {
                removeIncomplete {
                    DocumentsContract.deleteDocument(context.contentResolver, action.uri)
                }
            }
        }
        return null
    }
    return download(message) { body ->
        val file = message.content as? Content.File
        // 列表中的图片 MIME 可能属于缩略图，原件以下载响应为准。
        val mime = file?.mime ?: body.contentType()?.let { "${it.type}/${it.subtype}" }
            ?: throw IOException("无法确定原图格式")
        val extension = MimeTypeMap.getSingleton().getExtensionFromMimeType(mime)
        val name = file?.name ?: "Clipboard-${message.timestamp}" + (extension?.let { ".$it" } ?: "")
        if (action == DownloadAction.Album) {
            context.saveImage(body, name, mime, transfer)
            null
        } else {
            val uri = context.cacheAttachment(body, name, transfer)
            context.attachmentIntent(uri, mime, action == DownloadAction.Share)
        }
    }
}

// 这里已有下载失败或取消需要继续传递，清理错误不能替换原异常。
private inline fun removeIncomplete(delete: () -> Boolean) {
    val reason = "无法移除未下载完成的文件"
    try {
        if (!delete()) Log.w("WebClipboard", reason)
    } catch (e: IOException) {
        Log.w("WebClipboard", reason, e)
    } catch (e: SecurityException) {
        Log.w("WebClipboard", reason, e)
    } catch (e: UnsupportedOperationException) {
        Log.w("WebClipboard", reason, e)
    } catch (e: IllegalArgumentException) {
        Log.w("WebClipboard", reason, e)
    }
}

private fun Context.cacheAttachment(body: ResponseBody, name: String, transfer: Job): Uri {
    val directory = attachmentDirectory
    if (!directory.isDirectory && !directory.mkdirs()) throw IOException("无法创建附件缓存目录")
    // 接收应用可能在选择器关闭后才读取 URI，自动清理只处理一天前的副本。
    try {
        clearAttachments(before = System.currentTimeMillis() - TimeUnit.DAYS.toMillis(1))
    } catch (e: IOException) {
        Log.w("WebClipboard", "清理过期附件失败", e)
    }
    val suffix = File(name).extension.takeIf { it.isNotEmpty() }?.let { ".$it" }
    val temp = File.createTempFile("clip-", suffix, directory)
    var completed = false
    try {
        temp.outputStream().use { body.byteStream().copyTo(it) }
        transfer.ensureActive()
        val uri = FileProvider.getUriForFile(this, "${packageName}.attachments", temp, name)
        completed = true
        return uri
    } finally {
        if (!completed) removeIncomplete { temp.delete() }
    }
}

internal val Context.attachmentDirectory get() = File(cacheDir, "attachments")

internal fun Context.clearAttachments(before: Long = Long.MAX_VALUE) {
    val directory = attachmentDirectory
    if (!directory.exists()) return
    val files = directory.listFiles() ?: throw IOException("无法读取附件缓存目录")
    for (file in files) {
        if (file.isFile && file.lastModified() < before && !file.delete() && file.exists()) {
            throw IOException("无法删除临时附件")
        }
    }
}

private fun Context.writeFile(body: ResponseBody, uri: Uri) {
    val output = contentResolver.openOutputStream(uri) ?: throw IOException("无法写入所选位置")
    output.use { body.byteStream().copyTo(it) }
}

private fun Context.saveImage(body: ResponseBody, name: String, mime: String, transfer: Job) {
    if (!mime.startsWith("image/")) throw IOException("服务器未返回图片")
    val values = ContentValues().apply {
        put(MediaStore.Images.Media.DISPLAY_NAME, name)
        put(MediaStore.Images.Media.MIME_TYPE, mime)
        if (Build.VERSION.SDK_INT >= 29) {
            put(MediaStore.Images.Media.RELATIVE_PATH, "Pictures/Web Clipboard")
            put(MediaStore.Images.Media.IS_PENDING, 1)
        }
    }
    val uri = contentResolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values)
        ?: throw IOException("无法创建相册图片")
    var completed = false
    try {
        writeFile(body, uri)
        transfer.ensureActive()
        if (Build.VERSION.SDK_INT >= 29) {
            values.clear()
            values.put(MediaStore.Images.Media.IS_PENDING, 0)
            if (contentResolver.update(uri, values, null, null) == 0) throw IOException("无法发布到相册")
        }
        completed = true
    } finally {
        if (!completed) removeIncomplete { contentResolver.delete(uri, null, null) > 0 }
    }
}

private fun Context.attachmentIntent(uri: Uri, mime: String, share: Boolean): Intent {
    val target = if (share) {
        Intent(Intent.ACTION_SEND).setType(mime).putExtra(Intent.EXTRA_STREAM, uri)
    } else {
        Intent(Intent.ACTION_VIEW).setDataAndType(uri, mime)
    }
    target.clipData = ClipData.newRawUri(null, uri)
    target.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    return Intent.createChooser(target, if (share) "转发给" else "打开方式").apply {
        putExtra(Intent.EXTRA_EXCLUDE_COMPONENTS, arrayOf(ComponentName(this@attachmentIntent, ShareActivity::class.java)))
    }
}
