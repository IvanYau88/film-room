# Slop audit: film-room (main at 2026-12-09)

This audit applies the "All Code Is Slop" rules to `origin/main`.
It covers `src/`, excluding tests.
In brief: there are no cross-layer imports, but nothing stops one either.
There are 64 raw effects and 28 timers, about 10 of which patch timing.
The repo has about 3,700 comment lines, which is 11% of the code.
It also has 88 lines of Markdown rules, and about half of those could be checks.

## 1. Slop patterns found

### 1a. Timers that patch timing or races (fix these)

| File:line | What it does | Real fix |
|---|---|---|
| `src/components/loupe.tsx:50` | `setInterval` every 150 ms, up to 40 tries, until the second embed is ready, then pauses it | Pause in the player's `onReady`/`onStateChange` (the YT API has them); `YouTubePlayer` already gets ready events |
| `src/components/player-client.tsx:158` | `setTimeout(0)` "after the first render, so the player and the list are on the page" | Open the clip from the player's `onReady`, and scroll with a ref callback on the list item |
| `src/components/theme-toggle.tsx:36` | `setTimeout(320)` mirrors a CSS transition length | `transitionend` on the root, or the View Transitions API |
| `src/components/field-map.tsx:65`, `src/components/review-client.tsx:1764` | `setTimeout(1000)` before `revokeObjectURL`, a copied download helper | One `downloadBlob()` in `src/lib`; revoke on the next `focus`/`visibilitychange`, or keep one URL per export |
| `src/components/use-clip-strokes.ts:44` | `Promise.race` with a `setTimeout(PLAY_WAIT_MS)` so play waits "a moment" for drawings | Deliberate, but it is a guess: play at once and let `stroke-layer` pause on the first frame when the drawings arrive |
| `src/components/youtube-player.tsx:224` | `setInterval` polls `getCurrentTime`/`getPlayerState` | Keep the time poll (the embed has no time event), but take play/pause/end from `onStateChange` |
| `src/components/clip-card.tsx:149` | `setTimeout(2000)` clears "Copied" | Acceptable UI feedback; move it into a shared `useFlash()` hook so components hold no timers |

These are fine as they are, but should live behind named hooks:
- `requestAnimationFrame` render loops synced to the video clock: `field-map.tsx:161`, `field-overlay.tsx:229`, `follow-frame.tsx:53`, `follow-view.tsx:213`, `main-follow.tsx:80`, `stroke-layer.tsx:102`, `tracking-overlay.tsx:414`.
- Server polling: `field-fill.tsx:51`, `tracking-request.tsx:72`.
- The hover delay at `tracking-overlay.tsx:100`.
- The hold-then-play feature at `youtube-player.tsx:158`.
- `src/voice/deepgram-provider.ts:60`.

### 1b. Raw `useEffect` in components (64 calls in 30 files)

| Kind | Count | Where | Right pattern |
|---|---|---|---|
| Fetch-in-effect with a hand-rolled `cancelled`/`stale`/`live` flag | about 20 | `check-frame.tsx:322`, `crossings-panel.tsx:81`, `field-gaps.tsx:27`, `find-all.tsx:36`, `film-list.tsx:86`, `game-setup.tsx:32`, `naming-progress.tsx:34`, `numbers-panel.tsx:40`, `track-identify.tsx:55,68`, `tracking-panel.tsx:46`, `review-client.tsx:237,256,818,838`, `follow-view.tsx:64,73`, `follow-frame.tsx:41`, `tracking-overlay.tsx:123`, `field-overlay.tsx:63` | One `useApi(url, deps)` hook (or SWR); refetch by a key, not by `labelVersion`/`checks.length` counters passed as deps |
| "Latest value" ref effects with no deps | 10 | `anchor-zoom.tsx:20`, `follow-frame.tsx:37`, `review-client.tsx:422`, `stroke-layer.tsx:55`, `track-identify.tsx:48,97,123`, `tracking-request.tsx:65`, `use-clip-strokes.ts:20`, `youtube-player.tsx:93` | `useEffectEvent` (stable in React 19.2+; the repo is on 19.3) |
| Effects reacting to a prop or state change | about 8 | `stroke-layer.tsx:67,72`, `roster-editor.tsx:16`, `loupe.tsx:64`, `youtube-player.tsx:98`, `review-client.tsx:785`, `tracking-overlay.tsx:148`, `use-voice-agent.ts:193` | Do it in the event handler that caused the change, or derive it during render |
| Real external systems (DOM listeners, observers, canvas loops, YouTube, storage, title) | about 26 | `anchor-zoom.tsx:40,52`, `field-map.tsx:137`, `field-overlay.tsx:205`, `stroke-layer.tsx:76`, `tracking-overlay.tsx:393`, `main-follow.tsx:39`, `youtube-player.tsx:170`, `fold.tsx:51`, `review-client.tsx:124,949`, `player-client.tsx:204`, `film-list.tsx:65`, `theme-toggle.tsx:53`, `use-counted-title.ts:12`, and others | Legitimate, but each belongs in a named hook under `src/hooks/` (`useAnimationFrame`, `useResizeObserver`, `useStoredSetting`, `usePoll`) |

