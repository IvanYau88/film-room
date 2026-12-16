// Throwaway evaluation: could Gemini Decision 1 speed up naming tracks? It asks two questions about each track's
// picture strip and scores them against the coach's own names and "Not a player" marks, next to what the app's
// own look matching says about the same tracks. Read-only: every read runs in one READ ONLY transaction.
//   npx tsx --env-file=.env.local scripts/eval/decision1-labels.ts --film "11 11" [--sample 200] [--send]
// Without --send it prints what would be sent and stops, unless every answer is cached: then it scores them.
// Answers are cached in .data/decision1 (git-ignored), so a rerun never sends a picture twice. Players go out as neutral ids (player_01), never names.
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { eq, ilike, inArray, and } from "drizzle-orm";
import { connectPostgres } from "../../src/db/connect";
import { createRepo } from "../../src/db/repo";
import { films, trackingThumbs } from "../../src/db/schema";
import { carryFieldWindow } from "../../src/tracking/field-load";
import { anchorField } from "../../src/tracking/field";
import { inPlayByFrame, offFieldTracks, trackInPlay } from "../../src/tracking/in-play";
import type { TrackEnds, TrackLabel } from "../../src/tracking/labels";
import { linkContext, linkParamsFor, queryFor, queryPosterior } from "../../src/tracking/links";

const { values } = parseArgs({
  options: {
    film: { type: "string", default: "11 11" },
    sample: { type: "string", default: "200" },
    seed: { type: "string", default: "1" },
    send: { type: "boolean", default: false },
  },
});

const ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/decisions";
const MODEL = "gemini-decision-1";
const THRESHOLDS = [0.5, 0.7, 0.8, 0.9];
/** Free tier: 50,000 input tokens a minute; stay under it so no request is refused. */
const TOKENS_PER_MINUTE = 45_000;
/** Paid tier price per million input tokens (output is never billed). */
const USD_PER_M_TOKENS = 0.1;
/** Replay's click model (src/tracking/replay.ts): by hand is two clicks, a suggestion one, a wrong one a "Not them". */
const BY_HAND_CLICKS = 2;

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is not set: this reads the film from the real database");

/** One sampled track and its truth: a player id, or "not_player" for the coach's "Not a player". */
interface Item {
  trackId: number;
  truth: string;
}

function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle<T>(list: T[], next: () => number): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/** Width and height of a JPEG, from its first frame header. */
function jpegSize(b: Buffer): [number, number] | null {
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1]!;
    const len = b.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return [b.readUInt16BE(i + 7), b.readUInt16BE(i + 5)];
    }
    i += 2 + len;
  }
  return null;
}

/** The one player a track is named as, when one name covers most of it and no other name is on it. */
function soleName(t: TrackEnds, labels: TrackLabel[], minCover: number): string | null {
  const players = new Set(labels.map((l) => l.playerId));
  if (players.size !== 1) return null;
  const span = t.lastT - t.firstT;
  const cover = labels.reduce((s, l) => s + Math.max(0, Math.min(l.endT, t.lastT) - Math.max(l.startT, t.firstT)), 0);
  return span <= 0 || cover >= minCover * span ? [...players][0]! : null;
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2]! : (s[s.length / 2 - 1]! + s[s.length / 2]!) / 2) : NaN;
};
const pct = (n: number, of: number) => (of ? `${((100 * n) / of).toFixed(1)}%` : "n/a");

