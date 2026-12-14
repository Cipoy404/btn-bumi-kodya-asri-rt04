import crypto from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import express from 'express'
import mongoose from 'mongoose'
import pilotResidents from './public/pilot-residents.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PUBLIC_DIR = path.join(__dirname, 'public')

const PORT = Number(process.env.PORT || 4173)
const HOST = process.env.HOST || '0.0.0.0'
const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/btn_rt04'

const uid = (prefix) => `${prefix}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`
const nowIso = () => new Date().toISOString()

/* ==================== MONGOOSE SCHEMAS ==================== */

const residentSchema = new mongoose.Schema(
  {
    id: { type: String, required: true, unique: true, index: true },
    number: { type: Number, required: true, index: true },
    name: { type: String, required: true },
    unit: { type: String, required: true },
    phone: { type: String, default: '' },
    whatsapp: { type: mongoose.Schema.Types.Mixed, default: () => ({}) },
    category: { type: String, required: true },
    tariff: { type: Number, required: true },
    status: { type: String, default: 'Aktif' },
    pin: { type: String, default: '1234' },
  },
  { timestamps: true }
)

const streetSchema = new mongoose.Schema(
  {
    id: { type: String, required: true, unique: true, index: true },
    name: { type: String, required: true },
    nameLower: { type: String, required: true, unique: true, index: true },
    description: { type: String, default: '' },
  },
  { timestamps: true }
)

// 1 rumah hanya boleh terhubung dengan 1 jalan (residentId unique)
// 1 jalan dapat memiliki banyak rumah (streetId indexed)
// Menggunakan ID rumah/warga yang sudah ada tanpa membuat duplikat
const houseStreetAssignmentSchema = new mongoose.Schema(
  {
    residentId: { type: String, required: true, unique: true, index: true },
    streetId: { type: String, required: true, index: true },
  },
  { timestamps: true }
)

const announcementSchema = new mongoose.Schema(
  {
    id: { type: String, required: true, unique: true, index: true },
    title: { type: String, required: true },
    content: { type: String, required: true },
    createdBy: { type: String, default: 'Admin RT 04' },
    createdAt: { type: String, default: nowIso },
  },
  { versionKey: false }
)

const auditLogSchema = new mongoose.Schema(
  {
    id: { type: String, required: true, unique: true },
    actorRole: { type: String, required: true },
    actorId: { type: String, required: true },
    action: { type: String, required: true },
    detail: { type: String, default: '' },
    at: { type: String, default: nowIso, index: true },
  },
  { versionKey: false }
)

const sessionSchema = new mongoose.Schema(
  {
    token: { type: String, required: true, unique: true, index: true },
    role: { type: String, required: true, enum: ['admin', 'resident'] },
    residentId: { type: String, default: null },
    createdAt: { type: Date, default: Date.now, expires: '7d' },
  },
  { versionKey: false }
)

const appKvSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true, index: true },
    value: { type: mongoose.Schema.Types.Mixed, required: true },
  },
  { timestamps: true, versionKey: false }
)

const Resident = mongoose.model('Resident', residentSchema)
const Street = mongoose.model('Street', streetSchema)
const HouseStreetAssignment = mongoose.model('HouseStreetAssignment', houseStreetAssignmentSchema)
const Announcement = mongoose.model('Announcement', announcementSchema)
const AuditLog = mongoose.model('AuditLog', auditLogSchema)
const Session = mongoose.model('Session', sessionSchema)
const AppKV = mongoose.model('AppKV', appKvSchema)

/* ==================== HELPERS & SEEDING ==================== */

async function getKv(key, fallback = null) {
  const doc = await AppKV.findOne({ key }).lean()
  return doc ? doc.value : fallback
}

async function setKv(key, value) {
  await AppKV.updateOne({ key }, { $set: { value } }, { upsert: true })
}

async function logAudit(actorRole, actorId, action, detail = '') {
  await AuditLog.create({ id: uid('LOG'), actorRole, actorId, action, detail, at: nowIso() })
}

