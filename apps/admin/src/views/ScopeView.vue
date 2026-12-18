<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { api, type KnownChat, type PluginItem } from '../api'
import ChatHeader from '../components/ChatHeader.vue'
import ConfigPanel from '../components/ConfigPanel.vue'
import ToggleSwitch from '../components/ToggleSwitch.vue'
import { errorText, t } from '../i18n'

const route = useRoute()
const router = useRouter()
const bot = computed(() => String(route.params.bot))
const scope = computed(() => String(route.params.scope))
const isGlobal = computed(() => scope.value === 'global')

const chat = ref<KnownChat | null>(null)
const plugins = ref<PluginItem[]>()
const error = ref('')
const toggleError = ref('')
const busy = ref(new Set<string>())

async function load() {
  plugins.value = undefined
  error.value = ''
  try {
    const result = await api.plugins(bot.value, scope.value)
    chat.value = result.chat
    plugins.value = result.plugins
  } catch (err) {
    error.value = errorText(err)
  }
}
watch([bot, scope], load, { immediate: true })

const available = computed(() => (plugins.value ?? []).filter((p) => p.inScope))
const unavailable = computed(() => (plugins.value ?? []).filter((p) => !p.inScope))
const selected = computed(() => available.value.find((p) => p.id === route.query.plugin && p.configurable))

function select(plugin: PluginItem) {
  if (plugin.configurable) void router.replace({ query: { plugin: plugin.id } })
}

async function toggle(plugin: PluginItem, enabled: boolean) {
  toggleError.value = ''
  busy.value.add(plugin.id)
  const before = plugin.enabled
  plugin.enabled = enabled
  try {
    await api.setEnabled(bot.value, scope.value, plugin.id, enabled)
  } catch (err) {
    plugin.enabled = before
    toggleError.value = errorText(err)
  } finally {
    busy.value.delete(plugin.id)
  }
}
</script>

<template>
  <div class="page">
    <header v-if="isGlobal" class="page-head">
      <div>
        <h1>{{ t('global') }}</h1>
        <p class="muted">{{ t('scope.globalHint') }}</p>
      </div>
    </header>
    <ChatHeader v-else :bot="bot" :chat="chat" />

    <p v-if="error" class="alert">{{ error }} <button class="btn small" @click="load">{{ t('retry') }}</button></p>
    <p v-else-if="!plugins" class="muted">{{ t('loading') }}</p>

    <div v-else class="scope-layout">
      <section class="panel plugin-list">
        <h2 class="panel-title">{{ t('scope.plugins') }}</h2>
        <p v-if="toggleError" class="alert">{{ toggleError }}</p>
        <ul>
          <li
            v-for="plugin in available"
            :key="plugin.id"
            class="plugin-row"
            :class="{ active: selected?.id === plugin.id, clickable: plugin.configurable, off: plugin.enabled === false }"
            @click="select(plugin)"
          >
            <div class="plugin-text">
              <strong>{{ plugin.name }}</strong>
              <span class="muted small">{{ plugin.description || plugin.id }}</span>
            </div>
            <span v-if="plugin.configurable" class="chevron" aria-hidden="true">›</span>
            <span v-if="plugin.allowed === false" class="tag" :title="t('scope.lockedHint')">🔒 {{ t('scope.locked') }}</span>
            <ToggleSwitch
              v-else-if="plugin.enabled !== null"
              :model-value="plugin.enabled"
              :disabled="busy.has(plugin.id)"
              :label="plugin.enabled ? t('scope.enabled') : t('scope.disabled')"
              @click.stop
              @update:model-value="toggle(plugin, $event)"
            />
          </li>
        </ul>
        <details v-if="unavailable.length" class="unavailable">
          <summary class="muted small">{{ t('scope.notInScope') }}（{{ unavailable.length }}）</summary>
          <ul>
            <li v-for="plugin in unavailable" :key="plugin.id" class="plugin-row off">
              <div class="plugin-text">
                <strong>{{ plugin.name }}</strong>
                <span class="muted small">{{ plugin.description || plugin.id }}</span>
              </div>
            </li>
          </ul>
        </details>
      </section>

      <ConfigPanel v-if="selected" :key="`${scope}:${selected.id}`" :bot="bot" :scope="scope" :plugin="selected" />
      <section v-else class="panel empty">{{ t('scope.pickPlugin') }}</section>
    </div>
  </div>
</template>