Five `// eslint-disable-next-line react-hooks/exhaustive-deps` comments hide stale-closure bugs: `field-map.tsx:181`, `follow-view.tsx:218`, `follow-view.tsx:229`, `main-follow.tsx:115` and `youtube-player.tsx:257`.

### 1c. Comments

The repo has 3,722 comment lines against 32,734 lines of code.
The most commented files are `tracking/links.ts` (222), `db/repo.ts` (156), `db/schema.ts` (134) and `tracking/field.ts` (124).
Most of these describe domain math and are worth keeping.

The slop is in three places:
- **Comments that justify a workaround**, which go away with the 1a fixes: `loupe.tsx:47`, `player-client.tsx:157`, `film-list.tsx:64`, `layout.tsx:24`, `tracking-request.tsx:84`, `use-clip-strokes.ts:25-28`, and `theme-toggle.tsx:33`.
- **Captions on state variables** that restate the name, about 30 in `review-client.tsx`, for example lines 90, 101, 141, 152, 162, 183, 217, 221, 252, 312, 363 and 659.
  A well-named hook (`useNamingQueue`, `useSavedFilter`) replaces both the caption and the 1,800-line component.
- **Comments that point at other files in backticks** (`` (`in-play.ts`) ``, `` (`TrackingOverlay`) ``) rot when files move.

### 1d. Cross-layer imports

None were found.
No `"use client"` file imports `@/db`, `@/auth/server`, `@/tracking/server`, `staging`, `import`, `field-load`, `node:*` or a non-public `process.env`.
`src/lib`, `src/tracking`, `src/db` and `src/auth` never import React or components.
However, nothing enforces this: no `server-only` marker and no import rule.
There is one oddity: `src/components/header.tsx` is a server component (it imports `@/auth/server`) living among client components.

Three `as unknown as` casts bypass the type system: `tracking/field/mappings/route.ts:13`, `db/connect.ts:92` and `db/index.ts:4`.

### 1e. Markdown rules that code could enforce

