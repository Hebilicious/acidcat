<script setup lang="ts" vapor>
import { defineVaporAsyncComponent } from "vue";

defineOptions({ __page: { title: "Ids", description: "Two async components that use useId.", frontmatter: {}, headings: [] } });

const released = (name: string): Promise<void> => new Promise((resolve) => document.addEventListener(name, () => resolve(), { once: true }));
const card = (name: string) =>
  defineVaporAsyncComponent(() => (import.meta.env.SSR ? import("../src/IdCard.vue") : released(name).then(() => import("../src/IdCard.vue"))));

const First = card("release-first");
const Second = card("release-second");
</script>

<template>
  <h1>Ids</h1>
  <First />
  <Second />
</template>
