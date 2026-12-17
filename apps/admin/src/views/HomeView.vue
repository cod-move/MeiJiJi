<script setup lang="ts">
import { onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { session } from '../session'

const router = useRouter()
onMounted(() => {
  const bot = session.bots[0]
  if (bot) void router.replace(`/b/${bot.id}/chats`)
})
</script>

<template>
  <p class="muted">…</p>
</template>