function buildDefaultState() {
  const now = new Date()
  const month = now.getMonth() + 1
  const year = now.getFullYear()
  const dueDate = `${year}-${String(month).padStart(2, '0')}-28`

  const bills = pilotResidents.map((item, index) => {
    const paid = index === 1
    return {
      id: `INV-RT04-${String(index + 1).padStart(3, '0')}`,
      residentId: item.id,
      name: 'Iuran Lingkungan',
      month,
      year,
      amount: item.tariff,
      breakdown: [{ label: 'Kebersihan, keamanan, dan fasilitas lingkungan', amount: item.tariff }],
      status: paid ? 'Lunas' : 'Belum Dibayar',
      dueDate,
      description: `Tagihan iuran lingkungan untuk ${item.unit}.`,
      instructions: '1. Periksa rincian tagihan.\n2. Pilih QRIS atau tunai.\n3. Tunggu verifikasi pengurus.',
      paymentMethod: paid ? 'Tunai' : '',
      cashStage: paid ? 'Uang Diterima' : '',
      cashReceivedAmount: paid ? item.tariff : 0,
      cashReceivedBy: paid ? 'Bendahara RT 04' : '',
      cashReceivedAt: paid ? nowIso() : '',
      receiptNumber: paid ? 'KWT-RT04-001' : '',
      proofName: '',
      proofData: '',
      proofHash: '',
      paidAt: paid ? now.toISOString().slice(0, 10) : '',
      submittedAt: '',
      rejectionReason: '',
      verifiedBy: paid ? 'Admin RT 04' : '',
      verifiedAt: paid ? nowIso() : '',
    }
  })

  return {
    settings: {
      brandName: 'BTN Bumi Kodya Asri RT 04',
      rtName: 'BTN Bumi Kodya Asri RT 04',
      adminPin: '0404',
      defaultResidentPin: '1234',
      bankName: 'Bank BTN / Kas RT 04',
      bankNumber: 'Hubungi Bendahara RT 04',
      sourceNote: 'Data tersimpan permanen pada MongoDB.',
      qrisImageData: '',
      qrisFileName: '',
      paymentMethod: 'QRIS resmi Bendahara RT 04',
      defaultBillName: 'Iuran Lingkungan',
      defaultDescription: 'Iuran lingkungan BTN Bumi Kodya Asri RT 04.',
      paymentInstructions: '1. Periksa rincian tagihan.\n2. Pilih QRIS atau tunai.\n3. Tunggu verifikasi pengurus.',
      breakdownByTariff: {
        70000: 'Kebersihan, keamanan, dan fasilitas lingkungan|70000',
        80000: 'Kebersihan, keamanan, dan fasilitas lingkungan|80000',
        100000: 'Kebersihan, keamanan, dan fasilitas lingkungan|100000',
      },
    },
    bills,
    donations: [],
    donationCampaigns: [
      {
        id: 'DON-CAMP-001',
        title: 'Kegiatan Lingkungan RT 04',
        description: 'Program sumbangan sukarela untuk kegiatan sosial dan kebersihan lingkungan.',
        dueDate: '',
        target: 0,
        status: 'Aktif',
        createdAt: nowIso(),
      },
    ],
    cash: [
      {
        id: 'KAS-RT04-001',
        sourceBillId: bills[1].id,
        type: 'Pemasukan',
        category: 'Iuran Tunai',
        description: 'Iuran lingkungan tunai',
        amount: bills[1].amount,
        date: now.toISOString().slice(0, 10),
        receivedBy: 'Bendahara RT 04',
      },
    ],
    guests: [],
    notifications: [],
  }
}

