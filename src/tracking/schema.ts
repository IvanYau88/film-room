import { z } from "zod";

/**
 * Tracking result schema, version 1: the single source of truth.
 *
 * The tracker worker (`tracker/`, Python) writes these documents and validates them against JSON Schemas
 * exported from here (`npm run tracking:schema` writes `tracker/src/film_room_tracker/schema/`).
 * The app parses them with `parseTrackingDocument` and friends.
 *
 * - Times are seconds from the first frame of the source file. YouTube time is `t + youtube_offset_sec`.
 * - Boxes are `[x, y, w, h]`, top-left corner, normalized 0 to 1 against the frame size.
 * - Team labels are per track and always an estimate.
 * - `off_field` (optional) on a track says the tracker suspects it is someone off the field, and why. The track
 *   keeps all its boxes; the app hides it by default and the coach can restore it.
 * - `appearance` (optional) on each track is a short vector of how the player looks, described by
 *   `pipeline.appearance`; chunks then carry a thumbnail strip of each track that starts in them.
 * - `disc` (optional, experimental) lists flights of the disc as normalized centre points; each flight,
 *   and its thrower and receiver, is an estimate. A flight may also carry `thrower_candidates` (a ranked
 *   shortlist, the first being `thrower_track_id`) and the `release` the thrower was judged from.
 *
 * - `jersey` (optional) on a track counts the jersey numbers read on its back; the app suggests the roster
 *   player wearing the number and never names on its own.
 * - `outline` (optional) on a detected box is the person's shape, relative to the box (`pipeline.outlines`).
 * - `cam` (optional) on each frame is how the camera moved since the previous processed frame; with
 *   `pipeline.camera_motion` every processed frame is listed, so the motions chain (`field.ts`).
 *
 * Adding an optional field keeps version 1 (the app ignores fields it does not know). Renaming,
 * removing or changing the meaning of a field bumps the version, and the app refuses versions it
 * does not know with a clear error.
 */

export const TRACKING_SCHEMA = "film-room.tracking";
export const TRACKING_CHUNK_SCHEMA = "film-room.tracking.chunk";
export const TRACKING_SCHEMA_VERSION = 1;

const unit = z.number().min(0).max(1);
const seconds = z.number().min(0);
const positiveInt = z.int().min(1);
const nonNegativeInt = z.int().min(0);

export const boxSchema = z.tuple([unit, unit, unit, unit]).describe("[x, y, w, h], top-left, normalized 0 to 1");

export const detectionSchema = z.object({
  track_id: positiveInt,
  box: boxSchema,
  conf: unit.nullable().describe("Detector confidence; null for an interpolated box"),
  interp: z.literal(true).optional().describe("Present when the box was filled in across a short gap"),
  outline: z
    .string()
    .regex(/^[A-Za-z0-9+/]+={0,2}$/)
    .max(512)
    .optional()
    .describe(
      "The person's outline (`pipeline.outlines`): base64 of x, y byte pairs, 0 to 255 across the box's width and height, clockwise from the top of the head",
    ),
});

export const frameSchema = z.object({
  i: nonNegativeInt.describe("Source frame index"),
  t: seconds.describe("Seconds from the first frame of the source file"),
  dets: z.array(detectionSchema),
  cam: z
    .tuple([z.number(), z.number(), z.number(), z.number(), z.number(), z.number(), z.number(), z.number()])
    .nullable()
    .optional()
    .describe(
      "Camera motion since the previous processed frame: the homography [h11, h12, h13, h21, h22, h23, h31, h32] (h33 = 1) taking a point of that frame to this one, on normalized coordinates; null at the start of a shot or when it could not be measured. Present on every processed frame when pipeline.camera_motion is",
    ),
});

export const teamEstimateSchema = z.object({
  label: z.enum(["A", "B", "unknown"]).describe("A is the lighter shirt group, B the darker"),
  color_rgb: z.tuple([z.int().min(0).max(255), z.int().min(0).max(255), z.int().min(0).max(255)]),
  confidence: unit,
  estimate: z.literal(true),
});

