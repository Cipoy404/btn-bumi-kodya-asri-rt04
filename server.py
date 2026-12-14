#!/usr/bin/env python3
"""
Backend server & SQLite database for Aplikasi BTN Bumi Kodya Asri RT 04.
Zero external dependencies (Python 3 standard library + sqlite3).
"""

import json
import os
import re
import secrets
import sqlite3
import sys
import urllib.parse
from datetime import datetime, timezone
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent
PUBLIC_DIR = ROOT_DIR / "public"
DATA_DIR = Path(os.environ.get("DATA_DIR", str(ROOT_DIR / "data")))
DB_PATH = Path(os.environ.get("DB_PATH", str(DATA_DIR / "btn_rt04.db")))
PILOT_RESIDENTS_JS = PUBLIC_DIR / "pilot-residents.js"


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def uid(prefix: str) -> str:
    return f"{prefix}-{secrets.token_hex(4).upper()}"


def load_pilot_residents() -> list[dict]:
    text = PILOT_RESIDENTS_JS.read_text(encoding="utf-8")
    match = re.search(r"export\s+default\s*(\[[\s\S]*\])\s*;?\s*$", text)
    if not match:
        raise RuntimeError("Tidak dapat membaca data warga dari pilot-residents.js")
    return json.loads(match.group(1))


