package com.birubhai.queue.ui

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Menu
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.birubhai.queue.data.AuthRepository
import com.birubhai.queue.data.Session
import kotlinx.coroutines.launch

/** Navigation drawer, title bar and account menu shared by both workspaces. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun Shell(auth: AuthRepository, session: Session, pages: List<String>, content: @Composable (String) -> Unit) {
    var page by rememberSaveable { mutableStateOf(pages.first()) }
    var menu by remember { mutableStateOf(false) }
    var changing by remember { mutableStateOf(false) }
    var signingOut by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val drawer = rememberDrawerState(DrawerValue.Closed)
    val scope = rememberCoroutineScope()

    ModalNavigationDrawer(
        drawerState = drawer,
        drawerContent = {
            ModalDrawerSheet {
                Column(Modifier.verticalScroll(rememberScrollState())) {
                    Text(session.hospitalName, Modifier.padding(start = 24.dp, top = 24.dp, end = 24.dp), style = MaterialTheme.typography.titleMedium)
                    Text(session.name, Modifier.padding(start = 24.dp, bottom = 16.dp), style = MaterialTheme.typography.bodySmall)
                    pages.forEach { name ->
                        NavigationDrawerItem(
                            label = { Text(name) }, selected = name == page,
                            onClick = { page = name; scope.launch { drawer.close() } },
                            modifier = Modifier.padding(horizontal = 12.dp),
                        )
                    }
                }
            }
        },
    ) {
        Scaffold(
            topBar = {
                TopAppBar(
                    title = { Text(page) },
                    navigationIcon = {
                        IconButton(onClick = { scope.launch { drawer.open() } }) { Icon(Icons.Default.Menu, "Open menu") }
                    },
                    actions = {
                        IconButton(onClick = { menu = true }) { Icon(Icons.Default.MoreVert, "Account") }
                        DropdownMenu(menu, { menu = false }) {
                            DropdownMenuItem({ Text("Change password") }, { menu = false; error = null; changing = true })
                            DropdownMenuItem({ Text("Sign out") }, { menu = false; signingOut = true })
                        }
                    },
                )
            },
        ) { padding -> Box(Modifier.padding(padding).fillMaxSize()) { content(page) } }
    }

    if (signingOut) Confirm("Sign out of this device?", "Sign out", { signingOut = false }) { scope.launch { auth.signOut() } }
    if (changing) FormDialog(
        "Change password",
        listOf(Field("current", "Current password", Kind.PASSWORD), Field("next", "New password (10 or more)", Kind.PASSWORD)),
        error, false, { changing = false },
    ) { values ->
        scope.launch { runCatching { auth.changePassword(values["current"], values["next"]) }.onFailure { error = it.message } }
    }
}
