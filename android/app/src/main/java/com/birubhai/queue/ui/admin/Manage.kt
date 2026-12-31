package com.birubhai.queue.ui.admin

import android.graphics.Bitmap
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.birubhai.queue.data.*
import com.birubhai.queue.ui.*
import com.google.zxing.BarcodeFormat
import com.google.zxing.qrcode.QRCodeWriter
import kotlinx.serialization.json.*

private val DAYS = listOf("Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday")

private fun ids(values: List<String>) = buildJsonArray { values.forEach { add(it) } }

// ---- Rooms

@Composable
fun RoomsPage(repo: AdminRepository) {
    val model = loader("rooms") { repo.rooms() }
    val state by model.state.collectAsStateWithLifecycle()
    var editing by remember { mutableStateOf<Room?>(null) }
    var adding by remember { mutableStateOf(false) }

    Screen(model) { rooms ->
        item { AddButton("Add room") { adding = true } }
        if (rooms.isEmpty()) item { Empty("No rooms yet.") }
        items(rooms, key = { it.id }) { r ->
            val status = when {
                r.active == 0 -> "Disabled"
                r.occupied == 1 -> "Occupied"
                r.available == 0 -> "Unavailable"
                else -> "Free"
            }
            Line(r.name, listOfNotNull(status, r.location.ifEmpty { null }, r.doctors).joinToString(" · "), { editing = r })
        }
    }

    if (adding || editing != null) {
        val room = editing
        val close = { adding = false; editing = null }
        FormDialog(
            if (room == null) "Add room" else "Edit room",
            listOf(
                Field("name", "Room name", initial = room?.name.orEmpty()),
                Field("location", "Floor or wing", initial = room?.location.orEmpty()),
                Field("available", "Available", Kind.TOGGLE, (room?.available != 0).toString()),
                Field("active", "Enabled", Kind.TOGGLE, (room?.active != 0).toString()),
            ),
            state.error, state.busy, close,
        ) { v ->
            model.act(close) {
                repo.saveRoom(room?.id, buildJsonObject {
                    put("name", v["name"]); put("location", v["location"])
                    put("available", v.flag("available")); put("active", v.flag("active"))
                })
            }
        }
    }
}

// ---- Services

private data class ServiceData(val services: List<Service>, val doctors: List<Doctor>, val rooms: List<Room>)

@Composable
fun ServicesPage(repo: AdminRepository) {
    val model = loader("services") { ServiceData(repo.services(), repo.doctors(), repo.rooms()) }
    val state by model.state.collectAsStateWithLifecycle()
    var editing by remember { mutableStateOf<Service?>(null) }
    var adding by remember { mutableStateOf(false) }
    var qr by remember { mutableStateOf<Service?>(null) }

    Screen(model) { data ->
        item { AddButton("Add service") { adding = true } }
        if (data.services.isEmpty()) item { Empty("No services yet.") }
        items(data.services, key = { it.id }) { s ->
            val detail = listOfNotNull(
                "${s.tokenLimit} tokens a day", if (s.homeBooking == 1) "home booking" else null,
                if (s.qrEnabled == 1) "QR joining" else null, if (s.active == 0) "inactive" else null,
            ).joinToString(" · ")
            Line(s.name, detail, { editing = s }) {
                if (s.qrEnabled == 1) TextButton(onClick = { qr = s }) { Text("QR code") }
            }
        }
    }

    qr?.let { s -> QrDialog(s) { qr = null } }

    val data = state.data
    if (data != null && (adding || editing != null)) {
        val s = editing
        val close = { adding = false; editing = null }
        FormDialog(
            if (s == null) "Add service" else "Edit service",
            listOf(
                Field("name", "Service name", initial = s?.name.orEmpty()),
                Field("description", "Description", initial = s?.description.orEmpty()),
                Field("prefix", "Token letter", initial = s?.prefix ?: "A"),
                Field("limit", "Token limit per doctor per day", Kind.NUMBER, (s?.tokenLimit ?: 50).toString()),
                Field("home", "Home booking", Kind.TOGGLE, (s?.homeBooking != 0).toString()),
                Field("qr", "QR joining at the hospital", Kind.TOGGLE, (s?.qrEnabled == 1).toString()),
                Field("active", "Active", Kind.TOGGLE, (s?.active != 0).toString()),
                Field("doctors", "Doctors", Kind.MANY, s?.doctorIds?.joinToString(",").orEmpty(), data.doctors.map { it.id to it.name }),
                Field("rooms", "Rooms", Kind.MANY, s?.roomIds?.joinToString(",").orEmpty(), data.rooms.map { it.id to it.name }),
            ),
            state.error, state.busy, close,
        ) { v ->
            model.act(close) {
                repo.saveService(s?.id, buildJsonObject {
                    put("name", v["name"]); put("description", v["description"]); put("tokenPrefix", v["prefix"])
                    put("tokenLimit", v["limit"].toIntOrNull() ?: 0)
                    put("homeBooking", v.flag("home")); put("qrEnabled", v.flag("qr")); put("active", v.flag("active"))
                    put("doctorIds", ids(v.list("doctors"))); put("roomIds", ids(v.list("rooms")))
                })
            }
        }
    }
}

