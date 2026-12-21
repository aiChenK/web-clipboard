package com.aichenk.webclipboard

import io.socket.client.IO
import io.socket.client.Socket
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.callbackFlow

enum class SyncEvent { CONNECTED, OFFLINE, GROUPS, MESSAGES }

fun Account.updates() = callbackFlow {
    val options = IO.Options().apply {
        forceNew = true
        reconnection = true
        path = server.encodedPath + "socket.io"
        auth = mapOf("userId" to userId, "password" to password)
        callFactory = http
        webSocketFactory = http
    }
    val origin = server.newBuilder().encodedPath("/").build()
    val socket = IO.socket(origin.toUri(), options)
    socket.on(Socket.EVENT_CONNECT) {
        // 认证会规范化用户名，但 join 要求与服务端保存的小写 ID 完全一致。
        if (userId.isNotEmpty()) socket.emit("join", userId.lowercase())
    }
    socket.on("error") { trySend(SyncEvent.OFFLINE) }
    socket.on(Socket.EVENT_CONNECT_ERROR) { trySend(SyncEvent.OFFLINE) }
    socket.on(Socket.EVENT_DISCONNECT) { trySend(SyncEvent.OFFLINE) }
    // sync 表示已加入当前账号的房间，载荷只含未筛选的最近一页。
    socket.on("sync") { trySend(SyncEvent.CONNECTED) }
    socket.on("groups-updated") { trySend(SyncEvent.GROUPS) }
    for (event in listOf("message-new", "message-delete", "messages-clear", "messages-batch",
        "message-favorite", "message-remark", "message-group")) {
        socket.on(event) { trySend(SyncEvent.MESSAGES) }
    }
    socket.connect()
    awaitClose {
        socket.off()
        socket.disconnect()
    }
}
