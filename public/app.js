import { addAudit, hydrateState, resetState, saveState, syncState, uid } from './store.js'

const DEMO_MODE = document.documentElement.dataset.demo === 'true'
const SERVER_MODE = !DEMO_MODE && (await fetch('/api/health').then((r) => r.ok).catch(() => false))
let session = JSON.parse(sessionStorage.getItem('btn_rt04_session_v2') || 'null')
let db = await hydrateState(SERVER_MODE ? session?.authToken || '' : '')
let whatsappProvider = !SERVER_MODE
  ? { providerConfigured: false }
  : await fetch('/api/whatsapp/status').then((r) => (r.ok ? r.json() : { providerConfigured: false })).catch(() => ({ providerConfigured: false }))
let residentAddress = null
let page = session?.role === 'resident' ? 'resident-home' : 'dashboard'
let adminPageHistory = []

// UI filter state for Streets & Bills
let streetSearchQuery = ''
let streetStatusFilter = 'all'
let billSearchQuery = ''
let billStatusFilter = 'all'

const app = document.querySelector('#app')
const months = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember']
const rupiah = (value) => new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', maximumFractionDigits: 0 }).format(Number(value || 0))
const esc = (value = '') => String(value).replace(/[&<>'"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[char]))
const normalizePhone = (value = '') => {
  let digits = String(value).replace(/\D/g, '')
  if (digits.startsWith('62')) digits = `0${digits.slice(2)}`
  else if (digits.startsWith('8')) digits = `0${digits}`
  return digits
}
const normalizeName = (value = '') => String(value).trim().toLocaleLowerCase('id-ID').replace(/\s+/g, ' ')
const resident = (id) => db.residents.find((item) => item.id === id)
const badge = (status) => `<span class="badge badge--${String(status || '').toLowerCase().replaceAll(' ', '-')}">${esc(status)}</span>`
const formatDateTime = (value) => (value ? new Date(value).toLocaleString('id-ID') : '-')
const formatHouseNo = (num) => (num !== undefined && num !== null && num !== '' ? String(num).padStart(2, '0') : '-')

// Support both pipe "|" and comma "," separators cleanly
const parseBreakdown = (text = '') =>
  String(text)
    .split('\n')
    .map((line) => {
      const trimmed = line.trim()
      if (!trimmed) return { label: '', amount: 0 }
      const sepIndex = trimmed.includes('|') ? trimmed.lastIndexOf('|') : trimmed.lastIndexOf(',')
      if (sepIndex === -1) return { label: '', amount: 0 }
      const label = trimmed.slice(0, sepIndex).trim()
      const amount = Number(trimmed.slice(sepIndex + 1).replace(/\D/g, ''))
      return { label, amount }
    })
    .filter((item) => item.label && item.amount > 0)

const breakdownTotal = (items = []) => items.reduce((sum, item) => sum + Number(item.amount || 0), 0)
const receiptNumber = (bill) => bill.receiptNumber || `KWT-RT04-${String(bill.year)}${String(bill.month).padStart(2, '0')}-${String(bill.id).slice(-6).toUpperCase()}`
const whatsappUrl = (item, message) => {
  const phone = normalizePhone(item?.phone || '').replace(/^0/, '62')
  return phone ? `https://wa.me/${phone}?text=${encodeURIComponent(message)}` : ''
}

function authHeaders() {
  const h = { 'Content-Type': 'application/json' }
  if (session?.authToken) h.Authorization = `Bearer ${session.authToken}`
  return h
}

function recomputeStreetSummary() {
  db.streets = db.streets || []
  db.streets.forEach((s) => {
    const members = db.residents
      .filter((r) => r.streetId === s.id)
      .sort((a, b) => (a.number || 0) - (b.number || 0))
    s.houses = members.map((m) => ({ id: m.id, number: m.number, name: m.name, unit: m.unit }))
    s.houseCount = members.length
  })
  const assignedHouses = db.residents.filter((r) => Boolean(r.streetId)).length
  db.streetStats = {
    totalStreets: db.streets.length,
    totalHouses: db.residents.length,
    assignedHouses,
    unassignedHouses: Math.max(0, db.residents.length - assignedHouses),
  }
}

async function localApiFallback(url, options = {}) {
  const method = (options.method || 'GET').toUpperCase()
  const body = options.body ? JSON.parse(options.body) : {}
  const parsed = new URL(url, window.location.origin)
  const path = parsed.pathname
  db.streets = db.streets || []
  db.announcements = db.announcements || []

  if (path === '/api/auth/admin' && method === 'POST') {
    if (String(body.pin || '').trim() !== String(db.settings?.adminPin || '0404')) throw new Error('PIN Admin salah.')
    return { token: 'local-admin', role: 'admin' }
  }
  if (path === '/api/auth/resident' && method === 'POST') {
    const me = db.residents.find((r) => r.status === 'Aktif' && normalizeName(r.name) === normalizeName(body.name || ''))
    if (!me) throw new Error('Nama warga tidak ditemukan pada daftar.')
    return { token: `local-res-${me.id}`, role: 'resident', residentId: me.id, name: me.name }
  }
  if (path === '/api/resident/address' && method === 'GET') {
    const targetId = parsed.searchParams.get('residentId') || session?.residentId
    const me = resident(targetId)
    if (!me) throw new Error('Data rumah warga tidak ditemukan.')
    const st = db.streets.find((s) => s.id === me.streetId)
    return {
      residentId: me.id,
      houseNumber: formatHouseNo(me.number),
      number: me.number,
      name: me.name,
      unit: me.unit,
      streetId: st?.id || null,
      streetName: st?.name || 'Belum Ditentukan',
      assigned: Boolean(st),
    }
  }
  if (path.startsWith('/api/admin/') && session?.role !== 'admin') {
    throw new Error('Akses ditolak. Hanya Admin RT yang berwenang.')
  }
  if (path === '/api/admin/streets' && method === 'POST') {
    const name = String(body.name || '').trim().replace(/\s+/g, ' ')
    const description = String(body.description || '').trim()
    if (name.length < 2) throw new Error('Nama jalan minimal 2 karakter.')
    if (db.streets.some((s) => s.name.toLowerCase() === name.toLowerCase())) throw new Error(`Nama jalan '${name}' sudah terdaftar.`)
    const st = { id: uid('JLN'), name, description, houseCount: 0, houses: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }
    db.streets.push(st)
    recomputeStreetSummary()
    addAudit(db, 'Jalan ditambahkan', `${name} (${st.id})`)
    saveState(db)
    return { street: st }
  }
  const mEdit = path.match(/^\/api\/admin\/streets\/([^/]+)$/)
  if (mEdit && method === 'PUT') {
    const sid = decodeURIComponent(mEdit[1])
    const st = db.streets.find((s) => s.id === sid)
    if (!st) throw new Error('Data jalan tidak ditemukan.')
    const name = String(body.name || '').trim().replace(/\s+/g, ' ')
    const description = String(body.description ?? st.description ?? '').trim()
    if (name.length < 2) throw new Error('Nama jalan minimal 2 karakter.')
    if (db.streets.some((s) => s.id !== sid && s.name.toLowerCase() === name.toLowerCase())) throw new Error(`Nama jalan '${name}' sudah digunakan.`)
    const oldName = st.name
    st.name = name
    st.description = description
    st.updatedAt = new Date().toISOString()
    db.residents.forEach((r) => { if (r.streetId === sid) r.streetName = name })
    recomputeStreetSummary()
    addAudit(db, 'Nama jalan diubah', `${oldName} -> ${name}`)
    saveState(db)
    return { ok: true, id: sid, name, description }
  }
  if (mEdit && method === 'DELETE') {
    const sid = decodeURIComponent(mEdit[1])
    const st = db.streets.find((s) => s.id === sid)
    if (!st) throw new Error('Data jalan tidak ditemukan.')
    const linked = db.residents.filter((r) => r.streetId === sid)
    const force = parsed.searchParams.get('force') === 'true'
    if (linked.length > 0 && !force) throw new Error(`Jalan '${st.name}' masih memiliki ${linked.length} rumah terhubung.`)
    linked.forEach((r) => { r.streetId = null; r.streetName = '' })
    db.streets = db.streets.filter((s) => s.id !== sid)
    recomputeStreetSummary()
    addAudit(db, 'Jalan dihapus', `${st.name} (${linked.length} rumah dilepas ke Belum Ditentukan)`)
    saveState(db)
    return { ok: true, deletedStreet: st.name, unassignedHouses: linked.length }
  }
  const mHouses = path.match(/^\/api\/admin\/streets\/([^/]+)\/houses$/)
  if (mHouses && method === 'GET') {
    const sid = decodeURIComponent(mHouses[1])
    const st = db.streets.find((s) => s.id === sid)
    if (!st) throw new Error('Data jalan tidak ditemukan.')
    return {
      street: { id: st.id, name: st.name, description: st.description || '' },
      houses: db.residents.map((r) => ({
        id: r.id,
        number: r.number,
        houseNumber: formatHouseNo(r.number),
        name: r.name,
        unit: r.unit,
        status: r.status,
        streetId: r.streetId || null,
        streetName: r.streetName || '',
        inThisStreet: r.streetId === sid,
        assignmentStatus: r.streetId ? 'Sudah Memiliki Jalan' : 'Belum Ditentukan',
      })),
    }
  }
  if (mHouses && method === 'PUT') {
    const sid = decodeURIComponent(mHouses[1])
    const st = db.streets.find((s) => s.id === sid)
    if (!st) throw new Error('Data jalan tidak ditemukan.')
    const selected = new Set((body.residentIds || []).map(String))
    db.residents.forEach((r) => {
      if (selected.has(r.id)) { r.streetId = sid; r.streetName = st.name }
      else if (r.streetId === sid) { r.streetId = null; r.streetName = '' }
    })
    recomputeStreetSummary()
    addAudit(db, 'Pengaturan rumah jalan disimpan', `${st.name}: ${selected.size} rumah`)
    saveState(db)
    return { ok: true, streetId: sid, streetName: st.name, assignedCount: selected.size }
  }
  if (path === '/api/admin/announcements' && method === 'POST') {
    const title = String(body.title || '').trim()
    const content = String(body.content || '').trim()
    if (title.length < 3 || content.length < 5) throw new Error('Judul dan isi pengumuman wajib diisi.')
    const item = { id: uid('PNG'), title, content, createdBy: 'Admin RT 04', createdAt: new Date().toISOString() }
    db.announcements.unshift(item)
    addAudit(db, 'Pengumuman diterbitkan', title)
    saveState(db)
    return item
  }
  const mAnn = path.match(/^\/api\/admin\/announcements\/([^/]+)$/)
  if (mAnn && method === 'DELETE') {
    const aid = decodeURIComponent(mAnn[1])
    db.announcements = db.announcements.filter((a) => a.id !== aid)
    addAudit(db, 'Pengumuman dihapus', aid)
    saveState(db)
    return { ok: true }
  }
  return { ok: true }
}

async function apiRequest(url, options = {}) {
  if (!SERVER_MODE) return localApiFallback(url, options)
  const res = await fetch(url, {
    ...options,
    headers: { ...authHeaders(), ...(options.headers || {}) },
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || `Permintaan gagal (${res.status})`)
  return data
}

function breakdownFields() {
  const tariffs = [...new Set(db.residents.filter((item) => item.status === 'Aktif').map((item) => Number(item.tariff)))].sort((a, b) => a - b)
  return tariffs
    .map(
      (tariff) =>
        `<label><span>Rincian untuk tarif ${rupiah(tariff)}</span><textarea name="breakdown_${tariff}" rows="3" required>${esc(
          db.settings.breakdownByTariff?.[tariff] || `Kebersihan, keamanan, dan fasilitas lingkungan|${tariff}`
        )}</textarea><small>Format per baris: <code>Nama komponen|Nominal</code> (atau dipisah koma). Total harus tepat ${rupiah(tariff)}.</small></label>`
    )
    .join('')
}

async function commit(action, detail) {
  addAudit(db, action, detail)
  saveState(db)
  if (SERVER_MODE && session?.authToken) {
    try {
      db = await syncState(db, session.authToken, action, detail)
    } catch (err) {
      toast(err.message)
    }
  }
  render()
}

async function refreshState() {
  db = await hydrateState(SERVER_MODE ? session?.authToken || '' : '')
  if (!SERVER_MODE) recomputeStreetSummary()
  if (session?.role === 'resident') {
    await loadResidentAddress()
  }
  render()
}

async function loadResidentAddress() {
  if (!session?.residentId) {
    residentAddress = null
    return
  }
  try {
    const url = session.adminPreview
      ? `/api/resident/address?residentId=${encodeURIComponent(session.residentId)}`
      : '/api/resident/address'
    residentAddress = await apiRequest(url, { method: 'GET' })
  } catch {
    const me = resident(session.residentId)
    residentAddress = me
      ? {
          residentId: me.id,
          houseNumber: formatHouseNo(me.number),
          number: me.number,
          name: me.name,
          unit: me.unit,
          streetId: me.streetId || null,
          streetName: me.streetName || 'Belum Ditentukan',
          assigned: Boolean(me.streetId),
        }
      : null
  }
}

async function setSession(next) {
  session = next
  adminPageHistory = []
  residentAddress = null
  if (next) sessionStorage.setItem('btn_rt04_session_v2', JSON.stringify(next))
  else sessionStorage.removeItem('btn_rt04_session_v2')
  page = next?.role === 'resident' ? 'resident-home' : 'dashboard'
  await refreshState()
}

function homePage() {
  return session?.role === 'resident' ? 'resident-home' : 'dashboard'
}

function navigateTo(next) {
  if (session?.role === 'admin' && next !== page) adminPageHistory.push(page)
  page = next
  render()
  window.scrollTo(0, 0)
}

function navigateAdminBack() {
  if (session?.role !== 'admin') return
  page = adminPageHistory.pop() || 'dashboard'
  render()
  window.scrollTo(0, 0)
}

function navigationBar() {
  if (page === homePage()) return ''
  if (session.role === 'resident') return ''
  const label = adminNav.find(([key]) => key === page)?.[2] || 'Dashboard'
  return `<nav class="page-navigation" aria-label="Lokasi halaman"><button type="button" data-admin-back>← Kembali</button><button type="button" data-home>Dashboard</button><span aria-hidden="true">/</span><strong>${esc(label)}</strong></nav>`
}

function loginView() {
  return `<main class="login-page">
    <section class="login-brand">
      <div class="logo-mark">B</div><span class="kicker">APLIKASI RT 04</span>
      <h1>BTN Bumi Kodya Asri RT 04.</h1>
      <p>Aplikasi layanan warga untuk mengelola data warga, manajemen jalan, iuran, pembayaran, kas, dan tamu dalam satu tempat.</p>
      <img class="login-illustration" src="./login-illustration.svg" alt="Ilustrasi layanan digital BTN Bumi Kodya Asri RT 04" />
      <div class="login-features"><span>✓ Database SQLite permanen</span><span>✓ Manajemen Jalan</span><span>✓ Tampilan warga & admin</span></div>
    </section>
    <section class="login-card">
      <span class="kicker">APLIKASI LINGKUNGAN</span><h2>Masuk ke aplikasi RT 04</h2><p>Pilih jenis pengguna untuk melanjutkan.</p>
      <div class="role-tabs"><button class="active" data-login-tab="admin">Admin RT</button><button data-login-tab="resident">Warga</button></div>
      <form id="admin-login" class="login-form" novalidate>
        <label><span>PIN Admin RT</span><input name="pin" type="password" inputmode="numeric" maxlength="8" placeholder="Masukkan PIN Admin" required /></label>
        <p id="admin-login-error" class="form-error hidden" role="alert"></p>
        <button class="btn btn--primary" type="submit">Masuk sebagai Admin</button><small>PIN awal: <b>0404</b>. Segera ubah di menu Pengaturan.</small>
      </form>
      <form id="resident-login" class="login-form hidden">
        <div class="resident-name-field"><label for="resident-name">Nama warga</label><div class="resident-name-input"><input id="resident-name" name="residentName" type="search" autocomplete="off" autocapitalize="words" enterkeyhint="search" placeholder="Ketik nama / no. rumah" aria-controls="resident-name-results" aria-expanded="false" required /><button type="button" class="search-clear hidden" data-clear-resident-name aria-label="Hapus pencarian nama">×</button></div><div id="resident-name-results" class="resident-name-results hidden" role="listbox" aria-label="Hasil pencarian nama warga"></div></div>
        <p id="resident-login-error" class="form-error hidden" role="alert"></p>
        <button class="btn btn--primary" type="submit">Masuk sebagai Warga</button><small>Gunakan nama yang sama seperti pada daftar warga RT 04.</small>
      </form>
    </section>
  </main>`
}

const adminNav = [
  ['dashboard', '▦', 'Dashboard'],
  ['residents', '👥', 'Data Warga'],
  ['streets', '🛣️', 'Manajemen Jalan'],
  ['bills', '🧾', 'Tagihan'],
  ['donations', '🤝', 'Sumbangan'],
  ['verification', '🛡️', 'Verifikasi'],
  ['cash', '💰', 'Kas & Laporan'],
  ['guests', '🪪', 'Tamu'],
  ['settings', '⚙', 'Pengaturan'],
]

function adminShell(content) {
  const verificationCount = db.bills.filter((x) => x.status === 'Menunggu Verifikasi').length + db.donations.filter((x) => x.status === 'Menunggu Verifikasi').length
  return `<div class="app-shell"><aside class="sidebar"><div class="brand"><div class="logo-mark">B</div><div><strong>BTN Bumi Kodya Asri</strong><small>RT 04</small></div></div><nav>${adminNav.map(([key, icon, label]) => `<button class="${page === key ? 'active' : ''}" data-page="${key}"><i>${icon}</i><span>${label}</span>${key === 'verification' ? `<b>${verificationCount}</b>` : ''}</button>`).join('')}</nav><div class="sidebar-note"><strong>Aplikasi RT 04</strong><span>${DEMO_MODE ? 'Pratinjau tersimpan hanya di browser ini.' : 'Data tersimpan permanen di database SQLite.'}</span></div></aside><main class="main"><header class="topbar"><button class="menu-button" data-menu aria-label="Buka menu admin" aria-expanded="false">☰</button><div class="topbar-title"><span class="kicker">ADMIN RT</span><strong>${esc(db.settings.rtName)}</strong></div><button class="profile-button" data-logout aria-label="Keluar Akun Admin"><span>RT</span><div><b>Admin RT 04</b><small>Keluar Akun</small></div></button></header><section class="content">${navigationBar()}${content}</section></main><dialog id="modal"></dialog><div id="toast" class="toast hidden"></div></div>`
}

function pageHead(title, description, actions = '') {
  return `<div class="page-head"><div><span class="kicker">BTN BUMI KODYA ASRI · RT 04</span><h1>${title}</h1><p>${description}</p></div><div class="page-actions">${actions}</div></div>`
}

function adminDashboard() {
  const active = db.residents.filter((x) => x.status === 'Aktif').length
  const waiting = db.bills.filter((x) => x.status === 'Menunggu Verifikasi').length + db.donations.filter((x) => x.status === 'Menunggu Verifikasi').length
  const income = db.bills.filter((x) => x.status === 'Lunas' && x.paymentMethod !== 'Tunai').reduce((sum, x) => sum + x.amount, 0) + db.donations.filter((x) => x.status === 'Lunas').reduce((sum, x) => sum + x.amount, 0) + db.cash.filter((x) => x.type === 'Pemasukan').reduce((sum, x) => sum + x.amount, 0)
  const expense = db.cash.filter((x) => x.type === 'Pengeluaran').reduce((sum, x) => sum + x.amount, 0)
  const announcements = db.announcements || []
  const streetStats = db.streetStats || { totalStreets: 0, assignedHouses: 0, unassignedHouses: db.residents.length }

  return adminShell(`${pageHead('Dashboard RT 04', 'Ringkasan operasional yang diperbarui langsung dari database tersimpan.', '<button class="btn" data-page="streets">🛣️ Manajemen Jalan</button><button class="btn btn--primary" data-page="bills">+ Buat tagihan</button>')}
    <div class="flow-guide"><div><span class="kicker">ALUR KERJA HARIAN</span><h2>Mulai dari mana, Pak RT?</h2></div><div class="flow-steps"><button data-page="residents"><i>👥</i><span><b>Data warga</b><small>Pastikan warga dan tarif benar</small></span></button><button data-page="streets"><i>🛣️</i><span><b>Manajemen jalan</b><small>${streetStats.totalStreets} jalan · ${streetStats.assignedHouses} rumah terhubung</small></span></button><button data-page="bills"><i>🧾</i><span><b>Buat tagihan</b><small>Terbitkan iuran bulanan</small></span></button><button data-page="verification"><i>🛡️</i><span><b>Verifikasi</b><small>Periksa bukti pembayaran</small></span></button></div></div>
    <div class="metrics"><article class="metric blue"><i>👥</i><span>Warga aktif</span><strong>${active}</strong><small>${active} warga dapat login dengan nama</small></article><article class="metric orange"><i>🛡️</i><span>Menunggu verifikasi</span><strong>${waiting}</strong><small>bukti pembayaran</small></article><article class="metric green"><i>💰</i><span>Total pemasukan</span><strong>${rupiah(income)}</strong><small>semua periode</small></article><article class="metric purple"><i>📊</i><span>Saldo tercatat</span><strong>${rupiah(income - expense)}</strong><small>setelah pengeluaran</small></article></div>
    <div class="dashboard-grid">
      <article class="panel"><div class="panel-head"><div class="panel-icon money">💰</div><div><h2>Ringkasan kas</h2><p>Pemasukan dan pengeluaran tersimpan.</p></div></div><div class="summary-list"><div><span>Pemasukan</span><b class="text-green">${rupiah(income)}</b></div><div><span>Pengeluaran</span><b class="text-red">${rupiah(expense)}</b></div><div><span>Saldo</span><b>${rupiah(income - expense)}</b></div></div></article>
      <article class="panel"><div class="panel-head"><div class="panel-icon report">🕒</div><div><h2>Aktivitas terbaru</h2><p>Jejak perubahan untuk pengurus.</p></div></div><div class="activity-list">${(db.audit || []).slice(0, 6).map((x) => `<div><i></i><span><b>${esc(x.action)}</b><small>${esc(x.detail)}</small></span><time>${new Date(x.at).toLocaleString('id-ID')}</time></div>`).join('') || '<p class="empty">Belum ada aktivitas baru.</p>'}</div></article>
    </div>
    <article class="panel announcement-admin-panel">
      <div class="panel-head"><div class="panel-icon guest">📢</div><div><h2>Pengumuman Warga</h2><p>Pengumuman yang diterbitkan otomatis tampil di Beranda seluruh warga.</p></div><button class="btn btn--primary" data-add-announcement>+ Buat Pengumuman</button></div>
      <div class="announcement-admin-list">${announcements.map((a) => `<div class="announcement-admin-item"><div><b>${esc(a.title)}</b><p>${esc(a.content)}</p><small>${formatDateTime(a.createdAt)}</small></div><button type="button" class="btn btn--danger btn--sm" data-delete-announcement="${esc(a.id)}">Hapus</button></div>`).join('') || '<p class="empty">Belum ada pengumuman. Klik "+ Buat Pengumuman" untuk menyampaikan info ke warga.</p>'}</div>
    </article>`)
}

function announcementForm() {
  return `<form id="announcement-form" class="modal-form"><div class="modal-head"><div><span class="kicker">PENGUMUMAN RT 04</span><h2>Buat Pengumuman Baru</h2></div><button type="button" data-close>×</button></div><div class="form-grid"><label class="full"><span>Judul pengumuman</span><input name="title" minlength="3" placeholder="Contoh: Kerja Bakti Minggu Pagi" required /></label><label class="full"><span>Isi pengumuman</span><textarea name="content" rows="4" minlength="5" placeholder="Tuliskan informasi lengkap untuk warga RT 04..." required></textarea></label></div><div class="modal-actions"><button type="button" class="btn" data-close>Batal</button><button class="btn btn--primary" type="submit">Terbitkan Pengumuman</button></div></form>`
}

/* ==================== MANAJEMEN JALAN (ADMIN) ==================== */

function streetsPage() {
  const streets = db.streets || []
  const stats = db.streetStats || {
    totalStreets: streets.length,
    totalHouses: db.residents.length,
    assignedHouses: db.residents.filter((r) => r.streetId).length,
    unassignedHouses: db.residents.filter((r) => !r.streetId).length,
  }
  const q = normalizeName(streetSearchQuery)
  const filtered = streets.filter((s) => {
    const matchText = !q || normalizeName(`${s.name} ${s.description}`).includes(q)
    const matchStatus =
      streetStatusFilter === 'all' ||
      (streetStatusFilter === 'has_houses' && s.houseCount > 0) ||
      (streetStatusFilter === 'empty' && s.houseCount === 0)
    return matchText && matchStatus
  })

  return adminShell(`${pageHead(
    'Manajemen Jalan',
    'Kelola nama jalan perumahan dan kelompokkan nomor rumah warga yang sudah terdaftar di database.',
    '<button class="btn btn--primary" data-add-street>+ Tambah Jalan</button>'
  )}
    <div class="metrics">
      <article class="metric blue"><i>🛣️</i><span>Total Jalan</span><strong>${stats.totalStreets}</strong><small>nama jalan terdaftar</small></article>
      <article class="metric green"><i>🏠</i><span>Sudah Memiliki Jalan</span><strong>${stats.assignedHouses}</strong><small>dari ${stats.totalHouses} rumah warga</small></article>
      <article class="metric orange"><i>📍</i><span>Belum Ditentukan</span><strong>${stats.unassignedHouses}</strong><small>rumah belum masuk jalan</small></article>
      <article class="metric purple"><i>🏘️</i><span>Total Rumah</span><strong>${stats.totalHouses}</strong><small>menggunakan data warga asli</small></article>
    </div>
    <article class="panel table-panel">
      <div class="toolbar">
        <div class="search search--resident">
          <label for="street-search" class="search-icon" aria-label="Cari nama jalan">⌕</label>
          <input id="street-search" type="search" autocomplete="off" value="${esc(streetSearchQuery)}" placeholder="Cari nama jalan atau keterangan..." />
          <button type="button" class="search-clear ${streetSearchQuery ? '' : 'hidden'}" data-clear-street-search aria-label="Hapus pencarian jalan">×</button>
        </div>
        <label class="compact-filter">
          <span>Filter</span>
          <select id="street-status-filter">
            <option value="all" ${streetStatusFilter === 'all' ? 'selected' : ''}>Semua jalan</option>
            <option value="has_houses" ${streetStatusFilter === 'has_houses' ? 'selected' : ''}>Memiliki rumah</option>
            <option value="empty" ${streetStatusFilter === 'empty' ? 'selected' : ''}>Belum ada rumah</option>
          </select>
        </label>
        <span id="street-count">${filtered.length} dari ${streets.length} jalan</span>
      </div>
      <div class="street-list" id="street-list">
        ${
          filtered.length
            ? filtered
                .map(
                  (s) => `
          <article class="street-card">
            <div class="street-card__main">
              <div class="street-card__icon">🛣️</div>
              <div class="street-card__info">
                <div class="street-card__title-row">
                  <h3>${esc(s.name)}</h3>
                  <span class="badge badge--aktif">${s.houseCount} rumah</span>
                </div>
                ${s.description ? `<p class="street-card__desc">${esc(s.description)}</p>` : ''}
                <div class="street-card__houses">
                  ${
                    s.houses?.length
                      ? s.houses
                          .slice(0, 12)
                          .map((h) => `<span class="house-chip" title="${esc(h.name)}">No. ${formatHouseNo(h.number)} · ${esc(h.name)}</span>`)
                          .join('') +
                        (s.houses.length > 12 ? `<span class="house-chip house-chip--more">+${s.houses.length - 12} lainnya</span>` : '')
                      : '<span class="street-card__empty">Belum ada nomor rumah yang dipilih.</span>'
                  }
                </div>
              </div>
            </div>
            <div class="street-card__actions">
              <button type="button" class="btn btn--primary btn--sm" data-manage-street-houses="${esc(s.id)}">🏠 Atur Rumah</button>
              <button type="button" class="btn btn--sm" data-edit-street="${esc(s.id)}">Edit</button>
              <button type="button" class="btn btn--danger btn--sm" data-delete-street="${esc(s.id)}">Hapus</button>
            </div>
          </article>`
                )
                .join('')
            : `<div class="empty-state-box">
                <i>🛣️</i>
                <h3>${streets.length ? 'Nama jalan tidak ditemukan' : 'Belum ada data jalan'}</h3>
                <p>${streets.length ? 'Coba ubah kata kunci pencarian atau filter Anda.' : 'Klik tombol "+ Tambah Jalan" untuk mulai membuat nama jalan dan mengelompokkan nomor rumah warga.'}</p>
              </div>`
        }
      </div>
    </article>`)
}

function streetFormModal(item = null) {
  return `<form id="street-form" class="modal-form">
    <input type="hidden" name="id" value="${esc(item?.id || '')}" />
    <div class="modal-head">
      <div><span class="kicker">MANAJEMEN JALAN</span><h2>${item ? 'Edit Nama Jalan' : 'Tambah Jalan Baru'}</h2></div>
      <button type="button" data-close>×</button>
    </div>
    <div class="form-grid">
      <label class="full">
        <span>Nama Jalan</span>
        <input name="name" value="${esc(item?.name || '')}" minlength="2" placeholder="Contoh: Jalan Melati" required />
      </label>
      <label class="full">
        <span>Keterangan / Blok (opsional)</span>
        <input name="description" value="${esc(item?.description || '')}" placeholder="Contoh: Blok A sisi utara" />
      </label>
    </div>
    ${item ? '<p class="notice">Perubahan nama jalan akan otomatis memperbarui tampilan alamat seluruh rumah yang terhubung.</p>' : ''}
    <div class="modal-actions">
      <button type="button" class="btn" data-close>Batal</button>
      <button class="btn btn--primary" type="submit">${item ? 'Simpan Perubahan' : 'Tambah Jalan'}</button>
    </div>
  </form>`
}

function streetHousesModal(street, houses) {
  const assignedInThis = houses.filter((h) => h.inThisStreet).length
  return `<form id="street-houses-form" class="modal-form street-houses-modal" data-street-id="${esc(street.id)}">
    <div class="modal-head">
      <div>
        <span class="kicker">ATUR NOMOR RUMAH</span>
        <h2>${esc(street.name)}</h2>
      </div>
      <button type="button" data-close>×</button>
    </div>
    <p class="notice">Centang nomor rumah yang termasuk dalam <b>${esc(street.name)}</b>. Memilih rumah yang sebelumnya berada di jalan lain akan otomatis memindahkannya ke jalan ini. Menghapus centang akan mengembalikan status rumah ke <b>Belum Ditentukan</b> tanpa menghapus data warga.</p>
    <div class="house-picker-toolbar">
      <input type="search" id="house-picker-search" placeholder="Cari nomor rumah atau nama pemilik..." autocomplete="off" />
      <select id="house-picker-filter">
        <option value="all">Semua rumah (${houses.length})</option>
        <option value="selected">Di jalan ini (${assignedInThis})</option>
        <option value="unassigned">Belum Ditentukan (${houses.filter((h) => !h.streetId).length})</option>
        <option value="other">Di jalan lain (${houses.filter((h) => h.streetId && !h.inThisStreet).length})</option>
      </select>
    </div>
    <div class="house-picker-summary">
      <span id="house-picker-selected-count"><b>${assignedInThis}</b> rumah dipilih untuk ${esc(street.name)}</span>
      <div class="house-picker-bulk">
        <button type="button" class="btn btn--sm" data-house-select-visible>Pilih yang tampil</button>
        <button type="button" class="btn btn--sm" data-house-clear-visible>Lepas yang tampil</button>
      </div>
    </div>
    <div class="house-picker-list" id="house-picker-list">
      ${houses
        .map((h) => {
          const otherStreet = h.streetId && !h.inThisStreet
          const statusBadge = h.inThisStreet
            ? `<span class="badge badge--aktif">Di ${esc(street.name)}</span>`
            : otherStreet
            ? `<span class="badge badge--menunggu-verifikasi">Sudah Memiliki Jalan: ${esc(h.streetName)}</span>`
            : `<span class="badge badge--belum-ditentukan">Belum Ditentukan</span>`
          return `<label class="house-picker-row ${h.inThisStreet ? 'is-selected' : ''}" data-house-row data-search="${esc(normalizeName(`${h.number} ${h.houseNumber} ${h.name} ${h.unit} ${h.streetName || 'belum ditentukan'}`))}" data-state="${h.inThisStreet ? 'selected' : otherStreet ? 'other' : 'unassigned'}">
            <input type="checkbox" name="residentIds" value="${esc(h.id)}" ${h.inThisStreet ? 'checked' : ''} />
            <div class="house-picker-row__info">
              <div class="house-picker-row__top">
                <b>No. ${esc(h.houseNumber)}</b>
                <span>${esc(h.name)}</span>
              </div>
              <small>${esc(h.unit)} · ID ${esc(h.id)}</small>
            </div>
            <div class="house-picker-row__status">${statusBadge}</div>
          </label>`
        })
        .join('')}
    </div>
    <div class="modal-actions">
      <button type="button" class="btn" data-close>Batal</button>
      <button type="submit" class="btn btn--primary">Simpan Pengaturan</button>
    </div>
  </form>`
}

function updateHousePickerUI() {
  const form = document.querySelector('#street-houses-form')
  if (!form) return
  const q = normalizeName(document.querySelector('#house-picker-search')?.value || '')
  const filter = document.querySelector('#house-picker-filter')?.value || 'all'
  const rows = form.querySelectorAll('[data-house-row]')
  rows.forEach((row) => {
    const cb = row.querySelector('input[type="checkbox"]')
    row.classList.toggle('is-selected', Boolean(cb?.checked))
    const matchText = !q || (row.dataset.search || '').includes(q)
    const state = row.dataset.state
    const matchFilter =
      filter === 'all' ||
      (filter === 'selected' && cb?.checked) ||
      (filter === 'unassigned' && state === 'unassigned') ||
      (filter === 'other' && state === 'other')
    row.classList.toggle('hidden', !(matchText && matchFilter))
  })
  const checkedCount = form.querySelectorAll('input[name="residentIds"]:checked').length
  const counter = document.querySelector('#house-picker-selected-count')
  const title = form.querySelector('h2')?.textContent || ''
  if (counter) counter.innerHTML = `<b>${checkedCount}</b> rumah dipilih untuk ${esc(title)}`
}

/* ==================== DATA WARGA (ADMIN) ==================== */

function residentsPage() {
  const verified = db.residents.filter((x) => x.whatsapp?.status === 'Berhasil Diverifikasi').length
  const activeNotifications = db.residents.filter((x) => x.whatsapp?.notificationsEnabled).length
  return adminShell(`${pageHead('Data Warga', `${db.residents.length} data warga RT 04. Warga masuk menggunakan nama sesuai daftar.`, '<button class="btn btn--primary" data-add-resident>+ Tambah warga</button>')}
    <div class="data-notice"><b>👥 ${db.residents.filter((x) => x.status === 'Aktif').length} warga dapat login</b><span>Admin dapat membuka kedua tampilan. Klik “Lihat warga” untuk memeriksa halaman milik warga tersebut.</span></div>
    <div class="whatsapp-admin-summary"><article><i>✓</i><span><small>Terverifikasi</small><b>${verified} warga</b></span></article><article><i>◉</i><span><small>Notifikasi aktif</small><b>${activeNotifications} warga</b></span></article><article><i>!</i><span><small>Belum terdaftar</small><b>${db.residents.filter((x) => !x.whatsapp?.number && !x.whatsapp?.pendingNumber).length} warga</b></span></article></div>
    <article class="panel table-panel"><div class="toolbar"><div class="search search--resident"><label for="resident-search" class="search-icon" aria-label="Cari warga">⌕</label><input id="resident-search" type="search" autocomplete="off" placeholder="Cari nomor, nama, jalan, unit, atau kategori" /><button type="button" class="search-clear hidden" data-clear-resident-search aria-label="Hapus pencarian">×</button></div><label class="compact-filter"><span>Status WhatsApp</span><select id="whatsapp-filter"><option value="all">Semua</option><option value="verified">Sudah terverifikasi</option><option value="unverified">Belum terverifikasi</option><option value="active">Notifikasi aktif</option><option value="inactive">Notifikasi nonaktif</option></select></label><span id="resident-count">${db.residents.length} data warga</span></div><div class="table-wrap"><table><thead><tr><th>No.</th><th>Warga</th><th>Alamat / Jalan</th><th>Kategori</th><th>Tarif</th><th>WhatsApp</th><th>Status</th><th>Aksi</th></tr></thead><tbody id="resident-rows">${residentRows(db.residents)}</tbody></table></div></article>`)
}

function residentRows(items) {
  return (
    items
      .map((x) => {
        const wa = x.whatsapp || {}
        const number = wa.number || wa.pendingNumber || ''
        const waStatus = wa.status || 'Belum Terdaftar'
        const waLine = number ? `<b>${esc(number)}</b><small>${esc(waStatus)} · ${wa.notificationsEnabled ? 'Notif aktif' : 'Notif nonaktif'}</small>` : `<b class="text-muted">Belum terdaftar</b><small>${wa.notificationsEnabled ? 'Notif aktif' : 'Notif nonaktif'}</small>`
        const streetBadge = x.streetName
          ? `<small class="street-tag">🛣️ ${esc(x.streetName)}</small>`
          : '<small class="street-tag street-tag--empty">Jalan: Belum Ditentukan</small>'
        return `<tr><td><b>${formatHouseNo(x.number)}</b></td><td><div class="person"><span>${esc(x.name.split(' ').map((p) => p[0]).join('').slice(0, 2))}</span><div><b>${esc(x.name)}</b><small>ID ${esc(x.id)}</small></div></div></td><td><div class="unit-cell"><b>${esc(x.unit)}</b>${streetBadge}</div></td><td>${esc(x.category)}</td><td><b>${rupiah(x.tariff)}</b></td><td><div class="wa-cell">${waLine}</div></td><td>${badge(x.status)}</td><td><div class="row-actions"><button type="button" data-preview-resident="${esc(x.id)}">Lihat warga</button><button type="button" data-detail-resident="${esc(x.id)}">Detail</button><button type="button" data-edit-resident="${esc(x.id)}">Edit</button><button type="button" data-toggle-resident="${esc(x.id)}">${x.status === 'Aktif' ? 'Nonaktifkan' : 'Aktifkan'}</button></div></td></tr>`
      })
      .join('') || '<tr><td colspan="8" class="empty">Nama warga tidak ditemukan</td></tr>'
  )
}

function residentForm(item = {}) {
  return `<form id="resident-form" class="modal-form"><input type="hidden" name="id" value="${esc(item.id || '')}"/><div class="modal-head"><div><span class="kicker">DATA WARGA</span><h2>${item.id ? 'Edit warga' : 'Tambah warga baru'}</h2></div><button type="button" data-close>×</button></div><div class="form-grid"><label class="full"><span>Nama lengkap untuk login</span><input name="name" value="${esc(item.name || '')}" required /></label><label><span>Nomor rumah / alamat</span><input name="unit" value="${esc(item.unit || '')}" required /></label><label><span>Kategori</span><select name="category">${['Warga tetap', 'Warga khusus', 'Usaha kos', 'Tarif khusus'].map((x) => `<option ${x === item.category ? 'selected' : ''}>${x}</option>`).join('')}</select></label><label><span>Tarif bulanan</span><input name="tariff" type="number" min="0" value="${item.tariff || 70000}" required /></label><label><span>Status</span><select name="status"><option ${item.status !== 'Tidak aktif' ? 'selected' : ''}>Aktif</option><option ${item.status === 'Tidak aktif' ? 'selected' : ''}>Tidak aktif</option></select></label><div class="full notice">Pengelompokan nama jalan dikelola di menu <b>Manajemen Jalan</b>. Nomor WhatsApp didaftarkan sendiri oleh warga di halaman Profil.</div></div><div class="modal-actions"><button type="button" class="btn" data-close>Batal</button><button class="btn btn--primary" type="submit">Simpan warga</button></div></form>`
}

function residentDetail(item) {
  const wa = item.whatsapp || {}
  return `<div class="modal-form"><div class="modal-head"><div><span class="kicker">DETAIL WARGA</span><h2>${esc(item.name)}</h2></div><button type="button" data-close>×</button></div><div class="profile-details"><div><span>Nomor Rumah</span><b>No. ${formatHouseNo(item.number)} (${esc(item.unit)})</b></div><div><span>Nama Jalan</span><b>${esc(item.streetName || 'Belum Ditentukan')}</b></div><div><span>Kategori</span><b>${esc(item.category)}</b></div><div><span>Tarif bulanan</span><b>${rupiah(item.tariff)}</b></div><div><span>Status data</span>${badge(item.status)}</div><div><span>WhatsApp</span><b>${esc(wa.number || 'Belum terdaftar')}</b></div></div><div class="modal-actions"><button type="button" class="btn" data-close>Tutup</button><button type="button" class="btn btn--primary" data-modal-edit-resident="${esc(item.id)}">Edit warga</button></div></div>`
}

/* ==================== TAGIHAN, SUMBANGAN, VERIFIKASI, KAS, TAMU, PENGATURAN ==================== */

function filteredBills() {
  const q = normalizeName(billSearchQuery)
  return db.bills
    .slice()
    .sort((a, b) => `${b.year}-${b.month}-${b.id}`.localeCompare(`${a.year}-${a.month}-${a.id}`))
    .filter((x) => {
      const r = resident(x.residentId)
      const matchText = !q || normalizeName(`${r?.name || ''} ${r?.unit || ''} ${r?.streetName || ''} ${x.id} ${x.name || ''}`).includes(q)
      const matchStatus = billStatusFilter === 'all' || x.status === billStatusFilter
      return matchText && matchStatus
    })
}

function billCardsHtml(list) {
  return (
    list
      .map(
        (x) =>
          `<div><span><b>${esc(resident(x.residentId)?.name || 'Warga tidak ditemukan')}</b><small>${esc(x.name || 'Iuran')} · ${months[x.month - 1]} ${x.year} · ${esc(x.id)}${resident(x.residentId)?.streetName ? ` · ${esc(resident(x.residentId).streetName)}` : ''}</small>${x.status === 'Ditolak' ? `<small class="text-red">Alasan: ${esc(x.rejectionReason || '-')}</small>` : ''}${x.verifiedAt ? `<small>Diverifikasi ${esc(x.verifiedBy)} · ${formatDateTime(x.verifiedAt)}</small>` : ''}</span><strong>${rupiah(x.amount)}</strong>${badge(x.status)}</div>`
      )
      .join('') || '<p class="empty">Tidak ada tagihan yang cocok dengan pencarian/filter.</p>'
  )
}

function billsPage() {
  const now = new Date()
  const list = filteredBills()
  return adminShell(`${pageHead('Tagihan & Iuran', 'Terbitkan tagihan dan pantau status pembayaran warga.')}
    <div class="payment-admin-grid">
      <article class="panel form-panel"><div class="panel-head"><div class="panel-icon billing">🧾</div><div><h2>Buat tagihan bulanan</h2><p>Rincian setiap tarif akan terlihat jelas oleh warga.</p></div></div><form id="generate-bills" class="stack-form"><label><span>Nama iuran</span><input name="name" value="${esc(db.settings.defaultBillName)}" required /></label><div class="form-grid"><label><span>Bulan</span><select name="month">${months.map((x, i) => `<option value="${i + 1}" ${i === now.getMonth() ? 'selected' : ''}>${x}</option>`).join('')}</select></label><label><span>Tahun</span><input name="year" type="number" value="${now.getFullYear()}" min="2025" required /></label></div><label><span>Jatuh tempo</span><input name="dueDate" type="date" value="${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-28" required /></label><label><span>Deskripsi dasar</span><textarea name="description" required>${esc(db.settings.defaultDescription)}</textarea></label><div class="breakdown-editor"><div class="data-notice"><b>🧾 Rincian penggunaan iuran</b><span>Admin dapat memecah nominal menjadi Kebersihan, Keamanan, Fasilitas, atau komponen resmi lainnya.</span></div>${breakdownFields()}</div><label><span>Instruksi pembayaran</span><textarea name="instructions" rows="5" required>${esc(db.settings.paymentInstructions)}</textarea></label><button class="btn btn--primary" type="submit">Terbitkan tagihan</button></form></article>
      <article class="panel form-panel"><div class="panel-head"><div class="panel-icon money">▣</div><div><h2>QR pembayaran resmi</h2><p>Unggah hanya QRIS yang diberikan resmi oleh pengurus atau penyedia pembayaran.</p></div></div><form id="qris-settings" class="stack-form">${db.settings.qrisImageData ? `<button class="qris-admin-preview" type="button" data-open-qris><img src="${db.settings.qrisImageData}" alt="QRIS resmi yang sedang digunakan"/><span><b>QR aktif</b><small>${esc(db.settings.qrisFileName)}</small></span></button>` : '<div class="qris-empty"><i>▣</i><b>QR resmi belum diunggah</b><span>Warga belum dapat mengirim pembayaran QRIS.</span></div>'}<label><span>Nama metode pembayaran</span><input name="paymentMethod" value="${esc(db.settings.paymentMethod)}" required /></label><label class="upload-field"><i>▣</i><span><b>${db.settings.qrisImageData ? 'Ganti gambar QR resmi' : 'Unggah gambar QR resmi'}</b><small>JPG, JPEG, atau PNG maksimal 1 MB</small></span><input name="qris" type="file" accept="image/png,image/jpeg" ${db.settings.qrisImageData ? '' : 'required'} /></label><img class="upload-preview hidden" data-qris-preview alt="Pratinjau QR yang dipilih"/><button class="btn btn--primary">Simpan QR pembayaran</button></form></article>
    </div>
    <article class="panel bill-history">
      <div class="panel-head"><div class="panel-icon report">📊</div><div><h2>Daftar dan riwayat tagihan</h2><p id="bill-count">${list.length} dari ${db.bills.length} tagihan tersimpan di database.</p></div></div>
      <div class="toolbar">
        <div class="search search--resident">
          <label for="bill-search" class="search-icon" aria-label="Cari tagihan">⌕</label>
          <input id="bill-search" type="search" autocomplete="off" value="${esc(billSearchQuery)}" placeholder="Cari nama warga, jalan, atau ID tagihan..." />
        </div>
        <label class="compact-filter">
          <span>Status</span>
          <select id="bill-status-filter">
            <option value="all" ${billStatusFilter === 'all' ? 'selected' : ''}>Semua</option>
            <option value="Belum Dibayar" ${billStatusFilter === 'Belum Dibayar' ? 'selected' : ''}>Belum Dibayar</option>
            <option value="Menunggu Verifikasi" ${billStatusFilter === 'Menunggu Verifikasi' ? 'selected' : ''}>Menunggu Verifikasi</option>
            <option value="Lunas" ${billStatusFilter === 'Lunas' ? 'selected' : ''}>Lunas</option>
            <option value="Ditolak" ${billStatusFilter === 'Ditolak' ? 'selected' : ''}>Ditolak</option>
          </select>
        </label>
      </div>
      <div class="bill-cards" id="bill-cards-list">${billCardsHtml(list)}</div>
    </article>`)
}

function donationsPage() {
  const verifiedTotal = db.donations.filter((item) => item.status === 'Lunas').reduce((sum, item) => sum + item.amount, 0)
  return adminShell(`${pageHead('Sumbangan & Bantuan', 'Sumbangan bersifat sukarela, terpisah dari iuran wajib, dan nominal diisi sendiri oleh warga.')}
    <div class="split"><article class="panel form-panel"><div class="panel-head"><div class="panel-icon guest">🤝</div><div><h2>Buat program sumbangan</h2><p>Contoh: bantuan warga sakit, kegiatan 17 Agustus, atau kebutuhan sosial.</p></div></div><form id="campaign-form" class="stack-form"><label><span>Nama program</span><input name="title" placeholder="Contoh: Bantuan warga sakit" required /></label><label><span>Tujuan dan keterangan</span><textarea name="description" required placeholder="Jelaskan penerima, kebutuhan, dan penggunaan dana."></textarea></label><div class="form-grid"><label><span>Batas waktu</span><input name="dueDate" type="date" /></label><label><span>Target (opsional)</span><input name="target" type="number" min="0" placeholder="Tidak wajib" /></label></div><button class="btn btn--primary">Publikasikan program</button></form></article><article class="panel"><div class="panel-head"><div class="panel-icon money">💰</div><div><h2>Ringkasan dana bantuan</h2><p>Hanya sumbangan yang sudah diverifikasi.</p></div></div><div class="summary-list"><div><span>Total terverifikasi</span><b class="text-green">${rupiah(verifiedTotal)}</b></div><div><span>Program aktif</span><b>${db.donationCampaigns.filter((item) => item.status === 'Aktif').length}</b></div><div><span>Menunggu verifikasi</span><b>${db.donations.filter((item) => item.status === 'Menunggu Verifikasi').length}</b></div></div></article></div>
    <div class="donation-admin-grid"><article class="panel"><div class="panel-head"><div class="panel-icon guest">🤝</div><div><h2>Program sumbangan</h2><p>${db.donationCampaigns.length} program tersimpan.</p></div></div><div class="campaign-list">${db.donationCampaigns.map((item) => { const total = db.donations.filter((donation) => donation.campaignId === item.id && donation.status === 'Lunas').reduce((sum, donation) => sum + donation.amount, 0); return `<div><span><b>${esc(item.title)}</b><small>${esc(item.description)}</small><small>${item.dueDate ? `Batas ${item.dueDate}` : 'Tanpa batas waktu'} · Terkumpul ${rupiah(total)}</small></span>${badge(item.status)}<button data-toggle-campaign="${item.id}">${item.status === 'Aktif' ? 'Tutup' : 'Aktifkan'}</button></div>` }).join('') || '<p class="empty">Belum ada program sumbangan.</p>'}</div></article><article class="panel"><div class="panel-head"><div class="panel-icon report">📊</div><div><h2>Riwayat pemberi sumbangan</h2><p>Nama, nominal, dan status tercatat terpisah dari iuran.</p></div></div><div class="donation-history">${db.donations.slice().reverse().map((item) => `<div><span><b>${esc(resident(item.residentId)?.name || 'Warga')}</b><small>${esc(db.donationCampaigns.find((campaign) => campaign.id === item.campaignId)?.title || 'Program')}</small>${item.rejectionReason ? `<small class="text-red">${esc(item.rejectionReason)}</small>` : ''}</span><strong>${rupiah(item.amount)}</strong>${badge(item.status)}</div>`).join('') || '<p class="empty">Belum ada sumbangan masuk.</p>'}</div></article></div>`)
}

function verificationPage() {
  const waiting = db.bills.filter((x) => x.status === 'Menunggu Verifikasi')
  const waitingDonations = db.donations.filter((x) => x.status === 'Menunggu Verifikasi')
  return adminShell(`${pageHead('Verifikasi Pembayaran', 'QRIS dan tunai diperiksa dalam satu antrean. Tagihan baru Lunas setelah disetujui.')}
    <div class="verification-list">${waiting.map((x) => { const isCash = x.paymentMethod === 'Tunai'; const ready = isCash && x.cashStage === 'Uang Diterima'; return `<article class="panel verification-card ${isCash ? 'cash-verification' : ''}"><button class="proof-preview" ${!isCash && x.proofData ? `data-view-proof="${x.id}"` : ''}>${isCash ? '<span>💵</span><small>Pembayaran tunai</small>' : (x.proofData ? `<img src="${x.proofData}" alt="Bukti pembayaran ${esc(resident(x.residentId)?.name || '')}"/>` : '<span>🧾</span><small>Pratinjau belum tersedia</small>')}</button><div><span class="kicker">${isCash ? 'TUNAI' : 'QRIS'} · ${esc(x.name || 'Iuran')} · ${months[x.month - 1]} ${x.year}</span><h2>${esc(resident(x.residentId)?.name || 'Warga')}</h2><p>${esc(resident(x.residentId)?.unit || '')} · ${rupiah(x.amount)}</p>${isCash ? `<small>Status penerimaan: <b>${ready ? 'Uang sudah dicatat' : 'Pengajuan warga—uang belum dicatat'}</b></small>${ready ? `<small>Diterima ${esc(x.cashReceivedBy)} · ${formatDateTime(x.cashReceivedAt)}</small>` : ''}` : `<small>Bukti: ${esc(x.proofName || 'Tanpa nama berkas')}</small>`}<small>Diajukan: ${formatDateTime(x.submittedAt)}</small></div><div class="verify-actions"><button class="btn btn--danger" data-reject="${x.id}">Tolak</button>${isCash && !ready ? `<button class="btn btn--primary" data-record-cash="${x.id}">Catat uang diterima</button>` : `<button class="btn btn--primary" data-approve="${x.id}">Setujui & lunaskan</button>`}</div></article>` }).join('')}${waitingDonations.map((item) => `<article class="panel verification-card donation-verification"><button class="proof-preview" data-view-donation-proof="${item.id}">${item.proofData ? `<img src="${item.proofData}" alt="Bukti sumbangan ${esc(resident(item.residentId)?.name || '')}"/>` : '<span>🤝</span>'}</button><div><span class="kicker">SUMBANGAN SUKARELA</span><h2>${esc(resident(item.residentId)?.name || 'Warga')}</h2><p>${esc(db.donationCampaigns.find((campaign) => campaign.id === item.campaignId)?.title || 'Program bantuan')} · ${rupiah(item.amount)}</p><small>Dikirim: ${formatDateTime(item.submittedAt)}</small></div><div class="verify-actions"><button class="btn btn--danger" data-reject-donation="${item.id}">Tolak</button><button class="btn btn--primary" data-approve-donation="${item.id}">Setujui sumbangan</button></div></article>`).join('') || (!waiting.length ? '<article class="panel empty-state"><i>✓</i><h2>Tidak ada antrean</h2><p>Semua pembayaran sudah diperiksa.</p></article>' : '')}</div>`)
}

function cashPage() {
  const billIncome = db.bills.filter((x) => x.status === 'Lunas' && x.paymentMethod !== 'Tunai').reduce((sum, x) => sum + x.amount, 0)
  const donationIncome = db.donations.filter((x) => x.status === 'Lunas').reduce((sum, x) => sum + x.amount, 0)
  const manualIncome = db.cash.filter((x) => x.type === 'Pemasukan').reduce((sum, x) => sum + x.amount, 0)
  const expense = db.cash.filter((x) => x.type === 'Pengeluaran').reduce((sum, x) => sum + x.amount, 0)
  const cashBills = db.bills.filter((x) => x.status === 'Lunas' && x.paymentMethod === 'Tunai').reduce((sum, x) => sum + x.amount, 0)
  const qrisBills = db.bills.filter((x) => x.status === 'Lunas' && x.paymentMethod !== 'Tunai').reduce((sum, x) => sum + x.amount, 0)
  return adminShell(`${pageHead('Kas & Laporan', 'Pembayaran QRIS dan tunai berada dalam satu laporan keuangan.', '<button class="btn btn--primary" data-new-cash-payment>+ Terima pembayaran tunai</button><button class="btn" data-add-cash>+ Transaksi lain</button>')}
    <div class="metrics"><article class="metric green"><i>▣</i><span>QRIS terverifikasi</span><strong>${rupiah(qrisBills)}</strong></article><article class="metric green"><i>💵</i><span>Tunai terverifikasi</span><strong>${rupiah(cashBills)}</strong></article><article class="metric orange"><i>🕒</i><span>Menunggu verifikasi</span><strong>${db.bills.filter((x) => x.status === 'Menunggu Verifikasi').length}</strong></article><article class="metric blue"><i>💰</i><span>Saldo</span><strong>${rupiah(billIncome + donationIncome + manualIncome - expense)}</strong></article></div>
    <article class="panel table-panel"><div class="panel-head"><div class="panel-icon money">💰</div><div><h2>Transaksi kas manual</h2><p>Pembayaran iuran Lunas dihitung otomatis sebagai pemasukan.</p></div></div><div class="table-wrap"><table><thead><tr><th>Tanggal</th><th>Jenis</th><th>Kategori</th><th>Keterangan</th><th>Nominal</th></tr></thead><tbody>${db.cash.slice().sort((a, b) => b.date.localeCompare(a.date)).map((x) => `<tr><td>${x.date}</td><td>${badge(x.type)}</td><td>${esc(x.category)}</td><td>${esc(x.description)}</td><td><b class="${x.type === 'Pengeluaran' ? 'text-red' : 'text-green'}">${rupiah(x.amount)}</b></td></tr>`).join('') || '<tr><td colspan="5" class="empty">Belum ada transaksi manual.</td></tr>'}</tbody></table></div></article>`)
}

function cashForm() {
  return `<form id="cash-form" class="modal-form"><div class="modal-head"><div><span class="kicker">KAS RT</span><h2>Catat transaksi</h2></div><button type="button" data-close>×</button></div><div class="form-grid"><label><span>Jenis</span><select name="type"><option>Pemasukan</option><option>Pengeluaran</option></select></label><label><span>Tanggal</span><input name="date" type="date" value="${new Date().toISOString().slice(0, 10)}" required /></label><label><span>Kategori</span><input name="category" placeholder="Contoh: Kebersihan" required /></label><label><span>Nominal</span><input name="amount" type="number" min="1" required /></label><label class="full"><span>Keterangan</span><textarea name="description" required></textarea></label></div><div class="modal-actions"><button type="button" class="btn" data-close>Batal</button><button class="btn btn--primary">Simpan transaksi</button></div></form>`
}

function cashPaymentForm(bill = null) {
  const openBills = db.bills.filter((item) => item.status !== 'Lunas' && !(item.status === 'Menunggu Verifikasi' && item.paymentMethod === 'QRIS') && !(item.paymentMethod === 'Tunai' && item.cashStage === 'Uang Diterima'))
  const selected = bill || openBills[0]
  return `<form id="cash-payment-form" class="modal-form"><div class="modal-head"><div><span class="kicker">PEMBAYARAN TUNAI</span><h2>Catat uang yang diterima</h2></div><button type="button" data-close>×</button></div><p class="notice">Isi formulir ini hanya setelah uang benar-benar diterima. Transaksi tetap menunggu persetujuan sebelum menjadi Lunas.</p><div class="form-grid"><label class="full"><span>Tagihan warga</span><select name="billId" required>${openBills.map((item) => `<option value="${item.id}" ${item.id === selected?.id ? 'selected' : ''}>${esc(resident(item.residentId)?.name || '')} · ${esc(resident(item.residentId)?.unit || '')} · ${months[item.month - 1]} ${item.year} · ${rupiah(item.amount)}</option>`).join('')}</select></label><label><span>Nominal uang diterima</span><input name="amount" type="number" min="1" value="${selected?.amount || ''}" required /></label><label><span>Tanggal penerimaan</span><input name="receivedDate" type="date" value="${new Date().toISOString().slice(0, 10)}" required /></label><label><span>Nama penerima uang</span><input name="receivedBy" value="Bendahara RT 04" required /></label><label><span>Keterangan</span><input name="note" value="Pembayaran tunai iuran lingkungan" required /></label><label class="full confirm-cash"><input name="confirmed" type="checkbox" value="yes" required /><span>Saya mengonfirmasi uang tunai sudah diterima dan nominalnya sesuai tagihan.</span></label></div><div class="modal-actions"><button type="button" class="btn" data-close>Batal</button><button class="btn btn--primary">Catat & kirim untuk persetujuan</button></div></form>`
}

function receiptView(bill) {
  const me = resident(bill.residentId)
  const message = `Pembayaran ${bill.paymentMethod || 'QRIS'} ${bill.name} periode ${months[bill.month - 1]} ${bill.year} sebesar ${rupiah(bill.amount)} telah diverifikasi dan LUNAS. Nomor kuitansi: ${receiptNumber(bill)}. — BTN Bumi Kodya Asri RT 04`
  const wa = me?.whatsapp?.status === 'Berhasil Diverifikasi' && me.whatsapp.notificationsEnabled ? whatsappUrl(me, message) : ''
  return `<div class="modal-form receipt"><div class="modal-head"><div><span class="kicker">KUITANSI DIGITAL</span><h2>BTN Bumi Kodya Asri RT 04</h2></div><button type="button" data-close>×</button></div><div class="receipt-stamp">LUNAS</div><dl><div><dt>Nomor kuitansi</dt><dd>${esc(receiptNumber(bill))}</dd></div><div><dt>Nama warga</dt><dd>${esc(me?.name || '')}</dd></div><div><dt>Nomor rumah / jalan</dt><dd>No. ${formatHouseNo(me?.number)} · ${esc(me?.streetName || 'Belum Ditentukan')}</dd></div><div><dt>Jenis iuran</dt><dd>${esc(bill.name || 'Iuran')}</dd></div><div><dt>Periode</dt><dd>${months[bill.month - 1]} ${bill.year}</dd></div><div><dt>Nominal</dt><dd><strong>${rupiah(bill.amount)}</strong></dd></div><div><dt>Metode</dt><dd>${esc(bill.paymentMethod || 'QRIS')}</dd></div><div><dt>Tanggal pembayaran</dt><dd>${esc(bill.paidAt || bill.cashReceivedAt?.slice(0, 10) || '-')}</dd></div><div><dt>Petugas penerima</dt><dd>${esc(bill.cashReceivedBy || bill.verifiedBy || 'Bendahara RT 04')}</dd></div></dl><div class="modal-actions"><button type="button" class="btn" data-print-receipt>Cetak kuitansi</button>${wa ? `<button type="button" class="btn btn--whatsapp" data-whatsapp="${esc(wa)}">Kirim WhatsApp</button>` : ''}<button type="button" class="btn btn--primary" data-close>Selesai</button></div></div>`
}

function guestsPage() {
  const rows = db.guests
    .slice()
    .sort((a, b) => b.date.localeCompare(a.date))
    .map((x) => `<tr><td>${esc(x.date)}</td><td><b>${esc(x.name)}</b><small>${esc(x.phone)}</small></td><td>${esc(resident(x.residentId)?.name || '-')}</td><td>${esc(x.purpose)}</td><td>${esc(x.vehicle || '-')}</td><td>${badge(x.status)}</td></tr>`)
    .join('')
  return adminShell(`${pageHead('Wajib Lapor Tamu', 'Pantau identitas, tujuan, kendaraan, dan waktu kunjungan.')}
    <article class="panel table-panel"><div class="panel-head"><div class="panel-icon guest">🪪</div><div><h2>Daftar kunjungan</h2><p>${db.guests.length} tamu tercatat.</p></div></div><div class="table-wrap"><table><thead><tr><th>Tanggal</th><th>Tamu</th><th>Tujuan</th><th>Keperluan</th><th>Kendaraan</th><th>Status</th></tr></thead><tbody>${rows || '<tr><td colspan="6" class="empty">Belum ada laporan tamu yang masuk.</td></tr>'}</tbody></table></div></article>`)
}

function settingsPage() {
  return adminShell(`${pageHead('Pengaturan & Cadangan', 'Ubah PIN, identitas RT, serta ekspor atau impor cadangan data.')}
    <div class="settings-grid">
      <article class="panel form-panel"><div class="panel-head"><div class="panel-icon settings">⚙</div><div><h2>Identitas dan keamanan</h2><p>Gunakan PIN yang tidak mudah ditebak.</p></div></div>
        <form id="settings-form" class="stack-form">
          <label><span>Nama lingkungan</span><input name="rtName" value="${esc(db.settings.rtName)}" required /></label>
          <label><span>PIN Admin baru</span><div class="pin-input-wrap"><input id="admin-pin-setting" name="adminPin" type="password" inputmode="numeric" minlength="4" value="${esc(db.settings.adminPin || '')}" placeholder="Masukkan PIN baru" required /><button type="button" class="btn btn--sm" data-toggle-pin>Tampilkan</button></div></label>
          <label><span>Nama rekening</span><input name="bankName" value="${esc(db.settings.bankName)}" required /></label>
          <label><span>Nomor rekening</span><input name="bankNumber" value="${esc(db.settings.bankNumber)}" required /></label>
          <button class="btn btn--primary">Simpan pengaturan</button>
        </form>
      </article>
      <article class="panel backup-card"><div class="panel-head"><div class="panel-icon report">⇩</div><div><h2>Cadangan data</h2><p>Simpan salinan sebelum mengganti perangkat.</p></div></div>
        <button type="button" class="backup-option" data-export><i>↓</i><span><b>Ekspor data</b><small>Unduh seluruh data sebagai berkas JSON.</small></span></button>
        <label class="backup-option backup-option--file"><i>↑</i><span><b>Impor data</b><small>Pilih berkas cadangan JSON BTN RT 04 untuk memulihkan.</small></span><input id="import-file" type="file" accept="application/json" class="sr-only" /></label>
        ${DEMO_MODE ? `<button type="button" class="backup-option danger" data-reset><i>!</i><span><b>Reset data aplikasi</b><small>Kembalikan ke daftar awal ${db.residents.length} warga contoh.</small></span></button>` : ''}
      </article>
    </div>`)
}

function adminView() {
  return ({
    dashboard: adminDashboard,
    residents: residentsPage,
    streets: streetsPage,
    bills: billsPage,
    donations: donationsPage,
    verification: verificationPage,
    cash: cashPage,
    guests: guestsPage,
    settings: settingsPage,
  }[page] || adminDashboard)()
}

/* ==================== PORTAL WARGA ==================== */

function residentView() {
  const me = resident(session.residentId)
  if (!me) return loginView()
  const myBills = db.bills.filter((x) => x.residentId === me.id).sort((a, b) => `${b.year}-${b.month}`.localeCompare(`${a.year}-${a.month}`))
  const debt = myBills.filter((x) => x.status !== 'Lunas').reduce((sum, x) => sum + x.amount, 0)
  const content =
    page === 'resident-bills'
      ? residentBills(me, myBills)
      : page === 'resident-donations'
      ? residentDonations(me)
      : page === 'resident-guest'
      ? residentGuest(me)
      : page === 'resident-profile'
      ? residentProfile(me)
      : residentHome(me, myBills, debt)
  const headerActions = session.adminPreview
    ? '<div class="resident-header-actions"><button class="return-admin" data-return-admin>Kembali ke Admin</button></div>'
    : ''
  return `<div class="resident-app"><header class="resident-header"><div class="brand"><div class="logo-mark">B</div><div><strong>BTN Bumi Kodya Asri</strong><small>Portal Warga RT 04</small></div></div>${headerActions}</header>${session.adminPreview ? `<div class="preview-banner"><b>Mode pratinjau Admin</b><span>Anda sedang melihat aplikasi sebagai ${esc(me.name)}.</span></div>` : ''}<main>${content}</main><nav class="resident-nav resident-nav--five"><button class="${page === 'resident-home' ? 'active' : ''}" data-page="resident-home"><i>🏠</i>Beranda</button><button class="${page === 'resident-bills' ? 'active' : ''}" data-page="resident-bills"><i>🧾</i>Tagihan</button><button class="${page === 'resident-donations' ? 'active' : ''}" data-page="resident-donations"><i>🤝</i>Sumbangan</button><button class="${page === 'resident-guest' ? 'active' : ''}" data-page="resident-guest"><i>🪪</i>Tamu</button><button class="${page === 'resident-profile' ? 'active' : ''}" data-page="resident-profile"><i>👤</i>Profil</button></nav><dialog id="modal"></dialog><div id="toast" class="toast hidden"></div></div>`
}

function getResidentAddressInfo(me) {
  if (residentAddress && residentAddress.residentId === me.id) {
    return {
      houseNumber: residentAddress.houseNumber,
      streetName: residentAddress.streetName || 'Belum Ditentukan',
      assigned: Boolean(residentAddress.assigned),
    }
  }
  return {
    houseNumber: formatHouseNo(me.number),
    streetName: me.streetName || 'Belum Ditentukan',
    assigned: Boolean(me.streetName),
  }
}

function residentHome(me, myBills, debt) {
  const pendingCount = myBills.filter((x) => x.status !== 'Lunas').length
  const addr = getResidentAddressInfo(me)
  const announcements = db.announcements || []
  return `<section class="resident-content">
    <div class="resident-welcome">
      <div>
        <span>Selamat datang</span>
        <h1>${esc(me.name)}</h1>
        <div class="resident-address-box">
          <span><b>Nomor Rumah:</b> ${esc(addr.houseNumber)}</span>
          <span><b>Nama Jalan:</b> ${esc(addr.streetName)}</span>
        </div>
        <p><small>${esc(me.unit)} · ${esc(me.category)}</small></p>
      </div>
      <img src="./community-illustration.svg" alt="Ilustrasi warga BTN Bumi Kodya Asri RT 04" />
    </div>
    <div class="resident-overview">
      <article class="resident-balance"><i class="balance-icon">▰</i><span>Total yang perlu dibayar</span><strong>${rupiah(debt)}</strong><div><small>${pendingCount} tagihan belum lunas</small><button data-page="resident-bills">Lihat Tagihan</button></div></article>
      <article class="resident-rate"><i>🧾</i><span><small>Tarif bulanan Anda</small><b>${rupiah(me.tariff)}</b></span></article>
    </div>
    <div class="section-heading"><div><span class="kicker">MENU UTAMA</span><h2 class="section-title">Layanan warga</h2></div><small>Pilih layanan yang dibutuhkan</small></div>
    <div class="resident-services">
      <button data-page="resident-bills"><i class="service-icon service-icon--blue">🧾</i><span><b>Tagihan</b><small>Lihat rincian dan bayar</small></span></button>
      <button data-page="resident-donations"><i class="service-icon service-icon--green">🤝</i><span><b>Sumbangan</b><small>Sukarela sesuai kemampuan</small></span></button>
      <button data-page="resident-guest"><i class="service-icon service-icon--yellow">🪪</i><span><b>Wajib Lapor</b><small>Daftarkan tamu</small></span></button>
      <button data-page="resident-profile"><i class="service-icon service-icon--pink">👤</i><span><b>Profil</b><small>Data akun & alamat</small></span></button>
    </div>
    <article class="resident-announcement">
      <div class="announcement-head"><span><i>📢</i><b>Pengumuman Terbaru</b></span><small>Informasi RT 04</small></div>
      ${
        announcements.length
          ? `<div class="announcement-list">${announcements
              .slice(0, 5)
              .map((a) => `<div class="announcement-item"><b>${esc(a.title)}</b><p>${esc(a.content)}</p><small>${formatDateTime(a.createdAt)}</small></div>`)
              .join('')}</div>`
          : '<div class="announcement-empty"><i>✓</i><span><b>Belum ada pengumuman baru</b><small>Informasi terbaru dari pengurus RT akan tampil di sini.</small></span></div>'
      }
    </article>
  </section>`
}

function residentBills(me, bills) {
  return `<section class="resident-content"><div class="resident-page-head"><span class="kicker">TAGIHAN SAYA</span><h1>Iuran dan riwayat pembayaran</h1><p>Pilih tagihan untuk membaca rincian, melihat QR resmi, dan mengirim bukti.</p></div><div class="resident-bill-list">${bills.map((x) => `<article><i>${x.status === 'Lunas' ? '✓' : '🧾'}</i><span><b>${esc(x.name || 'Iuran')} — ${months[x.month - 1]} ${x.year}</b><small>${esc(x.description || '')}</small>${x.status === 'Ditolak' ? `<small class="text-red">Ditolak: ${esc(x.rejectionReason || 'Bukti belum sesuai.')}</small>` : ''}${x.verifiedAt ? `<small>Diverifikasi ${formatDateTime(x.verifiedAt)}</small>` : ''}</span><strong>${rupiah(x.amount)}</strong>${badge(x.status)}<button data-view-bill="${x.id}">${x.status === 'Belum Dibayar' || x.status === 'Ditolak' ? 'Lihat & Bayar' : 'Lihat detail'}</button></article>`).join('') || '<p class="empty">Belum ada tagihan.</p>'}</div></section>`
}

function residentDonations(me) {
  const active = db.donationCampaigns.filter((item) => item.status === 'Aktif')
  const mine = db.donations.filter((item) => item.residentId === me.id).slice().reverse()
  return `<section class="resident-content"><div class="resident-page-head donation-head"><span class="kicker">BANTUAN & KEPEDULIAN</span><h1>Sumbangan sukarela</h1><p>Nominal tidak ditentukan. Isi sesuai kemampuan dan pilih program yang ingin dibantu.</p></div><div class="voluntary-notice"><i>🤝</i><span><b>Sumbangan tidak termasuk tagihan wajib</b><small>Tidak ada tunggakan jika warga tidak mengikuti program sumbangan.</small></span></div><div class="campaign-cards">${active.map((item) => { const total = db.donations.filter((donation) => donation.campaignId === item.id && donation.status === 'Lunas').reduce((sum, donation) => sum + donation.amount, 0); return `<article><i>💚</i><span><b>${esc(item.title)}</b><small>${esc(item.description)}</small><small>${item.dueDate ? `Batas ${item.dueDate}` : 'Terbuka tanpa batas waktu'}</small></span><strong>${rupiah(total)} terkumpul</strong><button data-donate="${item.id}">Beri sumbangan</button></article>` }).join('') || '<p class="empty">Belum ada program sumbangan aktif.</p>'}</div><div class="section-heading"><div><span class="kicker">RIWAYAT SAYA</span><h2 class="section-title">Sumbangan yang pernah dikirim</h2></div></div><div class="donation-history">${mine.map((item) => `<div><span><b>${esc(db.donationCampaigns.find((campaign) => campaign.id === item.campaignId)?.title || 'Program bantuan')}</b><small>${formatDateTime(item.submittedAt)}</small>${item.rejectionReason ? `<small class="text-red">Ditolak: ${esc(item.rejectionReason)}</small>` : ''}</span><strong>${rupiah(item.amount)}</strong>${badge(item.status)}</div>`).join('') || '<p class="empty">Belum ada riwayat sumbangan.</p>'}</div></section>`
}

function donationForm(campaign) {
  return `<form id="donation-form" class="modal-form payment-detail"><input type="hidden" name="campaignId" value="${campaign.id}"/><div class="modal-head"><div><span class="kicker">SUMBANGAN SUKARELA</span><h2>${esc(campaign.title)}</h2></div><button type="button" data-close>×</button></div><div class="payment-description"><h3>Tujuan bantuan</h3><p>${esc(campaign.description)}</p><p><b>Nominal bebas.</b> Sumbangan ini tidak menjadi tunggakan atau tagihan wajib.</p></div>${db.settings.qrisImageData ? `<div class="official-qris"><span class="kicker">${esc(db.settings.paymentMethod)}</span><button type="button" data-open-qris><img src="${db.settings.qrisImageData}" alt="QRIS resmi sumbangan warga"/></button><small>Ketuk QR untuk memperbesar.</small></div><label><span>Nominal sumbangan</span><input name="amount" type="number" min="1000" step="1000" placeholder="Isi sesuai kemampuan" required /></label><label><span>Catatan (opsional)</span><textarea name="note" placeholder="Contoh: Semoga lekas sembuh"></textarea></label><label class="upload-field"><i>📸</i><span><b>Pilih bukti pembayaran</b><small>JPG, JPEG, atau PNG maksimal 1 MB</small></span><input name="proof" type="file" accept="image/png,image/jpeg" required /></label><img class="upload-preview hidden" data-proof-preview alt="Pratinjau bukti sumbangan"/><div class="modal-actions"><button type="button" class="btn" data-close>Batal</button><button class="btn btn--primary">Kirim sumbangan</button></div>` : '<div class="qris-empty"><i>!</i><b>QR pembayaran belum tersedia</b><span>Hubungi Bendahara RT untuk informasi sumbangan.</span></div><div class="modal-actions"><button type="button" class="btn" data-close>Tutup</button></div>'}</form>`
}

function paymentForm(bill) {
  const canPay = bill.status === 'Belum Dibayar' || bill.status === 'Ditolak'
  const breakdown = bill.breakdown?.length ? bill.breakdown : parseBreakdown(db.settings.breakdownByTariff?.[bill.amount])
  const qrisPanel = db.settings.qrisImageData
    ? `<div class="official-qris"><span class="kicker">${esc(db.settings.paymentMethod)}</span><button type="button" data-open-qris><img src="${db.settings.qrisImageData}" alt="QRIS resmi pembayaran iuran"/></button><small>Bayar tepat ${rupiah(bill.amount)}, lalu unggah bukti.</small></div><label class="upload-field"><i>📸</i><span><b>Pilih foto bukti pembayaran</b><small>JPG, JPEG, atau PNG maksimal 1 MB</small></span><input name="proof" type="file" accept="image/png,image/jpeg" required /></label><img class="upload-preview hidden" data-proof-preview alt="Pratinjau bukti pembayaran"/><label><span>Tanggal pembayaran</span><input name="paidAt" type="date" value="${new Date().toISOString().slice(0, 10)}" required /></label>`
    : '<div class="qris-empty"><i>!</i><b>QR pembayaran belum tersedia</b><span>Pilih pembayaran tunai atau hubungi Bendahara RT.</span></div>'
  const cashPanel = `<div class="cash-option"><i>💵</i><span><b>Bayar tunai kepada Bendahara RT</b><small>Ajukan metode tunai, serahkan uang secara langsung, lalu tunggu bendahara mencatat penerimaan dan admin menyetujuinya.</small></span><button type="button" class="btn btn--cash" data-request-cash="${bill.id}">Pilih Pembayaran Tunai</button></div>`
  const waiting =
    bill.paymentMethod === 'Tunai'
      ? `<div class="cash-progress"><b>Pembayaran tunai sedang diproses</b><span>${bill.cashStage === 'Uang Diterima' ? `Uang sudah dicatat oleh ${esc(bill.cashReceivedBy)} dan menunggu persetujuan.` : 'Silakan serahkan uang kepada Bendahara RT. Tagihan belum Lunas sampai uang dicatat dan disetujui.'}</span></div>`
      : bill.proofData
      ? `<div class="submitted-proof"><h3>Bukti pembayaran QRIS</h3><img src="${bill.proofData}" alt="Bukti pembayaran yang dikirim"/><small>${esc(bill.proofName)} · ${formatDateTime(bill.submittedAt)}</small></div>`
      : ''
  return `<form id="payment-form" class="modal-form payment-detail"><input type="hidden" name="billId" value="${bill.id}"/><div class="modal-head"><div><span class="kicker">DETAIL TAGIHAN</span><h2>${esc(bill.name || 'Iuran')} — ${months[bill.month - 1]} ${bill.year}</h2></div><button type="button" data-close>×</button></div><div class="payment-summary"><span>ID tagihan ${esc(bill.id)} · ${esc(resident(bill.residentId)?.unit || '')}</span><strong>${rupiah(bill.amount)}</strong>${badge(bill.status)}</div><div class="payment-description"><h3>Keterangan</h3><p>${esc(bill.description || '')}</p><h3>Rincian nominal</h3><div class="fee-breakdown">${breakdown.map((item) => `<div><span>${esc(item.label)}</span><b>${rupiah(item.amount)}</b></div>`).join('')}<div class="fee-total"><span>Total iuran</span><b>${rupiah(bill.amount)}</b></div></div></div>${bill.status === 'Ditolak' ? `<div class="rejection-note"><b>Pembayaran sebelumnya ditolak</b><span>${esc(bill.rejectionReason || 'Data pembayaran belum sesuai.')}</span></div>` : ''}${canPay ? `<div class="payment-methods"><h3>Pilih metode pembayaran</h3>${qrisPanel}${cashPanel}</div>` : waiting}${bill.status === 'Lunas' ? `<button type="button" class="btn btn--primary receipt-button" data-receipt="${bill.id}">Lihat Kuitansi Digital</button>` : ''}<div class="modal-actions"><button type="button" class="btn" data-close>Tutup</button>${canPay && db.settings.qrisImageData ? '<button class="btn btn--primary">Kirim bukti QRIS</button>' : ''}</div></form>`
}

function rejectForm(bill) {
  return `<form id="reject-form" class="modal-form"><input type="hidden" name="billId" value="${bill.id}"/><div class="modal-head"><div><span class="kicker">VERIFIKASI BENDAHARA</span><h2>Tolak bukti pembayaran</h2></div><button type="button" data-close>×</button></div><p>Berikan alasan yang jelas agar warga dapat memperbaiki dan mengirim ulang bukti.</p><label><span>Alasan penolakan</span><textarea name="reason" minlength="5" required placeholder="Contoh: Nominal pada bukti tidak sesuai tagihan."></textarea></label><div class="modal-actions"><button type="button" class="btn" data-close>Batal</button><button class="btn btn--danger">Tolak pembayaran</button></div></form>`
}

function rejectDonationForm(item) {
  return `<form id="reject-donation-form" class="modal-form"><input type="hidden" name="donationId" value="${item.id}"/><div class="modal-head"><div><span class="kicker">VERIFIKASI SUMBANGAN</span><h2>Tolak bukti sumbangan</h2></div><button type="button" data-close>×</button></div><label><span>Alasan penolakan</span><textarea name="reason" minlength="5" required placeholder="Contoh: Bukti tidak terbaca atau nominal tidak sesuai."></textarea></label><div class="modal-actions"><button type="button" class="btn" data-close>Batal</button><button class="btn btn--danger">Tolak bukti</button></div></form>`
}

function imageModal(src, title) {
  return `<div class="modal-form image-modal"><div class="modal-head"><div><span class="kicker">PRATINJAU</span><h2>${esc(title)}</h2></div><button type="button" data-close>×</button></div><img src="${src}" alt="${esc(title)}"/><button type="button" class="btn" data-close>Tutup</button></div>`
}

const fileData = (file) => new Promise((resolve) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.readAsDataURL(file) })
async function fileHash(file) {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer())
  return [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, '0')).join('')
}

