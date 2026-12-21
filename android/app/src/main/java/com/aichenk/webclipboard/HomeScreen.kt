package com.aichenk.webclipboard

import android.Manifest
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.text.format.Formatter
import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.automirrored.outlined.List
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import coil.ImageLoader
import coil.annotation.ExperimentalCoilApi
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@Composable
fun HomeScreen(home: HomeState, settings: () -> Unit) {
    val context = LocalContext.current
    val images = remember {
        ImageLoader.Builder(context.applicationContext)
            .okHttpClient(home.api.client)
            .build()
    }
    DisposableEffect(images) { onDispose { images.shutdown() } }

    var preview by remember { mutableStateOf<Message?>(null) }
    var tool by remember { mutableStateOf<Tool?>(null) }
    var searching by rememberSaveable { mutableStateOf(home.filters != Filters()) }
    val selecting = home.selected.isNotEmpty()
    val received = home.feed as? Feed.Received
    fun closeSearch() {
        searching = false
        home.select(home.feed, Filters())
    }
    BackHandler(selecting || searching || received != null) {
        when {
            selecting -> home.clearSelection()
            searching -> closeSearch()
            else -> home.select(Feed.All)
        }
    }
    val save = rememberSaveAttachment(home)
    LifecycleResumeEffect(home.openIntent) {
        home.openIntent?.let {
            home.openIntent = null
            context.launchExternal(it)
        }
        onPauseOrDispose {}
    }

    Column(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background)
        .safeDrawingPadding().imePadding(), horizontalAlignment = Alignment.CenterHorizontally) {
        Column(Modifier.widthIn(max = 760.dp).fillMaxSize()) {
            when {
                selecting -> SelectionHeader(home)
                searching -> SearchBar(home, ::closeSearch)
                else -> Header(home, settings, { searching = true }, { tool = it })
            }
            if (!selecting) {
                if (received == null) FeedTabs(home)
                else Row(Modifier.padding(start = 16.dp, end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text("收件 · ${received.name}", Modifier.weight(1f), style = MaterialTheme.typography.titleSmall,
                        maxLines = 1, overflow = TextOverflow.Ellipsis)
                    TextButton({ home.select(Feed.All) }) { Text("返回全部") }
                }
            }
            home.error?.let { reason ->
                Surface(color = MaterialTheme.colorScheme.errorContainer, shape = MaterialTheme.shapes.medium,
                    modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp)) {
                    Row(Modifier.padding(start = 14.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text(reason, Modifier.weight(1f), style = MaterialTheme.typography.bodySmall)
                        TextButton(home::refresh) { Text("重试") }
                    }
                }
            }
            Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
                when {
                    home.messages.isEmpty() && home.busy -> CircularProgressIndicator()
                    home.messages.isEmpty() && home.error == null && home.filters != Filters() -> Text("没有匹配的消息")
                    home.messages.isEmpty() && home.error == null && received != null -> Text("暂未收到内容")
                    home.messages.isEmpty() && home.error == null -> EmptyFeed(home.feed)
                    else -> key(home.feed, home.filters) {
                        Timeline(home) { item ->
                            MessageCard(
                                item, home, images,
                                onPreview = { preview = item },
                                onSave = { save(item) },
                                onTool = { tool = it }
                            )
                        }
                    }
                }
            }
            TransferBar(home)
            if (selecting) SelectionActions(home) { tool = it }
            else if (!searching && received == null && home.feed != Feed.Favorites) Composer(home)
        }
    }
    preview?.let { item ->
        ImagePreview(item.content as Content.Image, images, home,
            onSave = { save(item) }, onShare = { home.download(item, DownloadAction.Share) },
            onClose = { preview = null })
    }
    val close = { tool = null }
    when (val current = tool) {
        null -> Unit
        is Tool.Remark -> RemarkDialog(home, current.message, close)
        is Tool.ConfirmMove -> ActionDialog("移动到「${current.target?.name ?: "未分组"}」？", "移动", close,
            submit = { home.applyAction(BatchAction.MOVE, listOf(current.message), current.target?.id) }) {
            Text("这条消息未收藏，移出后将按原发送时间恢复自动过期。")
        }
        is Tool.Apply -> MessageActionDialog(home, current, close)
        Tool.Groups -> GroupManager(home, close)
        Tool.Cache -> CacheDialog(images, close)
        Tool.Shares, Tool.Collections -> LinkManager(home, current == Tool.Collections, close)
        is Tool.Share -> CreateLink(home, current.message, null, close)
    }
}

