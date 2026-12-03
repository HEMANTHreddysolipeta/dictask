package com.hemanth.dictask.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import com.google.firebase.auth.FirebaseAuth
import com.hemanth.dictask.data.Sync

/** True while someone is signed in; updates the screen the moment they sign in or out. */
@Composable
fun rememberSignedIn(): Boolean {
    var signedIn by remember { mutableStateOf(Sync.signedIn) }
    DisposableEffect(Unit) {
        val l = FirebaseAuth.AuthStateListener { signedIn = it.currentUser != null }
        Sync.auth.addAuthStateListener(l)
        onDispose { Sync.auth.removeAuthStateListener(l) }
    }
    return signedIn
}
