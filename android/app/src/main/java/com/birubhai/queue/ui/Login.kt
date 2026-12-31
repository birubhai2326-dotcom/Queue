package com.birubhai.queue.ui

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import com.birubhai.queue.data.AuthRepository
import com.birubhai.queue.data.Membership
import kotlinx.coroutines.launch

@Composable
fun LoginScreen(auth: AuthRepository) {
    var email by rememberSaveable { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var choices by remember { mutableStateOf<List<Membership>>(emptyList()) }
    var error by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()

    fun signIn(hospitalId: String?) {
        busy = true; error = null
        scope.launch {
            runCatching { auth.signIn(email, password, hospitalId) }
                .onSuccess { choices = it.orEmpty() }
                .onFailure { error = it.message }
            busy = false
        }
    }

    Surface(Modifier.fillMaxSize()) {
        Column(
            Modifier.safeDrawingPadding().verticalScroll(rememberScrollState()).padding(24.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            Text("Queue for hospital staff", style = MaterialTheme.typography.headlineSmall)
            Text("Administrators and doctors sign in here. Patients book on the website.")
            OutlinedTextField(
                email, { email = it; choices = emptyList() }, label = { Text("Email") }, singleLine = true,
                modifier = Modifier.fillMaxWidth(), keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email),
            )
            OutlinedTextField(
                password, { password = it; choices = emptyList() }, label = { Text("Password") }, singleLine = true,
                modifier = Modifier.fillMaxWidth(), visualTransformation = PasswordVisualTransformation(),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
            )
            error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            if (choices.isEmpty()) {
                Button({ signIn(null) }, enabled = !busy && email.isNotBlank() && password.isNotEmpty(), modifier = Modifier.fillMaxWidth()) {
                    Text(if (busy) "Signing in" else "Sign in")
                }
            } else {
                Text("Choose a hospital")
                choices.forEach { m ->
                    OutlinedButton({ signIn(m.id) }, enabled = !busy, modifier = Modifier.fillMaxWidth()) { Text(m.name) }
                }
            }
        }
    }
}
