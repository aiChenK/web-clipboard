package com.aichenk.webclipboard

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl.Companion.toHttpUrl
import org.json.JSONException
import org.json.JSONObject
import java.io.IOException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.security.GeneralSecurityException
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.net.ssl.SSLException

data class Settings(
    val account: Account,
    val group: Group?,
    val autoSend: Boolean,
    val autoClose: Boolean
)

class SettingsStore(context: Context) {
    private val prefs = context.getSharedPreferences("settings", Context.MODE_PRIVATE)
    private val alias = "web-clipboard"

    suspend fun load(): Settings? = withContext(Dispatchers.IO) {
        val saved = prefs.getString("config", null) ?: return@withContext null
        val bytes = Base64.decode(saved, Base64.NO_WRAP)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, bytes, 0, 12))
        val json = JSONObject(cipher.doFinal(bytes, 12, bytes.size - 12).decodeToString())
        Settings(
            Account(json.getString("server").toHttpUrl(), json.getString("userId"), json.getString("password")),
            json.optJSONObject("group")?.let {
                Group(it.getString("id"), it.getString("name"), it.has("neverExpire") && it.getBoolean("neverExpire"))
            },
            json.getBoolean("autoSend"),
            json.getBoolean("autoClose")
        )
    }

    suspend fun save(settings: Settings) = withContext(Dispatchers.IO) {
        val json = JSONObject()
            .put("server", settings.account.server.toString())
            .put("userId", settings.account.userId)
            .put("password", settings.account.password)
            .put("group", settings.group?.let {
                JSONObject().put("id", it.id).put("name", it.name).put("neverExpire", it.neverExpire)
            })
            .put("autoSend", settings.autoSend)
            .put("autoClose", settings.autoClose)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key())
        val bytes = cipher.iv + cipher.doFinal(json.toString().encodeToByteArray())
        if (!prefs.edit().putString("config", Base64.encodeToString(bytes, Base64.NO_WRAP)).commit()) {
            throw IOException("无法保存设置，请检查手机存储空间")
        }
    }

    private fun key(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        val existing = store.getKey(alias, null) as SecretKey?
        if (existing != null) return existing
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(
            KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .build()
        )
        return generator.generateKey()
    }
}

suspend fun reportFailure(onError: (String) -> Unit, action: suspend () -> Unit) {
    try {
        action()
    } catch (_: UnknownHostException) {
        onError("无法解析服务器地址，请检查网络和域名")
    } catch (_: SocketTimeoutException) {
        onError("连接超时，请检查网络和服务端状态")
    } catch (e: SSLException) {
        onError("HTTPS 连接失败，请检查证书和地址。${e.message}")
    } catch (e: IOException) {
        onError(e.message ?: "读写失败，请检查网络和文件")
    } catch (_: JSONException) {
        onError("响应格式不正确，请确认地址指向 Web Clipboard")
    } catch (_: GeneralSecurityException) {
        onError("无法使用设备密钥，请重新配置连接")
    } catch (_: SecurityException) {
        onError("没有文件访问权限，请重新选择文件或授权后重试")
    }
}
