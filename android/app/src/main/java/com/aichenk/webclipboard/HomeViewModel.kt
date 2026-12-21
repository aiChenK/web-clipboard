package com.aichenk.webclipboard

import android.app.Application
import android.content.Intent
import android.net.Uri
import android.widget.Toast
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancelChildren
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch

class HomeViewModel(private val app: Application) : AndroidViewModel(app) {
    private val store = SettingsStore(app)
    var home by mutableStateOf<HomeState?>(null)
        private set

    suspend fun foreground(openSettings: () -> Unit) {
        var settings: Settings? = null
        reportFailure({ Toast.makeText(app, it, Toast.LENGTH_LONG).show() }) { settings = store.load() }
        val account = settings?.account
        if (account == null || home?.api?.account != account) {
            viewModelScope.coroutineContext.cancelChildren()
            home = account?.let { HomeState(app, viewModelScope, ClipboardApi(it)) }
        }
        val current = home ?: return openSettings()
        current.sync(settings?.group)
    }
}

enum class ConnectionStatus(val label: String) {
    CONNECTING("连接中"), ONLINE("实时同步"), OFFLINE("实时连接已断开")
}

class HomeState(private val app: Application, private val scope: CoroutineScope, val api: ClipboardApi) {
    private val reconnect = MutableStateFlow(0)
    private var loading: Job? = null
    private var pendingRefresh: Job? = null
    private var transfer: Job? = null
    private var historyExpanded = false
    var status by mutableStateOf(ConnectionStatus.CONNECTING)
        private set
    var groups by mutableStateOf(emptyList<Group>())
        private set
    var maxGroups by mutableIntStateOf(0)
        private set
    var shareGroup by mutableStateOf<Group?>(null)
        private set
    var feed by mutableStateOf<Feed>(Feed.All)
        private set
    var filters by mutableStateOf(Filters())
        private set
    var total by mutableIntStateOf(0)
        private set
    var counts by mutableStateOf<MessageCounts?>(null)
        private set
    var selected by mutableStateOf(emptySet<String>())
        private set
    var messages by mutableStateOf(emptyList<Message>())
        private set
    var hasMore by mutableStateOf(false)
        private set
    var busy by mutableStateOf(false)
        private set
    var error by mutableStateOf<String?>(null)
        private set
    var draft by mutableStateOf("")
    var transferLabel by mutableStateOf<String?>(null)
        private set
    var progress by mutableStateOf<Int?>(null)
        private set
    var openIntent by mutableStateOf<Intent?>(null)
    var pendingSave by mutableStateOf<Message?>(null)
    val destination get() = groups.find { it.id == (feed as? Feed.GroupFeed)?.id }

    suspend fun sync(defaultGroup: Group?) {
        shareGroup = defaultGroup
        reconnect.collectLatest {
            status = ConnectionStatus.CONNECTING
            load(refreshGroups = true)
            api.account.updates().collect { event ->
                when (event) {
                    SyncEvent.CONNECTED -> {
                        status = ConnectionStatus.ONLINE
                        scheduleRefresh(refreshGroups = true)
                    }
                    SyncEvent.OFFLINE -> status = ConnectionStatus.OFFLINE
                    SyncEvent.GROUPS -> scheduleRefresh(refreshGroups = true)
                    SyncEvent.MESSAGES -> scheduleRefresh()
                }
            }
        }
    }

    fun refresh() {
        if (status == ConnectionStatus.OFFLINE) reconnect.value++
        else load(refreshGroups = true)
    }

    fun select(next: Feed, query: Filters = filters) {
        if (next == feed && query == filters) return
        val typing = filters.keyword != query.keyword && query.keyword.isNotBlank()
        feed = next
        filters = query
        historyExpanded = false
        selected = emptySet()
        messages = emptyList()
        total = 0
        hasMore = false
        load(typing = typing)
    }

    fun toggle(id: String) {
        selected = if (id in selected) selected - id else selected + id
    }

    fun selectLoaded() { selected = messages.mapTo(mutableSetOf()) { it.id } }
    fun clearSelection() { selected = emptySet() }

    fun older() {
        if (hasMore && !busy) load(older = true)
    }

    // HTTP 回执和 Socket.IO 广播可能同时到达，合并后按当前视图读取服务端结果。
    private var groupsChanged = false
    private fun scheduleRefresh(refreshGroups: Boolean = false) {
        groupsChanged = groupsChanged || refreshGroups
        if (pendingRefresh?.isActive == true) return
        pendingRefresh = scope.launch {
            delay(200)
            loading?.join()
            load(refreshGroups = groupsChanged)
            groupsChanged = false
        }
    }

