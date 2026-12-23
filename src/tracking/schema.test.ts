import { readdirSync, readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { trackingJsonSchemaFiles } from "./json-schema";
import {
  TRACKING_SCHEMA_VERSION,
  TrackingSchemaError,
  parseTrackingChunk,
  parseTrackingDocument,
  parseTrackingHeader,
  toFileTime,
  toYoutubeTime,
  type TrackingDocument,
} from "./schema";

// Fixtures shared with the Python worker's tests (tracker/tests/test_output.py).
const FIXTURES = new URL("../../tracker/tests/fixtures/schema/", import.meta.url);
const SCHEMA_DIR = new URL("../../tracker/src/film_room_tracker/schema/", import.meta.url);

function fixtureNames(folder: string): string[] {
  return readdirSync(new URL(`${folder}/`, FIXTURES)).filter((name) => name.endsWith(".json"));
}

function loadFixture(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(new URL(path, FIXTURES), "utf8"));
}

function minimal(): TrackingDocument {
  return loadFixture("valid/minimal-document.json") as unknown as TrackingDocument;
}

/** Split a whole document into the header and chunk files the worker writes. */
function split(doc: TrackingDocument, windowSec = 10) {
  const { frames, ...rest } = doc;
  const chunk = {
    schema: "film-room.tracking.chunk",
    schema_version: 1,
    job_id: doc.job.id,
    index: 0,
    start_t: 10,
    end_t: 10 + windowSec,
    frames,
  };
  const header = {
    ...rest,
    chunks: {
      window_sec: windowSec,
      items: [{ index: 0, start_t: 10, end_t: 20, frames: frames.length, dets: frames.flatMap((f) => f.dets).length }],
    },
  };
  return { header, chunk };
}

describe("tracking schema fixtures", () => {
  it.each(fixtureNames("valid"))("accepts valid/%s", (name) => {
    expect(() => parseTrackingDocument(loadFixture(`valid/${name}`))).not.toThrow();
  });

  it("still reads a film tracked by the retired CPU helper", () => {
    const doc = minimal();
    doc.pipeline.detector = {
      ...doc.pipeline.detector,
      name: "yolox",
      variant: "tiny",
      package: "opencv-python",
      precision: "fp32",
      runtime: "opencv-dnn",
    };
    expect(parseTrackingDocument(doc).pipeline.detector.name).toBe("yolox");
  });

  it.each([...fixtureNames("invalid-shape"), ...fixtureNames("invalid-semantics")].map((n) => [n]))(
    "rejects %s",
    (name) => {
      const folder = fixtureNames("invalid-shape").includes(name) ? "invalid-shape" : "invalid-semantics";
      expect(() => parseTrackingDocument(loadFixture(`${folder}/${name}`))).toThrow(TrackingSchemaError);
    },
  );

  it("has fixtures to check", () => {
    expect(fixtureNames("valid").length).toBeGreaterThan(0);
    expect(fixtureNames("invalid-shape").length).toBeGreaterThan(0);
    expect(fixtureNames("invalid-semantics").length).toBeGreaterThan(0);
  });
});

describe("parseTrackingDocument", () => {
  it("returns typed data with team estimates and interpolated boxes", () => {
    const doc = parseTrackingDocument(minimal());
    expect(doc.tracks[0]?.team).toEqual({ label: "A", color_rgb: [232, 222, 196], confidence: 0.82, estimate: true });
    expect(doc.frames[1]?.dets[0]).toMatchObject({ conf: null, interp: true });
  });

  it("ignores fields it does not know, so adding optional fields keeps version 1", () => {
    const doc = { ...minimal(), extra_top: 1, video: { ...minimal().video, codec: "h264" } };
    const parsed = parseTrackingDocument(doc);
    expect(parsed).not.toHaveProperty("extra_top");
    expect(parsed.video).not.toHaveProperty("codec");
  });

  it("explains a newer schema version", () => {
    expect(() => parseTrackingDocument({ ...minimal(), schema_version: 2 })).toThrow(
      /version 2 is newer than this app supports \(1\)/,
    );
    expect(TRACKING_SCHEMA_VERSION).toBe(1);
  });

  it("refuses something that is not a tracking file", () => {
    expect(() => parseTrackingDocument({ hello: "world" })).toThrow(/Not a tracking file/);
    expect(() => parseTrackingDocument(null)).toThrow(/not a JSON object/);
  });

  it("lists readable issues", () => {
    const doc = minimal();
    doc.frames[0]!.dets[0]!.box = [1.5, 0, 0.1, 0.1];
    try {
      parseTrackingDocument(doc);
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(TrackingSchemaError);
      expect((error as TrackingSchemaError).issues[0]).toMatch(/^frames\.0\.dets\.0\.box\.0: /);
    }
  });
});

