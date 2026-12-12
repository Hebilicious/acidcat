<script setup lang="ts">
import { JokiTabs, useSyncedChoice } from "joki-ui";
import { nextTick, onMounted, shallowRef } from "vue";
import { rememberTabPosition, tabChoiceKey } from "../lib/tab-choice.ts";

const props = defineProps<{ readonly syncKey?: string }>();
const choice = props.syncKey === undefined ? shallowRef<string>() : useSyncedChoice(tabChoiceKey(props.syncKey));
const group = shallowRef<HTMLElement>();
let mounted = false;
onMounted(() => {
  mounted = true;
});

const select = (value: string): void => {
  const restore = mounted && props.syncKey !== undefined && group.value ? rememberTabPosition(group.value) : undefined;
  choice.value = value;
  if (restore) void nextTick(restore);
};
</script>

<template>
  <div ref="group" class="tabs" :data-sync-key="props.syncKey">
    <JokiTabs :model-value="choice" @update:model-value="select"><slot /></JokiTabs>
  </div>
</template>
