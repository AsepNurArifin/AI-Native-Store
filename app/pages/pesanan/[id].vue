<script setup lang="ts">
import { RefreshCw, QrCode, ImagePlus, Link2, CheckCircle2 } from '@lucide/vue'
import type { CommerceOrder, CommerceProof, CommerceOffer } from '#shared/commerce'
import { commerceStage, fulfillmentStatusLabels } from '#shared/commerce'
import { NormalizedApiError, toApiError } from '~/composables/useApi'
import { formatIDR, formatWIB } from '~/utils/format'
import { specLabels, specValue } from '~/utils/product'

definePageMeta({ layout: 'checkout', key: route => String(route.params.id) })
useSeoMeta({ title: 'Rincian pesanan — Shaf Store', description: 'Periksa penawaran, pembayaran, penerimaan, dan penanganan masalah pesanan.', robots: 'noindex, nofollow, noarchive' })
useHead({ meta: [{ name: 'referrer', content: 'no-referrer' }] })
const route = useRoute()
const config = useRuntimeConfig()
const id = String(route.params.id)
let pendingFragment = import.meta.client ? window.location.hash : ''
if (pendingFragment) window.history.replaceState(window.history.state, '', `${window.location.pathname}${window.location.search}`)
const access = useBuyerAccess()
const order = ref<CommerceOrder | null>(null)
const initialized = ref(false)
const initialError = ref('')
const busy = ref('')
const actionError = ref('')
const actionSuccess = ref('')
const agreed = ref(false)
const offerSeen = ref<number | null>(null)
const allReceived = ref(false)
const cancelReason = ref('')
const cancelConfirmed = ref(false)
const issueKind = ref('OTHER')
const issueMessage = ref('')
const issueKinds: Record<string, string> = { CANCELLATION: 'Permintaan pembatalan', PAYMENT: 'Kendala / pembayaran terlambat', NOT_RECEIVED: 'Barang belum diterima', WRONG_DAMAGED: 'Barang salah / rusak', OTHER: 'Kendala lainnya' }
const refundLabels = { NONE: 'Tidak ada kewajiban refund tercatat', REQUIRED: 'Menunggu pengembalian dana manual', COMPLETED: 'Pengembalian dana dicatat selesai', RECONCILE: 'Riwayat dana perlu rekonsiliasi' }
const returnLabels = { NONE: 'Belum ada retur', APPROVED: 'Retur disetujui, menunggu barang kembali', RECEIVED: 'Barang kembali diterima toko', INSPECTED: 'Barang kembali telah diperiksa', COMPLETED: 'Retur seluruh pesanan dituntaskan' }
const returnDetailLabels: Record<string, string> = { reason: 'Alasan retur', approved_at: 'Disetujui pada', received_at: 'Diterima toko pada', received_note: 'Catatan penerimaan toko', inspected_at: 'Diperiksa pada', inspection_note: 'Catatan pemeriksaan', completed_at: 'Dituntaskan pada', completed_note: 'Catatan penyelesaian' }
function snapshotSpecs(snapshot: Record<string, unknown>) {
  const value = snapshot.specification
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.entries(value as Record<string, unknown>).filter(([, entry]) => entry !== null && entry !== undefined) : []
}
function eventOffer(detail: Record<string, unknown>): CommerceOffer | null {
  const value = detail.offer
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const offer = value as CommerceOffer
  return Number.isInteger(offer.version) && Number.isFinite(offer.shipping_fee) && typeof offer.fulfillment_window === 'string' ? offer : null
}
function returnDispositions(detail: Record<string, unknown>) {
  if (!Array.isArray(detail.dispositions)) return []
  return detail.dispositions.flatMap(raw => {
    if (!raw || typeof raw !== 'object' || typeof raw.product_id !== 'string' || typeof raw.restock !== 'boolean') return []
    return [{ product_id: raw.product_id as string, restock: raw.restock as boolean, note: typeof raw.note === 'string' ? raw.note : '' }]
  })
}
const shipment = computed(() => {
  const events = order.value?.events || []
  const event = [...events].reverse().find(event => event.type === 'ORDER_SHIPPED')
  if (!event) return null
  return { courier: typeof event.detail.courier === 'string' ? event.detail.courier : '', reference: typeof event.detail.reference === 'string' ? event.detail.reference : '', created_at: event.created_at }
})
const offerHistory = computed(() => order.value?.events.flatMap(event => {
  const offer = event.type === 'ORDER_OFFERED' ? eventOffer(event.detail) : null
  return offer ? [{ offer, created_at: event.created_at }] : []
}) || [])
const full = computed(() => order.value?.access === 'BUYER' && access.authenticated.value)
const enabled = computed(() => initialized.value && !busy.value)
let alive = true
let mutationVersion = 0
const mutationDefiniteFailure = ref(false)
const polling = usePrivatePolling(async () => {
  const startedVersion = mutationVersion
  const startedEmail = access.email.value
  try {
    const fresh = await access.request<CommerceOrder>(`/buyer/orders/${encodeURIComponent(id)}`)
    if (!alive || busy.value || startedVersion !== mutationVersion || startedEmail !== access.email.value) return
    if (order.value && order.value.offer_version !== fresh.offer_version) { agreed.value = false; offerSeen.value = null }
    order.value = fresh
    if (fresh.access !== 'BUYER') clearPrivateData()
    if (fresh.access === 'BUYER' && proofUncertain.value && !fresh.actions.includes('payment-proof')) clearProof()
  }
  catch (error) {
    if (alive && startedVersion === mutationVersion && error instanceof NormalizedApiError && [401, 403, 404].includes(error.status)) { order.value = null; clearPrivateData(); await access.loadSession() }
    throw error
  }
}, enabled)
const stage = computed(() => {
  const current = order.value
  if (!current) return 'Rincian pesanan'
  if (current.fulfillment_status === 'RECEIVED' && current.issues.some(issue => issue.status === 'OPEN')) return 'Barang diterima, masalah belum selesai'
  return commerceStage(current)
})
const can = (action: string) => full.value && !!order.value?.actions.includes(action)
const proofFile = shallowRef<File | null>(null)
const proofInput = ref<HTMLInputElement | null>(null)
const proofPreview = ref('')
const proofError = ref('')
const proofKey = ref('')
const proofUncertain = ref(false)
const privatePreview = ref('')
const previewProof = ref<CommerceProof | null>(null)
const previewLoading = ref('')
const previewError = ref('')
const privateUrl = ref('')
const linkExpires = ref('')
const qrisLoaded = ref(false)
const qrisFailed = ref(false)
const { settings, status: settingsStatus, error: settingsError, refresh: refreshSettings } = useStoreSettings()
const paymentOpen = computed(() => full.value && order.value?.status === 'ACCEPTED' && order.value.payment_method === 'QRIS' && order.value.payment_status === 'UNPAID' && order.value.proofs.length === 0 && !order.value.money_review_required && can('payment-proof'))
const isLateProof = computed(() => order.value?.status === 'CANCELLED')
watch(paymentOpen, value => { if (value && settingsStatus.value !== 'success') void refreshSettings() })
watch(agreed, value => { offerSeen.value = value ? (order.value?.offer_version ?? null) : null })
function deadlineExpired(value: string | null) { return !!value && Date.parse(value) <= Date.now() }
function clearProof() {
  if (proofPreview.value) URL.revokeObjectURL(proofPreview.value)
  proofPreview.value = ''
  proofFile.value = null
  proofError.value = ''
  proofKey.value = ''
  proofUncertain.value = false
  if (proofInput.value) proofInput.value.value = ''
}
function closePreview() {
  if (privatePreview.value) URL.revokeObjectURL(privatePreview.value)
  privatePreview.value = ''
  previewProof.value = null
}
function clearPrivateData() { closePreview(); clearProof(); privateUrl.value = ''; linkExpires.value = ''; agreed.value = false; allReceived.value = false; cancelReason.value = ''; issueMessage.value = '' }
async function initialize() {
  initialError.value = ''
  try {
    if (pendingFragment) {
      const token = new URLSearchParams(pendingFragment.slice(1)).get('token')
      if (!token) throw new Error('Format tautan privat tidak valid. Minta tautan baru atau verifikasi email pemilik pesanan.')
      const exchanged = await access.exchangeLink(token)
      if (exchanged.order_id !== id) throw new Error('Tautan privat bukan untuk pesanan ini.')
      pendingFragment = ''
    }
    await access.loadSession()
    initialized.value = true
    await polling.refresh()
  }
  catch (error) { initialError.value = error instanceof Error ? error.message : 'Akses pesanan belum dapat dibuka.'; initialized.value = true }
}
async function focusResult() { await nextTick(); document.getElementById(actionError.value ? 'buyer-action-error' : 'buyer-action-success')?.focus() }
async function mutate(action: string, body: unknown, success: string) {
  if (busy.value || !can(action)) return false
  actionError.value = ''; actionSuccess.value = ''; busy.value = action
  mutationVersion++
  mutationDefiniteFailure.value = false
  try {
    const fresh = await access.request<CommerceOrder>(`/buyer/orders/${encodeURIComponent(id)}/${action}`, { method: 'POST', body })
    if (!alive) return true
    order.value = fresh
    actionSuccess.value = success
    if (action === 'receive' && fresh.issues.some(issue => issue.status === 'OPEN')) actionSuccess.value = 'Penerimaan seluruh barang tercatat; masalah tetap terbuka dan pesanan belum diselesaikan.'
    if (action === 'accept') { agreed.value = false; offerSeen.value = null }
    return true
  }
  catch (error) {
    actionError.value = error instanceof Error ? error.message : 'Tindakan belum berhasil. Coba lagi.'
    if (error instanceof NormalizedApiError && error.status >= 400 && error.status < 500) {
      mutationDefiniteFailure.value = true
      if (action === 'accept') { agreed.value = false; offerSeen.value = null }
    }
    else actionError.value += ' Hasil belum diketahui. Perbarui status atau ulangi tindakan yang sama; jangan mengirim pembayaran lagi.'
    return false
  }
  finally { busy.value = ''; await focusResult() }
}
async function acceptOffer() {
  if (!agreed.value || offerSeen.value === null) { actionError.value = 'Centang persetujuan rincian penawaran yang sedang ditampilkan.'; await focusResult(); return }
  const version = offerSeen.value
  if (!await mutate('accept', { offer_version: version }, 'Penawaran disetujui. Tagihan dan rincian deal terkunci.')) await polling.refresh()
}
async function receive() {
  if (!allReceived.value) { actionError.value = 'Konfirmasi bahwa seluruh produk sudah diterima. Jika ada yang kurang atau bermasalah, buka kasus dahulu.'; await focusResult(); return }
  if (await mutate('receive', { all_received: true }, 'Konfirmasi penerimaan seluruh produk tercatat.')) allReceived.value = false
}
async function cancel() {
  if (!cancelReason.value.trim() || !cancelConfirmed.value) { actionError.value = 'Tulis alasan dan centang konfirmasi pembatalan.'; await focusResult(); return }
  if (await mutate('cancel', { reason: cancelReason.value.trim() }, 'Pesanan dibatalkan. Periksa riwayat dan kewajiban dana di bawah.')) { cancelReason.value = ''; cancelConfirmed.value = false }
}
async function createIssue() {
  if (!issueMessage.value.trim() || issueMessage.value.trim().length > 2000) { actionError.value = 'Tuliskan kendala dengan jelas, maksimal 2.000 karakter.'; await focusResult(); document.getElementById('buyer-issue-message')?.focus(); return }
  if (await mutate('issues', { kind: issueKind.value, message: issueMessage.value.trim() }, 'Kasus tercatat. Tanggapan dan hasil penyelesaian toko akan terlihat di halaman ini.')) issueMessage.value = ''
}
function selectProof(event: Event) {
  if (proofUncertain.value) return
  const file = (event.target as HTMLInputElement).files?.[0]
  clearProof()
  if (!file) return
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) { proofError.value = 'Gunakan JPG, PNG, atau WebP.'; return }
  if (file.size > 2 * 1024 * 1024) { proofError.value = 'Ukuran bukti maksimal 2 MiB.'; return }
  proofFile.value = file
  proofPreview.value = URL.createObjectURL(file)
}
async function uploadProof() {
  if (busy.value || !can('payment-proof')) return
  if (!proofFile.value) { proofError.value = 'Pilih gambar bukti pembayaran yang sudah dilakukan.'; await nextTick(); proofInput.value?.focus(); return }
  if (!proofKey.value) {
    busy.value = 'proof-validation'
    try {
      const hash = await globalThis.crypto.subtle.digest('SHA-256', await proofFile.value.arrayBuffer())
      const digest = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
      let key: string = globalThis.crypto.randomUUID()
      try { key = sessionStorage.getItem(`proof_idem_${id}_${digest}`) || key; sessionStorage.setItem(`proof_idem_${id}_${digest}`, key) } catch { /* In-memory key keeps a same-tab retry safe. */ }
      proofKey.value = key
    }
    catch { proofError.value = 'Gunakan browser terbaru melalui HTTPS.'; return }
    finally { busy.value = '' }
  }
  const body = new FormData()
  body.append('input', JSON.stringify({ idempotency_key: proofKey.value }))
  body.append('proof', proofFile.value)
  proofUncertain.value = true
  if (await mutate('payment-proof', body, isLateProof.value ? 'Bukti pembayaran terlambat tercatat untuk pemeriksaan dana. Pesanan tidak dibuka kembali.' : 'Bukti tersimpan privat dan menunggu pemeriksaan dana toko.')) clearProof()
  else {
    if (mutationDefiniteFailure.value) proofUncertain.value = false
    await polling.refresh()
    if (order.value?.payment_status === 'PAID') clearProof()
  }
}
async function preview(proof: CommerceProof) {
  if (!full.value || previewLoading.value) return
  closePreview(); previewLoading.value = proof.id; previewError.value = ''
  try {
    const configured = String(config.public.apiBase || '/api/v1')
    const base = configured.startsWith('/') && !configured.startsWith('//') ? configured.replace(/\/$/, '') : '/api/v1'
    const image = await $fetch<Blob>(`${base}/buyer/orders/${encodeURIComponent(id)}/payment-proof`, { credentials: 'same-origin', cache: 'no-store', query: { proof_id: proof.id }, responseType: 'blob', retry: 0 })
    if (!alive || !full.value) return
    privatePreview.value = URL.createObjectURL(image)
    previewProof.value = proof
    await nextTick(); document.getElementById('buyer-private-preview')?.focus()
  }
  catch (error) { previewError.value = toApiError(error).message }
  finally { previewLoading.value = '' }
}
async function makeLink() {
  if (busy.value || !can('private-link')) return
  actionError.value = ''; actionSuccess.value = ''; busy.value = 'private-link'
  try {
    const link = await access.request<{ url: string, expires_at: string }>(`/buyer/orders/${encodeURIComponent(id)}/private-link`, { method: 'POST', body: {} })
    privateUrl.value = link.url; linkExpires.value = link.expires_at
    actionSuccess.value = 'Tautan baca baru diterbitkan. Semua tautan dan grant lama dicabut.'
  }
  catch (error) { actionError.value = error instanceof Error ? error.message : 'Gagal menerbitkan tautan.' }
  finally { busy.value = ''; await focusResult() }
}
async function copyLink() {
  try { await navigator.clipboard.writeText(privateUrl.value); actionSuccess.value = 'Tautan privat disalin. Bagikan hanya kepada orang yang dipercaya.'; actionError.value = '' }
  catch { actionError.value = 'Tidak bisa menyalin. Pilih dan salin tautan secara manual.' }
  await focusResult()
}
async function verified() { mutationVersion++; clearPrivateData(); initialError.value = ''; await polling.refresh() }
async function logout() {
  if (busy.value) return
  busy.value = 'logout'; actionError.value = ''; actionSuccess.value = ''
  mutationVersion++
  try { await access.logout(); order.value = null; clearPrivateData(); actionSuccess.value = 'Sesi pembeli telah keluar. Verifikasi email lagi untuk membuka rincian penuh.' }
  catch (error) { actionError.value = error instanceof Error ? error.message : 'Gagal keluar.' }
  finally { busy.value = ''; await focusResult() }
}
watch(access.authenticated, value => { if (!value) { order.value = null; clearPrivateData() } })
onMounted(() => { void initialize() })
onBeforeUnmount(() => { alive = false; clearPrivateData() })
</script>

