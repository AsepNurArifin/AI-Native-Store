<script setup lang="ts">
import { NormalizedApiError } from '~/composables/useApi'
import type { BuyerChallenge } from '~/composables/useBuyerAccess'

const emit = defineEmits<{ verified: [] }>()
const access = useBuyerAccess()
const email = ref(access.email.value)
const code = ref('')
const challenge = ref<BuyerChallenge | null>(null)
const busy = ref(false)
const error = ref('')
const notice = ref('')
const now = ref(Date.now())
const id = useId()
let clock: number | undefined
const resendSeconds = computed(() => challenge.value ? Math.max(0, Math.ceil((Date.parse(challenge.value.resend_after) - now.value) / 1000)) : 0)
const expired = computed(() => !!challenge.value && Date.parse(challenge.value.expires_at) <= now.value)

onMounted(async () => {
  clock = window.setInterval(() => { now.value = Date.now() }, 1000)
  if (!access.loaded.value) {
    busy.value = true
    try { await access.loadSession(); email.value = access.email.value }
    catch (cause) { error.value = cause instanceof Error ? cause.message : 'Sesi tidak dapat dimuat. Coba muat ulang halaman.' }
    finally {
      busy.value = false
      if (error.value) await focusTarget('error')
    }
  }
})
onBeforeUnmount(() => {
  window.clearInterval(clock)
  code.value = ''
})

async function focusTarget(target: 'email' | 'code' | 'error') {
  await nextTick()
  document.getElementById(`${id}-${target}`)?.focus()
}

async function sendCode() {
  if (busy.value || resendSeconds.value > 0) return
  error.value = ''
  notice.value = ''
  const address = email.value.trim().toLowerCase()
  if (address.length > 255 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) {
    error.value = 'Masukkan alamat email yang valid.'
    await focusTarget('email')
    return
  }
  busy.value = true
  try {
    challenge.value = await access.requestCode(address)
    email.value = address
    code.value = ''
    now.value = Date.now()
    notice.value = 'Kode telah diterima layanan pengiriman email. Periksa inbox atau folder spam. Kode berlaku 10 menit.'
  }
  catch (cause) {
    error.value = cause instanceof Error ? cause.message : 'Kode gagal dikirim. Coba lagi nanti.'
    if (cause instanceof NormalizedApiError && cause.code === 'RATE_LIMITED' && challenge.value) {
      challenge.value = { ...challenge.value, resend_after: new Date(Date.now() + 60_000).toISOString() }
    }
  }
  finally {
    busy.value = false
    await focusTarget(error.value ? 'error' : 'code')
  }
}

async function verify() {
  if (busy.value || !challenge.value || expired.value) return
  error.value = ''
  if (!/^\d{6}$/.test(code.value)) {
    error.value = 'Masukkan kode 6 angka dari email.'
    await focusTarget('code')
    return
  }
  busy.value = true
  try {
    await access.verifyCode(challenge.value.challenge_id, code.value)
    code.value = ''
    challenge.value = null
    notice.value = ''
    emit('verified')
  }
  catch (cause) { error.value = cause instanceof Error ? cause.message : 'Kode tidak dapat diverifikasi.' }
  finally {
    busy.value = false
    if (error.value) await focusTarget('error')
  }
}

async function signOut() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await access.logout()
    challenge.value = null
    code.value = ''
    notice.value = ''
  }
  catch (cause) { error.value = cause instanceof Error ? cause.message : 'Gagal keluar. Coba lagi.' }
  finally {
    busy.value = false
    await focusTarget(error.value ? 'error' : 'email')
  }
}

async function changeEmail() {
  if (busy.value) return
  challenge.value = null
  code.value = ''
  notice.value = ''
  error.value = ''
  await focusTarget('email')
}
</script>

<template>
  <section class="rounded-2xl border border-stone-200 bg-white p-4 sm:p-6" :aria-labelledby="`${id}-title`" :aria-busy="busy">
    <h2 :id="`${id}-title`" class="font-display text-xl font-bold text-brand-900">Akses pesanan melalui email</h2>
    <p class="mt-1 text-sm leading-relaxed text-stone-500">Tanpa password. Gunakan email yang sama untuk membuka kembali pesanan dari perangkat lain. Sesi pembeli terpisah dari akun pengelola.</p>
    <div v-if="access.authenticated.value" class="mt-4 flex flex-wrap items-center gap-3">
      <p class="min-w-0 break-all text-sm text-stone-700">Email terverifikasi: <strong>{{ access.email.value }}</strong></p>
      <Button type="button" variant="outline" :disabled="busy" :loading="busy" @click="signOut">Keluar / ganti email</Button>
    </div>
    <form v-else class="mt-4 space-y-4" novalidate @submit.prevent="challenge ? verify() : sendCode()">
      <div>
        <label :for="`${id}-email`" class="mb-1.5 block text-sm font-semibold text-stone-700">Email pembeli</label>
        <Input :id="`${id}-email`" v-model="email" class="h-11 w-full" type="email" autocomplete="email" autocapitalize="none" :spellcheck="false" maxlength="255" required :disabled="busy || !!challenge" />
      </div>
      <template v-if="challenge">
        <div>
          <label :for="`${id}-code`" class="mb-1.5 block text-sm font-semibold text-stone-700">Kode verifikasi 6 angka</label>
          <Input :id="`${id}-code`" v-model="code" class="h-11 w-full" type="text" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" minlength="6" maxlength="6" required :disabled="busy || expired" :aria-describedby="`${id}-code-help`" />
          <p :id="`${id}-code-help`" class="mt-1 text-xs text-stone-500">{{ expired ? 'Kode sudah kedaluwarsa. Minta kode baru.' : 'Jangan berikan kode ini kepada siapa pun.' }}</p>
        </div>
        <div class="flex flex-wrap gap-2">
          <Button type="submit" :disabled="busy || expired" :loading="busy">Verifikasi email</Button>
          <Button type="button" variant="outline" :disabled="busy || resendSeconds > 0" @click="sendCode">{{ resendSeconds > 0 ? `Kirim ulang (${resendSeconds} dtk)` : 'Kirim kode baru' }}</Button>
          <Button type="button" variant="ghost" :disabled="busy" @click="changeEmail">Ganti alamat email</Button>
        </div>
      </template>
      <Button v-else type="submit" :disabled="busy" :loading="busy">{{ busy ? 'Mengirim…' : 'Kirim kode verifikasi' }}</Button>
    </form>
    <p v-if="notice" role="status" class="mt-3 rounded-lg border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-800">{{ notice }}</p>
    <p v-if="error" :id="`${id}-error`" role="alert" tabindex="-1" class="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{{ error }}</p>
  </section>
</template>
