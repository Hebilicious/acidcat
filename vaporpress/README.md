# vaporpress

A framework for documentation sites. It is a set of packages and conventions, not a theme: a site owns its layout, its homepage, its components and its styles, and it imports the parts of the framework that it needs.

- Markdown pages, parsed and compiled by [Sätteri](https://satteri.bruits.org) in Rust.
- Every component in Vue 3.6 Vapor mode: the pages, the layout and the components of the site.
- Routes from files, with Vue Router 5.
- A static HTML file for each page, which hydrates in the browser.
- Page changes in the browser, with no new document, and the pages of the links in view loaded ahead.

The framework lives in the AcidCat repository while it grows, and the AcidCat site (`site/`) is its first user. It moves to a repository of its own later. The package is private. Its name, `vaporpress`, is outside the names of the AcidCat packages (`acid-cat`, `@acid-cat/…`, `acid-cat-…`), because the package moves to a repository of its own.

## Use

A site is a folder with a Vite configuration, an app module and a folder of pages:

```text
my-site/
├── vite.config.ts
├── src/
│   ├── app.ts          # defineSite: the layout, the title and the head of each page
│   ├── Layout.vue      # the layout of the site, with <RouterView />
│   └── links.data.ts   # data that the build reads once
└── pages/
    ├── index.vue       # the homepage: a component of the site, not Markdown
    ├── 404.md          # the page for every path that has no page
    └── guide/
        ├── index.md    # /guide/
        └── setup.md    # /guide/setup/
```

```ts
// vite.config.ts
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { vaporpress } from "vaporpress/vite";

export default defineConfig({
  plugins: vaporpress({ root: fileURLToPath(new URL(".", import.meta.url)), app: "src/app.ts" }),
});
```

```ts
// src/app.ts
import { defineSite } from "vaporpress/client";
import Layout from "./Layout.vue";

export default defineSite({
  layout: Layout,
  title: (page) => (page.title === "" ? "My site" : `${page.title} | My site`),
  head: (page) => [{ tag: "meta", attrs: { name: "description", content: page.description ?? "" } }],
});
```

```vue
<!-- src/Layout.vue -->
<script setup lang="ts" vapor>
import { RouterView, usePage } from "vaporpress/client";

const page = usePage();
</script>

<template>
  <nav><a href="/">Home</a> <a href="/guide/">Guide</a></nav>
  <aside><a v-for="heading in page.headings" :key="heading.slug" :href="`#${heading.slug}`">{{ heading.title }}</a></aside>
  <main><RouterView /></main>
</template>
```

`vite` serves the site with live reload. `vite build` writes the static site into `dist/`: one HTML file for each page, at `<path>/index.html`, and `404.html`.

## Conventions

| Convention | Rule |
| --- | --- |
| Pages | Each `.md` and `.vue` file in the folder of the pages (`pages/` by default) is a route, as [the file-based routing of Vue Router](https://router.vuejs.org/file-based-routing/) names it. `index` is the folder itself. The URL of a page ends with a slash: `pages/guide/setup.md` is `/guide/setup/` |
| Files that are not pages | `exclude` lists globs of files in the folder of the pages that are not routes, relative to that folder |
| Pages from other folders | `extraPages` adds pages whose files are elsewhere, for example the files of a specification: `{ path: "/spec/catalog", file: "/abs/spec/catalog.md" }` |
| 404 | `pages/404.md` (or `404.vue`) is written to `404.html`, and the browser shows it for every path that has no page |
| Links | A plain `<a href="/guide/">` changes the page in the browser. A Markdown link needs no component. The browser loads the link itself when it opens in a new tab or window, goes to another origin, has `download`, or leads to a path that has no page, such as `/llms.txt` |
| Page data | `usePage()` gives the page on screen: `path`, `title`, `description`, `frontmatter` and `headings`. A Markdown page gets them from its frontmatter and its headings. A `.vue` page gives its own with `defineOptions({ __page: { title, description, frontmatter, headings } })` |
| Data at build time | A module whose name ends with `.data.ts` exports a loader as its default export, from `defineLoader`. The build runs the loader and gives the importer `data`, the JSON result. The browser gets the data, not the loader or what it imports |
| Head | `title(page)` and `head(page)` of `defineSite` write the title and the elements of the head that change with the page. The server writes them in each HTML file, and the browser replaces them after each page change. `headHtml` adds HTML that every page has, such as the icon |
| Images | An image in Markdown with a local file, such as `![A diagram](diagram.png)`, gets WebP files at several widths in `srcset`, and its `width` and `height`. A component imports an image with `?image`. See [Images](#images) |
| Components | Every `.vue` file compiles in Vapor mode, with or without the `vapor` attribute. Vite resolves one copy of `vue` and `vue-router` for the site and the framework. The router registers no global component: import `RouterView` from `vaporpress/client`, and write plain links. The `RouterLink` and `RouterView` of Vue Router render virtual DOM, so the framework removes their registration from `app.use(router)` |
| Lazy layouts | `defineLazyLayout(loader, usedBy)` gives a layout in a chunk of its own, for the pages for which `usedBy(page)` is true. See [Lazy layouts](#lazy-layouts) |
| Search | With `search: true`, the build indexes the content of each built page. A page marks its content with the attribute `data-search`, and an element inside it with `data-search-ignore` to leave it out. A page without `data-search`, such as the 404 page, is not in the index. See [Search](#search) |
| Scripts on the content | `onPageUpdated(fn)` runs `fn` each time the content of a page is in the DOM: after hydration, and after each page change. Use it to start the behaviors of static HTML, such as tabs |

### Markdown pages

A Markdown page is a Vue component. It can have frontmatter, a `<script setup>` block, `<style>` blocks, and components, which it writes as HTML tags. Leave a blank line around Markdown in a component:

````md
---
title: Setup
description: How to set up the tool.
---

<script setup>
import Callout from "../../src/Callout.vue";
</script>

# Set up the tool

<Callout kind="tip">

Install it with **pnpm**.

</Callout>

```sh
pnpm add the-tool
```
````

- `page.file` is the file of the page, relative to the root of the site, for example for an "Edit page" link.
- The title is `title` of the frontmatter, or the text of the first `h1`.
- Each heading gets an id: the slug that GitHub writes, or `{#id}` after the text. The headings of the levels in `headingLevels` (2 and 3 by default) are in `page.headings`, for the table of contents.
- Vue does not compile code: `{{` in a code block or in inline code is text.
- `{{ expression }}` in the text of a page is a Vue interpolation.
- A plain `<script>` block can export names, but it cannot have a default export.

### Images

The build converts each PNG, JPEG, WebP, AVIF and TIFF image that a page uses, with [sharp](https://sharp.pixelplumbing.com):

- It writes WebP files at the widths 480, 800, 1200, 1600 and 2400 pixels that are smaller than the image, and one at the width of the image. The `srcset` of the image lists them, so the browser loads the smallest file that fills the space on the screen.
- It writes the `width` and the `height` of the image, so the page keeps the space of the image before the image loads, and the content does not move.
- `sizes` is `(min-width: <width>px) <width>px, 100vw`: the image is never wider than its own width, or than the window.
- In Markdown, an image of a local file gets these attributes. The path finds the file as a Markdown reader finds it:

  | Path | File |
  | --- | --- |
  | `diagram.png`, `./diagram.png` | Next to the page |
  | `../images/diagram.png` | Relative to the folder of the page |
  | `/diagram.png` | In the public folder of Vite (`public/`) |

  When the file does not exist, the build fails with the path that it looked for. A URL, such as `https://example.com/diagram.png`, an SVG file and a GIF file keep their `src`.
- The first image of a page loads at once, because it can be the largest element on the screen. Each other image has `loading="lazy"`, and loads when it comes near the screen. Every image has `decoding="async"`.
- A component imports an image with `?image`. The import gives the attributes of the `<img>` element:

```vue
<script setup lang="ts">
import hero from "./hero.png?image"; // { src, srcset, sizes, width, height }
</script>

<template>
  <img v-bind="hero" alt="The hero" fetchpriority="high" />
</template>
```

For the type of the import, add `/// <reference types="vaporpress/image" />` to a declaration file of the site.

The files go to `node_modules/.vaporpress/images/`, under a name from the content of the image and the options, so a second build converts only the new images. The dev server converts them too. The option `images` of the Vite plugin sets the widths and the quality, or turns the conversion off:

| Option | Default | Use |
| --- | --- | --- |
| `widths` | `[480, 800, 1200, 1600, 2400]` | The widths of the WebP files, in pixels |
| `quality` | `80` | The quality of the WebP files, from 1 to 100 |

`markdown` options:

| Option | Use |
| --- | --- |
| `transformSource(source, file)` | Changes the source before it is parsed, for example to expand a component into Markdown at build time |
| `highlight(code, language, meta)` | Returns the HTML of a code block, for example from Shiki. `meta` is the text after the language, such as `title="a.ts"` |
| `slugify(text)` | The id of a heading from its text |
| `headingLevels` | The levels of the headings in `page.headings` |
| `mdastPlugins`, `hastPlugins` | [Sätteri plugins](https://satteri.bruits.org/docs/plugins/), on the Markdown tree and on the HTML tree |

## Design tokens

A site gets design tokens from [cssforge](https://github.com/Hebilicious/cssforge) through its Vite plugin, `@hebilicious/cssforge-unplugin`. Add the plugin next to the plugins of the framework, and import its stylesheet in the app module:

```ts
// vite.config.ts
import { fileURLToPath } from "node:url";
import cssforge from "@hebilicious/cssforge-unplugin/vite";
import { defineConfig } from "vite";
import { vaporpress } from "vaporpress/vite";

export default defineConfig({
  plugins: [
    cssforge({ config: fileURLToPath(new URL("cssforge.config.ts", import.meta.url)) }),
    vaporpress({ root: fileURLToPath(new URL(".", import.meta.url)), app: "src/app.ts" }),
  ],
});
```

```ts
// src/app.ts
import "virtual:cssforge.css";
```

The build writes the tokens into the stylesheet of the site. In the dev server, a change to `cssforge.config.ts`, or to a module that it imports, updates the tokens on the page through hot module replacement, with no restart. For the type of the import, add `/// <reference types="@hebilicious/cssforge-unplugin/client" />` to a declaration file of the site. Import the module from a script: a CSS `@import` cannot load it.

## Lazy layouts

A layout that only some pages use can be a chunk of its own, so the other pages do not load it. For example, the homepage of a site often has a layout of its own, and does not need the layout of the docs:

```vue
<!-- src/Layout.vue -->
<script lang="ts">
import { defineLazyLayout } from "vaporpress/client";

const DocsLayout = defineLazyLayout(() => import("./DocsLayout.vue"), (page) => page.path !== "/");
</script>

<script setup lang="ts" vapor>
import { computed } from "vue";
import { RouterView, usePage } from "vaporpress/client";

const page = usePage();
const home = computed(() => page.value.path === "/");
</script>

<template>
  <RouterView v-if="home" />
  <DocsLayout v-else />
</template>
```

- Call `defineLazyLayout` once, when its module loads: in a plain `<script>` block, or in a module of its own. The router then knows the layout before the first page. A call in `<script setup>` or in any other `setup` throws an error, because it would add a layout for each render.
- Before each page change to a page for which `usedBy(page)` is true, the router loads the chunk of the layout. Then the layout renders in the same task that removes the page before it, so no frame shows an empty page. The first page of a visit waits for it too, so the layout hydrates with the app, and the render on the server waits for it.
- `usedBy(page)` must be true for each page that shows the layout. For a page that shows it while `usedBy` is false, the layout renders nothing until its chunk loads.
- Add the module to `preload(page)` for the same pages, so the HTML of such a page preloads the chunk, and a link to the page fetches it ahead.
- When the chunk does not load, the page change loads the page as a new document, as for the chunk of a page. See [Fast page changes](#fast-page-changes).

`defineVaporAsyncComponent` of Vue renders nothing until it has loaded its chunk, also when another import loaded the module already. So a page change to a layout from `defineVaporAsyncComponent` removes the page before it, and the browser can paint the empty page before the layout comes.

## Behaviors

`vaporpress/behaviors` gives the logic of the controls that most documentation sites have, with no markup and no styles: each site keeps its own HTML, CSS and policy, and calls these functions. They use only the DOM, so a site can also run them in an inline script before any module script, for example to make tabs respond at once. Each behavior is a module of its own, so the bundler puts each in the chunk of the page or the component that uses it.

| Export | Use |
| --- | --- |
| `listenToTabs({ tab, group, tabsOf, choose })` | One click listener and one keydown listener on the document for every tab group: a click chooses a tab, and ArrowRight, ArrowLeft, Home and End choose a tab and move the focus to it |
| `selectTab(tabs, chosen, panelOf)` | Marks a tab as selected and shows its panel. The other tabs leave the tab order, and their panels hide |
| `copyCodeOnClick({ button, code, copied })` | Copies the text of a code block when the reader clicks its copy button, and gives the button `data-copied` for two seconds |
| `observeActiveHeading(headings, line, change)` | Calls `change` with the id of the last heading above a line under the top of the window, each time it changes. It reads no layout |
| `isSearchShortcut(event)`, `isTextField(target)` | Control+K or Command+K anywhere, or `/` outside a text field |
| `onListboxKey(event, { count, selected, select, open })` | ArrowDown and ArrowUp select the next and the previous option of a list box, around its ends, and Enter opens the selected option |
| `openDialogOnInput({ control, dialog, shortcut, opened })` | One click listener and one keydown listener on the document: a click on a control or the shortcut opens the dialog as a modal, and calls `opened`. A dialog that is open already stays as it is |
| `openModal(dialog)` | Opens a dialog as a modal, and returns the function that closes it and gives the focus back. A dialog that is open already stays open, and the browser gives the focus back when it closes |

```ts
import { listenToTabs, selectTab } from "vaporpress/behaviors";

const tabsOf = (group: HTMLElement) => [...group.querySelectorAll<HTMLElement>('[role="tab"]')];
listenToTabs({
  tab: '[role="tab"]',
  group: ".tabs",
  tabsOf,
  choose: (group, tab) => selectTab(tabsOf(group), tab, (each) => document.getElementById(each.getAttribute("aria-controls") ?? "")),
});
```

### A control that answers before hydration

On a slow phone, the app of a page hydrates some seconds after the first paint. A control that needs the app does nothing until then. A control can answer at once when its HTML and its CSS are in the page, and when an inline script gives it its behavior:

1. The server renders the control, closed, in the HTML of each page: for example, a component that always renders its `<dialog>`, and opens it with `openModal` when its state says so.
2. `inlineScript(file)` of `vaporpress/vite` bundles a module into an inline `<script>`. Give it to `headHtml`, or add it to some pages with `transformHtml`. The script runs while the HTML parses, before any module script.
3. The module calls a behavior, such as `listenToTabs` or `openDialogOnInput`. The behavior changes only the DOM, so the component reads its state from the DOM when it hydrates.
4. When the component hydrates, it takes what the reader did. `fieldValueBeforeHydration(selector)` of `vaporpress/client` gives the text of a field in the HTML, for the ref of its `v-model`, which writes the value of the ref into the field when it hydrates. `useModalDialog(dialog, { open, shown, openBeforeMount })` opens and closes the dialog with `openModal` each time `open()` changes, and calls `shown(typing)` after each opening: `typing` is true when the dialog was open already, so the component does not move the focus or select the text. When the component mounts on a dialog that is open, it calls `openBeforeMount`, so the app takes the open dialog into its state, for example as an entry of the history.

```ts
// src/search-input.ts, in an inline script of each page
import { isSearchShortcut, openDialogOnInput } from "vaporpress/behaviors";
import { preloadSearchIndex } from "vaporpress/search";

openDialogOnInput({
  control: ".search-button",
  dialog: "#search",
  shortcut: isSearchShortcut,
  opened: (dialog) => {
    dialog.querySelector("input")?.focus();
    preloadSearchIndex();
  },
});
```

```ts
// vite.config.ts
import { inlineScript, vaporpress } from "vaporpress/vite";

const searchScript = await inlineScript(fileURLToPath(new URL("src/search-input.ts", import.meta.url)));
export default defineConfig({ plugins: vaporpress({ app: "src/app.ts", search: true, headHtml: searchScript }) });
```

The component of such a control hydrates with the page, so its code is in the scripts that the page loads at once, and not in a chunk that loads on the first click. The fixture app of the benchmark (`benchmarks/apps/framework/`) and the AcidCat site give their search dialog this behavior. On the AcidCat site, the dialog adds 0.6 kB to the HTML of a docs page with Brotli, its CSS 0.7 kB, and the inline script of the tabs and the search is 1.2 kB.

## Search

The framework gives the index and the engine of a search. The site gives the dialog, in its own style.

- The build reads the HTML of each page after `transformHtml`, takes the content of the element with `data-search`, and splits it into one section for each heading: the title of the heading, the titles of the headings above it, and the text under it. The first heading of a page is the section of the page itself.
- It writes the index to `assets/search.<hash>.json` and names it in a meta element of the head of each page. The browser keeps the file for as long as its name does not change.
- The dev server makes the index from the pages that it renders, at `/@vaporpress/search.json`.

```ts
import { loadExcerpt, loadSearch, markText } from "vaporpress/search";

preloadSearchIndex(); // starts the download of the index at a low priority, with no script, for example in an inline script
const search = await loadSearch(); // loads the engine and the index once
const results = search.search("catalog"); // [{ id: "/guide/catalog/#writing-a-catalog", title, titles, terms, score }]
const html = await loadExcerpt(results[0].id); // the content under the heading, from the HTML file of the page
const title = markText(results[0].title, results[0].terms); // HTML, with each match in <mark>
```

The search finds words by prefix, and with one wrong letter in five. A match in a title counts four times as much as a match in the text.

## API

| Import | Export | Use |
| --- | --- | --- |
| `vaporpress/vite` | `vaporpress(options)` | The Vite plugins: Markdown pages, Vue in Vapor mode, routes from files, data modules, the dev server and the static build |
| | `inlineScript(file)` | Bundles a module and its imports into one inline `<script>` element, for the head of a page. See [A control that answers before hydration](#a-control-that-answers-before-hydration) |
| `vaporpress/client` | `defineSite(site)` | The site: `layout`, `title`, `head`, `scrollBehavior` and `enhance({ app, router })` |
| | `RouterView` | Shows the page of the current route. It is a Vapor component, so the site loads no virtual DOM renderer |
| | `defineLazyLayout(loader, usedBy)` | A layout in a chunk of its own, which the router loads before a page change to a page that uses it. See [Lazy layouts](#lazy-layouts) |
| | `usePage()` | The data of the page on screen |
| | `onPageUpdated(fn)` | Runs `fn` each time the content of a page is in the DOM |
| | `prefetchPage(router, path)` | Loads the chunk of a page before the reader goes to it |
| | `useModalDialog(dialog, { open, shown, openBeforeMount })`, `fieldValueBeforeHydration(selector)` | A modal dialog of a component that takes over the dialog and the text that an inline script opened before hydration. See [A control that answers before hydration](#a-control-that-answers-before-hydration) |
| | `Router` | The type of the router of the site, from Vue Router |
| `vaporpress/data` | `defineLoader({ load, watch })`, `LoadedData` | A module of data that the build reads once |
| `vaporpress/behaviors` | `listenToTabs`, `selectTab`, `copyCodeOnClick`, `observeActiveHeading`, `isSearchShortcut`, `isTextField`, `onListboxKey`, `openDialogOnInput`, `openModal` | The logic of tabs, copy buttons, the table of contents and a search dialog, with no markup and no styles. See [Behaviors](#behaviors) |
| `vaporpress/search` | `loadSearch()`, `SiteSearch`, `SearchResult` | Loads the engine and the index of the site, once. `search(query, limit)` gives the sections that match, best first |
| | `preloadSearchIndex()` | Starts the download of the index at a low priority, so that `loadSearch` takes it from the cache. It loads no script |
| | `loadExcerpt(id)`, `sectionHtml(document, id)` | The HTML of the content of a section, with no `id` and no reference to an id, so it can show in another page |
| | `markText(text, terms)`, `markTerms(html, terms)` | HTML with each match of the terms in `<mark>` |
| `vaporpress/image` | — | The type of an import with `?image`, for a declaration file of the site |
| `vaporpress/markdown` | `compileMarkdown(source, file, options)`, `githubSlug`, `hastText`, `defineHastPlugin`, `defineMdastPlugin` | The Markdown compiler, for tools that need the page of a file outside the build, such as a search index |

`vaporpress` options:

| Option | Default | Use |
| --- | --- | --- |
| `root` | the folder where Vite runs | The folder of the site |
| `app` | — | The module whose default export is the result of `defineSite`, relative to `root` |
| `pages` | `"pages"` | The folder of the pages |
| `exclude` | none | Globs of files in the folder of the pages that are not pages |
| `extraPages` | none | A function that returns the pages whose files are in other folders |
| `markdown` | — | See [Markdown pages](#markdown-pages) |
| `lang`, `headHtml` | `"en"`, none | The language of each page, and the HTML that the head of every page has |
| `search` | `false` | Writes the search index of the built pages. See [Search](#search) |
| `transformHtml(html, page, { files })` | none | Changes the HTML file of each page before the build writes it. `files` lists the path of each file of the client build, for example to preload a font |
| `preload(page)` | none | The modules, relative to `root`, that a page needs at once but that the site loads with a dynamic import, such as a [lazy layout](#lazy-layouts). The HTML of the page preloads their chunks, and a link to the page fetches them ahead with the chunk of the page. The build fails when a module has no chunk of its own |
| `images` | `{}` | The widths and the quality of the image service, or `false` to keep each image as it is. See [Images](#images) |
| `afterBuild(outDir)` | none | Runs after the build has written every page, for example to write more files |
| `vue` | — | Options for `@vitejs/plugin-vue` |
| `alwaysRenderSlots` | none | The names of the components that render each slot that they get, each time that they render, such as the panels of tabs that keep a hidden panel in the HTML. The lean chunk of a page leaves out the static HTML of the slots that the page gives them. See [the lean chunk](#the-static-html-of-a-page-stays-out-of-its-script-in-the-first-load) |

The options of Vite apply too. With `build.cssCodeSplit: false`, Vite writes one stylesheet, and every page links it.

## Design

The framework follows the page model of VitePress: each page is a component of one client-side app, the router changes the page in the browser, and the pages of the links in view load ahead. It has no islands, no partial hydration and no router that swaps HTML fragments: a page change in a documentation site must feel instant, and a client-side app does that best.

### Markdown to a page

**Chosen: Sätteri writes HTML, and the Vue compiler compiles it as the template of a Vapor component.** `compileMarkdown` (`src/markdown.ts`) takes the `<script>` and `<style>` blocks out of the source, and Sätteri parses the rest. Its hast plugins give each heading an id and collect the table of contents, call the highlighter, and put `v-pre` on code. Raw HTML stays as it is, so a component tag such as `<Callout>` reaches the template, and Markdown inside it between blank lines is Markdown. The result is a single-file component: a `<script>` block with the page data, the `<script setup vapor>` block of the page, `<template>` with the HTML, and the styles. `@vitejs/plugin-vue` compiles it like any other component, so a Markdown page and a `.vue` page are the same thing to the router, the server renderer and hydration.

**Rejected: Sätteri compiles Markdown to JavaScript (`markdownToJs`), with a Vue JSX runtime.** The output is JSX calls. Vapor has no JSX runtime: the calls would make virtual DOM nodes, and the site would ship the virtual DOM renderer for every page. It would also need a second way to put components in Markdown (MDX), next to the one that `.vue` files use.

### Build and render

**Chosen: one Vite configuration, and a `buildApp` hook.** `vaporpress` returns the Vite plugins: the Markdown plugin, `vue-router/vite` for the routes, `@vitejs/plugin-vue` in Vapor mode, the data plugin, and the core plugin. `vite build` builds the client environment, then the ssr environment, then the hook renders each route with `renderToString` from Vue 3.6 and writes its HTML file (`src/prerender.ts`). The browser hydrates the page with `createVaporSSRApp`. In development, `vite` serves one HTML document for every page, and the browser renders it with `createVaporApp`. A site adds its own Vite plugins next to these.

**Rejected: a command of its own that drives Vite twice, with its own configuration file (the shape of VitePress).** It gives a second configuration format to learn and to keep in step with Vite, and a site cannot simply add a Vite plugin.

The routes are the routes of `vue-router/unplugin`: each page is a dynamic import, so each page has its own chunk. `extraPages` inserts more routes into its tree. Data that the build reads once comes from `.data.ts` modules: the plugin runs the loader in Node and gives the browser the JSON. A page imports a data module, so the data is in the chunk of the page that needs it. The experimental data loaders of Vue Router (`vue-router/experimental`) load data on each navigation; a documentation site needs no data at run time, so the framework does not use them yet.

### Fast page changes

| Part | How |
| --- | --- |
| A chunk for each page | Each route imports its page dynamically |
| Prefetch | When the browser is idle, an `IntersectionObserver` finds each link in view, and a `prefetch` link fetches the chunk of its page at a low priority. The browser runs none of it until the page change. Each page names the chunks of every page in a JSON element at the end of its body: the chunk of the page, the chunks that it imports, and the chunks of the modules of `preload(page)`. A link under the pointer, under a finger or with the focus loads its page at once: the loaded component replaces the loader in the route record, so the page change does not wait (`src/client/prefetch.ts`) |
| Links | One click listener on the document changes the page with `router.push` (`src/client/links.ts`). A link to a hash of the same page, such as a skip link, moves the focus to its target, so the next Tab goes on from there, as the browser does |
| A failed page change | Each page is a static HTML file. When a page change fails, for example because the chunk of the page or of its layout does not load, or because a deploy removed the chunks that an open tab knows, the browser loads the page as a new document (`router.onError` in `src/client/entry-client.ts`). When the first page of a visit fails, the HTML from the server stays on the screen, and its links load new documents |
| Scroll | The router keeps the position when only the query changes, restores the position of a page that the reader comes back to, goes to the heading of a hash, or goes to the top. `scrollBehavior` of `defineSite` replaces this |
| Head | `src/client/head.ts`: the server writes the title and the marked elements, and the browser replaces them after a page change |

**The static HTML of a page stays out of its script in the first load.** The Vapor compiler writes each static part of a template as a string: `template("<p>Static text…", 2)`, where the flag 2 says that the template has no dynamic part. While it hydrates, Vapor takes a static template from the DOM when its string is empty, and keeps a copy of it for the next render. So the build emits a second, lean chunk of each page, with the strings of its static templates empty (`src/lean.ts`). The HTML file of a page names its lean chunk; the client gives the lean component to the route of the first page, and hydrates it. A page change loads the full chunk, which has the HTML. A template is empty in the lean chunk only when hydration is sure to meet it: when the `setup` of the component always renders it. A template in a callback keeps its HTML: a branch of `v-if` or `v-else` that the server may not render, an item of `v-for` that comes later, or the content of `<Teleport>`. A template in a slot keeps its HTML too, because the compiled page does not tell when the component calls the slot. A component can render a slot only after a click, or never. A site names the components that render each slot each time that they render in the option `alwaysRenderSlots`. A template in a slot of such a component is empty when the slot is not under a condition and the component itself always renders. The build matches the name of the component in the compiled page: the name that the page imports it with. A component that renders a slot more than once is safe: each copy takes its own DOM while the page hydrates, and later copies clone the template that hydration kept. A component that renders a slot zero times at hydration and later is not safe: its template is empty, so it renders nothing. Do not name such a component. This is the same result as the lean chunks of VitePress, with no change to Vue.

**Chosen for a failed page change: one error handler of the router loads the page as a new document.** The router reports each error of a page change to `router.onError`: a chunk of a page, a lazy layout, or a guard of the site that fails. The handler covers all of them in a few lines, and a reader with a tab from before a deploy gets the new page.

**Rejected: a wrapper around each loader of a route and of a lazy layout, which loads the document when its import fails.** It needs a change to each route that `vue-router/auto-routes` writes, and it does not cover the guards of the site.

**Rejected: fetch the HTML file of the next page and take its content.** It is a router that swaps HTML fragments, and it loses the state of the components of the page.

### Search

**Chosen: index the built pages, as Pagefind does, with MiniSearch in the browser.** The index holds what the reader sees: the output of the components of the docs, the pages from other folders, and the headings with their final ids. The site marks the content with an attribute, so the search does not depend on the layout. The index does not hold the text of the sections: an excerpt comes from the HTML file of its page, which the browser often has in its cache already.

**Rejected: index the Markdown sources.** A component that writes content at build time, such as a table of packages, has no text in the source, and a heading id in the source can differ from the id in the page.

**Rejected: Pagefind itself.** It is a binary with its own interface and its own index format, and it does not run in the dev server. The site would load a second set of scripts and styles next to its own dialog.

### Design tokens

**Chosen: the site adds the Vite plugin of cssforge next to the plugins of the framework.** The plugin works in a vaporpress site with no change, and a site that uses no tokens does not install cssforge.

**Rejected: an option of `vaporpress` that adds the plugin.** It gives every site a dependency on cssforge, and a second set of options to keep in step with the options of the plugin. It saves the site only one entry in `plugins` and one import.

### The site and the framework

**Chosen: building blocks that a site imports.** The framework owns the build, the routes, the render and hydration, the data modules, the head, links, prefetch, and the scroll. The site owns its app module (`defineSite`), its layout, its homepage, its components and its styles. To change a part of the framework, a site does not import it, and writes its own: its own layout around `RouterView`, its own `head(page)`, its own `scrollBehavior`, or its own component in place of a built-in one. A page of one site can be a Markdown file, and the homepage can be a `.vue` file that looks like nothing else on the site.

**Rejected: a theme with slots and configuration (the shape of VitePress themes).** A theme puts the layout behind options and slots. Each change that the theme did not plan for needs a new slot, or a copy of the whole theme.

## A second site

1. Make a folder with `vite.config.ts`, `src/app.ts`, a layout and `pages/`, as [Use](#use) shows.
2. Add `vaporpress`, `vue` and `vite` to its dependencies.
3. Write the layout and the homepage of the site as its own components. Import `RouterView` and `usePage` from the framework.
4. Add the parts that the site needs: a highlighter in `markdown.highlight`, data modules, `extraPages`.
5. Run `vite build`, and serve `dist/` from a static host. `404.html` is the page for unknown paths.

`test/fixture/` is a small site that uses each part of the framework.

## Tests

`moon run vaporpress:test` runs `test/`:

- `markdown.test.ts`: the page data, the heading ids and the table of contents, components and `<script setup>` in Markdown, code that Vue does not compile, the highlighter, `transformSource`, and the lean copy of a component, which empties the slots of a component of `alwaysRenderSlots` and keeps the templates that hydration may not meet.
- `behaviors.test.ts`: in Chromium, the tabs with a click and with the arrow keys, the search shortcuts, the keys of a list box and the focus that comes back when a modal closes, a dialog that a control or a shortcut opens once, a copy button, and the active heading as the page scrolls.
- `site-definition.test.ts`: the checks of a site definition and of a component, and that `defineLazyLayout` throws in the setup of a component.
- `site.test.ts`: builds `test/fixture/` and serves `dist/`. It checks the HTML, the head and the lean chunk of each page, that the build checks each lazy layout once for each page, the data of a data module, and the search index: its name, its meta element, and the content that it leaves out. In Chromium, it checks that the search finds a section under its headings, marks the words that match, gives the excerpt of the section, and goes to a result with no new document. In Chromium, it checks that hydration changes no element of the DOM and logs no mismatch, that components respond, that a click changes the page with no new document and updates the head, that a lazy layout renders in the same task as the page that uses it and hydrates with the first page, that a page change loads a new document when the chunk of its page or of its layout does not load, that the first page keeps its HTML and its links when a chunk of the page does not load, that a prefetch link fetches the chunk of a link in view before the click and the page change takes it from the cache, that the chunk of a link under the pointer loads at once, that the scroll position comes back on Back and on Forward, that a hash goes to its heading, that the skip link moves the focus past the header, that the lean chunk leaves out the slot of a component of `alwaysRenderSlots` and a page change renders it, that a branch of `v-if`, `v-else` or `v-for`, or a slot, that the server did not render shows after hydration and after a page change, and that an unknown path shows the 404 page.
- `dev.test.ts`: the dev server serves a page, a click changes the page, and the search finds a section and its excerpt.

`moon run vaporpress:typecheck` type-checks the sources and the tests.

## Roadmap

- Built-in features: the Markdown of each page and `llms.txt`, social cards, and the subsets of the font faces.
- A skill that gives the checklist of the verification loop for a site.
- Move the framework to a repository of its own.
