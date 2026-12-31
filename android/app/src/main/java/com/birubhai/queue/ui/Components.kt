package com.birubhai.queue.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle

/** Loading, error and content states around a scrolling screen. */
@Composable
fun <T> Screen(model: Loader<T>, content: LazyListScope.(T) -> Unit) {
    val state by model.state.collectAsStateWithLifecycle()
    Column(Modifier.fillMaxSize()) {
        if (state.busy) LinearProgressIndicator(Modifier.fillMaxWidth())
        state.error?.let { message ->
            Row(Modifier.padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(message, Modifier.weight(1f), color = MaterialTheme.colorScheme.error)
                TextButton(onClick = model::reload) { Text("Retry") }
            }
        }
        val data = state.data
        if (data == null) {
            if (state.error == null) Box(Modifier.fillMaxSize(), Alignment.Center) { CircularProgressIndicator() }
        } else {
            LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 32.dp)) { content(data) }
        }
    }
}

@Composable
fun Line(title: String, detail: String = "", onClick: (() -> Unit)? = null, trailing: @Composable (() -> Unit)? = null) {
    ListItem(
        headlineContent = { Text(title) },
        supportingContent = if (detail.isEmpty()) null else ({ Text(detail) }),
        trailingContent = trailing,
        modifier = if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier,
    )
    HorizontalDivider()
}

@Composable
fun Heading(text: String) = Text(
    text, Modifier.padding(start = 16.dp, end = 16.dp, top = 24.dp, bottom = 8.dp), style = MaterialTheme.typography.titleMedium,
)

@Composable
fun Empty(text: String) = Text(text, Modifier.padding(16.dp), color = MaterialTheme.colorScheme.onSurfaceVariant)

@Composable
fun AddButton(text: String, onClick: () -> Unit) =
    Button(onClick, Modifier.padding(horizontal = 16.dp, vertical = 8.dp)) { Text(text) }

@Composable
fun Confirm(message: String, action: String, onDismiss: () -> Unit, onConfirm: () -> Unit) = AlertDialog(
    onDismissRequest = onDismiss,
    text = { Text(message) },
    confirmButton = { TextButton(onClick = { onDismiss(); onConfirm() }) { Text(action) } },
    dismissButton = { TextButton(onClick = onDismiss) { Text("Go back") } },
)

// ---- Forms

enum class Kind { TEXT, NUMBER, PASSWORD, TOGGLE, ONE, MANY }

data class Field(
    val key: String, val label: String, val kind: Kind = Kind.TEXT, val initial: String = "",
    val options: List<Pair<String, String>> = emptyList(),
)

/** Values are strings; TOGGLE is "true"/"false" and MANY is comma separated ids. */
class FormValues(private val map: Map<String, String>) {
    operator fun get(key: String) = map[key].orEmpty().trim()
    fun flag(key: String) = this[key] == "true"
    fun list(key: String) = this[key].split(',').filter { it.isNotEmpty() }
}

@Composable
fun FormDialog(
    title: String, fields: List<Field>, error: String?, busy: Boolean,
    onDismiss: () -> Unit, onSubmit: (FormValues) -> Unit,
) {
    var values by rememberSaveable(title) { mutableStateOf(HashMap(fields.associate { it.key to it.initial })) }
    fun set(key: String, value: String) { values = HashMap(values).apply { put(key, value) } }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(title) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                fields.forEach { field ->
                    val value = values[field.key].orEmpty()
                    when (field.kind) {
                        Kind.TOGGLE -> Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(field.label, Modifier.weight(1f))
                            Switch(value == "true", { set(field.key, it.toString()) })
                        }
                        Kind.ONE, Kind.MANY -> {
                            Text(field.label, style = MaterialTheme.typography.labelLarge)
                            val chosen = value.split(',').filter { it.isNotEmpty() }.toSet()
                            if (field.options.isEmpty()) Text("None added yet")
                            field.options.forEach { (id, name) ->
                                val selected = id in chosen
                                FilterChip(
                                    selected = selected,
                                    onClick = {
                                        set(field.key, if (field.kind == Kind.ONE) (if (selected) "" else id)
                                        else (if (selected) chosen - id else chosen + id).joinToString(","))
                                    },
                                    label = { Text(name) },
                                )
                            }
                        }
                        else -> OutlinedTextField(
                            value = value, onValueChange = { set(field.key, it) }, label = { Text(field.label) },
                            modifier = Modifier.fillMaxWidth(),
                            visualTransformation = if (field.kind == Kind.PASSWORD) PasswordVisualTransformation()
                            else androidx.compose.ui.text.input.VisualTransformation.None,
                            keyboardOptions = KeyboardOptions(
                                keyboardType = when (field.kind) {
                                    Kind.NUMBER -> KeyboardType.Number
                                    Kind.PASSWORD -> KeyboardType.Password
                                    else -> KeyboardType.Text
                                },
                            ),
                        )
                    }
                }
                error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            }
        },
        confirmButton = { TextButton(enabled = !busy, onClick = { onSubmit(FormValues(values)) }) { Text("Save") } },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
    )
}
