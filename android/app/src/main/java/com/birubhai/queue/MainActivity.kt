package com.birubhai.queue

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.remember
import androidx.compose.runtime.DisposableEffect
import androidx.lifecycle.ViewModelStore
import androidx.lifecycle.ViewModelStoreOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.LocalViewModelStoreOwner
import com.birubhai.queue.data.AdminRepository
import com.birubhai.queue.data.AuthRepository
import com.birubhai.queue.data.DoctorRepository
import com.birubhai.queue.data.SessionStore
import com.birubhai.queue.ui.LoginScreen
import com.birubhai.queue.ui.QueueTheme
import com.birubhai.queue.ui.admin.AdminApp
import com.birubhai.queue.ui.doctor.DoctorApp

class MainActivity : ComponentActivity() {
    private val auth by lazy { AuthRepository(SessionStore(applicationContext), BuildConfig.API_URL) }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent {
            QueueTheme {
                val session by auth.session.collectAsStateWithLifecycle()
                val current = session
                if (current == null) {
                    LoginScreen(auth)
                } else key(current.token) {
                    // Screen data lives only as long as this session, so one
                    // account never sees what another one loaded.
                    val owner = remember {
                        object : ViewModelStoreOwner { override val viewModelStore = ViewModelStore() }
                    }
                    DisposableEffect(Unit) { onDispose { owner.viewModelStore.clear() } }
                    CompositionLocalProvider(LocalViewModelStoreOwner provides owner) {
                        // The server enforces the role; this only picks the screens.
                        when (current.role) {
                            "hospital_admin" -> AdminApp(auth, current, AdminRepository(auth.api))
                            "doctor" -> DoctorApp(auth, current, DoctorRepository(auth.api))
                            else -> LoginScreen(auth)
                        }
                    }
                }
            }
        }
    }
}
