package com.birubhai.queue.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class UiState<T>(val data: T? = null, val error: String? = null, val busy: Boolean = false)

/** ViewModel for one screen: loads its data and runs actions that change it. */
class Loader<T>(private val fetch: suspend () -> T) : ViewModel() {
    private val mutable = MutableStateFlow(UiState<T>())
    val state: StateFlow<UiState<T>> = mutable

    suspend fun refresh() {
        runCatching { fetch() }
            .onSuccess { data -> mutable.update { it.copy(data = data, error = null) } }
            .onFailure { e -> mutable.update { it.copy(error = e.message) } }
    }

    fun reload() { viewModelScope.launch { refresh() } }

    fun act(onDone: () -> Unit = {}, action: suspend () -> Unit) {
        if (mutable.value.busy) return
        mutable.update { it.copy(busy = true, error = null) }
        viewModelScope.launch {
            val failure = runCatching { action() }.exceptionOrNull()
            if (failure == null) { refresh(); onDone() }
            mutable.update { it.copy(busy = false, error = failure?.message ?: it.error) }
        }
    }
}

/** `key` must be unique per screen and signed-in account. */
@Composable
fun <T> loader(key: String, refreshMillis: Long = 0, fetch: suspend () -> T): Loader<T> {
    val model: Loader<T> = viewModel(key = key, factory = object : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <V : ViewModel> create(modelClass: Class<V>): V = Loader(fetch) as V
    })
    val owner = LocalLifecycleOwner.current
    LaunchedEffect(model, owner) {
        owner.lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            model.refresh()
            while (refreshMillis > 0) { delay(refreshMillis); model.refresh() }
        }
    }
    return model
}