describe("header and chunks", () => {
  it("parses the split form the worker writes", () => {
    const { header, chunk } = split(minimal());
    const parsedHeader = parseTrackingHeader(header);
    expect(parsedHeader.chunks.items).toHaveLength(1);
    expect(parseTrackingChunk(chunk, parsedHeader).frames).toHaveLength(3);
  });

  it("checks a chunk against its header", () => {
    const { header, chunk } = split(minimal());
    const parsedHeader = parseTrackingHeader(header);
    expect(() => parseTrackingChunk({ ...chunk, job_id: "trk_other" }, parsedHeader)).toThrow(/does not match/);
    expect(() => parseTrackingChunk({ ...chunk, index: 5 }, parsedHeader)).toThrow(/not listed/);
    expect(() => parseTrackingChunk({ ...chunk, start_t: 12.1 }, parsedHeader)).toThrow(/outside the chunk window/);
    const unknownTrack = structuredClone(chunk);
    unknownTrack.frames[0]!.dets[0]!.track_id = 99;
    expect(() => parseTrackingChunk(unknownTrack, parsedHeader)).toThrow(/unknown track_id 99/);
  });

  it("requires sequential chunk indexes", () => {
    const { header } = split(minimal());
    header.chunks.items[0]!.index = 3;
    expect(() => parseTrackingHeader(header)).toThrow(/chunk indexes/);
  });
});

describe("appearance", () => {
  const PIPELINE = { method: "region-lab-lda", version: 1, dims: 3, min_box_h_px: 14, sample_every_sec: 0.5, min_samples: 3 };
  const withLooks = () => {
    const { header, chunk } = split(minimal());
    (header.pipeline as Record<string, unknown>).appearance = PIPELINE;
    header.tracks = header.tracks.map((t, i) => ({ ...t, appearance: i === 0 ? { vector: [0.1, -2, 3.5], samples: 12 } : null }));
    const jpeg = Buffer.from("not really a jpeg").toString("base64");
    return { header, chunk: { ...chunk, thumbs: [{ track_id: header.tracks[0]!.track_id, jpeg }] } };
  };

  it("is optional: a vector per track and a thumbnail per track in the chunk where it starts", () => {
    const { header, chunk } = withLooks();
    const parsed = parseTrackingHeader(header);
    expect(parsed.pipeline.appearance?.dims).toBe(3);
    expect(parsed.tracks[0]!.appearance).toEqual({ vector: [0.1, -2, 3.5], samples: 12 });
    expect(parsed.tracks[1]!.appearance).toBeNull();
    expect(parseTrackingChunk(chunk, parsed).thumbs).toHaveLength(1);
  });

  it("needs vectors as long as pipeline.appearance says, and pipeline.appearance itself", () => {
    const { header } = withLooks();
    header.tracks[0]!.appearance = { vector: [1, 2], samples: 3 };
    expect(() => parseTrackingHeader(header)).toThrow(/appearance needs pipeline.appearance and 3 numbers/);
    header.tracks[0]!.appearance = { vector: [1, 2, 3], samples: 3, first: [1, 2, 3], last: [1, 2] };
    expect(() => parseTrackingHeader(header)).toThrow(/appearance needs pipeline.appearance and 3 numbers/);
    header.tracks[0]!.appearance = { vector: [1, 2, 3], samples: 3, first: [1, 2, 3], last: [3, 2, 1] };
    expect(parseTrackingHeader(header).tracks[0]!.appearance?.last).toEqual([3, 2, 1]);
    const bare = withLooks().header;
    delete (bare.pipeline as Record<string, unknown>).appearance;
    expect(() => parseTrackingHeader(bare)).toThrow(/appearance needs pipeline.appearance/);
  });

  it("refuses a thumbnail of an unknown track, two of one track, or one that is not base64", () => {
    const { header, chunk } = withLooks();
    const parsed = parseTrackingHeader(header);
    const thumb = chunk.thumbs[0]!;
    expect(() => parseTrackingChunk({ ...chunk, thumbs: [{ ...thumb, track_id: 99 }] }, parsed)).toThrow(/unknown track_id 99/);
    expect(() => parseTrackingChunk({ ...chunk, thumbs: [thumb, thumb] }, parsed)).toThrow(/two thumbnails/);
    expect(() => parseTrackingChunk({ ...chunk, thumbs: [{ ...thumb, jpeg: "not base64!" }] }, parsed)).toThrow(TrackingSchemaError);
  });
});

