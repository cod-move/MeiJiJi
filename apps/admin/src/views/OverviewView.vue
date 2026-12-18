<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { api, type Overview } from '../api'
import { duration, errorText, t } from '../i18n'
import { botLabel, session } from '../session'

const route = useRoute()
const bot = computed(() => String(route.params.bot))
const data = ref<Overview>()
const error = ref('')

async function load() {
  data.value = undefined
  error.value = ''
  try {
    data.value = await api.overview(bot.value)
  } catch (err) {
    error.value = errorText(err)
  }
}
watch(bot, load, { immediate: true })

/* 平台名称 */
const NAME_MAX = 32
const DEFAULT_NAME = 'MeiJiJi'
const siteName = ref(session.site.name)
const siteBusy = ref(false)
const siteError = ref('')
const siteSaved = ref(false)
const siteDirty = computed(() => siteName.value.trim() !== session.site.name)

async function saveSite() {
  siteBusy.value = true
  siteError.value = ''
  siteSaved.value = false
  try {
    const { site } = await api.setSiteName(siteName.value)
    session.site = site
    siteName.value = site.name
    siteSaved.value = true
  } catch (err) {
    siteError.value = errorText(err)
  } finally {
    siteBusy.value = false
  }
}
</script>

<template>
  <div class="page">
    <header class="page-head"><h1>{{ t('overview') }}</h1></header>
    <p v-if="error" class="alert">{{ error }} <button class="btn small" @click="load">{{ t('retry') }}</button></p>
    <p v-else-if="!data" class="muted">{{ t('loading') }}</p>
    <template v-else>
      <div class="stats">
        <div class="panel stat">
          <span class="muted small">{{ t('overview.bot') }}</span>
          <strong class="stat-value">{{ botLabel(data.bot) }}</strong>
          <span class="muted small">{{ t('overview.mode') }}：{{ t(`overview.${data.mode}`) }}</span>
        </div>
        <div class="panel stat">
          <span class="muted small">{{ t('overview.uptime') }}</span>
          <strong class="stat-value">{{ data.startedAt ? duration(Date.now() - data.startedAt) : t('overview.notStarted') }}</strong>
        </div>
        <div class="panel stat">
          <span class="muted small">{{ t('overview.chats') }}</span>
          <strong class="stat-value">{{ data.chats }}</strong>
        </div>
        <div class="panel stat">
          <span class="muted small">{{ t('overview.ai') }}</span>
          <strong class="stat-value ellipsis">{{ data.ai.model ?? t('overview.aiOff') }}</strong>
        </div>
      </div>
      <section class="panel site-panel">
        <div class="panel-head">
          <h2>{{ t('site.title') }}</h2>
          <p class="muted small">{{ t('site.hint') }}</p>
        </div>
        <form class="site-form" @submit.prevent="saveSite">
          <label for="site-name">{{ t('site.name') }}</label>
          <div class="site-row">
            <input
              id="site-name"
              v-model="siteName"
              class="input"
              :placeholder="DEFAULT_NAME"
              @input="siteSaved = false"
            />
            <button class="btn primary" type="submit" :disabled="siteBusy || !siteDirty">
              {{ siteBusy ? t('saving') : t('save') }}
            </button>
          </div>
          <p class="muted small">{{ t('site.nameHint', { max: NAME_MAX, default: DEFAULT_NAME }) }}</p>
          <p v-if="siteError" class="alert">{{ siteError }}</p>
          <p v-else-if="siteSaved" class="ok small">{{ t('saved') }}</p>
        </form>
      </section>
      <section class="panel">
        <h2 class="panel-title">{{ t('overview.plugins') }}（{{ data.plugins.length }}）</h2>
        <table class="table">
          <tbody>
            <tr v-for="plugin in data.plugins" :key="plugin.id">
              <td>{{ plugin.name }}</td>
              <td class="mono muted">{{ plugin.id }}</td>
              <td class="mono muted right">v{{ plugin.version }}</td>
            </tr>
          </tbody>
        </table>
      </section>
    </template>
  </div>
</template>
