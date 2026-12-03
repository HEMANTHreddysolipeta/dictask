package com.hemanth.dictask.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.unit.dp
import android.widget.Toast
import com.hemanth.dictask.data.ApiKeys
import com.hemanth.dictask.data.Prefs
import com.hemanth.dictask.data.Sync
import kotlinx.coroutines.launch
import java.text.DateFormat
import java.util.Date

/** Settings → Developer API: make and revoke keys for CRMs, scripts and AI agents (Claude, Cursor…). */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun ApiKeysSection(prefs: Prefs) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val clip = LocalClipboardManager.current
    var keys by remember { mutableStateOf<List<ApiKeys.Key>?>(null) }
    var newKey by remember { mutableStateOf<String?>(null) }
    var name by remember { mutableStateOf("") }
    var test by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var msg by remember { mutableStateOf<String?>(null) }
    var revoking by remember { mutableStateOf<ApiKeys.Key?>(null) }
    val signedIn = rememberSignedIn()

    fun reload() = scope.launch { runCatching { ApiKeys.list() }.onSuccess { keys = it }.onFailure { msg = "Couldn't load your keys. Check your internet." } }
    LaunchedEffect(signedIn) { if (signedIn) reload() }
    fun copy(text: String) { clip.setText(AnnotatedString(text)); Toast.makeText(ctx, "Copied", Toast.LENGTH_SHORT).show() }

    Text("Developer API", style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.primary, modifier = Modifier.padding(top = 8.dp))
    Text(
        "Let your CRM, scripts or AI agents (Claude, Cursor…) add and read your tasks. Keys are shown once. " +
            "Test keys work on a separate sandbox, not your real tasks.",
        style = MaterialTheme.typography.bodyMedium,
    )
    if (!signedIn) {
        Text("Sign in under \"Sync with laptop\" first, then open Settings again.", style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant)
        return
    }

    newKey?.let { k ->
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("Your new key. Copy it now, it won't be shown again.", style = MaterialTheme.typography.titleSmall)
            OutlinedTextField(k, {}, Modifier.fillMaxWidth(), readOnly = true, singleLine = true)
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Button({ copy(k) }) { Text("Copy key") }
                OutlinedButton({ copy("claude mcp add --transport http dictask ${ApiKeys.API_URL}/mcp --header \"Authorization: Bearer $k\"") }) { Text("Copy Claude Code command") }
                TextButton({ newKey = null }) { Text("Done") }
            }
        }
    }

    keys?.forEach { k ->
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(k.name + if (k.isTest) "  (test)" else "", style = MaterialTheme.typography.bodyLarge)
                Text("${k.prefix} · made ${DateFormat.getDateInstance(DateFormat.MEDIUM).format(Date(k.createdAt))}",
                    style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            TextButton({ revoking = k }) { Text("Revoke", color = MaterialTheme.colorScheme.error) }
        }
    }
    if (keys?.isEmpty() == true && newKey == null) Text("No keys yet.", style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant)

    if ((keys?.size ?: 0) >= ApiKeys.MAX_KEYS) {
        Text("You have ${ApiKeys.MAX_KEYS} keys, the limit. Revoke one to make another.", style = MaterialTheme.typography.bodySmall)
    } else {
        OutlinedTextField(name, { name = it.take(60) }, Modifier.fillMaxWidth(), label = { Text("Name, e.g. My CRM") }, singleLine = true)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            FilterChip(!test, { test = false }, { Text("Live") })
            FilterChip(test, { test = true }, { Text("Test") })
            Button({
                busy = true; msg = null
                scope.launch {
                    runCatching { ApiKeys.create(name, test, prefs.groqKey) }
                        .onSuccess { newKey = it; name = ""; reload() }
                        .onFailure { msg = "Couldn't make the key. Check your internet and try again." }
                    busy = false
                }
            }, enabled = !busy) { Text("Create key") }
        }
    }
    OutlinedButton({
        if (prefs.groqKey.isBlank()) { msg = "Add your Groq key under Voice first."; return@OutlinedButton }
        scope.launch {
            runCatching { ApiKeys.saveGroq(prefs.groqKey) }
                .onSuccess { msg = null; Toast.makeText(ctx, "Saved. The API can now parse with your Groq key.", Toast.LENGTH_LONG).show() }
                .onFailure { msg = "Couldn't save. Check your internet." }
        }
    }) { Text("Save my Groq key for the API") }
    Text("Parsing uses your own Groq key. Keys you make here copy it to your account automatically.",
        style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    msg?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall) }
    Text("API address: ${ApiKeys.API_URL}", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.padding(bottom = 4.dp))

    revoking?.let { k ->
        AlertDialog(
            onDismissRequest = { revoking = null },
            title = { Text("Revoke \"${k.name}\"?") },
            text = { Text("Anything using this key stops working within a minute.") },
            confirmButton = {
                TextButton({
                    revoking = null
                    scope.launch { runCatching { ApiKeys.revoke(k.hash) }.onSuccess { reload() }.onFailure { msg = "Couldn't revoke. Check your internet." } }
                }) { Text("Revoke", color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = { TextButton({ revoking = null }) { Text("Cancel") } },
        )
    }
}
