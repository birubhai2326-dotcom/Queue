package com.birubhai.queue.ui.admin

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.birubhai.queue.data.*
import com.birubhai.queue.ui.*
import kotlinx.serialization.json.*
import java.util.UUID

fun code(prefix: String, number: Int) = "$prefix-${number.toString().padStart(2, '0')}"

private fun queueSummary(q: Queue) = listOfNotNull(
    q.currentNumber?.let { "Serving ${code(q.prefix, it)}" } ?: "Nobody called",
    "${q.waiting} waiting", "${q.booked} not arrived", "${q.completed} done",
    q.roomName, if (q.status == "paused") "paused" else null,
).joinToString(" · ")

@Composable
fun DashboardPage(repo: AdminRepository) {
    val model = loader("dashboard", 10_000) { repo.dashboard() }
    Screen(model) { d ->
        if (d.hospitalStatus == "pending") item {
            Empty("Waiting for platform approval. Set up rooms, services and doctors now; patients see the hospital once approved.")
        }
        item { Heading("Today, ${d.date}") }
        if (d.queues.isEmpty()) item { Empty("No tokens issued today.") }
        items(d.queues, key = { it.id }) { q -> Line("${q.doctorName}, ${q.serviceName}", queueSummary(q)) }
        item { Heading("Hospital") }
        item { Line("Active doctors", trailing = { Text("${d.doctors}") }) }
        item { Line("Active services", trailing = { Text("${d.services}") }) }
        item { Line("Active rooms", trailing = { Text("${d.rooms}") }) }
        item { Line("Registered patients", trailing = { Text("${d.patients}") }) }
    }
}

// ---- Queues and walk-ins

private data class QueueData(val queues: List<Queue>, val doctors: List<Doctor>, val services: List<Service>)

@Composable
fun QueuesPage(repo: AdminRepository) {
    val model = loader("queues", 10_000) { QueueData(repo.queues(), repo.doctors(), repo.services()) }
    val state by model.state.collectAsStateWithLifecycle()
    var open by remember { mutableStateOf<String?>(null) }
    var walkIn by remember { mutableStateOf(false) }

    val queue = state.data?.queues?.find { it.id == open }
    if (queue != null) {
        BackHandler { open = null }
        QueueDetail(repo, queue, onBack = { open = null }, onChanged = model::reload)
        return
    }

    Screen(model) { data ->
        item { AddButton("Register walk-in") { walkIn = true } }
        if (data.queues.isEmpty()) item { Empty("No queues today. A queue appears with its first token.") }
        items(data.queues, key = { it.id }) { q ->
            Line("${q.doctorName}, ${q.serviceName}", queueSummary(q), { open = q.id })
        }
    }

    val data = state.data
    if (walkIn && data != null) {
        // Reused on retry, so a lost response cannot issue two tokens.
        val requestKey = remember { UUID.randomUUID().toString() }
        val pairs = data.doctors.filter { it.active == 1 }.flatMap { d ->
            data.services.filter { it.active == 1 && it.id in d.serviceIds }.map { "${d.id}:${it.id}" to "${d.name}, ${it.name}" }
        }
        FormDialog(
            "Register walk-in",
            listOf(
                Field("pair", "Queue", Kind.ONE, options = pairs), Field("name", "Patient name"), Field("phone", "Phone"),
                Field("emergency", "Emergency", Kind.TOGGLE, "false"),
            ),
            state.error, state.busy, { walkIn = false },
        ) { v ->
            model.act({ walkIn = false }) {
                val ids = v["pair"].split(':')
                require(ids.size == 2) { "Choose a queue" }
                repo.walkIn(buildJsonObject {
                    put("doctorId", ids[0]); put("serviceId", ids[1]); put("emergency", v.flag("emergency"))
                    put("idempotencyKey", requestKey)
                    putJsonObject("patient") { put("name", v["name"]); put("phone", v["phone"]) }
                })
            }
        }
    }
}