@Composable
private fun QrDialog(service: Service, onDismiss: () -> Unit) {
    val image = remember(service.joinUrl) {
        val size = 640
        val matrix = QRCodeWriter().encode(service.joinUrl, BarcodeFormat.QR_CODE, size, size)
        val pixels = IntArray(size * size) { if (matrix.get(it % size, it / size)) 0xFF000000.toInt() else 0xFFFFFFFF.toInt() }
        Bitmap.createBitmap(pixels, size, size, Bitmap.Config.ARGB_8888).asImageBitmap()
    }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Join ${service.name}") },
        text = { Image(image, "QR code that opens ${service.joinUrl}", Modifier.fillMaxWidth().aspectRatio(1f)) },
        confirmButton = { TextButton(onClick = onDismiss) { Text("Close") } },
    )
}

// ---- Doctors

private data class DoctorData(val doctors: List<Doctor>, val services: List<Service>, val rooms: List<Room>)

@Composable
fun DoctorsPage(repo: AdminRepository) {
    val model = loader("doctors") { DoctorData(repo.doctors(), repo.services(), repo.rooms()) }
    val state by model.state.collectAsStateWithLifecycle()
    var editing by remember { mutableStateOf<Doctor?>(null) }
    var adding by remember { mutableStateOf(false) }
    var resetting by remember { mutableStateOf<Doctor?>(null) }

    Screen(model) { data ->
        item { AddButton("Add doctor") { adding = true } }
        if (data.doctors.isEmpty()) item { Empty("No doctors yet. Add rooms and services first, then doctors.") }
        items(data.doctors, key = { it.id }) { d ->
            val detail = listOfNotNull(
                d.department.ifEmpty { null }, d.roomName, "${d.dailyCapacity} a day", d.email,
                if (d.active == 0) "inactive" else null,
            ).joinToString(" · ")
            Line(d.name, detail, { editing = d }) { TextButton(onClick = { resetting = d }) { Text("Password") } }
        }
    }

    resetting?.let { d ->
        FormDialog(
            "New password for ${d.name}", listOf(Field("password", "Password (10 or more)", Kind.PASSWORD)),
            state.error, state.busy, { resetting = null },
        ) { v -> model.act({ resetting = null }) { repo.resetPassword(d.memberId, v["password"]) } }
    }

    val data = state.data
    if (data != null && (adding || editing != null)) {
        val d = editing
        val close = { adding = false; editing = null }
        val first = d?.schedules?.firstOrNull()
        val account = if (d != null) emptyList() else listOf(
            Field("email", "Sign-in email"), Field("password", "Password (10 or more)", Kind.PASSWORD),
        )
        FormDialog(
            if (d == null) "Add doctor" else "Edit doctor",
            listOf(Field("name", "Name", initial = d?.name.orEmpty())) + account + listOf(
                Field("department", "Department", initial = d?.department.orEmpty()),
                Field("capacity", "Patients per day", Kind.NUMBER, (d?.dailyCapacity ?: 40).toString()),
                Field("room", "Room", Kind.ONE, d?.roomId.orEmpty(), data.rooms.map { it.id to it.name }),
                Field("services", "Services", Kind.MANY, d?.serviceIds?.joinToString(",").orEmpty(), data.services.map { it.id to it.name }),
                Field("days", "Working days", Kind.MANY, d?.schedules?.map { it.weekday }?.distinct()?.joinToString(",").orEmpty(),
                    DAYS.mapIndexed { i, name -> i.toString() to name }),
                Field("start", "Starts (HH:MM)", initial = first?.start ?: "09:00"),
                Field("end", "Ends (HH:MM)", initial = first?.end ?: "17:00"),
                Field("active", "Active", Kind.TOGGLE, (d?.active != 0).toString()),
            ),
            state.error, state.busy, close,
        ) { v ->
            model.act(close) {
                repo.saveDoctor(d?.id, buildJsonObject {
                    put("name", v["name"]); put("department", v["department"])
                    put("dailyCapacity", v["capacity"].toIntOrNull() ?: 0)
                    put("roomId", v["room"].ifEmpty { null })
                    put("serviceIds", ids(v.list("services")))
                    put("schedules", buildJsonArray {
                        v.list("days").forEach { day ->
                            addJsonObject { put("weekday", day.toInt()); put("start", v["start"]); put("end", v["end"]) }
                        }
                    })
                    put("active", v.flag("active"))
                    if (d == null) { put("email", v["email"]); put("password", v["password"]) }
                })
            }
        }
    }
}

