package com.aichenk.webclipboard

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp

sealed interface Tool {
    data object Groups : Tool
    data object Shares : Tool
    data object Collections : Tool
    data object Cache : Tool
    data class Remark(val message: Message) : Tool
    data class Share(val message: Message) : Tool
    data class ConfirmMove(val message: Message, val target: Group?) : Tool
    data class Apply(val action: BatchAction, val items: List<Message>) : Tool
}

@Composable
fun SearchBar(home: HomeState, close: () -> Unit) {
    val query = home.filters
    val focus = remember { FocusRequester() }
    val keyboard = LocalFocusManager.current
    LaunchedEffect(Unit) { focus.requestFocus() }
    Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 6.dp, top = 6.dp),
        verticalAlignment = Alignment.CenterVertically) {
        OutlinedTextField(
            query.keyword, { home.select(home.feed, query.copy(keyword = it)) },
            Modifier.weight(1f).focusRequester(focus), singleLine = true,
            placeholder = { Text("搜索正文、文件名、备注") },
            leadingIcon = { Icon(Icons.Outlined.Search, null) },
            trailingIcon = if (query.keyword.isEmpty()) null else {
                { IconButton({ home.select(home.feed, query.copy(keyword = "")) }) { Icon(Icons.Outlined.Clear, "清除关键词") } }
            },
            shape = MaterialTheme.shapes.large,
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
            keyboardActions = KeyboardActions(onSearch = { keyboard.clearFocus() })
        )
        TextButton(close) { Text("取消") }
    }
    Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        FilterMenu(query.category, Category.entries, { it.label }) {
            home.select(home.feed, query.copy(category = it))
        }
        if (home.feed !is Feed.Received) {
            FilterMenu(query.source, Source.entries, { it.label }) {
                home.select(home.feed, query.copy(source = it))
            }
        }
        Text(if (home.busy) "搜索中…" else "${home.total} 条", style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
private fun <T> FilterMenu(current: T, options: List<T>, label: (T) -> String, select: (T) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box {
        FilterChip(current != options.first(), { open = true }, label = { Text(label(current)) },
            trailingIcon = { Icon(Icons.Outlined.ArrowDropDown, null) })
        DropdownMenu(open, { open = false }) {
            options.forEach { option ->
                DropdownMenuItem({ Text(label(option)) }, { open = false; select(option) },
                    trailingIcon = { if (current == option) Icon(Icons.Outlined.Check, null) })
            }
        }
    }
}

@Composable
fun SelectionHeader(home: HomeState) {
    Row(Modifier.fillMaxWidth().padding(8.dp), verticalAlignment = Alignment.CenterVertically) {
        IconButton(home::clearSelection) { Icon(Icons.Outlined.Close, "退出多选") }
        Text("已选 ${home.selected.size} 条", Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
        TextButton(home::selectLoaded, enabled = home.selected.size < home.messages.size) { Text("全选已加载") }
    }
}

@Composable
fun SelectionActions(home: HomeState, open: (Tool) -> Unit) {
    val items = home.messages.filter { it.id in home.selected }
    Surface(tonalElevation = 3.dp) {
        Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 8.dp),
            horizontalArrangement = Arrangement.SpaceEvenly) {
            for (action in BatchAction.entries) {
                if (action == BatchAction.FAVORITE && items.all { it.favorite }) continue
                if (action == BatchAction.UNFAVORITE && items.none { it.favorite }) continue
                TextButton({ open(Tool.Apply(action, items)) }) {
                    Text(action.label, color = if (action == BatchAction.DELETE) MaterialTheme.colorScheme.error
                        else MaterialTheme.colorScheme.primary)
                }
            }
        }
    }
}

@Composable
fun RemarkDialog(home: HomeState, message: Message, close: () -> Unit) {
    var text by remember { mutableStateOf(message.remark) }
    ActionDialog("编辑备注", "保存", close, valid = text.trim() != message.remark && text.length <= 500,
        submit = { home.editRemark(message.id, text) }) {
        OutlinedTextField(text, { text = it }, Modifier.fillMaxWidth(), minLines = 3, maxLines = 6,
            placeholder = { Text("留空可清除备注") }, isError = text.length > 500,
            supportingText = { Text("${text.length} / 500") })
    }
}

@Composable
fun MessageActionDialog(home: HomeState, tool: Tool.Apply, close: () -> Unit) {
    val items = tool.items
    val action = tool.action
    val moving = action == BatchAction.MOVE
    val deleting = action == BatchAction.DELETE
    val favorites = items.count { it.favorite }
    val fromProtected = items.any { item ->
        !item.favorite && home.groups.any { it.id == item.groupId && it.neverExpire }
    }
    var targetId by remember { mutableStateOf<String?>(null) }
    var chosen by remember { mutableStateOf(false) }
    val target = home.groups.find { it.id == targetId }
    val valid = !moving || (chosen && (targetId == null || target != null) && items.any { it.groupId != targetId })
    val title = when (action) {
        BatchAction.MOVE -> "移动 ${items.size} 条消息"
        BatchAction.DELETE -> "删除 ${items.size} 条消息？"
        BatchAction.FAVORITE -> "收藏 ${items.size - favorites} 条消息？"
        BatchAction.UNFAVORITE -> "取消 $favorites 条消息的收藏？"
    }
    ActionDialog(title, action.label, close, valid = valid, destructive = deleting,
        submit = { home.applyAction(action, items, targetId) }) {
        if (moving) {
            GroupPicker(home.groups, targetId, chosen) { targetId = it; chosen = true }
            if (chosen && fromProtected && target?.neverExpire != true) {
                Text("移出受保护分组后，未收藏的消息将按原发送时间恢复自动过期。")
            }
        } else if (deleting) {
            Text("其中 $favorites 条已收藏。所有设备上的消息和附件都会删除，关联分享链接也会失效。此操作无法撤销。")
        } else if (action == BatchAction.UNFAVORITE) {
            Text("普通分组和未分组中的消息将按原发送时间恢复自动过期。")
        } else {
            Text("收藏的消息会保留在原分组，并免于自动清理。")
        }
    }
}

@Composable
fun GroupPicker(groups: List<Group>, id: String?, chosen: Boolean = true, select: (String?) -> Unit) {
    var expanded by remember { mutableStateOf(false) }
    val label = when {
        !chosen -> "请选择分组"
        id == null -> "未分组"
        else -> groups.find { it.id == id }?.label ?: "分组已删除，请重新选择"
    }
    Box {
        OutlinedButton({ expanded = true }, Modifier.fillMaxWidth()) {
            Text(label, Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
            Icon(Icons.Outlined.ArrowDropDown, null)
        }
        GroupMenu(groups, id, expanded, { expanded = false }, chosen) { select(it?.id) }
    }
}

@Composable
fun GroupMenu(
    groups: List<Group>, id: String?, expanded: Boolean, dismiss: () -> Unit,
    chosen: Boolean = true, select: (Group?) -> Unit
) {
    DropdownMenu(expanded, dismiss) {
        for (group in listOf(null) + groups) {
            DropdownMenuItem({ Text(group?.label ?: "未分组") }, { dismiss(); select(group) },
                trailingIcon = { if (chosen && group?.id == id) Icon(Icons.Outlined.Check, null) })
        }
    }
}
