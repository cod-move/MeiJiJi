<script setup lang="ts">
import { computed, watchEffect } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { api } from './api'
import { locale, setLocale, t } from './i18n'
import { botLabel, clearSession, isSuperuser, session } from './session'

const route = useRoute()
const router = useRouter()

const botId = computed(() => (typeof route.params.bot === 'string' ? route.params.bot : session.bots[0]?.id))
const currentBot = computed(() => session.bots.find((b) => b.id === botId.value))
/** 群设置页属于“群组”栏目 */
const inChat = computed(() => typeof route.params.scope === 'string' && route.params.scope !== 'global')

// 会话加载前还不知道平台名称，保持 index.html 里的标题，避免先闪一下默认名称
watchEffect(() => {
  if (session.loaded) document.title = t('appName', { name: session.site.name })
})

function switchBot(event: Event) {
  void router.push(`/b/${(event.target as HTMLSelectElement).value}/chats`)
}

async function logout() {
  await api.logout().catch(() => {})
  clearSession()
  await router.replace('/login')
}
</script>

<template>
  <div class="app">
    <header v-if="session.user" class="topbar">
      <RouterLink to="/" class="brand">
        <svg viewBox="0 0 32 32" aria-hidden="true">
          <rect width="32" height="32" rx="8" fill="currentColor" />
          <path d="M7 15.5 24 9l-3 15-5.5-4-3 3 .5-4.5L20 12l-9 6z" fill="#fff" />
        </svg>
        <span>{{ t('appName', { name: session.site.name }) }}</span>
      </RouterLink>
      <select v-if="session.bots.length > 1" class="bot-select" :value="botId" @change="switchBot">
        <option v-for="bot in session.bots" :key="bot.id" :value="bot.id">{{ botLabel(bot) }}</option>
      </select>
      <span v-else-if="currentBot" class="bot-name">{{ botLabel(currentBot) }}</span>
      <nav v-if="botId" class="nav">
        <RouterLink :to="`/b/${botId}/chats`" :class="{ 'router-link-active': inChat }">{{ t('chats') }}</RouterLink>
        <template v-if="isSuperuser">
          <RouterLink :to="`/b/${botId}/s/global`">{{ t('global') }}</RouterLink>
          <RouterLink :to="`/b/${botId}/plugins`">{{ t('plugins') }}</RouterLink>
          <RouterLink :to="`/b/${botId}/saas`">{{ t('saas.nav') }}</RouterLink>
          <RouterLink :to="`/b/${botId}/overview`">{{ t('overview') }}</RouterLink>
        </template>
      </nav>
      <div class="spacer" />
      <button class="btn ghost small" @click="setLocale(locale === 'zh-CN' ? 'en' : 'zh-CN')">
        {{ locale === 'zh-CN' ? 'EN' : '中文' }}
      </button>
      <span class="user">
        {{ session.user.name }}
        <span v-if="isSuperuser" class="tag accent">{{ t('superuser') }}</span>
      </span>
      <button class="btn ghost small" @click="logout">{{ t('logout') }}</button>
    </header>
    <main class="main">
      <RouterView />
    </main>
  </div>
</template>
