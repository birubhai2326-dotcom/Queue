package com.birubhai.queue.data

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

class AuthRepository(private val store: SessionStore, baseUrl: String) {
    private val state = MutableStateFlow(store.load())
    val session: StateFlow<Session?> = state

    val api = Api(baseUrl, { state.value?.token }, ::forget)

    /** Returns hospitals to choose from, or null once signed in. */
    suspend fun signIn(email: String, password: String, hospitalId: String?): List<Membership>? {
        val body = buildJsonObject {
            put("email", email.trim()); put("password", password)
            if (hospitalId != null) put("hospitalId", hospitalId)
        }
        val result = api.json.decodeFromString<LoginResult>(api.call("POST", "/auth/staff/login", body))
        val token = result.token ?: return result.chooseHospital
        val session = Session(token, result.role!!, result.name.orEmpty(), result.hospitalName.orEmpty())
        store.save(session)
        state.value = session
        return null
    }

    suspend fun signOut() {
        runCatching { api.call("POST", "/auth/logout") }
        forget()
    }

    suspend fun changePassword(current: String, next: String) {
        api.call("POST", "/auth/password", buildJsonObject { put("current", current); put("next", next) })
        forget()
    }

    private fun forget() {
        store.clear()
        state.value = null
    }
}

class AdminRepository(private val api: Api) {
    suspend fun dashboard(): Dashboard = api.get("/admin/dashboard")
    suspend fun doctors(): List<Doctor> = api.get("/admin/doctors")
    suspend fun services(): List<Service> = api.get("/admin/services")
    suspend fun rooms(): List<Room> = api.get("/admin/rooms")
    suspend fun staff(): List<Staff> = api.get("/admin/staff")
    suspend fun patients(query: String): List<Patient> =
        api.get("/admin/patients?q=" + java.net.URLEncoder.encode(query, "UTF-8"))
    suspend fun patient(id: String): Patient = api.get("/admin/patients/$id")
    suspend fun queues(): List<Queue> = api.get("/admin/queues")
    suspend fun tokens(queueId: String): List<Token> = api.get("/admin/queues/$queueId")
    suspend fun hospital(): Hospital = api.get("/admin/hospital")
    suspend fun report(): Report = api.get("/admin/reports")
    suspend fun activity(): List<Activity> = api.get("/admin/activity")

    suspend fun saveDoctor(id: String?, body: JsonObject) { save("/admin/doctors", id, body) }
    suspend fun saveService(id: String?, body: JsonObject) { save("/admin/services", id, body) }
    suspend fun saveRoom(id: String?, body: JsonObject) { save("/admin/rooms", id, body) }
    suspend fun savePatient(id: String, body: JsonObject) { api.call("PUT", "/admin/patients/$id", body) }
    suspend fun saveHospital(body: JsonObject) { api.call("PUT", "/admin/hospital", body) }
    suspend fun addAdmin(body: JsonObject) { api.call("POST", "/admin/staff", body) }
    suspend fun setStaffStatus(id: String, status: String) {
        api.call("PUT", "/admin/staff/$id/status", buildJsonObject { put("status", status) })
    }
    suspend fun resetPassword(id: String, password: String) {
        api.call("PUT", "/admin/staff/$id/password", buildJsonObject { put("password", password) })
    }
    suspend fun walkIn(body: JsonObject) { api.call("POST", "/admin/walk-ins", body) }
    suspend fun tokenAction(id: String, action: String) { api.call("POST", "/admin/tokens/$id/$action") }
    suspend fun queueAction(id: String, action: String) { api.call("POST", "/admin/queues/$id/$action") }

    private suspend fun save(path: String, id: String?, body: JsonObject) {
        if (id == null) api.call("POST", path, body) else api.call("PUT", "$path/$id", body)
    }
}

class DoctorRepository(private val api: Api) {
    suspend fun profile(): DoctorProfile = api.get("/doctor/me")
    suspend fun queues(): List<Queue> = api.get("/doctor/queues")
    suspend fun tokens(queueId: String): List<Token> = api.get("/doctor/queues/$queueId")
    suspend fun patients(): List<Patient> = api.get("/doctor/patients")
    suspend fun history(): List<Visit> = api.get("/doctor/history")
    suspend fun next(queueId: String) { api.call("POST", "/doctor/queues/$queueId/next") }
    suspend fun queueAction(id: String, action: String) { api.call("POST", "/doctor/queues/$id/$action") }
    suspend fun tokenAction(id: String, action: String) { api.call("POST", "/doctor/tokens/$id/$action") }
}
