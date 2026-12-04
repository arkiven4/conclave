---
name: react-nextjs
description: Traps and checks for React and Next.js work.
---

# React and Next.js

1. Check installed React/Next versions first. App Router vs Pages Router: never mix their APIs or data hooks.
2. Server Components by default (App Router); add `'use client'` only for state, effects, or browser APIs, as low in the tree as possible. Props crossing to client components are public—never pass secrets.
3. State: keep the minimum source of truth and derive the rest during render. Never use `useEffect` to mirror props into state.
4. Effects: for external systems only; always return a cleanup (timers, listeners, `AbortController`). Guard async fetches against stale/out-of-order responses.
5. Lists: use stable domain IDs for `key`, never array index when items can reorder, filter, or delete.
6. Performance: profile before adding `useMemo`/`useCallback`. Inline object/function props defeat `React.memo`.
7. Forms & mutations: use real `<form>`, `<label for>`, pending/disabled states, and server-side validation. Server Actions are public HTTP endpoints—verify auth and ownership inside every one.
8. Next caching: state explicitly whether each `fetch` is cached (`force-cache`), dynamic (`no-store`), or revalidated (`revalidateTag`).
9. Hydration mismatches: keep server and initial client render identical (avoid `Date.now()`, `Math.random()`, or `window` during initial render).

Check: typecheck, lint, production build, open the route, inspect console and network tab for errors/hydration warnings.