// ---- Staff accounts

@Composable
fun StaffPage(repo: AdminRepository) {
    val model = loader("staff") { repo.staff() }
    val state by model.state.collectAsStateWithLifecycle()
    var adding by remember { mutableStateOf(false) }
    var changing by remember { mutableStateOf<Staff?>(null) }
    var resetting by remember { mutableStateOf<Staff?>(null) }

    Screen(model) { staff ->
        item { AddButton("Add administrator") { adding = true } }
        items(staff, key = { it.id }) { s ->
            val role = if (s.role == "doctor") "Doctor" else "Administrator"
            Line(s.name, "$role · ${s.email} · ${s.status}", { resetting = s }) {
                TextButton(onClick = { changing = s }) { Text(if (s.status == "active") "Suspend" else "Restore") }
            }
        }
        item { Empty("Select a person to set a new password.") }
    }

    changing?.let { s ->
        val suspend = s.status == "active"
        Confirm(
            if (suspend) "Suspend ${s.name}? They are signed out at once." else "Restore access for ${s.name}?",
            if (suspend) "Suspend" else "Restore", { changing = null },
        ) { model.act { repo.setStaffStatus(s.id, if (suspend) "suspended" else "active") } }
    }
    resetting?.let { s ->
        FormDialog(
            "New password for ${s.name}", listOf(Field("password", "Password (10 or more)", Kind.PASSWORD)),
            state.error, state.busy, { resetting = null },
        ) { v -> model.act({ resetting = null }) { repo.resetPassword(s.id, v["password"]) } }
    }
    if (adding) {
        FormDialog(
            "Add administrator",
            listOf(Field("name", "Name"), Field("email", "Email"), Field("password", "Password (10 or more)", Kind.PASSWORD)),
            state.error, state.busy, { adding = false },
        ) { v ->
            model.act({ adding = false }) {
                repo.addAdmin(buildJsonObject { put("name", v["name"]); put("email", v["email"]); put("password", v["password"]) })
            }
        }
    }
}
