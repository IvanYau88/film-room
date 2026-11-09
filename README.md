# Film Room

Ultimate frisbee film review.
Paste a YouTube link, talk through the plays while you watch, and every player gets their own page of clips to watch back.

- **Review screen.** Embeds the YouTube video, with a timeline strip showing every clip and a side list to accept, edit, delete and jump to clips.
- **Voice tagging.** Your microphone is transcribed while you review, by default by Whisper running inside your browser (free, no account or key), or optionally by Deepgram. A small LangGraph agent turns what you say into draft clips that you confirm in the side list.
- **Hotkeys.** `S` marks a start, `E` marks the end and opens a new clip, so everything works without voice.
- **Pen and highlighter.** Draw over the video on a clip, on a paused frame or while it plays; the drawing replays in time with the clip, for the coach and on the player's page.
- **Team catalog.** Pick a name, see that player's clips grouped by film, and click one to play it in place.
- **Player summary.** "Summarize" reads all of a player's clips and writes strengths, recurring issues and coaching points. Each point links to the clips it came from.
- **Team login.** Players sign in with a code sent to their email and see only their own page. The coach sees and edits everything, and can add coach notes that players never see.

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
Sign-in works without Supabase too: in `npm run dev`, with `SUPABASE_URL` unset, the sign-in page lets you sign in as the coach or as any player (see [Team login](#team-login)).

To use the real services, fill in `.env.local`:

| Variable | Used for |
| --- | --- |
| `DATABASE_URL` | Postgres connection string, in production the Supabase pooled one (see [Database](#database-supabase)). Unset in development uses the embedded database. Required in production. |
| `DATABASE_CA_CERT` | Optional. The Supabase CA certificate (PEM), so the database connection is verified and not only encrypted. |
| `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` | Email code sign-in through Supabase Auth (see [Team login](#team-login)). Unset in development uses the development sign-in. Required in production. |
| `AUTH_SECRET` | Signs the session cookie: at least 32 random characters. Optional only with the development sign-in (no Supabase). Required whenever Supabase is set, and in production. |
| `COACH_EMAILS` | Comma-separated emails that sign in as the coach. |
| `OPENROUTER_API_KEY` | The LLM behind the voice agent and player summaries, called through [OpenRouter](https://openrouter.ai). |
| `LLM_PROVIDER` | `openrouter` (default), `anthropic` or `mock`. |
| `LLM_MODEL` | Optional model id for the selected provider. Default `openai/gpt-oss-120b:free` on OpenRouter, `claude-opus-5-5` on Anthropic. |
| `ANTHROPIC_API_KEY` | Only with `LLM_PROVIDER=anthropic`. |
| `LLM_EFFORT` | Optional reasoning effort, Anthropic only, default `low`. |
| `SPEECH_PROVIDER` | `whisper` (default) or `deepgram`. See [Speech-to-text](#speech-to-text). |
| `WHISPER_MODEL` | Optional Hugging Face model id for in-browser Whisper. Default `Xenova/whisper-base.en`. |
| `DEEPGRAM_API_KEY` | Optional. Turns on Deepgram as an alternative to in-browser Whisper. The server only uses it to mint short-lived browser tokens, the key never reaches the browser. |

`LLM_PROVIDER=mock` answers from keyword rules with no network, so you can click through the app offline.
Its tags and summaries are not real analysis.
The "Or type it" box in the voice panel feeds the same agent pipeline as speech.

## Speech-to-text

Speech goes through a small provider seam in `src/voice/`.
A provider turns the microphone into words that are already placed on the video clock, and the voice hook sends them to the agent.
The agent, `/api/agent/turn` and the clip pipeline do not know which provider produced the words.

| Provider | Cost | Where it runs |
| --- | --- | --- |
| In-browser Whisper (default) | Free | Your browser, in a Web Worker, using [transformers.js](https://huggingface.co/docs/transformers.js). No key and no server. |
| Deepgram (optional) | Paid | Deepgram's servers, streamed over a WebSocket. Better with names and noisy rooms, and instant. |

**Choosing a provider.**
Whisper is used unless you opt in.
Set `DEEPGRAM_API_KEY` to offer Deepgram: a "Speech recognition" picker then appears in the voice panel, and the choice is remembered in that browser.
Also set `SPEECH_PROVIDER=deepgram` to make it the default for everyone.
`SPEECH_PROVIDER=deepgram` without a key falls back to Whisper.

**What to expect from Whisper.**
- The first time you start voice tagging, the browser downloads the model (about 80 MB for the default) and shows its progress.
  The browser caches it, so later starts take a few seconds.
- The model and its runtime come from Hugging Face and the jsDelivr CDN, so the browser needs to reach those hosts the first time.
- It needs a recent Chrome, Edge, Firefox or Safari with WebAssembly and AudioWorklet.
  Otherwise the panel says so and the typed-note box still works.
- Audio is transcribed in chunks of a few seconds, cut at a pause in your speech where possible, so text appears in bursts and a turn is sent to the agent after you pause.
- It is less reliable than Deepgram on unusual names.
  Names that do not match the roster are never guessed: they come back as "Who is it?" in the side list.
- Set `WHISPER_MODEL` to trade accuracy for speed.
  `Xenova/whisper-tiny.en` is faster and smaller, `Xenova/whisper-small.en` is more accurate and heavier.
  Models without word timestamps, such as Moonshine (`onnx-community/moonshine-base-ONNX`), work too: words are spread evenly over each chunk.

### Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Start the dev server. |
| `npm run lint` / `npm run typecheck` / `npm test` | Checks. All three should be clean. `lint` and `test` also run the tracker's Python checks (`npm run tracker:lint`, `npm run tracker:test`); the first run downloads a pinned `uv` and Python into `tracker/`. |
| `npm run tracking:schema` | Regenerate the tracker's JSON Schemas after editing `src/tracking/schema.ts`. |
| `npm run tracking:import -- --film <id> [--offset <s>] <job folder>` | Import a finished tracker job's folder (`header.json` and `chunks/`) into a film. Uses `DATABASE_URL`, or the embedded database (stop `npm run dev` first). |
| `npm run db:generate` | Generate a SQL migration after editing `src/db/schema.ts`. |
| `npm run db:migrate` | Apply migrations to `DATABASE_URL` and seed the roster if it is empty. |

## Database (Supabase)

Production uses a Postgres database on [Supabase](https://supabase.com).
Local development keeps using the embedded PGlite database, so none of this is needed to run the app on your machine.

1. In the Supabase dashboard, create a project and choose a strong database password.
2. Open the project's **Connect** dialog and copy the **Transaction pooler** connection string (port `6543`, host `*.pooler.supabase.com`).
   Replace `[YOUR-PASSWORD]` with the password, percent-encoding any special characters (`@` becomes `%40`).
   This is your `DATABASE_URL`.
   The **Session pooler** string (port `5432`) also works.
   Do not use the *Direct connection* host (`db.<ref>.supabase.co`): it is IPv6 only, and Vercel builds and functions need IPv4.
3. Create the tables and seed the roster by running the migration once from your machine:

   ```bash
   DATABASE_URL='postgresql://postgres.<ref>:<password>@aws-0-<region>.pooler.supabase.com:6543/postgres' npm run db:migrate
   ```

   It applies everything in `drizzle/`, then seeds the 22-name roster only if the roster table is empty.
   Running it again is safe.
   The Vercel build runs the same command (see below), so this step is only needed to set up the database before the first deploy, or to check the connection.

How the app connects (`src/db/connect.ts`):

- SSL is always on, except for `localhost`.
  By default the connection is encrypted but the server certificate is not verified, because Supabase's poolers use a certificate signed by Supabase's own CA, which Node does not trust.
  The app logs one warning at startup while this is the case for a non-local host.
  An `sslmode=` in the connection string is honoured (`disable`, `verify-full`) but never lets `pg` switch to its stricter default.
- Optional: verify the server certificate.
  1. In the Supabase dashboard open **Database settings, SSL Configuration** and download the CA certificate (`prod-ca-2021.crt` or its successor).
     It is a public certificate, but keep it out of the repo anyway: put it in the environment.
  2. Set `DATABASE_CA_CERT` to its contents, for example `DATABASE_CA_CERT="$(cat prod-ca-2021.crt)"` locally, or paste the whole PEM into the Vercel environment variable (a literal `\n` is accepted for newlines).
  The connection is then verified (`rejectUnauthorized: true`) and the warning goes away.
  Setting it is never required.
- No prepared statements are used, which the transaction pooler requires.
  Do not add `.prepare()` calls in `src/db/repo.ts`.
- The pool is small (5 connections per function instance) and gives up on a connection after 10 seconds.
- Every table has row level security enabled with no policies (`drizzle/0001_enable_rls.sql`).
  Supabase exposes the `public` schema through its Data API, and its `anon` key is public, so without this anyone could read and write your tables over that API.
  The app connects as the `postgres` role, which bypasses row level security, so it is unaffected.
  If you connect with a different role, give it `BYPASSRLS` or add policies.

Schema changes: edit `src/db/schema.ts`, run `npm run db:generate` and commit the new SQL in `drizzle/`.
The next deploy applies it.

## Deploy to Vercel

The app deploys as a standard Next.js project.
No `vercel.json` is needed: Vercel detects Next.js, uses the `vercel-build` script from `package.json` as the build command, and the two routes that call the LLM set their own `maxDuration` (60 seconds) in their route files.

1. Set up the Supabase database as described above and keep the pooled `DATABASE_URL`.
2. Push this repository to GitHub (or GitLab or Bitbucket).
3. In Vercel choose **Add New, Project** and import the repository.
   Leave the framework preset as Next.js and the build and output settings as detected.
   Node 22 or newer is used, from `engines` in `package.json`.
4. Under **Environment Variables** add these for Production, and for Preview if you use preview deployments:

   | Variable | Value |
   | --- | --- |
   | `DATABASE_URL` | The Supabase pooled connection string. **Required**: the build runs the migration and fails without it. |
   | `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` | **Required** for sign-in. See [Team login](#team-login). |
   | `AUTH_SECRET` | **Required**: the output of `openssl rand -base64 32`. Changing it signs everyone out. |
   | `COACH_EMAILS` | **Required**: the coaches' emails, comma-separated. |
   | `OPENROUTER_API_KEY` | Your OpenRouter key. **Required** with the default `LLM_PROVIDER`. |
   | `LLM_MODEL` | Recommended: an OpenRouter model id. The free default is rate limited and can return malformed JSON. |
   | `SPEECH_PROVIDER` | Optional. Leave unset for in-browser Whisper. `deepgram` makes Deepgram the default. |
   | `DEEPGRAM_API_KEY` | Optional. Only if you want Deepgram offered as an alternative. |
   | `DATABASE_CA_CERT` | Optional. Supabase CA certificate, to verify the database connection. |
   | `WHISPER_MODEL` | Optional. Hugging Face model id for in-browser Whisper. |
   | `TRACKING_ENABLED` | Optional. Coach-only [player tracking](#player-tracking-in-progress): the signed-in coach uploads each finished job's result folder on the review screen. Leave `TRACKER_URL` unset, since Vercel cannot reach the tracker on the coach's machine. |

5. Click **Deploy**.
   The `vercel-build` script runs `npm run db:migrate` and then `next build`, so each deploy applies new migrations before the new code goes live and seeds the roster into an empty database.
6. Keep **Settings, Deployment Protection** enabled (Vercel Authentication) until team login is deployed and checked, as described in [Team login](#team-login).
   Only then relax it for Production, so players can reach the site.
   See [Privacy and access](#privacy-and-access).

Preview deployments run the same migration against whatever `DATABASE_URL` they are given.
Point previews at a separate Supabase project, or accept that they share production data and schema.

Vercel applies a changed environment variable only to new deployments, so redeploy after changing one.

## Team login

Everyone signs in with a one-time code sent to their email, through [Supabase Auth](https://supabase.com/docs/guides/auth) on the same Supabase project as the database.

| Who | Signs in with | Sees |
| --- | --- | --- |
| Coach | An email listed in `COACH_EMAILS` | Everything, as before: films, the review screen, every player page, the roster, summaries, coach notes and tracking. |
| Player | The email the coach set next to their name on the roster | Their own page only: their accepted clips with the shared note and the coach's drawings, and their latest summary. Read-only. |

A player never sees coach notes, voice transcripts, unconfirmed drafts, the other players in a clip, other players' pages, the review screen or anything from tracking.
Every API route and page checks this on the server (`src/auth/server.ts`), and `src/app/access.test.ts` calls every route and page as a signed-out visitor, a player and the coach.
The player's copy of a clip is built field by field in `clipForPlayer` (`src/auth/viewer.ts`), so a field added to clips later stays hidden until someone decides players may see it.
Summaries are written from the shared notes only, never from coach notes, because players read them.

**Coach notes.** Each clip has a "Coach note" under the shared note in the clip editor.
It shows on the coach's screens with a dashed outline and is never sent to a player.

**Adding players.** On **Team, Edit roster**, type each player's email next to their name and press Save.
They can then open the site, enter that email and type the code they are sent.
Removing the email (or the player) stops them from signing in, straight away, even if they are signed in already.
Adding or removing a coach means changing `COACH_EMAILS` and redeploying.

**Sessions.** A sign-in lasts 90 days on that browser.
"Sign out" in the header ends it.
Changing `AUTH_SECRET` signs everyone out.

### Why email codes

- Supabase's built-in email sender only delivers to members of your Supabase organization and allows 2 emails an hour, so it cannot sign in a team of 20 to 30 players ([Supabase: custom SMTP](https://supabase.com/docs/guides/auth/auth-smtp)).
  Any email method therefore needs a custom SMTP sender, and free ones are enough: Gmail allows about 500 emails a day and Brevo's free plan 300, while a team signs in a few times a season.
- A code works when the email is read on a phone and the site is open on a laptop, and it cannot be used up by an email scanner that opens links, which breaks magic links in some school and work inboxes.
- Every player has an email; not every player has, or wants to use, a Google or other account.

The browser never talks to Supabase.
The server checks that an email is on the team before it asks Supabase to send a code, so nobody can use the sign-in form to send emails to strangers or spend the email quota.
After Supabase confirms a code, the app ends that Supabase session and sets its own signed, HttpOnly cookie, so Supabase is only involved at sign-in.
Wrong codes are capped per email and per network, and so are code requests (`src/auth/rate-limit.ts`), on top of Supabase's own limits.

### Setting it up (Supabase and Vercel dashboards)

1. **Email sender.** In the Supabase dashboard open **Authentication, Emails, SMTP Settings** and turn on custom SMTP.
   Free options:
   - Gmail: use a Google account with 2-Step Verification, create an [app password](https://myaccount.google.com/apppasswords), then host `smtp.gmail.com`, port `465`, username the Gmail address, password the 16-character app password, sender email the same address.
   - [Brevo](https://www.brevo.com) free plan: verify your sender email in Brevo, then use the SMTP server, port, login and SMTP key from Brevo's **SMTP & API** page.

   Set the sender name to "Film Room".
2. **Templates.** In **Authentication, Emails, Templates**, edit both **Magic Link** and **Confirm signup** (a player's first sign-in uses the second) so they send the code and no link:
   - Subject: `Your Film Room sign-in code`
   - Body: `<p>Your Film Room sign-in code is <strong>{{ .Token }}</strong>.</p><p>It expires in 10 minutes. If you did not ask for it, you can ignore this email.</p>`

   The body must contain `{{ .Token }}` and must not contain `{{ .ConfirmationURL }}`.
3. **Codes.** In **Authentication, Sign In / Providers, Email**: keep the Email provider and "Allow new users to sign up" on (the app only ever asks for codes for team emails), set **Email OTP Expiration** to `600` seconds, and set **Email OTP Length** to `8`.
   The sign-in form accepts 6 to 10 digits.
4. **Rate limits.** In **Authentication, Rate Limits**, raise **Rate limit for sending emails** to about `100` per hour, so the whole team can sign in at the same practice.
   The default with custom SMTP is 30 per hour.
5. **Keys.** From **Project Settings, API Keys**, copy the **publishable** key (`sb_publishable_...`; the legacy `anon` key also works) and the project URL, `https://<project-ref>.supabase.co`.
6. **Vercel.** Under **Settings, Environment Variables**, add `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `AUTH_SECRET` (`openssl rand -base64 32`) and `COACH_EMAILS` for Production (and Preview, if previews should have sign-in), then redeploy.
   Until they are set, the sign-in page lists what is missing and nobody can sign in.
7. **Check it, still behind Deployment Protection.** Sign in as the coach.
   Add your own second email to one player on the roster, then in a private window sign in as that player and check that you see only that player's page, with no coach notes, and that `/`, `/players`, `/roster` and another player's page are refused.
8. **Then open it up.** Only after step 7, open **Settings, Deployment Protection** and relax Vercel Authentication for Production (for example "Standard Protection", which protects previews only), so teammates can reach the site.
   Keep previews protected if they share the production database.

## How the voice agent works

1. The browser records the mic and gives it to the chosen speech provider (see [Speech-to-text](#speech-to-text)).
   Whisper cuts the audio into chunks of a few seconds and transcribes each in a Web Worker.
   Deepgram gets a short-lived token from `/api/voice/token` and streams the audio, with roster names sent as keyterms so names like "Adusei" and "Sureyya" are heard correctly.
2. While recording, the player's `currentTime` is sampled alongside the audio clock.
   Each transcribed word is placed on the **video clock** (`src/lib/video-clock.ts`), so pausing, rewinding and seeking while you talk do not break the timestamps.
   Both providers hand the voice hook the same thing: final words with video times, plus a signal when you pause.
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

## Drawing on clips

On the review screen, **Draw** (or `D`) turns on the pen layer for the clip being reviewed: the one last played from its card or the timeline.
Drawing needs a clip being played, so play one first; the toolbar under the video says which clip the drawing goes to.
A stroke stays with the clip it was started on, even if playback runs past the clip before the pen lifts.

- **Pen or highlighter**, in yellow, red, blue or white.
  Mouse, touch and stylus all draw (pointer events), on a phone too.
- **While paused**, a drawing is a freeze-frame annotation: when the clip replays, playback pauses on that frame for a few seconds to show it ("Paused on a drawing"), then plays on, and the drawing fades soon after.
- **While playing**, the line is drawn as the video runs, and replays point by point at the moments it was drawn, then stays two seconds and fades.
- **Undo** (`Ctrl+Z`/`Cmd+Z`) removes the clip's last drawing; **Clear** removes all of them after a confirmation.
  **Done** (or `D`) turns the pen off.
  While the pen is on it covers YouTube's own controls, so the toolbar has a play/pause button (`Space` works too), and tracking boxes are hidden.

Each stroke is saved as soon as it is drawn, one request per stroke.
Clip lists (the review screen, voice turns, player pages) carry no drawings: a clip's drawings are loaded when it is played (`GET /api/clips/<id>/strokes`).
A clip starts once they are in, or after 1.5 seconds at most, and drawings that come later still show; a request that fails or takes over 10 seconds is dropped, so playing the clip again retries.
Points are stored as fractions of the 16:9 player picture, the box YouTube draws the video in, so a drawing lines up at any player size (letterboxed footage sits in the same place inside it at every size).
Times are on the video clock: the embed reports its time only about four times a second, so the drawing layer reads it every animation frame and runs on smoothly between reports (`src/lib/playback-clock.ts`).
Strokes live in the `clip_strokes` table, one row per stroke, and are deleted with their clip.
The logic is in `src/pen/`.

A player sees the drawings on their own accepted clips, replayed the same way, and cannot change them; only the coach can draw, undo or clear (`/api/clips/<id>/strokes...`).
Drawing on follow-crop playback is not built.

## Player tracking (in progress)

An offline tracking pass runs once per game on the original drone video and finds every player's box in every frame, with a track ID that stays with the player.
The worker is `tracker/`, a separate Python service with a job API, running on the coach's machine and its AMD GPU; see [`tracker/README.md`](tracker/README.md).
The result format is tracking schema version 1, defined in `src/tracking/schema.ts`.

In the app, tracking is **coach-only and off by default**. With it off, every page is exactly as before.
The signed-in coach (see [Team login](#team-login)) is the only one who can use it; there is no separate tracking passcode.

| Variable | Used for |
| --- | --- |
| `TRACKING_ENABLED` | `true` turns tracking on for the coach. |
| `TRACKER_URL`, `TRACKER_API_TOKEN` | Optional: also import a job by its id straight from the tracker service (`http://127.0.0.1:8765` and its token). Only for a server that can reach the coach's machine, so not the hosted site; uploading the result folder needs neither. |

How the coach uses it:

1. Run the tracker on the game file, then on the film's review screen choose **Upload result folder** and pick the finished job's `result` folder: `jobs\<job id>\result` in the tracker's data folder (`%LOCALAPPDATA%\film-room-tracker\data` by default).
   The browser sends `header.json`, then each `chunks/NNNN.json.gz` in its own request (every request stays under Vercel's 4.5 MB limit), then asks the server to finish, which checks the whole run exactly as any import is checked and only then replaces the film's tracking.
   A folder with missing chunks, a file over 4 MB, or a result from a newer schema is refused with the reason, and a failed or cancelled upload leaves the film's tracking as it was.
   If the answer to finishing is lost, the run may already have replaced the film's tracking, so the panel asks the coach to reload the page to see the result.
   Where the server can reach the tracker service (`TRACKER_URL`), the job can be imported by id instead; `npm run tracking:import` does the same from the command line.
2. Set the **sync offset** if the file and the YouTube video do not start together: YouTube time = file time + offset. "Boxes earlier" and "Boxes later" nudge it by one processed frame.
3. Pause the video: the tracked boxes appear over it. Click a box and pick the player from the roster.
   The name applies to the whole track, or "From m:ss on" when the tracker swapped two players.
   While a clip is being reviewed, the player is added to the clip too; clicking an already named box adds that player to the clip in one click.
4. When a named player's track breaks, the new track that appears near where it ended shows a dashed "Name?" box; "Yes, it's Name" confirms it.
   The suggestion comes from a likelihood model (`src/tracking/links.ts`): where the player should be after the gap (from how fast they were moving), box size, and re-entry at the frame edge they left by, weighed against "this is someone else" (bench, spectators), with each player given to at most one track at a time.
   It suggests a name only when it is about 90% sure, offers "Name? Alex or Sam" when it is torn between two players, and says nothing for likely non-players or breaks longer than 8 s.
   Runs imported before the model recorded each track's end velocity (re-import to get it) get fewer suggestions in crowds. Nothing is applied without a click.
5. **Follow player** on a saved clip plays it zoomed in on one named player, with a camera that eases after them and pulls back out when they are lost for over a second. "Boxes" and "Follow" toggle the overlay and the zoom.
   YouTube's embed cannot supply the video frames needed for the follow crop, so this plays the coach's own copy of the tracked file, chosen with "Choose the video file". The file is opened in the browser and never uploaded; the choice lasts until the page is reloaded, and a warning shows if its length or size does not match the tracked file.
   Without the file it shows a schematic of the tracked boxes over the clip.
6. **Throws**, when the job ran with disc tracking (`--set disc.enabled=true`, tracker README "Disc tracking"): the disc shows as a yellow dot with a short trail, and the Throws panel lists each flight with the players at both ends.
   Where the tracker followed the disc back to the release it ranks the likely throwers (tracker README, "Who threw it"); the first is the thrower, the row offers the others ("Or was it track 12?") until the throw is drafted, and one click picks that track as the thrower.
   The pick is kept with the run, never made by the tracker, and a throw without those candidates (an older result) works as before.
   "Name" pauses on the release so the coach can name the thrower and receiver. "Draft clips" creates a pending clip ("Josh to Ryan", a coaching point, from 2 s before the release to 1.5 s after the catch) for each throw whose two players are both named; throws with an unnamed end are left for the coach, never guessed.
   Each flight is drafted at most once per run, so dismissing a draft does not bring it back.

Results are stored per film in Postgres (`tracking_runs`, `tracking_chunks` holding the worker's gzipped 10-second chunks, `track_labels` mapping a run, track id and time range to a player; disc flights stay in the run's stored header). Importing again replaces the run and its names.
An upload in progress is staged in `tracking_uploads` and `tracking_upload_chunks` and deleted once finished; one left unfinished is discarded when the film's next upload starts, or after a day when any upload starts.
Not yet built: the vision hint provider, and follow-crop on player pages (it is coach-only for now, like the rest of tracking; team login is what lets players see their own follow-crop clips later).

## Privacy and access

Every page and API route needs a signed-in coach or player, checked on the server; see [Team login](#team-login) for who sees what.
Keep Vercel Deployment Protection enabled until team login is deployed and checked (steps 7 and 8 of [Setting it up](#setting-it-up-supabase-and-vercel-dashboards)); after that it can be relaxed for Production.

Only the coach can add or change films, clips, drawings and the roster, or trigger voice and summary requests that use your OpenRouter key (and Deepgram's, if you enabled it).
Player URLs use a name-based slug, which is fine now: a player who guesses another player's URL gets a 404.

Tracking routes (`/api/films/<id>/tracking...`) answer 404 while tracking is off, 401 when signed out and 404 to a player, and no player page reads tracking or position data.
For tracking footage handling and local service access, see [What leaves the machine](tracker/README.md#what-leaves-the-machine).

Every table has row level security enabled with no policies, so Supabase's Data API exposes nothing; the app connects as the `postgres` role (see [Database](#database-supabase)).
The Supabase publishable key stays on the server.

## Planned follow-ups

Out of scope for v1:

- Raw video uploads and clip export.
