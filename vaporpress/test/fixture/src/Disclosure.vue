<script setup lang="ts" vapor>
import { ref } from "vue";

const open = ref(false);
</script>

<template>
  <button type="button" class="disclose" @click="open = !open">Disclose</button>
  <div v-if="open" class="disclosure"><slot /></div>
</template>
