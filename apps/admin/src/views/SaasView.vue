<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { api, type Plan, type PluginRef, type SaasSettings, type SubscriptionItem } from '../api'
import ToggleSwitch from '../components/ToggleSwitch.vue'
import { errorText, locale, t } from '../i18n'
import { isSuperuser, session } from '../session'

const route = useRoute()
const bot = computed(() => String(route.params.bot))

const settings = ref<SaasSettings>()
const plans = ref<Array<Plan & { saved: boolean }>>([])
const plugins = ref<PluginRef[]>([])
const loadError = ref('')

async function load() {
  loadError.value = ''
  try {
    const data = await api.saas()
    settings.value = data.settings
    plans.value = data.plans.map((p) => ({ ...p, saved: true }))
    plugins.value = data.plugins
  } catch (err) {
    loadError.value = errorText(err)
  }
}
onMounted(load)

/* ---------- 设置 ---------- */

const settingsError = ref('')
const settingsSaved = ref(false)
const savingSettings = ref(false)

async function saveSettings() {
  if (!settings.value) return
  savingSettings.value = true
  settingsError.value = ''
  try {
    settings.value = (await api.saveSaasSettings(settings.value)).settings
    session.saas = { enabled: settings.value.enabled }
    settingsSaved.value = true
    setTimeout(() => (settingsSaved.value = false), 2000)
  } catch (err) {
    settingsError.value = errorText(err)
  } finally {
    savingSettings.value = false
  }
}

/* ---------- 套餐 ---------- */

const plansError = ref('')
const plansSaved = ref(false)
const savingPlans = ref(false)

function addPlan() {
  const n = plans.value.length + 1
  plans.value.push({
    id: `plan-${n}`,
    name: '',
    description: '',
    price: '',
    days: 30,
    plugins: 'all',
    saved: false,
  })
}

function removePlan(index: number) {
  const plan = plans.value[index]
  if (plan?.saved && !window.confirm(t('saas.removePlanConfirm', { name: plan.name }))) return
  plans.value.splice(index, 1)
}

function setAll(plan: Plan, all: boolean) {
  plan.plugins = all ? 'all' : []
}

function togglePlugin(plan: Plan, id: string, on: boolean) {
  const list = plan.plugins === 'all' ? [] : [...plan.plugins]
  plan.plugins = on ? [...new Set([...list, id])] : list.filter((p) => p !== id)
}

async function savePlans() {
  savingPlans.value = true
  plansError.value = ''
  try {
    const result = await api.savePlans(plans.value.map(({ saved: _, ...p }) => p))
    plans.value = result.plans.map((p) => ({ ...p, saved: true }))
    settings.value = result.settings
    plansSaved.value = true
    setTimeout(() => (plansSaved.value = false), 2000)
  } catch (err) {
    plansError.value = errorText(err)
  } finally {
    savingPlans.value = false
  }
}

/* ---------- 订阅 ---------- */

const subs = ref<SubscriptionItem[]>()
const subsError = ref('')
async function loadSubs() {
  subs.value = undefined
  subsError.value = ''
  try {
    subs.value = (await api.subscriptions(bot.value)).items
  } catch (err) {
    subsError.value = errorText(err)
  }
}
watch(bot, loadSubs, { immediate: true })

const dateFormat = computed(
  () => new Intl.DateTimeFormat(locale.value, { dateStyle: 'medium', timeStyle: 'short' }),
)
const until = (ms: number | null) => (ms === null ? t('plan.forever') : dateFormat.value.format(ms))
</script>

