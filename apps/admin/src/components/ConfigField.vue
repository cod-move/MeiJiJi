<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { ConfigField } from '../api'
import { t } from '../i18n'
import RichMessageEditor from './RichMessageEditor.vue'
import ToggleSwitch from './ToggleSwitch.vue'

const props = defineProps<{ field: ConfigField; modelValue: unknown; error?: string; bot?: string }>()
const emit = defineEmits<{ 'update:modelValue': [value: unknown]; jsonError: [message: string] }>()

const types = computed(() => (Array.isArray(props.field.type) ? props.field.type : [props.field.type]))
const kind = computed(() => {
  if (props.field.widget === 'rich-message') return 'rich'
  if (props.field.enum) return 'enum'
  if (types.value.includes('boolean')) return 'boolean'
  if (types.value.includes('integer') || types.value.includes('number')) return 'number'
  if (types.value.includes('string')) {
    const max = props.field.maxLength
    return max === undefined || max > 120 ? 'textarea' : 'text'
  }
  return 'json'
})

const hint = computed(() => {
  const { minimum, maximum, maxLength } = props.field
  if (minimum !== undefined && maximum !== undefined) return t('config.range', { min: minimum, max: maximum })
  if (maxLength !== undefined) return t('config.maxLength', { max: maxLength })
  return ''
})

// JSON 类型（数组、对象）用文本框编辑，解析成功才更新
const jsonText = ref('')
watch(
  () => props.modelValue,
  (value) => {
    if (kind.value !== 'json') return
    try {
      if (JSON.stringify(JSON.parse(jsonText.value)) === JSON.stringify(value)) return
    } catch {}
    jsonText.value = JSON.stringify(value ?? null, null, 2)
  },
  { immediate: true },
)

function onJson(text: string) {
  jsonText.value = text
  try {
    emit('update:modelValue', JSON.parse(text))
    emit('jsonError', '')
  } catch {
    emit('jsonError', t('config.invalidJson'))
  }
}

function onNumber(text: string) {
  emit('update:modelValue', text.trim() === '' ? '' : Number(text))
}

const enumLabel = (v: unknown) => (typeof v === 'string' ? (props.field.labels?.[v] ?? v) : JSON.stringify(v))
</script>

<template>
  <div class="field-input" :class="{ invalid: error }">
    <RichMessageEditor
      v-if="kind === 'rich'"
      :bot="bot"
      :model-value="modelValue"
      @update:model-value="emit('update:modelValue', $event)"
    />
    <ToggleSwitch
      v-else-if="kind === 'boolean'"
      :model-value="modelValue === true"
      :label="field.key"
      @update:model-value="emit('update:modelValue', $event)"
    />
    <select
      v-else-if="kind === 'enum'"
      class="input"
      :value="JSON.stringify(modelValue)"
      @change="emit('update:modelValue', JSON.parse(($event.target as HTMLSelectElement).value))"
    >
      <option v-for="option in field.enum" :key="JSON.stringify(option)" :value="JSON.stringify(option)">
        {{ enumLabel(option) }}
      </option>
    </select>
    <input
      v-else-if="kind === 'number'"
      class="input narrow"
      type="number"
      :min="field.minimum"
      :max="field.maximum"
      :step="types.includes('integer') ? 1 : 'any'"
      :value="modelValue"
      @input="onNumber(($event.target as HTMLInputElement).value)"
    />
    <input
      v-else-if="kind === 'text'"
      class="input"
      type="text"
      :maxlength="field.maxLength"
      :value="modelValue ?? ''"
      @input="emit('update:modelValue', ($event.target as HTMLInputElement).value)"
    />
    <textarea
      v-else-if="kind === 'textarea'"
      class="input"
      rows="4"
      :maxlength="field.maxLength"
      :value="String(modelValue ?? '')"
      @input="emit('update:modelValue', ($event.target as HTMLTextAreaElement).value)"
    />
    <textarea
      v-else
      class="input mono"
      rows="4"
      spellcheck="false"
      :value="jsonText"
      @input="onJson(($event.target as HTMLTextAreaElement).value)"
    />
    <p v-if="error" class="field-error">{{ error }}</p>
    <p v-else-if="hint" class="field-hint">{{ hint }}</p>
  </div>
</template>