// ---- read the film, in one read-only transaction ----
const handle = connectPostgres(url);
const data = await handle.db
  .transaction(
    async (tx) => {
      const repo = createRepo(tx);
      const byId = /^[0-9a-f-]{36}$/i.test(values.film!);
      const found = await tx
        .select({ id: films.id, title: films.title })
        .from(films)
        .where(byId ? eq(films.id, values.film!) : ilike(films.title, `%${values.film}%`));
      if (found.length !== 1) {
        throw new Error(`"${values.film}" matches ${found.length} films: ${found.map((f) => f.title).join(", ")}`);
      }
      const film = found[0]!;
      const run = await repo.getTrackingRun(film.id);
      if (!run) throw new Error(`${film.title} has no tracking`);
      // One after another: a transaction is one connection, and pg will not queue queries on it.
      const tracks = await repo.getTrackEnds(run.id);
      const labels = await repo.listTrackLabels(run.id);
      const anchors = await repo.listFieldAnchors(run.id);
      const thumbIds = await tx
        .select({ trackId: trackingThumbs.trackId })
        .from(trackingThumbs)
        .where(eq(trackingThumbs.runId, run.id));

      // The app's field check as it would have read each track before the coach hid it: only the tracker's own
      // tags count as hidden. (loadOffField leaves every hidden track out, so it never flags a coach's hide.)
      let fieldOff: Set<number> | null = null;
      if (anchors.some((a) => !a.proposed)) {
        const window = await carryFieldWindow(repo, run, 0, Number.MAX_SAFE_INTEGER);
        const fields = new Map(window.anchors.map((a) => [a.id, anchorField(a)]));
        const tagged = new Set(tracks.filter((t) => t.offField).map((t) => t.trackId));
        const inPlay = inPlayByFrame(window.frames, window.mappings, (m) => fields.get(m.anchorId) ?? null, {
          hidden: tagged,
          sceneCuts: run.sceneCuts,
        });
        fieldOff = offFieldTracks(trackInPlay(window.frames, inPlay));
      }
      return { film, run, tracks, labels, thumbs: new Set(thumbIds.map((r) => r.trackId)), fieldOff };
    },
    { accessMode: "read only" },
  )
  .catch(async (e: unknown) => {
    await handle.close?.();
    throw e;
  });

const { film, run, tracks, labels, thumbs, fieldOff } = data;
const params = linkParamsFor(run.appearanceMethod, run.appearanceLinks);
const byTrack = new Map<number, TrackLabel[]>();
for (const l of labels) byTrack.set(l.trackId, [...(byTrack.get(l.trackId) ?? []), l]);
const trackById = new Map(tracks.map((t) => [t.trackId, t]));
const tagged = new Set(tracks.filter((t) => t.offField).map((t) => t.trackId));
const opponents = new Set(run.opponentTracks);
// The coach's own "Not a player": hidden, not tagged by the tracker, never named (repo.ts carries the same split).
const coachHidden = run.hiddenTracks.filter((id) => !tagged.has(id) && !byTrack.has(id) && !opponents.has(id));

const named = new Map<number, string>();
let mixed = 0;
for (const [id, ls] of byTrack) {
  const t = trackById.get(id);
  if (!t || opponents.has(id)) continue;
  const p = soleName(t, ls, params.lookMinCover);
  if (p) named.set(id, p);
  else mixed++;
}

// Each player's reference: their longest named track with a strip.
const reference = new Map<string, number>();
for (const [id, p] of named) {
  if (!thumbs.has(id)) continue;
  const t = trackById.get(id)!;
  const cur = reference.get(p);
  const len = (x: number) => trackById.get(x)!.lastT - trackById.get(x)!.firstT;
  if (cur === undefined || t.lastT - t.firstT > len(cur)) reference.set(p, id);
}
const players = [...reference.keys()].sort();
const alias = new Map(players.map((p, i) => [p, `player_${String(i + 1).padStart(2, "0")}`]));
const references = new Set(reference.values());

// ---- the sample: every coach's "Not a player" up to half, the rest named tracks that are not a reference ----
const size = Number(values.sample);
const next = rng(Number(values.seed));
const negatives = shuffle(coachHidden.filter((id) => thumbs.has(id)), next).slice(0, Math.floor(size / 2));
const positives = shuffle(
  [...named.keys()].filter((id) => thumbs.has(id) && !references.has(id)),
  next,
).slice(0, size - negatives.length);
const items: Item[] = [
  ...negatives.map((trackId) => ({ trackId, truth: "not_player" })),
  ...positives.map((trackId) => ({ trackId, truth: named.get(trackId)! })),
];

