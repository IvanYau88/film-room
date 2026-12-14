import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import comments from "@eslint-community/eslint-plugin-eslint-comments/configs";

// Each message names the fix, so the error teaches the architecture instead of inviting a workaround.
const LLM_SDK = {
  group: ["@anthropic-ai/*", "openai", "openai/*", "@langchain/anthropic", "@langchain/openai"],
  message: "Reach the LLM only through LlmClient (src/llm), so tests can pass a fake.",
};
const SERVER = {
  group: ["@/db", "@/db/*", "@/auth/server", "@/auth/session", "@/auth/passwords", "@/auth/team-codes", "@/auth/email", "@/auth/password-reset", "@/email", "@/email/*", "@/tracking/server", "@/tracking/staging", "@/tracking/import", "@/tracking/field-load", "@/tracking/helper-auth", "next/headers"],
  allowTypeImports: true,
  message: "Server code in a component. Load it in a page, layout or route and pass the data down as props.",
};
const UI = {
  group: ["react", "react-dom", "react/*", "@/components/*"],
  message: "Pure logic stays free of UI, so it runs in tests and on the server. Move the React part to src/components.",
};
const DATA = {
  group: ["@/db", "@/db/*", "next/*", "@/auth/server", "@/tracking/server"],
  allowTypeImports: true,
  message: "Pure logic takes its data as arguments. Load it in a route or a *-load.ts file and pass it in.",
};
const restrict = (...patterns) => ["error", { patterns }];

const TIMER =
  "A timer in a component guesses at timing. Wait for the real event instead (the player's onReady or onStateChange, " +
  "a ref callback, a view transition). A real loop, poll or delay goes through useAnimationFrameEffect, " +
  "usePollEffect, useTimeout or useFlash in src/hooks/.";
const TIMERS = ["setTimeout", "setInterval", "requestAnimationFrame", "requestIdleCallback"];

const NO_PREPARE = {
  selector: "CallExpression[callee.property.name='prepare']",
  message: "The Supabase transaction pooler forbids prepared statements; run the query directly.",
};
const NO_COACH_NOTE = {
  selector: "Identifier[name='coachNote']",
  message: "The summary goes to players: coach notes never reach it.",
};

// Server-side modules inside src/tracking; the rest of the folder is pure logic.
const TRACKING_SERVER = ["src/tracking/server.ts", "src/tracking/staging.ts", "src/tracking/import.ts", "src/tracking/field-load.ts", "src/tracking/helper-auth.ts"];

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    // The effect hooks in src/hooks take an effect's setup and dependency list: the hooks rules check their call
    // sites like useEffect's, and let effect events be called from them.
    settings: { "react-hooks": { additionalEffectHooks: "^(useAnimationFrameEffect|usePollEffect)$" } },
  },
  comments.recommended,
  {
    linterOptions: { reportUnusedDisableDirectives: "error" },
  },
  {
    files: ["**/*.{ts,tsx}"],
    rules: {
      // A missing dependency is a stale value waiting to happen. Declare it; read a value without re-running the
      // effect through useEffectEvent; pass a value an effect only needs once as the effect event's result.
      "react-hooks/exhaustive-deps": "error",
      "@eslint-community/eslint-comments/no-restricted-disable": ["error", "react-hooks/exhaustive-deps"],
      // Every other exception says why, so the next reader can judge whether it still holds.
      "@eslint-community/eslint-comments/require-description": "error",
    },
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/llm/**"],
    rules: {
      "no-restricted-imports": restrict(LLM_SDK),
      "no-restricted-syntax": ["error", NO_PREPARE],
    },
  },
  {
    // The hooks that wrap an effect take its dependency list from the caller, where it is checked
    // (additionalEffectHooks above): the one place that rule may be switched off, with a reason.
    files: ["src/hooks/**/*.ts"],
    rules: { "@eslint-community/eslint-comments/no-restricted-disable": "off" },
  },
  {
    files: ["src/components/**/*.{ts,tsx}", "src/hooks/**/*.ts"],
    rules: { "no-restricted-imports": restrict(LLM_SDK, SERVER) },
  },
  {
    files: ["src/components/**/*.{ts,tsx}", "src/app/**/*.{ts,tsx}"],
    // The adapter around YouTube's iframe API: the API reports no time changes, so polling the time and timing a hold
    // on a drawing are what it is for.
    ignores: ["**/*.test.{ts,tsx}", "src/components/youtube-player.tsx"],
    rules: {
      "no-restricted-globals": ["error", ...[...TIMERS, "queueMicrotask"].map((name) => ({ name, message: TIMER }))],
      "no-restricted-properties": ["error", ...TIMERS.map((property) => ({ object: "window", property, message: TIMER }))],
    },
  },
  {
    files: ["src/lib/**/*.ts", "src/pen/**/*.ts", "src/summary/**/*.ts", "src/agent/**/*.ts", "src/tracking/**/*.ts"],
    ignores: ["**/*.test.ts", ...TRACKING_SERVER],
    rules: { "no-restricted-imports": restrict(LLM_SDK, UI, DATA) },
  },
  {
    files: ["src/summary/**/*.ts"],
    ignores: ["**/*.test.ts"],
    rules: { "no-restricted-syntax": ["error", NO_PREPARE, NO_COACH_NOTE] },
  },
  globalIgnores([".next/**", "out/**", "build/**", "next-env.d.ts", "drizzle/**", ".data/**", "tracker/**"]),
]);
