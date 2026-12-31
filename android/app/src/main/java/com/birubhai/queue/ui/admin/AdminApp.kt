package com.birubhai.queue.ui.admin

import androidx.compose.runtime.Composable
import com.birubhai.queue.data.AdminRepository
import com.birubhai.queue.data.AuthRepository
import com.birubhai.queue.data.Session
import com.birubhai.queue.ui.Shell

@Composable
fun AdminApp(auth: AuthRepository, session: Session, repo: AdminRepository) {
    val pages = listOf(
        "Dashboard", "Queue management", "Doctors", "Patients", "Rooms", "Services",
        "Staff", "Reports", "Hospital settings",
    )
    Shell(auth, session, pages) { page ->
        when (page) {
            "Dashboard" -> DashboardPage(repo)
            "Queue management" -> QueuesPage(repo)
            "Doctors" -> DoctorsPage(repo)
            "Patients" -> PatientsPage(repo)
            "Rooms" -> RoomsPage(repo)
            "Services" -> ServicesPage(repo)
            "Staff" -> StaffPage(repo)
            "Reports" -> ReportsPage(repo)
            "Hospital settings" -> SettingsPage(repo)
        }
    }
}
