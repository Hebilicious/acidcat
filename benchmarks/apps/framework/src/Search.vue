<script setup lang="ts" vapor>
import { nextTick, ref, useTemplateRef, watch } from "vue";
import { useRouter } from "vue-router";
import { JokiCommand, JokiCommandEmpty, JokiCommandInput, JokiCommandItem, JokiCommandList, JokiDialog, JokiDialogContent } from "joki-ui";
import { fieldValueBeforeHydration } from "vaporpress/client";
import { loadExcerpt, loadSearch, markText } from "vaporpress/search";
import type { SearchResult, SiteSearch } from "vaporpress/search";
import { excerptAround } from "./excerpt.ts";

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{ open: []; close: [] }>();

interface ShownResult extends SearchResult {
  readonly label: string;
  readonly titleHtml: string;
  readonly section: string;
  readonly excerpt: string;
}

const router = useRouter();
const panel = useTemplateRef<HTMLElement>("panel");
const input = (): HTMLInputElement | null | undefined => panel.value?.querySelector("input");
const query = ref(fieldValueBeforeHydration(".search[open] input") ?? "");
const engine = ref<SiteSearch>();
const results = ref<readonly ShownResult[]>([]);
const searched = ref(false);

let run = 0;
const search = async (): Promise<void> => {
  const current = ++run;
  const text = query.value.trim();
  const found = engine.value === undefined || text === "" ? [] : engine.value.search(text, 10);
  const excerpts = await Promise.all(found.map((result) => loadExcerpt(result.id).catch(() => "")));
  if (current !== run) return;
  results.value = found.map((result, index) => ({
    ...result,
    label: result.title,
    titleHtml: markText(result.title, result.terms),
    section: result.titles.join(" › "),
    excerpt: excerptAround(excerpts[index] ?? "", result.terms),
  }));
  searched.value = engine.value !== undefined;
};
watch(query, () => void search());

const go = (result: ShownResult): void => {
  emit("close");
  void router.push(result.id);
};

const setOpen = (open: boolean): void => (open ? emit("open") : emit("close"));

watch(
  () => props.open,
  async (open) => {
    if (!open) return;
    void loadSearch().then((loaded) => {
      engine.value = loaded;
      void search();
    });
    if (panel.value?.closest("dialog")?.open === true) return;
    await nextTick();
    input()?.focus();
    input()?.select();
  },
);
</script>

<template>
  <JokiDialog :open="props.open" @update:open="setOpen">
    <JokiDialogContent class="search" aria-label="Search">
      <JokiCommand :items="results" @select="go">
        <div ref="panel" class="search-panel">
          <JokiCommandInput v-model="query" type="search" placeholder="Search the docs" aria-label="Search" />
          <JokiCommandList as="ul" aria-label="Results">
            <JokiCommandItem v-for="(result, index) in results" :key="result.id" as="li" :index="index">
              <span v-if="result.section !== ''" class="result-section">{{ result.section }}</span>
              <span class="result-title" v-html="result.titleHtml" />
              <span v-if="result.excerpt !== ''" class="result-excerpt" v-html="result.excerpt" />
            </JokiCommandItem>
          </JokiCommandList>
          <JokiCommandEmpty v-if="query.trim() !== '' && searched" as="p" class="no-results">No results for “{{ query }}”</JokiCommandEmpty>
          <p class="search-keys"><kbd>↑</kbd> <kbd>↓</kbd> to move, <kbd>Enter</kbd> to open, <kbd>Esc</kbd> to close</p>
        </div>
      </JokiCommand>
    </JokiDialogContent>
  </JokiDialog>
</template>