describe("disc flights", () => {
  function withDisc(): TrackingDocument {
    return loadFixture("valid/with-disc.json") as unknown as TrackingDocument;
  }

  it("are optional and parsed with their owners and interpolated points", () => {
    expect(parseTrackingDocument(minimal()).disc).toBeUndefined();
    const flight = parseTrackingDocument(withDisc()).disc?.flights[0];
    expect(flight).toMatchObject({ thrower_track_id: 1, receiver_track_id: null, estimate: true });
    expect(flight?.points[1]).toMatchObject({ interp: true });
  });

  it("may carry a ranked list of thrower candidates and the release they were judged from", () => {
    const doc = loadFixture("valid/with-disc-candidates.json") as unknown as TrackingDocument;
    const flight = parseTrackingDocument(doc).disc?.flights[0];
    expect(flight).toMatchObject({
      thrower_track_id: 2,
      thrower_candidates: [
        { track_id: 2, p: 0.461 },
        { track_id: 1, p: 0.318 },
      ],
      release: { t: 11.879, xy: [0.3781, 0.5694] },
    });
    // Documents without the new fields (older workers) stay valid and have none.
    expect(parseTrackingDocument(withDisc()).disc?.flights[0]).not.toHaveProperty("thrower_candidates");
  });

  it("need candidates that are known tracks, best first, led by thrower_track_id", () => {
    const doc = () => loadFixture("valid/with-disc-candidates.json") as unknown as TrackingDocument;
    const duplicate = doc();
    duplicate.disc!.flights[0]!.thrower_candidates![1]!.track_id = 2;
    expect(() => parseTrackingDocument(duplicate)).toThrow(/duplicate track_id 2/);
    const unsorted = doc();
    unsorted.disc!.flights[0]!.thrower_candidates![1]!.p = 0.9;
    expect(() => parseTrackingDocument(unsorted)).toThrow(/falling p/);
    const odd = doc();
    odd.disc!.flights[0]!.thrower_track_id = null;
    expect(() => parseTrackingDocument(odd)).toThrow(/thrower_track_id must be the first of thrower_candidates/);
    const { header } = split(doc());
    expect(parseTrackingHeader(header).disc?.flights[0]?.thrower_candidates).toHaveLength(2);
    header.disc!.flights[0]!.thrower_candidates![1]!.track_id = 42;
    expect(() => parseTrackingHeader(header)).toThrow(/unknown track_id 42/);
  });

  it("need points in time order that span first_t to last_t", () => {
    const outOfOrder = withDisc();
    outOfOrder.disc!.flights[0]!.points.reverse();
    expect(() => parseTrackingDocument(outOfOrder)).toThrow(/strictly increasing order of t/);
    const wrongSpan = withDisc();
    wrongSpan.disc!.flights[0]!.last_t = 13;
    expect(() => parseTrackingDocument(wrongSpan)).toThrow(/first_t and last_t/);
  });

  it("are checked in the header too", () => {
    const { header } = split(withDisc());
    expect(parseTrackingHeader(header).disc?.flights).toHaveLength(1);
    header.disc!.flights[0]!.receiver_track_id = 42;
    expect(() => parseTrackingHeader(header)).toThrow(/unknown receiver_track_id 42/);
  });
});

describe("real worker output", () => {
  // Header and first chunk of the test-clip run on the RX 7800 XT, copied from the worker's job folder.
  const dir = new URL("real-run/", FIXTURES);

  it("parses the header and every included chunk", () => {
    const header = parseTrackingHeader(JSON.parse(readFileSync(new URL("header.json", dir), "utf8")));
    expect(header.job.device).toMatch(/^rocm:0 /);
    expect(header.video).toMatchObject({ width: 1920, height: 1080 });
    const chunk = parseTrackingChunk(JSON.parse(gunzipSync(readFileSync(new URL("0000.json.gz", dir))).toString()), header);
    expect(chunk.frames.length).toBeGreaterThan(100);
  });
});

describe("time sync", () => {
  it("maps file time to YouTube time with the per-film offset and back", () => {
    expect(toYoutubeTime(12, -4.25)).toBe(7.75);
    expect(toFileTime(7.75, -4.25)).toBe(12);
  });
});

describe("generated JSON Schemas", () => {
  it("match src/tracking/schema.ts (run `npm run tracking:schema` after changing it)", () => {
    for (const [name, contents] of Object.entries(trackingJsonSchemaFiles())) {
      // A Windows checkout may have CRLF line endings (core.autocrlf); only the content must match.
      const onDisk = readFileSync(new URL(name, SCHEMA_DIR), "utf8").replace(/\r\n/g, "\n");
      expect(onDisk, name).toBe(contents);
    }
  });
});
