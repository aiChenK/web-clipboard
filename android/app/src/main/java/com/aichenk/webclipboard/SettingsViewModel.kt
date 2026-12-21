package com.aichenk.webclipboard

import android.app.Application
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.launch
import okhttp3.HttpUrl

data class Connection(val account: Account, val groups: List<Group>)

class SettingsViewModel(app: Application) : AndroidViewModel(app) {
    private val store = SettingsStore(app)
    var address by mutableStateOf("")
        private set
    var mode by mutableStateOf<AuthMode?>(null)
        private set
    var userId by mutableStateOf("")
        private set
    var password by mutableStateOf("")
        private set
    var connection by mutableStateOf<Connection?>(null)
        private set
    var group by mutableStateOf<Group?>(null)
    var autoSend by mutableStateOf(true)
    var autoClose by mutableStateOf(true)
    var busy by mutableStateOf(true)
        private set
    var error by mutableStateOf<String?>(null)
        private set
    var saved by mutableStateOf<Settings?>(null)
        private set
    var confirmHttp by mutableStateOf(false)
    private var approvedHttp: HttpUrl? = null

    init {
        runAction {
            val config = store.load() ?: return@runAction
            saved = config
            address = config.account.server.toString()
            if (!config.account.server.isHttps) approvedHttp = config.account.server
            userId = config.account.userId
            password = config.account.password
            mode = when {
                userId.isNotEmpty() -> AuthMode.MULTI
                password.isNotEmpty() -> AuthMode.SINGLE
                else -> AuthMode.PUBLIC
            }
            group = config.group
            autoSend = config.autoSend
            autoClose = config.autoClose
        }
    }

    fun editAddress(value: String) {
        address = value
        mode = null
        editUser("")
        password = ""
    }

    fun editUser(value: String) {
        userId = value
        group = null
        connection = null
        error = null
    }

    fun editPassword(value: String) {
        password = value
        connection = null
        error = null
    }

    fun connect(acceptHttp: Boolean = false) {
        val server = parseServer(address)
        if (server == null) {
            error = "请输入服务器地址，不要包含账号、密码或查询参数"
            return
        }
        if (!server.isHttps && server != approvedHttp) {
            if (!acceptHttp) {
                confirmHttp = true
                return
            }
            approvedHttp = server
        }
        confirmHttp = false
        connection = null
        runAction {
            address = server.toString()
            val detected = ClipboardApi(Account(server)).authMode()
            if (mode != detected) {
                mode = detected
                editUser("")
                password = ""
                if (detected != AuthMode.PUBLIC) return@runAction
            }
            if (detected == AuthMode.MULTI && userId.isBlank()) {
                error = "请输入用户名"
                return@runAction
            }
            if (detected != AuthMode.PUBLIC && password.isEmpty()) {
                error = "请输入访问密码"
                return@runAction
            }
            if (userId.trim().any { it !in '!'..'~' } ||
                password != password.trim() || password.any { it !in ' '..'~' }) {
                error = "当前服务端通过请求头认证，用户名和密码需为可打印的 ASCII 字符，密码首尾不能有空格"
                return@runAction
            }
            val account = Account(server, userId.trim(), password)
            val available = ClipboardApi(account).connect()
            connection = Connection(account, available)
            val selected = group
            if (selected != null) {
                group = available.find { it.id == selected.id }
                if (group == null) error = "原分组已删除，请确认新的默认分组后保存"
            }
        }
    }

    fun save(onSaved: () -> Unit) = runAction {
        val config = Settings(checkNotNull(connection).account, group, autoSend, autoClose)
        store.save(config)
        saved = config
        onSaved()
    }

    private fun runAction(action: suspend () -> Unit) {
        busy = true
        error = null
        viewModelScope.launch {
            reportFailure({ error = it }, action)
            busy = false
        }
    }
}
