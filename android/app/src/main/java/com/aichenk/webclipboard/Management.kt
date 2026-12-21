package com.aichenk.webclipboard

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import kotlinx.coroutines.launch

@Composable
fun ActionDialog(
    title: String, confirm: String, close: () -> Unit,
    valid: Boolean = true, destructive: Boolean = false,
    success: () -> Unit = close, submit: suspend () -> Unit,
    content: @Composable ColumnScope.() -> Unit
) {
    val scope = rememberCoroutineScope()
    var saving by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    AlertDialog(
        onDismissRequest = { if (!saving) close() },
        title = { Text(title) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()),
                    verticalArrangement = Arrangement.spacedBy(10.dp), content = content)
                if (saving) LinearProgressIndicator(Modifier.fillMaxWidth())
                error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            }
        },
        confirmButton = {
            TextButton({
                saving = true
                error = null
                scope.launch {
                    reportFailure({ error = it }) {
                        submit()
                        success()
                    }
                    saving = false
                }
            }, enabled = valid && !saving) {
                if (destructive) Text(confirm, color = MaterialTheme.colorScheme.error) else Text(confirm)
            }
        },
        dismissButton = { TextButton(close, enabled = !saving) { Text("取消") } }
    )
}

@Composable
fun ManagementPage(
    title: String, close: () -> Unit, refresh: () -> Unit,
    content: @Composable ColumnScope.() -> Unit
) {
    Dialog(close, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
            Box(Modifier.safeDrawingPadding().imePadding(), contentAlignment = Alignment.TopCenter) {
                Column(Modifier.widthIn(max = 720.dp).fillMaxSize().padding(horizontal = 16.dp)) {
                    Row(Modifier.fillMaxWidth().padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text(title, Modifier.weight(1f), style = MaterialTheme.typography.headlineSmall)
                        IconButton(refresh) { Icon(Icons.Outlined.Refresh, "刷新") }
                        IconButton(close) { Icon(Icons.Outlined.Close, "关闭") }
                    }
                    content()
                }
            }
        }
    }
}

@Composable
fun GroupManager(home: HomeState, close: () -> Unit) {
    var edit by remember { mutableStateOf<Group?>(null) }
    var creating by remember { mutableStateOf(false) }
    var deleting by remember { mutableStateOf<Group?>(null) }
    var reordering by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    val groups = home.groups
    fun reorder(index: Int, to: Int) {
        val ids = groups.map { it.id }.toMutableList()
        ids.add(to, ids.removeAt(index))
        reordering = true
        error = null
        scope.launch {
            reportFailure({ error = it }) { home.applyGroups(home.api.reorderGroups(ids)) }
            reordering = false
        }
    }

    ManagementPage("分组管理", close, { error = null; home.refresh() }) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text("主页标签按以下顺序显示。标记 ∞ 的分组不会自动清理消息。")
            (error ?: home.error)?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            if (reordering || home.busy) LinearProgressIndicator(Modifier.fillMaxWidth())
            groups.forEachIndexed { index, group ->
                Surface(shape = MaterialTheme.shapes.large) {
                    Row(Modifier.fillMaxWidth().padding(start = 14.dp, end = 4.dp, top = 6.dp, bottom = 6.dp),
                        verticalAlignment = Alignment.CenterVertically) {
                        Text(group.label, Modifier.weight(1f), maxLines = 3, overflow = TextOverflow.Ellipsis,
                            style = MaterialTheme.typography.titleMedium)
                        IconButton({ reorder(index, index - 1) }, enabled = !reordering && index > 0) {
                            Icon(Icons.Outlined.KeyboardArrowUp, "上移")
                        }
                        IconButton({ reorder(index, index + 1) }, enabled = !reordering && index < groups.lastIndex) {
                            Icon(Icons.Outlined.KeyboardArrowDown, "下移")
                        }
                        Box {
                            var expanded by remember { mutableStateOf(false) }
                            IconButton({ expanded = true }, enabled = !reordering) { Icon(Icons.Outlined.MoreVert, "分组操作") }
                            DropdownMenu(expanded, { expanded = false }) {
                                DropdownMenuItem({ Text("编辑分组") }, { expanded = false; edit = group })
                                DropdownMenuItem({ Text("删除分组", color = MaterialTheme.colorScheme.error) },
                                    { expanded = false; deleting = group })
                            }
                        }
                    }
                }
            }
            Button({ creating = true }, Modifier.fillMaxWidth(),
                enabled = !reordering && groups.size < home.maxGroups) {
                Text("新建分组 · ${groups.size} / ${home.maxGroups}")
            }
        }
    }
    if (creating || edit != null) {
        GroupEditor(home, edit) { creating = false; edit = null }
    }
    deleting?.let { group ->
        ActionDialog("删除「${group.name}」？", "删除", { deleting = null }, destructive = true,
            submit = { home.applyGroups(home.api.deleteGroup(group.id)) }) {
            Text("组内消息会移到未分组，关联的收文件链接会关闭。未收藏的消息将按原发送时间计算过期。")
            if (group.id == home.shareGroup?.id) {
                Text("这是系统分享的默认分组。删除后需在设置里重新选择目标，才能从其他应用分享。",
                    color = MaterialTheme.colorScheme.error)
            }
        }
    }
}

@Composable
fun GroupEditor(home: HomeState, group: Group?, close: () -> Unit) {
    var name by remember { mutableStateOf(group?.name.orEmpty()) }
    var protect by remember { mutableStateOf(group?.neverExpire == true) }
    ActionDialog(if (group == null) "新建分组" else "编辑分组", "保存", close,
        valid = name.trim().length in 1..30,
        submit = { home.applyGroups(home.api.saveGroup(group?.id, name, protect)) }) {
        OutlinedTextField(name, { name = it }, Modifier.fillMaxWidth(), singleLine = true,
            label = { Text("分组名称") }, supportingText = { Text("${name.trim().length} / 30") },
            isError = name.trim().length > 30)
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("不自动过期", Modifier.weight(1f))
            Switch(protect, { protect = it })
        }
        if (group?.neverExpire == true && !protect) {
            Text("关闭后按原发送时间计算，已超期的未收藏消息会在下一轮清理时删除。")
        }
    }
}
