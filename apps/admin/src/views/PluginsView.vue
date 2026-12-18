<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { api, type MarketItem, type PluginList } from '../api'
import { errorText, t } from '../i18n'

const list = ref<PluginList>()
const listError = ref('')

const query = ref('')
const results = ref<MarketItem[]>()
const total = ref(0)
const searching = ref(false)
const searchError = ref('')
const copied = ref('')

const sorted = computed(() =>
  [...(list.value?.plugins ?? [])].sort(
    (a, b) => Number(a.package !== null) - Number(b.package !== null) || a.id.localeCompare(b.id),
  ),
)

async function load() {
  listError.value = ''
  try {
    list.value = await api.installedPlugins()
    if (list.value.search) await search()
  } catch (err) {
    listError.value = errorText(err)
  }
}

async function search(more = false) {
  searching.value = true
  searchError.value = ''
  try {
    const from = more ? (results.value?.length ?? 0) : 0
    const res = await api.market(query.value.trim(), from)
    results.value = more ? [...(results.value ?? []), ...res.items] : res.items
    total.value = res.total
  } catch (err) {
    searchError.value = errorText(err)
  } finally {
    searching.value = false
  }
}

const installCommand = (name: string) => `pnpm meijiji add ${name}`

async function copy(name: string) {
  try {
    await navigator.clipboard.writeText(installCommand(name))
    copied.value = name
    setTimeout(() => {
      if (copied.value === name) copied.value = ''
    }, 2000)
  } catch {
    // 非 https 页面可能不能写剪贴板，命令本身已经显示在页面上
  }
}

const shortDate = (iso?: string) => (iso ? iso.slice(0, 10) : '')

onMounted(load)
</script>

<template>
  <div class="page">
    <header class="page-head"><h1>{{ t('plugins') }}</h1></header>
    <p v-if="listError" class="alert">{{ listError }} <button class="btn small" @click="load">{{ t('retry') }}</button></p>
    <p v-else-if="!list" class="muted">{{ t('loading') }}</p>
    <template v-else>
      <section class="panel">
        <h2 class="panel-title">{{ t('plugins.installed') }}（{{ list.plugins.length }}）</h2>
        <table class="table">
          <tbody>
            <tr v-for="plugin in sorted" :key="plugin.id">
              <td>
                <strong>{{ plugin.name }}</strong>
                <div class="muted small">{{ plugin.description }}</div>
                <div v-if="plugin.package" class="muted small mono">
                  {{ t('plugins.uninstall', { command: `pnpm meijiji remove ${plugin.package}` }) }}
                </div>
              </td>
              <td class="mono muted">{{ plugin.id }}</td>
              <td>
                <span class="tag" :class="{ accent: plugin.package }">
                  {{ plugin.package ? t('plugins.npm') : t('plugins.builtin') }}
                </span>
              </td>
              <td class="mono muted right">v{{ plugin.version }}</td>
            </tr>
          </tbody>
        </table>
      </section>

      <section class="panel market">
        <div class="panel-head">
          <h2>{{ t('plugins.market') }}</h2>
          <p class="muted small">{{ t('plugins.marketHint', { keyword: list.keyword }) }}</p>
          <p class="muted small">⚠️ {{ t('plugins.trust') }}</p>
        </div>
        <p v-if="!list.search" class="muted">{{ t('plugins.marketOff') }}</p>
        <template v-else>
          <form class="market-search" @submit.prevent="search()">
            <input
              v-model="query"
              class="input market-query"
              type="search"
              maxlength="100"
              :placeholder="t('plugins.searchPlaceholder')"
            />
            <button class="btn primary market-submit" type="submit" :disabled="searching">{{ t('plugins.search') }}</button>
          </form>
          <p v-if="searchError" class="alert">{{ searchError }}</p>
          <p v-else-if="!results" class="muted">{{ t('loading') }}</p>
          <p v-else-if="results.length === 0" class="empty">{{ t('plugins.noResults') }}</p>
          <template v-else>
            <p class="muted small">{{ t('plugins.total', { n: total }) }}</p>
            <ul class="market-list">
              <li v-for="item in results" :key="item.name" class="market-item">
                <div class="market-text">
                  <div>
                    <a v-if="item.links.npm" :href="item.links.npm" target="_blank" rel="noopener noreferrer">
                      <strong>{{ item.name }}</strong>
                    </a>
                    <strong v-else>{{ item.name }}</strong>
                    <span class="muted small mono"> v{{ item.version }}</span>
                    <span v-if="item.installed" class="tag accent">{{ t('plugins.installedTag') }}</span>
                  </div>
                  <span v-if="item.description" class="small">{{ item.description }}</span>
                  <span class="muted small">
                    <template v-if="item.publisher">{{ item.publisher }} · </template>{{ shortDate(item.date) }}
                    <template v-if="item.links.repository">
                      ·
                      <a :href="item.links.repository" target="_blank" rel="noopener noreferrer">repo</a>
                    </template>
                  </span>
                </div>
                <div v-if="!item.installed" class="market-install">
                  <code class="mono small">{{ installCommand(item.name) }}</code>
                  <button class="btn small" type="button" @click="copy(item.name)">
                    {{ copied === item.name ? t('plugins.copied') : t('plugins.copy') }}
                  </button>
                </div>
              </li>
            </ul>
            <button
              v-if="results.length < total"
              class="btn"
              type="button"
              :disabled="searching"
              @click="search(true)"
            >
              {{ t('plugins.more') }}
            </button>
          </template>
        </template>
      </section>
    </template>
  </div>
</template>
