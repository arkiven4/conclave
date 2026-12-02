---
name: vue-svelte
description: Traps and checks for Vue and Svelte work.
---

# Vue and Svelte

Read the installed version first; Vue 2 and 3, Svelte 4 and 5 differ.

**Vue 3:** `<script setup>` and the Composition API unless the project uses Options. `ref` for single values, `reactive` for objects; destructuring `reactive` or a Pinia store loses reactivity (`toRefs`, `storeToRefs`). `computed` for derived values, `watch` for side effects only. Never change props; emit. `v-for` needs `:key`; do not put `v-if` on the same element. `v-html` only with trusted, cleaned text.
**Nuxt:** `useFetch`/`useAsyncData` in pages, not bare `fetch` in setup (runs twice). Keep secrets in private runtime config.
**Svelte 5:** runes `$state`, `$derived`, `$effect`, `$props`. `$derived` before `$effect`. **Svelte 4:** `$:` and `export let`. `{#each}` needs a key. `{@html}` only with cleaned text.
**SvelteKit:** load data in `+page.server.ts` when it needs secrets; form actions with `use:enhance`; check auth in the server load, not only in the layout.
Check: type check (`vue-tsc` or `svelte-check`), build, open the page, console clean.