/** The appearance methods the app knows how to compare (`pipeline.appearance`); other methods are ignored. */
export const APPEARANCE_METHOD = "region-lab-lda";
export const APPEARANCE_VERSION = 1;
/** Looks learned from the coach's names (`tracker reid`): unit vectors, compared by Euclidean distance too. */
export const REID_METHOD = "reid-cnn";
export const REID_VERSION = 1;
/** The same looks from CLIP ViT-B/16 fine-tuned on the names (`tracker reid-train --backbone clip`). */
export const REID_CLIP_METHOD = "reid-clip";
export const REID_CLIP_VERSION = 1;
/** Longest appearance vector accepted. */
const MAX_APPEARANCE_DIMS = 64;
/** Largest thumbnail strip accepted, in base64 characters (about 48 KB of JPEG). */
export const MAX_THUMB_BASE64 = 65_536;

const appearanceVector = z.array(z.number()).min(1).max(MAX_APPEARANCE_DIMS);

/** A normal over log Euclidean distance between two unit looks. */
const logDistanceNormal = z.object({ mean: z.number().min(-10).max(10), sd: z.number().positive().max(10) });

/** How far apart looks of the same player and of two players on screen together lie, for one trained model. */
export const appearanceLinksSchema = z.object({
  look_same: logDistanceNormal.describe("A named track's first half against its second half"),
  look_diff: logDistanceNormal.describe("Two named tracks of different players on screen together"),
  end_look_max_distance: z.number().positive().max(100).describe("Where the two normals cross: a track end looking further than this from the track is someone else"),
  same_pairs: positiveInt,
  diff_pairs: positiveInt,
});
export type AppearanceLinks = z.infer<typeof appearanceLinksSchema>;

export const trackAppearanceSchema = z.object({
  vector: appearanceVector.describe("How the player looks, as pipeline.appearance describes"),
  samples: positiveInt.describe("Boxes the vector was read from"),
  first: appearanceVector.optional().describe("How the track looks over its first few seconds, when there were enough boxes"),
  last: appearanceVector
    .optional()
    .describe("How it looks over its last few seconds: after an identity swap inside the track, someone else"),
});

/** Why the tracker suspects a track is someone off the field (`pipeline.field_filter`). */
export const OFF_FIELD_REASONS = ["ground", "line", "stray", "crowd"] as const;
export type OffFieldReason = (typeof OFF_FIELD_REASONS)[number];

export const offFieldSchema = z.object({
  reason: z
    .enum(OFF_FIELD_REASONS)
    .describe(
      "ground: stands on much darker ground than the other people; line: beyond a painted sideline; stray: tiny and far from every other person; crowd: small or sitting, or far from the crowd and not tall",
    ),
  outside_share: unit.optional().describe("ground and line only: share of the frames it was judged in that it spent off the field"),
});

/** Longest list of distinct numbers read on one track. */
const MAX_JERSEY_READS = 20;

export const trackJerseySchema = z.object({
  votes: z
    .record(z.string().regex(/^\d{1,2}$/), positiveInt)
    .refine((v) => Object.keys(v).length <= MAX_JERSEY_READS, `At most ${MAX_JERSEY_READS} numbers`)
    .describe('Jersey number (one or two digits, "00" as written) -> how many sampled boxes read it'),
});

export const trackSchema = z.object({
  track_id: positiveInt.describe("Unique within this run only"),
  first_t: seconds,
  last_t: seconds,
  frames: positiveInt.describe("Frames with a box for this track, interpolated ones included"),
  mean_conf: unit.describe("Mean detector confidence over detected (not interpolated) boxes"),
  team: teamEstimateSchema.nullable(),
  appearance: trackAppearanceSchema
    .nullable()
    .optional()
    .describe("Present when pipeline.appearance is; null when the track had too few boxes to read it from"),
  off_field: offFieldSchema
    .optional()
    .describe(
      "Present when the tracker suspects this is someone off the field (bench, bags, another field). A suggestion: the app hides the track like a coach's Not a player mark, and the coach can restore it",
    ),
  jersey: trackJerseySchema
    .optional()
    .describe("Present when the tracker's number reader read a number on this track's back. Evidence only: the app suggests the roster player wearing it and the coach names"),
});

