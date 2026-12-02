---
name: react-nextjs
description: Traps and checks for React and Next.js work.
---

# React and Next.js

1. Read the installed versions first. App Router or Pages Router? Do not mix rules.
2. Server components by default (App Router); `'use client'` only where there is state, effects or browser APIs, as low in the tree as possible. Props that cross to the client are public.
3. State: keep the least, compute the rest while rendering. No effect to copy props into state.
4. Effects are for outside systems only; return a cleanup. Fetching in an effect needs a guard against late answers.
5. Lists: stable keys, never the index when order can change.
6. Memo only after measuring. A new object prop each render defeats it.
7. Forms: real `<form>`, labels, server-side validation as well. Server actions are public endpoints: check auth inside.
8. Next caching: know for each fetch if it is cached, and what revalidates it.
9. Hydration error: something differs between server and client (date, random, window).
Check: type check, lint, build, open the page, look at the console.