<template>
  <div class="store-private min-w-0 break-words">
    <header><p class="store-eyebrow">Pesanan permanen</p><h1 class="store-title">{{ stage }}</h1><p class="store-muted break-all">#{{ id }}</p><div class="store-actions"><Button to="/pesanan" variant="outline">Pesanan saya</Button><Button variant="outline" :loading="polling.loading.value" :disabled="!!busy" @click="polling.refresh"><RefreshCw aria-hidden="true" class="size-4" /> Perbarui</Button><Button v-if="access.authenticated.value" variant="outline" :loading="busy === 'logout'" :disabled="!!busy" @click="logout">Keluar / pulihkan email lain</Button></div><p class="store-muted mt-3">Diperbarui {{ polling.updatedAt.value ? formatWIB(polling.updatedAt.value) : '—' }}. Halaman terlihat diperbarui tiap 20 detik dan saat kembali fokus. Bukan tracking GPS kurir.</p></header>
    <p v-if="initialError" class="store-error" role="alert">{{ initialError }} <button class="store-link" type="button" @click="initialize">Coba akses lagi</button></p>
    <p v-if="polling.error.value" class="store-error" role="alert">{{ polling.error.value }} <button class="store-link" type="button" @click="polling.refresh">Coba perbarui</button></p>
    <p v-if="actionError" id="buyer-action-error" tabindex="-1" class="store-error" role="alert">{{ actionError }}</p>
    <p v-if="actionSuccess" id="buyer-action-success" tabindex="-1" class="store-success" role="status">{{ actionSuccess }}</p>
    <section v-if="!full" class="store-panel store-checkout-panel"><h2>{{ order?.access === 'LINK' ? 'Akses tautan: hanya baca terbatas' : 'Verifikasi / pulihkan akses' }}</h2><p class="store-description">{{ order?.access === 'LINK' ? 'Data pribadi disamarkan. Tautan tidak memberi akses bukti pembayaran atau hak menyetujui, membatalkan, dan mengonfirmasi penerimaan.' : 'ID pesanan saja tidak memberi akses. Gunakan email pemilik pesanan yang diverifikasi saat checkout.' }}</p><BuyerAccessForm v-if="!access.authenticated.value" @verified="verified" /><p v-else class="store-muted mt-3 break-all">Sesi {{ access.email.value }} tidak memiliki akses penuh pesanan ini. Keluar lalu verifikasi email pemilik untuk melakukan tindakan.</p></section>
    <p v-if="!initialized || (polling.loading.value && !order)" class="store-muted" role="status">Memuat akses dan pesanan…</p>
    <template v-if="order">
      <section class="store-panel store-checkout-panel">
        <h2>Produk dan tagihan tersimpan</h2>
        <p class="store-muted">Dibuat {{ formatWIB(order.created_at) }} · {{ order.channel_origin }}</p>
        <ul class="store-checkout-items mt-4">
          <li v-for="item in order.items" :key="item.id" class="store-checkout-line">
            <div class="min-w-0"><h3>{{ item.name }}</h3><p>{{ item.quantity }} unit × {{ formatIDR(item.price_at_order) }}</p><p v-if="item.snapshot_source === 'MIGRATED'">Informasi produk diisi dari data migrasi, bukan rekaman kondisi asli saat pembelian.</p>
              <dl v-if="full && snapshotSpecs(item.product_snapshot).length" class="mt-2 text-xs"><template v-for="[key, value] in snapshotSpecs(item.product_snapshot)" :key="key"><dt class="font-semibold">{{ specLabels[key] || key.replaceAll('_', ' ') }}</dt><dd class="break-words">{{ specValue(key, value) }}</dd></template></dl>
            </div><strong>{{ formatIDR(item.line_total) }}</strong>
          </li>
        </ul>
        <dl class="mt-4 grid gap-2 text-sm"><div class="flex flex-wrap justify-between gap-2"><dt>Total produk</dt><dd>{{ formatIDR(order.product_amount) }}</dd></div><div class="flex flex-wrap justify-between gap-2"><dt>Ongkir {{ order.status === 'REQUESTED' ? '(belum ditawarkan)' : '' }}</dt><dd>{{ order.status === 'REQUESTED' && order.fulfillment?.method === 'DELIVERY' ? 'Menunggu toko' : formatIDR(order.shipping_fee) }}</dd></div></dl>
        <div class="store-checkout-total"><span>{{ order.accepted_at ? 'Total tagihan deal' : order.offer || order.status === 'OFFERED' ? 'Total penawaran' : 'Total produk sementara' }}</span><strong>{{ formatIDR(order.total_amount) }}</strong></div>
        <p class="store-muted">Harga produk dari snapshot pesanan. Perubahan katalog/promo tidak mengubah tagihan ini. Setelah deal, rincian komersial tidak dapat diedit sepihak.</p>
      </section>
      <section class="store-panel store-checkout-panel"><h2>{{ order.fulfillment?.method === 'PICKUP' ? 'Ambil di toko' : 'Pengiriman ke alamat' }}</h2><p class="store-description">{{ fulfillmentStatusLabels[order.fulfillment_status] }}</p><div v-if="full" class="store-review-details mt-4"><div><h3>Pembeli</h3><p>{{ order.buyer.name }}</p><p class="break-all">{{ order.buyer.email }}</p><p>{{ order.buyer.phone }}</p><p v-if="order.buyer.contact">{{ order.buyer.contact }}</p></div><div v-if="order.fulfillment?.method === 'DELIVERY'"><h3>Penerima</h3><p>{{ order.fulfillment.recipient }} · {{ order.fulfillment.phone }}</p><p class="whitespace-pre-wrap">{{ order.fulfillment.address }}</p><p v-if="order.fulfillment.notes">{{ order.fulfillment.notes }}</p></div></div><p v-else class="store-muted mt-3">Identitas dan alamat disamarkan untuk akses tautan.</p><p v-if="order.fulfillment_status === 'DELIVERED'" class="store-muted mt-3">Kurir melaporkan pengantaran. Ini belum berarti pembeli mengonfirmasi barang diterima.</p><p v-if="order.fulfillment_status === 'READY' && order.fulfillment?.method === 'PICKUP'" class="store-description mt-3">Barang siap diambil. Tunjukkan pesanan kepada kasir; kasir mencatat uang diterima dan penyerahan seluruh barang.</p><p v-if="order.pickup_expires_at" class="store-muted mt-3">Batas pickup: {{ formatWIB(order.pickup_expires_at) }}. {{ deadlineExpired(order.pickup_expires_at) ? 'Batas waktu telah lewat; hubungi toko untuk tindak lanjut, terutama jika sudah lunas.' : '' }}</p><p v-if="order.confirmation_source" class="store-muted mt-3">Sumber konfirmasi: {{ order.confirmation_source }}.</p></section>
      <section v-if="full && shipment" class="store-panel store-checkout-panel"><h2>Penyerahan ke kurir</h2><dl class="grid gap-3 text-sm"><div><dt class="font-semibold">Layanan kurir</dt><dd>{{ shipment.courier }}</dd></div><div><dt class="font-semibold">Referensi pemesanan / resi</dt><dd class="break-all">{{ shipment.reference }}</dd></div><div><dt class="font-semibold">Seluruh barang diserahkan</dt><dd>{{ formatWIB(shipment.created_at) }}</dd></div></dl><p class="store-muted mt-3">Kurir dipesan toko secara manual. Referensi ini bukan tracking otomatis; status pengantaran dan konfirmasi penerimaan tetap dicatat terpisah.</p></section>
      <section v-if="order.offer" class="store-panel store-checkout-panel"><h2>Rincian {{ order.accepted_at ? 'deal yang disetujui' : 'penawaran toko' }} · versi {{ order.offer_version }}</h2><dl class="grid gap-3 text-sm"><div><dt class="font-semibold">Waktu pemenuhan</dt><dd>{{ order.offer.fulfillment_window }}</dd></div><div v-if="order.fulfillment?.method === 'DELIVERY'"><dt class="font-semibold">Kurir yang direncanakan</dt><dd>{{ order.offer.courier }}</dd></div><div v-if="order.offer.pickup_deadline"><dt class="font-semibold">Batas pengambilan</dt><dd>{{ formatWIB(order.offer.pickup_deadline) }}</dd></div><div v-if="order.offer.notes"><dt class="font-semibold">Catatan toko</dt><dd class="whitespace-pre-wrap">{{ order.offer.notes }}</dd></div></dl><p v-if="order.accepted_at" class="store-muted mt-4">Disetujui {{ formatWIB(order.accepted_at) }}. Pengiriman dibayar bersama harga produk melalui total tagihan yang disepakati.</p><form v-if="can('accept')" class="mt-5 grid gap-4" @submit.prevent="acceptOffer"><label class="flex items-start gap-3 text-sm"><input v-model="agreed" type="checkbox" class="mt-1" :disabled="!!busy"><span>Saya menyetujui seluruh produk, penerima, metode {{ order.payment_method }}, waktu pemenuhan, ongkir {{ formatIDR(order.shipping_fee) }}, dan total {{ formatIDR(order.total_amount) }} pada versi {{ order.offer_version }} ini.</span></label><Button type="submit" variant="ai" class="min-h-11 h-auto whitespace-normal" :loading="busy === 'accept'" :disabled="!agreed || !!busy">Setujui deal versi {{ order.offer_version }}</Button><p class="store-muted">Versi lama akan ditolak jika toko telah merevisi penawaran. Perubahan tagihan setelah deal memerlukan penyelesaian dan pesanan baru, bukan penambahan sepihak.</p></form></section>
      <section v-if="full && offerHistory.length" class="store-panel store-checkout-panel"><h2>Riwayat penawaran</h2><ol class="grid gap-4"><li v-for="entry in offerHistory" :key="entry.offer.version" class="rounded-lg border border-input p-4"><h3 class="font-semibold">Versi {{ entry.offer.version }} · {{ formatWIB(entry.created_at) }}</h3><p class="mt-2 text-sm">Total produk {{ formatIDR(order.product_amount) }} + ongkir {{ formatIDR(entry.offer.shipping_fee) }} = {{ formatIDR(order.product_amount + entry.offer.shipping_fee) }}</p><p class="mt-2 text-sm">Waktu pemenuhan: {{ entry.offer.fulfillment_window }}</p><p v-if="entry.offer.courier" class="text-sm">Kurir: {{ entry.offer.courier }}</p><p v-if="entry.offer.pickup_deadline" class="text-sm">Batas pickup: {{ formatWIB(entry.offer.pickup_deadline) }}</p><p v-if="entry.offer.notes" class="mt-2 whitespace-pre-wrap text-sm">{{ entry.offer.notes }}</p><p class="store-muted mt-2">{{ entry.offer.version === order.offer_version ? (order.accepted_at ? 'Versi yang disetujui dan terkunci.' : 'Versi terbaru; belum disetujui.') : 'Versi lama, bukan tagihan yang boleh disetujui sekarang.' }}</p></li></ol></section>
      <section v-if="order.status === 'REQUESTED' && !order.offer" class="store-panel store-checkout-panel"><h2>Menunggu penawaran toko</h2><p>Toko memeriksa barang, alamat atau jadwal pickup dan menawarkan rincian final. Jangan membayar sebelum menyetujui penawaran.</p></section>
      <section v-if="order.status === 'REVIEW' || order.legacy_review" class="store-error"><h2>Peninjauan transaksi lama</h2><p>Toko melengkapi rincian dan sumber persetujuan historis. Waktu dan dana lama dipertahankan; jangan membayar ulang hanya karena transaksi masih ditinjau.</p></section>
      <section v-if="full" class="store-panel store-checkout-panel"><h2>Pembayaran {{ order.payment_method }}</h2><p class="store-description">{{ order.payment_status === 'PAID' ? 'Dana diterima toko' : 'Belum tercatat lunas' }}<span v-if="order.paid_at"> · {{ formatWIB(order.paid_at) }}</span></p><p v-if="order.payment_review === 'PENDING'" class="store-muted mt-3">Bukti sedang diperiksa. Screenshot bukan verifikasi otomatis. Jangan membayar lagi.</p><p v-if="order.payment_review === 'REJECTED'" class="store-error mt-3">Bukti perlu perbaikan: {{ order.payment_review_note || 'Lihat catatan revisi di bawah.' }} Jangan transfer lagi jika dana sudah dikirim; unggah bukti koreksi atau laporkan kendala dana.</p><p v-if="order.money_review_required" class="store-error mt-3">Dana perlu diklarifikasi toko. Tidak ada instruksi melakukan pembayaran penuh lagi.</p><p v-if="order.payment_method === 'CASH' && order.accepted_at && order.payment_status !== 'PAID'" class="store-muted mt-3">Bayar Cash kepada kasir saat pickup sesuai total {{ formatIDR(order.total_amount) }}. Toko menandai lunas hanya setelah menerima uang.</p><p v-if="order.payment_expires_at" class="store-muted mt-3">Batas pembayaran QRIS: {{ formatWIB(order.payment_expires_at) }}. {{ deadlineExpired(order.payment_expires_at) ? 'Batas telah lewat. Perbarui status. Jika telah transfer, kirim bukti / laporkan pembayaran terlambat, jangan membayar lagi.' : '' }}</p><div v-if="paymentOpen && !deadlineExpired(order.payment_expires_at)" class="mt-5"><h3 class="font-semibold"><QrCode aria-hidden="true" class="mr-2 inline size-5" /> QRIS setelah deal</h3><p class="mt-2">Nominal final {{ formatIDR(order.total_amount) }} termasuk ongkir {{ formatIDR(order.shipping_fee) }}. Cocokkan merchant <strong>{{ settings.qris_merchant_name || '—' }}</strong> sebelum membayar.</p><p v-if="settingsError || (settingsStatus === 'success' && (!settings.qris_image_url || !settings.qris_merchant_name))" class="store-error mt-3">QRIS resmi belum tersedia atau pengaturan gagal dimuat. Jangan membayar ke rekening lain.<button type="button" class="store-link" @click="refreshSettings()"> Muat ulang pengaturan</button></p><p v-else-if="settingsStatus !== 'success'" class="store-muted mt-3" role="status">Memuat QRIS resmi toko…</p><img v-if="settingsStatus === 'success' && settings.qris_image_url && settings.qris_merchant_name" :src="settings.qris_image_url" :alt="`QRIS resmi ${settings.qris_merchant_name}`" class="mx-auto mt-4 max-h-96 w-full max-w-xs rounded-xl border border-input bg-white p-3 object-contain" @load="qrisLoaded = true; qrisFailed = false" @error="qrisFailed = true; qrisLoaded = false"><p v-if="qrisFailed" class="store-error mt-3">Gambar QRIS gagal dimuat. Jangan membayar; hubungi toko.</p><p v-if="qrisLoaded && !qrisFailed" class="store-muted mt-3">Bayar satu kali menggunakan tagihan ini, lalu kirim bukti di bawah. Toko memeriksa dana yang benar-benar masuk.</p></div><p v-if="order.status === 'CANCELLED'" class="store-muted mt-3">Pesanan batal tidak menjadi aktif lagi ketika bukti dikirim. Pembayaran terlambat diperiksa untuk refund atau pemenuhan baru oleh toko.</p><p v-if="order.review_due_at" class="store-muted mt-3">Tindak lanjut review: {{ formatWIB(order.review_due_at) }}. Bukti yang pernah diajukan tidak dianggap tidak membayar hanya karena tenggat review lewat.</p></section>
      <section v-if="can('payment-proof')" class="store-panel store-checkout-panel"><h2><ImagePlus aria-hidden="true" class="mr-2 inline size-5" /> {{ isLateProof ? 'Bukti pembayaran terlambat' : order.proofs.length ? 'Perbaiki / lengkapi bukti pembayaran' : 'Kirim bukti pembayaran' }}</h2><p class="store-muted">Kirim bukti transfer yang sudah dilakukan, bukan perintah membayar lagi. JPG, PNG, atau WebP maksimal 2 MiB. Gambar diperiksa server dan hanya dapat dilihat pemilik pesanan serta toko.</p><form class="mt-4 grid gap-4" enctype="multipart/form-data" @submit.prevent="uploadProof"><div class="store-field"><label for="buyer-proof">Screenshot transaksi berhasil</label><input id="buyer-proof" ref="proofInput" type="file" accept="image/jpeg,image/png,image/webp" class="w-full min-w-0 rounded-md border border-input bg-white" :disabled="!!busy || proofUncertain" :aria-invalid="!!proofError" aria-describedby="buyer-proof-error" @change="selectProof"><p v-if="proofError" id="buyer-proof-error" class="store-field-error" role="alert">{{ proofError }}</p></div><figure v-if="proofPreview"><img :src="proofPreview" alt="Pratinjau bukti yang dipilih" class="mx-auto max-h-96 max-w-full rounded-md border border-input object-contain"><figcaption class="store-muted mt-2 break-all">{{ proofFile?.name }} · {{ Math.ceil((proofFile?.size || 0) / 1024) }} KiB</figcaption></figure><p v-if="proofUncertain" class="store-error" role="alert">Unggahan belum dapat dipastikan. Perbarui status atau kirim ulang file dan kunci yang sama; jangan mengganti bukti atau melakukan transfer baru.</p><Button type="submit" variant="ai" class="min-h-11 h-auto whitespace-normal" :loading="busy === 'payment-proof'" :disabled="!!busy || !proofFile">{{ proofUncertain ? 'Ulangi unggahan yang sama' : 'Unggah bukti untuk diperiksa' }}</Button><Button v-if="proofFile && !proofUncertain" type="button" variant="outline" @click="clearProof">Hapus pilihan gambar</Button></form></section>
      <section v-if="full && order.proofs.length" class="store-panel store-checkout-panel"><h2>Riwayat revisi bukti privat</h2><ol class="grid gap-4"><li v-for="proof in order.proofs" :key="proof.id" class="rounded-lg border border-input p-4"><h3 class="font-semibold">Revisi {{ proof.revision }} · {{ proof.review_status === 'VERIFIED' ? 'Dana diverifikasi' : proof.review_status === 'REJECTED' ? 'Perlu perbaikan' : 'Menunggu review' }}</h3><p class="store-muted">Dikirim {{ formatWIB(proof.submitted_at) }}<span v-if="proof.reviewed_at"> · Diperiksa {{ formatWIB(proof.reviewed_at) }}</span></p><p v-if="proof.review_note" class="mt-2 whitespace-pre-wrap text-sm">Catatan: {{ proof.review_note }}</p><Button variant="outline" class="mt-3 min-h-11" :loading="previewLoading === proof.id" :disabled="!!previewLoading" @click="preview(proof)">Lihat bukti revisi {{ proof.revision }}</Button></li></ol><p v-if="previewError" class="store-error mt-3" role="alert">{{ previewError }}</p><figure v-if="privatePreview" id="buyer-private-preview" tabindex="-1" class="mt-5"><img :src="privatePreview" :alt="`Bukti pembayaran privat revisi ${previewProof?.revision}`" class="mx-auto max-h-[36rem] max-w-full rounded-lg border border-input object-contain"><figcaption class="store-muted mt-2">Pratinjau privat revisi {{ previewProof?.revision }}. Tautan file tidak dibagikan.</figcaption><Button variant="outline" class="mt-3" @click="closePreview">Tutup pratinjau</Button></figure></section>
      <section v-if="can('receive') && order.fulfillment_status !== 'RECEIVED'" class="store-panel store-checkout-panel"><h2>Konfirmasi barang diterima</h2><form class="grid gap-4" @submit.prevent="receive"><p class="store-description">Konfirmasikan hanya setelah seluruh produk diterima. Jika ada barang kurang, salah atau rusak, laporkan masalah terlebih dahulu. Konfirmasi penerimaan tidak menutup kasus yang masih terbuka.</p><label class="flex items-start gap-3 text-sm"><input v-model="allReceived" type="checkbox" class="mt-1" :disabled="!!busy"><span>Saya benar-benar menerima seluruh produk pada pesanan ini.</span></label><Button type="submit" variant="ai" class="min-h-11 h-auto whitespace-normal" :loading="busy === 'receive'" :disabled="!allReceived || !!busy"><CheckCircle2 aria-hidden="true" class="size-4" /> Catat penerimaan seluruh barang</Button></form></section>
      <section v-if="can('cancel')" class="store-panel store-checkout-panel"><h2>Pembatalan langsung</h2><p class="store-muted">Tindakan ini tersedia dari server ketika belum ada dana / bukti pembayaran dan barang belum diserahkan. Untuk transaksi yang sudah dibayar atau pernah mengunggah bukti, ajukan kasus pembatalan, bukan menghapus riwayat.</p><form class="mt-4 grid gap-4" @submit.prevent="cancel"><div class="store-field"><label for="buyer-cancel-reason">Alasan pembatalan</label><textarea id="buyer-cancel-reason" v-model="cancelReason" maxlength="1000" rows="3" required class="w-full rounded-md border border-input" :disabled="!!busy" /></div><label class="flex items-start gap-3 text-sm"><input v-model="cancelConfirmed" type="checkbox" class="mt-1" :disabled="!!busy"><span>Saya ingin membatalkan pesanan ini sebelum penyerahan barang.</span></label><Button type="submit" variant="destructive" class="min-h-11 h-auto whitespace-normal" :loading="busy === 'cancel'" :disabled="!!busy || !cancelConfirmed || !cancelReason.trim()">Batalkan pesanan</Button></form></section>
      <section v-if="order.cancellation_reason" class="store-panel store-checkout-panel"><h2>Alasan pembatalan</h2><p class="whitespace-pre-wrap">{{ order.cancellation_reason }}</p><p class="store-muted mt-3">Pembatalan berbeda dari refund. Dana, bukti, dan riwayat tetap tersimpan; lihat penanganan dana berikut.</p></section>
      <section v-if="full && order.fulfillment_status === 'RECEIVED' && order.issues.some(issue => issue.status === 'OPEN')" class="store-panel store-checkout-panel"><h2>Penerimaan sudah tercatat; kasus masih terbuka</h2><p>Seluruh barang sudah dikonfirmasi diterima{{ order.received_at ? ` pada ${formatWIB(order.received_at)}` : '' }}. Tidak perlu konfirmasi ulang. Pesanan belum diselesaikan karena toko masih menangani kasus di bawah; hasil dan tanggapan tetap dapat dipantau.</p></section>
      <section v-if="full" class="store-panel store-checkout-panel"><h2>Masalah dan tanggapan toko</h2><p class="store-muted">Kasus tetap tersedia setelah selesai. Permintaan pembatalan setelah pembayaran, barang kurang, rusak, tidak diterima, dan kebutuhan retur dicatat di sini. Retur/refund sebagian ditangani sebagai kasus manual, bukan dibuat seolah retur penuh.</p><ol v-if="order.issues.length" class="mt-4 grid gap-4"><li v-for="issue in order.issues" :key="issue.id" class="rounded-lg border border-input p-4"><h3 class="font-semibold">{{ issueKinds[issue.kind] || issue.kind }} · {{ issue.status === 'OPEN' ? 'Masih terbuka' : 'Ditutup toko' }}</h3><p class="store-muted">{{ formatWIB(issue.created_at) }}</p><p class="mt-2 whitespace-pre-wrap text-sm">{{ issue.message }}</p><p v-if="issue.response" class="mt-3 whitespace-pre-wrap text-sm"><strong>Tanggapan toko:</strong> {{ issue.response }}</p><p v-if="issue.resolution" class="mt-3 whitespace-pre-wrap text-sm"><strong>Hasil penyelesaian:</strong> {{ issue.resolution }}</p><p v-if="issue.closed_at" class="store-muted mt-2">Ditutup {{ formatWIB(issue.closed_at) }}</p></li></ol><form v-if="can('issues')" class="mt-5 grid gap-4" @submit.prevent="createIssue"><div class="store-field"><label for="buyer-issue-kind">Jenis kendala</label><select id="buyer-issue-kind" v-model="issueKind" class="min-h-11 rounded-md border border-input bg-white px-3" :disabled="!!busy"><option v-for="(label, kind) in issueKinds" :key="kind" :value="kind">{{ label }}</option></select></div><div class="store-field"><label for="buyer-issue-message">Keterangan lengkap</label><textarea id="buyer-issue-message" v-model="issueMessage" maxlength="2000" rows="4" class="w-full rounded-md border border-input" required :disabled="!!busy" /><p class="store-muted">Jelaskan barang/jumlah yang terdampak, waktu, dan penyelesaian yang diminta. Jangan menulis OTP atau kredensial bank.</p></div><Button type="submit" variant="outline" class="min-h-11 h-auto whitespace-normal" :loading="busy === 'issues'" :disabled="!!busy || !issueMessage.trim()">Kirim kasus ke toko</Button></form></section>
      <section v-if="full && (order.refund_status !== 'NONE' || order.return_status !== 'NONE' || order.money_review_required)" class="store-panel store-checkout-panel">
        <h2>Retur dan pengembalian dana</h2><p class="store-description">Refund: {{ refundLabels[order.refund_status] }}</p>
        <dl class="mt-3 grid gap-3 text-sm"><div v-if="order.refund_amount !== null"><dt class="font-semibold">Nominal refund penuh</dt><dd>{{ formatIDR(order.refund_amount) }}</dd></div><div v-if="order.refund_reason"><dt class="font-semibold">Alasan</dt><dd>{{ order.refund_reason }}</dd></div><div v-if="order.refund_method"><dt class="font-semibold">Metode</dt><dd>{{ order.refund_method }}</dd></div><div v-if="order.refund_reference"><dt class="font-semibold">Referensi pengembalian dana</dt><dd class="break-all">{{ order.refund_reference }}</dd></div><div v-if="order.refunded_at"><dt class="font-semibold">Pengembalian dicatat</dt><dd>{{ formatWIB(order.refunded_at) }}</dd></div></dl>
        <p class="store-muted mt-4">Sistem tidak mengirim uang otomatis. Status selesai berarti toko mencatat pengembalian dana yang benar-benar dilakukan; waktu pembayaran asli tidak dihapus.</p>
        <h3 class="mt-5 font-semibold">{{ returnLabels[order.return_status] }}</h3>
        <dl v-if="order.return_status !== 'NONE'" class="mt-3 grid gap-2 text-sm"><template v-for="(label, key) in returnDetailLabels" :key="key"><template v-if="typeof order.return_detail[key] === 'string'"><dt class="font-semibold">{{ label }}</dt><dd class="break-words">{{ String(key).endsWith('_at') ? formatWIB(String(order.return_detail[key])) : order.return_detail[key] }}</dd></template></template></dl>
        <ul v-if="returnDispositions(order.return_detail).length" class="mt-4 grid gap-3"><li v-for="item in returnDispositions(order.return_detail)" :key="item.product_id" class="rounded-lg border border-input p-3 text-sm"><strong>{{ order.items.find(line => line.product_id === item.product_id)?.name || item.product_id }}</strong><p>{{ item.restock ? 'Dinyatakan layak jual; stok dikembalikan hanya saat retur dituntaskan.' : 'Tidak masuk stok jual (tidak layak / tidak kembali).' }}</p><p class="mt-2 whitespace-pre-wrap">Hasil pemeriksaan: {{ item.note }}</p></li></ul>
        <p v-if="order.return_status !== 'NONE'" class="store-muted mt-3">Retur seluruh pesanan memerlukan persetujuan, barang kembali, pemeriksaan, lalu penyelesaian toko. Barang rusak/hilang tidak otomatis masuk stok jual.</p>
      </section>
      <section v-if="can('private-link')" class="store-panel store-checkout-panel"><h2><Link2 aria-hidden="true" class="mr-2 inline size-5" /> Tautan privat baca terbatas</h2><p class="store-muted">Penerbitan tautan baru mencabut semua tautan dan grant sebelumnya. Siapa pun pemegang tautan hanya dapat membaca perkembangan terbatas, bukan detail pribadi, bukti, atau tindakan transaksi.</p><Button variant="outline" class="mt-4 min-h-11 h-auto whitespace-normal" :loading="busy === 'private-link'" :disabled="!!busy" @click="makeLink">Terbitkan / ganti dan cabut tautan lama</Button><div v-if="privateUrl" class="store-field mt-4"><label for="buyer-private-link">Tautan baru (jangan bagikan publik)</label><input id="buyer-private-link" :value="privateUrl" readonly class="min-w-0 w-full rounded-md border border-input p-3 text-xs" @focus="($event.target as HTMLInputElement).select()"><p class="store-muted">Berlaku sampai {{ formatWIB(linkExpires) }}.</p><Button variant="outline" class="min-h-11" @click="copyLink">Salin tautan privat</Button></div></section>
      <section v-if="order.reservation_expires_at && ['REQUESTED', 'OFFERED'].includes(order.status)" class="store-panel store-checkout-panel"><h2>Batas reservasi</h2><p>Reservasi sampai {{ formatWIB(order.reservation_expires_at) }}. Refresh / revisi penawaran tidak memperpanjangnya.</p><p v-if="deadlineExpired(order.reservation_expires_at)" class="store-field-error mt-3">Batas telah lewat. Perbarui status untuk hasil pemeriksaan server; jangan melakukan pembayaran.</p></section>
      <section class="store-panel store-checkout-panel"><h2>Riwayat perkembangan</h2><ol v-if="order.events.length" class="grid gap-4"><li v-for="event in order.events" :key="event.id" class="border-l-2 border-input pl-4"><p class="font-semibold text-sm">{{ event.message }}</p><p class="store-muted">{{ formatWIB(event.created_at) }} · {{ event.actor === 'BUYER' ? 'Pembeli' : event.actor === 'OWNER' ? 'Dicatat toko' : 'Sistem' }}</p></li></ol><p v-else class="store-muted">Belum ada peristiwa tambahan pada transaksi ini.</p></section>
      <section v-if="full && order.notifications.length" class="store-panel store-checkout-panel"><h2>Catatan email transaksi</h2><ul class="grid gap-3"><li v-for="notification in order.notifications" :key="notification.id" class="text-sm"><strong>{{ notification.subject }}</strong><p class="store-muted">{{ notification.status === 'SENT' ? 'Permintaan pengiriman diterima provider' : notification.status === 'FAILED' ? 'Pengiriman gagal; toko dapat mencoba ulang' : 'Menunggu pengiriman' }} · {{ formatWIB(notification.sent_at || notification.created_at) }}</p></li></ul><p class="store-muted mt-3">Respons provider bukan bukti email sampai inbox. Keputusan transaksi tetap tercatat meski pengiriman email gagal.</p></section>
    </template>
  </div>
</template>