export const jobSchema = z.object({
  id: z.string().min(1),
  backend: z.enum(["local", "remote"]),
  device: z.string().min(1).describe('The device actually used, e.g. "rocm:0 AMD Radeon RX 7800 XT" or "cpu"'),
  worker_version: z.string().min(1),
  wall_sec: seconds,
  cost_usd: z.number().min(0),
});

export const videoSchema = z.object({
  source_name: z.string().min(1).describe("File name only; the full path stays on the worker"),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  film_id: z.uuid().nullable(),
  youtube_id: z.string().nullable(),
  width: positiveInt,
  height: positiveInt,
  fps: z.number().positive(),
  time_base: z.string().min(1),
  frame_count: nonNegativeInt,
  duration_sec: seconds,
});

export const syncSchema = z.object({
  youtube_offset_sec: z
    .number()
    .describe("youtube_t = t + youtube_offset_sec. Initial value; the app's per-film setting is authoritative"),
});

export const pipelineSchema = z.object({
  footage_profile: z.object({
    name: z.string().min(1),
    expected_player_px: z.tuple([z.number().positive(), z.number().positive()]),
    reference_height_px: positiveInt,
    expected_players_on_field: positiveInt,
  }),
  detector: z.object({
    name: z.string().min(1),
    variant: z.string().min(1),
    package: z.string().min(1),
    package_version: z.string().min(1),
    weights_sha256: z.string().regex(/^[0-9a-f]{64}$/).nullable(),
    license: z.string().min(1),
    classes: z.array(z.string()).min(1),
    conf_threshold: unit,
    input_px: positiveInt,
    precision: z.enum(["fp16", "fp32"]),
    runtime: z.string().min(1),
  }),
  tiling: z.object({
    tile_px: positiveInt,
    overlap: z.number().min(0).lt(1),
    scale: z.number().positive().describe("Resize factor applied to frames before tiling"),
    tiles_per_frame: positiveInt,
    merge: z.literal("whole-first-nms"),
    merge_iou: unit,
    roi: z
      .array(z.tuple([unit, unit]))
      .min(3)
      .nullable()
      .describe("Optional polygon (normalized); boxes whose feet fall outside are dropped"),
  }),
  filters: z.object({
    min_box_h_px: z.number().min(0),
    max_box_h_px: z.number().positive(),
    min_aspect: z.number().positive(),
    max_aspect: z.number().positive(),
  }),
  tracker: z.object({
    name: z.enum(["botsort", "bytetrack"]),
    package: z.string().min(1),
    package_version: z.string().min(1),
    params: z.record(z.string(), z.unknown()),
  }),
  postprocess: z.object({
    stitch_max_gap_sec: seconds,
    stitch_max_dist_box_h: z.number().min(0),
    // Joining a track that starts on top of one ending (one player boxed twice); absent in older results.
    stitch_max_overlap_sec: seconds.optional(),
    interpolate_max_gap_sec: seconds,
    min_track_sec: seconds,
  }),
  team_clustering: z
    .object({ method: z.string().min(1), k: positiveInt, version: positiveInt, min_samples: positiveInt })
    .nullable(),
  field_filter: z
    .object({
      method: z.literal("ground-luma"),
      version: positiveInt,
      min_ground_ratio: unit.describe("A person is on the field when the ground at their feet is this bright relative to the median person's"),
      max_outside_share: unit.describe("A track is tagged when it is off the field in at least this share of its judged frames"),
      min_reference_tracks: positiveInt,
      min_judged_obs: positiveInt,
      ground: z.boolean().optional().describe("Whether the ground rule ran (a daylight profile turns it off); absent before version 3, when it always did"),
      line: z.boolean().optional().describe("Whether the line rule ran (people beyond a painted sideline); absent before version 5, when there was none"),
      stray: z
        .object({
          max_sec: z.number().min(0).describe("Only tracks that lasted at most this long can be strays; 0 means no limit"),
          max_height_ratio: unit.describe("A stray's boxes are at most this tall relative to the other people's in the same frames (median)"),
          min_gap_heights: z.number().min(0).describe("A stray stays at least this far from every other person, in player heights (median)"),
        })
        .optional()
        .describe("Settings of the stray rule, which tags tiny tracks far from the players; absent when it was off"),
      crowd: z
        .object({
          max_height_ratio: unit.describe("Tagged when the track's median height over the crowd's is at most this (small, or sitting)"),
          far_heights: z.number().min(0).describe("Tagged when its median distance from the crowd's core is at least this many player heights..."),
          far_max_height_ratio: z.number().min(0).describe("...and its height ratio is at most this"),
          core_heights: z
            .number()
            .min(0)
            .optional()
            .describe("A small track whose median distance from the core is under this many player heights is not tagged (a half-hidden player in a stack); absent before field filter version 4"),
        })
        .optional()
        .describe("Settings of the crowd rule, which tags small, sitting or far-off people; absent when it was off"),
      tagged: z
        .object({ ground: nonNegativeInt, line: nonNegativeInt.optional(), stray: nonNegativeInt, crowd: nonNegativeInt })
        .optional()
        .describe("How many tracks of this result carry each off_field reason"),
      excluded: z
        .array(
          z.object({
            first_t: seconds,
            last_t: seconds,
            obs: positiveInt,
            outside_share: unit,
            reason: z
              .enum(["ground", "stray"])
              .optional()
              .describe("ground: off the lit field for most of its life; stray: short-lived, tiny and far from the players (outside_share is 0). Absent in version 1"),
          }),
        )
        .describe("Tracks left out of results made before version 3, which have no track_id in them; always empty since, as suspects stay in `tracks` with `off_field`"),
    })
    .optional()
    .describe("Present when the tracker looked for people off the field (bench, bags, a road far off, another field)"),
  appearance: z
    .object({
      method: z
        .string()
        .min(1)
        .describe(`"${APPEARANCE_METHOD}": clothing colour by band and relative height, projected to a short vector`),
      version: positiveInt,
      dims: positiveInt.max(MAX_APPEARANCE_DIMS),
      min_box_h_px: z.number().min(0),
      sample_every_sec: z.number().positive(),
      min_samples: positiveInt,
      wall_sec: seconds.optional().describe("Time the run spent reading appearance"),
      model: z
        .string()
        .max(64)
        .optional()
        .describe(`"${REID_METHOD}" or "${REID_CLIP_METHOD}": a short id of the trained model file`),
      links: appearanceLinksSchema
        .optional()
        .describe(
          "The model's own link numbers, fitted on a film it never trained on (`tracker reid-train --holdout`): used in place of the method's defaults, since every retrain spreads distances differently",
        ),
    })
    .optional()
    .describe(
      "Present when tracks carry an appearance vector and chunks carry thumbnails; vectors compare by Euclidean distance",
    ),
  camera_motion: z
    .object({
      method: z.literal("sparse-flow-homography"),
      version: positiveInt,
      max_side_px: positiveInt.describe("Frames are shrunk to this longest side before the motion is measured"),
    })
    .optional()
    .describe("Present when every processed frame is listed (boxes or not) and carries `cam`, for carrying a field mapping through a moving shot"),
  outlines: z
    .object({
      model: z.string().min(1),
      package_version: z.string().optional(),
      license: z.string().optional(),
      points: positiveInt.describe("Points in every outline"),
      format: z.literal("box-relative-u8-b64"),
      threshold: unit.optional(),
      wall_sec: seconds,
    })
    .optional()
    .describe("Present when detected boxes carry an `outline`"),
  process_fps: z.number().positive().describe("Rate actually processed; frame_stride 2 on 29.97 fps is 14.985"),
  frame_stride: positiveInt,
  window: z
    .object({ start_sec: seconds, end_sec: seconds.nullable() })
    .describe("Part of the source that was processed; end_sec null means to the end"),
});

