<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { api, type SessionUser } from '../api'
import { t } from '../i18n'
import { loadSession, session } from '../session'

const route = useRoute()
const router = useRouter()
const busy = ref(false)
const error = ref('')
const widget = computed(() => session.login.widget)

/** 登录后回到原来想去的页面 */
function target() {
  const next = route.query.next
  return typeof next === 'string' && next.startsWith('/') && !next.startsWith('/login') ? next : '/'
}

async function finish(
  login: Promise<{ user: SessionUser }>,
  failure: 'login.invalidToken' | 'login.invalidWidget',
) {
  busy.value = true
  error.value = ''
  try {
    await login
    await loadSession()
    await router.replace(target())
  } catch {
    error.value = t(failure)
  } finally {
    busy.value = false
  }
}

onMounted(async () => {
  const token = route.query.token
  if (typeof token === 'string' && token) {
    // 先把令牌从地址栏去掉，避免留在浏览器历史里
    await router.replace({ path: '/login', query: route.query.next ? { next: route.query.next } : {} })
    await finish(api.loginWithToken(token), 'login.invalidToken')
  } else if (session.user) {
    await router.replace(target())
  }
})

let script: Promise<void> | undefined
function loadWidgetScript(): Promise<void> {
  if (window.Telegram?.Login) return Promise.resolve()
  script ??= new Promise<void>((resolve, reject) => {
    const el = document.createElement('script')
    el.src = 'https://telegram.org/js/telegram-widget.js?22'
    el.async = true
    el.onload = () => resolve()
    el.onerror = () => {
      script = undefined
      reject(new Error('load failed'))
    }
    document.head.append(el)
  })
  return script
}

async function loginWithTelegram() {
  const info = widget.value
  if (!info) return
  error.value = ''
  try {
    await loadWidgetScript()
  } catch {
    error.value = t('login.widgetFailed')
    return
  }
  window.Telegram?.Login.auth({ bot_id: info.botId, request_access: false }, (user) => {
    if (user) void finish(api.loginWithWidget(user), 'login.invalidWidget')
  })
}
</script>

<template>
  <div class="login">
    <div class="login-card panel">
      <svg class="login-logo" viewBox="0 0 32 32" aria-hidden="true">
        <rect width="32" height="32" rx="8" fill="currentColor" />
        <path d="M7 15.5 24 9l-3 15-5.5-4-3 3 .5-4.5L20 12l-9 6z" fill="#fff" />
      </svg>
      <h1>{{ t('login.title', { name: session.site.name }) }}</h1>
      <p class="muted">{{ t('login.subtitle') }}</p>

      <p v-if="busy" class="muted">{{ t('login.checking') }}</p>
      <p v-if="error" class="alert">{{ error }}</p>

      <template v-if="widget">
        <button class="btn telegram" :disabled="busy" @click="loginWithTelegram">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M2.5 11.2 20.6 4c.8-.3 1.6.4 1.3 1.3l-3.1 14.4c-.2.9-1.3 1.3-2 .7l-4.6-3.4-2.3 2.2c-.3.3-.8.1-.8-.3l.2-3.4 7.6-6.9c.3-.3 0-.7-.4-.5l-9.4 5.9-3.9-1.2c-.8-.3-.8-1.4 0-1.6z"/></svg>
          {{ t('login.widget') }}
        </button>
        <p class="muted small">{{ t('login.widgetHint', { bot: widget.username }) }}</p>
        <div class="divider"><span>{{ t('login.or') }}</span></div>
      </template>

      <p>{{ t('login.command') }}</p>
      <div class="bot-links">
        <a
          v-for="bot in session.login.bots"
          :key="bot"
          class="btn ghost"
          :href="`https://t.me/${bot}?start=admin`"
          target="_blank"
          rel="noopener noreferrer"
        >
          @{{ bot }}
        </a>
      </div>
    </div>
  </div>
</template>
