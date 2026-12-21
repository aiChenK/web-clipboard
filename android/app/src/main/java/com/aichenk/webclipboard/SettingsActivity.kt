package com.aichenk.webclipboard

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.compose.foundation.Image
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.net.toUri
import okhttp3.HttpUrl

class SettingsActivity : ComponentActivity() {
    private val model by viewModels<SettingsViewModel>()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent {
            ClipboardTheme {
                Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                    SettingsScreen(model, onOpen = { launchExternal(Intent(Intent.ACTION_VIEW, it.toString().toUri())) }) {
                        model.save {
                            setResult(RESULT_OK)
                            finish()
                        }
                    }
                }
            }
        }
    }
}

@Composable
fun ClipboardTheme(content: @Composable () -> Unit) {
    val colors = if (isSystemInDarkTheme()) {
        darkColorScheme(
            primary = Color(0xFFC0BDFF), onPrimary = Color(0xFF211B70),
            background = Color(0xFF17171B), surface = Color(0xFF24242B)
        )
    } else {
        lightColorScheme(
            primary = Color(0xFF4F46E5), background = Color(0xFFF3F2EE),
            surface = Color.White, onSurface = Color(0xFF17171B)
        )
    }
    MaterialTheme(colorScheme = colors, typography = clipboardTypography, content = content)
}

private val clipboardTypography = Typography().run {
    copy(
        headlineSmall = headlineSmall.copy(fontSize = 22.sp, lineHeight = 30.sp),
        titleLarge = titleLarge.copy(fontSize = 20.sp, lineHeight = 26.sp),
        titleMedium = titleMedium.copy(fontSize = 15.sp, lineHeight = 22.sp),
        titleSmall = titleSmall.copy(fontSize = 13.sp, lineHeight = 18.sp),
        bodyLarge = bodyLarge.copy(fontSize = 15.sp, lineHeight = 22.sp),
        bodyMedium = bodyMedium.copy(fontSize = 13.sp, lineHeight = 18.sp),
        bodySmall = bodySmall.copy(fontSize = 11.sp),
        labelLarge = labelLarge.copy(fontSize = 13.sp, lineHeight = 18.sp),
        labelMedium = labelMedium.copy(fontSize = 11.sp)
    )
}

@Composable
fun ClipboardTitle() {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Image(painterResource(R.drawable.ic_clipboard), null, Modifier.size(36.dp))
        Text("Web Clipboard", style = MaterialTheme.typography.headlineSmall,
            fontFamily = FontFamily.Serif, fontWeight = FontWeight.Bold)
    }
}

@Composable
private fun SettingsScreen(model: SettingsViewModel, onOpen: (HttpUrl) -> Unit, onSave: () -> Unit) {
    val mode = model.mode
    val groups = model.connection?.groups
    val enabled = !model.busy
    Column(
        Modifier.safeDrawingPadding().imePadding().verticalScroll(rememberScrollState()).padding(20.dp),
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        Column(Modifier.widthIn(max = 520.dp).fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(16.dp)) {
            ClipboardTitle()
            Text("连接你的 Web Clipboard 服务器，在手机和电脑之间收发文字、图片和文件。",
                style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Surface(shape = MaterialTheme.shapes.large) {
                Column(Modifier.padding(18.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Text("服务器连接", fontWeight = FontWeight.Bold)
                    OutlinedTextField(
                        model.address, model::editAddress, Modifier.fillMaxWidth(), enabled = enabled,
                        label = { Text("服务器地址") }, placeholder = { Text("https://clip.example.com") },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri), singleLine = true
                    )
                    if (model.address.trimStart().startsWith("http://", ignoreCase = true)) {
                        Text("HTTP 会明文传输密码和内容", color = MaterialTheme.colorScheme.error,
                            style = MaterialTheme.typography.bodySmall)
                    }
                    if (mode == AuthMode.MULTI) {
                        OutlinedTextField(
                            model.userId, model::editUser, Modifier.fillMaxWidth(), enabled = enabled,
                            label = { Text("用户名") }, singleLine = true
                        )
                    }
                    if (mode == AuthMode.MULTI || mode == AuthMode.SINGLE) {
                        var visible by remember { mutableStateOf(false) }
                        OutlinedTextField(
                            model.password, model::editPassword, Modifier.fillMaxWidth(), enabled = enabled,
                            label = { Text("访问密码") }, singleLine = true,
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                            visualTransformation = if (visible) VisualTransformation.None else PasswordVisualTransformation(),
                            trailingIcon = {
                                TextButton(onClick = { visible = !visible }) { Text(if (visible) "隐藏" else "显示") }
                            }
                        )
                    }
                    if (model.busy) LinearProgressIndicator(Modifier.fillMaxWidth())
                    model.error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
                    if (groups == null) {
                        Button({ model.connect() }, Modifier.fillMaxWidth(), enabled = enabled) {
                            Text(if (mode == null) "检测服务器" else "测试连接并获取分组")
                        }
                    } else {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text("已连接 · ${mode?.label}", Modifier.weight(1f), color = MaterialTheme.colorScheme.primary)
                            TextButton({ model.connect() }, enabled = enabled) { Text("刷新分组") }
                        }
                    }
                }
            }
            Surface(shape = MaterialTheme.shapes.large) {
                Column(Modifier.fillMaxWidth().padding(18.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("从其他应用分享", fontWeight = FontWeight.Bold)
                    var expanded by remember { mutableStateOf(false) }
                    Box {
                        OutlinedButton({ expanded = true }, Modifier.fillMaxWidth(), enabled = enabled && groups != null) {
                            Text("默认分组 · ${model.group?.label ?: "未分组"}")
                        }
                        DropdownMenu(expanded, { expanded = false }) {
                            for (option in listOf(null) + groups.orEmpty()) {
                                DropdownMenuItem(
                                    text = { Text(option?.label ?: "未分组") },
                                    onClick = { model.group = option; expanded = false }
                                )
                            }
                        }
                    }
                    Option("分享后自动发送", model.autoSend, enabled && groups != null) { model.autoSend = it }
                    Option("成功后自动返回", model.autoClose, enabled && groups != null) { model.autoClose = it }
                }
            }
            if (groups != null) {
                Button(onSave, Modifier.fillMaxWidth().heightIn(min = 48.dp), enabled = enabled) {
                    Text("保存设置")
                }
            }
            model.saved?.let { config ->
                TextButton({ onOpen(config.account.server) }, Modifier.align(Alignment.CenterHorizontally)) {
                    Text("打开已保存的网页版 · ${config.account.server.host}")
                }
            }
        }
    }
    if (model.confirmHttp) {
        AlertDialog(
            onDismissRequest = { model.confirmHttp = false },
            title = { Text("使用未加密的 HTTP？") },
            text = { Text("连接至 ${model.address} 时，密码、文字和文件将明文传输。请仅在可信网络中使用。") },
            confirmButton = { TextButton({ model.connect(acceptHttp = true) }) { Text("继续连接") } },
            dismissButton = { TextButton({ model.confirmHttp = false }) { Text("取消") } }
        )
    }
}

@Composable
private fun Option(label: String, value: Boolean, enabled: Boolean, change: (Boolean) -> Unit) {
    Row(
        Modifier.fillMaxWidth().toggleable(value, enabled, Role.Switch, onValueChange = change),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(label, Modifier.weight(1f))
        Switch(value, null, enabled = enabled)
    }
}