@Composable
private fun QueueDetail(repo: AdminRepository, queue: Queue, onBack: () -> Unit, onChanged: () -> Unit) {
    val model = loader("queue-${queue.id}", 5_000) { repo.tokens(queue.id) }
    var selected by remember { mutableStateOf<Token?>(null) }
    var confirm by remember { mutableStateOf<Pair<Token, String>?>(null) }
    val paused = queue.status == "paused"

    Screen(model) { tokens ->
        item {
            Row(Modifier.padding(16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedButton(onClick = onBack) { Text("All queues") }
                Button(onClick = { model.act(onChanged) { repo.queueAction(queue.id, if (paused) "resume" else "pause") } }) {
                    Text(if (paused) "Resume queue" else "Pause queue")
                }
            }
        }
        item { Heading("${queue.doctorName}, ${queue.serviceName}") }
        items(tokens, key = { it.id }) { t ->
            val detail = listOfNotNull(t.status.replace('_', ' '), t.source.replace('_', ' '), if (t.priority == 1) "emergency" else null)
            Line("${code(queue.prefix, t.number)}  ${t.patientName}", detail.joinToString(" · "), { selected = t })
        }
    }

    selected?.let { t ->
        val actions = buildList {
            if (t.status == "booked" || t.status == "skipped") add("arrive" to "Mark arrived")
            if (t.status in listOf("booked", "waiting", "skipped") && t.priority == 0) add("emergency" to "Mark as emergency")
            if (t.status in listOf("booked", "called", "skipped")) add("no_show" to "Mark as not arrived")
            if (t.status in listOf("booked", "waiting", "skipped")) add("cancel" to "Cancel token")
        }
        AlertDialog(
            onDismissRequest = { selected = null },
            title = { Text("${code(queue.prefix, t.number)}  ${t.patientName}") },
            text = {
                Column {
                    if (actions.isEmpty()) Text("No actions for a ${t.status.replace('_', ' ')} token.")
                    actions.forEach { (action, label) ->
                        TextButton(onClick = {
                            selected = null
                            if (action == "arrive") model.act(onChanged) { repo.tokenAction(t.id, action) }
                            else confirm = t to action
                        }) { Text(label) }
                    }
                }
            },
            confirmButton = { TextButton(onClick = { selected = null }) { Text("Close") } },
        )
    }
    confirm?.let { (t, action) ->
        val label = when (action) { "emergency" -> "Mark emergency"; "no_show" -> "Mark not arrived"; else -> "Cancel token" }
        Confirm("$label for ${t.patientName}?", label, { confirm = null }) {
            model.act(onChanged) { repo.tokenAction(t.id, action) }
        }
    }
}

// ---- Patients

@Composable
fun PatientsPage(repo: AdminRepository) {
    var query by remember { mutableStateOf("") }
    var open by remember { mutableStateOf<String?>(null) }

    open?.let { id ->
        BackHandler { open = null }
        PatientDetail(repo, id) { open = null }
        return
    }

    Column {
        OutlinedTextField(
            query, { query = it }, label = { Text("Search by name or phone") }, singleLine = true,
            modifier = Modifier.fillMaxWidth().padding(16.dp),
        )
        val model = loader("patients-$query") { repo.patients(query) }
        Screen(model) { patients ->
            if (patients.isEmpty()) item { Empty("No matching patients.") }
            items(patients, key = { it.id }) { p -> Line(p.name, p.phone, { open = p.id }) }
        }
    }
}

@Composable
private fun PatientDetail(repo: AdminRepository, id: String, onBack: () -> Unit) {
    val model = loader("patient-$id") { repo.patient(id) }
    val state by model.state.collectAsStateWithLifecycle()
    var editing by remember { mutableStateOf(false) }

    Screen(model) { p ->
        item {
            Row(Modifier.padding(16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedButton(onClick = onBack) { Text("All patients") }
                Button(onClick = { editing = true }) { Text("Edit details") }
            }
        }
        item { Line(p.name, listOfNotNull(p.phone, p.gender, p.dateOfBirth, p.address.ifEmpty { null }).joinToString(" · ")) }
        item { Heading("Appointments and queue history") }
        if (p.history.isEmpty()) item { Empty("No visits yet.") }
        items(p.history) { v ->
            Line("${v.date}  ${v.serviceName}", "${v.doctorName} · token ${v.number} · ${v.status.replace('_', ' ')}")
        }
    }

    val p = state.data
    if (editing && p != null) {
        FormDialog(
            "Edit patient",
            listOf(
                Field("name", "Name", initial = p.name), Field("phone", "Phone", initial = p.phone),
                Field("dob", "Date of birth (YYYY-MM-DD)", initial = p.dateOfBirth.orEmpty()),
                Field("gender", "Gender", Kind.ONE, p.gender.orEmpty(), listOf("female" to "Female", "male" to "Male", "other" to "Other")),
                Field("address", "Address", initial = p.address),
            ),
            state.error, state.busy, { editing = false },
        ) { v ->
            model.act({ editing = false }) {
                repo.savePatient(id, buildJsonObject {
                    put("name", v["name"]); put("phone", v["phone"]); put("dateOfBirth", v["dob"].ifEmpty { null })
                    put("gender", v["gender"].ifEmpty { null }); put("address", v["address"])
                })
            }
        }
    }
}

// ---- Reports and settings

private data class ReportData(val report: Report, val activity: List<Activity>)

@Composable
fun ReportsPage(repo: AdminRepository) {
    val model = loader("reports") { ReportData(repo.report(), repo.activity()) }
    Screen(model) { data ->
        item { Heading("${data.report.from} to ${data.report.to}") }
        if (data.report.byDoctor.isEmpty()) item { Empty("No tokens in this period.") }
        items(data.report.byDoctor) { r ->
            val wait = r.avgWaitMinutes?.let { "average wait ${it.toInt()} min" } ?: "no wait data"
            Line(r.doctorName, "${r.tokens} tokens · ${r.completed} completed · ${r.noShow} not arrived · ${r.cancelled} cancelled · $wait")
        }
        item { Heading("Recent activity") }
        items(data.activity) { a ->
            Line(a.action.replace('_', ' '), "${a.actor ?: "System"} · ${a.createdAt.take(16).replace('T', ' ')} UTC")
        }
    }
}

@Composable
fun SettingsPage(repo: AdminRepository) {
    val model = loader("settings") { repo.hospital() }
    val state by model.state.collectAsStateWithLifecycle()
    var editing by remember { mutableStateOf(false) }

    Screen(model) { h ->
        item { Line("Name", h.name) }
        item { Line("Address", h.address) }
        item { Line("Phone", h.phone) }
        item { Line("About", h.about.ifEmpty { "Not set" }) }
        item { Line("Time zone", h.timezone) }
        item { Line("Status", h.status) }
        item { AddButton("Edit profile") { editing = true } }
    }

    val h = state.data
    if (editing && h != null) {
        FormDialog(
            "Edit hospital",
            listOf(
                Field("name", "Name", initial = h.name), Field("address", "Address", initial = h.address),
                Field("phone", "Phone", initial = h.phone), Field("about", "About", initial = h.about),
                Field("timezone", "Time zone", initial = h.timezone),
            ),
            state.error, state.busy, { editing = false },
        ) { v ->
            model.act({ editing = false }) {
                repo.saveHospital(buildJsonObject {
                    listOf("name", "address", "phone", "about", "timezone").forEach { put(it, v[it]) }
                })
            }
        }
    }
}