// ---- the app's answers today on the same tracks ----
// "who": the suggestion model (links.ts, behind Find all and Name everyone here) with the track's own names
// taken away, so it is judged only on the other names, as when the coach first meets the track.
const visible = tracks.filter((t) => !run.hiddenTracks.includes(t.trackId));
interface AppWho {
  pick: string;
  confidence: number;
}
function appWho(trackId: number): AppWho | null {
  const t = trackById.get(trackId)!;
  const ctx = linkContext(
    visible.some((v) => v.trackId === trackId) ? visible : [...visible, t],
    labels.filter((l) => l.trackId !== trackId),
    run.sceneCuts,
    run.width / run.height,
    params,
  );
  const q = queryFor(ctx, t);
  if (!q) return null;
  const post = queryPosterior(q);
  const best = post.indexOf(Math.max(...post));
  return { pick: best < q.options.length ? q.options[best]!.playerId : "none_of_these", confidence: post[best]! };
}

// ---- what would be sent ----
const thumbRows = await handle.db
  .transaction(
    (tx) =>
      tx
        .select({ trackId: trackingThumbs.trackId, data: trackingThumbs.data })
        .from(trackingThumbs)
        .where(
          and(
            eq(trackingThumbs.runId, run.id),
            inArray(trackingThumbs.trackId, [...new Set([...items.map((i) => i.trackId), ...references])]),
          ),
        ),
    { accessMode: "read only" },
  )
  .finally(() => handle.close?.());
const strip = new Map(thumbRows.map((r) => [r.trackId, Buffer.from(r.data)]));
const sizes = [...strip.values()].map(jpegSize).filter((s): s is [number, number] => !!s);
const imagesPerRequest = players.length + 1;

console.log(`Film: ${film.title}`);
console.log(
  `Tracks ${tracks.length}: named to one player ${named.size} (and ${mixed} with two names or a short name, left out), ` +
    `coach's "Not a player" ${coachHidden.length}, tracker's off-field tags still hidden ${run.hiddenTracks.filter((id) => tagged.has(id)).length}, ` +
    `other team ${opponents.size}, with a strip ${thumbs.size}.`,
);
console.log(`Field anchors: ${fieldOff ? `yes, the field check flags ${fieldOff.size} tracks` : "none, so the app has no field check here"}.`);
console.log(`Players with a reference strip: ${players.length}.`);
console.log(`Sample: ${items.length} tracks (${negatives.length} "Not a player", ${positives.length} named), seed ${values.seed}.`);
console.log(
  `Requests: ${items.length}, each with ${imagesPerRequest} pictures (${players.length} references and the track).`,
);
console.log(
  `Distinct pictures: ${strip.size}; picture sends in all: ${items.length * imagesPerRequest}; ` +
    `strip size ${Math.min(...sizes.map((s) => s[0]))}-${Math.max(...sizes.map((s) => s[0]))} x ` +
    `${Math.min(...sizes.map((s) => s[1]))}-${Math.max(...sizes.map((s) => s[1]))} px.`,
);
console.log("Sent as neutral ids, no names. Everything sent goes to Google's free tier, where inputs may be read and used.");

const cacheDir = join(".data", "decision1", run.id);
mkdirSync(cacheDir, { recursive: true });
interface Answer {
  latencyMs: number;
  tokens: number;
  onField: { noul: number; confidence: number };
  who: { choice: string; confidence: number };
}
const cached = (id: number): Answer | null => {
  const f = join(cacheDir, `${id}.json`);
  return existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")) as Answer) : null;
};
const toSend = items.filter((i) => !cached(i.trackId));
console.log(`Already answered (cached): ${items.length - toSend.length}; to send now: ${toSend.length}.`);

// With every answer already cached there is nothing to send, so the scores need neither --send nor a key.
if (toSend.length && !values.send) {
  console.log("Dry run: nothing sent. Add --send to send.");
  process.exit(0);
}
const key = process.env.GEMINI_API_KEY ?? "";
if (toSend.length && !key) throw new Error("GEMINI_API_KEY is not set");

