package com.birubhai.queue.data

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

data class Session(val token: String, val role: String, val name: String, val hospitalName: String)

/** Keeps the session encrypted with a key that never leaves the Android Keystore. */
class SessionStore(context: Context) {
    private val prefs = context.getSharedPreferences("session", Context.MODE_PRIVATE)

    private fun key(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey(ALIAS, null) as SecretKey?)?.let { return it }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
            init(
                KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .build(),
            )
            generateKey()
        }
    }

    fun save(session: Session) {
        val cipher = Cipher.getInstance(TRANSFORM).apply { init(Cipher.ENCRYPT_MODE, key()) }
        val secret = cipher.doFinal(session.token.toByteArray())
        prefs.edit()
            .putString("iv", Base64.encodeToString(cipher.iv, Base64.NO_WRAP))
            .putString("token", Base64.encodeToString(secret, Base64.NO_WRAP))
            .putString("role", session.role)
            .putString("name", session.name)
            .putString("hospital", session.hospitalName)
            .apply()
    }

    fun load(): Session? = runCatching {
        val iv = Base64.decode(prefs.getString("iv", null)!!, Base64.NO_WRAP)
        val secret = Base64.decode(prefs.getString("token", null)!!, Base64.NO_WRAP)
        val cipher = Cipher.getInstance(TRANSFORM).apply { init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, iv)) }
        Session(
            String(cipher.doFinal(secret)), prefs.getString("role", "")!!,
            prefs.getString("name", "")!!, prefs.getString("hospital", "")!!,
        )
    }.getOrNull()

    fun clear() = prefs.edit().clear().apply()

    private companion object {
        const val ALIAS = "queue_session"
        const val TRANSFORM = "AES/GCM/NoPadding"
    }
}