function residentGuest(me) {
  return `<section class="resident-content"><div class="resident-page-head"><span class="kicker">KEAMANAN LINGKUNGAN</span><h1>Wajib Lapor Tamu</h1><p>Isi data tamu yang berkunjung atau menginap.</p></div><form id="guest-form" class="resident-form"><label><span>Nama lengkap tamu</span><input name="name" required /></label><label><span>Nomor HP</span><input name="phone" required /></label><label><span>Keperluan</span><select name="purpose"><option>Keluarga</option><option>Berkunjung</option><option>Menginap</option><option>Teknisi</option><option>Lainnya</option></select></label><label><span>Nomor kendaraan</span><input name="vehicle" /></label><label><span>Tanggal datang</span><input name="date" type="date" value="${new Date().toISOString().slice(0, 10)}" required /></label><button class="btn btn--primary">Kirim laporan tamu</button></form></section>`
}

function residentProfile(me) {
  const addr = getResidentAddressInfo(me)
  const accountAction = session.adminPreview
    ? ''
    : '<div class="profile-actions"><button class="btn btn--danger" data-logout>Ganti Pengguna / Keluar</button><small>Gunakan tombol ini hanya jika ingin kembali ke halaman pemilihan akun.</small></div>'
  const wa = me.whatsapp || {}
  const verified = wa.status === 'Berhasil Diverifikasi'
  const number = wa.number || wa.pendingNumber || ''
  const providerNotice = whatsappProvider.providerConfigured
    ? '<span class="wa-provider ready">Layanan OTP WhatsApp tersedia</span>'
    : '<span class="wa-provider pending">OTP resmi belum dikonfigurasi oleh pengurus</span>'
  const registerForm = DEMO_MODE
    ? '<p class="notice">Pendaftaran WhatsApp tersedia pada instalasi operasional setelah layanan OTP resmi diaktifkan.</p>'
    : session.adminPreview
    ? '<p class="notice">Pendaftaran nomor hanya dapat dilakukan langsung oleh warga.</p>'
    : '<p class="notice">Layanan verifikasi OTP WhatsApp resmi dapat diaktifkan oleh pengurus RT.</p>'
  return `<section class="resident-content">
    <div class="profile-hero"><span>${esc(me.name.split(' ').map((x) => x[0]).join('').slice(0, 2))}</span><h1>${esc(me.name)}</h1><p>Nomor Rumah: <b>${esc(addr.houseNumber)}</b> · Nama Jalan: <b>${esc(addr.streetName)}</b></p>${badge(me.status)}</div>
    <div class="profile-details">
      <div><span>Nomor Rumah</span><b>${esc(addr.houseNumber)} (${esc(me.unit)})</b></div>
      <div><span>Nama Jalan</span><b>${esc(addr.streetName)}</b></div>
      <div><span>Kategori tarif</span><b>${esc(me.category)}</b></div>
      <div><span>Iuran bulanan</span><b>${rupiah(me.tariff)}</b></div>
      <div><span>ID warga</span><b>${esc(me.id)}</b></div>
    </div>
    <article class="whatsapp-profile"><div class="wa-head"><i>WA</i><span><small>AKUN & NOTIFIKASI</small><h2>Nomor WhatsApp Saya</h2></span>${providerNotice}</div><div class="wa-status-grid"><div><small>Nomor WhatsApp</small><b>${esc(number || 'Belum terdaftar')}</b></div><div><small>Status verifikasi</small><b>${esc(wa.status || 'Belum Terdaftar')}</b></div><div><small>Status notifikasi</small><b>${wa.notificationsEnabled ? 'Aktif' : 'Nonaktif'}</b></div></div>${verified ? `<div class="verified-note">✓ Nomor berhasil diverifikasi pada ${formatDateTime(wa.verifiedAt)}</div>` : ''}${registerForm}</article>
    <p class="notice">Informasi Nomor Rumah dan Nama Jalan ditetapkan oleh Admin RT dan diambil langsung dari database. Warga tidak dapat mengubah nama jalan secara mandiri.</p>
    ${accountAction}
  </section>`
}

