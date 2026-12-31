package com.birubhai.queue.data

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

// Flags arrive from SQLite as 0 or 1.

@Serializable data class Membership(val id: String, val name: String, val role: String)

@Serializable data class LoginResult(
    val token: String? = null, val role: String? = null, val name: String? = null,
    val hospitalName: String? = null, val chooseHospital: List<Membership>? = null,
)

@Serializable data class Queue(
    val id: String, val status: String,
    @SerialName("doctor_id") val doctorId: String, @SerialName("service_id") val serviceId: String,
    @SerialName("doctor_name") val doctorName: String, @SerialName("service_name") val serviceName: String,
    @SerialName("token_prefix") val prefix: String, @SerialName("room_name") val roomName: String? = null,
    val waiting: Int, val booked: Int, val completed: Int,
    @SerialName("current_number") val currentNumber: Int? = null,
)

@Serializable data class Token(
    val id: String, val number: Int, val status: String, val priority: Int, val source: String,
    @SerialName("patient_name") val patientName: String,
)

@Serializable data class Dashboard(
    val date: String, val doctors: Int, val services: Int, val rooms: Int, val patients: Int,
    @SerialName("hospital_status") val hospitalStatus: String, val queues: List<Queue>,
)

@Serializable data class Room(
    val id: String, val name: String, val location: String, val available: Int, val active: Int,
    val doctors: String? = null, val occupied: Int = 0,
)

@Serializable data class Service(
    val id: String, val name: String, val description: String,
    @SerialName("token_prefix") val prefix: String, @SerialName("token_limit") val tokenLimit: Int,
    @SerialName("home_booking") val homeBooking: Int, @SerialName("qr_enabled") val qrEnabled: Int,
    val active: Int, @SerialName("join_url") val joinUrl: String,
    @SerialName("doctor_ids") val doctorIds: List<String>, @SerialName("room_ids") val roomIds: List<String>,
)

@Serializable data class Slot(val weekday: Int, val start: String, val end: String)

@Serializable data class Doctor(
    val id: String, val name: String, val department: String, val email: String,
    @SerialName("room_id") val roomId: String? = null, @SerialName("room_name") val roomName: String? = null,
    @SerialName("daily_capacity") val dailyCapacity: Int, val active: Int,
    @SerialName("member_id") val memberId: String,
    @SerialName("service_ids") val serviceIds: List<String>, val schedules: List<Slot>,
)

@Serializable data class Staff(val id: String, val role: String, val status: String, val name: String, val email: String)

@Serializable data class Visit(
    val number: Int, val status: String, val date: String,
    @SerialName("doctor_name") val doctorName: String = "", @SerialName("service_name") val serviceName: String,
    @SerialName("patient_name") val patientName: String = "",
)

@Serializable data class Patient(
    val id: String, val name: String, val phone: String = "",
    @SerialName("date_of_birth") val dateOfBirth: String? = null, val gender: String? = null,
    val address: String = "", val history: List<Visit> = emptyList(),
    val visits: Int = 0, @SerialName("last_date") val lastDate: String? = null,
)

@Serializable data class Hospital(
    val name: String, val address: String, val phone: String, val about: String, val timezone: String, val status: String,
)

@Serializable data class DoctorReport(
    @SerialName("doctor_name") val doctorName: String, val tokens: Int, val completed: Int,
    @SerialName("no_show") val noShow: Int, val cancelled: Int,
    @SerialName("avg_wait_minutes") val avgWaitMinutes: Double? = null,
)

@Serializable data class Report(val from: String, val to: String, val byDoctor: List<DoctorReport>)

@Serializable data class Activity(val action: String, @SerialName("created_at") val createdAt: String, val actor: String? = null)

@Serializable data class NamedItem(val id: String, val name: String)

@Serializable data class DoctorProfile(
    val name: String, val department: String, @SerialName("daily_capacity") val dailyCapacity: Int,
    @SerialName("room_name") val roomName: String? = null, @SerialName("hospital_name") val hospitalName: String,
    val services: List<NamedItem>, val schedules: List<Slot>,
)
