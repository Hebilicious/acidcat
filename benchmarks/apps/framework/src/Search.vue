<script setup lang="ts" vapor>
import { nextTick, ref, useTemplateRef, watch } from "vue";
import { useRouter } from "vue-router";
import { JokiDialog, JokiDialogContent } from "joki-ui";
import { onListboxKey } from "framework/behaviors";
import { fieldValueBeforeHydration } from "framework/client";
import { loadExcerpt, loadSearch, markText } from "framework/search";
import type { SearchResult, SiteSearch } from "framework/search";
import { excerptAround } from "./excerpt.ts";

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{ open: []; close: [] }>();

interface ShownResult extends SearchResult {
  readonly titleHtml: string;
  readonly section: string;
  readonly excerpt: string;
}

const router = useRouter();
const input = useTemplateRef<HTMLInputElement>("input");
const query = ref(fieldValueBeforeHydration(".search[open] input") ?? "");
const engine = ref<SiteSearch>();
const results = ref<readonly ShownResult[]>([]);
const searched = ref(false);
const selected = ref(-1);

let run = 0;
const search = async (): Promise<void> => {
  const current = ++run;
  const text = query.value.trim();
  const found = engine.value === undefined || text === "" ? [] : engine.value.search(text, 10);
  const excerpts = await Promise.all(found.map((result) => loadExcerpt(result.id).catch(() => "")));
  if (current !== run) return;
  results.value = found.map((result, index) => ({
    ...result,
    titleHtml: markText(result.title, result.terms),
    section: result.titles.join(" › "),
    excerpt: excerptAround(excerpts[index] ?? "", result.terms),
  }));
  searched.value = engine.value !== undefined;
  selected.value = results.value.length > 0 ? 0 : -1;
};
watch(query, () => void search());

const go = (result: ShownResult | undefined): void => {
  if (result === undefined) return;
  emit("close");
  void router.push(result.id);
};

const select = async (index: number): Promise<void> => {
  selected.value = index;
  await nextTick();
  input.value?.closest("dialog")?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
};

const keydown = (event: KeyboardEvent): void => onListboxKey(event, { count: results.value.length, selected: selected.value, select: (index) => void select(index), open: (index) => go(results.value[index]) });

const setOpen = (open: boolean): void => (open ? emit("open") : emit("close"));

watch(
  () => props.open,
  async (open) => {
    if (!open) return;
    void loadSearch().then((loaded) => {
      engine.value = loaded;
      void search();
    });
    if (input.value?.closest("dialog")?.open === true) return;
    await nextTick();
    input.value?.focus();
    input.value?.select();
  },
);
</script>

<template>
  <JokiDialog :open="props.open" @update:open="setOpen">
    <JokiDialogContent class="search" aria-label="Search">
      <div class="search-panel">
        <input
          ref="input"
          v-model="query"
          type="search"
          role="combobox"
          placeholder="Search the docs"
          aria-label="Search"
          autocomplete="off"
          spellcheck="false"
          aria-autocomplete="list"
          :aria-expanded="results.length > 0 ? 'true' : 'false'"
          :aria-controls="results.length > 0 ? 'search-results' : undefined"
          :aria-activedescendant="selected > -1 ? `search-result-${selected}` : undefined"
          @keydown="keydown"
        />
        <ul v-if="results.length > 0" id="search-results" role="listbox" aria-label="Results">
          <li
            v-for="(result, index) in results"
            :id="`search-result-${index}`"
            :key="result.id"
            role="option"
            :aria-selected="selected === index ? 'true' : 'false'"
            @pointerenter="selected = index"
            @click="go(result)"
          >
            <span v-if="result.section !== ''" class="result-section">{{ result.section }}</span>
            <span class="result-title" v-html="result.titleHtml" />
            <span v-if="result.excerpt !== ''" class="result-excerpt" v-html="result.excerpt" />
          </li>
        </ul>
        <p v-if="query.trim() !== '' && results.length === 0 && searched" class="no-results">No results for “{{ query }}”</p>
        <p class="search-keys"><kbd>↑</kbd> <kbd>↓</kbd> to move, <kbd>Enter</kbd> to open, <kbd>Esc</kbd> to close</p>
      </div>
    </JokiDialogContent>
  </JokiDialog>
</template>
