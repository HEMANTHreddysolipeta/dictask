package com.hemanth.dictask.data

import android.util.Base64
import com.google.firebase.firestore.FirebaseFirestore
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withTimeout
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.TimeZone

/**
 * Developer API keys, made on the phone the same way the laptop app makes them (see desktop/src/store.js).
 * Only the SHA-256 of a key is saved (api_keys/{hash}); the key itself is shown once. Firestore rules let you
 * create, list and revoke only your own.
 */
object ApiKeys {
    const val API_URL = "https://dictask-api.itshemanth01.workers.dev"
    const val MAX_KEYS = 10

    data class Key(val hash: String, val name: String, val prefix: String, val createdAt: Long) {
        val isTest get() = prefix.startsWith("dk_test")
    }

    private val db get() = FirebaseFirestore.getInstance()
    private fun uid() = Sync.auth.currentUser?.uid ?: error("Sign in first")

    suspend fun list(): List<Key> = withTimeout(15_000) {
        db.collection("api_keys").whereEqualTo("uid", uid()).get().await().documents.mapNotNull { d ->
            Key(d.id, d.getString("name") ?: return@mapNotNull null, d.getString("prefix").orEmpty(), d.getLong("createdAt") ?: 0)
        }.sortedByDescending { it.createdAt }
    }

    /** Returns the new key. Waits for the server, so a key that comes back is one that works. */
    suspend fun create(name: String, test: Boolean, groqKey: String): String {
        val bytes = ByteArray(24).also { SecureRandom().nextBytes(it) }
        val key = (if (test) "dk_test_" else "dk_live_") + Base64.encodeToString(bytes, Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP)
        val hash = MessageDigest.getInstance("SHA-256").digest(key.toByteArray()).joinToString("") { "%02x".format(it) }
        withTimeout(15_000) {
            db.collection("api_keys").document(hash).set(
                mapOf(
                    "uid" to uid(), "name" to name.trim().take(60).ifBlank { "My key" }, "prefix" to key.take(13) + "…",
                    "scopes" to listOf("parse", "tasks"), "tz" to TimeZone.getDefault().id, "createdAt" to System.currentTimeMillis(),
                ),
            ).await()
        }
        if (groqKey.isNotBlank()) runCatching { saveGroq(groqKey) }
        return key
    }

    suspend fun revoke(hash: String) { withTimeout(15_000) { db.collection("api_keys").document(hash).delete().await() } }

    /** Parsing through the API uses your own Groq key; this copies it where only your account (and the API) can read it. */
    suspend fun saveGroq(groqKey: String) {
        withTimeout(15_000) {
            db.collection("users").document(uid()).collection("api_config").document("groq").set(mapOf("groqKey" to groqKey)).await()
        }
    }
}