/* ==================== RENDER & MODAL ==================== */

function render() {
  app.innerHTML = `${DEMO_MODE ? '<div class="public-demo-banner"><b>Pratinjau untuk Pak RT</b><span>Nama warga RT 04 · Tagihan simulasi · Perubahan hanya di browser Anda</span></div>' : ''}${!session ? loginView() : session.role === 'admin' ? adminView() : residentView()}`
  if (session?.role === 'admin') {
    document.querySelector('.sidebar')?.insertAdjacentHTML('afterend', '<button type="button" class="sidebar-backdrop" data-menu-close aria-label="Tutup menu admin"></button>')
    document.querySelector('.profile-button')?.insertAdjacentHTML('beforebegin', `<button type="button" class="dashboard-shortcut ${page === 'dashboard' ? 'active' : ''}" data-home ${page === 'dashboard' ? 'aria-current="page"' : ''}>🏠 Dashboard</button>`)
  }
  if (session?.role === 'admin' && page === 'bills') {
    const choices = db.residents.filter((item) => item.status === 'Aktif').map((item) => `<option value="${esc(item.id)}">${esc(item.name)} · No. ${formatHouseNo(item.number)} · ${rupiah(item.tariff)}</option>`).join('')
    document.querySelector('#generate-bills')?.insertAdjacentHTML('afterbegin', `<label><span>Penerima tagihan</span><select name="targetResidentId"><option value="all">Semua warga aktif</option>${choices}</select><small>Nominal setiap tagihan mengikuti tarif pada Data Warga.</small></label>`)
  }
  const modal = document.querySelector('#modal')
  if (modal) {
    modal.addEventListener('close', () => { modal.innerHTML = '' })
  }
}