export const statsSchema = z.object({
  frames_processed: nonNegativeInt,
  detections: nonNegativeInt.describe("Boxes after tiling merge and filters, before tracking"),
  raw_tracks: nonNegativeInt,
  stitched_joins: nonNegativeInt,
  crossing_splits: nonNegativeInt.optional().describe("Crossings where two tracks looked swapped and both were cut"),
  dropped_short_tracks: nonNegativeInt,
  interpolated_boxes: nonNegativeInt,
});

export const discPointSchema = z.object({
  t: seconds,
  xy: z.tuple([unit, unit]).describe("Disc centre [x, y], normalized 0 to 1"),
  interp: z.literal(true).optional().describe("Present when the point was filled in across a short gap"),
});

export const discThrowerCandidateSchema = z.object({
  track_id: positiveInt,
  p: unit.describe("Share of the likelihood among the candidates and a phantom 'nobody' (a rough confidence, not calibrated)"),
});

export const discReleaseSchema = z.object({
  t: seconds,
  xy: z.tuple([unit, unit]).describe("Disc centre [x, y] at the release, normalized 0 to 1"),
});

export const discFlightSchema = z.object({
  flight_id: positiveInt.describe("Unique within this run only"),
  first_t: seconds,
  last_t: seconds,
  points: z.array(discPointSchema).min(2),
  speed: z.number().min(0).describe("Mean speed in frame heights per second"),
  thrower_track_id: positiveInt
    .nullable()
    .describe("Best guess at who threw it: the first of thrower_candidates when present, else the track closest to where the flight starts, if one is close"),
  receiver_track_id: positiveInt.nullable().describe("Track closest to where the flight ends, if one is close"),
  thrower_candidates: z
    .array(discThrowerCandidateSchema)
    .max(3)
    .optional()
    .describe("Tracks that may have thrown it, most likely first; the first is thrower_track_id"),
  release: discReleaseSchema
    .optional()
    .describe("Where and when the disc left the hand, followed back through the pixels before the first point"),
  estimate: z.literal(true),
});

