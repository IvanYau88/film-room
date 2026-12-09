"""`tracker reid`, plus: stop after --until seconds of film (timing), and dump what switch_checks sees
(boxes per frame, look samples, track spans) so other windows can be tried without a second reid pass.
Usage: python reid_dump.py RESULT VIDEO MODEL OUT [--until SEC] [--dump FILE]"""
import argparse
import json
import pickle
import time
from pathlib import Path

from film_room_tracker import reid

ap = argparse.ArgumentParser()
ap.add_argument("result")
ap.add_argument("video")
ap.add_argument("model")
ap.add_argument("out")
ap.add_argument("--until", type=float)
ap.add_argument("--dump")
a = ap.parse_args()

orig_iter, orig_switch = reid.iter_samples, reid.switch_checks
n = {"samples": 0}


def iter_until(*args, **kw):
    for s in orig_iter(*args, **kw):
        if a.until is not None and s.t > a.until:
            return
        n["samples"] += 1
        if n["samples"] % 2000 == 0:
            print(f"progress: {n['samples']} crops, film t={s.t:.0f}s, {time.monotonic() - started:.0f}s", flush=True)
        yield s


def switch_dump(frames, samples, spans):
    if a.dump:
        slim = [{"t": f["t"], "dets": [{"track_id": d["track_id"], "box": d["box"]} for d in f["dets"]]} for f in frames]
        with open(a.dump, "wb") as fh:
            pickle.dump({"frames": slim, "samples": dict(samples), "spans": spans}, fh)
    return orig_switch(frames, samples, spans)


reid.iter_samples, reid.switch_checks = iter_until, switch_dump
started = time.monotonic()
embedder, model_id = reid.load_embedder(Path(a.model))
header = reid.embed(Path(a.result), Path(a.video), embedder, Path(a.out), model_id=model_id)
print(json.dumps({"wall_sec": round(time.monotonic() - started, 1), "samples": n["samples"],
                  "until": a.until, "swap_checks": len(header["swap_checks"]),
                  "switch_checks": len(header["switch_checks"])}))