async function seedIfEmpty() {
  const residentCount = await Resident.countDocuments()
  if (residentCount === 0) {
    const defaultWa = {
      number: '',
      pendingNumber: '',
      status: 'Belum Terdaftar',
      notificationsEnabled: false,
      registeredAt: '',
      verifiedAt: '',
      consentAt: '',
      history: [],
    }
    await Resident.insertMany(
      pilotResidents.map((r) => ({
        id: r.id,
        number: Number(r.number),
        name: r.name,
        unit: r.unit,
        phone: '',
        whatsapp: { ...defaultWa },
        category: r.category,
        tariff: Number(r.tariff),
        status: r.status || 'Aktif',
        pin: '1234',
      }))
    )
  }

  const kvCount = await AppKV.countDocuments()
  if (kvCount === 0) {
    const def = buildDefaultState()
    await Promise.all(Object.entries(def).map(([k, v]) => setKv(k, v)))
  }
}

async function fetchResidentsWithStreets(includePin = false) {
  const [residents, assignments, streets] = await Promise.all([
    Resident.find({}).sort({ number: 1, id: 1 }).lean(),
    HouseStreetAssignment.find({}).lean(),
    Street.find({}).lean(),
  ])
  const streetMap = new Map(streets.map((s) => [s.id, s.name]))
  const assignMap = new Map(assignments.map((a) => [a.residentId, a.streetId]))

  return residents.map((r) => {
    const streetId = assignMap.get(r.id) || null
    const item = {
      id: r.id,
      number: r.number,
      name: r.name,
      unit: r.unit,
      phone: r.phone || '',
      whatsapp: r.whatsapp || {},
      category: r.category,
      tariff: r.tariff,
      status: r.status,
      streetId,
      streetName: streetId ? streetMap.get(streetId) || '' : '',
    }
    if (includePin) item.pin = r.pin
    return item
  })
}

async function fetchStreetsSummary(searchQuery = '') {
  const [streets, assignments, residents] = await Promise.all([
    Street.find({}).sort({ nameLower: 1 }).lean(),
    HouseStreetAssignment.find({}).lean(),
    Resident.find({}).sort({ number: 1, id: 1 }).lean(),
  ])

  const resMap = new Map(residents.map((r) => [r.id, r]))
  const byStreet = new Map()
  for (const a of assignments) {
    if (!byStreet.has(a.streetId)) byStreet.set(a.streetId, [])
    const r = resMap.get(a.residentId)
    if (r) byStreet.get(a.streetId).push({ id: r.id, number: r.number, name: r.name, unit: r.unit })
  }

  let streetList = streets.map((s) => {
    const houses = (byStreet.get(s.id) || []).sort((a, b) => a.number - b.number)
    return {
      id: s.id,
      name: s.name,
      description: s.description || '',
      houseCount: houses.length,
      houses,
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
    }
  })

  const totalStreets = streetList.length
  const totalHouses = residents.length
  const assignedHouses = assignments.length
  const unassignedHouses = Math.max(0, totalHouses - assignedHouses)

  if (searchQuery) {
    const q = searchQuery.toLowerCase()
    streetList = streetList.filter((s) => s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q))
  }

  return {
    stats: { totalStreets, totalHouses, assignedHouses, unassignedHouses },
    streets: streetList,
  }
}

async function buildFullState(role = null) {
  const [settings, bills, donations, donationCampaigns, cash, guests, notifications, announcements, residents] = await Promise.all([
    getKv('settings', {}),
    getKv('bills', []),
    getKv('donations', []),
    getKv('donationCampaigns', []),
    getKv('cash', []),
    getKv('guests', []),
    getKv('notifications', []),
    Announcement.find({}).sort({ createdAt: -1 }).limit(30).lean(),
    fetchResidentsWithStreets(role === 'admin'),
  ])

  const safeSettings = { ...settings }
  if (role !== 'admin') {
    delete safeSettings.adminPin
    delete safeSettings.defaultResidentPin
  }

  const state = {
    version: 4,
    settings: safeSettings,
    residents,
    bills,
    donations,
    donationCampaigns,
    cash,
    guests,
    notifications,
    announcements,
    audit: role === 'admin' ? await AuditLog.find({}).sort({ at: -1 }).limit(100).lean() : [],
  }

  if (role === 'admin') {
    const summary = await fetchStreetsSummary()
    state.streets = summary.streets
    state.streetStats = summary.stats
  }
  return state
}