export const discSchema = z
  .object({
    method: z.literal("motion"),
    version: positiveInt,
    params: z.record(z.string(), z.unknown()),
    candidates: nonNegativeInt.describe("Disc-like blobs found before they were linked into flights"),
    flights: z.array(discFlightSchema),
  })
  .describe("Experimental: the disc in flight, found from motion. Present only when the job enabled it");

const headerShape = {
  schema: z.literal(TRACKING_SCHEMA),
  schema_version: z.literal(TRACKING_SCHEMA_VERSION),
  generated_at: z.iso.datetime({ offset: true }),
  job: jobSchema,
  video: videoSchema,
  sync: syncSchema,
  pipeline: pipelineSchema,
  stats: statsSchema,
  scene_cuts: z
    .array(seconds)
    .optional()
    .describe("Times where a new shot starts (the file joins several flights); track IDs never continue across one"),
  tracks: z.array(trackSchema),
  disc: discSchema.optional(),
  swap_checks: z
    .array(
      z.object({
        a: positiveInt,
        b: positiveInt,
        start_t: seconds,
        end_t: seconds,
        ratio: z.number().min(0).describe("How much better the swapped pairing fits: under 1 looks swapped"),
      }),
    )
    .optional()
    .describe(
      "Crossings where the two tracks look swapped afterwards, by looks learned from names (`tracker reid`): for the coach to check",
    ),
};

/** The whole result in one document (`result.json.gz`). */
export const trackingDocumentSchema = z.object({ ...headerShape, frames: z.array(frameSchema) });

export const chunkRefSchema = z.object({
  index: nonNegativeInt,
  start_t: seconds,
  end_t: seconds,
  frames: nonNegativeInt,
  dets: nonNegativeInt,
});