function openModal(html) {
  const modal = document.querySelector('#modal')
  const parent =
    session?.role === 'resident'
      ? { 'resident-bills': 'Tagihan', 'resident-donations': 'Sumbangan', 'resident-profile': 'Profil' }[page] || 'halaman sebelumnya'
      : adminNav.find(([key]) => key === page)?.[2] || 'halaman sebelumnya'
  modal.innerHTML = `<div class="modal-navigation"><button type="button" data-close>← Kembali ke ${esc(parent)}</button></div>${html}`
  modal.showModal()
}

function toast(message) {
  const node = document.querySelector('#toast')
  if (!node) return
  node.textContent = message
  node.classList.remove('hidden')
  clearTimeout(window.__toastTimer)
  window.__toastTimer = setTimeout(() => node.classList.add('hidden'), 2600)
}

/* ==================== GLOBAL EVENTS ==================== */

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    const sidebar = document.querySelector('.sidebar.open')
    if (sidebar) {
      sidebar.classList.remove('open')
      document.querySelector('.menu-button')?.setAttribute('aria-expanded', 'false')
    }
  }
})

document.addEventListener('click', async (event) => {
  const target = event.target.closest('button, label')
  if (!target) return

  if (target.dataset.residentChoice) {
    const item = resident(target.dataset.residentChoice)
    const input = document.querySelector('#resident-name')
    if (item && input) {
      input.value = item.name
      document.querySelector('#resident-name-results')?.classList.add('hidden')
      input.setAttribute('aria-expanded', 'false')
      document.querySelector('[data-clear-resident-name]')?.classList.remove('hidden')
    }
    return
  }
  if (target.dataset.clearResidentName !== undefined) {
    const input = document.querySelector('#resident-name')
    if (input) { input.value = ''; input.focus(); updateResidentNameResults() }
    return
  }
  if (target.dataset.clearResidentSearch !== undefined) {
    const input = document.querySelector('#resident-search')
    if (input) { input.value = ''; input.focus(); applyResidentFilters() }
    return
  }
  if (target.dataset.clearStreetSearch !== undefined) {
    streetSearchQuery = ''
    render()
    document.querySelector('#street-search')?.focus()
    return
  }
  if (target.dataset.menuClose !== undefined) {
    document.querySelector('.sidebar')?.classList.remove('open')
    document.querySelector('.menu-button')?.setAttribute('aria-expanded', 'false')
    return
  }
  if (target.dataset.page) { navigateTo(target.dataset.page); return }
  if (target.dataset.adminBack !== undefined) { navigateAdminBack(); return }
  if (target.dataset.home !== undefined) { target.closest('dialog')?.close(); navigateTo(homePage()); return }

  if (target.dataset.logout !== undefined) {
    if (!confirm('Apakah Anda yakin ingin keluar dari akun?')) return
    const token = session?.authToken
    if (token && SERVER_MODE) fetch('/api/auth/logout', { method: 'POST', headers: { Authorization: `Bearer ${token}` } }).catch(() => {})
    await setSession(null)
    return
  }
  if (target.dataset.returnAdmin !== undefined) {
    const returnPage = session.returnPage || 'residents'
    const adminToken = session.adminToken || ''
    session = { role: 'admin', authToken: adminToken }
    sessionStorage.setItem('btn_rt04_session_v2', JSON.stringify(session))
    page = returnPage
    await refreshState()
    return
  }
  if (target.dataset.previewResident) {
    const returnPage = page
    const adminToken = session?.authToken || ''
    session = { role: 'resident', residentId: target.dataset.previewResident, adminPreview: true, returnPage, authToken: adminToken, adminToken }
    sessionStorage.setItem('btn_rt04_session_v2', JSON.stringify(session))
    page = 'resident-home'
    await refreshState()
    return
  }
  if (target.dataset.loginTab) {
    document.querySelectorAll('[data-login-tab]').forEach((x) => x.classList.toggle('active', x === target))
    document.querySelector('#admin-login').classList.toggle('hidden', target.dataset.loginTab !== 'admin')
    document.querySelector('#resident-login').classList.toggle('hidden', target.dataset.loginTab !== 'resident')
    return
  }
  if (target.dataset.menu !== undefined) {
    const open = document.querySelector('.sidebar')?.classList.toggle('open')
    target.setAttribute('aria-expanded', String(Boolean(open)))
    return
  }
  if (target.dataset.togglePin !== undefined) {
    const inp = document.querySelector('#admin-pin-setting')
    if (inp) {
      const show = inp.type === 'password'
      inp.type = show ? 'text' : 'password'
      target.textContent = show ? 'Sembunyikan' : 'Tampilkan'
    }
    return
  }

  /* ---- Street Management Actions ---- */
  if (target.dataset.addStreet !== undefined) {
    openModal(streetFormModal())
    return
  }
  if (target.dataset.editStreet) {
    const st = (db.streets || []).find((s) => s.id === target.dataset.editStreet)
    if (st) openModal(streetFormModal(st))
    return
  }
  if (target.dataset.manageStreetHouses) {
    const streetId = target.dataset.manageStreetHouses
    try {
      const res = await apiRequest(`/api/admin/streets/${encodeURIComponent(streetId)}/houses`, { method: 'GET' })
      openModal(streetHousesModal(res.street, res.houses))
    } catch (err) {
      alert(err.message)
    }
    return
  }
  if (target.dataset.houseSelectVisible !== undefined) {
    document.querySelectorAll('#street-houses-form [data-house-row]:not(.hidden) input[type="checkbox"]').forEach((cb) => { cb.checked = true })
    updateHousePickerUI()
    return
  }
  if (target.dataset.houseClearVisible !== undefined) {
    document.querySelectorAll('#street-houses-form [data-house-row]:not(.hidden) input[type="checkbox"]').forEach((cb) => { cb.checked = false })
    updateHousePickerUI()
    return
  }
  if (target.dataset.deleteStreet) {
    const streetId = target.dataset.deleteStreet
    const st = (db.streets || []).find((s) => s.id === streetId)
    if (!st) return
    if (st.houseCount > 0) {
      const ok = confirm(
        `Jalan "${st.name}" masih terhubung dengan ${st.houseCount} rumah warga.\n\nJika dilanjutkan, relasi jalan pada ${st.houseCount} rumah tersebut akan dilepas (status menjadi "Belum Ditentukan"), tetapi DATA WARGA & RUMAH TETAP AMAN.\n\nLanjutkan hapus jalan "${st.name}"?`
      )
      if (!ok) return
      try {
        await apiRequest(`/api/admin/streets/${encodeURIComponent(streetId)}?force=true`, { method: 'DELETE' })
        await refreshState()
        toast(`Jalan "${st.name}" dihapus (${st.houseCount} rumah dilepas)`)
      } catch (err) {
        alert(err.message)
      }
    } else {
      if (!confirm(`Hapus jalan "${st.name}"?`)) return
      try {
        await apiRequest(`/api/admin/streets/${encodeURIComponent(streetId)}`, { method: 'DELETE' })
        await refreshState()
        toast(`Jalan "${st.name}" dihapus`)
      } catch (err) {
        alert(err.message)
      }
    }
    return
  }

  /* ---- Announcements Actions ---- */
  if (target.dataset.addAnnouncement !== undefined) {
    openModal(announcementForm())
    return
  }
  if (target.dataset.deleteAnnouncement) {
    if (!confirm('Hapus pengumuman ini?')) return
    try {
      await apiRequest(`/api/admin/announcements/${encodeURIComponent(target.dataset.deleteAnnouncement)}`, { method: 'DELETE' })
      await refreshState()
      toast('Pengumuman dihapus')
    } catch (err) {
      alert(err.message)
    }
    return
  }

  /* ---- Existing Resident/Billing/Cash Actions ---- */
  if (target.dataset.addResident !== undefined) { openModal(residentForm()); return }
  if (target.dataset.detailResident) { const item = resident(target.dataset.detailResident); if (item) openModal(residentDetail(item)); return }
  if (target.dataset.editResident) { openModal(residentForm(resident(target.dataset.editResident))); return }
  if (target.dataset.modalEditResident) { target.closest('dialog')?.close(); openModal(residentForm(resident(target.dataset.modalEditResident))); return }
  if (target.dataset.toggleResident) {
    const item = resident(target.dataset.toggleResident)
    if (!item || !confirm(`${item.status === 'Aktif' ? 'Nonaktifkan' : 'Aktifkan'} data ${item.name}?`)) return
    item.status = item.status === 'Aktif' ? 'Tidak aktif' : 'Aktif'
    await commit('Status warga diubah', `${item.name}: ${item.status}`)
    return
  }
  if (target.dataset.close !== undefined) { target.closest('dialog')?.close(); return }
  if (target.dataset.approve) {
    const bill = db.bills.find((x) => x.id === target.dataset.approve)
    if (!bill || bill.status !== 'Menunggu Verifikasi') return
    if (bill.paymentMethod === 'Tunai' && bill.cashStage !== 'Uang Diterima') return alert('Uang tunai belum dicatat sebagai diterima oleh bendahara.')
    if (!confirm(`Setujui pembayaran ${rupiah(bill.amount)} untuk ${resident(bill.residentId)?.name}?`)) return
    const now = new Date().toISOString()
    Object.assign(bill, { status: 'Lunas', verifiedBy: 'Admin RT 04', verifiedAt: now, rejectionReason: '', receiptNumber: receiptNumber(bill) })
    if (bill.paymentMethod === 'Tunai' && !db.cash.some((item) => item.sourceBillId === bill.id)) {
      db.cash.push({ id: uid('KAS'), sourceBillId: bill.id, type: 'Pemasukan', category: 'Iuran Tunai', description: `${bill.name} ${months[bill.month - 1]} ${bill.year} · ${resident(bill.residentId)?.name}`, amount: bill.amount, date: (bill.cashReceivedAt || now).slice(0, 10), receivedBy: bill.cashReceivedBy })
    }
    await commit('Pembayaran disetujui', `${bill.paymentMethod || 'QRIS'} · ${resident(bill.residentId)?.name} · ${rupiah(bill.amount)}`)
    return
  }
  if (target.dataset.reject) { const bill = db.bills.find((x) => x.id === target.dataset.reject); openModal(rejectForm(bill)); return }
  if (target.dataset.approveDonation) {
    const item = db.donations.find((x) => x.id === target.dataset.approveDonation)
    Object.assign(item, { status: 'Lunas', verifiedBy: 'Bendahara RT 04', verifiedAt: new Date().toISOString(), rejectionReason: '' })
    await commit('Sumbangan disetujui', `${resident(item.residentId)?.name} · ${rupiah(item.amount)}`)
    return
  }
  if (target.dataset.rejectDonation) { const item = db.donations.find((x) => x.id === target.dataset.rejectDonation); openModal(rejectDonationForm(item)); return }
  if (target.dataset.toggleCampaign) {
    const item = db.donationCampaigns.find((x) => x.id === target.dataset.toggleCampaign)
    item.status = item.status === 'Aktif' ? 'Ditutup' : 'Aktif'
    await commit('Status program sumbangan diubah', `${item.title}: ${item.status}`)
    return
  }
  if (target.dataset.addCash !== undefined) { openModal(cashForm()); return }
  if (target.dataset.newCashPayment !== undefined) { openModal(cashPaymentForm()); return }
  if (target.dataset.recordCash) { const bill = db.bills.find((x) => x.id === target.dataset.recordCash); if (bill) openModal(cashPaymentForm(bill)); return }
  if (target.dataset.requestCash) {
    const bill = db.bills.find((x) => x.id === target.dataset.requestCash && x.residentId === session.residentId)
    if (!bill || !['Belum Dibayar', 'Ditolak'].includes(bill.status)) return
    Object.assign(bill, { status: 'Menunggu Verifikasi', paymentMethod: 'Tunai', cashStage: 'Diajukan Warga', cashReceivedAmount: 0, cashReceivedBy: '', cashReceivedAt: '', submittedAt: new Date().toISOString(), rejectionReason: '', proofData: '', proofName: '', proofHash: '' })
    document.querySelector('#modal')?.close()
    await commit('Pembayaran tunai diajukan', `${resident(bill.residentId)?.name} · ${rupiah(bill.amount)}`)
    return
  }
  if (target.dataset.receipt) { const bill = db.bills.find((x) => x.id === target.dataset.receipt && x.status === 'Lunas'); if (bill) openModal(receiptView(bill)); return }
  if (target.dataset.printReceipt !== undefined) { window.print(); return }
  if (target.dataset.whatsapp) { window.open(target.dataset.whatsapp, '_blank', 'noopener'); return }
  if (target.dataset.export !== undefined) {
    const blob = new Blob([JSON.stringify(db, null, 2)], { type: 'application/json' })
    const link = document.createElement('a')
    link.href = URL.createObjectURL(blob)
    link.download = `btn-rt04-backup-${new Date().toISOString().slice(0, 10)}.json`
    link.click()
    URL.revokeObjectURL(link.href)
    toast('Cadangan JSON berhasil diunduh')
    return
  }
  if (target.dataset.reset !== undefined && DEMO_MODE && confirm('Bersihkan perubahan pratinjau pada browser ini?')) { db = resetState(); render(); return }
  if (target.dataset.viewBill) { const bill = db.bills.find((x) => x.id === target.dataset.viewBill && x.residentId === session.residentId); if (bill) openModal(paymentForm(bill)); return }
  if (target.dataset.donate) { const campaign = db.donationCampaigns.find((x) => x.id === target.dataset.donate && x.status === 'Aktif'); if (campaign) openModal(donationForm(campaign)); return }
  if (target.dataset.openQris !== undefined && db.settings.qrisImageData) { openModal(imageModal(db.settings.qrisImageData, 'QRIS resmi Bendahara RT 04')); return }
  if (target.dataset.viewProof) { const bill = db.bills.find((x) => x.id === target.dataset.viewProof); if (bill?.proofData) openModal(imageModal(bill.proofData, `Bukti pembayaran ${resident(bill.residentId)?.name || ''}`)); return }
  if (target.dataset.viewDonationProof) { const item = db.donations.find((x) => x.id === target.dataset.viewDonationProof); if (item?.proofData) openModal(imageModal(item.proofData, `Bukti sumbangan ${resident(item.residentId)?.name || ''}`)); return }
})