<template>
  <div class="page">
    <header class="page-head">
      <div>
        <h1>{{ t('saas.title') }}</h1>
        <p class="muted small">{{ t('saas.intro') }}</p>
      </div>
    </header>

    <p v-if="!isSuperuser" class="alert">{{ t('error.forbidden') }}</p>
    <p v-else-if="loadError" class="alert">{{ loadError }} <button class="btn small" @click="load">{{ t('retry') }}</button></p>
    <p v-else-if="!settings" class="muted">{{ t('loading') }}</p>

    <template v-else>
      <section class="panel saas-panel">
        <h2>{{ t('saas.settings') }}</h2>
        <form class="fields" @submit.prevent="saveSettings">
          <div class="field saas-switch">
            <ToggleSwitch v-model="settings.enabled" :label="t('saas.enabled')" />
            <span>{{ t('saas.enabled') }}</span>
          </div>
          <p class="field-hint">{{ t('saas.enabledHint') }}</p>
          <div class="saas-grid">
            <label class="field">
              <span class="field-label">{{ t('saas.freePlan') }}</span>
              <select v-model="settings.freePlan" class="input">
                <option :value="null">{{ t('saas.noFreePlan') }}</option>
                <option v-for="plan in plans.filter((p) => p.saved)" :key="plan.id" :value="plan.id">{{ plan.name }}</option>
              </select>
            </label>
            <label class="field">
              <span class="field-label">{{ t('saas.trialPlan') }}</span>
              <select v-model="settings.trialPlan" class="input">
                <option :value="null">{{ t('saas.noTrial') }}</option>
                <option v-for="plan in plans.filter((p) => p.saved)" :key="plan.id" :value="plan.id">{{ plan.name }}</option>
              </select>
            </label>
            <label class="field">
              <span class="field-label">{{ t('saas.trialDays') }}</span>
              <input v-model.number="settings.trialDays" class="input narrow" type="number" min="1" max="90" />
            </label>
            <label class="field">
              <span class="field-label">{{ t('saas.timezone') }}</span>
              <input v-model="settings.timezone" class="input" type="text" maxlength="64" />
            </label>
          </div>
          <label class="field">
            <span class="field-label">{{ t('saas.contact') }}</span>
            <input v-model="settings.contact" class="input" type="text" maxlength="300" :placeholder="t('saas.contactPlaceholder')" />
          </label>
          <p v-if="settingsError" class="alert">{{ settingsError }}</p>
          <div class="actions">
            <button class="btn primary" type="submit" :disabled="savingSettings">{{ savingSettings ? t('saving') : t('save') }}</button>
            <span v-if="settingsSaved" class="saved">✓ {{ t('saved') }}</span>
          </div>
        </form>
      </section>

      <section class="panel saas-panel">
        <div class="data-toolbar">
          <h2>{{ t('saas.plans') }}</h2>
          <button class="btn" type="button" @click="addPlan">{{ t('saas.addPlan') }}</button>
        </div>
        <p v-if="plans.length === 0" class="muted">{{ t('saas.noPlans') }}</p>
        <div class="plan-cards">
          <article v-for="(plan, i) in plans" :key="i" class="plan-card">
            <div class="saas-grid">
              <label class="field">
                <span class="field-label">{{ t('saas.planId') }}</span>
                <input v-model.trim="plan.id" class="input mono" type="text" maxlength="32" :readonly="plan.saved" />
              </label>
              <label class="field">
                <span class="field-label">{{ t('saas.planName') }}</span>
                <input v-model="plan.name" class="input" type="text" maxlength="32" />
              </label>
              <label class="field">
                <span class="field-label">{{ t('saas.planPrice') }}</span>
                <input v-model="plan.price" class="input" type="text" maxlength="64" :placeholder="t('saas.planPricePlaceholder')" />
              </label>
              <label class="field">
                <span class="field-label">{{ t('saas.planDays') }}</span>
                <input v-model.number="plan.days" class="input narrow" type="number" min="1" max="3650" />
              </label>
            </div>
            <label class="field">
              <span class="field-label">{{ t('saas.planDescription') }}</span>
              <textarea v-model="plan.description" class="input" rows="2" maxlength="500" />
            </label>
            <div class="field">
              <span class="field-label">{{ t('saas.planPlugins') }}</span>
              <label class="check">
                <input type="checkbox" :checked="plan.plugins === 'all'" @change="setAll(plan, ($event.target as HTMLInputElement).checked)" />
                {{ t('saas.allPlugins') }}
              </label>
              <div v-if="plan.plugins !== 'all'" class="plugin-checks">
                <label v-for="p in plugins" :key="p.id" class="check">
                  <input
                    type="checkbox"
                    :checked="plan.plugins.includes(p.id)"
                    @change="togglePlugin(plan, p.id, ($event.target as HTMLInputElement).checked)"
                  />
                  {{ p.name }}
                </label>
              </div>
            </div>
            <button class="btn small danger" type="button" @click="removePlan(i)">{{ t('saas.removePlan') }}</button>
          </article>
        </div>
        <p v-if="plansError" class="alert">{{ plansError }}</p>
        <div class="actions">
          <button class="btn primary" type="button" :disabled="savingPlans" @click="savePlans">
            {{ savingPlans ? t('saving') : t('saas.savePlans') }}
          </button>
          <span v-if="plansSaved" class="saved">✓ {{ t('saved') }}</span>
        </div>
      </section>

      <section class="panel saas-panel">
        <h2>{{ t('saas.subscriptions') }}</h2>
        <p v-if="subsError" class="alert">{{ subsError }}</p>
        <p v-else-if="!subs" class="muted">{{ t('loading') }}</p>
        <p v-else-if="subs.length === 0" class="muted">{{ t('saas.noSubscriptions') }}</p>
        <div v-else class="data-scroll">
          <table class="data-table">
            <thead>
              <tr>
                <th>{{ t('saas.chat') }}</th>
                <th>{{ t('saas.plan') }}</th>
                <th>{{ t('saas.expires') }}</th>
                <th>{{ t('saas.status') }}</th>
                <th>{{ t('saas.by') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="item in subs" :key="item.chat.id">
                <td><RouterLink :to="`/b/${bot}/s/${item.chat.id}/plan`">{{ item.chat.title }}</RouterLink></td>
                <td>{{ item.plan?.name ?? item.subscription.planId }}</td>
                <td class="nowrap">{{ until(item.subscription.expiresAt) }}</td>
                <td>
                  <span class="tag" :class="{ accent: item.active }">
                    {{ item.active ? t('saas.active') : t('saas.expired') }}
                  </span>
                  <span v-if="item.subscription.source === 'trial'" class="tag">{{ t('saas.trial') }}</span>
                </td>
                <td>{{ item.subscription.by.name }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </template>
  </div>
</template>