/** Everything but the frames (`header.json`), plus the list of frame chunks, for bounded-memory ingest. */
export const trackingHeaderSchema = z.object({
  ...headerShape,
  chunks: z.object({ window_sec: z.number().positive(), items: z.array(chunkRefSchema) }),
});

export const thumbSchema = z.object({
  track_id: positiveInt,
  jpeg: z.base64().max(MAX_THUMB_BASE64).describe("A strip of up to three pictures of the track, JPEG, base64"),
});

/** A window of frames (`chunks/NNNN.json.gz`): frames with start_t <= t < end_t. */
export const trackingChunkSchema = z.object({
  schema: z.literal(TRACKING_CHUNK_SCHEMA),
  schema_version: z.literal(TRACKING_SCHEMA_VERSION),
  job_id: z.string().min(1),
  index: nonNegativeInt,
  start_t: seconds,
  end_t: seconds,
  frames: z.array(frameSchema),
  thumbs: z.array(thumbSchema).optional().describe("Thumbnails of the tracks that start in this chunk (pipeline.appearance)"),
});

export type TrackingBox = z.infer<typeof boxSchema>;
export type TrackingDetection = z.infer<typeof detectionSchema>;
type WorkerFrame = z.infer<typeof frameSchema>;
type WorkerDet = WorkerFrame["dets"][number];
/** A frame as the app reads it: `i`, `conf` and `outline` are only on one read from the worker's own JSON (`packed-frames.ts`). */
export type TrackingFrame = Omit<WorkerFrame, "i" | "dets"> & { i?: number; dets: (Omit<WorkerDet, "conf"> & { conf?: WorkerDet["conf"] })[] };
export type TrackingTrack = z.infer<typeof trackSchema>;
export type TrackingDocument = z.infer<typeof trackingDocumentSchema>;
export type TrackingHeader = z.infer<typeof trackingHeaderSchema>;
export type TrackingChunk = z.infer<typeof trackingChunkSchema>;
export type TrackingDisc = z.infer<typeof discSchema>;
export type TrackingDiscFlight = z.infer<typeof discFlightSchema>;
export type TrackingThumb = z.infer<typeof thumbSchema>;

export class TrackingSchemaError extends Error {
  constructor(
    message: string,
    readonly issues: string[] = [],
  ) {
    super(issues.length ? `${message}: ${issues.slice(0, 5).join("; ")}` : message);
    this.name = "TrackingSchemaError";
  }
}

/** Box edges may overshoot 1 by rounding to 4 decimals. */
const EDGE_TOLERANCE = 1e-3;

function checkVersion(input: unknown, expectedSchema: string): void {
  if (typeof input !== "object" || input === null) throw new TrackingSchemaError("Tracking data is not a JSON object");
  const { schema, schema_version: version } = input as Record<string, unknown>;
  if (schema !== expectedSchema) {
    throw new TrackingSchemaError(`Not a tracking file: expected schema "${expectedSchema}", got ${JSON.stringify(schema)}`);
  }
  if (version !== TRACKING_SCHEMA_VERSION) {
    const newer = typeof version === "number" && version > TRACKING_SCHEMA_VERSION;
    throw new TrackingSchemaError(
      newer
        ? `Tracking schema version ${version} is newer than this app supports (${TRACKING_SCHEMA_VERSION}); update the app`
        : `Unsupported tracking schema version ${JSON.stringify(version)} (this app reads version ${TRACKING_SCHEMA_VERSION})`,
    );
  }
}

