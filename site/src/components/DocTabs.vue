<script setup lang="ts">
import { JokiTabs, useSyncedChoice } from "joki-ui";
import { shallowRef } from "vue";
import { tabChoiceKey } from "../lib/tab-choice.ts";

const props = defineProps<{ readonly syncKey?: string }>();
const choice = props.syncKey === undefined ? shallowRef<string>() : useSyncedChoice(tabChoiceKey(props.syncKey));
</script>

<template>
  <div class="tabs" :data-sync-key="props.syncKey">
    <JokiTabs v-model="choice"><slot /></JokiTabs>
  </div>
</template>