function request(trackId: number) {
  const image = (id: number) => ({
    type: "image",
    data: strip.get(id)!.toString("base64"),
    mime_type: "image/jpeg",
    resolution: "medium",
  });
  const input: object[] = [
    {
      type: "text",
      text:
        "Drone film of an ultimate frisbee practice. Each picture strip shows one tracked person three times " +
        "(start, middle and end of the track). First a reference strip for each player on the film, then the strip to judge.\n",
    },
  ];
  for (const p of players) {
    if (reference.get(p) === trackId) continue;
    input.push({ type: "text", text: `\nReference strip for ${alias.get(p)}:\n` }, image(reference.get(p)!));
  }
  input.push({ type: "text", text: "\nStrip to judge:\n" }, image(trackId));
  const criteria: Record<string, string> = {};
  for (const p of players) criteria[alias.get(p)!] = `the person in the reference strip for ${alias.get(p)}`;
  criteria.none_of_these = "none of the players above, or not a player at all";
  return {
    model: MODEL,
    input,
    questions: {
      on_field: {
        type: "noul",
        instructions: "Is the person in the strip to judge a player on the field taking part in play?",
        criteria: {
          true_description: "a player on the field",
          false_description:
            "someone on the sideline or a bench, a spectator or passer-by, or a box with no single person in it",
        },
      },
      who: {
        type: "choice",
        instructions: "Which player from the reference strips is the person in the strip to judge?",
        criteria,
      },
    },
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const spent: [number, number][] = [];
let lastTokens = imagesPerRequest * 300;
for (const [n, item] of toSend.entries()) {
  // Keep the last minute's tokens under the free tier's limit.
  for (;;) {
    const now = Date.now();
    while (spent.length && spent[0]![0] < now - 60_000) spent.shift();
    const used = spent.reduce((s, [, t]) => s + t, 0);
    if (used + lastTokens <= TOKENS_PER_MINUTE) break;
    await sleep(spent[0]![0] + 60_000 - now + 50);
  }
  const started = Date.now();
  const res = await fetch(ENDPOINT, {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify(request(item.trackId)),
  });
  const latencyMs = Date.now() - started;
  if (!res.ok) {
    console.error(`Stopped at ${n} of ${toSend.length}: ${res.status} ${(await res.text()).slice(0, 500)}`);
    process.exit(1);
  }
  const body = (await res.json()) as {
    answers: {
      on_field: { noul: number; confidence: number };
      who: { choice: string; confidence: number };
    };
    usage: { total_input_tokens: number };
  };
  const answer: Answer = {
    latencyMs,
    tokens: body.usage.total_input_tokens,
    onField: { noul: body.answers.on_field.noul, confidence: body.answers.on_field.confidence },
    who: { choice: body.answers.who.choice, confidence: body.answers.who.confidence },
  };
  writeFileSync(join(cacheDir, `${item.trackId}.json`), JSON.stringify(answer));
  lastTokens = answer.tokens;
  spent.push([Date.now(), answer.tokens]);
  if ((n + 1) % 10 === 0) console.log(`${n + 1} of ${toSend.length} sent (${answer.tokens} tokens, ${latencyMs} ms)`);
}

// ---- scores ----
const rows = items.map((i) => ({ ...i, gemini: cached(i.trackId)!, app: appWho(i.trackId) }));
const neg = rows.filter((r) => r.truth === "not_player");
const pos = rows.filter((r) => r.truth !== "not_player");

const onField: Record<string, unknown>[] = [];
for (const th of THRESHOLDS) {
  const answered = rows.filter((r) => r.gemini.onField.confidence >= th);
  const saysNot = answered.filter((r) => r.gemini.onField.noul < 0.5);
  const right = answered.filter((r) => (r.gemini.onField.noul < 0.5) === (r.truth === "not_player"));
  onField.push({
    threshold: th,
    answered: pct(answered.length, rows.length),
    accuracy: pct(right.length, answered.length),
    notPlayerPrecision: pct(saysNot.filter((r) => r.truth === "not_player").length, saysNot.length),
    notPlayerRecall: pct(saysNot.filter((r) => r.truth === "not_player").length, neg.length),
  });
}
const allRight = rows.filter((r) => (r.gemini.onField.noul < 0.5) === (r.truth === "not_player")).length;
const appOnField = fieldOff
  ? (() => {
      const flagged = rows.filter((r) => fieldOff.has(r.trackId) || tagged.has(r.trackId));
      const right = rows.filter((r) => (fieldOff.has(r.trackId) || tagged.has(r.trackId)) === (r.truth === "not_player"));
      return {
        accuracy: pct(right.length, rows.length),
        notPlayerPrecision: pct(flagged.filter((r) => r.truth === "not_player").length, flagged.length),
        notPlayerRecall: pct(flagged.filter((r) => r.truth === "not_player").length, neg.length),
      };
    })()
  : null;

const geminiPick = (r: (typeof rows)[number]) => {
  const c = r.gemini.who.choice;
  return c === "none_of_these" ? c : (players.find((p) => alias.get(p) === c) ?? c);
};
const who: Record<string, unknown>[] = [];
const clicks: Record<string, unknown>[] = [];
for (const th of THRESHOLDS) {
  const g = pos.filter((r) => r.gemini.who.confidence >= th && geminiPick(r) !== "none_of_these");
  const a = pos.filter((r) => r.app && r.app.confidence >= th && r.app.pick !== "none_of_these");
  const gRight = g.filter((r) => geminiPick(r) === r.truth).length;
  const aRight = a.filter((r) => r.app!.pick === r.truth).length;
  const gNegNamed = neg.filter((r) => r.gemini.who.confidence >= th && geminiPick(r) !== "none_of_these").length;
  who.push({
    threshold: th,
    geminiAnswers: pct(g.length, pos.length),
    geminiRight: pct(gRight, g.length),
    appAnswers: pct(a.length, pos.length),
    appRight: pct(aRight, a.length),
    geminiNamesANotPlayer: pct(gNegNamed, neg.length),
  });
  // Per named track: a right offer is one click instead of two, a wrong one costs a "Not them" on top.
  const saved = (right: number, offered: number) => (right * (BY_HAND_CLICKS - 1) - (offered - right)) / pos.length;
  clicks.push({ threshold: th, geminiPerTrack: saved(gRight, g.length), appPerTrack: saved(aRight, a.length) });
}

// Could Gemini fill the gap? Only the named tracks the app gives no confident pick for at each threshold.
const gap: Record<string, unknown>[] = [];
for (const th of THRESHOLDS) {
  const left = pos.filter((r) => !r.app || r.app.confidence < th || r.app.pick === "none_of_these");
  const g = left.filter((r) => r.gemini.who.confidence >= th && geminiPick(r) !== "none_of_these");
  const right = g.filter((r) => geminiPick(r) === r.truth).length;
  gap.push({
    threshold: th,
    tracks: left.length,
    geminiAnswers: `${g.length} (${pct(g.length, left.length)})`,
    geminiRight: `${right} (${pct(right, g.length)})`,
  });
}

const lat = rows.map((r) => r.gemini.latencyMs);
const tok = rows.map((r) => r.gemini.tokens);
const filmTracks = thumbs.size;
const result = {
  film: film.title,
  sample: { tracks: rows.length, notPlayer: neg.length, named: pos.length, players: players.length },
  onField: {
    gemini: { accuracy: pct(allRight, rows.length), byThreshold: onField },
    app: appOnField ?? "no field anchors on this film",
  },
  who: {
    top1: {
      gemini: pct(pos.filter((r) => geminiPick(r) === r.truth).length, pos.length),
      app: pct(pos.filter((r) => r.app?.pick === r.truth).length, pos.length),
    },
    byThreshold: who,
  },
  latency: { medianMs: median(lat), slowestMs: Math.max(...lat) },
  tokens: { medianPerRequest: median(tok), maxPerRequest: Math.max(...tok) },
  perFilm: {
    tracksWithStrip: filmTracks,
    usdPaidTier: (median(tok) * filmTracks * USD_PER_M_TOKENS) / 1e6,
    minutesFreeTier: (median(tok) * filmTracks) / TOKENS_PER_MINUTE,
  },
  clicksSavedPerNamedTrack: clicks,
  whereAppHasNoConfidentPick: gap,
  namedTracksOnFilm: named.size,
};
writeFileSync(join(cacheDir, "results.json"), JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 2));