function formatIssues(error: z.ZodError): string[] {
  return error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`);
}

/** Frame-level invariants zod cannot express: order, known track IDs, boxes inside the frame. */
function frameIssues(frames: WorkerFrame[], trackIds: Set<number> | null): string[] {
  const issues: string[] = [];
  let prev: WorkerFrame | undefined;
  for (const [n, frame] of frames.entries()) {
    if (prev && !(frame.t > prev.t && frame.i > prev.i)) {
      issues.push(`frames.${n}: frames must be in strictly increasing order of i and t`);
    }
    const seen = new Set<number>();
    for (const [d, det] of frame.dets.entries()) {
      if (trackIds && !trackIds.has(det.track_id)) issues.push(`frames.${n}.dets.${d}: unknown track_id ${det.track_id}`);
      if (seen.has(det.track_id)) issues.push(`frames.${n}.dets.${d}: track_id ${det.track_id} appears twice in one frame`);
      seen.add(det.track_id);
      const [x, y, w, h] = det.box;
      if (x + w > 1 + EDGE_TOLERANCE || y + h > 1 + EDGE_TOLERANCE) {
        issues.push(`frames.${n}.dets.${d}: box extends past the frame`);
      }
    }
    prev = frame;
  }
  return issues;
}

function trackIssues(tracks: TrackingTrack[], dims: number | null): string[] {
  const issues: string[] = [];
  const ids = new Set<number>();
  for (const [n, track] of tracks.entries()) {
    if (ids.has(track.track_id)) issues.push(`tracks.${n}: duplicate track_id ${track.track_id}`);
    ids.add(track.track_id);
    if (track.last_t < track.first_t) issues.push(`tracks.${n}: last_t is before first_t`);
    const look = track.appearance;
    const lengths = look ? [look.vector, look.first, look.last].filter((v) => v !== undefined).map((v) => v.length) : [];
    if (look && (dims === null || lengths.some((n) => n !== dims))) {
      issues.push(`tracks.${n}: appearance needs pipeline.appearance and ${dims ?? "its"} numbers`);
    }
  }
  return issues;
}

/** Disc flights: unique IDs, points in time order spanning first_t to last_t, owners that are known tracks. */
function discIssues(disc: TrackingDisc | undefined, trackIds: Set<number>): string[] {
  if (!disc) return [];
  const issues: string[] = [];
  const ids = new Set<number>();
  for (const [n, flight] of disc.flights.entries()) {
    const at = `disc.flights.${n}`;
    if (ids.has(flight.flight_id)) issues.push(`${at}: duplicate flight_id ${flight.flight_id}`);
    ids.add(flight.flight_id);
    for (let p = 1; p < flight.points.length; p++) {
      if (!(flight.points[p]!.t > flight.points[p - 1]!.t)) {
        issues.push(`${at}.points.${p}: points must be in strictly increasing order of t`);
        break;
      }
    }
    if (flight.points[0]!.t !== flight.first_t || flight.points.at(-1)!.t !== flight.last_t) {
      issues.push(`${at}: first_t and last_t must be the times of the first and last points`);
    }
    for (const key of ["thrower_track_id", "receiver_track_id"] as const) {
      const id = flight[key];
      if (id !== null && !trackIds.has(id)) issues.push(`${at}: unknown ${key} ${id}`);
    }
    const candidates = flight.thrower_candidates ?? [];
    for (const [c, cand] of candidates.entries()) {
      if (!trackIds.has(cand.track_id)) issues.push(`${at}.thrower_candidates.${c}: unknown track_id ${cand.track_id}`);
      if (candidates.findIndex((o) => o.track_id === cand.track_id) !== c) {
        issues.push(`${at}.thrower_candidates.${c}: duplicate track_id ${cand.track_id}`);
      }
      if (c > 0 && cand.p > candidates[c - 1]!.p) issues.push(`${at}.thrower_candidates.${c}: candidates must be in order of falling p`);
    }
    if (candidates.length > 0 && flight.thrower_track_id !== candidates[0]!.track_id) {
      issues.push(`${at}: thrower_track_id must be the first of thrower_candidates`);
    }
  }
  return issues;
}

function parseWith<T>(schema: z.ZodType<T>, input: unknown, what: string): T {
  const result = schema.safeParse(input);
  if (!result.success) throw new TrackingSchemaError(`Invalid tracking ${what}`, formatIssues(result.error));
  return result.data;
}

/** Parse and check a whole tracking document. Throws TrackingSchemaError with readable issues. */
export function parseTrackingDocument(input: unknown): TrackingDocument {
  checkVersion(input, TRACKING_SCHEMA);
  const doc = parseWith(trackingDocumentSchema, input, "document");
  const trackIds = new Set(doc.tracks.map((t) => t.track_id));
  const issues = [
    ...trackIssues(doc.tracks, doc.pipeline.appearance?.dims ?? null),
    ...frameIssues(doc.frames, trackIds),
    ...discIssues(doc.disc, trackIds),
  ];
  if (issues.length) throw new TrackingSchemaError("Invalid tracking document", issues);
  return doc;
}

export function parseTrackingHeader(input: unknown): TrackingHeader {
  checkVersion(input, TRACKING_SCHEMA);
  const header = parseWith(trackingHeaderSchema, input, "header");
  const issues = [
    ...trackIssues(header.tracks, header.pipeline.appearance?.dims ?? null),
    ...discIssues(header.disc, new Set(header.tracks.map((t) => t.track_id))),
  ];
  for (const [n, chunk] of header.chunks.items.entries()) {
    if (chunk.index !== n) issues.push(`chunks.items.${n}: chunk indexes must be 0, 1, 2, ...`);
    if (chunk.end_t <= chunk.start_t) issues.push(`chunks.items.${n}: end_t must be after start_t`);
    if (n > 0 && chunk.start_t < header.chunks.items[n - 1]!.end_t) issues.push(`chunks.items.${n}: start_t must not be before the previous chunk's end_t`);
  }
  if (issues.length) throw new TrackingSchemaError("Invalid tracking header", issues);
  return header;
}

