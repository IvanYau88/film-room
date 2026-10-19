# Film Room

Ultimate frisbee film review.
Paste a YouTube link, talk through the plays while you watch, and every player gets their own page of clips to watch back.

- **Review screen.** Embeds the YouTube video, with a timeline strip showing every clip and a side list to accept, edit, delete and jump to clips.
- **Voice tagging.** Your microphone is streamed to Deepgram while you review. A small LangGraph agent turns what you say into draft clips that you confirm in the side list.
- **Hotkeys.** `S` marks a start, `E` marks the end and opens a new clip, so everything works without voice.
- **Team catalog.** Pick a name, see that player's clips grouped by film, and click one to play it in place.
- **Player summary.** "Summarize" reads all of a player's clips and writes strengths, recurring issues and coaching points. Each point links to the clips it came from.

Clips are timestamps only.
YouTube video cannot be downloaded, so playing a clip seeks the embed to the start and pauses at the end.

## Local setup

Requires Node 22 or newer.

```bash
npm install
cp .env.example .env.local
npm run dev
```

With `DATABASE_URL` unset, the app uses an embedded Postgres (PGlite) stored in `.data/pglite`, migrates itself and seeds the 22-name roster, so you can try it with nothing else configured.

To use the real services, fill in `.env.local`:

| Variable | Used for |
| --- | --- |
| `DATABASE_URL` | Postgres connection string. Unset in development uses the embedded database. Required in production. |
| `DEEPGRAM_API_KEY` | Streaming speech-to-text. The server only uses it to mint short-lived browser tokens, the key never reaches the browser. |
| `OPENROUTER_API_KEY` | The LLM behind the voice agent and player summaries, called through [OpenRouter](https://openrouter.ai). |
| `LLM_PROVIDER` | `openrouter` (default), `anthropic` or `mock`. |
| `LLM_MODEL` | Optional model id for the selected provider. Default `openai/gpt-oss-120b:free` on OpenRouter, `claude-opus-5-5` on Anthropic. |
| `ANTHROPIC_API_KEY` | Only with `LLM_PROVIDER=anthropic`. |
| `LLM_EFFORT` | Optional reasoning effort, Anthropic only, default `low`. |

`LLM_PROVIDER=mock` answers from keyword rules with no network, so you can click through the app offline.
Its tags and summaries are not real analysis.
Without a Deepgram key, the "Or type it" box in the voice panel feeds the same agent pipeline.

### Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Start the dev server. |
| `npm run lint` / `npm run typecheck` / `npm test` | Checks. All three should be clean. |
| `npm run db:generate` | Generate a SQL migration after editing `src/db/schema.ts`. |
| `npm run db:migrate` | Apply migrations to `DATABASE_URL` and seed the roster if it is empty. |

## Deploy to Vercel

1. Create a Postgres database on [Neon](https://neon.tech) or [Supabase](https://supabase.com) and copy its pooled connection string.
2. Import this repository in Vercel.
3. Add `DATABASE_URL`, `DEEPGRAM_API_KEY` and `OPENROUTER_API_KEY` as environment variables.
4. Deploy.
   The `vercel-build` script applies migrations and seeds the roster (only into an empty table) before building, so the first deploy sets up the database.
5. Turn on Vercel Deployment Protection in the project settings (Settings, then Deployment Protection) before sharing the URL.
   The app has no login yet, so this protection is what keeps strangers out.

Preview deployments run the same migrations.
Point previews at a separate database if you do not want them touching production data.

## How the voice agent works

1. The browser records the mic and streams it to Deepgram with a short-lived token from `/api/voice/token`.
   Roster names are sent as keyterms so names like "Adusei" and "Sureyya" are heard correctly.
2. While recording, the player's `currentTime` is sampled alongside the audio clock.
   Each transcribed word is placed on the **video clock** (`src/lib/video-clock.ts`), so pausing, rewinding and seeking while you talk do not break the timestamps.
3. After a pause in speech, the words are sent to `/api/agent/turn`, which runs the graph in `src/agent/graph.ts`:

   | Node | What it does |
   | --- | --- |
   | `segment` | Splits the speech into voice commands and per-play thoughts. The LLM only picks word ranges, so times always come from the transcript. |
   | `applyCommands` | Runs `undo`, `make that clip longer` and `mark that for <name>` against the most recent clip. |
   | `resolveNames` | Matches spoken names to the roster, exact first, then a clearly closest near match. Ambiguous or unknown names are **not guessed**: they are attached to the clip and shown in the side list for you to pick. |
   | `draftClips` | Start is backed up 6 seconds from where you began speaking, end is where you stopped, and the LLM chooses a tag and writes a one-line summary. |
   | `awaitReview` | Saves the drafts as `pending` clips and ends. Nothing counts until you accept it in the side list. |

The agent only hears you, not the video, and tags from what you say.
It never describes what happened on the field beyond your words.

Commands in the same burst of speech as a comment are applied before the comment is drafted.
`undo` only removes clips the voice agent made, and a clip's "longer" adds 3 seconds on each side.

The default provider is OpenRouter, which uses the OpenAI-compatible chat completions API with structured JSON output.
Free-tier models are rate limited and vary in how well they follow the output schema, so set `LLM_MODEL` to a stronger model if drafts or summaries come back malformed.
`LLM_PROVIDER=anthropic` calls the Anthropic API directly instead.
To add another provider, add a file in `src/llm/` that returns an `LlmClient` and one case in `src/llm/index.ts`.
The agent and the summaries only depend on that interface, which is also how the tests mock them.

## Privacy and access

There is no login in v1.
Until team login ships, the deployment **must have Vercel Deployment Protection enabled**.
The captain turns this on in the Vercel dashboard.

The API routes are intentionally unauthenticated and rely on that protection.
Without it, anyone with the URL can open any player's page, add or change films, clips and the roster, and trigger voice and summary requests that use your Deepgram and OpenRouter keys.
Player URLs use a name-based slug, so they are easy to guess.
Do not post the deployment URL publicly, and do not disable Deployment Protection, until team login lands.

## Planned follow-ups

Out of scope for v1:

- A highlighter and pen layer to draw on the film, on freeze-frames and while playing.
- Team login, so players only see their own page and edits are restricted.
- Raw video uploads and clip export.
