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

## KaTeX

The chat renders LaTeX with KaTeX 0.16.47 (MIT, https://github.com/KaTeX/KaTeX), vendored unchanged as
`src/web/public/conclave/vendor/katex/` (`katex.min.js` sha256
a29d2961d3146de5949d78ac7c1a9d93ae54955bad22a6db4fbe836e88e8bf48, `katex.min.css` and the `.woff2` fonts
only) with its license next to it.

## Mattermost (design reference for the chat UI)

The workspace chat page (`src/web/public/conclave/`) was designed by studying Mattermost's web app: the
global header, workspace bar, channel sidebar with categories, channel header and right-hand panel. No code,
icons, images or other assets were copied: the layout and interaction ideas were reimplemented from scratch in
Conclave's own code and colours. It is credited here because its work shaped the design.

Source: https://github.com/mattermost/mattermost (the web app, `webapp/`, is licensed under the Apache License 2.0).
"Mattermost" is a trademark of Mattermost, Inc. Conclave is not affiliated with or endorsed by Mattermost, Inc.,
and does not use its name or logos in the product.

## Role packs (`roles/`)

Some skills follow the ideas and step order of these MIT-licensed projects, rewritten in our own words:
Hermes Agent (notice above), Orchestra Research AI-Research-SKILLs (https://github.com/Orchestra-Research/AI-Research-SKILLs)
and Claude-Code-Game-Studios. No text, code or assets were copied from the last two. The skills that do so say it in their last line.

## Three.js

The character editor uses Three.js 0.187.0.

```text
The MIT License

Copyright © 2010-2026 three.js authors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
```