/** Parse one chunk; pass the header to also check its track IDs and window. */
export function parseTrackingChunk(input: unknown, header?: TrackingHeader): TrackingChunk {
  checkVersion(input, TRACKING_CHUNK_SCHEMA);
  const chunk = parseWith(trackingChunkSchema, input, "chunk");
  const trackIds = header ? new Set(header.tracks.map((t) => t.track_id)) : null;
  const issues = frameIssues(chunk.frames, trackIds);
  const thumbIds = new Set<number>();
  for (const [n, thumb] of (chunk.thumbs ?? []).entries()) {
    if (trackIds && !trackIds.has(thumb.track_id)) issues.push(`thumbs.${n}: unknown track_id ${thumb.track_id}`);
    if (thumbIds.has(thumb.track_id)) issues.push(`thumbs.${n}: track_id ${thumb.track_id} has two thumbnails`);
    thumbIds.add(thumb.track_id);
  }
  for (const [n, frame] of chunk.frames.entries()) {
    if (frame.t < chunk.start_t || frame.t >= chunk.end_t) issues.push(`frames.${n}: t is outside the chunk window`);
  }
  if (header) {
    if (chunk.job_id !== header.job.id) issues.push(`job_id ${chunk.job_id} does not match the header (${header.job.id})`);
    if (!header.chunks.items[chunk.index]) issues.push(`chunk ${chunk.index} is not listed in the header`);
  }
  if (issues.length) throw new TrackingSchemaError("Invalid tracking chunk", issues);
  return chunk;
}

/** YouTube playback time for a file time, and back. */
export function toYoutubeTime(fileSec: number, offsetSec: number): number {
  return fileSec + offsetSec;
}

export function toFileTime(youtubeSec: number, offsetSec: number): number {
  return youtubeSec - offsetSec;
}

/** JSON Schemas for the worker, generated from the zod schemas above (draft-07, strict objects). */
export function trackingJsonSchemas(): Record<"document" | "header" | "chunk", Record<string, unknown>> {
  const options = { target: "draft-7", io: "output" } as const;
  return {
    document: z.toJSONSchema(trackingDocumentSchema, options),
    header: z.toJSONSchema(trackingHeaderSchema, options),
    chunk: z.toJSONSchema(trackingChunkSchema, options),
  };
}
