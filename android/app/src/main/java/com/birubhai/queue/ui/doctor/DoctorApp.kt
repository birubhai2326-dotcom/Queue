package com.birubhai.queue.ui.doctor

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.birubhai.queue.data.*
import com.birubhai.queue.ui.*
import com.birubhai.queue.ui.admin.code

private val DAYS = listOf("Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday")

@Composable
fun DoctorApp(auth: AuthRepository, session: Session, repo: DoctorRepository) {
    val pages = listOf("My dashboard", "Current patient", "Emergency queue", "My patients", "My schedule", "Queue history")
    Shell(auth, session, pages) { page ->
        when (page) {
            "My dashboard" -> Dashboard(repo)
            "Current patient" -> Consultation(repo, emergencyOnly = false)
            "Emergency queue" -> Consultation(repo, emergencyOnly = true)
            "My patients" -> Patients(repo)
            "My schedule" -> Schedule(repo)
            "Queue history" -> History(repo)
        }
    }
}

private data class Home(val profile: DoctorProfile, val queues: List<Queue>)

@Composable
private fun Dashboard(repo: DoctorRepository) {
    val model = loader("home", 10_000) { Home(repo.profile(), repo.queues()) }
    Screen(model) { home ->
        val p = home.profile
        item { Line(p.name, listOfNotNull(p.department.ifEmpty { null }, p.roomName, "${p.dailyCapacity} patients a day").joinToString(" · ")) }
        item { Heading("Today") }
        if (home.queues.isEmpty()) item { Empty("No tokens for you today.") }
        items(home.queues, key = { it.id }) { q ->
            val now = q.currentNumber?.let { "Serving ${code(q.prefix, it)}" } ?: "Nobody called"
            Line(q.serviceName, "$now · ${q.waiting} waiting · ${q.booked} not arrived · ${q.completed} done")
        }
    }
}

private data class Board(val queues: List<Pair<Queue, List<Token>>>)

/** Current patient, next patient, skip, recall and complete for each of today's queues. */
@Composable
private fun Consultation(repo: DoctorRepository, emergencyOnly: Boolean) {
    val model = loader(if (emergencyOnly) "emergency" else "current", 5_000) {
        Board(repo.queues().map { it to repo.tokens(it.id) })
    }
    var confirm by remember { mutableStateOf<Pair<Token, String>?>(null) }

    Screen(model) { board ->
        val shown = board.queues.map { (q, tokens) ->
            q to tokens.filter { !emergencyOnly || (it.priority == 1 && it.status !in listOf("completed", "cancelled", "no_show")) }
        }.filter { !emergencyOnly || it.second.isNotEmpty() }

        if (shown.isEmpty()) item { Empty(if (emergencyOnly) "No emergency patients." else "No queues for you today.") }

        shown.forEach { (queue, tokens) ->
            item(key = queue.id) {
                Column {
                    Heading(queue.serviceName)
                    val current = tokens.find { it.status == "called" }
                    Column(Modifier.padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        if (current != null) {
                            Text(code(queue.prefix, current.number), style = MaterialTheme.typography.displayMedium)
                            Text(current.patientName, style = MaterialTheme.typography.titleLarge)
                            Button(
                                onClick = { model.act { repo.tokenAction(current.id, "complete") } },
                                modifier = Modifier.fillMaxWidth(),
                            ) { Text("Complete consultation") }
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                OutlinedButton(onClick = { model.act { repo.tokenAction(current.id, "recall") } }) { Text("Recall") }
                                OutlinedButton(onClick = { confirm = current to "skip" }) { Text("Skip") }
                                OutlinedButton(onClick = { confirm = current to "no_show" }) { Text("Not here") }
                            }
                        } else if (!emergencyOnly) {
                            val next = tokens.filter { it.status == "waiting" }.sortedWith(compareByDescending<Token> { it.priority }.thenBy { it.number }).firstOrNull()
                            Text(next?.let { "Next: ${code(queue.prefix, it.number)} ${it.patientName}" } ?: "No arrived patients waiting")
                            Button(
                                onClick = { model.act { repo.next(queue.id) } },
                                enabled = next != null && queue.status != "paused", modifier = Modifier.fillMaxWidth(),
                            ) { Text("Call next patient") }
                        }
                        if (!emergencyOnly) {
                            val paused = queue.status == "paused"
                            TextButton(onClick = { model.act { repo.queueAction(queue.id, if (paused) "resume" else "pause") } }) {
                                Text(if (paused) "Resume queue" else "Pause queue")
                            }
                        }
                    }
                }
            }
            items(tokens.filter { it.status in listOf("waiting", "booked", "skipped") }, key = { it.id }) { t ->
                val detail = listOfNotNull(t.status.replace('_', ' '), if (t.priority == 1) "emergency" else null).joinToString(" · ")
                Line("${code(queue.prefix, t.number)}  ${t.patientName}", detail) {
                    Row {
                        if (t.status == "booked") TextButton(onClick = { model.act { repo.tokenAction(t.id, "arrive") } }) { Text("Arrived") }
                        else TextButton(onClick = { model.act { repo.tokenAction(t.id, if (t.status == "skipped") "recall" else "call") } }) {
                            Text(if (t.status == "skipped") "Recall" else "Call")
                        }
                        if (t.priority == 0) TextButton(onClick = { confirm = t to "emergency" }) { Text("Urgent") }
                    }
                }
            }
        }
    }

    confirm?.let { (token, action) ->
        val label = when (action) { "skip" -> "Skip"; "no_show" -> "Mark not here"; else -> "Mark urgent" }
        Confirm("$label: ${token.patientName}?", label, { confirm = null }) { model.act { repo.tokenAction(token.id, action) } }
    }
}

@Composable
private fun Patients(repo: DoctorRepository) {
    val model = loader("my-patients") { repo.patients() }
    Screen(model) { patients ->
        if (patients.isEmpty()) item { Empty("No patients yet.") }
        items(patients, key = { it.id }) { p ->
            Line(p.name, listOfNotNull(p.gender, p.dateOfBirth, "${p.visits} visits", p.lastDate).joinToString(" · "))
        }
    }
}

@Composable
private fun Schedule(repo: DoctorRepository) {
    val model = loader("schedule") { repo.profile() }
    Screen(model) { p ->
        if (p.schedules.isEmpty()) item { Empty("No working hours set. Ask your hospital administrator.") }
        items(p.schedules) { s -> Line(DAYS[s.weekday], "${s.start} to ${s.end}") }
        item { Heading("Services") }
        items(p.services) { s -> Line(s.name) }
    }
}

@Composable
private fun History(repo: DoctorRepository) {
    val model = loader("history") { repo.history() }
    Screen(model) { visits ->
        if (visits.isEmpty()) item { Empty("No finished consultations yet.") }
        items(visits) { v -> Line("${v.date}  ${v.patientName}", "${v.serviceName} · token ${v.number} · ${v.status.replace('_', ' ')}") }
    }
}
