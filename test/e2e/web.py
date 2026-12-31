"""Browser run of the patient website against a local `wrangler dev`.
Usage: python3 test/e2e/web.py [base-url]   (needs a fresh local database)"""
import sys
from playwright.sync_api import sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:8787"
PW = "correct-horse-battery"
errors = []

with sync_playwright() as p:
    browser = p.chromium.launch()
    page = browser.new_page(viewport={"width": 390, "height": 844})
    page.on("pageerror", lambda e: errors.append(str(e)))
    req = p.request.new_context(base_url=BASE)

    def call(method, path, token=None, data=None, expect=200):
        headers = {"authorization": f"Bearer {token}"} if token else {}
        res = req.fetch(f"/api{path}", method=method, headers=headers, data=data)
        assert res.status == expect, (path, res.status, res.text())
        return res.json()

    # Hospital registers through the website.
    page.goto(f"{BASE}/register-hospital")
    for label, value in [("Hospital name", "Patan Community Hospital"), ("Address", "Lagankhel, Lalitpur"),
                         ("Hospital phone", "015522266"), ("Administrator name", "Asha Shrestha"),
                         ("Administrator email", "asha@example.com"), ("Password", PW)]:
        page.get_by_label(label).fill(value)
    page.get_by_role("button", name="Register hospital").click()
    page.get_by_text("Registration received").wait_for()

    # Platform administrator is set up and approves it.
    page.goto(f"{BASE}/platform")
    page.get_by_role("button", name="First-time setup").click()
    page.get_by_label("Setup token").fill("local-only-bootstrap-token-000000")
    page.get_by_label("Your name").fill("Root")
    page.get_by_label("Email").fill("root@example.com")
    page.get_by_label("Password").fill(PW)
    page.get_by_role("button", name="Create administrator").click()
    page.get_by_role("button", name="Approve").click()
    page.get_by_text("active").wait_for()
    page.get_by_role("button", name="Sign out").click()

    admin = call("POST", "/auth/staff/login", data={"email": "asha@example.com", "password": PW})["token"]
    room = call("POST", "/admin/rooms", admin, {"name": "Room 2"}, 201)["id"]
    service = call("POST", "/admin/services", admin, {"name": "General medicine", "tokenLimit": 40,
                   "homeBooking": True, "qrEnabled": True}, 201)["id"]
    call("POST", "/admin/doctors", admin, {"name": "Dr. Ramesh Karki", "department": "Medicine",
         "email": "ramesh@example.com", "password": PW, "roomId": room, "dailyCapacity": 40, "serviceIds": [service],
         "schedules": [{"weekday": d, "start": "00:00", "end": "23:59"} for d in range(7)]}, 201)

    # Patient books through the website.
    page.goto(BASE)
    page.get_by_text("Patan Community Hospital").click()
    page.get_by_text("General medicine").click()
    page.get_by_text("Dr. Ramesh Karki").click()
    page.get_by_role("button", name="Create an account").click()
    page.get_by_label("Your name").fill("Sita Tamang")
    page.get_by_label("Email").fill("sita@example.com")
    page.get_by_label("Password").fill(PW)
    page.get_by_role("button", name="Create account").click()
    page.get_by_label("Phone").fill("9800000001")
    page.get_by_role("button", name="Confirm booking").click()
    page.get_by_text("Booking confirmed").wait_for()
    page.screenshot(path="/tmp/token.png")

    # Doctor calls; patient page follows without a reload.
    doctor = call("POST", "/auth/staff/login", data={"email": "ramesh@example.com", "password": PW})["token"]
    queue = call("GET", "/doctor/queues", doctor)[0]["id"]
    token = call("GET", f"/doctor/queues/{queue}", doctor)[0]["id"]
    call("POST", f"/doctor/tokens/{token}/arrive", doctor)
    call("POST", f"/doctor/queues/{queue}/next", doctor)
    page.get_by_text("Your turn now").wait_for(timeout=15000)

    page.goto(f"{BASE}/tokens")
    page.get_by_text("General medicine").wait_for()

    # A patient session cannot open the platform page's data.
    page.goto(f"{BASE}/platform")
    page.get_by_role("heading", name="Platform administrator").wait_for()
    browser.close()

assert not errors, errors
print("web e2e passed")