@Composable
@OptIn(ExperimentalCoilApi::class)
private fun CacheDialog(images: ImageLoader, close: () -> Unit) {
    val context = LocalContext.current
    val disk = checkNotNull(images.diskCache)
    var includeAttachments by remember { mutableStateOf(false) }
    val sizes by produceState<Pair<Long, Long?>?>(null) {
        value = withContext(Dispatchers.IO) {
            val directory = context.attachmentDirectory
            disk.size to if (directory.exists()) directory.listFiles()?.sumOf { it.length() } else 0L
        }
    }
    ActionDialog("清理缓存", "清理", close, submit = {
        withContext(Dispatchers.IO) {
            if (includeAttachments) context.clearAttachments()
            disk.clear()
        }
        images.memoryCache?.clear()
        Toast.makeText(context, "缓存已清理", Toast.LENGTH_SHORT).show()
    }) {
        sizes?.let { (imagesSize, attachmentsSize) ->
            Text("图片预览 ${Formatter.formatFileSize(context, imagesSize)}，上限 ${Formatter.formatFileSize(context, disk.maxSize)}。")
            Row(Modifier.toggleable(includeAttachments, role = Role.Checkbox) { includeAttachments = it },
                verticalAlignment = Alignment.CenterVertically) {
                Checkbox(includeAttachments, null)
                Text("同时清理临时附件 " + (attachmentsSize?.let { Formatter.formatFileSize(context, it) } ?: "（大小未知）"))
            }
        }
        if (includeAttachments) Text("如果其他应用还在读取刚打开或转发的附件，请稍后再清理。")
        Text("清理范围包括本机所有账号。已保存的文件、相册原图和服务器上的内容都会保留。")
    }
}