/* ==================== EXPRESS APP & RBAC ==================== */

const app = express()
app.use(express.json({ limit: '5mb' }))

async function getSession(req) {
  const auth = req.headers.authorization || ''
  if (!auth.toLowerCase().startsWith('bearer ')) return null
  const token = auth.slice(7).trim()
  if (!token) return null
  return Session.findOne({ token }).lean()
}

function requireAuth(role = null) {
  return async (req, res, next) => {
    try {
      const sess = await getSession(req)
      if (!sess) return res.status(401).json({ error: 'Silakan login terlebih dahulu.' })
      if (role && sess.role !== role) {
        return res.status(403).json({ error: 'Akses ditolak. Hanya Admin RT yang berwenang.' })
      }
      req.session = sess
      next()
    } catch (err) {
      res.status(500).json({ error: `Kesalahan autentikasi: ${err.message}` })
    }
  }
}

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, runtime: 'node.js', database: 'mongodb', readyState: mongoose.connection.readyState })
})

app.get('/api/whatsapp/status', (_req, res) => res.json({ providerConfigured: false }))

app.post('/api/auth/admin', async (req, res) => {
  try {
    const pin = String(req.body?.pin || '').trim()
    const settings = await getKv('settings', {})
    const expected = String(settings?.adminPin || '0404')
    if (!pin || pin !== expected) return res.status(401).json({ error: 'PIN Admin salah.' })
    const token = crypto.randomBytes(24).toString('base64url')
    await Session.create({ token, role: 'admin', residentId: null })
    await logAudit('admin', 'ADMIN', 'Login Admin', 'Admin RT 04 masuk ke aplikasi')
    res.json({ token, role: 'admin' })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

app.post('/api/auth/resident', async (req, res) => {
  try {
    const resId = String(req.body?.residentId || '').trim()
    const nameInput = String(req.body?.name || '').trim().toLowerCase().replace(/\s+/g, ' ')
    let row = null
    if (resId) row = await Resident.findOne({ id: resId }).lean()
    else if (nameInput) {
      const all = await Resident.find({}).lean()
      row = all.find((r) => r.name.trim().toLowerCase().replace(/\s+/g, ' ') === nameInput)
    }
    if (!row) return res.status(404).json({ error: 'Nama warga tidak ditemukan pada daftar.' })
    if (row.status !== 'Aktif') return res.status(403).json({ error: 'Akun warga sedang tidak aktif.' })
    const token = crypto.randomBytes(24).toString('base64url')
    await Session.create({ token, role: 'resident', residentId: row.id })
    res.json({ token, role: 'resident', residentId: row.id, name: row.name })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

app.post('/api/auth/logout', async (req, res) => {
  const sess = await getSession(req)
  if (sess) await Session.deleteOne({ token: sess.token })
  res.json({ ok: true })
})

app.get('/api/state', async (req, res) => {
  try {
    const sess = await getSession(req)
    res.json(await buildFullState(sess?.role || null))
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

app.put('/api/state', requireAuth(), async (req, res) => {
  try {
    const { role, residentId } = req.session
    const action = String(req.body?.action || 'Data diperbarui')
    const detail = String(req.body?.detail || '')
    const state = req.body?.state || {}

    if (role === 'admin') {
      if (state.settings && typeof state.settings === 'object') {
        const cur = await getKv('settings', {})
        await setKv('settings', { ...cur, ...state.settings })
      }
      for (const k of ['bills', 'donations', 'donationCampaigns', 'cash', 'guests', 'notifications']) {
        if (Array.isArray(state[k])) await setKv(k, state[k])
      }
      if (Array.isArray(state.residents)) {
        for (const r of state.residents) {
          if (!r?.id) continue
          await Resident.updateOne(
            { id: r.id },
            {
              $set: {
                number: Number(r.number || 0),
                name: r.name,
                unit: r.unit,
                phone: r.phone || '',
                whatsapp: r.whatsapp || {},
                category: r.category,
                tariff: Number(r.tariff || 0),
                status: r.status || 'Aktif',
              },
            },
            { upsert: true }
          )
        }
      }
      await logAudit('admin', 'ADMIN', action, detail)
    } else {
      if (Array.isArray(state.bills)) {
        const existingBills = await getKv('bills', [])
        const mine = new Map(state.bills.filter((b) => b.residentId === residentId).map((b) => [b.id, b]))
        const merged = existingBills.map((b) => (b.residentId === residentId && mine.has(b.id) ? mine.get(b.id) : b))
        await setKv('bills', merged)
      }
      if (Array.isArray(state.donations)) {
        const existing = await getKv('donations', [])
        const ids = new Set(existing.map((d) => d.id))
        for (const d of state.donations) {
          if (d.residentId === residentId && !ids.has(d.id)) existing.push(d)
        }
        await setKv('donations', existing)
      }
      if (Array.isArray(state.guests)) {
        const existing = await getKv('guests', [])
        const ids = new Set(existing.map((g) => g.id))
        for (const g of state.guests) {
          if (g.residentId === residentId && !ids.has(g.id)) existing.push(g)
        }
        await setKv('guests', existing)
      }
      await logAudit('resident', residentId, action, detail)
    }
    res.json(await buildFullState(role))
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

/* ---- Resident Read-Only Address Endpoint ---- */
app.get('/api/resident/address', requireAuth(), async (req, res) => {
  try {
    const targetId = req.session.role === 'admin' ? String(req.query.residentId || '') : req.session.residentId
    if (!targetId) return res.status(400).json({ error: 'ID warga tidak ditemukan.' })
    const r = await Resident.findOne({ id: targetId }).lean()
    if (!r) return res.status(404).json({ error: 'Data rumah warga tidak ditemukan.' })
    const assign = await HouseStreetAssignment.findOne({ residentId: r.id }).lean()
    const st = assign ? await Street.findOne({ id: assign.streetId }).lean() : null
    res.json({
      residentId: r.id,
      houseNumber: String(r.number).padStart(2, '0'),
      number: r.number,
      name: r.name,
      unit: r.unit,
      streetId: st?.id || null,
      streetName: st?.name || 'Belum Ditentukan',
      assigned: Boolean(st),
    })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

/* ---- Admin-Only Street Management Endpoints ---- */
app.get('/api/admin/streets', requireAuth('admin'), async (req, res) => {
  try {
    res.json(await fetchStreetsSummary(String(req.query.q || '').trim()))
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

app.post('/api/admin/streets', requireAuth('admin'), async (req, res) => {
  try {
    const name = String(req.body?.name || '').trim().replace(/\s+/g, ' ')
    const description = String(req.body?.description || '').trim()
    if (name.length < 2) return res.status(400).json({ error: 'Nama jalan minimal 2 karakter.' })
    const dup = await Street.findOne({ nameLower: name.toLowerCase() }).lean()
    if (dup) return res.status(409).json({ error: `Nama jalan '${name}' sudah terdaftar.` })
    const st = await Street.create({ id: uid('JLN'), name, nameLower: name.toLowerCase(), description })
    await logAudit('admin', 'ADMIN', 'Jalan ditambahkan', `${name} (${st.id})`)
    res.status(201).json({
      street: { id: st.id, name: st.name, description: st.description, houseCount: 0, houses: [], createdAt: st.createdAt, updatedAt: st.updatedAt },
    })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

app.put('/api/admin/streets/:id', requireAuth('admin'), async (req, res) => {
  try {
    const st = await Street.findOne({ id: req.params.id })
    if (!st) return res.status(404).json({ error: 'Data jalan tidak ditemukan.' })
    const name = String(req.body?.name || '').trim().replace(/\s+/g, ' ')
    const description = String(req.body?.description ?? st.description ?? '').trim()
    if (name.length < 2) return res.status(400).json({ error: 'Nama jalan minimal 2 karakter.' })
    const dup = await Street.findOne({ nameLower: name.toLowerCase(), id: { $ne: st.id } }).lean()
    if (dup) return res.status(409).json({ error: `Nama jalan '${name}' sudah digunakan.` })
    const oldName = st.name
    st.name = name
    st.nameLower = name.toLowerCase()
    st.description = description
    await st.save()
    await logAudit('admin', 'ADMIN', 'Nama jalan diubah', `${oldName} -> ${name}`)
    res.json({ ok: true, id: st.id, name: st.name, description: st.description })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

app.delete('/api/admin/streets/:id', requireAuth('admin'), async (req, res) => {
  try {
    const st = await Street.findOne({ id: req.params.id }).lean()
    if (!st) return res.status(404).json({ error: 'Data jalan tidak ditemukan.' })
    const linkedCount = await HouseStreetAssignment.countDocuments({ streetId: st.id })
    const force = String(req.query.force || 'false').toLowerCase() === 'true'
    if (linkedCount > 0 && !force) {
      return res.status(409).json({
        error: `Jalan '${st.name}' masih memiliki ${linkedCount} rumah terhubung. Konfirmasi untuk melepas relasi rumah terlebih dahulu sebelum menghapus jalan.`,
        requiresConfirmation: true,
        linkedCount,
      })
    }
    if (linkedCount > 0) await HouseStreetAssignment.deleteMany({ streetId: st.id })
    await Street.deleteOne({ id: st.id })
    await logAudit('admin', 'ADMIN', 'Jalan dihapus', `${st.name} (${linkedCount} rumah dilepas ke Belum Ditentukan)`)
    res.json({ ok: true, deletedStreet: st.name, unassignedHouses: linkedCount })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

app.get('/api/admin/streets/:id/houses', requireAuth('admin'), async (req, res) => {
  try {
    const st = await Street.findOne({ id: req.params.id }).lean()
    if (!st) return res.status(404).json({ error: 'Data jalan tidak ditemukan.' })
    const [residents, assignments, streets] = await Promise.all([
      Resident.find({}).sort({ number: 1, id: 1 }).lean(),
      HouseStreetAssignment.find({}).lean(),
      Street.find({}).lean(),
    ])
    const streetMap = new Map(streets.map((s) => [s.id, s.name]))
    const assignMap = new Map(assignments.map((a) => [a.residentId, a.streetId]))
    const houses = residents.map((r) => {
      const sid = assignMap.get(r.id) || null
      return {
        id: r.id,
        number: r.number,
        houseNumber: String(r.number).padStart(2, '0'),
        name: r.name,
        unit: r.unit,
        status: r.status,
        streetId: sid,
        streetName: sid ? streetMap.get(sid) || '' : '',
        inThisStreet: sid === st.id,
        assignmentStatus: sid ? 'Sudah Memiliki Jalan' : 'Belum Ditentukan',
      }
    })
    res.json({ street: { id: st.id, name: st.name, description: st.description || '' }, houses })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

app.put('/api/admin/streets/:id/houses', requireAuth('admin'), async (req, res) => {
  try {
    const st = await Street.findOne({ id: req.params.id }).lean()
    if (!st) return res.status(404).json({ error: 'Data jalan tidak ditemukan.' })
    if (!Array.isArray(req.body?.residentIds)) {
      return res.status(400).json({ error: 'Daftar nomor rumah (residentIds) harus berupa array.' })
    }
    const selectedIds = [...new Set(req.body.residentIds.map((x) => String(x).trim()).filter(Boolean))]
    if (selectedIds.length) {
      const found = await Resident.find({ id: { $in: selectedIds } }, { id: 1 }).lean()
      const foundSet = new Set(found.map((r) => r.id))
      const missing = selectedIds.filter((id) => !foundSet.has(id))
      if (missing.length) return res.status(400).json({ error: `ID rumah tidak ditemukan: ${missing.slice(0, 5).join(', ')}` })
    }

    const current = await HouseStreetAssignment.find({ streetId: st.id }).lean()
    const currentSet = new Set(current.map((a) => a.residentId))
    const selectedSet = new Set(selectedIds)

    const toRemove = [...currentSet].filter((id) => !selectedSet.has(id))
    if (toRemove.length) {
      await HouseStreetAssignment.deleteMany({ streetId: st.id, residentId: { $in: toRemove } })
    }

    let addedCount = 0
    let movedCount = 0
    for (const rid of selectedIds) {
      const prev = await HouseStreetAssignment.findOne({ residentId: rid }).lean()
      if (!prev) {
        await HouseStreetAssignment.create({ residentId: rid, streetId: st.id })
        addedCount += 1
      } else if (prev.streetId !== st.id) {
        await HouseStreetAssignment.updateOne({ residentId: rid }, { $set: { streetId: st.id } })
        movedCount += 1
      }
    }

    await logAudit(
      'admin',
      'ADMIN',
      'Pengaturan rumah jalan disimpan',
      `${st.name}: ${selectedIds.length} rumah (+${addedCount} baru, ${movedCount} dipindah, -${toRemove.length} dilepas)`
    )
    res.json({
      ok: true,
      streetId: st.id,
      streetName: st.name,
      assignedCount: selectedIds.length,
      addedCount,
      movedCount,
      removedCount: toRemove.length,
    })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

app.delete('/api/admin/houses/:residentId/street', requireAuth('admin'), async (req, res) => {
  try {
    const r = await Resident.findOne({ id: req.params.residentId }).lean()
    if (!r) return res.status(404).json({ error: 'Data rumah tidak ditemukan.' })
    await HouseStreetAssignment.deleteOne({ residentId: r.id })
    await logAudit('admin', 'ADMIN', 'Relasi jalan rumah dilepas', `No. ${r.number} (${r.name}) -> Belum Ditentukan`)
    res.json({ ok: true })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

/* ---- Announcements & Audit ---- */
app.get('/api/announcements', async (_req, res) => {
  res.json({ announcements: await Announcement.find({}).sort({ createdAt: -1 }).limit(30).lean() })
})

app.post('/api/admin/announcements', requireAuth('admin'), async (req, res) => {
  try {
    const title = String(req.body?.title || '').trim()
    const content = String(req.body?.content || '').trim()
    if (title.length < 3 || content.length < 5) {
      return res.status(400).json({ error: 'Judul (min. 3 karakter) dan isi pengumuman (min. 5 karakter) wajib diisi.' })
    }
    const doc = await Announcement.create({ id: uid('PNG'), title, content, createdBy: 'Admin RT 04', createdAt: nowIso() })
    await logAudit('admin', 'ADMIN', 'Pengumuman diterbitkan', title)
    res.status(201).json(doc)
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

app.delete('/api/admin/announcements/:id', requireAuth('admin'), async (req, res) => {
  try {
    const doc = await Announcement.findOneAndDelete({ id: req.params.id }).lean()
    if (!doc) return res.status(404).json({ error: 'Pengumuman tidak ditemukan.' })
    await logAudit('admin', 'ADMIN', 'Pengumuman dihapus', doc.title)
    res.json({ ok: true })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

app.get('/api/admin/audit', requireAuth('admin'), async (_req, res) => {
  res.json({ audit: await AuditLog.find({}).sort({ at: -1 }).limit(100).lean() })
})

/* ---- Static Frontend ---- */
app.use(express.static(PUBLIC_DIR))

async function start() {
  await mongoose.connect(MONGODB_URI)
  await seedIfEmpty()
  app.listen(PORT, HOST, () => {
    console.log(`BTN Bumi Kodya Asri RT 04 (Node.js + MongoDB) running at http://${HOST}:${PORT}`)
  })
}

start().catch((err) => {
  console.error('Gagal menjalankan server:', err.message)
  process.exit(1)
})