function updateResidentNameResults() {
  const input = document.querySelector('#resident-name')
  const results = document.querySelector('#resident-name-results')
  if (!input || !results) return
  const query = normalizeName(input.value)
  const matches = db.residents.filter((item) => item.status === 'Aktif' && (!query || normalizeName(`${item.name} ${item.unit} ${item.number || ''}`).includes(query)))
  results.innerHTML = matches.length
    ? matches.slice(0, 12).map((item) => `<button type="button" role="option" data-resident-choice="${esc(item.id)}"><b>${esc(item.name)}</b><small>No. ${formatHouseNo(item.number)} · ${esc(item.unit)}</small></button>`).join('')
    : '<p class="resident-name-empty">Nama warga tidak ditemukan</p>'
  results.classList.remove('hidden')
  input.setAttribute('aria-expanded', 'true')
  document.querySelector('[data-clear-resident-name]')?.classList.toggle('hidden', !input.value)
}

function applyResidentFilters() {
  const input = document.querySelector('#resident-search')
  const query = normalizeName(input?.value || '')
  const filter = document.querySelector('#whatsapp-filter')?.value || 'all'
  const rows = db.residents.filter((x) => {
    const wa = x.whatsapp || {}
    const matchesText = normalizeName(`${x.number || ''} ${x.name} ${x.unit} ${x.streetName || ''} ${x.category} ${wa.number || ''}`).includes(query)
    const matchesStatus =
      filter === 'all' ||
      (filter === 'verified' && wa.status === 'Berhasil Diverifikasi') ||
      (filter === 'unverified' && wa.status !== 'Berhasil Diverifikasi') ||
      (filter === 'active' && wa.notificationsEnabled) ||
      (filter === 'inactive' && !wa.notificationsEnabled)
    return matchesText && matchesStatus
  })
  const body = document.querySelector('#resident-rows')
  if (body) body.innerHTML = residentRows(rows)
  const counter = document.querySelector('#resident-count')
  if (counter) {
    counter.textContent = rows.length === db.residents.length ? `${db.residents.length} data warga` : `${rows.length} dari ${db.residents.length} data warga`
  }
  document.querySelector('[data-clear-resident-search]')?.classList.toggle('hidden', !input?.value)
}

