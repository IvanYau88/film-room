# Film Room

Ultimate frisbee film review.

Paste a YouTube link, talk through the plays while you watch, and every player gets their own page of clips to watch back.

- **Films.** Each film in the list shows its clips and any drafts still to review ("1 draft to review"), with a line above the list saying how many films have drafts waiting; from six films there is a search box (title or date, like "nov 9" or "regionals").
- **Review screen.** Laid out like an editing program: the YouTube video, the clips beside it to accept, edit, delete and jump to, and a timeline of points, clips and throws along the bottom.
- **Voice tagging.** Your microphone is transcribed while you review, by default by Whisper running inside your browser (free, no account or key), or optionally by Deepgram. A small LangGraph agent turns what you say into draft clips that you confirm in the side list. With two or more drafts whose names are all settled, **Accept all** (or **Accept N ready**) accepts them in one click; a draft with a heard name to check stays for you.
- **Hotkeys.** `S` marks a start, `E` marks the end and opens a new clip, so everything works without voice.
- **Pen and highlighter.** Draw over the video on a clip, on a paused frame or while it plays; the drawing replays in time with the clip, for the coach and on the player's page.
- **Team catalog.** Each player's card shows their clip count, the latest film they have one in and a bar of positive, negative and coaching clips; order the cards by name, most clips, or longest without a clip (who has had no feedback lately). Pick a name, see that player's clips grouped by film, and click one to play it in place. **Play all** plays every clip on the page back to back, with Previous, Next and Stop. Buttons above the list show only one kind (Positive, Negative, Coaching point), with how many of each; Play all then plays just those. Clips not yet played on that device are marked **New**, with a count above the list (remembered in the browser, `src/components/watched-clips.ts`).
- **Player summary.** "Summarize" reads all of a player's clips and writes strengths, recurring issues and coaching points. Each point links to the clips it came from.
- **Team login.** Players make an account with a username and password and join through the coach's invite link. An email is optional, only for resetting a forgotten password. A player sees only their own page. The coach sees and edits everything, and can add coach notes that players never see.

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
Sign-in needs no setup either: in `npm run dev`, with `AUTH_SECRET` unset, the sign-in page also lets you sign in as the admin, a coach or any player (see [Team login](#team-login)).

To use the real services, fill in `.env.local`:

| Variable | Used for |
| --- | --- |
| `DATABASE_URL` | Postgres connection string, in production the Supabase pooled one (see [Database](#database-supabase)). Unset in development uses the embedded database. Required in production. |
| `DATABASE_CA_CERT` | Optional. The Supabase CA certificate (PEM), so the database connection is verified and not only encrypted. |
| `AUTH_SECRET` | Signs the session cookie: at least 32 random characters. Required in production. Unset in development turns on the development "sign in as" (see [Team login](#team-login)). |
| `COACH_SETUP_CODE` | A secret of at least 12 characters: an account made with it typed as its invite code becomes a coach. Only needed to set up a coach account. |
| `OPENROUTER_API_KEY` | The LLM behind the voice agent and player summaries, called through [OpenRouter](https://openrouter.ai). |
| `LLM_PROVIDER` | `openrouter` (default), `anthropic` or `mock`. |
| `LLM_MODEL` | Optional model id for the selected provider. Default `openai/gpt-oss-120b:free` on OpenRouter, `claude-opus-5-6` on Anthropic, which needs the organization to allow 30-day data retention; with zero data retention set `claude-opus-5-5`. |
| `ANTHROPIC_API_KEY` | Only with `LLM_PROVIDER=anthropic`. |
| `LLM_EFFORT` | Optional reasoning effort, Anthropic only, default `low`. |
| `SPEECH_PROVIDER` | `whisper` (default) or `deepgram`. See [Speech-to-text](#speech-to-text). |
| `WHISPER_MODEL` | Optional Hugging Face model id for in-browser Whisper. Default `Xenova/whisper-base.en`. |
| `DEEPGRAM_API_KEY` | Optional. Turns on Deepgram as an alternative to in-browser Whisper. The server only uses it to mint short-lived browser tokens, the key never reaches the browser. |
| `EMAIL_PROVIDER` | `resend` or `mock`. Default `resend` when `RESEND_API_KEY` is set, otherwise `mock`, which writes each email (link included) to the server log. See [Email](#email). |
| `RESEND_API_KEY` | Only with `EMAIL_PROVIDER=resend`: a [Resend](https://resend.com) API key with sending access. |
| `EMAIL_FROM` | Only with `EMAIL_PROVIDER=resend`: the sender, on a domain verified in Resend, for example `Film Room <team@films.example.com>`. |
| `APP_URL` | The site's address for links in emails, for example `https://films.example.com`. In production it defaults to Vercel's production domain; in development to `http://localhost:3000`. |

`LLM_PROVIDER=mock` answers from keyword rules with no network, so you can click through the app offline.
Its tags and summaries are not real analysis.
The "Or type it" box in the voice panel feeds the same agent pipeline as speech.

### End-to-end check

`npm run e2e` drives the real pages in Chromium (Playwright): the film list, the review screen and every tab,
the Team page and a player page. It seeds its own embedded database (`e2e/seed.ts`, in `.data/e2e`, never your
`.data/pglite`) with one film, the 45 s tracking fixture, a name, a field anchor, a clip and a helper key, then
starts `next dev` on port 3100 with the server in UTC and the browser in Chicago time. A page fails on any
console error (a hydration mismatch among them), a lost theme, or anything wider than the window; screenshots
of every page land in `test-results/e2e/shots/`. Pull requests that change the pages, components or app routes run it in CI
(`.github/workflows/e2e.yml`, screenshots as an artifact); use Run workflow to run it on any branch. Where Playwright cannot download its browser, use an installed Chrome:
`PLAYWRIGHT_CHROME=/usr/bin/google-chrome npm run e2e`. Stop any other `next dev` in this folder first.
`.claude/skills/verify` and `REVIEW.md` are the routine before committing.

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

### Database changes

A deploy runs the migrations before Vercel builds the new code, and the old code keeps serving until the new build is live (or for good, if the build fails). So a migration must never take away something the running code uses: no dropped or renamed tables, columns or types, and no changed column types. Add the new thing, ship code that stops using the old one, then drop it in a later migration. `src/db/migrations.test.ts` fails on a migration that does, unless it carries `-- reviewed: destructive` with the reason.

## Deploy to Vercel

The app deploys as a standard Next.js project.
`vercel.json` only turns off Vercel's own Git deployments (see [Deploying from GitHub Actions](#deploying-from-github-actions)); otherwise Vercel detects Next.js, uses the `vercel-build` script from `package.json` as the build command, and the two routes that call the LLM set their own `maxDuration` (60 seconds) in their route files.

1. Set up the Supabase database as described above and keep the pooled `DATABASE_URL`.
2. Push this repository to GitHub (or GitLab or Bitbucket).
3. In Vercel choose **Add New, Project** and import the repository.
   Leave the framework preset as Next.js and the build and output settings as detected.
   Node 22 or newer is used, from `engines` in `package.json`.
4. Under **Environment Variables** add these for Production, and for Preview if you use preview deployments:

   | Variable | Value |
   | --- | --- |
   | `DATABASE_URL` | The Supabase pooled connection string. **Required**: the build runs the migration and fails without it. |
   | `AUTH_SECRET` | **Required**: the output of `openssl rand -base64 32`. Changing it signs everyone out. |
   | `COACH_SETUP_CODE` | To make the first coach account: a long random secret, for example `openssl rand -base64 18`. See [Team login](#team-login). |
   | `OPENROUTER_API_KEY` | Your OpenRouter key. **Required** with the default `LLM_PROVIDER`. |
   | `LLM_MODEL` | Recommended: an OpenRouter model id. The free default is rate limited and can return malformed JSON. |
   | `SPEECH_PROVIDER` | Optional. Leave unset for in-browser Whisper. `deepgram` makes Deepgram the default. |
   | `DEEPGRAM_API_KEY` | Optional. Only if you want Deepgram offered as an alternative. |
   | `DATABASE_CA_CERT` | Optional. Supabase CA certificate, to verify the database connection. |
   | `WHISPER_MODEL` | Optional. Hugging Face model id for in-browser Whisper. |
   | `TRACKING_ENABLED` | Optional. Coach-only [player tracking](#player-tracking-in-progress): the signed-in coach uploads each finished job's result folder on the review screen. Leave `TRACKER_URL` unset, since Vercel cannot reach the tracker on the coach's machine. |
   | `RESEND_API_KEY`, `EMAIL_FROM` | Optional: password reset by email (see [Email](#email)). Without them nothing offers an email and the coach resets passwords. |
   | `APP_URL` | Optional: the address links in emails point at, if not the Vercel production domain (a custom domain). |
   | `TRACKER_HELPER_TOKEN` | Optional, with `TRACKING_ENABLED`: 32 or more random characters (`openssl rand -base64 32`). Turns on **Track this film**, which the [tracking helper](#the-tracking-helper) on the coach's PC works. Give the same token to the helper. It opens only the helper's routes. |

5. Click **Deploy**.
   The `vercel-build` script runs `npm run db:migrate` and then `next build`, so each deploy applies new migrations before the new code goes live and seeds the roster into an empty database.
6. Keep **Settings, Deployment Protection** enabled (Vercel Authentication) until team login is deployed and checked, as described in [Team login](#team-login).
   Only then relax it for Production, so players can reach the site.
   See [Privacy and access](#privacy-and-access).

Preview deployments run the same migration against whatever `DATABASE_URL` they are given.
Point previews at a separate Supabase project, or accept that they share production data and schema.

Vercel applies a changed environment variable only to new deployments, so redeploy after changing one.

### Deploying from GitHub Actions

On Vercel's Hobby plan a deployment started by a push is blocked unless the commit's author is the account owner ("the commit author doesn't have permission to create deployments for this project"), so a collaborator's merge to `main` never goes live.
`.github/workflows/deploy.yml` fixes this: on every push to `main` it creates the production deployment through the Vercel API with the owner's token, then waits for the build.
Vercel still does the build, so `vercel-build` (migrations, then `next build`) and the project's environment variables work as before.
Anyone who can merge to `main` can now deploy, with no Vercel seat.

The same workflow checks every pull request, and gates the deploy on it: `npx eslint .`, `npm run typecheck` and `npx vitest run` must pass before `main` is deployed.
The browser smoke run (`e2e.yml`) and the tracker's Python lint and tests (`tracker.yml`) are separate workflows that run only when they can matter: pull requests that change the web pages, and changes under `tracker/`.
Neither blocks a deploy.
Draft pull requests skip these checks until they are marked ready for review, and a merge that only changes Markdown does not deploy.
`main` is protected: a pull request merges only once `check` has passed, so every pull request runs it, documentation-only ones included.
The slow checks stay narrow so a pull request gets its answer sooner: use Run workflow to run any of them on a branch they would otherwise skip.

One-time setup, in this order:

1. In Vercel, **Account Settings, Tokens**: create a token scoped to the team that owns the project.
2. In GitHub, **Settings, Secrets and variables, Actions**: add a repository secret named `VERCEL_TOKEN` with that token.
3. Merge the workflow to `main`.
   Its first run is the deployment of that merge: check **Actions** for a green run.

`vercel.json` sets `git.deploymentEnabled` to `false`, so a push or pull request no longer starts Vercel's own Git deployment.
Those were blocked for collaborators and showed a red X on every pull request; deployments made through the API, like the workflow's, are not affected.
The workflow is now the only way `main` goes live, so if `VERCEL_TOKEN` expires or is revoked, nothing deploys until it is replaced.

The team and project ids in the workflow are not secrets.
Change them there if the project moves.
To deploy by hand, run the workflow from **Actions, Check and deploy, Run workflow**.

## Dev site

`dev` is the shared branch for trying changes together, and [Render](https://render.com) serves it as the dev site.
`main` is production, on Vercel.

1. Push or merge straight into `dev` whenever you like; only `main` needs a pull request.
   Render builds it straight away and the dev site updates by itself.
   Render does not wait for `check`, which runs on `dev` at the same time.
   A type error or a broken build leaves the previous version up, but a lint or unit test failure still reaches the dev site, and GitHub marks the commit red: fix it with another push.
   A push that only changes Markdown, `docs/` or `tracker/` does not rebuild it.
   Render hears about merges through its GitHub app, so the app must stay installed on this repository.
2. Try the change on the dev site.
3. When what is on `dev` is good, open one pull request from `dev` into `main` and choose **Create a merge commit**.
   A squash would leave the two branches with different histories, and the next pull request would conflict.
   Merging it is the only step that reaches Vercel.

`render.yaml` describes the site, and its browser tab says "Film Room dev".
It has its own database (a free Postgres on [Aiven](https://console.aiven.io)), its own secrets (Render makes them) and made-up data: `scripts/seed-dev-site.ts` adds eight test players and one tracked film to an empty database.
Never give it production's `DATABASE_URL` or keys.
The voice agent answers from the offline stand-in (`LLM_PROVIDER=mock`), so its tags and summaries there mean nothing.

Sign-in works as in production, and the development "sign in as" stays off because Render runs a production build.
Make an account with the dev site's own `COACH_SETUP_CODE` (Render, **film-room-dev**, **Environment**) to be a coach; a stranger who makes an account sees only the waiting page.

The free plans have limits.
Render sleeps after 15 quiet minutes and takes about a minute to wake, and it stops building for the rest of the month if the free build minutes run out.
Aiven turns off a free database that nobody uses, after an email about it; the site then answers with errors and builds fail until someone opens the service in the Aiven console and presses **Power on**.
`DATABASE_URL` is not in `render.yaml`: it is the service URI from Aiven, set by hand in Render under **film-room-dev**, **Environment**.
After changing it, choose **Save, rebuild, and deploy**, because the build is what fills a new database.

## Getting a change to main

`main` is the live site, so every change to it is a pull request that somebody else has approved.
`dev` has no such rules.

1. Try the change on the dev site.
2. Open the pull request into `main` and fill in the template.
   Ivan opens the ones from `dev`, because they can hold everyone's commits.
3. Ask Claude to run `/code-review` against `REVIEW.md`, and `/security-review` too if the risk is High.
   Fix or answer each finding.
4. Get the approval.
   Ivan approves Ryan's and Sam's pull requests; Ryan or Sam approves Ivan's, including those Claude opens from Ivan's account.
5. Ivan merges.

A new commit cancels the approval.
For a pull request from `dev` that means any push to `dev`, so hold pushes between the approval and the merge.

GitHub enforces this with two rulesets on `main` (**Settings, Rules, Rulesets**):

- **Protect main**, which nobody can bypass: a pull request, one approval, approvals dismissed on new commits, every review conversation resolved, and `check` passed.
- **Only Ivan merges**: only a repository admin can update `main`.

GitHub does not let anyone approve their own pull request, so together they give the approvals in step 4.
Other statuses, such as Vercel's, do not block a merge.

GitHub cannot enforce the rest:

- It looks at who opened the pull request, not at who wrote the commits.
  If Ryan opens one that holds Ivan's commits, Ivan's approval is enough for GitHub.
- It cannot tell whether Claude's review was run or the change was tried on the dev site.
- `check` does not run `next build` or the browser smoke run.
  The dev site's build covers the first; look at the End-to-end result yourself.
- Ivan is the admin, so Ivan can switch the rulesets off.

## Team login

Everyone has an account with a username and a password, stored in the app's own database.
An email is optional and only for resetting a forgotten password (see [Email](#email)); a username may be an email address, but it is only a name.
Players join the team through an invite link from the coach.

| Who | Gets in by | Sees |
| --- | --- | --- |
| Admin | A coach an admin made an admin on the Team page (the team's first coach is one) | Everything a coach sees, plus the tracking's own work: naming players on the video, setting up the field, the tracking panels and queueing films for the helper. |
| Coach | An account made (or joined) with `COACH_SETUP_CODE` | Films, the review screen, every player page, the roster, the Team login panel, summaries and coach notes. From tracking, the names on the video, Follow a player, the Map, the Stats and the Throws, but none of the setup behind them. |
| Player | An account that joined with the invite and that the coach linked to their roster name | Their own page only: their accepted clips with the shared note and the coach's drawings, and their latest summary. Read-only. |
| Anyone else | An account that has not joined, or a player not linked to a name yet | Only a waiting page (and their own password). |

A player never sees coach notes, voice transcripts, unconfirmed drafts, the other players in a clip, other players' pages, the review screen or anything from tracking except their own follow path (below).
Every API route and page checks this on the server (`src/auth/server.ts`), and `src/app/access.test.ts` calls every route and page as a signed-out visitor, an account not on the team, a player, a coach and an admin.
The player's copy of a clip is built field by field in `clipForPlayer` (`src/auth/viewer.ts`), so a field added to clips later stays hidden until someone decides players may see it.
Summaries are written from the shared notes only, never from coach notes, because players read them.

**Coach notes.** Each clip has a "Coach note" under the shared note in the clip editor.
It shows on the coach's screens with a dashed outline and is never sent to a player.

**Inviting players.** On **Team**, under **Team login**, press **Create invite link** and send the link to the team (or read out the code under it).
A player opens the link, makes an account (or signs in to one they have) and is on the team.
Their account then shows under **Accounts** as "Needs a roster name": pick their name in the list next to it, and they see their own clips straight away.
Until then they see a waiting page, so a link that leaks lets nobody see anything without you.
**New link** replaces the link (the old one stops working) and **Turn off invites** stops it altogether; players who already joined stay on the team.
**Remove** takes an account off the team at once, even if it is signed in; removing a player from the roster unlinks their account.

Why the coach links the name, rather than the player picking it: it is one step for the coach, who knows the team, and a player can never claim someone else's page, by mistake or not.

**Coaches.** The first coach makes an account with `COACH_SETUP_CODE` typed in the "Invite code" field of **Create account** (an account not on the team yet can type it on its waiting page instead).
Every account made with the code is a coach, so keep it secret; once your coaches have accounts you can remove it from the environment and redeploy, and set it again whenever you need to add a coach.
A coach can take another coach off the team, but not themselves.

**Admins.** An admin is a coach who also does the tracking's work, so the other coaches see the film without it.
The team's first coach is its admin, and every coach from before admins existed became one.
On **Team**, an admin presses **Make admin** or **Make coach** next to a coach; the last admin cannot stop being one, so the team always has one.
Only an admin can reset an admin's password or take an admin off the team.
**View as coach** in the account menu (your name, top right) shows an admin the app as a coach sees it, with a line at the top and **Back to admin view** to return; it lasts on that browser until they go back.
**View as player** on a player's page shows the admin that page exactly as the player sees it, and playing a clip there marks nothing watched.
Why a flag on coach accounts rather than a third role: everything a coach may do, an admin may do too, so each check stays "is this a coach" plus one more where it matters (`requireAdmin()`, `adminOnly()`).

**Passwords.** Passwords need at least 8 characters and are hashed with scrypt (`src/auth/passwords.ts`).
Anyone signed in can change theirs on their account page, from **Account** in the header.
A forgotten password is reset in one of two ways:
- **By email**, when the site can send email and the account has a confirmed email: **Forgot password?** on the sign-in page asks for the username or email and mails a link (`src/auth/password-reset.ts`).
  The page answers the same whether or not an account matched, and the email goes out after the answer, so neither tells anyone which accounts or emails exist.
  The link carries 32 random bytes and only their SHA-256 is stored (`password_resets`); it works once, for 30 minutes, and using it drops the account's other links.
- **By the coach**: **Reset password** next to the account on **Team** gives a new password to pass on in person.

Either way the account is signed out everywhere; after the coach's reset it can change the password once signed back in.

**Throttling.** Wrong passwords are capped per username from one network (5 in 15 minutes), per username from everywhere (50) and per network (20), and so are wrong invite codes; account creation, reset link requests (per network, per name typed and per account) and confirmation emails are capped too (`src/auth/rate-limit.ts`). The tight cap is per username and network, so someone guessing at the coach's username locks out only themselves; the network limits leave room for a whole team signing up at one practice.

**Sessions.** A sign-in lasts 90 days on that browser, in a signed, HttpOnly cookie.
"Sign out" ends it: in the header on a wide screen, and on the account page (where a phone finds it).
Changing your password ends your other sessions, and a coach's reset or removal ends all of them.
Changing `AUTH_SECRET` signs everyone out.

**Local development.** With `AUTH_SECRET` unset, `npm run dev` also offers "sign in as" the coach or any player on the sign-in page.
It never turns on in production, where a missing `AUTH_SECRET` keeps everyone signed out and the sign-in page says so.

### Email

An account may add an email on its account page, or when it is made; only the account itself ever sees it (not the coach, an admin or other players).
Saving it mails a link to confirm it, and reset links go only to a confirmed email.
Confirmed emails are unique; one typed but not yet confirmed blocks nobody and tells nobody it is in use.

Email is sent through `src/email/` (one file per provider, like `src/llm/`): `EMAIL_PROVIDER=resend` calls Resend's HTTP API, and `mock` writes each email, link included, to the server log.
Local development and the end-to-end run need no keys: they use the mock, and the run reads the last email from `GET /api/auth/dev/mail` (development sign-in only).
In production without a working provider, the mock sends nothing and nothing offers an email: the sign-in page keeps "Ask your coach to reset it".

To send real email:
1. In Resend, add a domain you own (a subdomain such as `mail.films.example.com` works), copy its DNS records (DKIM and SPF) into your DNS host, and wait until Resend shows it verified.
2. Create an API key with sending access.
3. In Vercel, add `RESEND_API_KEY`, `EMAIL_FROM` (an address on the verified domain) and, if the site is not on its Vercel production domain, `APP_URL`; then redeploy.

### Setting it up (Vercel)

1. Under **Settings, Environment Variables**, add for Production (and Preview, if previews should have sign-in):
   - `AUTH_SECRET`: the output of `openssl rand -base64 32`.
   - `COACH_SETUP_CODE`: a long random secret, for example the output of `openssl rand -base64 18`.

   Then redeploy.
   Until `AUTH_SECRET` is set, the sign-in page says what is missing and nobody can sign in.
2. **Make the coach account, still behind Deployment Protection.** Open the site, choose **Create account**, pick a username and password, and type `COACH_SETUP_CODE` as the invite code.
3. **Check it.** On **Team**, create the invite link.
   In a private window, open the link, make a test player account, and check that it sees only the waiting page.
   Link it to a player on **Team**, reload the private window, and check that you see only that player's page, with no coach notes, and that `/`, `/players`, `/roster` and another player's page are refused.
   Then press **Remove** on the test account.
4. **Then open it up.** Only after step 3, open **Settings, Deployment Protection** and relax Vercel Authentication for Production (for example "Standard Protection", which protects previews only), so teammates can reach the site.
   Keep previews protected if they share the production database.
5. Optional: remove `COACH_SETUP_CODE` and redeploy, so no more coach accounts can be made until you set it again.

## How the voice agent works

1. The browser records the mic and gives it to the chosen speech provider (see [Speech-to-text](#speech-to-text)).
   Whisper cuts the audio into chunks of a few seconds and transcribes each in a Web Worker.
   Deepgram gets a short-lived token from `/api/voice/token` and streams the audio, with roster names sent as keyterms so names like "Adeola" and "Selene" are heard correctly.
2. While recording, the player's `currentTime` is sampled alongside the audio clock.
   Each transcribed word is placed on the **video clock** (`src/lib/video-clock.ts`), so pausing, rewinding and seeking while you talk do not break the timestamps.
   Both providers hand the voice hook the same thing: final words with video times, plus a signal when you pause.
3. After a pause in speech, the words are sent to `/api/agent/turn`, which runs the graph in `src/agent/graph.ts`:

   | Node | What it does |
   | --- | --- |
   | `segment` | Splits the speech into voice commands and per-play thoughts. The LLM only picks word ranges, so times always come from the transcript. |
   | `resolveNames` | Matches spoken names to the roster exactly. Close, ambiguous or unknown names are **not guessed**: they are attached to the clip and shown in the side list for you to pick, a close one (heard "Selin", roster has Selene) with that player offered as one click. |
   | `draftClips` | Start is backed up 6 seconds from where you began speaking, end is where you stopped, and the LLM chooses a tag and writes a one-line summary. |
   | `saveInOrder` | Goes through what you said in order: saves each draft as a `pending` clip, and runs `undo`, `make that clip longer` and `mark that for <name>` against the most recent clip, only while it is still pending. Nothing counts until you accept it in the side list. |

The agent only hears you, not the video, and tags from what you say.
It never describes what happened on the field beyond your words.

A command in the same burst of speech as a comment acts on the clip described just before it.
`undo` only removes clips the voice agent made, and a clip's "longer" adds 3 seconds on each side. Commands never change or remove an accepted clip (it may be on a player's page): accepted clips are edited on their card.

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
| `TRACKER_HELPER_TOKEN` | Optional: 32 or more characters. Turns on **Track this film** (below) and lets the tracking helper on the coach's PC work its requests. Not the coach's session: the helper has its own token, which opens only the helper routes. |
| `TRACKER_URL`, `TRACKER_API_TOKEN` | Optional: also import a job by its id straight from the tracker service (`http://127.0.0.1:8765` and its token). Only for a server that can reach the coach's machine, so not the hosted site; uploading the result folder needs neither. |

#### The tracking helper

Vercel cannot run the models (no GPU, short function limits), so the tracking runs on the coach's PC and its graphics card, and a small **tracking helper** there connects it to the app (`tracker agent`; setup in [`tracker/README.md`](tracker/README.md#the-tracking-helper-track-this-film)).
With `TRACKER_HELPER_TOKEN` set, the Player tracking panel on the review screen has **Track this film** (and **Track again** on a film that has tracking):

- The click queues a request.
  The helper, which asks the site for work every 20 seconds, downloads that film from YouTube itself (best quality up to 1080p), tracks it on the GPU and uploads the result.
  The panel shows where it is: "Queued", "Downloading the film from YouTube... 37%", "Tracking... 45%", "Uploading the result... 80%", then "Ready", or "Tracking failed: ..." with the reason (the YouTube download, no usable graphics card, a result the site refuses).
  It says so when the helper is not running ("has not checked in lately") or has stopped responding for ten minutes, and **Cancel** stops the request at any stage.
- **Include throws** (unchecked by default) next to the button also tracks the disc for that request, the same as `--set disc.enabled=true` with release search on, so the Throws panel and thrower picks fill in when the result arrives.
  It adds tracking time (see [`tracker/README.md`](tracker/README.md#disc-tracking-experimental) for the measured cost), and the panel's status says "Throws included" while the request is active.
  The choice is stored on the request (`tracking_requests.include_throws`) and the helper reads it when it claims the request.
  A helper older than this option ignores it and tracks players only; the panel then says "Ready - throws were not included", so update and restart the helper and click **Track again**.
- The tracked file is the YouTube copy, so the sync offset starts at 0 and the boxes line up with the embed.
- The helper reaches out to the site; nothing on the PC is opened to the internet.
  The catch is that the PC has to be on, with the helper running, while a request waits or works.
- The result goes through the same checked path as the folder upload below (`src/tracking/staging.ts`): header, then one chunk per request, then a finish that checks the whole run.
  The film's current tracking is replaced only when that finish succeeds, so a failed or cancelled request, or **Track again** while it runs, changes nothing.
  **Remove tracking** waits too: while a request is queued or running the site refuses it (409), so cancel the request first.
  A new run replaces the old one's player names, so **Track again** asks first.
- A film has at most one active request.
  Requests are kept in `tracking_requests`, and when the helper last called the site (asking for work or reporting on it) in `tracking_helper`.
- The helper's routes (`/api/tracker-helper/...`) take `Authorization: Bearer <TRACKER_HELPER_TOKEN>` (compared in constant time) or a helper key, and no session; neither opens anything else, and they answer 404 while tracking or the token is off.
- **Helper keys** (Team page, Tracking helpers; `helper_keys`, `/api/team/helper-keys`; admins only): an admin makes one per machine (a laptop, a rented GPU box, Ilan's PC) without touching Vercel. The key (`frh_...`) is shown once with the command to start a helper; only its SHA-256 is stored, the list shows when each was last used, and Remove stops that helper at its next call. Keys work only while `TRACKER_HELPER_TOKEN` is set, since that token turns the helper on.
  Every call about a request also carries a claim token, so a helper whose request was cancelled or taken over is told to stop (409).

The folder upload below still works, with the helper or without it, except while a request for that film is active: the helper is delivering then, so the site refuses a browser upload until the request finishes or is cancelled.
A run from either source is used the same way:

1. Run the tracker on the game file, then on the film's review screen choose **Upload result folder** and pick the finished job's `result` folder: `jobs\<job id>\result` in the tracker's data folder (`%LOCALAPPDATA%\film-room-tracker\data` by default).
   The browser sends `header.json`, then each `chunks/NNNN.json.gz` in its own request (every request stays under Vercel's 4.5 MB limit), then asks the server to finish, which checks the whole run exactly as any import is checked and only then replaces the film's tracking.
   A folder with missing chunks, a file over 4 MB, or a result from a newer schema is refused with the reason, and a failed or cancelled upload leaves the film's tracking as it was.
   If the answer to finishing is lost, the run may already have replaced the film's tracking, so the panel asks the coach to reload the page to see the result.
   Where the server can reach the tracker service (`TRACKER_URL`), the job can be imported by id instead; `npm run tracking:import` does the same from the command line.
2. Set the **sync offset** if the file and the YouTube video do not start together: YouTube time = file time + offset. "Boxes earlier" and "Boxes later" nudge it by one processed frame.
3. While the video plays, the tracked boxes and names follow the players (drawn on a canvas, read off the player every frame through `PlaybackClock`, the next 6 s of boxes fetched ahead). Pause to name someone: the boxes become clickable. Click a box and pick the player from the roster, or press "Not a player" for someone off the field (bench, sideline, a passer-by on lit grass).
   The name applies to the whole track, or "From m:ss on" when the tracker swapped two players; on a named track, **Swap here** does that in one step (the name before stays, pick who it is from now on).
   Faster naming: when the video pauses, the page loads the "Likely" list of everyone unnamed in the frame in one request (`?tracks=` on `.../tracking/likely`, cached per set of names in `src/components/likely-cache.ts`), so the panel opens with it. Keys 1 to 3 pick the panel's buttons in order (the suggestion, then the likely players) and Enter with nothing typed takes the first. A name shows on the box at once while it saves, and the boxes stay up while the new names load.
   Zoom: scroll over a player on the paused video to zoom in around them (the + and − buttons zoom from the centre, **Whole picture** goes back); once zoomed in, scrolling and a right-button drag work anywhere on the picture, and the boxes stay clickable (`src/components/video-zoom.tsx`, the same zoom as placing field anchors).
   Name tags, mark dots and box borders keep their size on screen while zoomed or following (`--ui-scale`, `stageUiScale` in `src/tracking/follow.ts`).
   Magnifier and pictures: hovering a box shows that person magnified on the paused frame, in a corner away from them, and picking one shows them magnified above the "Who is this?" panel (`src/components/loupe.tsx`): a second, muted YouTube embed paused at the same moment, laid out six times larger so YouTube serves a sharp stream, and zoomed onto about 1.6 box heights around the person the way the follow view is, and hidden while Hide area is on. The "Who is this?" panel shows the track's thumbnail strip, with a small picture of each suggested player beside their button (their longest named track on the film, `GET .../tracking/player-photos`).
   With a keyboard, type the first letters of a name and press Enter; players named recently are listed first. **‹ Shot ›** (or `[` and `]`) pause 3 s into the previous or next drone shot, and **Naming progress** shows each shot's share of tracked time that is named, each player's named minutes, and **Next to name**, which picks the shot of 15 s or more (in the chosen practice section, scrim by default when there is one) with the most left and pauses at the moment in it where the most people are still unnamed (`src/tracking/progress.ts`). Press it again after naming to go to the next busiest moment.
   While a clip is being reviewed, the player is added to the clip too; clicking an already named box adds that player to the clip in one click.
4. When a named player's track breaks, the new track that appears near where it ended shows a dashed "Name?" box; "Yes, it's Name" confirms it.
   The suggestion comes from a likelihood model (`src/tracking/links.ts`): where the player should be after the gap (from how fast they were moving), box size, and re-entry at the frame edge they left by, weighed against "this is someone else" (bench, spectators), with each player given to at most one track at a time.
   It suggests a name only when it is about 90% sure, offers "Name? Alex or Sam" when it is torn between two players, and says nothing for likely non-players.
   Runs imported before the model recorded each track's end velocity (re-import to get it) get fewer suggestions in crowds. Nothing is applied without a click.
   When the tracker also read **how players look** (tracker README "Appearance": clothing colour from head to feet, and height), the look counts too: for or against the player when a track breaks, and on its own after a camera cut or a long time off screen, so a named player is suggested again later in the film.
   An unnamed player who was in the same stack and broke on the same spot counts against the name, and so does a named track whose last seconds look like someone else (the tracker swapped two players inside it).
5. **Find all of Name**: after naming a track (the notice says "Find all of Name"), or from a named box's "Who is this?" panel, the site lists every likely track of that player across the film, most likely first, each with a strip of three pictures from the track, its time and how likely it is.
   Clicking a row's picture or time shows that moment with the track marked "Name?".
   "Not them" rejects a row (that player is not suggested for that track again, `track_rejections`), "Yes" names one, **Someone else** names the row as another player, **Yes to here** names that row and every likely row above it (stop where you stopped checking), and **Accept all** names every row in the list (whole tracks).
   A track on screen at the same time as a likelier row cannot also be the player: it is left out of Accept all, under "Show N more on screen at the same time".
   Below the list, a few **less likely** rows are worth a look when the player's named tracks are few or untypical (a shirt looks different under other lights); one "Yes" there sharpens the player's look and the list is found again.
   Each Accept all can find more, so a player is usually done in two to four rounds; nothing is named without the coach's click.
   The names teach the site how to compare looks on that film (`src/tracking/look-metric.ts`): once at least four players are named in two or more shots, it fits a comparison to how each named player's look varies between shots, and uses it for Find all and the suggestions only if it puts the right player first more often on held-out shots (each shot checked against names from the others). The list's `lookCheck` reports both scores.
   It needs a run with looks: track the film again, or add them to an existing result folder with `tracker looks` (tracker README) and upload it again.
   On the 10-26 practice, four players took 44 clicks for 59 tracks instead of 118; about one row in four was someone else (one in eight for the three players with distinctive clothes), mostly where a player vanished into a stack and someone else came out on the same spot.
6. **Follow player** on a saved clip plays it zoomed in on one named player, with a camera that eases after them and pulls back out when they are lost for over a second. "Boxes" and "Follow" toggle the overlay and the zoom.
   By default it plays the YouTube embed itself: the embed is laid out three times larger than its frame (so YouTube serves a sharp stream) and scaled and moved inside a clipped 16:9 frame with a CSS transform, driven by the tracked boxes through the same camera as below.
   YouTube's own controls are hidden in this view (they would be zoomed too), so it has its own Play and Restart, and it stops at the clip's end.
   For a sharper picture, "Choose the video file" plays the coach's own copy of the tracked file instead. The file is opened in the browser and never uploaded; the choice lasts until the page is reloaded, and a warning shows if its length or size does not match the tracked file.
   The follow view needs the film's sync offset to be right (the boxes are matched to the embed's clock).
   **Follow me** on a player's own page uses the same embed view; see [Privacy and access](#privacy-and-access) for what is sent.
7. **Throws**, when the job ran with disc tracking (`--set disc.enabled=true`, tracker README "Disc tracking"): the disc shows as a yellow dot with a short trail, and the Throws panel lists each flight with the players at both ends.
   Correcting a throw (who threw it, who caught it) is getting the film ready, so only an admin does it; a coach reads the throws and drafts their clips.
   Where the tracker followed the disc back to the release it ranks the likely throwers (tracker README, "Who threw it"); the first is the thrower, the row offers the others ("Or was it track 12?") until the throw is drafted, and one click picks that track as the thrower. When the real thrower is not among them, **Thrown by** sets them from the roster (stored as `{ playerId }` in `thrower_picks`; such a throw credits no track with the disc for Cuts).
   The pick is kept with the run, never made by the tracker, and a throw without those candidates (an older result) works as before.
   The receiver is the tracker's box nearest where it lost the disc, which in the catch is often a defender (right for 1 of 3 caught throws on the 11-9 practice), so each row also has "Caught by": a player from the roster, "Nobody (incomplete)", or back to the tracker's guess. It is kept with the run (`tracking_runs.receiver_picks`) and carried to a re-tagged copy of the same tracking; an incomplete throw drafts as "Throw by Joel, incomplete" once the thrower is named.
   When the next throw starts within 8 s and its thrower is named, the row offers that player ("Rory threw next, so probably caught it. Rory?"): whoever throws next caught it, unless it was a turnover. One click sets it; nothing is set on its own.
   "Name" pauses on the release so the coach can name the thrower and receiver. "Draft clips" creates a pending clip ("Joel to Rory", a coaching point, from 2 s before the release to 1.5 s after the catch) for each throw whose two players are both named; throws with an unnamed end are left for the coach, never guessed.
   Each flight is drafted at most once per run, so dismissing a draft does not bring it back.
8. **Goals**, in the Throws tab: the tracker cannot tell a catch from a drop or a block from above, and often never sees the scoring throw, so the app does not decide what a goal is.
   After a goal the scoring team pulls from the end zone it scored in, and edited film cuts from a goal to the next point; **Find goals** (admin) lists the stretch before each pull, and each end zone catch the film cuts away from, as "A goal between 11:03 and 11:24?" (`src/tracking/goals.ts`).
   A pull is a throw of 50 m or more from near a goal line with about half the players in play waiting where it lands; a long throw out of a pinned end zone has one or two runners there.
   On the BBQ vs Dreadnought film this found 8 of the 9 goals the coach counted (`scripts/eval/goals-survey.ts` against `goals-bbq.truth.json`); a catch in an end zone alone found 2, with 13 drops, blocks, pull catches and tosses after a goal.
   The admin jumps to the stretch and presses **Goal here** (scorer and thrower filled in from the throw there, the throw before a bobble) or **No goal**, or adds a goal the app missed; on film with two teams they say which team scored.
   Goals are kept per film in YouTube time (`film_goals`), so they survive a new tracking. A coach sees them read-only, and **Goals and assists** in Stats counts them per player with the score, leaving out End zone drill sections.

Results are stored per film in Postgres (`tracking_runs`, `tracking_chunks` holding the worker's gzipped 10-second chunks, `track_labels` mapping a run, track id and time range to a player, `tracking_thumbs` with each track's picture strip, `track_rejections` with the coach's "Not them" answers; disc flights stay in the run's stored header). Importing again replaces the run; the coach's names move with it (below).

**What a request reads.** Beside the worker's JSON each chunk is stored packed (`tracking_chunks.motion` and `.boxes`, `src/tracking/packed-frames.ts`): times and camera motion in one part, people's boxes in the other, every number exactly as in the JSON.
A request reads the packed parts of only the chunks it covers, and only the motion of the up to 90 s either side that a field anchor is carried through.
The JSON is opened only for player outlines and for a chunk that is not packed yet: a run from before is packed the first time each chunk is read.
Packing copies and works nothing out, so names, anchors and hidden players never make it out of date.
A warm server keeps the packed parts it has read (`partsCache` in `src/db/repo.ts`), so playing on reads only the next chunk; who may see them is still checked on every request.
Change `FORMAT` there when the layout changes.
The one worked-out answer kept is who is off the field for naming (`loadOffField`), stored with the run under a key of its anchors, its hidden tracks and `OFF_FIELD_VERSION`.
`npx tsx scripts/eval/field-speed.ts` measures what one request to each heavy route costs on a made-up film, with a hash of the answers for comparing two versions of the code.
An upload in progress is staged in `tracking_uploads` and `tracking_upload_chunks` and deleted once finished; one left unfinished is discarded when the film's next upload starts, or after a day when any upload starts.
Not yet built: the vision hint provider.

**Not a player.** The bench, the bags, a second field behind the practice and passers-by are tracked like players, so tracks can be hidden.
The tracker suspects most of them itself (tracker README, "Off-field people"): each suspect track carries an `off_field` reason in the result, and importing it hides those tracks from the start, exactly as if the coach had pressed "Not a player" on each (`tracking_runs.hidden_tracks`, seeded from `TrackEnds.offField`).
Its rules are tuned on one venue, so they are suggestions the coach undoes.
The coach also hides a track by hand: clicking a box and pressing "Not a player" marks that whole track as not a player for this film's run.
A hidden track is no longer drawn and is left out everywhere tracks are used: name suggestions, thrower and receiver candidates in Throws, the coach's Follow player list and the player's "Follow me".
When the tracker's thrower or receiver for a throw is hidden, that end is left unassigned rather than filled with the next candidate; an admin picks the thrower from the remaining candidates in Throws, and the throw is not drafted until both ends are named.
Names already given to the track are kept but unused.
"Show hidden" in the Player tracking panel lists the hidden tracks, each with why (marked by the coach, or the tracker's reason: on much darker ground, past the sideline, tiny and far from the players, small or seated or far from the others) and a Restore button, plus "Restore all" for every track the tracker tagged (the coach's own marks stay).
Only the coach can hide or restore (`/api/films/<id>/tracking/hidden`), and importing or tracking a different film result starts with only the tracker's tags hidden.

**Other teams' players.** To name an opponent's players (scouting film of another team), add the team under Edit roster, "Other teams": a team name and one player per line (`players.team`, "" for our own team; names are unique within a team). Then on the film, Edit, tick the teams playing (`films.teams`; empty means our team only). Naming, Likely, clip players and the voice agent offer only the players of the teams playing in that film (`rosterFor`, `src/lib/teams.ts`). Other teams' players never appear on the Team page, in invites or dev sign-in, and an account can never be linked to one.

**Hide area follows the drone.** Hide area (drag over the picture) hides the unnamed people in the area, and with camera motion recorded it also hides everyone whose feet stay inside that patch of ground for at least half their boxes in the rest of the shot (`tracksInArea`, `src/tracking/area-hide.ts`): the area is carried through the drone's motion like a field anchor (`carryAnchors`), never across a cut and at most 120 s from the drag. So one drag over a sideline crowd covers the people who come into view as the drone pans. Named tracks are never hidden this way.

**Game film setup** (Name tab, "Game film: other team and sidelines"; `src/tracking/game-setup.ts`). **Other team**: the tracker splits shirts into two colour groups; the panel shows each group's colour, and one click marks every confident track in it (team confidence 0.5 or more, `shirtTracks`) as the opponent, leaving named tracks alone (`PUT .../tracking/opponents` with `shirt`); Undo takes the mark off the whole group. **Hide everyone off the field**: with the field mapped, every unnamed track whose feet are more than 3 m outside the field lines in at least 80% of its mapped frames (5 or more) is hidden as "Not a player" (`offFieldTracks`, `PUT .../tracking/hidden` with `offFieldByLines`). It goes by where people stand, unlike the tracker's crowd rule, so a player standing still on the field is never caught; frames no anchor reaches are not judged.

**Jersey numbers** (Name tab, "Name by number"; `src/tracking/numbers.ts`). Give players their numbers on the Team page (or paste "Name #23" lines when adding a team). Number reads come with a track as the optional `jersey` votes of `tracking-v1` (how many sampled boxes read each number), or are added to an imported run with `PUT .../tracking/numbers` (`tracking_runs.jersey_votes`, which replaces a track's own reads; `{}` takes them off). **Add number reads** in the panel loads a reads file (`npx tsx scripts/number-votes.ts --result RESULT_DIR -o votes.json READS.csv...`: each read of a box at a time goes to the track it overlaps most), replacing the reads added before. A track says a number when it leads the next by 2 reads, 3 for a lone digit, since half of a two-digit number reads as one (Name everyone here goes further: it reads only roster numbers and never a lone digit that is part of a teammate's number, `rosterNumber`, since on the BBQ film a third of the lone-digit reads were half of a 24 or a 34); two tracks saying it on screen together are both left in doubt. The panel lists each numbered player with the unnamed tracks showing their number, and "Check" opens their "Find all", where those tracks are listed as likely with how often the number was read, and tracks clearly wearing a teammate's number are left out. Nothing is named until the coach accepts. On the BBQ game film the rules named about 130 tracks with 2 to 3 wrong per 100 (a PARSeq reader fine-tuned on the coach's labelled crops; the tracker does not read numbers yet).

**Opponents.** In a game against another team, name only your own players. Clicking an unnamed box and pressing "Opponent" marks that whole track as the other team (`tracking_runs.opponent_tracks`, `/api/films/<id>/tracking/opponents`, coach-only).
An opponent stays on the overlay, drawn faint, and in the field numbers, but is never offered a name: suggestions, "Likely", "Find all" and the naming progress skip it (`notToName`, `src/tracking/hidden.ts`).
Once any track is marked, the marks decide the teams in the field numbers and cuts (`trackTeams`, `src/tracking/teams.ts`): named tracks are your team, marked ones the other, and the rest keep the tracker's shirt-colour estimate. Marking is optional; unmarked opponents only mean the app may suggest your players' names on them.
Clicking a marked box offers "Not an opponent" to take the mark off. The marks move with the coach's other marks when the film is tracked again.

**Fixing a film that is already tracked, without tracking it again.**
Run `tracker retag` on the film's result folder (tracker README, "Off-field people": CPU only, no video or GPU, about 10 s) and upload the tagged folder the usual way: Player tracking, the upload from the browser, or `npm run tracking:import`.
When what arrives is the same tracking as the film's run (the same job and every track in the same place), the run is replaced but the coach's work moves over to it: names, "Find all" answers, thrower picks, drafted throws, the sync offset, and the hidden and opponent marks.
When it is a newer tracking of the film (another job, new track ids), names, "Not them" answers and the coach's "Not a player" and opponent marks move by where the boxes overlap (`carryNames`, `src/tracking/carry.ts`): each named box goes to the new box over it (IoU 0.5 or more) in the same frame, a player's run of matches names that stretch of the new track (the whole track when it covers 80%), and a name that would put two players on one track at once, or one player in two places, is left out. The panel reports how many named stretches moved and how many names found no box. Thrower and receiver picks and the offset do not move. With a run in place the panel offers "Replace with a newer tracking of this film" (an upload).
Tracks the new result tags that the old one did not are hidden, and a tracker suggestion the new result no longer tags is shown again; one the coach restored stays restored, and the coach's own "Not a player" marks stay.
Anything else (another job, a different set of tracks) replaces the run and starts clean, as before.
The 11-11 practice's result is under the tracker helper's data folder (`jobs/<job id>/result`), so: `tracker retag <that folder> -o <new folder>`, then upload `<new folder>` on the film's page.

### CPU tracking and game analytics

An admin can leave automatic tracking selected on the film form. Paste a YouTube watch link. A link ending in `&t=7m45s` starts the game stats at 7:45. The helper still analyses the whole recording so you can move the start later or earlier. Only use videos you have permission to process. A helper needs temporary disk space for the download. It deletes the video after tracking and sends the existing staged tracking results to Film Room.

#### Windows helper without a GPU

Enable tracking and the tracking helper on your site as described under Track this film. Create a helper key on the Team page. From the repository root, on a PC with Python 3.12, uv and Node installed, run the following PowerShell command. Replace the example address with your site.

```powershell
.\tracker\scripts\cpu-helper.ps1 -Site https://your-film-room.example
```

The script restores the base dependencies from the existing lockfile, downloads the [official YOLOX-Tiny ONNX weights](https://github.com/Megvii-BaseDetection/YOLOX/releases/tag/0.1.1rc0) once, verifies their checksum and prompts for a helper key if needed. Keep it running while your team submits films. No paid processing service is required. Results can take longer than the film, especially on a laptop. Use the existing GPU helper for higher player detail. Runs never silently switch devices. For non-Windows setup see [the worker guide](tracker/README.md).

#### Reading the game stats

The game stats sit at the top of **Stats** on a tracked film.
They start from the disc flights and the tracker's shirt groups, and measure mapped throws and coverage in the background when the field is mapped.
Click a time to replay the throw with tracking.
For an admin, unnamed players carry working labels: L, D and U for light, dark and unknown shirts.
**Match a number to the roster** names that player's whole track, the same as naming them on the video, so the name shows on the Map, in Stats and on the player's page.
A jersey number on the roster can suggest a name; nothing is named without the admin's click.

There is one copy of each fact:
names live on the tracks (the Name tab), who threw and who caught a throw in its picks (the Throws tab), and goals in the goal marks (the Score panel).
Reviewing a throw here sets its thrower and receiver picks, and reviewing a goal (or a Callahan) marks it as a goal; undoing a goal reviewed here takes back the mark it added.
The game log (`film_analytics`) keeps only what those do not: each play's outcome (a drop, a block, a stall and so on), the game start, which end Light attacks, the season and plays added by hand.

- Set the cutoff and the first end Light attacks. Check the direction after edits. A reviewed goal flips it. Enter the attacking end on an individual throw to reset the direction. Forward, negative, net and receiving yards need a direction or an entered gain. Blank yards are unmeasured. Projected yardage uses the tracked part of each flight and can miss the release or catch.
- Review ambiguous catches, drops, blocks, interceptions and possible goals. An unclear incompletion counts as a team turnover only. Mark false alarms as **Not a play**. Add missed plays at the video time, including pulls to establish holds and breaks. A stall count requires a coach's observation. A D counts as a forced turnover. Possession and holding times depend on consecutive events in the log.
- The provisional box score includes estimates. **Reviewed only** and the season totals use plays saved in Analytics. The season defaults to the film year and groups named players across games. Goal marks count as goals on the nearest flight.
- A new tracking run archives the old run’s flight reviews. The game start and manual plays survive. Export reviewed plays before tracking again. The original video and model weights do not belong in Git.
### Scoring the tracking

Once the coach has named the players in a stretch of film, those names are the ground truth for who is who, and every place the coach had to step in is a tracking mistake.
`npm run tracking:score -- --film <film id>` (`src/tracking/score.ts`; `DATABASE_URL`, or the local database with `npm run dev` stopped) reports, per named player, how many tracks carried their name (breaks: the tracker lost them), coverage (the share of the time between their first and last named moment with a named box), and every track carrying two players' names (identity swaps).
Only named stretches count, so name a whole point, not just the easy parts, before comparing tracker settings by it.
`npm run tracking:replay -- --film <film id> [--variant '{"elsePrior":0.2}']` (`src/tracking/replay.ts`, read-only) replays the coach's names with the suggestions, shot by shot: how many tracks a simulated coach would have accepted, named by hand or answered "Not them", and the clicks per track, for the current link settings and each variant.
A "Not them" answer also counts where that track went: a new track that starts where the rejected one broke is weighed as continuing it, not the player.

**The naming check** (`npm run naming:check -- --dir "<Film Room>/naming-1021"`, `src/tracking/check.ts`, no database) scores one film against the coach's names. By default it is the main team on the 10-21 practice (`--film 1021 --team ""`: the main team's players carry no team; baseline `scripts/naming-check.baseline-1021.json`); `--film bbq --team "Texas BBQ"` scores another team's game film (baseline `scripts/naming-check.baseline.json`). It reads three files saved from the live site as the coach: `naming-<film>.json` (`/api/films/<id>/tracking/naming-export`), `throws-<film>.json` (`.../tracking/throws`) and `players-<film>.json` (`/api/players`).
A simulated coach names each point (a shot, cut to cut) with at most 5 clicks, only accepting what the app offers: it starts with "Name everyone here" (the set the app proposes, `proposeMoment`; a click to confirm and one per wrong name turned down), then the suggestions (a click each), then a box and a name by hand (2 clicks; the track the queue would offer first, `--hand gain`, or the point's longest, `--hand longest`); `--order suggest-first`, `--find SEED,ROUNDS` (Find all) and `--votes` (number reads in place of the export's) try other ways. The check prints (a) the share of the team's named player-seconds named right, (b) clicks a point to name everything, (c) the share of named seconds that are wrong, and (d) throw ends right, against `scripts/naming-check.baseline.json`. Where the field is mapped (the export's `offField`, or `--field field-<film>.json` saved from `.../tracking/field` with the tracker's result folder for older exports), (a) and (c) count only the coach's names on tracks on the field, and sets leave the off-field tracks out as the app does (`--sets-off-field off` to compare). Older exports put the other team among the hidden tracks; `--opponents shirt` (the default for another team's film; the main team's practice defaults to `off`, since both shirt colours are the team) takes the hidden tracks in the other shirt group as the other team's marks, which the app's opponent guess learns from.
`--present named` restricts every candidate list (suggestions, sets, number reads, Find all) to the team's players the coach named in the film, as a coach's attendance would (`named+3` adds 3 roster players who were not there, `--seed` picks them), and `--lines named` to the players named in each point; the last line printed is the named seconds point by point, to see which points a change moves.
`--lines log` uses the film's stat log as the app does (README "Stat log"), `--meet-team GROUPS,SHOWN` starts with Meet the team, and `--set-margin` tries sets by a look margin (failed, IMPOSSIBLE.md).
The answer key is only what the coach named: a set's pick on a track the coach never named counts as wrong (a "Not them", a click), though it may be right. `--unknown skip` leaves such picks out instead; on 11-11 the score goes from 20.8% to 31.6% named that way (10-21 30.0% to 31.5%), so the more of a film the coach leaves unnamed, the more the check undercounts. A retrained look model is scored on a film it never saw with `tracker/scripts/reid-compare/run_holdout.sh` (trains without 10-21 and HOLDOUT, default 11-11, and gives HOLDOUT's tracks the new looks; on a rented GPU from Drive ids, or overnight on a laptop's CPU from the Film Room folder's clip-run: `bash tracker/scripts/reid-compare/run_holdout.sh ".../Film Room/clip-run"` in WSL), then `npx tsx scripts/naming-looks.ts --naming naming-1111.json --header looks-1111/header.json -o OUT.json` puts them in the film's naming export for the check.
It exits 1 when wrong names rose, so such a change does not ship. Approaches that failed are in `IMPOSSIBLE.md`, with their numbers, to rerun when a new model comes out.

#### Fair tests

Before a naming result ships or goes in `IMPOSSIBLE.md`, check the test against each of these, and say in the write-up which ones it could not meet:
1. **Held-out films decide.** Only a film the look model never trained on counts: 10-21, and 11-11 once a model held out from it exists (`run_holdout.sh`). Films the model trained on are reported apart, as a direction only.
2. **No answers the app would not have.** An idea may use only what the app knows at that step: names given earlier in the replay, never the coach's finished names (placing points, picking references, choosing thresholds). Analyses that use the whole film's names say so, and are not evidence for the app.
3. **Both scorings.** Run `--unknown wrong` and `--unknown skip`: picks on tracks the coach never named are not known to be wrong.
4. **The conditions the idea needs.** Test it where it is meant to work, and with what it depends on (a margin rule after Meet the team, lines on game film), not only in the setting that is easiest to run.
5. **More than one film, and more than one setting.** One film or game moves a point or two by chance; try a few thresholds, and seeds for anything trained.
6. **Same baseline, same run.** Compare against the current code run the same way, on the same inputs, not against an older number.
7. **Say what was not tested.** Untested cases (no field mapping, another stat keeper, another team) are listed, not assumed.

### Field mapping

The Field panel places tracked players on the field, in metres, so a clip or the last minute gets numbers: distance and top speed per player, and per team how much of the field it holds (nearest-player zones), how spread out it is (the area its players cover) and how far its players are from the nearest opponent.
Teams are the tracker's shirt-colour guess, so all of it is an estimate.

1. Pause where field marks are clear and press **Anchor this frame**. Pick the field (WFDF 100 x 37 m, USA Ultimate 110 x 40 yd, or **Soccer pitch paint**), then click at least 4 marks on the video: back-line corners, goal-line cones, brick marks, the centre mark where the field has one, or on a soccer pitch its corners, penalty and goal boxes, spots, arcs, halfway line and centre circle. A fifth lets a wrong click be caught. End A and sideline 1 can be either side, as long as the clicks agree.
   Use **Soccer pitch paint** when the ultimate field is laid out on a soccer pitch with no cones. Type the pitch size if you know it; otherwise it is measured from the clicks (`measurePitch` in `src/tracking/field.ts`), which needs 5 or more marks including a box, spot or the circle (the same size on every full-size pitch) and a corner or the halfway line. The panel says how well each side was held: measured (within ±3 m), loose (still used, since a wrong default such as 105 m on a 100 m pitch stretches every distance), or, when the clicks do not depend on that side at all, the usual 105 x 68 m. Positions are then on the soccer pitch, x from end A's goal line; distances and speeds do not depend on it, but "Field held" is shared out over the whole pitch. The box sizes assume full-size markings (Law 1); a youth pitch with smaller boxes needs its size typed and corner or halfway clicks, not box clicks.
   **Trace lines and curves** when fewer than 4 marks are in view (an ultimate field on part of a soccer pitch, one cone in sight): pick a painted line or curve in the panel (box front or side, goal line, halfway line, touchline, penalty arc, centre circle; on an ultimate field its sidelines and goal and back lines) and click a few points anywhere along it. Marks and traced paint are fitted together (`fitAnchor` in `src/tracking/field-fit.ts`): every traced click must land on its line or circle, within 3 m, or the anchor is refused. Trace only paint you are sure of: with little in view a wrong label can still fit (four lines across the field catch it; two do not). A circle seen only in part holds the pitch length loosely, and the panel says so; typing the pitch size makes the far side of the picture more accurate.
   While placing marks, **zoom in** to click them exactly: scroll over the video to zoom around the pointer, right-drag to move around, or use the + and − buttons on the video; **Whole picture** zooms back out, and saving or cancelling the anchor does too (`src/components/video-zoom.tsx`).
   **Drag a mark** to move it: every placed mark can be dragged on the video (arrow keys nudge a focused mark a pixel at a time, ten with Shift), so one wrong click is fixed without placing the others again.
   **Adjust here** starts an anchor on the paused frame with every mark in the picture already placed where the current lines put it (`projectLandmarks` in `src/tracking/field.ts`, from `.../field/view`), so when the lines are a little off you drag only the mark you can see onto its cone and save.
   **Edit** on a saved anchor reopens it at its frame with its marks; saving replaces it (`replaces` on `POST .../tracking/field`, one transaction), and a set of marks that does not fit keeps the old anchor.
2. **Show field lines** draws the field where the mapping puts it, paused or playing (while playing, `.../field/mappings` hands over every processed frame's mapping 20 s at a time and `src/tracking/field-live.ts` projects the nearest one each animation frame). When the lines sit on the paint, the mapping is good; when they drift off it, anchor again there.
3. **Measure** reads the numbers for the clip being played, or the minute before the playhead.

**Follow a player on the main video.** Pick a name in "Follow a player…" under the video: the video and its boxes zoom onto that player as the film plays, with the same smoothed camera as a clip's Follow view (`src/components/main-follow.tsx`). While they are off the field (above) or not tracked in that shot, it eases back out to the whole picture and says so, and zooms back in when they return. In a game only our team is offered. "Stop following" goes back to the whole picture.

**Who is in play.** Where the field is mapped, only people on the field count (`src/tracking/in-play.ts`): feet inside the lines, or out only briefly (a step out of bounds and back within 3 s, or within 2 m of the lines just before stepping on or after walking off). And only someone who really plays counts: at least 1 s at least 3 m inside the lines within 20 s either side, so people standing on the sideline (on the paint or just inside it, where a mapping a metre or two off puts them) are not in play. At most 14 are in play at once: named players first, then whoever has been on longest in that drone shot. People off the field are left off the video (Player tracking, "Show people off the field" brings them back) and out of distance, speed, cuts and the other field numbers. In a game (the film has our team and another set under Edit) the player numbers are for our team only. Frames with no field mapping cannot be judged, so everyone there counts. A track mapped on at least 15 frames and in play on under a fifth of them is off the field (the bench, the sideline; `offFieldTracks`), and Name everyone here never puts it in a set: on the BBQ film that left 52% of the on-field named player-seconds named right at 5 clicks a point against 47%, and 17.5 clicks a point to finish against 21.9.

How an anchor reaches other frames (`src/tracking/field.ts`): the tracker records how the drone moved between processed frames (tracker README, "Output"), and the anchor's mapping is chained through those motions, forward and back, up to 90 s and never across a scene cut or a frame whose motion is unknown, so each flight needs its own anchor.
Between two anchors in the same stretch the two mappings are blended (`blendMappings`), the nearer one weighing more: the mapping slides from one to the other instead of jumping where the nearer anchor changes (a jump a player's path took as a leap of metres), and the drift the motion piles up is shared between them, so a second anchor later in a long shot corrects the frames before it too. Two anchors that disagree by more than 8 m over the ground in view are not blended (one is wrong); the nearer one is used, as before.
Runs tracked before camera motion was recorded can still be mapped while the drone hovers still: each anchor then holds for its whole shot.
Positions are smoothed on the field before speeds are read. A step faster than 11 m/s is a track jumping onto someone else (an identity swap) or a bad box: the path is cut there and each piece read on its own, since smoothing across the jump turned it into a sprint nobody ran (on the 10/26 practice a 7.5 m/s "top speed" was one). Top speeds are read only where a pixel at the feet covers at most 0.25 m of grass; farther away, as across the field from a low drone, a few pixels of box jitter are metres. Distance still counts there.
Anchors are coach-only (`/api/films/<id>/tracking/field`). They map the picture, not the boxes, so a new upload of the same video (new looks, or a re-track with other settings) keeps them, proposals included; an upload of another video drops them.
**Gaps** (Field panel, `GET .../tracking/field/gaps`, `src/tracking/field-gaps.ts`): once a film has an anchor, the panel lists the stretches of 5 s or more that no accepted anchor reaches (each split at scene cuts), longest first, with the mapped share of the film and a link to each stretch's middle, and flags the ones with a proposal waiting. It reloads whenever the anchors change, so anchoring or accepting in a gap shrinks the list. It reads every frame of the run, so it takes a few seconds on a full game.

**Venue matching** (`tracker/src/film_room_tracker/venue.py`, README in `tracker/`, "Venue matching"): anchor two or three frames of a film, and its other flights get proposed anchors. Same night only: across nights nothing matched at our night venue (tracker README, "Venue matching").
1. On a good anchor, **Save as venue** downloads it (`GET .../tracking/field/venue?anchor=<id>`: frame time, field, mapping and the video's SHA-256). `tracker venue-save ANCHOR.json VIDEO -o field.venue.json` cuts the frame from the video and makes the venue file. Save two or three from different heights or ends of the field: a flight is matched against each.
2. `tracker venue-match RESULT VIDEO --venue field.venue.json -o proposals.json` tries frames of each shot (and each 150 s of a long one) against the venues and keeps the best.
3. **Upload proposals** in the Field panel (`POST .../tracking/field/proposals`, refused for another video; a new upload replaces unanswered ones). Click a proposal's time to pause there with its own field lines (`.../field/view?anchor=<id>`), then Accept or Reject, or **Accept** all whose lines line up well (50% or more). Proposals (`field_anchors.proposed`) map nothing until accepted (`loadFieldWindow` leaves them out); an accepted one is an anchor like any other.

**Fill in this film** (Field panel, `.../tracking/field/fill`) does steps 1 to 3 for you through the tracking helper: after two or three accepted anchors, click it and the helper (`tracker agent`, on the CPU) downloads the film from YouTube, makes a venue from each accepted anchor's frame and matches every stretch of flight, and its proposals appear in the panel. It is a `tracking_requests` row with `kind = "field"`: a helper gets it only if its claim says it can (`{ kinds: ["track", "field"] }`; older helpers only ever get "track"), and a film has one active request of either kind at a time.

**Workload** (`src/tracking/workload.ts`, `src/components/workload-panel.tsx`) adds the field numbers up by point. Each drone shot (the stretch between two scene cuts inside the tracked part of the film, 15 s or longer) is taken as a point; the coach unticks drills and breaks. Each shot says whether it has a field anchor yet ("anchored" or "no anchor").

**Practice sections** (`src/lib/sections.ts`, `film_sections`, coach-only `GET`/`PUT /api/films/[id]/sections`): the coach labels stretches of a film as scrim, zone, end zone, drill or break (Start here, then End here or To the end; a new section trims what it overlaps). They are in YouTube time, so they belong to the film and survive a new tracking. Workload shows each shot's section and leaves breaks unticked unless the coach ticks them; naming progress shows it per shot. The labels are kept for stack and zone tagging.

**Cuts** (`src/tracking/cuts.ts`, coach-only `GET .../tracking/cuts?from&to`): in the shot being watched, every player without the disc who bursts into a run, by the rule Iwashita, Ding and Fujii used on drone footage of ultimate (arXiv 2508.17611, MIT): acceleration of 4 m/s² or more within 90° of the way the player is moving, no disc for the 2 s before (from the disc flights and the coach's thrower picks, when the disc was tracked), at least 3.5 m/s and 3 m. Each row gives top speed, distance and how many metres the player gained from the nearest player of the other shirt colour; **Draft clip** adds a pending coaching clip for the named player. It works on the field map, so the shot needs a field anchor. Each cut is also graded for timing (`src/tracking/cut-timing.ts`), after their follow-up VTCS (arXiv 2508.17611): the cut is replayed as if the player had gone up to a second earlier or later, in 0.2 s steps, with their mark moved the same way and everyone else left where they were, and the best one-second stretch of the next three seconds is scored for each: how far the cutter is from the nearest opponent (fully open at 6 m), weighted down with distance from whoever holds the disc (nothing at 60 m). Within 0.05 of the best replay is **on time**; otherwise **late** (going sooner was more open) or **early** (going later was). A simpler space value than their pitch-control model, so a rough grade. In the Stats table, Cuts reads "5 (3 on time)". "Measure every shot" reads each shot through the same metrics route, 5 minutes per request, and per named player shows points played (on the mapped field for at least 10 s of the shot, or a third of a short one), distance, distance per point, top speed and fast runs.
A fast run starts when the 1 s speed reaches 4.17 m/s (15 km/h, a common high-speed-running cutoff in team-sport tracking; there is no agreed one) and ends below 85% of that, counted only where speeds can be read. Unnamed tracks are left out, and a shot without an anchor shows as "not mapped". Nothing is stored: the panel measures on demand.
Below the totals, **Lines** lays out who played which counted point (players down, points across, each cell the player's distance in that point), for spotting who is playing too much or too little.
The same table has each player's cuts (the Cuts rule above, counted where the track is named at the cut's peak), throws completed of thrown and catches (from the Throws panel, in counted shots; the tracker's receiver is often a defender until an admin sets it), **Throw length**: the mean and longest field length of their completed throws (`throwsOnField` in `src/tracking/field-map.ts`: the disc's first to last mapped point, so roughly release to catch, and a little off since the disc is projected from the air; only throws on the field map count), and **Matched with**: the opponent they were nearest to for longest, within 5 m, at the 2-per-second field samples (`src/tracking/matchups.ts`). On defence that is their mark, on offence who marked them; both rest on shirt-colour teams.

**Tactics** (experimental; `src/tracking/tactics-read.ts`, `src/components/tactics-panel.tsx`, admin-only `GET .../tracking/tactics?from&to`), on the Throws tab: for each stretch one player is known to hold the disc, the offence's stack (vert, side, ho, split or no set) and its spacing, teammates standing in a cutter's lane, who was most open at the throw and who got it, a drawing of the moment, a heat map per team, and the other moments most like it. It needs a mapped field, the disc, and two teams in different shirts (mark the other team). Nothing is stored and players never see it.
Whose disc it is comes first (`src/tracking/possession.ts`): the tracker's thrower is often the marker, so a point's throws are read together from who caught them, which side of the disc the others stand on, and who moves first (`leadAt`: defenders follow the player they guard). Each team attacks one end all point, and a pull changes hands. Only throws at least 80% sure are shown.
Measured on BBQ v Dreadnought against 63 throws read by eye (`scripts/eval/possession-bbq.truth.json`, `scripts/eval/tactics-survey.ts`): the right team on 60, and on all 48 at 80% or more. **The rules were written while looking at this film**, so a second game has to confirm it. Who moves first is right alone on 54 of 61, and on 80 to 93% at each of 12 windows and lags. The thrower is tracked for 77% of the time held. The most open player by the app's score got the throw 46 of 84 times (1 in 6 by chance); the score is hand-set and says how open, not how likely a catch is. Stacks and clogged lanes were only looked at on about 25 frames: a coach's blind labels are the test still to do.
In a game each side keeps its own seven places on the field (`sides`, `inPlayByFrame`), here and in Cuts, Map and the Stats numbers: our named players on the sideline used to push the other team's players off.

**Map** (review screen, next to Stats) draws the field from above as the video plays (`src/tracking/field-map.ts`, `GET .../tracking/field/map`): everyone in play as a dot with a white halo in their team's shirt colour (the mean colour of each shirt group as the tracker read it; blue and orange when it read none or two too alike), with the first name of anyone named; a dashed line from each player to the opponent nearest them within 5 m (their mark, as Matched with counts it); the disc at all times as a small white dot, with a one-second trail while it flies and between throws with the catcher of the last throw or the thrower of the next, whichever is nearer in time (a coach's thrower pick wins; with neither known, whoever stands within 3 m of it); and the open space around the disc, shaded in the colour of the team holding it: in each direction, how far a throw gets before a defender is in the way (their reach plus a little closing speed, so the mark cuts off a wide cone and a deep defender a narrow lane), up to 45 m or the edge of the field. A rough picture of the lanes, not a throwing model. Positions come from the mapped feet at 10 a second and glide between them; the disc is projected onto the ground from the air, so it sits a little off where it really is. Moments with no field mapping show nobody. An anchor clicked with its sidelines the other way round maps the picture as a mirror image; the map turns those points back over (`mirrors`), so the camera's left is always the map's left. **Rotate 90°** turns the map a quarter turn at a time to match the camera, and **Colours** picks each team's, the disc's and the open space's colour from a list (or leaves them on the shirt colours, white, and the team with the disc); both are remembered per film in that browser (`src/components/map-view.ts`). Under the map, **−5 s / −1 s / +1 s / +5 s** and **Play / pause** move the video (and so the map) without reaching for the player; clicking a dot, or picking a name in **Follow a player**, rings that player and draws where they ran over the last 5 s, across their tracks when named (`followPath`), broken where they were off the map; **Save image** downloads the map as it is now as a PNG.
**Teams by point** gives each counted, mapped point's spacing, space control and open space per team, the Field panel's numbers per shot.
**Crossings** (`src/tracking/crossings.ts`, coach-only `GET .../tracking/crossings?from&to`): in the shot being watched, every moment two boxes overlapped by 30% of the smaller one for 0.2 s or more and came apart, when at least one is named. **Check** pauses 0.5 s after they separate; a swap is fixed on the box with Swap here. Most crossings are fine, so this turns hunting for swaps into a short list.
**Same name on two boxes** (`src/tracking/conflicts.ts`, `conflict-fix.ts`; coach-only `GET`/`POST .../tracking/conflicts`), counted on the Crossings panel's title: every moment one player is named on two visible tracks at once for 0.5 s or more, almost always a track that jumped to someone else at a crossing and kept its whole-track name. Each clash says which box looks like the player (`proposeFix`: each box's look at the clash, from its first or last seconds when the clash is at its end, against the player's look from their other named tracks; sure at a log-odds gap of 2 with at least 2 other tracks). **Fix the clear ones** applies every sure fix; **Keep box from 0:12** settles one by hand. Either way the other box loses the name only while both carry it (plus any leftover under 1 s). On the 8 named practices 136 of 243 clashes were sure; with a teammate's name put on a box beside them, sure fixes kept it on the right box 99.7% of the time. New names cannot make clashes: the labels `PUT` keeps a player on one box (`exclusiveName`). Where the coach is looking, the name moves to the box they clicked and comes off the other; a whole-track name stops short of the player's other box anywhere else. The naming notice says what moved. Boxes with the same name in one frame are drawn red.
**Names on the other team's shirt** (`src/tracking/shirts.ts`, coach-only `GET .../tracking/shirts`), in the Crossings panel, for games in jerseys: when at least 80% of 10 or more named tracks read as one shirt group (the tracker's lighter "A" or darker "B"), every name on a track of the other group is listed with Check, Clear name (that stretch) and Looks right. Usually a swap onto the other team, sometimes a shirt read wrong in shadow. At a practice in mixed clothes nothing is listed.
**Check names** (`src/tracking/odd-names.ts`, coach-only `GET .../tracking/odd-names`), now the first part of Name players below: each named stretch (2 s or more, half its track) whose look is at least 1.5 times closer to another player's named tracks on the film than to its own player's other ones, oddest first, at most 60. One at a time, Name players pauses on the stretch, draws the track's box in pink (paused and while the video plays, so the coach can play on until the person is clear) and opens the box in "Who is this?" with the magnifier; Looks right, It's <look-alike>, Not <name> (that stretch) or Show again. A suspect, not a verdict: similar clothes look alike. Answers are kept (`tracking_runs.name_checks`, `POST .../tracking/odd-names` with the track and the player it was confirmed as: Looks right, It's <look-alike>, or a name picked in "Who is this?"), so checking the film again does not ask about them; they move with the coach's other marks on re-import.

**Game view** (the button above the video, or G) fills the screen with the film and puts the tracking over it (`src/components/game-view.tsx`, `src/tracking/game-view.ts`).
Everyone in play gets a ring in their shirt colour, lying flat on the grass where the field is mapped (`ringOnGrass`, through `.../field/mappings`) and a plain oval where it is not.
The live map is the Map tab's drawing with **Field control** on: each player's zone, the ground nearer to them than to anyone else (`zones`), in their team's colour, with each team's share.
**Field control** can also be switched on for the Map tab under "Show on the map"; distance is all it counts, not how fast anyone is running.
The map also shows each team's width across the field and depth downfield, estimated from the players in view. The count beside each team helps spot missing players. Fewer than two gives no measurement.
Click a player on the video or map for their card. **So far** follows playback and seeking, including the heat map, throws, catches, Ds, goals, drops and signed throwing and receiving distance. **Whole film** shows the totals from the selected game start.
As on the Stats tab, unreviewed plays are estimates. Yardage needs a known attacking direction and mapped throws or a manually entered gain. Only marked goals change the game score.
The rings and their field mappings travel together. The first player selection loads compact running totals in four-minute windows, skipping team control grids, matchups and cut detection. Picking another player or rewinding reuses those results.
Running uses the Stats speed and gap filters. The card splits runs at identity corrections, so the numbers can differ from the Stats tab's longest label per window. Readings update in half-second buckets and smoothed positions can include nearby frames.
Coaches and admins have it; players never do.
The design, rings, heat map blending, playback totals and team shape are adapted from [SoccerMap](https://github.com/ivan-chongmx/SoccerMap) by Ivan Chong, with his permission.

**Stats so far** (`src/tracking/stats-so-far.ts`, coach-only `GET .../tracking/stats-so-far`): on the film's Name tab, each named player's clips (the film's saved clips with a track named as them on screen), throws and catches (from the Throws panel, where the thrower or receiver is named), marked "from the names so far (X% named)", X being the Naming progress share. The coach's view of a player's page lists the same for each tracked film they are named in. Unnamed time counts for nobody, so the numbers only grow as the coach names more. A player's own page never shows them: it is built by `src/auth/viewer.ts` from their accepted clips only.

**Name players** (`src/tracking/queue.ts`, `src/components/name-queue.tsx`, coach-only `GET .../tracking/queue`), the main way to name a film, at the top of the Name tab: one person at a time, paused, magnified and drawn in pink, with the question beside the magnifier. First the Check names suspects, then every track with no name yet (1.5 s or longer, not hidden, not the other team), the most film per click first: its length, half again when the tracker has a single confident guess, and for the first ten, 0.3 of the seconds of other tracks its name would make likely through the link model (`src/tracking/gain.ts`: the track is given a stand-in name and the suggestions for it are counted; on the 8 named practices 32.3% named at 5 clicks a point against 31.5%, better on 4 films and worse on none; on the BBQ film the same 52.0%). Naming a track from "Who is this?" (keys 1 to 3, or the roster), Not a player or Other team answers it. Keys answer the question on screen (`src/lib/naming-keys.ts`, a hint line under it): Enter takes the top pick (on a check, Looks right), N is "Not them" to it (remembered for the track, like a turned-down name in a set), S skips; under "Name everyone here", Enter confirms the set and S skips the moment. They never fire while typing in a field, Enter on a focused button stays that button's, and S here is not "Mark start". Each new question takes the focus, and the roster filter is not focused in the queue, so the keys work straight away; after a name the queue is fetched again with `?after=<track>`, so the tracks whose suggestion comes from the one just named (the next piece of the same player) come first. Skip leaves a track for this sitting (`?skip=`). Partly named tracks are left to Check names and the swaps list: their unnamed part is usually the far side of a swap. Tracks that are probably the other team (`src/tracking/opponent-guess.ts`: the three most alike answered tracks by looks vote, weighed 60/40 with how often that shirt colour turned out to be the other team, once each side has 8 answers) come last, with an **Other team** button, and the panel offers to mark the very likely ones (0.8 or more) at once, with an undo for that batch. On 11/14, left one out over 238 answered tracks: 0.7 or more caught 68 of 86 marked opponents and none of ours.

**Meet the team** (`src/tracking/meet.ts`, `src/components/meet-team.tsx`, admin-only `GET/POST .../tracking/meet`), on the Name tab, for the start of a film: the coach says how many players came, and the film's unnamed tracks of 10 s or more (not hidden, not the other team, not off the field) are grouped by look into that many groups (k-means), each shown as its 8 most typical tracks, never two on screen at once. One group at a time, the coach picks who most of it is, unticks anyone who is not them ("Not them"), and names the rest as whole tracks (refused, with nothing saved, if one is already someone else's or would put the player in two places at once, `acceptProblem` as in Find all), or skips the group. Every player then has looks from the start, where naming point by point gives them a few clicks at a time. What it is proven to do is cut wrong names; that it names more is not proven. Fair retest (`scripts/naming-fair.ts`, README "Fair tests", 2026-12-12): wrong names fall on 7 of the 8 named practices (11-11 11.0% to 5.5%, 11-02 6.0% to 0.7%, 10-28 1.6% to 0.2%, with `--unknown skip`; 11-04 0.29% to 0.31%). 10-21, held out from the look model, goes from 30.0% to 35.5% named at 5 clicks a point (31.5% to 35.5% with `skip`), but its 9 points split 5 better and 4 worse, which chance would do; the trained-on practices average 31.8% to 40.8% (41.4% to 45.2%), a direction only. On BBQ, with readable numbers, it names less with `skip` (58.1% to 54.8%): there Name by number does more. On 11-11 held out as well (a look model trained without it, 2026-12-13): 18.0% to 25.4% named and wrong names 12.3% to 6.3% (22.6% to 27.3%, 10.2% to 6.1% with `skip`), so both held-out films agree that it names more and halves wrong names, though point by point (15 better, 10 worse) chance is not ruled out.

**Name everyone here** (`src/tracking/solver.ts` `solveMoment`, `src/components/name-moment.tsx`, coach-only `GET/POST .../tracking/moment`), under Name players: pauses at the moment with the most unnamed players worth naming (same rules as the queue, `?skip=` for ones left for later) and proposes a name for each by how they look and the jersey number read on them, every player once (Hungarian assignment over the named players' looks; a track saying a player's roster number is that player, named before or not, and never a teammate; players named elsewhere then, or turned down for that track, are never offered; no name is proposed unless the odds are better than about 150 to 1, and at most 4 a set, the surest first: with the CLIP looks a set the coach confirms in one click names more at 5 clicks a point than a fuller one with "Not them" clicks, 30% of the main team's named seconds on the 10-21 practice against 25%). The choice of people and names is `proposeMoment` (`src/tracking/moment.ts`), which the naming check calls too. Teammates share a shirt, so on game film the look barely tells them apart and the numbers do most of the work: on the BBQ film, starting each point with Name everyone here named 45% of the named player-seconds at 5 clicks a point, against 25% without numbers. The proposals show on the boxes; the coach changes any that are wrong (players already named on screen are not in the list) and confirms the set with one click (`POST`: whole tracks, plus a "Not them" for each proposal changed or turned down; refused with nothing saved if a player would be in two places at once). Replayed on 8 practices with the coach's names as the answer key (`npx tsx scripts/replay-export.ts EXPORT.json...`, looks learned only from earlier names): 1.21 clicks a named track against 1.59 with the queue's suggestions alone, about 9 in 10 proposed names right. 60% of named tracks are a player's first in their shot, where only looks can help; chaining tracks within a shot globally was tried and did not change the clicks.

**Stat log** (`src/tracking/stat-log.ts`, `src/components/stat-log-panel.tsx`, admin-only `GET/PUT/DELETE .../tracking/stat-log`, kept in `film_stat_logs`), on the Name tab: a game kept in UltiAnalytics, ours or another team's on the film. The admin pastes the team's UltiAnalytics link (the server fetches only that team's export, `.../stat-log/ultianalytics`) or chooses the file from its Download page ("raw statistics in CSV format"), picks the game, checks each logged name against that team's roster (proposed by whole name, else a first name only one player has; on the BBQ log 19 of 22, the rest picked by hand) and where each point is on the film, and saves. Points are placed by the names already given: each point to the shot whose named players are most like its line, in order (`proposePointShots`; on the BBQ film 14 of 21 placed, 11 of the 12 a person could place by eye agreeing), or by the admin picking a shot or marking where a point starts and ends. The log's own times cannot place them: stat keepers enter runs of throws at once (on the BBQ log, throws 4 s apart after two minutes of nothing, a 6 s point and an 11 minute one), and shot lengths placed 1 of 10 right. Then:
1. Every list that offers names (suggestions, Name players, Name everyone here, Find all, Name by number) offers only the 7 on the line for a track starting in a point (`lineRejections`, merged with the coach's "Not them" answers in `stat-log-load.ts`, never saved as theirs). People off the field (the bench and the sideline, where the field is mapped) are left alone, and a point with a name not matched to the roster rules nobody out. On the BBQ film with its real log (`naming:check --lines log`, the export carries the saved lines as player ids): 52.5% to 53.3% named at 5 clicks a point, wrong names still 0.00%, 16.9 to 16.5 clicks a point to finish; placed by eye instead, 54.5%.
2. Names where the log says the player sat out that point are listed to check (`offLineNames`).
3. Throws and catches per player in the filmed points, the log's against the film's, where they differ (`statCheck`).
The logged throws are not matched to the tracker's flights: by time, only 5 of 17 matched throwers were the coach's (IMPOSSIBLE.md).
**Train the detector** (`src/components/check-frame.tsx`, `detector_checks`, coach-only `.../tracking/checks` and `.../checks/export`): the coach checks paused frames so every person is boxed (drag around a miss; click a false box, or right-click or right-drag to remove several; Shift+click or Shift+drag for "unsure", which training skips), stored per film in YouTube time. The panel suggests frames where tracks start, end or flicker mid-shot (`suggestCheckFrames`, `.../checks/suggest`), a few per shot. **Download labels** gives the file `tracker finetune` trains on, with each frame's shot so whole shots and nights are held out (tracker README, "Fine-tuning the detector").

## Privacy and access

Every page and API route needs a signed-in coach or player, checked on the server; see [Team login](#team-login) for who sees what.
Keep Vercel Deployment Protection enabled until team login is deployed and checked (steps 3 and 4 of [Setting it up](#setting-it-up-vercel)); after that it can be relaxed for Production.

Only the coach can add or change films, clips, drawings and the roster, or trigger voice and summary requests that use your OpenRouter key (and Deepgram's, if you enabled it).
Player URLs use a name-based slug, which is fine now: a player who guesses another player's URL gets a 404.

Tracking routes (`/api/films/<id>/tracking...`) answer 404 while tracking is off, 401 when signed out and 404 to a player, and no player page reads tracking data except the one follow route below.
The tracking helper's routes (`/api/tracker-helper/...`) are the one exception to "signed-in coach or player": they are opened only by `TRACKER_HELPER_TOKEN` or an admin-made helper key in a Bearer header, neither of which opens another route, and no session opens them (`src/app/access.test.ts` checks both).

**Follow me.** On a player's own page, an accepted clip they are in shows "Follow me" when tracking is on and the film's tracking has a track named as that player inside the clip (decided from the labels alone).
It calls `GET /api/clips/<id>/follow` (`loadClipFollow` in `src/auth/viewer.ts`), which answers only a player, only for an accepted clip they are in, only while tracking is on, and gives everyone else (the coach, other players, pending clips) a 404.
The answer is `{ path: [{ t, box }] }`: the boxes of the tracks named as that player, between the clip's start and end, on the YouTube clock.
It holds no other player's boxes, track ids, names, coach notes, disc data or run details, and never the whole run.
The player's drawings replay on top of the zoomed view.
For tracking footage handling and local service access, see [What leaves the machine](tracker/README.md#what-leaves-the-machine).

Every table has row level security enabled with no policies, so Supabase's Data API exposes nothing; the app connects as the `postgres` role (see [Database](#database-supabase)).
That includes the accounts table: password hashes and invite codes never leave the server.

## Planned follow-ups

Out of scope for v1:

- Raw video uploads and clip export.
