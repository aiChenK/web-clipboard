package com.aichenk.webclipboard

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp

@Composable
fun CreateLink(
    home: HomeState, message: Message?, previous: CollectionRecord?, close: () -> Unit,
    onCreated: () -> Unit = {}
) {
    val receiving = message == null
    val title = when {
        !receiving -> "创建分享链接"
        previous != null -> "重新创建收文件链接"
        else -> "创建收文件链接"
    }
    var policy by remember { mutableStateOf<LinkPolicy?>(null) }
    var failure by remember { mutableStateOf<String?>(null) }
    var attempt by remember { mutableIntStateOf(0) }
    var created by remember { mutableStateOf<Link?>(null) }
    LaunchedEffect(attempt) {
        failure = null
        reportFailure({ failure = it }) { policy = home.api.linkPolicy(receiving) }
    }
    val config = policy
    val result = created
    when {
        result != null -> AlertDialog(
            onDismissRequest = close,
            title = { Text(if (receiving) "收文件链接已创建" else "分享链接已创建") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    SelectionContainer { Text(result.url, color = MaterialTheme.colorScheme.primary) }
                    Text("${formatDate(result.expiresAt)} 到期")
                    if (result.hasPassword) Text("请另行告知对方访问密码。")
                    LinkButtons(result)
                }
            },
            confirmButton = { TextButton(close) { Text("完成") } }
        )
        config == null || !config.enabled -> AlertDialog(
            onDismissRequest = close, title = { Text(title) },
            text = {
                when {
                    failure != null -> Text(failure.orEmpty(), color = MaterialTheme.colorScheme.error)
                    config == null -> LinearProgressIndicator(Modifier.fillMaxWidth())
                    else -> Text(if (receiving) "管理员已关闭收文件。" else "管理员已禁止新建分享。")
                }
            },
            confirmButton = { TextButton(close) { Text("关闭") } },
            dismissButton = { if (failure != null) TextButton({ attempt++ }) { Text("重试") } }
        )
        else -> LinkForm(home, title, config, message, previous?.options, close) {
            created = it
            onCreated()
        }
    }
}

@Composable
private fun LinkForm(
    home: HomeState, title: String, config: LinkPolicy, message: Message?, previous: CollectionOptions?,
    close: () -> Unit, created: (Link) -> Unit
) {
    val limits = config.limits
    var name by remember { mutableStateOf(previous?.name.orEmpty()) }
    var description by remember { mutableStateOf(previous?.description.orEmpty()) }
    var groupId by remember { mutableStateOf(if (previous == null) home.destination?.id else previous.groupId) }
    var hours by remember { mutableStateOf((previous?.hours ?: config.defaultHours).coerceAtMost(config.maxHours).toString()) }
    var files by remember { mutableStateOf(limits?.let { (previous?.maxFiles ?: it.files).coerceAtMost(it.files).toString() }.orEmpty()) }
    var size by remember { mutableStateOf(limits?.let { (previous?.maxSizeMiB ?: it.sizeMiB).coerceAtMost(it.sizeMiB).toString() }.orEmpty()) }
    var password by remember { mutableStateOf("") }
    var visible by remember { mutableStateOf(false) }
    val hoursValue = hours.toLongOrNull()
    val filesValue = files.toLongOrNull()
    val sizeValue = size.toLongOrNull()
    val validName = name.trim().let { it.codePointCount(0, it.length) <= 30 }
    val validDescription = description.trim().let { it.codePointCount(0, it.length) <= 200 }
    val validCollection = limits == null || (validName && validDescription &&
        (groupId == null || home.groups.any { it.id == groupId }) &&
        filesValue != null && filesValue in 1..limits.files && sizeValue != null && sizeValue in 1..limits.sizeMiB)
    // 旧版分享页直接通过 HTTP 请求头传递密码。
    val compatiblePassword = message == null || config.supportsShareToken || password.all {
        it == '\t' || it in ' '..'~' || it in '\u0080'..'\u00ff'
    }
    val valid = compatiblePassword && validCollection && hoursValue != null && hoursValue in 1..config.maxHours &&
        (!config.passwordRequired || password.isNotBlank())
    ActionDialog(title, "创建链接", close, valid = valid, success = {}, submit = {
        val duration = checkNotNull(hoursValue)
        val link = if (message != null) home.api.createShare(message.id, duration, password)
        else home.api.createCollection(CollectionOptions(name, description, groupId, duration,
            checkNotNull(filesValue), checkNotNull(sizeValue)), password)
        created(link)
    }) {
        if (message != null) {
            Text(message.summary(), maxLines = 3, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyMedium)
            Text("持有链接${if (password.isNotBlank()) "和密码" else ""}的人可以查看这条消息。",
                color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        if (limits != null) {
            if (home.api.account.password.isEmpty()) {
                Text("主页无需密码。能打开主页的人都可以查看和管理收到的内容。", color = MaterialTheme.colorScheme.error)
            }
            if (previous != null) Text("新链接使用当前站点的上限，原密码不会沿用。")
            OutlinedTextField(name, { name = it }, Modifier.fillMaxWidth(), singleLine = true,
                label = { Text("名称（选填，最多 30 字）") }, isError = !validName)
            OutlinedTextField(description, { description = it }, Modifier.fillMaxWidth(), maxLines = 4,
                label = { Text("说明（选填，最多 200 字）") }, isError = !validDescription)
            Text("接收分组", style = MaterialTheme.typography.labelLarge)
            GroupPicker(home.groups, groupId) { groupId = it }
            LimitField("收取数量（项）", files, limits.files) { files = it }
            LimitField("总容量（MiB）", size, limits.sizeMiB) { size = it }
            Text("每条文字、每张图片或每个文件计 1 项。单文件上限 ${limits.singleFileMiB} MiB，最多同时启用 ${limits.active} 条链接。",
                style = MaterialTheme.typography.bodySmall)
        }
        LimitField("有效期（小时）", hours, config.maxHours) { hours = it }
        OutlinedTextField(password, { password = it }, Modifier.fillMaxWidth(), singleLine = true,
            label = { Text(if (config.passwordRequired) "访问密码（必填）" else "访问密码（选填）") },
            isError = !compatiblePassword,
            supportingText = if (compatiblePassword) null else {
                { Text("密码含有分享页不支持的字符，请改用英文字母、数字或半角符号。") }
            },
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
            visualTransformation = if (visible) VisualTransformation.None else PasswordVisualTransformation(),
            trailingIcon = { TextButton({ visible = !visible }) { Text(if (visible) "隐藏" else "显示") } })
    }
}

@Composable
private fun LimitField(label: String, value: String, max: Long, change: (String) -> Unit) {
    val number = value.toLongOrNull()
    OutlinedTextField(value, change, Modifier.fillMaxWidth(), singleLine = true,
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
        label = { Text(label) }, supportingText = { Text("1 至 $max") },
        isError = number == null || number !in 1..max)
}

fun Message.summary() = when (val value = content) {
    is Content.Text -> value.value.take(160)
    is Content.Image -> value.name ?: "图片"
    is Content.File -> value.name
}