function applyBillFilters() {
  const list = filteredBills()
  const container = document.querySelector('#bill-cards-list')
  if (container) container.innerHTML = billCardsHtml(list)
  const counter = document.querySelector('#bill-count')
  if (counter) counter.textContent = `${list.length} dari ${db.bills.length} tagihan tersimpan di database.`
}

document.addEventListener('input', (event) => {
  if (event.target.id === 'resident-search') applyResidentFilters()
  if (event.target.id === 'resident-name') updateResidentNameResults()
  if (event.target.id === 'street-search') {
    streetSearchQuery = event.target.value
    const cursor = event.target.selectionStart
    render()
    const el = document.querySelector('#street-search')
    if (el) { el.focus(); el.setSelectionRange(cursor, cursor) }
  }
  if (event.target.id === 'house-picker-search') updateHousePickerUI()
  if (event.target.id === 'bill-search') {
    billSearchQuery = event.target.value
    applyBillFilters()
  }
})

document.addEventListener('focusin', (event) => {
  if (event.target.id === 'resident-name') updateResidentNameResults()
})

document.addEventListener('change', async (event) => {
  if (event.target.id === 'whatsapp-filter') { applyResidentFilters(); return }
  if (event.target.id === 'street-status-filter') { streetStatusFilter = event.target.value; render(); return }
  if (event.target.id === 'house-picker-filter' || event.target.name === 'residentIds') { updateHousePickerUI(); return }
  if (event.target.id === 'bill-status-filter') { billStatusFilter = event.target.value; applyBillFilters(); return }

  const file = event.target.files?.[0]
  if ((event.target.name === 'proof' || event.target.name === 'qris') && file) {
    if (!['image/jpeg', 'image/png'].includes(file.type)) { event.target.value = ''; return alert('Gunakan gambar JPG, JPEG, atau PNG.') }
    if (file.size > 1024 * 1024) { event.target.value = ''; return alert('Ukuran gambar maksimal 1 MB.') }
    const preview = event.target.closest('form')?.querySelector(event.target.name === 'proof' ? '[data-proof-preview]' : '[data-qris-preview]')
    if (preview) { preview.src = URL.createObjectURL(file); preview.classList.remove('hidden') }
    return
  }
  if (event.target.id !== 'import-file' || !file) return
  try {
    const imported = JSON.parse(await file.text())
    if (!Array.isArray(imported.residents)) throw new Error('Format berkas cadangan tidak cocok')
    db = imported
    db.version = 4
    await commit('Cadangan dipulihkan', `Impor ${file.name}`)
    toast('Cadangan berhasil dipulihkan')
  } catch (error) {
    alert(`Impor gagal: ${error.message}`)
  }
})

