<script setup lang="ts">
import { RefreshCw, ShoppingBag } from '@lucide/vue'
import type { CommerceOrder } from '#shared/commerce'
import { orderStatusLabels, fulfillmentStatusLabels } from '#shared/commerce'
import { formatIDR, formatWIB } from '~/utils/format'

const orderStatusLabel = (status: CommerceOrder['status']) => orderStatusLabels[status]
const fulfillmentStatusLabel = (status: CommerceOrder['fulfillment_status']) => fulfillmentStatusLabels[status]
definePageMeta({ layout: 'checkout' })
useSeoMeta({ title: 'Pesanan saya — Shaf Store', description: 'Akses dan pulihkan pesanan dengan email terverifikasi.', robots: 'noindex, nofollow' })
useHead({ meta: [{ name: 'referrer', content: 'no-referrer' }] })
const access = useBuyerAccess()
const orders = ref<CommerceOrder[]>([])
const ready = ref(false)
const accessError = ref('')
const leaving = ref(false)
const filter = ref<'ALL' | 'ACTIVE' | 'DONE'>('ALL')
const enabled = computed(() => ready.value && access.authenticated.value)
let alive = true
const polling = usePrivatePolling(async () => {
  try {
    const email = access.email.value
    const fresh = await access.request<CommerceOrder[]>('/buyer/orders')
    if (alive && access.authenticated.value && access.email.value === email) orders.value = fresh
  }
  catch (error) { orders.value = []; throw error }
}, enabled)
const shown = computed(() => orders.value.filter(order => filter.value === 'ALL' || (filter.value === 'DONE' ? ['COMPLETED', 'CANCELLED', 'RETURNED'].includes(order.status) : !['COMPLETED', 'CANCELLED', 'RETURNED'].includes(order.status))))
async function initialize() {
  accessError.value = ''
  try { await access.loadSession(); ready.value = true; if (access.authenticated.value) await polling.refresh() }
  catch (error) { accessError.value = error instanceof Error ? error.message : 'Akses belum dapat diperiksa.' }
}
async function logout() {
  leaving.value = true
  accessError.value = ''
  try { await access.logout(); orders.value = [] }
  catch (error) { accessError.value = error instanceof Error ? error.message : 'Gagal keluar.'; await nextTick(); document.getElementById('buyer-access-error')?.focus() }
  finally { leaving.value = false }
}
onMounted(() => { void initialize() })
watch(access.authenticated, authenticated => { if (!authenticated) orders.value = [] })
onBeforeUnmount(() => { alive = false; orders.value = [] })
</script>

<template>
  <div class="store-private min-w-0">
    <header><p class="store-eyebrow">Akses pembeli</p><h1 class="store-title">Pesanan saya</h1><p class="store-description">Masuk tanpa password menggunakan email yang diverifikasi saat checkout. Di perangkat baru, minta kode ke email yang sama untuk memulihkan akses.</p></header>
    <p v-if="accessError" id="buyer-access-error" tabindex="-1" class="store-error" role="alert">{{ accessError }} <button type="button" class="store-link" @click="initialize">Coba lagi</button></p>
    <section v-if="!ready && !accessError" class="store-panel store-state" role="status">Memeriksa sesi pembeli…</section>
    <section v-else-if="!access.authenticated.value" class="store-panel store-checkout-panel"><h2>Verifikasi / pulihkan akses email</h2><BuyerAccessForm @verified="initialize" /><p class="store-muted mt-3">ID pesanan atau nomor telepon saja tidak memberi akses. Pesanan lama hanya dapat dihubungkan oleh toko setelah pemeriksaan identitas nyata.</p></section>
    <template v-else>
      <section class="store-panel store-checkout-panel"><h2 class="break-all">{{ access.email.value }}</h2><div class="store-actions"><Button variant="outline" :loading="leaving" @click="logout">Keluar / ganti email</Button><Button variant="outline" :loading="polling.loading.value" @click="polling.refresh"><RefreshCw aria-hidden="true" class="size-4" /> Perbarui pesanan</Button><Button to="/#katalog" variant="outline"><ShoppingBag aria-hidden="true" class="size-4" /> Belanja</Button></div><p class="store-muted mt-3">Diperbarui {{ polling.updatedAt.value ? formatWIB(polling.updatedAt.value) : '—' }}. Pembaruan tiap 20 detik saat halaman terlihat dan saat kembali fokus; bukan tracking kurir langsung.</p></section>
      <p v-if="polling.error.value" class="store-error" role="alert">{{ polling.error.value }} <button type="button" class="store-link" @click="polling.refresh">Coba lagi</button></p>
      <div class="store-field"><label for="buyer-order-filter">Tampilkan pesanan</label><select id="buyer-order-filter" v-model="filter" class="min-h-11 rounded-md border border-input bg-white px-3"><option value="ALL">Semua pesanan</option><option value="ACTIVE">Masih diproses</option><option value="DONE">Selesai / batal / retur</option></select></div>
      <p v-if="polling.loading.value && !orders.length" class="store-muted" role="status">Memuat pesanan…</p>
      <section v-else-if="!shown.length && !polling.error.value" class="store-panel store-state"><h2>{{ orders.length ? 'Tidak ada pesanan pada filter ini' : 'Belum ada pesanan yang terhubung' }}</h2><p>Pesanan baru muncul setelah dibuat menggunakan email ini. Untuk riwayat lama, hubungi toko agar identitas diperiksa; pesanan tidak dicocokkan otomatis dari nomor telepon.</p><div class="store-actions"><Button to="/#katalog" variant="outline">Pilih produk</Button><Button to="/chat" variant="outline">Konsultasi toko</Button></div></section>
      <ol v-else class="grid min-w-0 gap-4"><li v-for="order in shown" :key="order.id" class="store-panel store-checkout-panel min-w-0"><div class="flex flex-wrap items-start justify-between gap-3"><div class="min-w-0"><h2 class="!mb-1">{{ orderStatusLabel(order.status) }}</h2><p class="store-muted break-all">#{{ order.id }} · {{ formatWIB(order.created_at) }}</p></div><strong>{{ formatIDR(order.total_amount) }}</strong></div><ul class="my-3 text-sm"><li v-for="item in order.items" :key="item.id" class="break-words">{{ item.name || item.product_id }} × {{ item.quantity }}</li></ul><p class="store-muted">{{ order.fulfillment?.method === 'PICKUP' ? 'Ambil di toko' : 'Pengiriman' }} · {{ fulfillmentStatusLabel(order.fulfillment_status) }} · {{ order.payment_status === 'PAID' ? 'Dana diterima' : 'Belum lunas' }}</p><p v-if="order.issues.some(issue => issue.status === 'OPEN')" class="store-field-error mt-2">Ada masalah yang sedang ditangani toko.</p><p v-if="order.refund_status !== 'NONE'" class="store-muted mt-2">Refund: {{ order.refund_status === 'COMPLETED' ? 'Pengembalian dana dicatat selesai' : order.refund_status === 'RECONCILE' ? 'Perlu rekonsiliasi riwayat dana' : 'Menunggu pengembalian dana' }}</p><Button :to="`/pesanan/${order.id}`" variant="ai" class="mt-4 min-h-11 h-auto whitespace-normal">Buka rincian &amp; tindakan pesanan</Button></li></ol>
    </template>
  </div>
</template>
