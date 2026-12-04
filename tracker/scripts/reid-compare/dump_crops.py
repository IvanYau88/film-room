"""The named players' crops of one film, in the packed format gpu_train2.py reads (pack.py).

    python dump_crops.py RESULT_DIR VIDEO NAMES.json OUT.npz [START END]   # seconds: one slice of the film
    python dump_crops.py --merge OUT.npz PART.npz ...                       # slices into one file
"""
import io, json, sys
from pathlib import Path
import numpy as np
from PIL import Image
from film_room_tracker.reid import _check_video, iter_samples, load_names

if sys.argv[1] == "--merge":
    parts_ = [np.load(f) for f in sys.argv[3:]]
    ids = sorted({str(p) for z in parts_ for p in z["player_ids"]})
    jpeg, offs, pl, tr, sh, tt = [], [0], [], [], [], []
    for z in parts_:
        o = z["offsets"]; base = offs[-1]
        jpeg.append(z["jpeg"]); offs.extend(int(x) + base for x in o[1:])
        pl += [ids.index(str(z["player_ids"][k])) for k in z["player"]]; tr += list(z["track"]); sh += list(z["shot"]); tt += list(z["t"])
    np.savez(sys.argv[2], jpeg=np.concatenate(jpeg), offsets=np.array(offs), player=np.array(pl), player_ids=np.array(ids),
             track=np.array(tr), shot=np.array(sh), t=np.array(tt), height=np.zeros(len(pl), int))
    print(sys.argv[2], "crops", len(pl), "players", len(ids), "tracks", len(set(tr))); sys.exit()
result, video, names_path, out = Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3]), sys.argv[4]
header = json.loads((result / "header.json").read_text())
_check_video(header, video)
if len(sys.argv) > 6:
    a, b = float(sys.argv[5]), float(sys.argv[6])
    w = header["pipeline"]["window"]
    header["pipeline"]["window"] = {"start_sec": max(a, w["start_sec"]), "end_sec": min(b, w["end_sec"] if w["end_sec"] is not None else b)}
names = load_names(names_path, header)
cuts = sorted(header.get("scene_cuts") or [])
players, parts, offs, track, shot, ts = [], [], [0], [], [], []
for s in iter_samples(result, header, video, lambda tid, t: names.player_at(tid, t) is not None):
    p = names.player_at(s.track_id, s.t)
    b = io.BytesIO(); Image.fromarray(s.image).save(b, "JPEG", quality=92)
    parts.append(b.getvalue()); offs.append(offs[-1] + len(parts[-1]))
    players.append(p); track.append(s.track_id); shot.append(int(np.searchsorted(cuts, s.t, side="right"))); ts.append(s.t)
ids = sorted(set(players))
np.savez(out, jpeg=np.frombuffer(b"".join(parts), np.uint8), offsets=np.array(offs), player=np.array([ids.index(p) for p in players]),
         player_ids=np.array(ids), track=np.array(track), shot=np.array(shot), t=np.array(ts), height=np.zeros(len(players), int))
print(out, "crops", len(players), "players", len(ids), "tracks", len(set(track)))