document.addEventListener('submit', async (event) => {
  event.preventDefault()
  const form = event.target
  const id = form.getAttribute('id')
  const data = Object.fromEntries(new FormData(form))

  if (id === 'admin-login') {
    const errEl = document.querySelector('#admin-login-error')
    const pin = String(data.pin || '').trim()
    if (!pin) {
      if (errEl) { errEl.textContent = 'Silakan masukkan PIN Admin terlebih dahulu.'; errEl.classList.remove('hidden') }
      return
    }
    try {
      const result = await apiRequest('/api/auth/admin', { method: 'POST', body: JSON.stringify({ pin }) })
      await setSession({ role: 'admin', authToken: result.token })
    } catch (error) {
      if (errEl) { errEl.textContent = error.message; errEl.classList.remove('hidden') }
      else alert(error.message)
    }
    return
  }

  if (id === 'resident-login') {
    const errEl = document.querySelector('#resident-login-error')
    const name = normalizeName(data.residentName)
    const me = db.residents.find((item) => item.status === 'Aktif' && normalizeName(item.name) === name)
    if (!me) {
      const msg = 'Nama tidak ditemukan. Pilih nama yang tersedia pada daftar.'
      if (errEl) { errEl.textContent = msg; errEl.classList.remove('hidden') }
      else alert(msg)
      return
    }
    try {
      const result = await apiRequest('/api/auth/resident', { method: 'POST', body: JSON.stringify({ name: me.name }) })
      await setSession({ role: 'resident', residentId: result.residentId, authToken: result.token })
    } catch (error) {
      if (errEl) { errEl.textContent = error.message; errEl.classList.remove('hidden') }
      else alert(`Login gagal: ${error.message}`)
    }
    return
  }

  /* ---- Street Forms ---- */
  if (id === 'street-form') {
    const name = String(data.name || '').trim()
    const description = String(data.description || '').trim()
    if (name.length < 2) return alert('Nama jalan minimal 2 karakter.')
    try {
      if (data.id) {
        await apiRequest(`/api/admin/streets/${encodeURIComponent(data.id)}`, {
          method: 'PUT',
          body: JSON.stringify({ name, description }),
        })
        form.closest('dialog')?.close()
        await refreshState()
        toast(`Nama jalan diperbarui menjadi "${name}"`)
      } else {
        await apiRequest('/api/admin/streets', {
          method: 'POST',
          body: JSON.stringify({ name, description }),
        })
        form.closest('dialog')?.close()
        await refreshState()
        toast(`Jalan "${name}" berhasil ditambahkan`)
      }
    } catch (err) {
      alert(err.message)
    }
    return
  }

  if (id === 'street-houses-form') {
    const streetId = form.dataset.streetId
    const residentIds = [...form.querySelectorAll('input[name="residentIds"]:checked')].map((cb) => cb.value)
    try {
      const res = await apiRequest(`/api/admin/streets/${encodeURIComponent(streetId)}/houses`, {
        method: 'PUT',
        body: JSON.stringify({ residentIds }),
      })
      form.closest('dialog')?.close()
      await refreshState()
      toast(`${res.streetName}: ${res.assignedCount} rumah tersimpan`)
    } catch (err) {
      alert(err.message)
    }
    return
  }

  /* ---- Announcement Form ---- */
  if (id === 'announcement-form') {
    try {
      await apiRequest('/api/admin/announcements', {
        method: 'POST',
        body: JSON.stringify({ title: data.title, content: data.content }),
      })
      form.closest('dialog')?.close()
      await refreshState()
      toast('Pengumuman berhasil diterbitkan')
    } catch (err) {
      alert(err.message)
    }
    return
  }

  /* ---- Existing Forms ---- */
  if (id === 'resident-form') {
    const name = String(data.name || '').trim()
    const unit = String(data.unit || '').trim()
    if (!name || !unit || Number(data.tariff) <= 0) return alert('Isi nama, nomor rumah/alamat, dan tarif yang valid.')
    if (db.residents.some((item) => item.id !== data.id && normalizeName(item.name) === normalizeName(name))) {
      return alert('Nama warga sudah digunakan. Tambahkan penanda unit agar dapat dibedakan saat login.')
    }
    if (data.id) Object.assign(resident(data.id), { name, unit, category: data.category, tariff: Number(data.tariff), status: data.status })
    else {
      db.residents.push({
        id: uid('W'),
        number: Math.max(0, ...db.residents.map((item) => Number(item.number) || 0)) + 1,
        name,
        unit,
        phone: '',
        whatsapp: { number: '', pendingNumber: '', status: 'Belum Terdaftar', notificationsEnabled: false, registeredAt: '', verifiedAt: '', consentAt: '', history: [] },
        category: data.category,
        tariff: Number(data.tariff),
        pin: db.settings.defaultResidentPin || '1234',
        status: data.status,
        streetId: null,
        streetName: '',
      })
    }
    form.closest('dialog').close()
    await commit(data.id ? 'Data warga diperbarui' : 'Warga ditambahkan', data.name)
    return
  }

  if (id === 'generate-bills') {
    const month = Number(data.month)
    const year = Number(data.year)
    let created = 0
    const recipients = db.residents.filter((item) => item.status === 'Aktif' && (data.targetResidentId === 'all' || item.id === data.targetResidentId))
    if (!recipients.length) return alert('Penerima tagihan tidak ditemukan.')
    const tariffs = [...new Set(recipients.map((item) => Number(item.tariff)))]
    const breakdowns = {}
    for (const tariff of tariffs) {
      const source = data[`breakdown_${tariff}`]
      const items = parseBreakdown(source)
      if (!items.length || breakdownTotal(items) !== tariff) return alert(`Jumlah rincian tarif ${rupiah(tariff)} harus tepat ${rupiah(tariff)}.`)
      breakdowns[tariff] = { source, items }
    }
    Object.assign(db.settings, {
      defaultBillName: data.name,
      defaultDescription: data.description,
      paymentInstructions: data.instructions,
      breakdownByTariff: Object.fromEntries(Object.entries(breakdowns).map(([tariff, value]) => [tariff, value.source])),
    })
    recipients.forEach((item) => {
      if (!db.bills.some((x) => x.residentId === item.id && x.month === month && x.year === year && x.name === data.name)) {
        db.bills.push({
          id: uid('INV'),
          residentId: item.id,
          name: data.name,
          month,
          year,
          amount: item.tariff,
          breakdown: breakdowns[item.tariff].items,
          status: 'Belum Dibayar',
          dueDate: data.dueDate,
          description: `${data.description} Untuk ${item.unit} (${item.id}) periode ${months[month - 1]} ${year}.`,
          instructions: data.instructions,
          proofName: '',
          proofData: '',
          proofHash: '',
          paidAt: '',
          submittedAt: '',
          rejectionReason: '',
          verifiedBy: '',
          verifiedAt: '',
        })
        created += 1
      }
    })
    await commit('Tagihan diterbitkan', `${months[month - 1]} ${year}: ${created} tagihan`)
    toast(`${created} tagihan berhasil diterbitkan`)
    return
  }

  if (id === 'campaign-form') {
    db.donationCampaigns.unshift({ id: uid('DON-CAMP'), title: data.title, description: data.description, dueDate: data.dueDate || '', target: Number(data.target || 0), status: 'Aktif', createdAt: new Date().toISOString() })
    await commit('Program sumbangan dibuat', data.title)
    toast('Program sumbangan dipublikasikan')
    return
  }

  if (id === 'cash-form') {
    db.cash.push({ id: uid('KAS'), type: data.type, category: data.category, description: data.description, amount: Number(data.amount), date: data.date })
    form.closest('dialog').close()
    await commit('Transaksi kas dicatat', `${data.type} · ${rupiah(data.amount)}`)
    return
  }

  if (id === 'cash-payment-form') {
    const bill = db.bills.find((x) => x.id === data.billId)
    if (!bill || bill.status === 'Lunas') return alert('Tagihan tidak tersedia atau sudah Lunas.')
    if (bill.paymentMethod === 'Tunai' && bill.cashStage === 'Uang Diterima') return alert('Uang tunai untuk tagihan ini sudah dicatat dan menunggu persetujuan.')
    if (Number(data.amount) !== Number(bill.amount)) return alert(`Pembayaran sebagian belum didukung. Nominal harus tepat ${rupiah(bill.amount)}.`)
    if (db.cash.some((item) => item.sourceBillId === bill.id)) return alert('Pembayaran tunai untuk tagihan ini sudah pernah masuk kas.')
    Object.assign(bill, { status: 'Menunggu Verifikasi', paymentMethod: 'Tunai', cashStage: 'Uang Diterima', cashReceivedAmount: Number(data.amount), cashReceivedBy: data.receivedBy, cashReceivedAt: `${data.receivedDate}T12:00:00`, cashNote: data.note, paidAt: data.receivedDate, submittedAt: bill.submittedAt || new Date().toISOString(), rejectionReason: '' })
    form.closest('dialog').close()
    await commit('Uang tunai dicatat', `${resident(bill.residentId)?.name} · ${rupiah(bill.amount)} · ${data.receivedBy}`)
    return
  }

  if (id === 'settings-form') {
    Object.assign(db.settings, data)
    await commit('Pengaturan diperbarui', 'Identitas RT dan keamanan')
    toast('Pengaturan berhasil disimpan')
    return
  }

  if (id === 'qris-settings') {
    const file = form.querySelector('[name="qris"]').files[0]
    if (file) {
      if (!['image/jpeg', 'image/png'].includes(file.type) || file.size > 1024 * 1024) return alert('QR harus berupa JPG/PNG maksimal 1 MB.')
      db.settings.qrisImageData = await fileData(file)
      db.settings.qrisFileName = file.name
    }
    db.settings.paymentMethod = data.paymentMethod
    await commit('QR pembayaran diperbarui', db.settings.qrisFileName || db.settings.paymentMethod)
    toast('QR pembayaran disimpan')
    return
  }

  if (id === 'guest-form') {
    db.guests.push({ id: uid('TAMU'), residentId: session.residentId, name: data.name, phone: data.phone, purpose: data.purpose, vehicle: data.vehicle, date: data.date, status: 'Tercatat' })
    await commit('Tamu dilaporkan', `${data.name} ke ${resident(session.residentId)?.name}`)
    page = 'resident-home'
    render()
    toast('Laporan tamu berhasil dikirim')
    return
  }

  if (id === 'reject-form') {
    const bill = db.bills.find((x) => x.id === data.billId)
    Object.assign(bill, { status: 'Ditolak', rejectionReason: data.reason, verifiedBy: 'Admin RT 04', verifiedAt: new Date().toISOString(), rejectedBy: 'Admin RT 04' })
    form.closest('dialog').close()
    await commit('Pembayaran ditolak', `${resident(bill.residentId)?.name} · ${data.reason}`)
    return
  }

  if (id === 'reject-donation-form') {
    const item = db.donations.find((x) => x.id === data.donationId)
    Object.assign(item, { status: 'Ditolak', rejectionReason: data.reason, verifiedBy: 'Bendahara RT 04', verifiedAt: new Date().toISOString() })
    form.closest('dialog').close()
    await commit('Bukti sumbangan ditolak', `${resident(item.residentId)?.name} · ${data.reason}`)
    return
  }

  if (id === 'donation-form') {
    const file = form.querySelector('[name="proof"]').files[0]
    if (!file || !['image/jpeg', 'image/png'].includes(file.type) || file.size > 1024 * 1024) return alert('Bukti harus berupa JPG/PNG maksimal 1 MB.')
    const campaign = db.donationCampaigns.find((x) => x.id === data.campaignId && x.status === 'Aktif')
    if (!campaign) return alert('Program sumbangan sudah tidak aktif.')
    const proofHash = await fileHash(file)
    if (db.bills.some((x) => x.proofHash === proofHash) || db.donations.some((x) => x.proofHash === proofHash)) return alert('Bukti pembayaran yang sama sudah pernah digunakan.')
    db.donations.push({ id: uid('DON'), campaignId: campaign.id, residentId: session.residentId, amount: Number(data.amount), note: data.note || '', status: 'Menunggu Verifikasi', proofName: file.name, proofData: await fileData(file), proofHash, submittedAt: new Date().toISOString(), rejectionReason: '', verifiedBy: '', verifiedAt: '' })
    form.closest('dialog').close()
    await commit('Sumbangan dikirim', `${resident(session.residentId)?.name} · ${rupiah(data.amount)}`)
    return
  }

  if (id === 'payment-form') {
    const file = form.querySelector('[name="proof"]').files[0]
    if (!file || !['image/jpeg', 'image/png'].includes(file.type) || file.size > 1024 * 1024) return alert('Bukti harus berupa JPG/PNG maksimal 1 MB.')
    const proofHash = await fileHash(file)
    if (db.bills.some((x) => x.id !== data.billId && x.proofHash === proofHash)) return alert('Bukti pembayaran yang sama sudah pernah digunakan. Gunakan bukti transaksi yang sesuai.')
    const proofData = await fileData(file)
    const bill = db.bills.find((x) => x.id === data.billId && x.residentId === session.residentId)
    if (!bill) return alert('Tagihan tidak ditemukan.')
    Object.assign(bill, { status: 'Menunggu Verifikasi', paymentMethod: 'QRIS', cashStage: '', cashReceivedAmount: 0, cashReceivedBy: '', cashReceivedAt: '', proofName: file.name, proofData, proofHash, paidAt: data.paidAt, submittedAt: new Date().toISOString(), rejectionReason: '', verifiedBy: '', verifiedAt: '' })
    form.closest('dialog').close()
    await commit('Bukti pembayaran QRIS dikirim', `${resident(bill.residentId)?.name} · ${rupiah(bill.amount)}`)
    return
  }
})

if (session?.role === 'resident') {
  await loadResidentAddress()
}
render()
