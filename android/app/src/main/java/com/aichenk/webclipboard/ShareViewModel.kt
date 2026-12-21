package com.aichenk.webclipboard

import android.app.Application
import android.content.Intent
import android.text.format.Formatter
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

enum class ShareStage { LOADING, INVALID, NEED_SETTINGS, READY, SENDING, FAILED, DONE }

class ShareViewModel(app: Application) : AndroidViewModel(app) {
    private val store = SettingsStore(app)
    private val resolver = app.contentResolver
    private var pending = emptyList<SharedItem>()
    var stage by mutableStateOf(ShareStage.LOADING)
        private set
    var config by mutableStateOf<Settings?>(null)
        private set
    var total by mutableIntStateOf(0)
        private set
    var sent by mutableIntStateOf(0)
        private set
    var description by mutableStateOf("")
        private set
    var percent by mutableStateOf<Int?>(null)
        private set
    var error by mutableStateOf<String?>(null)
        private set

    fun start(intent: Intent, restored: Boolean) {
        if (pending.isNotEmpty() || stage != ShareStage.LOADING) return
        pending = readShare(intent)
        if (pending.isEmpty()) {
            stage = ShareStage.INVALID
            error = "未收到可读取的文件或文字，请从原应用重新分享"
            return
        }
        total = pending.size
        loadSettings(allowAutoSend = !restored)
    }

    fun loadSettings(allowAutoSend: Boolean) {
        stage = ShareStage.LOADING
        error = null
        viewModelScope.launch {
            reportFailure({ error = it; stage = ShareStage.NEED_SETTINGS }) {
                val settings = store.load()
                config = settings
                if (settings == null) {
                    stage = ShareStage.NEED_SETTINGS
                } else if (allowAutoSend && settings.autoSend) {
                    send()
                } else {
                    val names = pending.map { item ->
                        when (item) {
                            is SharedItem.Text -> item.content
                            is SharedItem.Attachment -> {
                                var name = "无法读取文件"
                                reportFailure({ name = it }) { name = resolver.describe(item).label() }
                                name
                            }
                        }
                    }
                    description = names.joinToString("\n")
                    stage = ShareStage.READY
                }
            }
        }
    }

    fun send() {
        if (stage == ShareStage.SENDING) return
        val settings = checkNotNull(config)
        val api = ClipboardApi(settings.account)
        stage = ShareStage.SENDING
        error = null
        viewModelScope.launch {
            val failed = mutableListOf<SharedItem>()
            val errors = mutableListOf<String>()
            for ((index, item) in pending.withIndex()) {
                ensureActive()
                percent = null
                description = if (item is SharedItem.Text) "文字" else "文件 ${index + 1}"
                reportFailure({ reason ->
                    failed.add(item)
                    errors.add("$description · $reason")
                }) {
                    when (item) {
                        is SharedItem.Text -> api.sendText(item.content, settings.group)
                        is SharedItem.Attachment -> {
                            val file = resolver.describe(item)
                            description = file.label()
                            api.sendFile(resolver, file, settings.group) { percent = it }
                        }
                    }
                    sent++
                }
            }
            pending = failed
            if (failed.isEmpty()) {
                stage = ShareStage.DONE
            } else {
                error = errors.joinToString("\n")
                stage = ShareStage.FAILED
            }
        }
    }

    fun cancel() {
        viewModelScope.cancel()
    }

    private fun SharedFile.label(): String =
        if (size == null) name else "$name · ${Formatter.formatFileSize(getApplication(), size)}"
}
