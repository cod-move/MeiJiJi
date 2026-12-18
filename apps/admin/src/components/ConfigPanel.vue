<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { ApiError, api, type ConfigView, type PluginItem } from '../api'
import { errorText, t } from '../i18n'
import ConfigField from './ConfigField.vue'

const props = defineProps<{ bot: string; scope: string; plugin: PluginItem }>()

const view = ref<ConfigView>()
const loadError = ref('')
const draft = reactive<Record<string, unknown>>({})
/** 要恢复默认的配置项 */
const unset = reactive(new Set<string>())
const errors = reactive<Record<string, string>>({})
const jsonErrors = reactive<Record<string, string>>({})
const formError = ref('')
const saving = ref(false)
const savedAt = ref(0)

const clone = <T>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)))
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

function reset(next: ConfigView) {
  view.value = next
  for (const key of Object.keys(draft)) delete draft[key]
  for (const field of next.fields) draft[field.key] = clone(next.values[field.key])
  unset.clear()
  for (const key of Object.keys(errors)) delete errors[key]
  for (const key of Object.keys(jsonErrors)) delete jsonErrors[key]
  formError.value = ''
}

async function load() {
  loadError.value = ''
  try {
    reset(await api.config(props.bot, props.scope, props.plugin.id))
  } catch (err) {
    loadError.value = errorText(err)
  }
}
onMounted(load)

const changed = computed(() =>
  (view.value?.fields ?? [])
    .map((f) => f.key)
    .filter((key) => !unset.has(key) && !same(draft[key], view.value?.values[key])),
)
const hasChanges = computed(() => changed.value.length > 0 || unset.size > 0)
const blocked = computed(() => Object.values(jsonErrors).some(Boolean))

function edit(key: string, value: unknown) {
  draft[key] = value
  unset.delete(key)
  delete errors[key]
}

function resetField(key: string) {
  unset.add(key)
  draft[key] = clone(view.value?.inherited[key])
  delete errors[key]
  jsonErrors[key] = ''
}

function status(key: string) {
  if (!unset.has(key) && view.value?.overridden.includes(key)) return 'overridden'
  return 'inherited'
}

const inheritedLabel = computed(() =>
  props.scope === 'global' ? t('config.inheritedDefault') : t('config.inheritedGlobal'),
)

/** 先在页面上检查常见的错误（范围、长度、整数），提示更友好；其余交给服务端校验 */
function validate(): boolean {
  let ok = true
  for (const field of view.value?.fields ?? []) {
    if (!changed.value.includes(field.key)) continue
    const value = draft[field.key]
    const types = Array.isArray(field.type) ? field.type : [field.type]
    let message = ''
    if (types.includes('integer') || types.includes('number')) {
      const { minimum: min, maximum: max } = field
      if (typeof value !== 'number' || Number.isNaN(value)) message = t('config.notNumber')
      else if (types.includes('integer') && !Number.isInteger(value)) message = t('config.notInteger')
      else if ((min !== undefined && value < min) || (max !== undefined && value > max)) {
        message = t('config.range', { min: min ?? '-∞', max: max ?? '∞' })
      }
    } else if (typeof value === 'string' && field.maxLength !== undefined && value.length > field.maxLength) {
      message = t('config.maxLength', { max: field.maxLength })
    }
    if (message) {
      errors[field.key] = message
      ok = false
    }
  }
  if (!ok) formError.value = t('config.invalid')
  return ok
}

async function save() {
  if (!view.value || !hasChanges.value || blocked.value) return
  formError.value = ''
  if (!validate()) return
  saving.value = true
  try {
    const set = Object.fromEntries(changed.value.map((key) => [key, draft[key]]))
    reset(await api.updateConfig(props.bot, props.scope, props.plugin.id, set, [...unset]))
    savedAt.value = Date.now()
    setTimeout(() => {
      if (Date.now() - savedAt.value >= 2000) savedAt.value = 0
    }, 2100)
  } catch (err) {
    if (err instanceof ApiError && err.code === 'invalid_config') {
      formError.value = t('config.invalid')
      for (const issue of (err.data.issues as Array<{ path: string[]; message: string }>) ?? []) {
        const key = issue.path[0]
        if (key) errors[key] = issue.message
      }
    } else formError.value = errorText(err)
  } finally {
    saving.value = false
  }
}

const show = (v: unknown) => (typeof v === 'string' ? v || '""' : JSON.stringify(v))
</script>

<template>
  <section class="panel config-panel">
    <header class="panel-head">
      <div>
        <h2>{{ t('config.title', { plugin: plugin.name }) }}</h2>
        <p class="muted mono small">{{ plugin.id }} · v{{ plugin.version }}</p>
      </div>
    </header>

    <p v-if="loadError" class="alert">{{ loadError }} <button class="btn small" @click="load">{{ t('retry') }}</button></p>
    <p v-else-if="!view" class="muted">{{ t('loading') }}</p>
    <p v-else-if="view.fields.length === 0" class="muted">{{ t('config.none') }}</p>

    <form v-else class="fields" novalidate @submit.prevent="save">
      <div v-for="field in view.fields" :key="field.key" class="field">
        <div class="field-label">
          <label>{{ field.description || field.key }}</label>
          <code v-if="field.description" class="key">{{ field.key }}</code>
          <span class="spacer" />
          <template v-if="status(field.key) === 'overridden'">
            <span class="tag accent">{{ t('config.overridden') }}</span>
            <button
              type="button"
              class="btn link small"
              :title="t('config.resetTo', { value: show(view.inherited[field.key]) })"
              @click="resetField(field.key)"
            >
              {{ t('config.reset') }}
            </button>
          </template>
          <span v-else class="tag">{{ inheritedLabel }}</span>
        </div>
        <ConfigField
          :field="field"
          :bot="bot"
          :model-value="draft[field.key]"
          :error="errors[field.key] || jsonErrors[field.key]"
          @update:model-value="edit(field.key, $event)"
          @json-error="jsonErrors[field.key] = $event"
        />
      </div>

      <p v-if="formError" class="alert">{{ formError }}</p>
      <div class="actions">
        <button type="submit" class="btn primary" :disabled="!hasChanges || saving || blocked">
          {{ saving ? t('saving') : t('save') }}
        </button>
        <button v-if="hasChanges" type="button" class="btn ghost" @click="view && reset(view)">{{ t('cancel') }}</button>
        <span v-if="savedAt" class="saved">✓ {{ t('saved') }}</span>
      </div>
    </form>
  </section>
</template>