def get_conn() -> sqlite3.Connection:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(DB_PATH, timeout=30.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA journal_mode = WAL")
    return conn


def build_default_state(pilot: list[dict]) -> dict:
    now = datetime.now()
    month = now.month
    year = now.year
    due_date = f"{year}-{month:02d}-28"

    residents = [
        {
            "id": item["id"],
            "number": item["number"],
            "name": item["name"],
            "unit": item["unit"],
            "phone": "",
            "whatsapp": {
                "number": "",
                "pendingNumber": "",
                "status": "Belum Terdaftar",
                "notificationsEnabled": False,
                "registeredAt": "",
                "verifiedAt": "",
                "consentAt": "",
                "history": [],
            },
            "category": item["category"],
            "tariff": item["tariff"],
            "status": item["status"],
            "pin": "1234",
        }
        for item in pilot
    ]

    bills = []
    for index, item in enumerate(residents):
        paid = index == 1
        bills.append(
            {
                "id": f"INV-RT04-{index + 1:03d}",
                "residentId": item["id"],
                "name": "Iuran Lingkungan",
                "month": month,
                "year": year,
                "amount": item["tariff"],
                "breakdown": [
                    {
                        "label": "Kebersihan, keamanan, dan fasilitas lingkungan",
                        "amount": item["tariff"],
                    }
                ],
                "status": "Lunas" if paid else "Belum Dibayar",
                "dueDate": due_date,
                "description": f"Tagihan iuran lingkungan untuk {item['unit']}.",
                "instructions": "1. Periksa rincian tagihan.\n2. Pilih QRIS atau tunai.\n3. Tunggu verifikasi pengurus.",
                "paymentMethod": "Tunai" if paid else "",
                "cashStage": "Uang Diterima" if paid else "",
                "cashReceivedAmount": item["tariff"] if paid else 0,
                "cashReceivedBy": "Bendahara RT 04" if paid else "",
                "cashReceivedAt": now_iso() if paid else "",
                "receiptNumber": "KWT-RT04-001" if paid else "",
                "proofName": "",
                "proofData": "",
                "proofHash": "",
                "paidAt": now.strftime("%Y-%m-%d") if paid else "",
                "submittedAt": "",
                "rejectionReason": "",
                "verifiedBy": "Admin RT 04" if paid else "",
                "verifiedAt": now_iso() if paid else "",
            }
        )

    return {
        "version": 4,
        "settings": {
            "brandName": "BTN Bumi Kodya Asri RT 04",
            "rtName": "BTN Bumi Kodya Asri RT 04",
            "adminPin": "0404",
            "defaultResidentPin": "1234",
            "bankName": "Bank BTN / Kas RT 04",
            "bankNumber": "Hubungi Bendahara RT 04",
            "sourceNote": "Data tersimpan permanen pada database SQLite lokal.",
            "qrisImageData": "",
            "qrisFileName": "",
            "paymentMethod": "QRIS resmi Bendahara RT 04",
            "defaultBillName": "Iuran Lingkungan",
            "defaultDescription": "Iuran lingkungan BTN Bumi Kodya Asri RT 04.",
            "paymentInstructions": "1. Periksa rincian tagihan.\n2. Pilih QRIS atau tunai.\n3. Tunggu verifikasi pengurus.",
            "breakdownByTariff": {
                "70000": "Kebersihan, keamanan, dan fasilitas lingkungan|70000",
                "80000": "Kebersihan, keamanan, dan fasilitas lingkungan|80000",
                "100000": "Kebersihan, keamanan, dan fasilitas lingkungan|100000",
            },
        },
        "bills": bills,
        "donations": [],
        "donationCampaigns": [
            {
                "id": "DON-CAMP-001",
                "title": "Kegiatan Lingkungan RT 04",
                "description": "Program sumbangan sukarela untuk kegiatan sosial dan kebersihan lingkungan.",
                "dueDate": "",
                "target": 0,
                "status": "Aktif",
                "createdAt": now_iso(),
            }
        ],
        "cash": [
            {
                "id": "KAS-RT04-001",
                "sourceBillId": bills[1]["id"],
                "type": "Pemasukan",
                "category": "Iuran Tunai",
                "description": "Iuran lingkungan tunai",
                "amount": bills[1]["amount"],
                "date": now.strftime("%Y-%m-%d"),
                "receivedBy": "Bendahara RT 04",
            }
        ],
        "guests": [],
        "notifications": [],
    }


def init_db() -> None:
    pilot = load_pilot_residents()
    with get_conn() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS residents (
                id TEXT PRIMARY KEY,
                number INTEGER NOT NULL,
                name TEXT NOT NULL,
                unit TEXT NOT NULL,
                phone TEXT DEFAULT '',
                whatsapp_json TEXT NOT NULL,
                category TEXT NOT NULL,
                tariff INTEGER NOT NULL,
                status TEXT NOT NULL DEFAULT 'Aktif',
                pin TEXT NOT NULL DEFAULT '1234',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS streets (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL UNIQUE COLLATE NOCASE,
                description TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS house_street_assignments (
                resident_id TEXT PRIMARY KEY REFERENCES residents(id) ON DELETE CASCADE,
                street_id TEXT NOT NULL REFERENCES streets(id) ON DELETE RESTRICT,
                assigned_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_hsa_street_id ON house_street_assignments(street_id);

            CREATE TABLE IF NOT EXISTS announcements (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                content TEXT NOT NULL,
                created_by TEXT NOT NULL DEFAULT 'Admin RT 04',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS audit_logs (
                id TEXT PRIMARY KEY,
                actor_role TEXT NOT NULL,
                actor_id TEXT NOT NULL,
                action TEXT NOT NULL,
                detail TEXT NOT NULL,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS sessions (
                token TEXT PRIMARY KEY,
                role TEXT NOT NULL CHECK(role IN ('admin', 'resident')),
                resident_id TEXT,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS app_kv (
                key TEXT PRIMARY KEY,
                value_json TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            """
        )

        # Seed existing residents only if residents table is empty
        count = conn.execute("SELECT COUNT(*) FROM residents").fetchone()[0]
        if count == 0:
            ts = now_iso()
            default_wa = json.dumps(
                {
                    "number": "",
                    "pendingNumber": "",
                    "status": "Belum Terdaftar",
                    "notificationsEnabled": False,
                    "registeredAt": "",
                    "verifiedAt": "",
                    "consentAt": "",
                    "history": [],
                }
            )
            conn.executemany(
                """
                INSERT INTO residents
                (id, number, name, unit, phone, whatsapp_json, category, tariff, status, pin, created_at, updated_at)
                VALUES (?, ?, ?, ?, '', ?, ?, ?, ?, '1234', ?, ?)
                """,
                [
                    (
                        r["id"],
                        int(r["number"]),
                        r["name"],
                        r["unit"],
                        default_wa,
                        r["category"],
                        int(r["tariff"]),
                        r["status"],
                        ts,
                        ts,
                    )
                    for r in pilot
                ],
            )

        # Seed app_kv if empty
        kv_count = conn.execute("SELECT COUNT(*) FROM app_kv").fetchone()[0]
        if kv_count == 0:
            default_state = build_default_state(pilot)
            ts = now_iso()
            for key, val in default_state.items():
                conn.execute(
                    "INSERT INTO app_kv (key, value_json, updated_at) VALUES (?, ?, ?)",
                    (key, json.dumps(val), ts),
                )


def log_audit(conn: sqlite3.Connection, actor_role: str, actor_id: str, action: str, detail: str) -> None:
    conn.execute(
        "INSERT INTO audit_logs (id, actor_role, actor_id, action, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        (uid("LOG"), actor_role, actor_id, action, detail, now_iso()),
    )


def get_kv(conn: sqlite3.Connection, key: str, default=None):
    row = conn.execute("SELECT value_json FROM app_kv WHERE key = ?", (key,)).fetchone()
    return json.loads(row["value_json"]) if row else default


def set_kv(conn: sqlite3.Connection, key: str, value) -> None:
    conn.execute(
        """
        INSERT INTO app_kv (key, value_json, updated_at) VALUES (?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
        """,
        (key, json.dumps(value), now_iso()),
    )


def fetch_residents_with_streets(conn: sqlite3.Connection) -> list[dict]:
    rows = conn.execute(
        """
        SELECT
            r.id, r.number, r.name, r.unit, r.phone, r.whatsapp_json,
            r.category, r.tariff, r.status, r.pin,
            hsa.street_id, s.name AS street_name
        FROM residents r
        LEFT JOIN house_street_assignments hsa ON hsa.resident_id = r.id
        LEFT JOIN streets s ON s.id = hsa.street_id
        ORDER BY r.number ASC, r.id ASC
        """
    ).fetchall()
    result = []
    for row in rows:
        result.append(
            {
                "id": row["id"],
                "number": row["number"],
                "name": row["name"],
                "unit": row["unit"],
                "phone": row["phone"] or "",
                "whatsapp": json.loads(row["whatsapp_json"]),
                "category": row["category"],
                "tariff": row["tariff"],
                "status": row["status"],
                "pin": row["pin"],
                "streetId": row["street_id"],
                "streetName": row["street_name"] or "",
            }
        )
    return result


def fetch_streets_summary(conn: sqlite3.Connection) -> dict:
    streets_rows = conn.execute(
        """
        SELECT
            s.id, s.name, s.description, s.created_at, s.updated_at,
            COUNT(hsa.resident_id) AS house_count
        FROM streets s
        LEFT JOIN house_street_assignments hsa ON hsa.street_id = s.id
        GROUP BY s.id
        ORDER BY s.name COLLATE NOCASE ASC
        """
    ).fetchall()

    total_houses = conn.execute("SELECT COUNT(*) FROM residents").fetchone()[0]
    assigned_houses = conn.execute("SELECT COUNT(*) FROM house_street_assignments").fetchone()[0]

    streets = []
    for row in streets_rows:
        members = conn.execute(
            """
            SELECT r.id, r.number, r.name, r.unit
            FROM house_street_assignments hsa
            JOIN residents r ON r.id = hsa.resident_id
            WHERE hsa.street_id = ?
            ORDER BY r.number ASC, r.id ASC
            """,
            (row["id"],),
        ).fetchall()
        streets.append(
            {
                "id": row["id"],
                "name": row["name"],
                "description": row["description"] or "",
                "houseCount": row["house_count"],
                "houses": [
                    {"id": m["id"], "number": m["number"], "name": m["name"], "unit": m["unit"]}
                    for m in members
                ],
                "createdAt": row["created_at"],
                "updatedAt": row["updated_at"],
            }
        )

    return {
        "stats": {
            "totalStreets": len(streets),
            "totalHouses": total_houses,
            "assignedHouses": assigned_houses,
            "unassignedHouses": max(0, total_houses - assigned_houses),
        },
        "streets": streets,
    }


def fetch_announcements(conn: sqlite3.Connection) -> list[dict]:
    rows = conn.execute(
        "SELECT id, title, content, created_by, created_at FROM announcements ORDER BY created_at DESC LIMIT 30"
    ).fetchall()
    return [
        {
            "id": r["id"],
            "title": r["title"],
            "content": r["content"],
            "createdBy": r["created_by"],
            "createdAt": r["created_at"],
        }
        for r in rows
    ]


def fetch_audit_logs(conn: sqlite3.Connection, limit: int = 100) -> list[dict]:
    rows = conn.execute(
        "SELECT id, actor_role, actor_id, action, detail, created_at FROM audit_logs ORDER BY created_at DESC LIMIT ?",
        (limit,),
    ).fetchall()
    return [
        {
            "id": r["id"],
            "actorRole": r["actor_role"],
            "actorId": r["actor_id"],
            "action": r["action"],
            "detail": r["detail"],
            "at": r["created_at"],
        }
        for r in rows
    ]


def build_full_state(conn: sqlite3.Connection, role: str | None = None, resident_id: str | None = None) -> dict:
    settings = get_kv(conn, "settings", {})
    safe_settings = dict(settings)
    if role != "admin":
        safe_settings.pop("adminPin", None)
        safe_settings.pop("defaultResidentPin", None)

    residents = fetch_residents_with_streets(conn)
    if role != "admin":
        # Strip resident PINs for non-admin responses
        for r in residents:
            r.pop("pin", None)

    state = {
        "version": 4,
        "settings": safe_settings,
        "residents": residents,
        "bills": get_kv(conn, "bills", []),
        "donations": get_kv(conn, "donations", []),
        "donationCampaigns": get_kv(conn, "donationCampaigns", []),
        "cash": get_kv(conn, "cash", []),
        "guests": get_kv(conn, "guests", []),
        "notifications": get_kv(conn, "notifications", []),
        "announcements": fetch_announcements(conn),
        "audit": fetch_audit_logs(conn, 100) if role == "admin" else [],
    }
    if role == "admin":
        street_data = fetch_streets_summary(conn)
        state["streets"] = street_data["streets"]
        state["streetStats"] = street_data["stats"]
    return state


class AppHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(PUBLIC_DIR), **kwargs)

    def log_message(self, format, *args):
        sys.stderr.write(f"[BTN-RT04] {self.address_string()} - {format % args}\n")

    def send_json(self, status: int, payload: dict) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def read_json(self) -> dict:
        length = int(self.headers.get("Content-Length", "0") or "0")
        if length <= 0:
            return {}
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def get_session(self, conn: sqlite3.Connection) -> dict | None:
        auth = self.headers.get("Authorization", "")
        token = ""
        if auth.lower().startswith("bearer "):
            token = auth[7:].strip()
        if not token:
            return None
        row = conn.execute(
            "SELECT token, role, resident_id, created_at FROM sessions WHERE token = ?",
            (token,),
        ).fetchone()
        if not row:
            return None
        return {"token": row["token"], "role": row["role"], "residentId": row["resident_id"]}

    def require_auth(self, conn: sqlite3.Connection, role: str | None = None) -> dict | None:
        sess = self.get_session(conn)
        if not sess:
            self.send_json(HTTPStatus.UNAUTHORIZED, {"error": "Silakan login terlebih dahulu."})
            return None
        if role and sess["role"] != role:
            self.send_json(HTTPStatus.FORBIDDEN, {"error": "Akses ditolak. Hanya Admin RT yang berwenang."})
            return None
        return sess

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        query = urllib.parse.parse_qs(parsed.query)

        if not path.startswith("/api/"):
            return super().do_GET()

        try:
            with get_conn() as conn:
                if path == "/api/health":
                    return self.send_json(200, {"ok": True, "database": "sqlite3"})

                if path == "/api/whatsapp/status":
                    return self.send_json(200, {"providerConfigured": False})

                if path == "/api/auth/me":
                    sess = self.get_session(conn)
                    return self.send_json(200, {"session": sess})

                if path == "/api/public/residents":
                    rows = conn.execute(
                        "SELECT id, number, name, unit FROM residents WHERE status = 'Aktif' ORDER BY number ASC"
                    ).fetchall()
                    return self.send_json(
                        200,
                        {
                            "residents": [
                                {"id": r["id"], "number": r["number"], "name": r["name"], "unit": r["unit"]}
                                for r in rows
                            ]
                        },
                    )

                if path == "/api/state":
                    sess = self.get_session(conn)
                    role = sess["role"] if sess else None
                    res_id = sess["residentId"] if sess else None
                    return self.send_json(200, build_full_state(conn, role=role, resident_id=res_id))

                if path == "/api/announcements":
                    return self.send_json(200, {"announcements": fetch_announcements(conn)})

                # Resident-only (or admin previewing a resident) address lookup from DB
                if path == "/api/resident/address":
                    sess = self.require_auth(conn)
                    if not sess:
                        return
                    target_id = sess["residentId"]
                    if sess["role"] == "admin":
                        target_id = query.get("residentId", [""])[0]
                    if not target_id:
                        return self.send_json(400, {"error": "ID warga tidak ditemukan."})
                    row = conn.execute(
                        """
                        SELECT r.id, r.number, r.name, r.unit, hsa.street_id, s.name AS street_name
                        FROM residents r
                        LEFT JOIN house_street_assignments hsa ON hsa.resident_id = r.id
                        LEFT JOIN streets s ON s.id = hsa.street_id
                        WHERE r.id = ?
                        """,
                        (target_id,),
                    ).fetchone()
                    if not row:
                        return self.send_json(404, {"error": "Data rumah warga tidak ditemukan."})
                    return self.send_json(
                        200,
                        {
                            "residentId": row["id"],
                            "houseNumber": str(row["number"]).zfill(2),
                            "number": row["number"],
                            "name": row["name"],
                            "unit": row["unit"],
                            "streetId": row["street_id"],
                            "streetName": row["street_name"] or "Belum Ditentukan",
                            "assigned": bool(row["street_id"]),
                        },
                    )

                # Admin-only street management endpoints
                if path == "/api/admin/streets":
                    if not self.require_auth(conn, role="admin"):
                        return
                    data = fetch_streets_summary(conn)
                    q = query.get("q", [""])[0].strip().lower()
                    if q:
                        data["streets"] = [
                            s
                            for s in data["streets"]
                            if q in s["name"].lower() or q in s["description"].lower()
                        ]
                    return self.send_json(200, data)

                match_houses = re.fullmatch(r"/api/admin/streets/([^/]+)/houses", path)
                if match_houses:
                    if not self.require_auth(conn, role="admin"):
                        return
                    street_id = urllib.parse.unquote(match_houses.group(1))
                    street = conn.execute(
                        "SELECT id, name, description FROM streets WHERE id = ?", (street_id,)
                    ).fetchone()
                    if not street:
                        return self.send_json(404, {"error": "Data jalan tidak ditemukan."})
                    rows = conn.execute(
                        """
                        SELECT
                            r.id, r.number, r.name, r.unit, r.status,
                            hsa.street_id, s.name AS street_name
                        FROM residents r
                        LEFT JOIN house_street_assignments hsa ON hsa.resident_id = r.id
                        LEFT JOIN streets s ON s.id = hsa.street_id
                        ORDER BY r.number ASC, r.id ASC
                        """
                    ).fetchall()
                    houses = [
                        {
                            "id": r["id"],
                            "number": r["number"],
                            "houseNumber": str(r["number"]).zfill(2),
                            "name": r["name"],
                            "unit": r["unit"],
                            "status": r["status"],
                            "streetId": r["street_id"],
                            "streetName": r["street_name"] or "",
                            "inThisStreet": r["street_id"] == street_id,
                            "assignmentStatus": "Sudah Memiliki Jalan"
                            if r["street_id"]
                            else "Belum Ditentukan",
                        }
                        for r in rows
                    ]
                    return self.send_json(
                        200,
                        {
                            "street": {
                                "id": street["id"],
                                "name": street["name"],
                                "description": street["description"],
                            },
                            "houses": houses,
                        },
                    )

                if path == "/api/admin/audit":
                    if not self.require_auth(conn, role="admin"):
                        return
                    return self.send_json(200, {"audit": fetch_audit_logs(conn, 100)})

                return self.send_json(404, {"error": "Endpoint tidak ditemukan."})
        except Exception as exc:
            return self.send_json(500, {"error": f"Kesalahan server: {exc}"})

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path

        try:
            body = self.read_json()
        except Exception:
            return self.send_json(400, {"error": "Format JSON tidak valid."})

        try:
            with get_conn() as conn:
                if path == "/api/auth/admin":
                    pin = str(body.get("pin", "")).strip()
                    settings = get_kv(conn, "settings", {})
                    expected_pin = str(settings.get("adminPin", "0404"))
                    if not pin or pin != expected_pin:
                        return self.send_json(401, {"error": "PIN Admin salah."})
                    token = secrets.token_urlsafe(32)
                    conn.execute(
                        "INSERT INTO sessions (token, role, resident_id, created_at) VALUES (?, 'admin', NULL, ?)",
                        (token, now_iso()),
                    )
                    log_audit(conn, "admin", "ADMIN", "Login Admin", "Admin RT 04 masuk ke aplikasi")
                    conn.commit()
                    return self.send_json(200, {"token": token, "role": "admin"})

                if path == "/api/auth/resident":
                    name_input = str(body.get("name", "")).strip().lower()
                    res_id = str(body.get("residentId", "")).strip()
                    row = None
                    if res_id:
                        row = conn.execute(
                            "SELECT id, name, status FROM residents WHERE id = ?", (res_id,)
                        ).fetchone()
                    elif name_input:
                        rows = conn.execute("SELECT id, name, status FROM residents").fetchall()
                        norm = re.sub(r"\s+", " ", name_input)
                        for r in rows:
                            if re.sub(r"\s+", " ", r["name"].strip().lower()) == norm:
                                row = r
                                break
                    if not row:
                        return self.send_json(404, {"error": "Nama warga tidak ditemukan pada daftar."})
                    if row["status"] != "Aktif":
                        return self.send_json(403, {"error": "Akun warga sedang tidak aktif."})
                    token = secrets.token_urlsafe(32)
                    conn.execute(
                        "INSERT INTO sessions (token, role, resident_id, created_at) VALUES (?, 'resident', ?, ?)",
                        (token, row["id"], now_iso()),
                    )
                    conn.commit()
                    return self.send_json(
                        200,
                        {"token": token, "role": "resident", "residentId": row["id"], "name": row["name"]},
                    )

                if path == "/api/auth/logout":
                    sess = self.get_session(conn)
                    if sess:
                        conn.execute("DELETE FROM sessions WHERE token = ?", (sess["token"],))
                    return self.send_json(200, {"ok": True})

                # Admin: Create Street
                if path == "/api/admin/streets":
                    if not self.require_auth(conn, role="admin"):
                        return
                    name = re.sub(r"\s+", " ", str(body.get("name", "")).strip())
                    description = str(body.get("description", "")).strip()
                    if len(name) < 2:
                        return self.send_json(400, {"error": "Nama jalan minimal 2 karakter."})
                    exists = conn.execute(
                        "SELECT id FROM streets WHERE lower(name) = lower(?)", (name,)
                    ).fetchone()
                    if exists:
                        return self.send_json(409, {"error": f"Nama jalan '{name}' sudah terdaftar."})
                    street_id = uid("JLN")
                    ts = now_iso()
                    conn.execute(
                        "INSERT INTO streets (id, name, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
                        (street_id, name, description, ts, ts),
                    )
                    log_audit(conn, "admin", "ADMIN", "Jalan ditambahkan", f"{name} ({street_id})")
                    conn.commit()
                    return self.send_json(
                        201,
                        {
                            "street": {
                                "id": street_id,
                                "name": name,
                                "description": description,
                                "houseCount": 0,
                                "houses": [],
                                "createdAt": ts,
                                "updatedAt": ts,
                            }
                        },
                    )

                # Admin: Create Announcement
                if path == "/api/admin/announcements":
                    if not self.require_auth(conn, role="admin"):
                        return
                    title = str(body.get("title", "")).strip()
                    content = str(body.get("content", "")).strip()
                    if len(title) < 3 or len(content) < 5:
                        return self.send_json(
                            400, {"error": "Judul (min. 3 karakter) dan isi pengumuman (min. 5 karakter) wajib diisi."}
                        )
                    ann_id = uid("PNG")
                    ts = now_iso()
                    conn.execute(
                        "INSERT INTO announcements (id, title, content, created_by, created_at) VALUES (?, ?, ?, 'Admin RT 04', ?)",
                        (ann_id, title, content, ts),
                    )
                    log_audit(conn, "admin", "ADMIN", "Pengumuman diterbitkan", title)
                    conn.commit()
                    return self.send_json(201, {"id": ann_id, "title": title, "content": content, "createdAt": ts})

                return self.send_json(404, {"error": "Endpoint tidak ditemukan."})
        except Exception as exc:
            return self.send_json(500, {"error": f"Kesalahan server: {exc}"})

    def do_PUT(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path

        try:
            body = self.read_json()
        except Exception:
            return self.send_json(400, {"error": "Format JSON tidak valid."})

        try:
            with get_conn() as conn:
                # Sync operational state (bills, cash, donations, guests, residents, settings)
                if path == "/api/state":
                    sess = self.require_auth(conn)
                    if not sess:
                        return
                    action = str(body.get("action", "Data diperbarui"))
                    detail = str(body.get("detail", ""))
                    state = body.get("state") or {}
                    if sess["role"] == "admin":
                        if "settings" in state and isinstance(state["settings"], dict):
                            current_settings = get_kv(conn, "settings", {})
                            merged = {**current_settings, **state["settings"]}
                            set_kv(conn, "settings", merged)
                        for k in ("bills", "donations", "donationCampaigns", "cash", "guests", "notifications"):
                            if k in state and isinstance(state[k], list):
                                set_kv(conn, k, state[k])
                        if "residents" in state and isinstance(state["residents"], list):
                            ts = now_iso()
                            for r in state["residents"]:
                                rid = str(r.get("id", "")).strip()
                                if not rid:
                                    continue
                                existing = conn.execute("SELECT id FROM residents WHERE id = ?", (rid,)).fetchone()
                                wa_json = json.dumps(r.get("whatsapp") or {})
                                if existing:
                                    conn.execute(
                                        """
                                        UPDATE residents
                                        SET name = ?, unit = ?, phone = ?, whatsapp_json = ?,
                                            category = ?, tariff = ?, status = ?, updated_at = ?
                                        WHERE id = ?
                                        """,
                                        (
                                            r["name"],
                                            r["unit"],
                                            r.get("phone", ""),
                                            wa_json,
                                            r["category"],
                                            int(r["tariff"]),
                                            r["status"],
                                            ts,
                                            rid,
                                        ),
                                    )
                                else:
                                    conn.execute(
                                        """
                                        INSERT INTO residents
                                        (id, number, name, unit, phone, whatsapp_json, category, tariff, status, pin, created_at, updated_at)
                                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                                        """,
                                        (
                                            rid,
                                            int(r.get("number", 0)),
                                            r["name"],
                                            r["unit"],
                                            r.get("phone", ""),
                                            wa_json,
                                            r["category"],
                                            int(r["tariff"]),
                                            r["status"],
                                            r.get("pin", "1234"),
                                            ts,
                                            ts,
                                        ),
                                    )
                        log_audit(conn, "admin", "ADMIN", action, detail)
                    else:
                        # Resident can only update their own bills/donations/guests
                        res_id = sess["residentId"]
                        if "bills" in state and isinstance(state["bills"], list):
                            existing_bills = get_kv(conn, "bills", [])
                            incoming_mine = {
                                b["id"]: b for b in state["bills"] if b.get("residentId") == res_id
                            }
                            merged_bills = [
                                incoming_mine.get(b["id"], b) if b.get("residentId") == res_id else b
                                for b in existing_bills
                            ]
                            set_kv(conn, "bills", merged_bills)
                        if "donations" in state and isinstance(state["donations"], list):
                            existing_don = get_kv(conn, "donations", [])
                            existing_ids = {d["id"] for d in existing_don}
                            for d in state["donations"]:
                                if d.get("residentId") == res_id and d["id"] not in existing_ids:
                                    existing_don.append(d)
                            set_kv(conn, "donations", existing_don)
                        if "guests" in state and isinstance(state["guests"], list):
                            existing_guests = get_kv(conn, "guests", [])
                            existing_ids = {g["id"] for g in existing_guests}
                            for g in state["guests"]:
                                if g.get("residentId") == res_id and g["id"] not in existing_ids:
                                    existing_guests.append(g)
                            set_kv(conn, "guests", existing_guests)
                        log_audit(conn, "resident", res_id, action, detail)
                    conn.commit()
                    return self.send_json(200, build_full_state(conn, role=sess["role"], resident_id=sess["residentId"]))

                # Admin: Update Street Name / Description
                match_street = re.fullmatch(r"/api/admin/streets/([^/]+)", path)
                if match_street:
                    if not self.require_auth(conn, role="admin"):
                        return
                    street_id = urllib.parse.unquote(match_street.group(1))
                    existing = conn.execute("SELECT id, name, description FROM streets WHERE id = ?", (street_id,)).fetchone()
                    if not existing:
                        return self.send_json(404, {"error": "Data jalan tidak ditemukan."})
                    name = re.sub(r"\s+", " ", str(body.get("name", "")).strip())
                    description = str(body.get("description", existing["description"])).strip()
                    if len(name) < 2:
                        return self.send_json(400, {"error": "Nama jalan minimal 2 karakter."})
                    dup = conn.execute(
                        "SELECT id FROM streets WHERE lower(name) = lower(?) AND id != ?",
                        (name, street_id),
                    ).fetchone()
                    if dup:
                        return self.send_json(409, {"error": f"Nama jalan '{name}' sudah digunakan."})
                    ts = now_iso()
                    conn.execute(
                        "UPDATE streets SET name = ?, description = ?, updated_at = ? WHERE id = ?",
                        (name, description, ts, street_id),
                    )
                    log_audit(
                        conn,
                        "admin",
                        "ADMIN",
                        "Nama jalan diubah",
                        f"{existing['name']} -> {name}",
                    )
                    conn.commit()
                    return self.send_json(200, {"ok": True, "id": street_id, "name": name, "description": description})

                # Admin: Bulk assign / move / unassign houses for a street (atomic transaction)
                match_assign = re.fullmatch(r"/api/admin/streets/([^/]+)/houses", path)
                if match_assign:
                    if not self.require_auth(conn, role="admin"):
                        return
                    street_id = urllib.parse.unquote(match_assign.group(1))
                    street = conn.execute("SELECT id, name FROM streets WHERE id = ?", (street_id,)).fetchone()
                    if not street:
                        return self.send_json(404, {"error": "Data jalan tidak ditemukan."})

                    raw_ids = body.get("residentIds")
                    if not isinstance(raw_ids, list):
                        return self.send_json(400, {"error": "Daftar nomor rumah (residentIds) harus berupa array."})
                    selected_ids = list(dict.fromkeys(str(x).strip() for x in raw_ids if str(x).strip()))

                    # Verify every selected ID exists in existing residents table (never create duplicates)
                    if selected_ids:
                        placeholders = ",".join("?" for _ in selected_ids)
                        found = conn.execute(
                            f"SELECT id FROM residents WHERE id IN ({placeholders})", selected_ids
                        ).fetchall()
                        found_set = {r["id"] for r in found}
                        missing = [rid for rid in selected_ids if rid not in found_set]
                        if missing:
                            return self.send_json(
                                400,
                                {"error": f"ID rumah tidak ditemukan di database: {', '.join(missing[:5])}"},
                            )

                    ts = now_iso()
                    # Current members of this street
                    current_rows = conn.execute(
                        "SELECT resident_id FROM house_street_assignments WHERE street_id = ?",
                        (street_id,),
                    ).fetchall()
                    current_set = {r["resident_id"] for r in current_rows}
                    selected_set = set(selected_ids)

                    # 1. Remove houses that were unchecked from this street (does NOT delete residents!)
                    to_remove = list(current_set - selected_set)
                    if to_remove:
                        placeholders = ",".join("?" for _ in to_remove)
                        conn.execute(
                            f"DELETE FROM house_street_assignments WHERE street_id = ? AND resident_id IN ({placeholders})",
                            [street_id, *to_remove],
                        )

                    # 2. Upsert selected houses (automatically moves them if they belonged to another street!)
                    moved_count = 0
                    added_count = 0
                    for rid in selected_ids:
                        prev = conn.execute(
                            "SELECT street_id FROM house_street_assignments WHERE resident_id = ?",
                            (rid,),
                        ).fetchone()
                        if prev is None:
                            conn.execute(
                                """
                                INSERT INTO house_street_assignments (resident_id, street_id, assigned_at, updated_at)
                                VALUES (?, ?, ?, ?)
                                """,
                                (rid, street_id, ts, ts),
                            )
                            added_count += 1
                        elif prev["street_id"] != street_id:
                            conn.execute(
                                """
                                UPDATE house_street_assignments
                                SET street_id = ?, updated_at = ?
                                WHERE resident_id = ?
                                """,
                                (street_id, ts, rid),
                            )
                            moved_count += 1

                    log_audit(
                        conn,
                        "admin",
                        "ADMIN",
                        "Pengaturan rumah jalan disimpan",
                        f"{street['name']}: {len(selected_ids)} rumah (+{added_count} baru, {moved_count} dipindah, -{len(to_remove)} dilepas)",
                    )
                    conn.commit()
                    return self.send_json(
                        200,
                        {
                            "ok": True,
                            "streetId": street_id,
                            "streetName": street["name"],
                            "assignedCount": len(selected_ids),
                            "addedCount": added_count,
                            "movedCount": moved_count,
                            "removedCount": len(to_remove),
                        },
                    )

                return self.send_json(404, {"error": "Endpoint tidak ditemukan."})
        except Exception as exc:
            return self.send_json(500, {"error": f"Kesalahan server: {exc}"})

    def do_DELETE(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        query = urllib.parse.parse_qs(parsed.query)

        try:
            with get_conn() as conn:
                # Admin: Delete street (with validation & safe unassign)
                match_street = re.fullmatch(r"/api/admin/streets/([^/]+)", path)
                if match_street:
                    if not self.require_auth(conn, role="admin"):
                        return
                    street_id = urllib.parse.unquote(match_street.group(1))
                    street = conn.execute("SELECT id, name FROM streets WHERE id = ?", (street_id,)).fetchone()
                    if not street:
                        return self.send_json(404, {"error": "Data jalan tidak ditemukan."})
                    linked_count = conn.execute(
                        "SELECT COUNT(*) FROM house_street_assignments WHERE street_id = ?",
                        (street_id,),
                    ).fetchone()[0]
                    force = query.get("force", ["false"])[0].lower() == "true"
                    if linked_count > 0 and not force:
                        return self.send_json(
                            409,
                            {
                                "error": f"Jalan '{street['name']}' masih memiliki {linked_count} rumah terhubung. Konfirmasi untuk melepas relasi rumah terlebih dahulu sebelum menghapus jalan.",
                                "requiresConfirmation": True,
                                "linkedCount": linked_count,
                            },
                        )
                    # Unassign houses safely (NEVER deletes residents/houses!)
                    if linked_count > 0:
                        conn.execute("DELETE FROM house_street_assignments WHERE street_id = ?", (street_id,))
                    conn.execute("DELETE FROM streets WHERE id = ?", (street_id,))
                    log_audit(
                        conn,
                        "admin",
                        "ADMIN",
                        "Jalan dihapus",
                        f"{street['name']} ({linked_count} rumah dilepas ke Belum Ditentukan)",
                    )
                    conn.commit()
                    return self.send_json(
                        200,
                        {"ok": True, "deletedStreet": street["name"], "unassignedHouses": linked_count},
                    )

                # Admin: Unassign single house from its street
                match_house = re.fullmatch(r"/api/admin/houses/([^/]+)/street", path)
                if match_house:
                    if not self.require_auth(conn, role="admin"):
                        return
                    resident_id = urllib.parse.unquote(match_house.group(1))
                    res = conn.execute("SELECT id, name, number FROM residents WHERE id = ?", (resident_id,)).fetchone()
                    if not res:
                        return self.send_json(404, {"error": "Data rumah tidak ditemukan."})
                    conn.execute("DELETE FROM house_street_assignments WHERE resident_id = ?", (resident_id,))
                    log_audit(
                        conn,
                        "admin",
                        "ADMIN",
                        "Relasi jalan rumah dilepas",
                        f"No. {res['number']} ({res['name']}) -> Belum Ditentukan",
                    )
                    conn.commit()
                    return self.send_json(200, {"ok": True})

                # Admin: Delete announcement
                match_ann = re.fullmatch(r"/api/admin/announcements/([^/]+)", path)
                if match_ann:
                    if not self.require_auth(conn, role="admin"):
                        return
                    ann_id = urllib.parse.unquote(match_ann.group(1))
                    row = conn.execute("SELECT id, title FROM announcements WHERE id = ?", (ann_id,)).fetchone()
                    if not row:
                        return self.send_json(404, {"error": "Pengumuman tidak ditemukan."})
                    conn.execute("DELETE FROM announcements WHERE id = ?", (ann_id,))
                    log_audit(conn, "admin", "ADMIN", "Pengumuman dihapus", row["title"])
                    conn.commit()
                    return self.send_json(200, {"ok": True})

                return self.send_json(404, {"error": "Endpoint tidak ditemukan."})
        except Exception as exc:
            return self.send_json(500, {"error": f"Kesalahan server: {exc}"})


def main() -> None:
    port = int(os.environ.get("PORT", "4173"))
    host = os.environ.get("HOST", "0.0.0.0")
    init_db()
    server = ThreadingHTTPServer((host, port), AppHandler)
    print(f"BTN Bumi Kodya Asri RT 04 server running at http://{host}:{port} (DB: {DB_PATH})", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
