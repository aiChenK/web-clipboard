package com.aichenk.webclipboard

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.os.Build
import android.text.format.DateUtils
import android.text.format.Formatter
import android.widget.Toast
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.rememberTransformableState
import androidx.compose.foundation.gestures.transformable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.core.net.toUri
import coil.ImageLoader
import coil.compose.SubcomposeAsyncImage
import coil.request.ImageRequest
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

@Composable
fun MessageCard(
    item: Message, home: HomeState, images: ImageLoader,
    onPreview: () -> Unit, onSave: () -> Unit, onTool: (Tool) -> Unit
) {
    val context = LocalContext.current
    val group = home.groups.find { it.id == item.groupId }
    val selecting = home.selected.isNotEmpty()
    val checked = item.id in home.selected
    val enabled = home.transferLabel == null
    val keyword = home.filters.keyword.trim()
    val time = remember(item.timestamp) {
        DateUtils.formatDateTime(context, item.timestamp, DateUtils.FORMAT_SHOW_DATE or
            DateUtils.FORMAT_ABBREV_MONTH or DateUtils.FORMAT_SHOW_TIME)
    }
    val content = item.content
    val select = { home.toggle(item.id) }
    val selection = if (!selecting) Modifier else Modifier.toggleable(checked, role = Role.Checkbox) { select() }
    Box(Modifier.fillMaxWidth().clip(MaterialTheme.shapes.large)
        .background(if (checked) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surface)
        .then(selection)) {
        if (!selecting) {
            // 手势层放在内容下方，避免与正文选字和链接点击抢事件。
            val haptic = LocalHapticFeedback.current
            Spacer(Modifier.matchParentSize().pointerInput(item.id) {
                detectTapGestures(onLongPress = {
                    haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                    select()
                })
            })
        }
        Column(Modifier.padding(horizontal = 16.dp)) {
            Row(Modifier.fillMaxWidth().heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
                Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically) {
                    Text(time, Modifier.weight(1f, fill = false), style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant)
                    if (home.groups.isNotEmpty()) {
                        Box(Modifier.weight(1f).padding(start = 6.dp)) {
                            if (!selecting) MessageGroupButton(home, item, group, onTool)
                            else if (group != null) Text(group.label, style = MaterialTheme.typography.labelMedium,
                                color = MaterialTheme.colorScheme.primary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                    }
                }
                if (selecting) {
                    if (item.favorite) Icon(Icons.Outlined.Star, "已收藏", tint = MaterialTheme.colorScheme.primary)
                    Checkbox(checked, null, Modifier.padding(start = 14.dp))
                } else {
                    IconButton({ home.toggleFavorite(item) }) {
                        if (item.favorite) Icon(Icons.Outlined.Star, "取消收藏", tint = MaterialTheme.colorScheme.primary)
                        else Icon(painterResource(R.drawable.ic_star_outline), "收藏")
                    }
                    MessageMenu(item, select, onTool)
                }
            }
            item.origin?.let { origin ->
                val uploader = origin.uploader.ifBlank { "匿名" }
                Text(highlight("来自收文件 · ${origin.name.ifBlank { "未命名" }} · $uploader", keyword),
                    Modifier.padding(bottom = 8.dp), style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.primary, maxLines = 2, overflow = TextOverflow.Ellipsis)
            }
            when (content) {
                is Content.Text -> if (selecting) Text(highlight(content.value, keyword), maxLines = 5, overflow = TextOverflow.Ellipsis)
                    else MessageText(content.value, keyword)
                is Content.Image -> {
                    RemoteImage(content.thumbnail, home.api.account.userId, images, "查看原图",
                        Modifier.fillMaxWidth().height(196.dp).clip(MaterialTheme.shapes.medium)
                            .background(MaterialTheme.colorScheme.surfaceVariant)
                            .then(if (selecting) Modifier else Modifier.combinedClickable(
                                onLongClickLabel = "多选", onLongClick = select, onClick = onPreview)))
                    content.name?.let {
                        Text(highlight(it, keyword), Modifier.padding(top = 8.dp),
                            style = MaterialTheme.typography.bodySmall, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    }
                }
                is Content.File -> Row(
                    Modifier.fillMaxWidth().clip(MaterialTheme.shapes.medium)
                        .background(MaterialTheme.colorScheme.surfaceContainerLow)
                        .then(if (selecting || !enabled) Modifier else Modifier.combinedClickable(
                            onLongClickLabel = "多选", onLongClick = select,
                            onClick = { home.download(item, DownloadAction.Open) }
                        )).padding(14.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp)
                ) {
                    FileTypeIcon(content)
                    Column(Modifier.weight(1f)) {
                        Text(highlight(content.name, keyword), style = MaterialTheme.typography.titleSmall,
                            maxLines = 3, overflow = TextOverflow.Ellipsis)
                        Text(Formatter.formatFileSize(context, content.size),
                            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    Icon(painterResource(R.drawable.ic_open), "打开文件", Modifier.size(18.dp))
                }
            }
            val editRemark = { onTool(Tool.Remark(item)) }
            if (item.remark.isNotEmpty()) {
                Text(highlight(item.remark, keyword), Modifier.fillMaxWidth().padding(top = 8.dp)
                    .then(if (selecting) Modifier else Modifier.combinedClickable(
                        onLongClickLabel = "多选", onLongClick = select,
                        onClickLabel = "编辑备注", onClick = editRemark)),
                    style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            if (selecting) Spacer(Modifier.height(16.dp))
            else MessageActions(content, enabled, editRemark, { onTool(Tool.Share(item)) },
                { home.download(item, DownloadAction.Share) }, onSave)
        }
    }
}

@Composable
private fun FileTypeIcon(file: Content.File) {
    val type = remember(file) {
        if (file.mime.equals("application/pdf", ignoreCase = true)) "PDF"
        else fileExtension.find(file.name)?.groupValues?.get(1)?.uppercase() ?: "FILE"
    }
    val colors = MaterialTheme.colorScheme
    val tint = if (type == "PDF") colors.error else colors.primary
    val iconSize = 40.dp * LocalDensity.current.fontScale.coerceAtLeast(1f)
    Box(Modifier.size(iconSize), contentAlignment = Alignment.TopCenter) {
        Icon(painterResource(R.drawable.ic_file), null, Modifier.fillMaxSize(), tint = tint)
        Text(type, Modifier.padding(top = iconSize / 2).background(tint, MaterialTheme.shapes.extraSmall)
            .padding(horizontal = 4.dp, vertical = 1.dp),
            color = if (type == "PDF") colors.onError else colors.onPrimary,
            style = MaterialTheme.typography.labelSmall, fontFamily = FontFamily.Monospace,
            fontWeight = FontWeight.Bold, maxLines = 1)
    }
}

private val fileExtension = Regex("""\.([a-zA-Z0-9]{1,4})$""")

@Composable
private fun MessageGroupButton(home: HomeState, item: Message, group: Group?, open: (Tool) -> Unit) {
    var expanded by remember { mutableStateOf(false) }
    val interactions = remember { MutableInteractionSource() }
    val pressed by interactions.collectIsPressedAsState()
    val focused by interactions.collectIsFocusedAsState()
    val backgroundAlpha by animateFloatAsState(
        targetValue = when {
            pressed -> 0.16f
            focused -> 0.14f
            else -> 0.08f
        },
        animationSpec = tween(100), label = "分组标签底色"
    )
    val primary = MaterialTheme.colorScheme.primary
    Row(Modifier.clickable(interactionSource = interactions, indication = null, role = Role.Button) { expanded = true }
        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
        .wrapContentSize(Alignment.CenterStart)
        .background(primary.copy(alpha = backgroundAlpha), MaterialTheme.shapes.extraSmall)
        .padding(horizontal = 6.dp, vertical = 3.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(group?.name ?: "分组", Modifier.weight(1f, fill = false), color = primary,
            style = MaterialTheme.typography.labelSmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
        if (group?.neverExpire == true) Text(" ∞", color = primary, style = MaterialTheme.typography.labelSmall)
        Icon(Icons.Outlined.ArrowDropDown, "移动到分组", Modifier.size(16.dp), tint = primary)
    }
    GroupMenu(home.groups, item.groupId, expanded, { expanded = false }) { target ->
        if (target?.id == item.groupId) return@GroupMenu
        if (!item.favorite && group?.neverExpire == true && target?.neverExpire != true) {
            open(Tool.ConfirmMove(item, target))
        } else {
            home.moveMessage(item.id, target?.id)
        }
    }
}

@Composable
private fun MessageActions(
    content: Content, enabled: Boolean, editRemark: () -> Unit, createLink: () -> Unit,
    forward: () -> Unit, save: () -> Unit
) {
    val context = LocalContext.current
    val primary = MaterialTheme.colorScheme.primary
    val text = content is Content.Text
    BoxWithConstraints(Modifier.fillMaxWidth().padding(vertical = 4.dp)) {
        val scaledWidth = maxWidth / LocalDensity.current.fontScale.coerceAtLeast(1f)
        val showLabels = scaledWidth >= when (content) {
            is Content.Text -> 252.dp
            is Content.File -> 320.dp
            is Content.Image -> 352.dp
        }
        FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End,
            itemVerticalAlignment = Alignment.CenterVertically) {
            CardAction("备注", showLabels, editRemark) { Icon(Icons.Outlined.Edit, it, Modifier.size(19.dp)) }
            CardAction("创建链接", showLabels, createLink) {
                Icon(painterResource(R.drawable.ic_link), it, Modifier.size(20.dp))
            }
            Spacer(Modifier.weight(1f))
            if (!text) {
                CardAction("转发", scaledWidth >= 288.dp, forward, enabled) {
                    Icon(Icons.Outlined.Share, it, Modifier.size(18.dp))
                }
            }
            FilledTonalButton(
                onClick = { if (content is Content.Text) context.copyText(content.value) else save() },
                enabled = text || enabled, shape = MaterialTheme.shapes.medium,
                contentPadding = PaddingValues(horizontal = 12.dp, vertical = 8.dp),
                colors = ButtonDefaults.filledTonalButtonColors(
                    containerColor = primary.copy(alpha = 0.1f), contentColor = primary)
            ) {
                Icon(painterResource(if (text) R.drawable.ic_copy else R.drawable.ic_download), null,
                    Modifier.size(18.dp))
                Spacer(Modifier.width(6.dp))
                Text(when (content) {
                    is Content.Text -> "复制"
                    is Content.Image -> "保存原图"
                    is Content.File -> "下载"
                })
            }
        }
    }
}

@Composable
private fun CardAction(
    label: String, showLabel: Boolean, click: () -> Unit, enabled: Boolean = true,
    icon: @Composable (String?) -> Unit
) {
    val color = MaterialTheme.colorScheme.onSurfaceVariant
    if (showLabel) {
        TextButton(click, enabled = enabled, contentPadding = PaddingValues(horizontal = 8.dp),
            colors = ButtonDefaults.textButtonColors(contentColor = color)) {
            icon(null)
            Spacer(Modifier.width(4.dp))
            Text(label)
        }
    } else {
        IconButton(click, enabled = enabled, colors = IconButtonDefaults.iconButtonColors(contentColor = color)) {
            icon(label)
        }
    }
}

@Composable
private fun MessageMenu(item: Message, select: () -> Unit, open: (Tool) -> Unit) {
    var expanded by remember { mutableStateOf(false) }
    Box {
        IconButton({ expanded = true }) { Icon(Icons.Outlined.MoreVert, "更多操作") }
        DropdownMenu(expanded, { expanded = false }) {
            DropdownMenuItem({ Text("多选") }, { expanded = false; select() })
            HorizontalDivider()
            DropdownMenuItem({ Text("删除", color = MaterialTheme.colorScheme.error) },
                { expanded = false; open(Tool.Apply(BatchAction.DELETE, listOf(item))) })
        }
    }
}

private val webLinks = Regex("""https?://[^\s<>"，。！？、）]+""", RegexOption.IGNORE_CASE)

@Composable
private fun highlight(value: String, keyword: String): AnnotatedString {
    val color = MaterialTheme.colorScheme.tertiaryContainer
    val foreground = MaterialTheme.colorScheme.onTertiaryContainer
    return remember(value, keyword, color, foreground) {
        var index = if (keyword.isBlank()) -1 else value.indexOf(keyword, ignoreCase = true)
        if (index < 0) AnnotatedString(value) else buildAnnotatedString {
            append(value)
            val style = SpanStyle(color = foreground, background = color)
            while (index >= 0) {
                val end = index + keyword.length
                addStyle(style, index, end)
                index = value.indexOf(keyword, end, ignoreCase = true)
            }
        }
    }
}

@Composable
private fun MessageText(value: String, keyword: String) {
    val context = LocalContext.current
    val primary = MaterialTheme.colorScheme.primary
    val highlighted = highlight(value, keyword)
    val annotated = remember(highlighted, primary) {
        buildAnnotatedString {
            append(highlighted)
            val style = TextLinkStyles(SpanStyle(color = primary, textDecoration = TextDecoration.Underline))
            for (match in webLinks.findAll(value)) {
                val link = trimLinkPunctuation(match.value)
                val url = link.toHttpUrlOrNull() ?: continue
                addLink(LinkAnnotation.Clickable(link, style) {
                    context.launchExternal(Intent(Intent.ACTION_VIEW, url.toString().toUri()))
                }, match.range.first, match.range.first + link.length)
            }
        }
    }
    var expanded by remember(value) { mutableStateOf(false) }
    var overflow by remember(value) { mutableStateOf(false) }
    SelectionContainer {
        Text(annotated, style = MaterialTheme.typography.bodyLarge, maxLines = if (expanded) Int.MAX_VALUE else 8,
            overflow = TextOverflow.Ellipsis, onTextLayout = { if (!expanded) overflow = it.hasVisualOverflow })
    }
    if (overflow) TextButton({ expanded = !expanded }) { Text(if (expanded) "收起" else "展开全文") }
}

private fun trimLinkPunctuation(value: String): String {
    var depth = 0
    var end = 0
    for ((index, char) in value.withIndex()) {
        when (char) {
            '(' -> depth++
            ')' -> if (depth > 0) depth-- else continue
            '.', ',', '!', '?' -> continue
        }
        end = index + 1
    }
    return value.take(end)
}

fun Context.copyText(text: String) {
    getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("Web Clipboard", text))
    if (Build.VERSION.SDK_INT < 33) Toast.makeText(this, "已复制", Toast.LENGTH_SHORT).show()
}

@Composable
private fun RemoteImage(source: String, userId: String, images: ImageLoader, label: String, modifier: Modifier) {
    val context = LocalContext.current
    val request = remember(source, userId) {
        // 原图 URL 不包含用户 ID，磁盘缓存须区分同一服务器上的不同账号。
        ImageRequest.Builder(context).data(source).diskCacheKey("$userId\n$source").build()
    }
    SubcomposeAsyncImage(
        model = request, imageLoader = images, contentDescription = label, modifier = modifier,
        contentScale = ContentScale.Fit,
        loading = { Box(contentAlignment = Alignment.Center) { CircularProgressIndicator(Modifier.size(28.dp)) } },
        error = { Box(contentAlignment = Alignment.Center) { Text("无法预览图片") } }
    )
}

@Composable
fun ImagePreview(
    image: Content.Image, images: ImageLoader, home: HomeState,
    onSave: () -> Unit, onShare: () -> Unit, onClose: () -> Unit
) {
    Dialog(onDismissRequest = onClose, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(Modifier.fillMaxSize(), color = Color(0xFF101114), contentColor = Color.White) {
            Column {
                Row(Modifier.fillMaxWidth().padding(8.dp), verticalAlignment = Alignment.CenterVertically) {
                    IconButton(onClose) { Icon(Icons.Outlined.Close, "关闭") }
                    Text("原图", Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
                    IconButton(onShare, enabled = home.transferLabel == null) { Icon(Icons.Outlined.Share, "转发原图") }
                    IconButton(onSave, enabled = home.transferLabel == null) { Icon(painterResource(R.drawable.ic_download), "保存到相册") }
                }
                var zoom by remember { mutableFloatStateOf(1f) }
                var offset by remember { mutableStateOf(Offset.Zero) }
                var bounds by remember { mutableStateOf(IntSize.Zero) }
                fun clamp(pan: Offset): Offset {
                    val x = bounds.width * (zoom - 1) / 2
                    val y = bounds.height * (zoom - 1) / 2
                    return Offset(pan.x.coerceIn(-x, x), pan.y.coerceIn(-y, y))
                }
                val transform = rememberTransformableState { scale, pan, _ ->
                    zoom = (zoom * scale).coerceIn(1f, 5f)
                    offset = clamp(offset + pan)
                }
                Box(Modifier.fillMaxWidth().weight(1f).clip(RectangleShape)
                    .onSizeChanged { bounds = it; offset = clamp(offset) }
                    .transformable(transform)) {
                    RemoteImage(image.original.toString(), home.api.account.userId, images, "原图",
                        Modifier.fillMaxSize().graphicsLayer {
                            scaleX = zoom
                            scaleY = zoom
                            translationX = offset.x
                            translationY = offset.y
                        })
                }
                TransferBar(home)
            }
        }
    }
}
