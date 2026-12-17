<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { api, type KnownChat } from '../api'
import { errorText, t } from '../i18n'
import { isSuperuser } from '../session'

const route = useRoute()
const bot = computed(() => String(route.params.bot))
const chats = ref<KnownChat[]>()
const error = ref('')
const query = ref('')

async function load() {
  chats.value = undefined
  error.value = ''
  try {
    chats.value = (await api.chats(bot.value)).chats
  } catch (err) {
    error.value = errorText(err)
  }
}
watch(bot, load, { immediate: true })

const filtered = computed(() => {
  const q = query.value.trim().toLowerCase().replace(/^@/, '')
  if (!q) return chats.value ?? []
  return (chats.value ?? []).filter(
    (c) =>
      c.title.toLowerCase().includes(q) || c.username?.toLowerCase().includes(q) || String(c.id).includes(q),
  )
})
</script>

<template>
  <div class="page">
    <header class="page-head">
      <h1>{{ isSuperuser ? t('chats.titleAll') : t('chats.title') }}</h1>
      <input v-if="chats && chats.length > 5" v-model="query" class="input search" type="search" :placeholder="t('chats.search')" />
    </header>

    <p v-if="error" class="alert">{{ error }} <button class="btn small" @click="load">{{ t('retry') }}</button></p>
    <p v-else-if="!chats" class="muted">{{ t('loading') }}</p>
    <div v-else-if="chats.length === 0" class="empty panel">
      {{ isSuperuser ? t('chats.emptyAll') : t('chats.empty') }}
    </div>
    <p v-else-if="filtered.length === 0" class="muted">{{ t('chats.noMatch') }}</p>

    <div v-else class="chat-grid">
      <RouterLink v-for="chat in filtered" :key="chat.id" :to="`/b/${bot}/s/${chat.id}`" class="chat-card panel">
        <div class="avatar" :data-type="chat.type">{{ chat.title.slice(0, 1).toUpperCase() }}</div>
        <div class="chat-info">
          <strong class="ellipsis">{{ chat.title }}</strong>
          <span class="muted small">
            {{ t(`type.${chat.type}`) }}<template v-if="chat.username"> · @{{ chat.username }}</template>
          </span>
          <span class="muted small mono">{{ chat.id }}</span>
        </div>
      </RouterLink>
    </div>
  </div>
</template>
