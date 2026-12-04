<script setup lang="ts">
import type { ToolPurpose } from './registryModel'

defineProps<{ items: ToolPurpose[]; open?: boolean }>()
</script>

<template>
  <details v-if="items.length" class="ability-members" :open="open">
    <summary>查看工具</summary>
    <ul class="tool-purposes">
      <li v-for="item in items" :key="item.id">
        <strong>{{ item.title }}</strong>
        <code v-if="item.title !== item.id">{{ item.id }}</code>
        <p>{{ item.description }}</p>
      </li>
    </ul>
  </details>
</template>
