---
name: css-accessibility
description: Build layouts that work on every screen and for every user (plain CSS, Bootstrap, Tailwind).
---

# CSS and accessibility

1. Use the project's tokens, utility classes or Bootstrap variables. No new hex colours when a token exists.
2. Layout: grid for two directions, flex for one. No fixed heights on text. Test 320 px wide, 200% zoom, and a very long word.
3. Bootstrap: use the grid and utilities; change variables instead of overriding classes with `!important`; match the version (4 and 5 differ in data attributes).
4. Use real elements: button, a, label, table, dialog. A click on a div is a bug.
5. Keyboard: every action reachable by Tab, visible focus, Escape closes a dialog and focus returns.
6. Names: each input has a label, each icon button an accessible name, images an alt (empty if decoration).
7. Contrast 4.5:1 for text, 3:1 for large text and controls. Colour is never the only sign.
8. Motion: respect `prefers-reduced-motion`. Targets at least 24 px (44 px on touch).
9. States: hover, focus, disabled, loading, empty, error, long content, right-to-left if supported.
Check with the browser's own tools; report what you opened.
