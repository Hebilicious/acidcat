<script setup lang="ts" vapor>
import { onMounted, ref, useId } from "vue";

const id = useId();
const hydrated = ref(false);
onMounted(() => (hydrated.value = true));
</script>

<template>
  <p class="id-card" :id="id" :data-hydrated="hydrated || undefined">{{ id }}</p>
</template>
