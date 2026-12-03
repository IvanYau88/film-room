"""Scoring the disc finder against the disc clicked by hand (`tracker disc-label`, `tracker disc-score`).

Without this, disc settings were tuned by eye on a handful of throws. A label file holds, for frames of the
original video, where the disc is and what it is doing:

- `flight`: in the air and visible, at `xy` (source pixels, the disc's centre);
- `held`: in a hand or on the ground, visible, at `xy`;
- `hidden`: in the air but not visible in this frame (behind a player, too blurred to place);
- `none`: no disc to be seen, or not in play.

A throw is a run of `flight` and `hidden` frames with no gap longer than `THROW_GAP_SEC`. The finder is scored
on the frames labelled:

- recall: the share of `flight` frames where a reported flight is within the tolerance of the click;
- precision: the share of the frames where a flight is reported (inside the labelled stretch) that are right;
- throws found: throws with at least `THROW_MIN_HITS` hits (or half their visible frames, if fewer);
- false flights: reported flights that hit no labelled throw anywhere, per labelled minute.

Labels and results are on the same clock (the source file's frame times), so a label file made on one
file only scores results tracked from that file (its SHA-256 is recorded and checked).
"""

from __future__ import annotations

import bisect
import json
import math
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, Literal

LabelState = Literal["flight", "held", "hidden", "none"]
STATES: tuple[LabelState, ...] = ("flight", "held", "hidden", "none")

# A throw is broken by a gap this long between labelled flight frames (the disc caught and thrown again).
THROW_GAP_SEC = 0.5
# A throw counts as found with this many hits, or half its visible frames when it has fewer.
THROW_MIN_HITS = 3
# Tolerance for a hit, as a share of the frame height: 1.2% is 13 px at 1080p, about a disc and its blur.
DEFAULT_TOL = 0.012


@dataclass
class Label:
    i: int
    t: float
    state: LabelState
    xy: tuple[float, float] | None = None  # source pixels; for flight and held


@dataclass
class LabelFile:
    video: dict[str, Any]  # name, sha256, width, height, fps
    labels: list[Label] = field(default_factory=list)

    def by_index(self) -> dict[int, Label]:
        return {lab.i: lab for lab in self.labels}

    def to_json(self) -> dict[str, Any]:
        return {
            "kind": "film-room-disc-labels",
            "version": 1,
            "video": self.video,
            "labels": [
                {k: v for k, v in asdict(lab).items() if v is not None}
                | ({"xy": [round(lab.xy[0], 1), round(lab.xy[1], 1)]} if lab.xy else {})
                for lab in sorted(self.labels, key=lambda lab: lab.i)
            ],
        }


def load_labels(path: Path) -> LabelFile:
    doc = json.loads(path.read_text(encoding="utf-8"))
    if doc.get("kind") != "film-room-disc-labels":
        raise ValueError(f"{path} is not a disc label file")
    labels = []
    for raw in doc["labels"]:
        state = raw["state"]
        if state not in STATES:
            raise ValueError(f"{path}: unknown state {state!r} at frame {raw['i']}")
        xy = tuple(raw["xy"]) if raw.get("xy") is not None else None
        if state in ("flight", "held") and xy is None:
            raise ValueError(f"{path}: frame {raw['i']} is {state} but has no position")
        labels.append(Label(int(raw["i"]), float(raw["t"]), state, xy))  # type: ignore[arg-type]
    return LabelFile(doc["video"], sorted(labels, key=lambda lab: lab.i))


def save_labels(path: Path, labels: LabelFile) -> None:
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(labels.to_json(), indent=1), encoding="utf-8")
    tmp.replace(path)


@dataclass
class FlightTrack:
    """One reported flight, in source pixels, for looking up where it puts the disc at a time."""

    flight_id: int
    ts: list[float]
    xs: list[float]
    ys: list[float]

    def at(self, t: float, slack: float) -> tuple[float, float] | None:
        """Position at t (between its points, linearly), or None outside the flight (with `slack` seconds)."""
        if t < self.ts[0] - slack or t > self.ts[-1] + slack:
            return None
        k = bisect.bisect_left(self.ts, t)
        if k <= 0:
            return self.xs[0], self.ys[0]
        if k >= len(self.ts):
            return self.xs[-1], self.ys[-1]
        t0, t1 = self.ts[k - 1], self.ts[k]
        f = 0.0 if t1 <= t0 else (t - t0) / (t1 - t0)
        return self.xs[k - 1] + (self.xs[k] - self.xs[k - 1]) * f, self.ys[k - 1] + (
            self.ys[k] - self.ys[k - 1]
        ) * f


def flights_from_header(header: dict[str, Any]) -> list[FlightTrack]:
    """A result's disc flights (`header.json`'s `disc`), in source pixels."""
    w, h = header["video"]["width"], header["video"]["height"]
    out = []
    for f in (header.get("disc") or {}).get("flights", []):
        pts = sorted(f["points"], key=lambda p: p["t"])
        out.append(
            FlightTrack(
                int(f["flight_id"]),
                [float(p["t"]) for p in pts],
                [float(p["xy"][0]) * w for p in pts],
                [float(p["xy"][1]) * h for p in pts],
            )
        )
    return out


@dataclass
class Throw:
    start_t: float
    end_t: float
    visible: int  # labelled flight frames
    hits: int = 0

    @property
    def found(self) -> bool:
        return self.hits >= min(THROW_MIN_HITS, max(1, math.ceil(self.visible / 2)))


