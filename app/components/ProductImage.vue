<script setup lang="ts">
import { Headphones, Smartphone, Tablet, Watch, Package } from '@lucide/vue'
import { categoryAccent, productInitials } from '~/utils/product'

const props = withDefaults(defineProps<{
  imageUrl?: string | null
  name?: string
  category?: string
  size?: 'card' | 'detail' | 'thumb'
  /** true = gambar di atas viewport pertama (hero/detail) → eager + fetchpriority high (LCP). */
  eager?: boolean
}>(), { imageUrl: null, name: '', category: '', size: 'card', eager: false })

const icons: Record<string, unknown> = { hp: Smartphone, smartphone: Smartphone, tablet: Tablet, wearable: Watch, audio: Headphones, aksesori: Package }

const iconComp = computed(() => {
  const c = (props.category || '').toLowerCase()
  for (const [k, v] of Object.entries(icons)) if (c.includes(k)) return v as object
  return Package as object
})

const boxClass = computed(() => {
  if (props.size === 'detail') return 'aspect-square sm:aspect-[4/3] rounded-2xl'
  if (props.size === 'thumb') return 'size-16 min-w-16 min-h-16 shrink-0 aspect-square rounded-xl'
  return 'aspect-square rounded-t-2xl'
})

// Supabase transforms use the render endpoint, not the raw object endpoint.
// Keep existing query parameters while setting the size for this view.
const displayUrl = computed(() => {
  const url = props.imageUrl || ''
  if (!url || !url.includes('/storage/v1/object/public/')) return url || undefined
  const width = props.size === 'detail' ? 800 : props.size === 'card' ? 480 : 160
  const resized = new URL(url, 'http://localhost')
  resized.pathname = resized.pathname.replace('/storage/v1/object/public/', '/storage/v1/render/image/public/')
  resized.searchParams.set('width', String(width))
  resized.searchParams.set('quality', '70')
  return url.startsWith('/') ? `${resized.pathname}${resized.search}${resized.hash}` : resized.toString()
})

const imageEl = ref<HTMLImageElement | null>(null)
const imageFailed = ref(false)
watch(displayUrl, () => { imageFailed.value = false })

onMounted(() => {
  // Gambar SSR bisa gagal sebelum hydration memasang listener error Vue.
  if (displayUrl.value && imageEl.value?.complete && imageEl.value.naturalWidth === 0) {
    imageFailed.value = true
  }
})
</script>

<template>
  <div :class="['relative flex items-center justify-center overflow-hidden bg-stone-100', boxClass, categoryAccent(category)]">
    <img
      v-if="displayUrl && !imageFailed"
      :key="displayUrl"
      ref="imageEl"
      :src="displayUrl"
      :alt="name"
      :loading="eager ? 'eager' : 'lazy'"
      :fetchpriority="eager ? 'high' : 'auto'"
      decoding="async"
      class="h-full w-full"
      :class="size === 'detail' ? 'object-contain' : 'object-cover'"
      @error="imageFailed = true"
    >
    <div
      v-else
      role="img"
      :aria-label="name.trim() ? `Gambar ${name} tidak tersedia` : 'Gambar produk tidak tersedia'"
      :class="size === 'thumb' ? 'flex size-full items-center justify-center p-2 text-center' : 'flex flex-col items-center gap-1.5 p-4 text-center'"
    >
      <template v-if="size === 'thumb'">
        <component :is="iconComp" class="size-6 opacity-70" />
      </template>
      <template v-else>
        <component :is="iconComp" class="h-8 w-8 opacity-70" />
        <span class="font-display text-lg font-extrabold tracking-tight opacity-60">{{ productInitials(name) }}</span>
        <span class="max-w-full truncate text-[10px] font-medium opacity-60">{{ category }}</span>
      </template>
    </div>
    <slot />
  </div>
</template>
