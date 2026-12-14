import pilotResidents from './pilot-residents.js'

const STORAGE_KEY = 'btn_rt04_public_demo_v2'
const uid = (prefix) => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`

const residents = pilotResidents.map((item) => ({
  id: item.id,
  number: item.number,
  name: item.name,
  unit: item.unit,
  phone: '',
  whatsapp: { number: '', pendingNumber: '', status: 'Belum Terdaftar', notificationsEnabled: false, registeredAt: '', verifiedAt: '', consentAt: '', history: [] },
  category: item.category,
  tariff: item.tariff,
  status: item.status,
  pin: '1234',
  streetId: null,
  streetName: '',
}))

const period = new Date()
const month = period.getMonth() + 1
const year = period.getFullYear()
const dueDate = `${year}-${String(month).padStart(2, '0')}-28`
const bills = residents.map((item, index) => ({
  id: `INV-RT04-${String(index + 1).padStart(3, '0')}`,
  residentId: item.id,
  name: 'Iuran Lingkungan',
  month,
  year,
  amount: item.tariff,
  breakdown: [{ label: 'Kebersihan, keamanan, dan fasilitas lingkungan', amount: item.tariff }],
  status: index === 1 ? 'Lunas' : 'Belum Dibayar',
  dueDate,
  description: `Tagihan iuran lingkungan untuk ${item.unit}.`,
  instructions: '1. Periksa rincian tagihan.\n2. Pilih QRIS atau tunai.\n3. Tunggu verifikasi pengurus.',
  paymentMethod: index === 1 ? 'Tunai' : '',
  cashStage: index === 1 ? 'Uang Diterima' : '',
  cashReceivedAmount: index === 1 ? item.tariff : 0,
  cashReceivedBy: index === 1 ? 'Bendahara RT 04' : '',
  cashReceivedAt: index === 1 ? new Date().toISOString() : '',
  receiptNumber: index === 1 ? 'KWT-RT04-001' : '',
  proofName: '', proofData: '', proofHash: '', paidAt: index === 1 ? new Date().toISOString().slice(0, 10) : '',
  submittedAt: '', rejectionReason: '', verifiedBy: index === 1 ? 'Admin RT 04' : '', verifiedAt: index === 1 ? new Date().toISOString() : '',
}))

const seed = {
  version: 4,
  settings: {
    brandName: 'BTN Bumi Kodya Asri RT 04', rtName: 'BTN Bumi Kodya Asri RT 04', adminPin: '0404', defaultResidentPin: '1234',
    bankName: 'Bank BTN / Kas RT 04', bankNumber: 'Hubungi Bendahara RT 04', sourceNote: 'Data tersimpan pada database SQLite lokal.',
    qrisImageData: '', qrisFileName: '', paymentMethod: 'QRIS resmi Bendahara RT 04',
    defaultBillName: 'Iuran Lingkungan', defaultDescription: 'Iuran lingkungan BTN Bumi Kodya Asri RT 04.',
    paymentInstructions: '1. Periksa rincian tagihan.\n2. Pilih QRIS atau tunai.\n3. Tunggu verifikasi pengurus.',
    breakdownByTariff: { 70000: 'Kebersihan, keamanan, dan fasilitas lingkungan|70000', 80000: 'Kebersihan, keamanan, dan fasilitas lingkungan|80000', 100000: 'Kebersihan, keamanan, dan fasilitas lingkungan|100000' },
  },
  residents,
  bills,
  donations: [],
  donationCampaigns: [{ id: 'DON-CAMP-001', title: 'Kegiatan Lingkungan RT 04', description: 'Program sumbangan sukarela untuk kegiatan sosial dan kebersihan lingkungan.', dueDate: '', target: 0, status: 'Aktif', createdAt: new Date().toISOString() }],
  cash: [{ id: 'KAS-RT04-001', sourceBillId: bills[1].id, type: 'Pemasukan', category: 'Iuran Tunai', description: 'Iuran lingkungan tunai', amount: bills[1].amount, date: new Date().toISOString().slice(0, 10), receivedBy: 'Bendahara RT 04' }],
  guests: [],
  audit: [],
  notifications: [],
  announcements: [],
  streets: [],
  streetStats: { totalStreets: 0, totalHouses: residents.length, assignedHouses: 0, unassignedHouses: residents.length },
}

const clone = (value) => JSON.parse(JSON.stringify(value))

export function loadState() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null')
    return saved && Array.isArray(saved.residents) ? saved : clone(seed)
  } catch { return clone(seed) }
}

export async function hydrateState(token = '') {
  try {
    const headers = token ? { Authorization: `Bearer ${token}` } : {}
    const res = await fetch('/api/state', { headers })
    if (res.ok) return await res.json()
  } catch { /* fallback below */ }
  return loadState()
}

export async function syncState(state, token = '', action = 'Data diperbarui', detail = '') {
  if (!token) {
    saveState(state)
    return state
  }
  const res = await fetch('/api/state', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ state, action, detail }),
  })
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: 'Gagal menyimpan ke server' }))
    throw new Error(err.error || 'Gagal menyimpan ke server')
  }
  return await res.json()
}

export function saveState(state) { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)) }
export function resetState() { const next = clone(seed); saveState(next); return next }
export function addAudit(state, action, detail) {
  state.audit = state.audit || []
  state.audit.unshift({ id: uid('LOG'), action, detail, at: new Date().toISOString() })
  state.audit = state.audit.slice(0, 100)
}

export { uid, STORAGE_KEY }