def throws_of(labels: list[Label]) -> list[Throw]:
    """Runs of flight and hidden labels, broken where the disc is held, gone or not labelled for a while."""
    out: list[Throw] = []
    cur: Throw | None = None
    for lab in labels:
        if lab.state in ("flight", "hidden"):
            if cur is None or lab.t - cur.end_t > THROW_GAP_SEC:
                cur = Throw(lab.t, lab.t, 0)
                out.append(cur)
            cur.end_t = lab.t
            cur.visible += lab.state == "flight"
        else:
            cur = None
    return [th for th in out if th.visible > 0]


@dataclass
class Score:
    labelled_frames: int
    labelled_sec: float
    flight_frames: int
    hits: int
    reported_frames: int  # labelled frames where some flight puts the disc
    right_reported: int
    throws: int
    throws_found: int
    flights_in_window: int
    false_flights: int
    mean_error_px: float | None
    tolerance_px: float
    missed_throws: list[tuple[float, float]] = field(default_factory=list)
    false_flight_ids: list[int] = field(default_factory=list)

    @property
    def recall(self) -> float | None:
        return self.hits / self.flight_frames if self.flight_frames else None

    @property
    def precision(self) -> float | None:
        return self.right_reported / self.reported_frames if self.reported_frames else None

    @property
    def false_per_min(self) -> float | None:
        return self.false_flights / (self.labelled_sec / 60) if self.labelled_sec > 0 else None

    def to_json(self) -> dict[str, Any]:
        out = asdict(self)
        out |= {
            "recall": self.recall,
            "precision": self.precision,
            "false_flights_per_min": self.false_per_min,
        }
        return out


def score(labels: LabelFile, flights: list[FlightTrack], tol: float = DEFAULT_TOL) -> Score:
    """The finder's flights against the labels (see the module docstring)."""
    labs = sorted(labels.labels, key=lambda lab: lab.t)
    tol_px = tol * float(labels.video["height"])
    fps = float(labels.video.get("fps") or 30)
    slack = 0.5 / fps
    if not labs:
        return Score(0, 0.0, 0, 0, 0, 0, 0, 0, len(flights), 0, None, tol_px)
    lo_t, hi_t = labs[0].t, labs[-1].t
    span = hi_t - lo_t + 1 / fps
    throws = throws_of(labs)
    throw_at = [(th.start_t, th.end_t, th) for th in throws]

    def throw_for(t: float) -> Throw | None:
        for a, b, th in throw_at:
            if a - slack <= t <= b + slack:
                return th
        return None

    hits = reported = right = 0
    errors: list[float] = []
    flight_hit: dict[int, bool] = {f.flight_id: False for f in flights}
    for lab in labs:
        here = [(f, p) for f in flights if (p := f.at(lab.t, slack)) is not None]
        if lab.state == "flight":
            assert lab.xy is not None
            best = min(here, key=lambda fp: math.dist(fp[1], lab.xy), default=None)  # type: ignore[arg-type]
            if best is not None and math.dist(best[1], lab.xy) <= tol_px:
                hits += 1
                errors.append(math.dist(best[1], lab.xy))
                flight_hit[best[0].flight_id] = True
                th = throw_for(lab.t)
                if th is not None:
                    th.hits += 1
        # A hidden disc is there but cannot be placed: a position reported then is not judged either way.
        if lab.state == "hidden":
            continue
        for _f, p in here:
            reported += 1
            if lab.state == "flight" and lab.xy is not None and math.dist(p, lab.xy) <= tol_px:
                right += 1
    in_window = [f for f in flights if f.ts[-1] >= lo_t and f.ts[0] <= hi_t]
    false = [f.flight_id for f in in_window if not flight_hit[f.flight_id]]
    return Score(
        labelled_frames=len(labs),
        labelled_sec=span,
        flight_frames=sum(1 for lab in labs if lab.state == "flight"),
        hits=hits,
        reported_frames=reported,
        right_reported=right,
        throws=len(throws),
        throws_found=sum(1 for th in throws if th.found),
        flights_in_window=len(in_window),
        false_flights=len(false),
        mean_error_px=sum(errors) / len(errors) if errors else None,
        tolerance_px=tol_px,
        missed_throws=[(round(th.start_t, 2), round(th.end_t, 2)) for th in throws if not th.found],
        false_flight_ids=false,
    )


def _pct(v: float | None) -> str:
    return "n/a" if v is None else f"{100 * v:.1f}%"


def format_score(s: Score) -> str:
    """A short report for the terminal."""
    lines = [
        f"labelled: {s.labelled_frames} frames over {s.labelled_sec:.1f} s, "
        f"{s.flight_frames} with the disc in flight",
        f"throws found: {s.throws_found} of {s.throws}",
        f"recall (flight frames within {s.tolerance_px:.0f} px): {_pct(s.recall)} "
        f"({s.hits} of {s.flight_frames})",
        f"precision (reported positions that are right): {_pct(s.precision)} "
        f"({s.right_reported} of {s.reported_frames})",
        f"false flights: {s.false_flights} of {s.flights_in_window} reported"
        + (f" ({s.false_per_min:.2f} a minute)" if s.false_per_min is not None else ""),
    ]
    if s.mean_error_px is not None:
        lines.append(f"mean error on hits: {s.mean_error_px:.1f} px")
    if s.missed_throws:
        lines.append("throws missed (s): " + ", ".join(f"{a:.2f}-{b:.2f}" for a, b in s.missed_throws))
    if s.false_flight_ids:
        lines.append("false flight ids: " + ", ".join(str(i) for i in s.false_flight_ids))
    return "\n".join(lines)
