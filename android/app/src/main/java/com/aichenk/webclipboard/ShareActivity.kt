package com.aichenk.webclipboard

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.viewModels
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay

class ShareActivity : ComponentActivity() {
    private val model by viewModels<ShareViewModel>()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        model.start(intent, restored = savedInstanceState != null)
        setContent {
            ClipboardTheme {
                val settings = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) {
                    if (it.resultCode == RESULT_OK) {
                        model.loadSettings(allowAutoSend = model.stage == ShareStage.NEED_SETTINGS)
                    }
                }
                BackHandler { closeShare() }
                LaunchedEffect(model.stage) {
                    if (model.stage == ShareStage.DONE && model.config?.autoClose == true) {
                        delay(1200)
                        finish()
                    }
                }
                Box(Modifier.fillMaxSize().safeDrawingPadding().padding(24.dp), contentAlignment = Alignment.Center) {
                    ShareCard(
                        model, onSettings = { settings.launch(Intent(this@ShareActivity, SettingsActivity::class.java)) },
                        onClose = ::closeShare,
                        onOpen = {
                            val home = Intent(this@ShareActivity, MainActivity::class.java)
                            home.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or
                                Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                            startActivity(home)
                            finish()
                        }
                    )
                }
            }
        }
    }

    private fun closeShare() {
        model.cancel()
        finish()
    }
}

@Composable
private fun ShareCard(model: ShareViewModel, onSettings: () -> Unit, onClose: () -> Unit, onOpen: () -> Unit) {
    val stage = model.stage
    Surface(
        shape = MaterialTheme.shapes.extraLarge,
        modifier = Modifier.widthIn(max = 380.dp).fillMaxWidth()
    ) {
        Column(Modifier.padding(22.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
            ClipboardTitle()
            model.config?.let { config ->
                val account = config.account
                val destination = listOfNotNull(
                    account.server.host, account.userId.ifEmpty { null }, config.group?.label ?: "未分组"
                )
                Text(destination.joinToString(" · "), color = MaterialTheme.colorScheme.onSurfaceVariant,
                    style = MaterialTheme.typography.bodySmall, maxLines = 2, overflow = TextOverflow.Ellipsis)
            }
            Text(
                when (stage) {
                    ShareStage.LOADING -> "正在读取分享内容…"
                    ShareStage.INVALID -> "无法分享"
                    ShareStage.NEED_SETTINGS -> "首次发送前，请先连接服务器"
                    ShareStage.READY -> "待发送 ${model.total - model.sent} 项"
                    ShareStage.SENDING -> "正在发送 · 已完成 ${model.sent} / ${model.total}"
                    ShareStage.FAILED -> "已发送 ${model.sent} 项，${model.total - model.sent} 项失败"
                    ShareStage.DONE -> "已成功发送 ${model.sent} 项"
                }, fontWeight = FontWeight.Bold
            )
            if (stage == ShareStage.READY || stage == ShareStage.SENDING || model.error != null) {
                Text(
                    model.error ?: model.description,
                    Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()),
                    color = if (model.error != null) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface,
                    style = MaterialTheme.typography.bodyMedium
                )
            }
            if (stage == ShareStage.SENDING || stage == ShareStage.LOADING) {
                val value = model.percent
                if (stage == ShareStage.LOADING || value == null) {
                    LinearProgressIndicator(Modifier.fillMaxWidth())
                } else {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        LinearProgressIndicator({ value / 100f }, Modifier.weight(1f))
                        Text("$value%", style = MaterialTheme.typography.labelMedium)
                    }
                }
            }
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End, verticalAlignment = Alignment.CenterVertically) {
                TextButton(onClick = onClose) {
                    Text(when (stage) {
                        ShareStage.SENDING -> "取消上传"
                        ShareStage.READY, ShareStage.LOADING -> "取消"
                        else -> "关闭"
                    })
                }
                when (stage) {
                    ShareStage.NEED_SETTINGS -> Button(onSettings) { Text("设置服务器") }
                    ShareStage.READY, ShareStage.FAILED -> {
                        TextButton(onSettings) { Text("设置") }
                        Button(model::send) { Text(if (stage == ShareStage.FAILED) "重试失败项" else "发送") }
                    }
                    ShareStage.DONE -> TextButton(onOpen) { Text("查看剪贴板") }
                    else -> Unit
                }
            }
        }
    }
}
