import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

// A fair test of a naming idea (README "Fair tests"): the naming check run on the current code and on each
// variant, on the same films and inputs, with Meet the team off and on, scored both ways (`--unknown wrong` and
// `skip`). The held-out films decide; the rest are shown apart, as a direction. Each point's right seconds are
// compared pair by pair (sign test), so a few points of chance on a 9-point film are not read as a gain.
//   npx tsx scripts/naming-fair.ts --dir "<Film Room>" --variant 'find=--find 2,4' --variant 'cap12=--links {"lookMaxLogRatio":12}'
//     [--films 1021,1026,...] [--held-out 1021] [--bbq] [--jobs 2] [--out DIR]
// Runs are kept in --out by their inputs, so the current code's runs are shared by every variant.
const { values } = parseArgs({
  options: {
    dir: { type: "string" },
    variant: { type: "string", multiple: true, default: [] },
    films: { type: "string", default: "1021,1026,1028,1102,1104,1109,1111,1114" },
    "held-out": { type: "string", default: "1021" },
    bbq: { type: "boolean", default: false },
    jobs: { type: "string", default: "2" },
    out: { type: "string", default: "/tmp/naming-fair" },
    conditions: { type: "string", default: "mt-off,mt-on" },
  },
});
if (!values.dir) {
  console.error("usage: npx tsx scripts/naming-fair.ts --dir FILM_ROOM --variant 'name=flags' ...");
  process.exit(1);
}
const FR = values.dir;
const OUT = values.out!;
mkdirSync(OUT, { recursive: true });
const heldOut = new Set(values["held-out"]!.split(","));
const films = [...values.films!.split(",").filter(Boolean), ...(values.bbq ? ["bbq"] : [])];
const variants = values.variant!.map((v) => {
  const i = v.indexOf("=");
  if (i < 1) throw new Error(`--variant takes name=flags, got ${v}`);
  return { name: v.slice(0, i), flags: splitFlags(v.slice(i + 1)) };
});
const MEET = ["--meet-team", "players,8"];

/** Shell-like split that keeps a quoted or {…} JSON argument whole. */
function splitFlags(s: string): string[] {
  const out: string[] = [];
  let cur = "";
  let depth = 0;
  let quote: string | null = null;
  for (const c of s.trim()) {
    if (quote) {
      if (c === quote) quote = null;
      else cur += c;
    } else if (depth > 0 && c !== "{" && c !== "}") cur += c;
    else if (c === "'" || c === '"') quote = c;
    else if (c === "{" || c === "}") {
      depth += c === "{" ? 1 : -1;
      cur += c;
    }
    else if (c === " " && depth === 0) {
      if (cur) out.push(cur);
      cur = "";
    } else cur += c;
  }
  if (cur) out.push(cur);
  return out;
}

function filmArgs(film: string): string[] {
  if (film !== "bbq") return ["--dir", join(FR, `naming-${film}`), "--film", film];
  const b = join(FR, "bbq");
  return ["--dir", b, "--film", "bbq", "--team", "Texas BBQ", "--votes", join(b, "number-reads-bbq.json"), "--field", join(b, "field-bbq.json"), "--result", join(b, "bbq-result-v2", "bbq-max-v2")];
}

interface Result {
  board: { named: number; clicksPerPoint: number; wrong: number };
  byPoint: { shot: number; truthSec: number; rightSec: number }[];
}

const queue: { key: string; args: string[] }[] = [];
function want(film: string, flags: string[]): string {
  const args = [...filmArgs(film), ...flags];
  const key = createHash("sha256").update(JSON.stringify(args)).digest("hex").slice(0, 16);
  if (!existsSync(join(OUT, `${key}.json`)) && !queue.some((q) => q.key === key)) queue.push({ key, args });
  return key;
}

const conditions = values.conditions!.split(",");
type Cell = { film: string; cond: string; unknown: string; base: string; vars: Record<string, string> };
const cells: Cell[] = [];
for (const film of films)
  for (const cond of conditions)
    for (const unknown of ["wrong", "skip"]) {
      const common = [...(cond === "mt-on" ? MEET : []), "--unknown", unknown];
      const base = want(film, common);
      const vars: Record<string, string> = {};
      for (const v of variants) {
        // A variant that sets Meet the team itself is run once per scoring, as given.
        const own = v.flags.includes("--meet-team");
        if (own && cond === "mt-on") continue;
        vars[v.name] = want(film, [...(own ? [] : cond === "mt-on" ? MEET : []), "--unknown", unknown, ...v.flags]);
      }
      cells.push({ film, cond, unknown, base, vars });
    }

