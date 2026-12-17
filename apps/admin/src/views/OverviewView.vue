<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { api, type Overview } from '../api'
import { duration, errorText, t } from '../i18n'
import { botLabel } from '../session'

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
