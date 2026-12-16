"""Held-out film: the naming file the survey reads (no names, shirts as the tracker read them), and the moments to
label by eye. Prints when and where throws were seen, never whose they are."""
import json, sys
out, dst = sys.argv[1:3]
h = json.load(open(f"{out}/header.json"))
json.dump({"tracks": [{"trackId": t["track_id"], "firstT": t["first_t"], "lastT": t["last_t"], "team": (t.get("team") or {}).get("label")} for t in h["tracks"]], "labels": [], "hidden": []}, open(dst, "w"))
print("CUTS", h["scene_cuts"])
print("TRACKS", len(h["tracks"]), "FLIGHTS", len(h["disc"]["flights"]), "CAM", h["pipeline"].get("camera_motion", {}).get("method"))
for lab in "AB":
    c = [t["team"]["color_rgb"] for t in h["tracks"] if (t.get("team") or {}).get("label") == lab and t["last_t"] - t["first_t"] > 5]
    print("SHIRT", lab, len(c), [round(sum(x[i] for x in c) / max(1, len(c))) for i in range(3)])
for f in h["disc"]["flights"]:
    p = f["points"]
    print("F", f["flight_id"], round(f["first_t"], 2), round(f["last_t"], 2), [round(v, 3) for v in p[0]["xy"]], [round(v, 3) for v in p[-1]["xy"]])