@Composable
private fun Header(home: HomeState, settings: () -> Unit, search: () -> Unit, open: (Tool) -> Unit) {
    val account = home.api.account
    val subtitle = listOfNotNull(account.userId.ifBlank { null }, account.server.host).joinToString(" · ")
    Row(Modifier.fillMaxWidth().padding(start = 14.dp, end = 4.dp, top = 10.dp, bottom = 4.dp),
        verticalAlignment = Alignment.CenterVertically) {
        Image(painterResource(R.drawable.ic_clipboard), null, Modifier.size(34.dp))
        Column(Modifier.weight(1f).padding(start = 8.dp)) {
            Text("Web Clipboard", style = MaterialTheme.typography.titleMedium,
                fontFamily = FontFamily.Serif, fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Row(verticalAlignment = Alignment.CenterVertically) {
                val color = when (home.status) {
                    ConnectionStatus.ONLINE -> MaterialTheme.colorScheme.primary
                    ConnectionStatus.OFFLINE -> MaterialTheme.colorScheme.error
                    ConnectionStatus.CONNECTING -> MaterialTheme.colorScheme.outline
                }
                Box(Modifier.size(7.dp).background(color, CircleShape))
                Text("${home.status.label} · $subtitle", Modifier.padding(start = 5.dp),
                    style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
        IconButton(search) { Icon(Icons.Outlined.Search, "搜索和筛选") }
        IconButton(home::refresh) {
            if (home.busy && home.messages.isNotEmpty()) CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp)
            else Icon(Icons.Outlined.Refresh, "刷新")
        }
        Box {
            var expanded by remember { mutableStateOf(false) }
            IconButton({ expanded = true }) { Icon(Icons.Outlined.MoreVert, "更多功能") }
            DropdownMenu(expanded, { expanded = false }) {
                DropdownMenuItem({ Text("分组管理") }, { expanded = false; open(Tool.Groups) })
                DropdownMenuItem({ Text("我的分享") }, { expanded = false; open(Tool.Shares) })
                DropdownMenuItem({ Text("收文件") }, { expanded = false; open(Tool.Collections) })
                HorizontalDivider()
                DropdownMenuItem({ Text("清理缓存") }, { expanded = false; open(Tool.Cache) },
                    enabled = home.transferLabel == null)
                DropdownMenuItem({ Text("设置") }, { expanded = false; settings() })
            }
        }
    }
}

@Composable
private fun FeedTabs(home: HomeState) {
    val counts = home.counts
    var creating by remember { mutableStateOf(false) }
    Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        FeedChip("全部", Feed.All, home, counts?.messages)
        FeedChip("收藏", Feed.Favorites, home, counts?.favorites)
        home.groups.forEach { group ->
            FeedChip(group.name, Feed.GroupFeed(group.id), home, counts?.groups?.get(group.id), group.neverExpire)
        }
        IconButton({ creating = true }, enabled = home.groups.size < home.maxGroups) {
            Icon(Icons.Outlined.AddCircle, "新建分组")
        }
    }
    if (creating) GroupEditor(home, null) { creating = false }
}

@Composable
private fun FeedChip(label: String, feed: Feed, home: HomeState, count: Int?, neverExpire: Boolean = false) {
    FilterChip(
        selected = home.feed == feed,
        onClick = { home.select(feed) },
        label = {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                Text(label, Modifier.widthIn(max = 160.dp), maxLines = 1, overflow = TextOverflow.Ellipsis)
                if (neverExpire) Text("∞")
                if (count != null) {
                    Text(if (count > 999) "999+" else count.toString(),
                        Modifier.background(LocalContentColor.current.copy(alpha = 0.12f), CircleShape)
                            .padding(horizontal = 6.dp, vertical = 1.dp),
                        style = MaterialTheme.typography.labelSmall)
                }
            }
        },
        shape = CircleShape,
        colors = FilterChipDefaults.filterChipColors(
            selectedContainerColor = MaterialTheme.colorScheme.primary,
            selectedLabelColor = MaterialTheme.colorScheme.onPrimary)
    )
}

@Composable
private fun EmptyFeed(feed: Feed) {
    val favorites = feed == Feed.Favorites
    Column(Modifier.padding(28.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Icon(if (favorites) Icons.Outlined.Star else Icons.AutoMirrored.Outlined.List,
            null, Modifier.size(44.dp), tint = MaterialTheme.colorScheme.primary)
        Spacer(Modifier.height(12.dp))
        Text(if (favorites) "还没有收藏" else "这里还没有消息", style = MaterialTheme.typography.titleMedium)
        Text(if (favorites) "点按消息上的星标，即可在这里找到它" else "从电脑发送，或在下方输入文字、添加文件",
            Modifier.padding(top = 6.dp), style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
private fun BoxScope.Timeline(home: HomeState, card: @Composable (Message) -> Unit) {
    val state = rememberLazyListState()
    val scope = rememberCoroutineScope()
    val latest = home.messages.lastOrNull()?.id
    val showJump by remember { derivedStateOf { state.firstVisibleItemIndex > 0 } }
    LaunchedEffect(latest) {
        if (latest != null && state.firstVisibleItemIndex <= 1) state.scrollToItem(0)
    }
    LazyColumn(Modifier.fillMaxSize(), state, reverseLayout = true,
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp, Alignment.Bottom)) {
        items(home.messages.asReversed(), key = { it.id }) { card(it) }
        if (home.hasMore) item {
            Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                TextButton(home::older, enabled = !home.busy) { Text(if (home.busy) "加载中…" else "加载更早消息") }
            }
        }
    }
    if (showJump) SmallFloatingActionButton(
        onClick = { scope.launch { state.animateScrollToItem(0) } },
        modifier = Modifier.align(Alignment.BottomEnd).padding(16.dp)
    ) { Icon(Icons.Outlined.KeyboardArrowDown, "回到最新消息") }
}

@Composable
fun TransferBar(home: HomeState) {
    val label = home.transferLabel ?: return
    Surface {
        Column(Modifier.fillMaxWidth()) {
            val percent = home.progress
            if (percent != null) LinearProgressIndicator({ percent / 100f }, Modifier.fillMaxWidth())
            else LinearProgressIndicator(Modifier.fillMaxWidth())
            Row(Modifier.padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(label, Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis,
                    style = MaterialTheme.typography.bodySmall)
                if (percent != null) Text("$percent%", style = MaterialTheme.typography.labelMedium)
                TextButton(home::cancelTransfer) { Text("取消") }
            }
        }
    }
}

@Composable
private fun Composer(home: HomeState) {
    val photo = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        uri?.let(home::sendFile)
    }
    val file = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        uri?.let(home::sendFile)
    }
    val enabled = home.transferLabel == null
    Surface(Modifier.fillMaxWidth(), shape = MaterialTheme.shapes.large, tonalElevation = 2.dp) {
        Row(Modifier.padding(8.dp), verticalAlignment = Alignment.CenterVertically) {
            IconButton({
                photo.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
            }, enabled = enabled) {
                Icon(painterResource(R.drawable.ic_photo), "选择图片")
            }
            IconButton({ file.launch(arrayOf("*/*")) }, enabled = enabled) {
                Icon(painterResource(R.drawable.ic_file), "选择文件")
            }
            OutlinedTextField(home.draft, { home.draft = it }, Modifier.weight(1f), maxLines = 5,
                shape = MaterialTheme.shapes.large, placeholder = {
                    Text(home.destination?.let { "发送到「${it.name}」" } ?: "输入或粘贴文字",
                        maxLines = 1, overflow = TextOverflow.Ellipsis)
                })
            Spacer(Modifier.width(4.dp))
            FilledIconButton(home::sendText, enabled = enabled && home.draft.isNotBlank()) {
                Icon(Icons.AutoMirrored.Filled.Send, "发送")
            }
        }
    }
}

@Composable
private fun rememberSaveAttachment(home: HomeState): (Message) -> Unit {
    val context = LocalContext.current
    val saveFile = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        val item = home.pendingSave
        home.pendingSave = null
        val uri = result.data?.data
        if (result.resultCode == Activity.RESULT_OK && item != null && uri != null) {
            home.download(item, DownloadAction.Save(uri))
        }
    }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        val item = home.pendingSave
        home.pendingSave = null
        if (granted && item != null) home.download(item, DownloadAction.Album)
        if (!granted) Toast.makeText(context, "Android 9 保存到相册需要存储权限", Toast.LENGTH_LONG).show()
    }
    return { item ->
        val content = item.content
        val write = Manifest.permission.WRITE_EXTERNAL_STORAGE
        if (content is Content.File) {
            home.pendingSave = item
            saveFile.launch(Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                type = content.mime
                putExtra(Intent.EXTRA_TITLE, content.name)
            })
        } else if (Build.VERSION.SDK_INT == 28 && context.checkSelfPermission(write) != PackageManager.PERMISSION_GRANTED) {
            home.pendingSave = item
            permission.launch(write)
        } else home.download(item, DownloadAction.Album)
    }
}

fun Context.launchExternal(intent: Intent) {
    try {
        startActivity(intent)
    } catch (_: ActivityNotFoundException) {
        Toast.makeText(this, "没有可用的应用", Toast.LENGTH_SHORT).show()
    }
}