async function runAll() {
  let next = 0;
  let done = 0;
  const total = queue.length;
  const worker = async () => {
    while (next < queue.length) {
      const job = queue[next++]!;
      await new Promise<void>((resolve) => {
        const p = spawn("npx", ["tsx", "scripts/naming-check.ts", ...job.args, "--baseline", join(OUT, "none.json"), "--json", join(OUT, `${job.key}.json`)], {
          stdio: ["ignore", "ignore", "pipe"],
        });
        let err = "";
        p.stderr.on("data", (d) => (err += String(d)));
        p.on("close", () => {
          done++;
          if (!existsSync(join(OUT, `${job.key}.json`))) console.error(`failed: ${job.args.join(" ")}\n${err.slice(-500)}`);
          if (done % 10 === 0 || done === total) console.error(`${done}/${total} runs`);
          resolve();
        });
      });
    }
  };
  await Promise.all(Array.from({ length: Number(values.jobs) }, worker));
}

const read = (key: string): Result | null => (existsSync(join(OUT, `${key}.json`)) ? (JSON.parse(readFileSync(join(OUT, `${key}.json`), "utf8")) as Result) : null);

/** Two-sided sign test: chance of a split at least this uneven with no real difference. */
function signP(better: number, worse: number): number {
  const n = better + worse;
  if (n === 0) return 1;
  const k = Math.min(better, worse);
  let tail = 0;
  for (let j = 0; j <= k; j++) tail += comb(n, j);
  return Math.min(1, (2 * tail) / 2 ** n);
}
function comb(n: number, k: number): number {
  let r = 1;
  for (let j = 1; j <= k; j++) r = (r * (n - k + j)) / j;
  return r;
}

function pointSplit(pairs: [Result, Result][]) {
  let better = 0;
  let worse = 0;
  for (const [b, v] of pairs) {
    const base = new Map(b.byPoint.map((p) => [p.shot, p.rightSec]));
    for (const p of v.byPoint) {
      const d = p.rightSec - (base.get(p.shot) ?? 0);
      if (d > 1) better++;
      else if (d < -1) worse++;
    }
  }
  return { better, worse, p: signP(better, worse) };
}

await runAll();
const f1 = (x: number) => x.toFixed(1);
for (const v of variants) {
  console.log(`\n=== ${v.name}: ${v.flags.join(" ")}`);
  for (const cond of conditions) {
    for (const unknown of ["wrong", "skip"]) {
      const rows = cells.filter((c) => c.cond === cond && c.unknown === unknown && c.vars[v.name]);
      if (!rows.length) continue;
      const pairs = rows.map((c) => ({ film: c.film, b: read(c.base), v: read(c.vars[v.name]!) })).filter((r) => r.b && r.v) as { film: string; b: Result; v: Result }[];
      const held = pairs.filter((r) => heldOut.has(r.film));
      const trained = pairs.filter((r) => !heldOut.has(r.film) && r.film !== "bbq");
      const bbq = pairs.find((r) => r.film === "bbq");
      const avg = (rs: typeof pairs, k: "b" | "v") => rs.reduce((s, r) => s + r[k].board.named, 0) / Math.max(1, rs.length);
      const wrongUp = pairs.filter((r) => r.v.board.wrong > r.b.board.wrong + 0.005);
      const hs = pointSplit(held.map((r) => [r.b, r.v]));
      const all = pointSplit(pairs.map((r) => [r.b, r.v]));
      const heldDelta = held.reduce((s, r) => s + r.v.board.named - r.b.board.named, 0);
      const verdict =
        wrongUp.length > 0
          ? `FAILS: wrong names rose on ${wrongUp.map((r) => r.film).join(", ")}`
          : heldDelta < -0.05
            ? "FAILS: the held-out film named less"
            : trained.length && avg(trained, "v") < avg(trained, "b") - 0.05
              ? "FAILS: the trained-on average dropped"
              : bbq && bbq.v.board.named < bbq.b.board.named - 0.05
                ? "FAILS: BBQ dropped"
                : heldDelta > 0.05 && hs.p < 0.05
                  ? "SHIPS: held-out gain, real by the point-by-point test"
                  : heldDelta > 0.05
                    ? "PASSES the ship rule, but the held-out gain could be chance"
                    : "NO DIFFERENCE on the held-out film";
      const label = unknown === "wrong" ? "old scoring" : "fair scoring";
      console.log(`-- ${cond === "mt-on" ? "after Meet the team" : "without Meet the team"}, ${label}: ${verdict}`);
      for (const r of pairs)
        console.log(
          `   ${(heldOut.has(r.film) ? `${r.film}*` : r.film).padEnd(6)} named ${f1(r.b.board.named).padStart(5)} -> ${f1(r.v.board.named).padStart(5)}  wrong ${r.b.board.wrong.toFixed(2)} -> ${r.v.board.wrong.toFixed(2)}  clicks to finish ${r.b.board.clicksPerPoint.toFixed(1)} -> ${r.v.board.clicksPerPoint.toFixed(1)}`,
        );
      if (trained.length) console.log(`   trained-on average (direction only) ${f1(avg(trained, "b"))} -> ${f1(avg(trained, "v"))}`);
      console.log(`   points better/worse: held-out ${hs.better}/${hs.worse} (p ${hs.p.toFixed(3)}), every film ${all.better}/${all.worse} (p ${all.p.toFixed(3)})`);
    }
  }
}
