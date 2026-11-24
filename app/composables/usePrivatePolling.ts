import type { Ref } from 'vue'

/** Private pages refresh only while visible; one request at a time. */
export function usePrivatePolling(load: () => Promise<void>, enabled?: Ref<boolean>) {
  const loading = ref(false)
  const error = ref('')
  const updatedAt = ref<string | null>(null)
  let active = false
  let timer: number | undefined
  let flight: Promise<void> | null = null

  async function refresh() {
    if (!active || (enabled && !enabled.value)) return
    if (flight) return flight
    loading.value = true
    error.value = ''
    flight = (async () => {
      try {
        await load()
        if (active && (!enabled || enabled.value)) updatedAt.value = new Date().toISOString()
      }
      catch (cause) {
        if (active) error.value = cause instanceof Error ? cause.message : 'Pembaruan belum berhasil. Coba lagi.'
      }
      finally { loading.value = false; flight = null }
    })()
    return flight
  }
  function stopTimer() { window.clearInterval(timer); timer = undefined }
  function visibleRefresh() {
    stopTimer()
    if (!active || document.visibilityState !== 'visible' || (enabled && !enabled.value)) return
    void refresh()
    timer = window.setInterval(() => { void refresh() }, 20_000)
  }
  function focusRefresh() { if (document.visibilityState === 'visible') void refresh() }
  onMounted(() => {
    active = true
    document.addEventListener('visibilitychange', visibleRefresh)
    window.addEventListener('focus', focusRefresh)
    visibleRefresh()
  })
  if (enabled) watch(enabled, () => { if (active) visibleRefresh() })
  onBeforeUnmount(() => {
    active = false
    stopTimer()
    document.removeEventListener('visibilitychange', visibleRefresh)
    window.removeEventListener('focus', focusRefresh)
  })
  return { refresh, loading, error, updatedAt }
}