    private fun load(older: Boolean = false, refreshGroups: Boolean = false, typing: Boolean = false) {
        loading?.cancel()
        loading = scope.launch {
            busy = true
            error = null
            reportFailure({ error = it }) {
                if (typing) delay(300)
                if (refreshGroups) updateGroups(api.groups())
                val page = if (older) api.messages(feed, filters, messages.first()) else refreshPage()
                if (older) historyExpanded = true
                messages = if (older) (page.messages + messages).distinctBy { it.id } else page.messages
                if (selected.isNotEmpty()) selected = selected.intersect(messages.mapTo(mutableSetOf()) { it.id })
                total = page.total
                counts = page.counts
                hasMore = page.hasMore
            }
            busy = false
        }
    }

    private suspend fun refreshPage(): Page {
        val oldest = messages.firstOrNull() ?: return api.messages(feed, filters)
        val limit = if (historyExpanded || selected.isNotEmpty()) (messages.size + 1).coerceAtMost(100) else null
        val page = api.messages(feed, filters, limit = limit)
        if (feed == Feed.Favorites || (!historyExpanded && selected.isEmpty())) return page
        return page.keepHistoryFrom(oldest) { before ->
            api.messages(feed, filters, before, limit = 100)
        }
    }

    fun applyGroups(updated: GroupList) {
        updateGroups(updated)
        load()
    }

    private fun updateGroups(catalog: GroupList) {
        val updated = catalog.items
        groups = updated
        counts = catalog.counts
        catalog.maxGroups?.let { maxGroups = it }
        val target = updated.find { it.id == shareGroup?.id }
        if (target != null && target != shareGroup) {
            scope.launch {
                reportFailure({ notice("更新分享分组名称失败，$it") }) {
                    val store = SettingsStore(app)
                    val saved = store.load() ?: return@reportFailure
                    if (saved.account == api.account && saved.group?.id == target.id) {
                        store.save(saved.copy(group = target))
                        shareGroup = target
                    }
                }
            }
        }
        if (feed is Feed.GroupFeed && destination == null) {
            feed = Feed.All
            historyExpanded = false
            messages = emptyList()
            selected = emptySet()
            total = 0
            hasMore = false
            notice("分组已删除，已切换到全部消息")
        }
    }

    suspend fun editRemark(id: String, text: String) {
        api.remark(id, text)
        scheduleRefresh()
    }

    suspend fun applyAction(action: BatchAction, items: List<Message>, groupId: String? = null) {
        if (items.size == 1 && action == BatchAction.MOVE) api.move(items.single().id, groupId)
        else if (items.size == 1 && action == BatchAction.DELETE) api.delete(items.single())
        else api.batch(action, items.mapTo(mutableSetOf()) { it.id }, groupId)
        clearSelection()
        scheduleRefresh()
    }

    fun moveMessage(id: String, groupId: String?) {
        scope.launch {
            reportFailure(::notice) {
                api.move(id, groupId)
                scheduleRefresh()
            }
        }
    }

    fun toggleFavorite(message: Message) {
        scope.launch {
            reportFailure(::notice) {
                api.favorite(message)
                scheduleRefresh()
            }
        }
    }

    fun sendText() {
        val text = draft
        if (text.isBlank()) return
        val group = destination
        transfer("正在发送文字") {
            api.sendText(text, group)
            if (draft == text) draft = ""
            scheduleRefresh()
        }
    }

    fun sendFile(uri: Uri) {
        val group = destination
        transfer("正在读取文件") {
            val resolver = app.contentResolver
            val file = resolver.describe(SharedItem.Attachment(uri, null))
            transferLabel = "上传 · ${file.name}"
            api.sendFile(resolver, file, group) { progress = it }
            scheduleRefresh()
        }
    }

    fun download(message: Message, action: DownloadAction) {
        transfer(if (action == DownloadAction.Album) "正在保存原图" else "正在下载文件") {
            openIntent = api.export(app, message, action)
            if (openIntent == null) notice(if (action == DownloadAction.Album) "已保存到相册" else "文件已保存")
        }
    }

    private fun transfer(label: String, action: suspend () -> Unit) {
        if (transfer?.isActive == true) return
        transfer = scope.launch {
            transferLabel = label
            progress = null
            try {
                reportFailure(::notice, action)
            } finally {
                transferLabel = null
            }
        }
    }

    fun cancelTransfer() {
        transfer?.cancel()
    }

    private fun notice(message: String) = Toast.makeText(app, message, Toast.LENGTH_LONG).show()
}
