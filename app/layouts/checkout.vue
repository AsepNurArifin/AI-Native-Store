<script setup lang="ts">
const { settings, pending: settingsPending } = useStoreSettings()
useHead({ meta: [{ name: 'theme-color', content: '#091a2d' }] })
</script>

<template>
  <div class="storefront-shell min-h-screen flex flex-col bg-[#f4f6f9]">
    <header class="store-header storefront-dark border-b border-white/10">
      <div class="store-container store-masthead flex items-center justify-between py-3">
        <NuxtLink to="/" class="store-logo flex items-center gap-3" :aria-label="`${settings.store_name}, kembali ke beranda`">
          <img src="/logo.jpeg" alt="" width="40" height="40" class="rounded-lg object-contain">
          <span :aria-busy="settingsPending" class="flex flex-col">
            <span v-if="settingsPending" class="store-skeleton inline-block h-5 w-28" aria-hidden="true" />
            <template v-else><span class="font-bold text-white tracking-tight">{{ settings.store_name }}</span></template>
            <small class="text-xs text-amber-400 font-medium">Checkout Resmi</small>
          </span>
        </NuxtLink>
        <nav aria-label="Navigasi checkout" class="flex items-center gap-3">
          <NuxtLink to="/" class="inline-flex items-center gap-1.5 text-xs text-stone-300 hover:text-white transition-colors py-1.5 px-3 rounded-lg hover:bg-white/5 border border-white/10">
            ← Kembali ke katalog
          </NuxtLink>
        </nav>
      </div>
    </header>

    <main class="store-container store-main flex-1 py-6">
      <slot />
    </main>
  </div>
</template>
