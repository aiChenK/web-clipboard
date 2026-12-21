package com.aichenk.webclipboard

import android.content.ComponentName
import android.content.Intent
import android.text.format.Formatter
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import java.text.DateFormat
import java.util.Date

@Composable
fun LinkManager(home: HomeState, initialCollections: Boolean, close: () -> Unit) {
    var receiving by remember { mutableStateOf(initialCollections) }
    var revision by remember { mutableIntStateOf(0) }
    var loading by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf<String?>(null) }
    var shares by remember { mutableStateOf(emptyList<ShareRecord>()) }
    var collections by remember { mutableStateOf(emptyList<CollectionRecord>()) }
    var creating by remember { mutableStateOf(false) }
    var previous by remember { mutableStateOf<CollectionRecord?>(null) }
    var revoke by remember { mutableStateOf<ShareRecord?>(null) }
    var end by remember { mutableStateOf<CollectionRecord?>(null) }

    LaunchedEffect(receiving, revision) {
        loading = true
        error = null
        reportFailure({ error = it }) {
            if (receiving) collections = home.api.collections().sortedByDescending { it.active }
            else shares = home.api.shares()
        }
        loading = false
    }
    ManagementPage("链接管理", close, { revision++ }) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            FilterChip(!receiving, { receiving = false }, { Text("我的分享") })
            FilterChip(receiving, { receiving = true }, { Text("收文件") })
        }
        if (receiving) {
            Button({ creating = true }, Modifier.fillMaxWidth().padding(vertical = 8.dp)) { Text("创建收文件链接") }
        }
        when {
            loading -> LinearProgressIndicator(Modifier.fillMaxWidth())
            error != null -> {
                Text(error.orEmpty(), color = MaterialTheme.colorScheme.error)
                TextButton({ revision++ }) { Text("重试") }
            }
            receiving && collections.isEmpty() -> Text("还没有收文件记录。创建链接后，对方可以从浏览器投递内容。")
            !receiving && shares.isEmpty() -> Text("暂无有效分享。点消息下方的链接图标即可创建分享链接。")
            else -> key(receiving) {
                LazyColumn(Modifier.fillMaxSize(), verticalArrangement = Arrangement.spacedBy(12.dp),
                    contentPadding = PaddingValues(vertical = 12.dp)) {
                    if (receiving) {
                        items(collections, key = { it.link.id }) { record ->
                            CollectionCard(home, record, view = {
                                home.select(Feed.Received(record.link.id, record.title), Filters())
                                close()
                            }, recreate = { previous = record; creating = true }, end = { end = record })
                        }
                    } else {
                        items(shares, key = { it.link.id }) { record ->
                            val message = home.messages.find { it.id == record.messageId }
                            LinkCard(message?.summary() ?: "分享 · ${record.link.id.take(8)}", record.link) {
                                Text("${formatDate(record.link.expiresAt)} 到期 · 访问 ${record.views} 次")
                                LinkButtons(record.link) { DangerButton("撤销") { revoke = record } }
                            }
                        }
                    }
                }
            }
        }
    }
    if (creating) {
        CreateLink(home, null, previous, { creating = false; previous = null }, onCreated = { revision++ })
    }
    revoke?.let { record ->
        ActionDialog("撤销分享？", "撤销", { revoke = null }, destructive = true,
            submit = { home.api.revokeShare(record.link.id); revision++ }) {
            Text("链接 ${record.link.id.take(8)} 将立即失效，原消息会保留。")
        }
    }
    end?.let { record ->
        val active = record.active
        ActionDialog(if (active) "提前关闭链接？" else "删除收文件记录？",
            if (active) "关闭链接" else "删除记录", { end = null }, destructive = true, submit = {
                if (active) home.api.closeCollection(record.link.id) else home.api.deleteCollection(record.link.id)
                revision++
            }) {
            Text(if (active) "「${record.title}」将不再接受投递，已收到的消息会保留。"
                else "删除「${record.title}」的历史记录和累计用量，已收到的消息会保留。")
        }
    }
}

@Composable
private fun CollectionCard(
    home: HomeState, record: CollectionRecord, view: () -> Unit, recreate: () -> Unit, end: () -> Unit
) {
    val options = record.options
    val group = if (options.groupId == null) "未分组"
        else home.groups.find { it.id == options.groupId }?.label ?: "原分组已删除"
    val status = when (record.closeReason) {
        "site" -> "站点已关闭收文件"
        "group" -> "接收分组已删除"
        "account" -> "账号已禁用"
        "owner" -> "已提前关闭"
        else -> record.status.label
    }
    LinkCard(record.title, record.link) {
        if (options.description.isNotEmpty()) Text(options.description)
        Text("$status · $group", color = MaterialTheme.colorScheme.primary)
        Text("已收 ${record.fileCount} / ${options.maxFiles} 项 · " +
            "${Formatter.formatFileSize(LocalContext.current, record.totalBytes)} / ${options.maxSizeMiB} MiB")
        Text(record.endedAt?.let { "${formatDate(it)} 结束" } ?: "${formatDate(record.link.expiresAt)} 到期")
        if (record.active) LinkButtons(record.link)
        Row(Modifier.horizontalScroll(rememberScrollState())) {
            TextButton(view) { Text("查看内容") }
            TextButton(recreate) { Text("重新创建") }
            DangerButton(if (record.active) "提前关闭" else "删除记录", end)
        }
    }
}

@Composable
private fun LinkCard(title: String, link: Link, content: @Composable ColumnScope.() -> Unit) {
    Surface(Modifier.fillMaxWidth(), shape = MaterialTheme.shapes.large) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(title, maxLines = 2, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.titleMedium)
            Text(if (link.hasPassword) "已设访问密码" else "无需密码", style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant)
            content()
        }
    }
}

@Composable
fun LinkButtons(link: Link, extra: @Composable () -> Unit = {}) {
    val context = LocalContext.current
    Row(Modifier.horizontalScroll(rememberScrollState()), verticalAlignment = Alignment.CenterVertically) {
        FilledTonalButton({ context.copyText(link.url) }) { Text("复制链接") }
        TextButton({
            val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, link.url)
            context.launchExternal(Intent.createChooser(send, "转发链接").putExtra(
                Intent.EXTRA_EXCLUDE_COMPONENTS, arrayOf(ComponentName(context, ShareActivity::class.java))))
        }) { Text("转发") }
        extra()
    }
}

@Composable
private fun DangerButton(label: String, click: () -> Unit) {
    TextButton(click) { Text(label, color = MaterialTheme.colorScheme.error) }
}

fun formatDate(timestamp: Long): String =
    DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.SHORT).format(Date(timestamp))
