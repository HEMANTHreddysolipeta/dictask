package com.hemanth.dictask.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import com.hemanth.dictask.data.Prefs
import com.hemanth.dictask.data.Repo
import com.hemanth.dictask.data.Sync
import kotlinx.coroutines.launch

private enum class Step { ON, CHANGE, OFF }

/**
 * Work phone mode: this phone only downloads the chosen lists (e.g. PGP), so personal tasks never reach it.
 * Turning it on, changing the lists or turning it off all ask for the account password.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun WorkPhoneSection(prefs: Prefs, onChanged: (Boolean) -> Unit) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var lists by remember { mutableStateOf(prefs.workLists) }
    var step by remember { mutableStateOf<Step?>(null) }
    var known by remember { mutableStateOf<List<String>>(emptyList()) }
    var picked by remember { mutableStateOf<Set<String>>(emptySet()) }
    var typed by remember { mutableStateOf("") }
    var pass by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var msg by remember { mutableStateOf<String?>(null) }

    fun open(s: Step) {
        step = s; pass = ""; typed = ""; msg = null
        picked = lists.toSet()
        scope.launch { known = (Repo(ctx).listNames() + lists).distinct().sorted() }
    }

    fun confirm() {
        val s = step ?: return
        val chosen = if (s == Step.OFF) emptyList() else (picked + typed.trim()).filter { it.isNotBlank() }.distinct()
        if (s != Step.OFF && chosen.isEmpty()) { msg = "Pick at least one list, or type its name."; return }
        if (chosen.size > 5) { msg = "Up to 5 lists."; return }
        busy = true; msg = null
        scope.launch {
            try {
                Sync.verifyPassword(pass)
            } catch (e: Exception) {
                val m = e.message.orEmpty().lowercase()
                msg = when {
                    "network" in m -> "No internet. Try again when you're online."
                    "password is invalid" in m || "credential" in m || "malformed" in m || "expired" in m -> "Wrong password."
                    else -> "Couldn't check the password. Try again."
                }
                busy = false
                return@launch
            }
            runCatching { Sync.applyScope(ctx, chosen) }
                .onSuccess { lists = prefs.workLists; onChanged(lists.isNotEmpty()); step = null }
                .onFailure { msg = "Couldn't apply that. Check your internet and try again." }
            busy = false
        }
    }

    Text("Work phone", style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.primary,
        modifier = Modifier.padding(top = 8.dp))
    if (!rememberSignedIn()) {
        Text("Sign in under \"Sync with laptop\" first. Then you can limit this phone to work lists only.",
            style = MaterialTheme.typography.bodyMedium)
        return
    }
    if (lists.isEmpty()) {
        Text("Using Dictask on a company phone? Limit it to your work lists (like PGP). Your other tasks are never downloaded " +
            "to this phone, and changing this later needs your account password.", style = MaterialTheme.typography.bodyMedium)
        OutlinedButton({ open(Step.ON) }) { Text("Limit this phone to some lists…") }
    } else {
        Text("This phone only shows and syncs: ${lists.joinToString(", ")}. New tasks you add here go into ${lists.first()}. " +
            "Everything else stays in your account, out of sight.", style = MaterialTheme.typography.bodyMedium)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedButton({ open(Step.CHANGE) }) { Text("Change lists") }
            OutlinedButton({ open(Step.OFF) }) { Text("Turn off") }
        }
    }

    step?.let { s ->
        AlertDialog(
            onDismissRequest = { if (!busy) step = null },
            title = { Text(when (s) { Step.ON -> "Limit this phone"; Step.CHANGE -> "Change lists"; Step.OFF -> "Show everything again" }) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    if (s != Step.OFF) {
                        Text("Which lists should this phone show?", style = MaterialTheme.typography.bodyMedium)
                        if (known.isNotEmpty()) FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            known.forEach { l ->
                                FilterChip(l in picked, { picked = if (l in picked) picked - l else picked + l }, { Text(l) })
                            }
                        }
                        OutlinedTextField(typed, { typed = it.take(60) }, Modifier.fillMaxWidth(), singleLine = true,
                            label = { Text("Or type a list name") }, placeholder = { Text("PGP") })
                        if (s == Step.ON) Text("Tasks in other lists are removed from this phone. They stay safe in your account " +
                            "and on your laptop.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    } else Text("Your other tasks will come back to this phone.", style = MaterialTheme.typography.bodyMedium)
                    OutlinedTextField(pass, { pass = it }, Modifier.fillMaxWidth(), singleLine = true, label = { Text("Your Dictask password") },
                        visualTransformation = PasswordVisualTransformation(), keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password))
                    msg?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall) }
                }
            },
            confirmButton = { Button({ confirm() }, enabled = !busy && pass.isNotBlank()) { Text(if (busy) "Working…" else "Confirm") } },
            dismissButton = { TextButton({ step = null }, enabled = !busy) { Text("Cancel") } },
        )
    }
}
