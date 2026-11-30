# Third-party notices

Conclave is licensed under the GNU Affero General Public License v3.0 only (see `LICENSE`).
It is built on and inspired by the projects below. Their licenses allow this; their notices are kept here
as they require. Sub-packages that are unchanged Codeman code keep their own MIT license
(`packages/xterm-zerolag-input/`, `plugins/codeman/`).

## Codeman

Conclave started as a fork of Codeman. Most of the server, session handling and the classic web UI come from it.

Source: https://github.com/Ark0N/Codeman

```
MIT License

Copyright (c) 2024-2026 Codeman Contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Hermes Agent

Design reference for agent memory, skills and the learning review. Prompt text and the SOUL/skill formats were ported from it. No Hermes code runs in Conclave.

Source: https://github.com/NousResearch/hermes-agent

```
MIT License

Copyright (c) 2025 Nous Research

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## agent-standup

Design reference for the meeting room UI.

Source: https://github.com/Atoll92/agent-standup

```
MIT License

Copyright (c) 2026 Arthur

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## DiceBear

Agent avatars are drawn by `@dicebear/core` (MIT, https://github.com/dicebear/dicebear) from style
definitions in `@dicebear/styles`. Only styles whose artwork is CC0 1.0 (public domain) are enabled
(`src/agents/avatar.ts`); the per-style licenses are in `node_modules/@dicebear/styles/LICENSE.md`.

## Meeting backgrounds

The photos in `src/web/public/backgrounds/` are from Unsplash under the Unsplash License
(https://unsplash.com/license). Sources are listed in `src/web/public/backgrounds/CREDITS.md`.

## Preact and htm

The new web UI uses the `htm` 3.1.1 standalone bundle (htm, Apache-2.0, https://github.com/developit/htm,
bundling Preact, MIT, https://github.com/preactjs/preact), vendored unchanged as
`src/web/public/conclave/vendor/htm-preact-standalone-3.1.1.js` (sha256
72284e8e9079c87817145df1110f74e8a2aa040b2fc384922e18dfcb46fc1fd7) with htm's license next to it.