| Rule (where it lives) | Enforced today? | Deterministic replacement |
|---|---|---|
| Every route or page starts with its auth check (AGENTS.md, REVIEW #2) | Yes, `src/app/access.test.ts` | Delete the prose; the test is the rule |
| Never `.prepare()` (AGENTS.md, REVIEW #5) | No | ESLint `no-restricted-syntax` on `.prepare` in `src/` |
| `.enableRLS()` on every table (AGENTS.md, REVIEW #5) | No | Unit test: every table in `schema.ts` has RLS enabled |
| Run `db:generate` after a schema change (AGENTS.md, REVIEW #5) | No | CI: `npm run db:generate && git diff --exit-code drizzle/` |
| Run `tracking:schema` after a schema change (AGENTS.md, REVIEW #9) | No | CI: regenerate, then `git diff --exit-code tracker/src/film_room_tracker/schema/` |
| The LLM is only reached through `LlmClient` (AGENTS.md) | No | `no-restricted-imports` of LLM SDKs outside `src/llm/` |
| Never feed `coachNote` to the summary (AGENTS.md, REVIEW #3) | No | `no-restricted-syntax` on the identifier `coachNote` in `src/summary/**` |
| Player data only through `src/auth/viewer.ts` (AGENTS.md, REVIEW #3) | Partly (access test) | `no-restricted-imports` of `@/db` in `src/app/players/**` and the player API routes |
| Per-frame drawing reads `PlaybackClock`, not the embed (REVIEW #7) | No | `no-restricted-syntax` on `getCurrentTime` outside `youtube-player.tsx` and the clock |
| Proposed anchors map nothing (REVIEW #6) | No | Only `field-load.ts` and the repo may import the `fieldAnchors` table |
| A new screen is added to `e2e/smoke.spec.ts` (REVIEW #14, verify skill) | No | Unit test: every `page.tsx` path appears in the smoke spec (the same idea as `access.test.ts`) |
| No locale or clock calls in server-rendered UI (REVIEW #1) | Only in e2e | `no-restricted-syntax` on `toLocale*`, `Intl.*`, `Date.now`, `Math.random` in `src/components` and `src/app`, outside one `src/lib/format.ts` |
| Request bodies stay under 4.5 MB (AGENTS.md, REVIEW #4) | No | Test: the largest staged part from `upload.ts` is under the cap |

## 2. Proposed rules

### ESLint (`eslint.config.mjs`)

```js
import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import comments from "@eslint-community/eslint-plugin-eslint-comments/configs";

const TIMER = "Timers in components patch timing. Wait for the real event (onReady, onStateChange, transitionend, a ref callback). A real loop or poll goes through useAnimationFrame / usePoll / useFlash in src/hooks/.";
const EFFECT = "No raw effects in components. Fetch with useApi(); derive values during render; do side effects in the event handler; keep latest values with useEffectEvent; wrap a real external system in a named hook under src/hooks/.";

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  comments.recommended,
  {
    linterOptions: { reportUnusedDisableDirectives: "error" },
    rules: {
      "@eslint-community/eslint-comments/require-description": "error",
      "@eslint-community/eslint-comments/no-restricted-disable": ["error", "react-hooks/exhaustive-deps"],
      "react-hooks/exhaustive-deps": "error",
      "no-warning-comments": ["error", { terms: ["todo", "hack", "fixme", "workaround", "xxx"] }],
      "no-restricted-syntax": [
        "error",
        { selector: "CallExpression[callee.property.name='prepare']", message: "The Supabase transaction pooler forbids prepared statements." },
        { selector: "TSAsExpression > TSAsExpression[typeAnnotation.type='TSUnknownKeyword']", message: "`as unknown as` hides a type error. Fix the type or parse with zod." },
      ],
    },
  },
  {
    files: ["src/components/**", "src/app/**/*.tsx"],
    ignores: ["src/hooks/**"],
    rules: {
      "no-restricted-globals": ["error",
        ...["setTimeout", "setInterval", "requestAnimationFrame", "requestIdleCallback", "queueMicrotask"].map((name) => ({ name, message: TIMER }))],
      "no-restricted-properties": ["error",
        ...["setTimeout", "setInterval", "requestAnimationFrame", "requestIdleCallback"].map((property) => ({ object: "window", property, message: TIMER })),
        { object: "React", property: "useEffect", message: EFFECT },
        { object: "React", property: "useLayoutEffect", message: EFFECT }],
      "no-restricted-imports": ["error", {
        paths: [{ name: "react", importNames: ["useEffect", "useLayoutEffect"], message: EFFECT }],
        patterns: [{ group: ["@/db", "@/db/*", "@/tracking/server", "@/tracking/staging", "@/tracking/import", "@/auth/server", "next/headers"],
          message: "Server code in UI. Load it in a server component or a route and pass the data down." }],
      }],
      "react-hooks/set-state-in-effect": "error",
      "react-hooks/refs": "error",
    },
  },
  {
    files: ["src/lib/**", "src/pen/**", "src/tracking/**", "src/agent/**", "src/summary/**"],
    ignores: ["src/tracking/server.ts", "src/tracking/staging.ts", "src/tracking/import.ts", "src/tracking/field-load.ts"],
    rules: {
      "no-restricted-imports": ["error", { patterns: [
        { group: ["react", "react-dom", "@/components/*", "@/hooks/*"], message: "Pure logic stays free of UI. Move the React part to src/hooks or src/components." },
        { group: ["@/db", "@/db/*", "next/*"], message: "Pure logic takes data as arguments; load it in a route or a *-load.ts file." },
      ] }],
    },
  },
  { files: ["src/**"], ignores: ["src/llm/**"], rules: { "no-restricted-imports": ["error", { patterns: [{ group: ["@anthropic-ai/*", "openai", "@langchain/anthropic", "@langchain/openai"], message: "Reach the LLM only through LlmClient (src/llm) so tests can pass a fake." }] }] } },
  { files: ["src/summary/**"], rules: { "no-restricted-syntax": ["error", { selector: "Identifier[name='coachNote']", message: "Coach notes never reach the summary (players read it)." }] } },
  globalIgnores([".next/**", "out/**", "build/**", "next-env.d.ts", "drizzle/**", ".data/**", "tracker/**"]),
]);
```

ESLint flat config replaces a rule's options when a later block sets the same rule.
So when blocks overlap, merge their `no-restricted-imports` patterns into one block per glob.

### Build-time and compiler checks

- `import "server-only"` at the top of `src/db/index.ts`, `src/auth/server.ts`, `src/tracking/server.ts`, `staging.ts`, `import.ts` and `field-load.ts`.
  The build then fails if a client bundle reaches them, even through a re-export.
- `tsconfig.json`: add `exactOptionalPropertyTypes`, `noImplicitOverride`, `noFallthroughCasesInSwitch`, `noPropertyAccessFromIndexSignature` and `verbatimModuleSyntax`.
- Switch to typescript-eslint `strictTypeChecked` for `no-floating-promises`, `no-misused-promises` (`setInterval(async ...)` in `tracking-request.tsx:72`), `switch-exhaustiveness-check` and `no-unnecessary-condition`.
- CI drift checks for `drizzle/` and the tracking JSON Schemas (see 1e).
- Two new unit tests next to `access.test.ts`: `rls.test.ts` (every table has RLS) and `smoke-coverage.test.ts` (every page is visited by e2e).
- A comment-path check: a small script that fails when a backticked `src/...`, `*.ts` or `*.tsx` name in a comment does not exist.

## 3. Prioritized cleanup plan

Each step is its own PR, and the rule for a pattern lands in the same PR that removes its last example.
That way the codebase never shows an agent the pattern it should copy.

1. **Lock what is already clean** (small, no behaviour change).
   Add `server-only`, the cross-layer `no-restricted-imports`, the LLM-import ban, the `.prepare()` ban, `coachNote` in the summary, and the CI drift checks.
   Add `rls.test.ts` and `smoke-coverage.test.ts`, then delete the matching prose from AGENTS.md and REVIEW.md.
2. **The five `exhaustive-deps` suppressions.**
   These are the likeliest real bugs (stale closures).
   Fix them, then turn on `no-restricted-disable` and `require-description`.
3. **The timing patches in 1a**: `loupe.tsx`, `player-client.tsx`, `theme-toggle.tsx`, the copied download helper, then `use-clip-strokes.ts`.
   Each one needs its e2e path checked by hand, since each exists because of a real race.
4. **`src/hooks/`**: add `useAnimationFrame`, `usePoll`, `useFlash`, `useResizeObserver` and `useStoredSetting`.
   Move the seven rAF loops and two polls behind them, then turn on the timer rule for components.
5. **`useApi()`**: replace the roughly 20 fetch-in-effect copies, and swap version-counter deps for keys.
   Then `useEffectEvent` for the 10 latest-ref effects, and handlers or derivation for the 8 reactive effects.
   Then turn on the effect rule for components.
6. **Split `review-client.tsx`** (about 1,800 lines, 8 effects and about 30 state captions) into feature hooks.
   Delete the captions the hook names replace.
7. **Comments**: drop the workaround comments the fixes made obsolete, and add the comment-path check.
8. **Strict TypeScript and typescript-eslint strictTypeChecked**, one flag per PR, fixing what each one finds.
9. **Prune AGENTS.md** to the domain map that code cannot hold.
   Leave the `next dev` block alone, since it is auto-generated.
