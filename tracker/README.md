# Film Room tracker

The offline player-tracking worker.
It runs once per game on the original drone video file and writes per-frame player boxes with persistent track IDs, in the tracking schema version 1 the app reads.
It is a separate Python service with its own job API; the web app never imports it.

- Detector: RF-DETR (Apache-2.0), sizes nano, small, medium (default) and large, behind a small `Detector` interface.
- Tracker: Roboflow `trackers` (Apache-2.0), BoT-SORT (default) or ByteTrack.
- No Ultralytics and no BoxMOT: both are AGPL-3.0.
  RF-DETR's Atto, Femto, Pico, XL and 2XL sizes are under Roboflow's non-open PML licence and are refused by name.
- Tiled inference, so players 25 px tall in 1080p (or 40 px in 4K) are still found.
- One compute backend today, `local`.
  The `Backend` interface (`src/film_room_tracker/jobs/backend.py`) is where a rented-GPU backend plugs in later.

## Running it

### On Windows (the normal way)

The tracker runs natively on Windows, on an AMD card (AMD's PyTorch build for ROCm, used on the RX 7800 XT) or an NVIDIA card (PyTorch's CUDA 12.8 build).
`scripts/tracker.ps1` looks at the card in the PC and installs the matching build; both are pinned in `uv.lock` (the `ml` and `cuda` extras).
A new NVIDIA PC starts at [Setting up a Windows PC with an NVIDIA card](#setting-up-a-windows-pc-with-an-nvidia-card).
`scripts/tracker.ps1` keeps everything in one folder, `%LOCALAPPDATA%\film-room-tracker` (override with `FILM_ROOM_TRACKER_HOME`):
a pinned `uv`, Python 3.12, the virtualenv, a copy of this folder, MIOpen's kernel cache, and `data\` (jobs, results, model weights, cost log).
Nothing is installed system-wide, and deleting that folder removes it all.
The first run downloads PyTorch for the card (about 2.5 GB on AMD, about 3 GB with everything else on NVIDIA) and the RF-DETR weights (386 MB).

From WSL (arguments go to `tracker` unchanged, so give file paths as Windows paths):

```bash
tracker/scripts/windows.sh doctor
export TRACKER_API_TOKEN=$(openssl rand -hex 24)
export TRACKER_MEDIA_ROOTS='C:\Users\coach\Videos'
export WSLENV=TRACKER_API_TOKEN:TRACKER_MEDIA_ROOTS   # pass them through to Windows
tracker/scripts/windows.sh serve
```

From a Windows terminal: `powershell -ExecutionPolicy Bypass -File tracker\scripts\tracker.ps1 serve`.

With WSL's mirrored networking, the app and the CLI in WSL reach the service at `http://127.0.0.1:8765`, and nothing is exposed to the network.

### Setting up a Windows PC with an NVIDIA card

Written for an RTX 5070 and **not yet run on a real NVIDIA card**: the install list, the launcher and the device check are tested without one, but speed, memory use on 12 GB and the boxes are not.
Do the steps in order; WSL, Python and CUDA do not need installing.

1. Install the NVIDIA driver, version 570 or newer, from [nvidia.com/drivers](https://www.nvidia.com/drivers) and restart.
   `nvidia-smi` in PowerShell should then name the card.
2. Install git and Deno (which yt-dlp needs for 1080p YouTube downloads), then open a new PowerShell window and get the code:

```powershell
winget install Git.Git
winget install DenoLand.Deno
# in a new window:
git clone https://github.com/IvanYau88/film-room
cd film-room
```

3. Check the card.
   The first run downloads about 3 GB (PyTorch alone is 2.75 GB) and then the RF-DETR weights (386 MB):

```powershell
powershell -ExecutionPolicy Bypass -File tracker\scripts\tracker.ps1 doctor
```

   Expect a line with `device=cuda name="NVIDIA GeForce RTX 5070" arch=sm_120 cuda=12.8 torch=2.11.0+cu128` and `precision=fp16`.
   Anything else prints `device check failed:` with the reason and what to do.
4. Start the helper and leave the window open:

```powershell
powershell -ExecutionPolicy Bypass -File tracker\scripts\tracker.ps1 agent --site https://your-site.vercel.app
```

   It asks for the helper key, which an admin makes on the site's Team page.
   To skip the question, set `TRACKER_HELPER_TOKEN` in the environment.
   Never put the key in a file in the repo.

On an NVIDIA PC the launcher sets `TRACKER_DEVICE=cuda` unless you set it yourself, so a card that stops working fails the job with the reason instead of tracking slowly on the CPU.
Before trusting the first film, run `tracker\scripts\tracker.ps1 bench --video CLIP.mp4 --frames 30 --devices cuda --precisions fp32,fp16 --batch-sizes 28` the same way.
The FP16 row should agree with FP32, and its `VRAM GiB` should stay well under the card's 12: past that, Windows can move GPU memory into ordinary RAM, which is slow and gives no error.

### The tracking helper (Track this film)

`tracker agent` is what makes the app's **Track this film** button work: it runs on the same PC and does the whole job without anyone handing files around.
It asks the site for work, downloads the film from YouTube, tracks it on the graphics card and uploads the result to the film.
The helper only reaches out to the site; it opens no port, so nothing on the PC is exposed to the internet.
The tracked file is the film's own YouTube copy, so the result's sync offset is 0 and the boxes line up with the embed.
It needs the PC to be on and the helper to be running while a request waits or works.
A request the coach made with **Include throws** is tracked with disc tracking on (`disc.enabled=true`, see [Disc tracking](#disc-tracking-experimental)), which adds tracking time; without it only players are tracked.

Set it up once:

1. On the site, set `TRACKER_HELPER_TOKEN` (32 or more characters, for example `openssl rand -base64 32`; Vercel table in the app README) and redeploy.
   The same token goes to the helper.
   It opens only the helper's own routes (claim a request, report progress, deliver a result) and nothing a signed-in coach can do.
2. Install a JavaScript runtime for yt-dlp, which YouTube now needs to find the 1080p streams, for example `winget install DenoLand.Deno` (`node`, `bun` and `quickjs` work too).
   The helper warns at startup when it finds none.
3. Start the helper and leave the window open:

```bash
export TRACKER_HELPER_TOKEN='the same token as on the site, or a helper key from the Team page'   # asked for when unset
tracker/scripts/windows.sh agent --site https://your-site.vercel.app
```

From a Windows terminal: `$env:TRACKER_HELPER_TOKEN = '...'` and then `powershell -ExecutionPolicy Bypass -File tracker\scripts\tracker.ps1 agent --site https://your-site.vercel.app`.
`windows.sh` passes `TRACKER_HELPER_TOKEN` and `TRACKER_SITE_URL` to Windows itself when they are set.
Press Ctrl+C to stop it; a request it was working on is marked failed, and the coach clicks **Track this film** again.
If the PC sleeps or the window is closed mid-request, the site shows that the helper stopped responding after ten minutes, and the next helper start takes the request over from the beginning.
To start it with Windows, make a shortcut to the `powershell -ExecutionPolicy Bypass -File ... agent --site ...` command above (with the token set in the environment of the user account) in the Startup folder (`shell:startup`).
Starting from WSL needs WSL to be running too, so a Windows-side shortcut is more reliable.

For each request the helper:

1. Checks the graphics card first, in its own process like `tracker doctor`.
   A device check that fails, or finds only a CPU, fails the request with the reason on the review screen; it never falls back to the CPU.
   `TRACKER_DEVICE=cpu` is refused the same way.
   The job then names the card the check found, which makes that device mandatory in the pipeline.
2. Downloads the film with yt-dlp into `TRACKER_DATA_DIR\downloads\<request id>`: the best video-only stream up to 1080p (H.264 preferred, no audio, no ffmpeg needed).
3. Tracks it with the normal pipeline, one job at a time, using the default footage profile and `--offset 0`.
   It shares the job queue and the process lock with `tracker serve`, so run one or the other against a data folder.
4. Deletes the downloaded video, then uploads `header.json` and each `chunks/NNNN.json.gz` in its own request (every request stays under Vercel's 4.5 MB limit), and asks the site to finish.
   The site checks the whole run exactly as it checks a browser upload and replaces the film's tracking only then.
   If the upload fails (the network, the site), the request fails with the reason and the finished result stays in `jobs\<job id>\result`.
   On a film without tracking the reason says to upload that folder on the review screen; on a **Track again** it says the film's existing tracking and player names are unchanged and where the folder is.

The progress the review screen shows (queued, downloading, tracking 45%, uploading, ready, failed with the reason) comes from the helper's reports every few seconds.
When the coach cancels, the helper learns at its next report, stops the download or the job, and deletes the video.
Besides tracking, it works the Field panel's **Fill in this film**: it downloads the film, makes a venue from each of the coach's accepted anchors and runs venue matching over the whole film on the CPU (no graphics card needed), then sends the proposed anchors back. `tracker agent --poll-sec N` sets how often it asks for work (20 s by default), `--once` works one request and exits, and `--cookies cookies.txt` gives yt-dlp a cookies file for a film YouTube asks you to sign in for. `--set KEY=VALUE` (repeatable) overrides a profile setting for every job it works, as `tracker track --set` does.

`--kinds` picks which requests a helper takes: `track`, `field` or both (the default). A PC without a working graphics card can run `tracker agent --kinds field`: it takes only Fill in this film, skips the graphics card check, and needs only the base install (`scripts/uv.sh sync`, no `--extra ml`). Track this film then waits for a GPU helper, for example `tracker agent --kinds track` on a rented GPU machine while it is up. Two helpers can run at once; each request goes to one of them.
`--site` may also come from `TRACKER_SITE_URL`.
The site address must be `https://` unless it is this machine (`http://localhost:3000` for a local app), so the token never crosses a network in the clear.

### On Linux (tests, CPU runs)

`scripts/uv.sh` is the same idea for Linux: a pinned `uv` in `tracker/.tools`, Python and caches inside `tracker/`.

```bash
tracker/scripts/uv.sh sync --extra ml        # CPU PyTorch and ONNX Runtime; drop --extra ml for tests only
tracker/scripts/uv.sh run tracker doctor
```

CPU is fine for a short clip and too slow for a game.
On a 2-core machine the night profile took about 19 s per 1080p frame (28 tiles: it enlarges the frame 1.5x for far players).
For a quick look at 20 to 30 s of play, these settings found the same players at about 10 s per frame:

```bash
tracker/scripts/uv.sh run tracker track CLIP.mp4 -o out/clip --device cpu --profile drone-night \
  --set tiling.max_scale=1.0 --set tracker.process_fps=7.5 --roi '0,0.2;1,0.2;1,1;0,1' --start 0 --end 24
```

`max_scale=1.0` keeps the frame at its own size (15 tiles instead of 28), the ROI skips the sky above the field (move its 0.2 down to where the field starts), and 7.5 frames a second is enough for players, though not for the disc (`disc.enabled` needs the profile's 15).
Weights download from Roboflow on first use; with no network, put `rf-detr-medium.pth` in the models folder (`TRACKER_DATA_DIR/models`) and the ONNX export happens once from it.

**A stopped run carries on.** At those speeds a practice takes days, so `tracker track` saves each frame's detections next to the output as it goes (`DIR.detections`, flushed to disk every frame). After a crash, a restart or the computer sleeping, run the same command again: it logs "resuming: N frames already detected", detects only the rest, and gives the result an uninterrupted run would (the tracker runs over the whole window again, which takes seconds). The file is deleted once the result is written.
It is tied to the video (its SHA-256), the window, the frame rate, the tiling and the model: a run with any of those changed stops and says so, and `--fresh` starts over. Tracker settings (`--set tracker.*`) can change between the two runs. Checked on 2 s of the 11-9 practice on the CPU: killed after 13 of 29 frames, carried on from frame 14 and finished.

### Full-game check

The first end-to-end run on a whole game, on the GPU machine, with the app running locally in WSL from the branch under test.
A 23-minute 1080p game takes about 1 h 50 min at the default 15 Hz.

```bash
# 1. Service (WSL, from the repo). TRACKER_MEDIA_ROOTS is the folder that holds the game file.
export TRACKER_API_TOKEN=$(openssl rand -hex 24) TRACKER_MEDIA_ROOTS='C:\Users\coach\Videos'
export WSLENV=TRACKER_API_TOKEN:TRACKER_MEDIA_ROOTS
tracker/scripts/windows.sh doctor          # expect device=rocm ... RX 7800 XT
tracker/scripts/windows.sh serve           # leave running

# 2. App (second WSL terminal). The film must already exist in the app with its YouTube link.
export TRACKING_ENABLED=true LLM_PROVIDER=mock   # no AUTH_SECRET: development sign-in
export TRACKER_URL=http://127.0.0.1:8765 TRACKER_API_TOKEN=<same token>
npm run dev

# 3. Job (third terminal; same exports as step 1). The film id is the last part of the review URL.
tracker/scripts/windows.sh submit 'C:\Users\coach\Videos\game.mp4' --film <film id> --wait
```

Then sign in as the coach, open the film's review screen, open "Player tracking" and import the job id.
Check, in Chrome with the real YouTube video:

- Import finishes and the panel shows the track count. If the file and the YouTube video do not start together, set the offset; boxes should sit on players at a few paused moments spread over the game, not only the start.
- Name a few players, scrub past a scene cut and a long point, and check that the labels and the dashed "Name?" suggestions still look right.
- Follow player on two or three clips with the original file chosen. Check the zoom stays on the right person and stops at the clip end.
- Note anything slow: import time, the first boxes after a pause, or the follow view loading.

### On Linux with an NVIDIA GPU

`uv.lock` pins CPU PyTorch on Linux (the lock also holds the AMD and NVIDIA builds for Windows).
`scripts/cuda.sh` installs the locked environment, then swaps in the newest CUDA build of PyTorch and torchvision that the chosen wheel variant carries, and runs commands without re-syncing:

```bash
tracker/scripts/cuda.sh setup          # prints the torch version, CUDA version and GPU name
tracker/scripts/cuda.sh doctor         # A10: device=cuda arch=sm_86 precision=fp16 tile_ms≈16
tracker/scripts/cuda.sh track game.mp4 -o out/game
```

`TORCH_CUDA` picks the wheel variant to match the driver: `cu128` (default) for driver 570 or newer, `cu130` for 580 or newer. `cu128` tops out at PyTorch 2.11, so on a 570 driver the GPU runs 2.11 while the lock's CPU build is newer. Run `setup` again after anything that runs `uv sync`.
FP16 is the default here too; it was checked against FP32 on ROCm, so compare once with `tracker bench` on a new GPU.

## Commands

| Command | What it does |
| --- | --- |
| `tracker serve` | The job API and the job runner. Checks the device at startup, in a separate process. Refuses to start if another service is using the same `TRACKER_DATA_DIR`. |
| `tracker submit FILE [--upload] [--wait]` | Submit by path (inside `TRACKER_MEDIA_ROOTS`) or stream the file. `--film`, `--offset`, `--profile`, `--set key=value`, `--variant`, `--device`, `--precision`, `--start`, `--end`, `--roi` are per job. |
| `tracker status JOB`, `tracker list`, `tracker cancel JOB`, `tracker logs JOB`, `tracker health` | Poll, list, cancel, read the job process log, service health. |
| `tracker result JOB -o out.json.gz [--header]` | Download the result. |
| `tracker agent --site URL` | The tracking helper: works the site's Track this film requests (see [The tracking helper](#the-tracking-helper-track-this-film)). Needs `TRACKER_HELPER_TOKEN`. |
| `tracker doctor [--device D]` | Pick the device, load the detector, run a forward pass, and log the choice in one line. |
| `tracker bench --video V` | Detector throughput per device, precision and batch size on real frames, and how closely each setting reproduces the FP32 boxes. |
| `tracker track FILE -o DIR [--fresh]` | Run the pipeline in the current process, without the service. Run it again after a stop to carry on (`DIR.detections`, see [On Linux](#on-linux-tests-cpu-runs)); `--fresh` starts over. |
| `tracker cut SRC -o DEST --start S --duration D` | Copy a segment without re-encoding (for test clips). |
| `tracker render RESULT --video V -o out.mp4` | Debug video, or `--still T` for a still, with boxes, track IDs and disc flights. |
| `tracker retag RESULT [-o DIR] [--profile P] [--set K=V]` | Tag the people off the field again in a finished result (see [Off-field people](#off-field-people)): from its boxes only, CPU, no video, the tracks and boxes stay as they were. Writes over the folder unless `-o` names another. |
| `tracker throws RESULT --video V [-o DIR] [--profile P] [--set disc.K=V]` | Find the disc flights and thrower candidates (see [Disc tracking](#disc-tracking-experimental)) in a result tracked without them, from the same video file and the result's own player boxes: CPU only, no detector, the tracks and boxes stay as they were. Writes over the folder unless `-o` names another. |
| `tracker looks RESULT --video V [-o DIR]` | Add how each player looks (see [Appearance](#appearance)) to a result tracked without it, from the same video file: CPU only, no detector, the tracks and boxes stay as they were. Writes over the folder unless `-o` names another. |
| `tracker stitch-looks RESULT -o DIR` | Conservatively link nearby fragments in a `reid-clip` result using endpoint looks and motion; writes new track IDs and `track-id-map.json` to a new folder. |
| `tracker masks RESULT --video V -o DIR [--model small] [--near] [--max-windows N]` | Re-check crossings and breaks with SAM 2 masks and rename track tails only where the masks are sure (see [Masks at crossings](#masks-at-crossings-experimental)). GPU, experimental; writes a new folder with `masks.json`. `--model color` is a dry run with a shirt-colour stand-in. |
| `tracker quality RESULT` | Track-quality proxies for a result (see [Choosing defaults](#choosing-defaults)), plus disc flight counts when the job looked for the disc. |

`doctor` prints, for example:

```text
backend=local device=rocm name="AMD Radeon RX 7800 XT" arch=gfx1101 hip=7.2.53211-158bd99533 torch=2.9.1+rocm7.2.1 vram_free=15.8GiB detector=rf-detr-medium precision=fp16 tile_ms=16.6
```

## Job API

Every route needs `Authorization: Bearer $TRACKER_API_TOKEN`; the service refuses to start without a token.
The full route list is at the top of `src/film_room_tracker/api.py`.

| Route | Purpose |
| --- | --- |
| `POST /v1/jobs` | Submit a file on the tracker's machine: `{"source_path": ..., "film_id": ..., "youtube_offset_sec": ..., "overrides": {...}}`. Returns `202` with the job. |
| `POST /v1/jobs/upload?filename=...&options=...` | Submit by streaming the video as the request body. |
| `GET /v1/jobs/{id}` | Poll: status, progress (frames, fps, ETA), device, cost, error. |
| `DELETE /v1/jobs/{id}` | Cancel. |
| `GET /v1/jobs/{id}/result` | `result.json.gz`; `409` until the job succeeded. |
| `GET /v1/jobs/{id}/result/header`, `.../result/chunks/{n}` | The same result split for bounded-memory ingest. |
| `POST /v1/gpu/lease`, `DELETE /v1/gpu/lease/{id}` | Take and give back the GPU before calling Ollama (see below). |
| `GET /v1/health` | Version, device report, GPU and Ollama state. |

Lifecycle: `queued`, `preparing`, `waiting_for_gpu` (before or during the run), `running`, `finalizing`, then `succeeded`, `failed` or `cancelled`.
Jobs run one at a time.
Each runs in its own child process that reports through `progress.json`, writes `done.json` when it finishes and then force-exits, because AMD's PyTorch build on Windows can leave a finished process hanging.
The service ends a job's whole process tree when it finishes, is cancelled, or does not exit.
If the service stops, a running job's process notices and exits, and on the next start the job is marked failed.

Every finished job appends a line to `data/costs.jsonl` (backend, device, wall time, cost) and the job record carries the same numbers.
The local backend costs nothing, so its cost is always 0.
`TRACKER_MAX_USD_PER_JOB` is for a later remote backend: a job estimated over the cap is refused, and a job that reaches it is stopped.

## Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `TRACKER_API_TOKEN` | none (required to serve) | Bearer token for the job API. Server-side only; the app keeps it out of the browser. |
| `TRACKER_MEDIA_ROOTS` | none | Folders submit-by-path may read, separated by `;` on Windows and `:` elsewhere. Unset turns submit-by-path off. |
| `TRACKER_DATA_DIR` | `%LOCALAPPDATA%\film-room-tracker\data` or `~/.local/share/film-room-tracker` | Jobs, results, model weights, cost log. |
| `TRACKER_HOST`, `TRACKER_PORT` | `127.0.0.1`, `8765` | Where the API listens. |
| `TRACKER_DEVICE` | `auto` | `auto` tries `rocm`, `cuda`, `directml`, then `cpu`. `tensorrt`, `openvino` and `openvino-gpu` are opt-in (Devices and speed). `tracker.ps1` sets `cuda` on a PC with an NVIDIA card. A named device that does not work fails the job instead of falling back. |
| `TRACKER_PRECISION` | `auto` | `auto` is FP16 on a PyTorch GPU and FP32 elsewhere. |
| `TRACKER_DETECTOR_VARIANT` | `medium` | RF-DETR `nano`, `small`, `medium` or `large`. |
| `TRACKER_PROFILE`, `TRACKER_PROFILES_DIR` | `auto` | Footage profile name, and an extra folder of profiles. |
| `TRACKER_GPU_SHARING` | `exclusive` | `exclusive` or `shared` (see below). |
| `TRACKER_UNLOAD_OLLAMA` | `false` | In exclusive mode, unload Ollama's models instead of waiting for them. |
| `OLLAMA_BASE_URL` | `http://127.0.0.1:11434` | Where to ask Ollama what is loaded. |
| `TRACKER_OLLAMA_CHECK_SEC` | `5` | How often a running job asks. |
| `TRACKER_RETENTION_DAYS` | `30` | Finished jobs and their files are deleted after this, as are uploads cut off by a crash or reboot. |
| `TRACKER_MAX_UPLOAD_GB` | `200` | Largest accepted upload. |
| `TRACKER_MAX_USD_PER_JOB` | none | Per-job cost cap for a later remote backend. |
| `TRACKER_LOG_LEVEL` | `INFO` | Log level. |

## Footage profiles

The assumptions about the footage are a profile, not code: `src/film_room_tracker/footage_profiles/*.toml`, or your own file passed by path or put in `TRACKER_PROFILES_DIR`.
Any setting can also be overridden per job, for example `--set tracker.algo=bytetrack`.

- `auto` (default): looks at 16 frames spread over the film and takes `drone-night` or `drone-day`.
  A night film is lit for the field only, so the sky and the unlit grass are close to black; it is night when a typical frame is at least 10% dark (`NIGHT_MIN_DARK_SHARE` in `profiles.py`).
  Measured: 23% on the 10-28 night practice, 95% on a clip of the 11-9 one, 4% on a daylight game (three films; dusk and overcast are untested).
  When in doubt it takes day: that leaves the bench showing, while the night rules in daylight hide real players.
  The result's header names the profile used; `--profile` or `TRACKER_PROFILE` picks one by hand.
- `drone-day`: the night settings, with the painted sidelines in place of the ground and crowd rules.
- `drone-night`: measured on the 10-26 practice file (1920x1080), players 25 to 75 px tall.
- `drone-night-4k`: the original brief, 4K with players 40 to 100 px tall.

Pixel sizes are given at a reference frame height and scale with the real frame height, so either profile works at either resolution if the framing matches.
Frames are resized so a typical player is about 64 px tall at the detector (1.48x for the 1080p practice footage, 0.74x for the same framing in 4K), then cut into 576 px tiles with 25% overlap.
Boxes whose height or shape cannot be a player (tiny specks, flat shadows) are dropped: heights from half the expected minimum to three times the expected maximum are kept, because the drone sometimes flies low (players reached 150 px on the practice file).
An optional field polygon (`--roi`) drops everything whose feet are outside it; it is drawn on the screen, so it fits a hovering drone only.
People who are off the field are tagged by separate checks (ground brightness, size and distance from the others) instead (see [Off-field people](#off-field-people)).

Game files are often several drone flights joined together.
At a hard cut every player jumps somewhere else, so tracking starts over and no track ID continues across it (`[scenes]` in the profile; cut times are listed in the result as `scene_cuts`).
A cut is a one-frame jump in a small thumbnail's difference from the frame before, with calm frames on both sides; fast drone pans and exposure changes raise the difference over several frames and are not cuts.
On the whole 10-26 practice this finds 10 cuts, each a real change of flight; the earlier test, without the calm-on-both-sides check, reported 223, almost all during pans, and every false cut restarted every track ID.

### Off-field people

The detector finds every person, so the bench, the bags, a false detection near the car park and the people on a second lit field are tracked like players and show up when the coach names players.
The `drone-night` and `drone-day` profiles suspect them and tag their tracks (`[field]` in the profile, `src/film_room_tracker/field_filter.py`).
**Nothing is removed.**
A tagged track stays in the result with all its boxes and an `off_field` reason; the app hides it exactly like a coach's "Not a player" mark and lists it under "Show hidden" with the reason and a Restore button (app README, "Not a player").
A wrong call costs the coach one click, not a new run, and each rule below is tuned on one venue, so they are suggestions.

Four rules, in this order; a track gets the reason of the first that fits.
`drone-night` uses ground, stray and crowd; `drone-day` uses line and stray.

**1. Ground (`ground`, night only).**
A polygon (`--roi`) is drawn on the screen, so it covers different ground whenever the drone moves, which was about 40% of the 10-26 practice, and a file of several flights would need a new one for each.
This rule needs no polygon and no model of the camera's motion.
It asks each processed frame, on its own pixels, how brightly lit the ground under each person is.
The practice is lit for the field, so a player stands on lit grass and the bench, the bags and the car park stand on much darker ground.
Brightness is compared with the other people in the same frame, so the drone's height, exposure and position do not matter, and a flight that starts somewhere else needs nothing new.

1. For each tracked box, the ground brightness is read at ten points around the feet (five across, two just below, spaced by the box height) on a 480 px wide copy of the frame, and the median is kept, so a shadow or a shoe on a few of the points does not matter.
2. In each frame the reference is the median ground brightness of everyone tracked in it. A frame with fewer than `min_reference_tracks` people is not judged.
3. A person is off the field in that frame when their ground is less than `min_ground_ratio` times the reference.
4. After stitching and dropping short tracks, a track is tagged when it was off the field in at least `max_outside_share` of the frames it was judged in, and was judged in at least `min_judged_obs` frames (boxes filled in across a gap are not judged).
   A player who steps into the dark for a few seconds keeps their track, and so does one who starts on the sideline and then plays.

On 2 minutes of the 10-28 practice (116 tracks labelled by eye) the three night rules hid 7 of 105 players (3.1% of player time) and still showed 5 of 11 people off the field.
Four of the seven were players near the camera, where the grass is darker than under the lights.

Daylight lights all the grass, and the shadow of a tree or a stand would tag real players, so a day profile must set `ground = false`, as `drone-day` does.
`drone-day` turns the crowd rule off too: on a daylight game it hid players spread across the field.
The line rule takes their place, and the stray rule stays on.

**2. Line (`line`, day only): past a painted sideline.**
In daylight the people on the sideline are as bright and as tall as the players, and the painted line between them is what tells them apart (`src/film_room_tracker/sidelines.py`).

1. Twice a second, the long, thin, white lines of the picture are found on a 960 px wide copy, and matched to the ones already known, which are carried along by the recorded camera motion.
2. A line is a sideline when, over the time it was in view (8 s at least), the middle of the picture stayed on one side of it, at least `min_reference_tracks` people stayed on that side, and the people who crossed it are at most a quarter of those who stayed beyond it.
   Goal lines and the lines of other sports are crossed all the time.
3. A goal line that nobody has crossed yet looks the same, but it meets the sidelines, and two sidelines never meet.
   Of two lines that meet, only the one with clearly better evidence counts, and when that is not clear neither does.
4. A track is tagged when its feet were past a sideline in at least `max_outside_share` of the moments it was judged, so a player who steps out for a throw keeps their track.

Without painted sidelines, or with camera motion turned off (`camera.enabled = false`), the rule tags nobody.

Measured on the CPU on one sunny 7 v 7 game with white sidelines, two shots, 2 minutes, 211 tracks labelled by eye:

| | Off-field tracks still shown | Off-field track time still shown | Players hidden |
| --- | --- | --- | --- |
| First shot (38 s), before | 27 of 27 | 100% | 0 of 18 |
| First shot, with the line rule | 1 of 27 | 6.1% | 0 of 18 |
| Second shot (82 s), before | 142 of 142 | 100% | 0 of 24 |
| Second shot, with the line rule | 5 of 142 | 4.3% | 0 of 24 |
| Another minute of the same game, not looked at before | 10 of 63 | 9.7% | 0 of 48 |

The rule was made while looking at the first two shots, so neither is a fair test of it.
The last row is: the finished rule, run once with the detector on 3:05 to 4:05, then labelled by eye from stills.
It is still the same field, light and drone, and no other daylight game has been measured.
Its first version, before the check for lines that meet, gave the same numbers on both shots without any limit having been tuned.
That check and the 8 s came from cutting the same 2 minutes into short pieces, as if the film were edited: in pieces of 16 to 60 s no player was hidden and 9% to 19% of the off-field time was still shown.
In pieces of 12 s, 2 of 28 hid the players standing in the end zone, so a film of very short shots can hide a few.
On the 10-28 night practice, which has no white sidelines, the rule hid no player, but it added nothing to the other rules, so `drone-night` leaves it off.

Its known mistakes: a person past the back line of the end zone, or standing on the sideline itself, is still shown, and so is anybody beside a sideline that was in view for under 8 s.
It costs about 0.08 s of CPU for each picture it reads, about 0.15 s for each second of film.

**3. Stray (`stray`): tiny and far from the players.**
A false person far down a lit field stands on lit ground, so the ground rule passes it.
A track is a stray when both hold:

- it is tiny: its median box height is at most `stray_max_height_ratio` of the median height of everyone else in the same frames;
- it is alone: its median distance to the nearest other person is at least `stray_min_gap_heights` player heights.

Until this version it also had to be short-lived (3 s at most), so tiny specks that lasted longer, the second field behind the practice among them, stayed.
`stray_max_sec` still limits it to short tracks when set above 0; the default 0 puts no limit on how long.
On the 10-26 practice that removed the limit's 54 extra tracks and no player.

**4. Crowd (`crowd`): small, sitting or far from the others.**
Everyone on the field is small and near the others; someone off it is small (far away), or sitting (a short box), or stands well away from the crowd.
In each frame with at least `min_reference_tracks` people, the crowd's height is the median box height of everyone tracked in it, and its core is the median foot position, refined to the median of the 60% of people nearest it.
For a track, `hr` is its median box height over the crowd's, and `d` its median distance from the core in crowd heights.
It is tagged when `hr <= crowd.max_height_ratio` (0.6; small, or sitting down) and `d >= crowd.core_heights` (1), or `d >= crowd.far_heights` (6) and `hr <= crowd.far_max_height_ratio` (1.2; far from the play and not tall).
With the defaults that is: `hr <= 0.6` and `d >= 1`, or `d >= 6` and `hr <= 1.2`.
The investigation fitted and measured the rule without `core_heights` (as `core_heights = 0`).
`core_heights` came from the night clip at 7:58: a player in the far stack, mostly behind the others, had a box 0.55 of the crowd's height at 0.08 player heights from the core, and was tagged.
Nobody off the field stands within a player height of the middle of the play, but that has not been re-measured on the labelled 10-26 result: run `tracker retag` on it with `--set field.crowd.core_heights=0` and with the default to compare.
It needs `min_judged_obs` judged frames.
It sees the whole crowd, so someone seated on the bench is caught by their height whether or not the ground is dark.
Its known mistakes: a standing spectator at the players' depth passes, and a player can be tagged.
That is a player who stays apart from the crowd (the far edge of a spread, or the one who stays deep), or a player more than a player height from the core who looks small (on the far side of an oblique drone shot) or bends down for much of the track.
The coach puts such a player back with one click on Restore under "Show hidden".

For the stray and crowd rules, others are only the tracks that were not tagged by the ground or line rule, so a bench person does not count as company; filled-in boxes are not judged; a frame with too few people to compare is not judged.
A tracker run numbers every track, tagged ones included, and estimates the two shirt colours and hands the disc to the tracks that are not tagged.
The header lists the settings and a count per reason under `pipeline.field_filter` (`tagged`), and each tagged track carries `off_field: {reason}` (the ground and line rules add `outside_share`).
Both are optional in schema v1.
Results written before this version dropped the people the ground and stray rules found and listed them without boxes under `pipeline.field_filter.excluded`; that list is now always empty, and stays in old headers.

| `[field]` setting | `drone-night` | Meaning |
| --- | --- | --- |
| `enabled` | `true` | Off in `drone-night-4k` until measured. `--set field.enabled=false` for one job. |
| `ground` | `true` | The ground rule. Turn off for daylight. |
| `line` | `false` | The line rule; `true` in `drone-day`. |
| `min_ground_ratio` | 0.6 | Ground this much as bright as the median person's or darker means off the field. |
| `max_outside_share` | 0.8 | Share of judged frames a track must be off the field in to be tagged. |
| `min_reference_tracks` | 5 | People a frame needs before it is judged. |
| `min_judged_obs` | 8 | Judged boxes a track needs before it can be tagged (about half a second at 15 Hz). |
| `stray_enabled` | `true` | The stray rule. |
| `stray_max_sec` | 0 | Longest a stray can last, in seconds; 0 is no limit. |
| `stray_max_height_ratio` | 0.5 | A stray's median box height over everyone else's in the same frames, at most. |
| `stray_min_gap_heights` | 2.0 | A stray's median distance to the nearest other person, in player heights, at least. |
| `crowd.enabled` | `true` | The crowd rule (`[field.crowd]`). |
| `crowd.max_height_ratio` | 0.6 | Tagged when the median height over the crowd's is at most this. |
| `crowd.far_heights` | 6.0 | Tagged when the median distance from the crowd's core is at least this many crowd heights... |
| `crowd.far_max_height_ratio` | 1.2 | ...and the height ratio is at most this. |
| `crowd.core_heights` | 1.0 | A small track whose median distance from the core is under this many crowd heights is not tagged (a half-hidden player in a stack); 0 tags small tracks anywhere. |

**Fixing a result that is already made: `tracker retag`.**
The stray and crowd rules only read boxes, so a result tracked before they existed is tagged again from the result folder alone, in seconds, with no video and no graphics card:

```
tracker retag RESULT_DIR -o TAGGED_DIR          # or without -o to write over RESULT_DIR
tracker retag RESULT_DIR --set field.crowd.enabled=false -o TAGGED_DIR
```

It reads the profile the result was tracked with (`--profile` names another, `--set` changes a setting), clears the tags of the stray and crowd rules, applies them again and rewrites the header and the chunks; tracks, IDs, boxes, looks and thumbnails are unchanged.
Ground and line tags already in the result are kept, since those rules need the film, and the tracks an older tracker dropped entirely have no boxes to bring back.
It prints how many tracks were tagged for each reason and how many are new.
To put the result on the site, upload `TAGGED_DIR` again like any result (app README, "Player tracking"); the coach's names are kept.

What the defaults rest on (all on the 10-26 practice, 1080p, checked against the overlay videos; no ground truth beyond that):

- The 45 s test clip (two flights): every player in the stack and the pull line-up had a median ground brightness of 0.77 or more of the reference and was below 0.6 in at most a quarter of their frames (the two players at the dim left edge of the lights in the first flight).
  Every bench, light-pole and far-road track that could be judged was below 0.6 in at least 99.5% of its frames.
  Before the stray rule the defaults left out 14 of its 47 tracks and kept all 29 player tracks, and four small far-field tracks (21, 22, 42 and 45: three on lit ground, one too short to judge); the strays below are what that rule is for.
- The 15 s overlay clip: tracks 15, 16, 17 (the bench by the light pole and the bags), 18, 19, 22 and 23 (the car park and the road) are off the field by the ground rule, and tracks 1 to 14 stay.
  In its first 10 s (the real-run test fixture), tracks 21 (a red box at 7 to 8 s, far from anyone playing) and 22 are strays: a second or two long, about 0.2 of the other people's height (medians 0.22 and 0.19), and 3 player heights from the nearest one (3.0 and 3.1).
  Every player track had a median height of at least 0.74 of the others' and stayed within 0.8 player heights of the nearest other player (medians), so the thresholds (0.5 and 2.0) sit well clear of both groups.
  Tracks 8 and 9 start on the sideline by the bags and walk onto the field, where they play: each is below 0.6 in about a third of its frames, so both keep their track, including the seconds they stood on the sideline.
- Two 8 s windows of the full practice, run through the worker on the CPU, in moving footage: 1234 s (the drone flies fast across the field) and 994 s (with a hard cut at 1000.4 s).
  Four of 60 tracks were left out: the bench sitter by the light pole, a person far off in the dark, a person standing on the sideline by the pole with a disc, and the bench again after the cut.
  Everyone else looked like a player on stills of both windows.
  The bench at 1234 s sits where the lights fall off, at 0.5 to 0.6 of the reference, so two of its tracks were off the field in 76% and 78% of their frames, just under the 0.8 default, and stay.

- The whole 10-26 result, hand-labelled by the investigation of the field boundary: of its 633 kept tracks, 211 were not players (109 bench, bags and sideline, 91 distant people, 11 non-people) and 419 players, with 3 left unsure.
  163 of the 211 stand on lit grass, which the ground rule cannot see; the result had already lost 283 tracks to the old ground and stray rules.
  `tracker retag` on it (boxes only) tagged 205 tracks: 59 strays (all off the field, no player, with no duration limit) and 146 by the crowd rule.
  200 of the 211 off-field tracks were tagged (43,783 of their 48,365 boxes, 91%), among them 101 of 109 bench, 88 of 91 distant and 11 of 11 non-people.
  3 of the 419 players were tagged (158 of their 272,660 boxes, 0.06%).
  The investigation fitted the crowd rule on this practice and, to test it, on half the flights against the other half: 107 of 111 caught with 5 of 225 players hit, and 96 of 100 with 2 of 194.
  Every number is on one venue and one night, which is why a tag is a suggestion.
- The 11-11 practice (a 28 minute YouTube file, 27 flights, tracked by the old rules with 1,833 tracks) is the first run the rules were not tuned on.
  `tracker retag` tagged 728 of its 1,833 tracks (17 strays, 711 crowd), 184,526 of its 530,006 boxes (35%).
  There are no labels for it and its video was not kept, so this is only a consistency check: with the tagged tracks hidden, the people left per processed frame are a median of 14 (10th to 90th percentile 12 to 16; the 10-26 practice: 14, 12 to 15), the 14 a practice has on the field, against a mean of 20.9 before.
  Look at its Show hidden list before trusting it.

Limits:

- The ground rule is a lighting rule. A bench on lit ground is kept by it (on the same practice, the bags at 60 s sit at 0.66), and so are people far off on a lit part of the field; the stray and crowd rules, which read sizes and distances, catch most of them.
- The stray and crowd thresholds rest on one practice (and the players of one 10 s window). A standing spectator at the players' depth, close to the play and as tall as them, passes every rule, and a player who stays apart from the crowd can be tagged. A stray that is only small because the drone is high is not one: the comparison is with the others in the same frames.
- A player who spends nearly a whole flight on the dark side of the lights would be tagged and hidden until the coach restores them. Turn the filter off (`--set field.enabled=false`) for a field that is only partly lit.
- It judges by tracks, not boxes: someone off the field only for the first seconds of their track, like tracks 8 and 9 above, is still shown for those seconds, and a substitute who waits on the sideline for most of a flight and then plays under the same ID is tagged for the whole flight.
- It was measured on one practice at one venue. On a new venue look at the Show hidden list and the counts in `pipeline.field_filter.tagged` before relying on it.

## Appearance

So that a player named once can be found again across the whole film (after camera cuts, pile-ups, leaving the frame), every track also records how the player looks (`src/film_room_tracker/appearance.py`).
Players are 25 to 75 px tall on the drone footage: too small for faces or numbers, so what tells them apart is what they wear, their build and their height.

- While tracking, a track is sampled at most twice a second, from boxes at least 14 px tall.
  A sample reads the CIELAB colour of six bands from head to feet (median, dark and light ends of the lightness, and how much of the band is not grass, with the grass colour taken from the box's own sides), the box's height relative to the other people in the frame, and its width over height: 38 numbers.
- Those are projected onto 16 directions that best separate people (`appearance_lda.json`, a linear discriminant fitted on the 10-26 practice, classes being tracks over time), and a track's vector is the median of its samples.
  Two looks are compared by Euclidean distance; the app turns a distance into a likelihood ratio (`src/tracking/links.ts`, `lookSame`, `lookDiff`).
- `first` and `last` are the same over a track's first and last 3 s, so the app can tell when the tracker swapped two players inside a track.
- A strip of three pictures (64 px tall, from the start, middle and end of the track) goes with each track, for the coach to check names by eye.
- `--set appearance.enabled=false` turns it all off.
- `tracker looks` adds it to a result tracked before it existed; the 23-minute 10-26 result took 75 s in all on the CPU.

What the numbers rest on, all on the 10-26 practice (night drone, 1080p, 633 tracks, 39,660 samples):

| Measure | Value |
| --- | --- |
| Added time | 23.6 to 25.6 s reading looks for the whole film, against 6,063 s of tracking it (+0.4%); thumbnails add 1.3 MB to 4.0 MB of chunks, and the looks grow the header (now written compact) from 139 KB to 364 KB. |
| Same track, first half against second half | Distance median 2.7, 90% under 4.7 (470 tracks; a few are two players the tracker swapped). |
| Two tracks on screen together (different people) | Distance median 6.6, 90% over 3.8 (7,676 pairs). |
| Telling a player from everyone on screen with them (about 19 people) | The right one closest 52 to 60% of the time on shots the projection was not fitted on, against 41% for a general image model (DINOv2 small) and 35 to 45% for plain colour medians. |
| A track's last 3 s against the player | Over 5 for 6% of genuine track ends and 87% of ends that are someone else. |

Known weaknesses:

- Players dressed alike (several white shirts and dark shorts) are told apart mostly by height and small details, so their lists in the app mix them; the coach rejects the wrong rows by eye.
- A shirt can look different under other lights or another drone height, so a player named in one shot may match their other shots only weakly at first; the app lists those as "less likely" until the coach confirms one.
- The projection was fitted on one practice; other footage, kits or lighting may want a refit (the fit script's method is in `appearance_lda.json`'s `about`).

### Looks learned from names

`tracker reid-train` learns how this team's players look from the names the coach gave in the app, and `tracker reid` writes every track's look from it into a result (method `reid-cnn`, 64 numbers per track, same `vector`/`first`/`last` fields), replacing the colour looks; boxes, ids and thumbnails stay as they were (`src/film_room_tracker/reid.py`). Both need PyTorch (`scripts/windows.sh` or `scripts/cuda.sh` setup) and run on a CPU:

```bash
# NAMES.json: the film's naming export (/api/films/<film id>/tracking/naming-export, signed in as the coach)
tracker reid-train --film RESULT_DIR VIDEO NAMES.json [--film ...] -o reid.pt   # about 10 min for 14,000 crops
tracker reid RESULT_DIR --video VIDEO --model reid.pt                            # about 5 min for a 28-minute film
```

Then upload the result again: it is the same tracking, so the coach's names stay as they are.

**Retraining** (`tracker reid-train --holdout`, `--baseline`). Keep one named film out of training and pass it as `--holdout RESULT VIDEO NAMES`: the new model is scored there (`reid.evaluate`: each named track from the second shot on matched to the players named in earlier shots, right player first) and its own link numbers are fitted there and saved in the model file. `tracker reid` writes them into the result (`pipeline.appearance.links`), and the app uses them in place of `REID_LOOKS`/`REID_CLIP_LOOKS` (`linkParamsFor`): every retrain spreads distances differently, so numbers fitted on an earlier model would make its suggestions over- or under-sure. With `--baseline CURRENT.pt` too, the two are compared track by track on the held-out film: a model that gets clearly more tracks wrong that the current one got right than the other way round (one-sided sign test, p < 0.05, `GATE_P`) is not written to `-o` but beside it as `<name>.rejected.pt`, and the command exits 1. Comparing the two shares right first does not work: the same recipe trained with another seed moved it by 7 points on 10-21's 97 tracks. `tracker reid-eval --model M --result R --video V --names N` scores any model on a named film. Without `--holdout` the model carries no link numbers and the app falls back to the method's.

The training recipe (`--recipe`, default `v1`, the one the models in use were trained with). `v2` leaves out crops a second person's box covers by more than a quarter (`MAX_OVERLAP`; 35 to 45% of named crops on 10-21, 11-11 and 11-02 overlapped someone by more than 10%) and repeats of a player standing still; learns a class per player per night, since looks are only ever compared within one film where clothes stay the same; draws each batch from one night, a few players with four crops each, so players named a lot do not dominate; adds a term pushing apart the closest teammates of that night; and trains on shifted, rescaled and partly blanked crops. Measured on the small network on a CPU, trained on 11-11 and scored on 10-21 (97 tracks, 2026-12-04), none of it beat `v1` beyond the noise between seeds:

| Small network, train 11-11, score 10-21 | Right first |
|---|---|
| v1, seed 0 / seed 1 | 76% / 84% |
| v2 (all of it) | 73% |
| only the crop filtering | 79% |
| only the augmentation | 76% |
| only the one-night batches and teammate term | 78% |

Leaving two-person crops out of a track's look moved the same models by -4 to +3 points, so `tracker reid` still averages all of a track's crops. The per-night classes need two or more training nights to mean anything (the 11-9 video on hand is not the file that was tracked). Worth trying again with CLIP and several named nights, scored with `--holdout` and the sign-test gate: `scripts/reid-compare/run_recipes.sh` trains each recipe with several seeds on a rented GPU, fetching everything from Google Drive links, and compares them track by track. `v3` is `v2` with a centroid term (each crop pulled to the mean of its player's other crops in the batch) in place of the teammate term, after [Sports Re-ID](https://arxiv.org/abs/2206.02373): on SoccerNet, one-game batches plus a centroid loss gained about 10 points of mAP on ViT-B/16 and lost on CNNs, and the triplet term added nothing.

On CLIP (RTX 4090, 2026-12-05, `run_recipes.sh`, trained on the 7 other named films, scored on 10-21's 97 tracks), `v3` did clearly worse than `v1`:

| CLIP, train 7 films, score 10-21 | Right first | Surest 90% |
|---|---|---|
| v1 seed 0 / seed 1 | 87.6% / 90.7% | 96.6% / 95.4% |
| v3 seed 0 / seed 1 | 79.4% / 80.4% | 87.4% / 87.4% |

Track by track (a track counted right when most seeds got it), `v3` lost 12 that `v1` got right and won 1 back. The one-game batches and the centroid term that gained on SoccerNet cost 9 points here; `v1` stays the default. Seeds moved CLIP by 3 points, against 7 on the small network.

More training methods, `scripts/reid-compare/run_experiments.sh` (one rental, every film's crops cut once with `--cache`): the v3 parts one at a time on CLIP (`--recipe v1+night`, `v1+pk`, `v1+pk+centroid`, `v1+filter+occlude`); `--recipe pairs`, contrastive with no classifier, after CLIP-ReIdent; `--backbone clip-l`, CLIP ViT-L/14; and `--pseudo TEACHER.pt`, the training films' unnamed tracks a teacher model is sure of (`--pseudo-margin`) added as weak names. Also `--backbone siglip` (SigLIP ViT-B/16) and `--backbone dinov2` (DINOv2 ViT-B/14), other pretrained image towers through timm fine-tuned the same way (looks of method reid-clip; used as they come, SigLIP2 looks lost on the BBQ film, IMPOSSIBLE.md); and recipe part `attn` (`--recipe v1+attn`): after training, how to weigh a track's crops into its look is learned on the training films' named tracks (a weight from each crop's own look and how much another box covers it, starting from the plain mean; `fit_pool`), kept in the model (`pool`) and used by `tracker reid` and scoring; the held-out film is then scored both ways on the same network (`holdout_mean`, `pool_changed`).

Measured (RTX 4090, 2026-12-07, `run_experiments.sh`, one seed each, trained on the 7 other named films, scored on 10-21's 97 tracks; each compared with `base` track by track, one-sided sign test):

| Experiment | Right first | Surest 90% | Better / worse than base | p (better / worse) |
|---|---|---|---|---|
| base: CLIP, `v1` | 89.7% | 94.3% | – | – |
| attn: `v1+attn` | 89.7% | 95.4% | 1 / 1 | 0.75 / 0.75 |
| siglip: SigLIP, `v1` | 82.5% | 87.4% | 0 / 7 | 1.00 / 0.008 |
| dinov2: DINOv2, `v1` | 90.7% | 92.0% | 2 / 1 | 0.50 / 0.88 |
| night: `v1+night` | 84.5% | 89.7% | 1 / 6 | 0.99 / 0.062 |
| pk: `v1+pk` | 91.8% | 95.4% | 2 / 0 | 0.25 / 1.00 |
| centroid: `v1+pk+centroid` | 81.4% | 88.5% | 0 / 8 | 1.00 / 0.004 |
| filteroccl: `v1+filter+occlude` | 87.6% | 92.0% | 0 / 2 | 1.00 / 0.25 |
| pairs: `pairs` | 84.5% | 88.5% | 1 / 6 | 0.99 / 0.062 |
| pseudo: `v1`, teacher base (2,174 pseudo tracks) | 88.7% | 95.4% | 1 / 2 | 0.88 / 0.50 |
| large: CLIP ViT-L/14, `v1` | 88.7% | 93.1% | 0 / 1 | 1.00 / 0.50 |

Nothing beat `v1` on CLIP beyond seed noise (about 3 points): `pk` came closest (2 tracks better, none worse, p 0.25), and `dinov2` about matched base. SigLIP and the centroid term were clearly worse (p < 0.01), the per-night classes and `pairs` likely so (p 0.06): the centroid term accounts for most of what `v3` lost. The learned pooling (`attn`) changed 2 tracks against the plain mean on the same network, one each way, so it buys nothing here. ViT-L took 5.5 minutes an epoch against about 1.5 for ViT-B and did no better. Cutting every film's crops took about 15 minutes once, each ViT-B experiment 15 to 25 minutes; all 11 cost $2.01 on a $0.39/h rental. The planned BBQ test of `base` and `pk` (looks written into the BBQ result, then the naming check) was not run: the rental was stopped before it, so neither has a naming-check number yet.

Re-ranking the looks (k-reciprocal, Zhong et al. 2017, as in [CLIP-ReIdent](https://arxiv.org/abs/2303.11855)) or query expansion changed one track of 97 on 10-21 with the CLIP looks in use (87.6% to 88.7%), and nothing on the films the model trained on, so the app does not re-rank.

**CLIP backbone (`reid-clip`, better, GPU).** `tracker reid-train --backbone clip` fine-tunes CLIP ViT-B/16 (OpenAI weights through open_clip, MIT) on the same crops instead of training the small network from nothing; `tracker reid` then writes looks with method `reid-clip`, which the app reads with its own link numbers (`REID_CLIP_LOOKS` in `src/tracking/links.ts`). It needs a GPU and open_clip: `scripts/cuda.sh setup`, then `scripts/cuda.sh setup-clip` ([on Windows](#training-and-masks-on-windows)). On a rented RTX 4090, training on seven films (108,348 crops) took 17 minutes and writing looks into a film one to four. The model file is 170 MB.

Trained on the seven named films but 10-21 and scored on 10-21 (`scripts/reid-compare/run_clip.sh`, 2026-12-04, model a6cae25cee43): 88% of named tracks in later shots on the right player first, against 84% for the reid-cnn looks in use; 97% right on the 90% it is surest of, against 91%. The link numbers were fitted on 10-21 too (`scripts/reid-compare/fit_looks.py`), so a naming check on 10-21 now flatters them a little. The app picks the link numbers for `reid-cnn` (`REID_LOOKS` in `src/tracking/links.ts`).

What it bought on the 11-11 practice, trained on its first 13 shots and 11-9 and tested on the 14 shots after:
- Ranking players by look alone for a player's first track in a shot: right first 76% (63% for the colour look), in the top three 87% (79%).
- Naming replay of those shots (`scripts/replay-file.ts --from-shot 13`): sure suggestions accepted 52 of 207 tracks (13 with the colour look), 5 wrong (0). With the picker's three likely players, the share named in one click hardly moved (71% against 69%): the shortlist already made up most of the difference.

So it shows far more sure names on the boxes, at a few more wrong ones, for the same clicks. One night of names, one test: worth re-measuring with more named films before relying on it.

What the training reads from the export besides the names: names confirmed in Check names (`nameChecks`) count twice an ordinary name (`--confirmed-weight`), and "Not them" answers push those crops away from that player, also on tracks with no name. Players on screen together are kept apart by the training itself: every crop is told apart from every other named player.

**Test on a film it never saw.** A model scores far too well on films it learned from: with the colour looks the films score 58 to 79% right first, and 11-9 and 11-11, whose names trained the current model, 98% and 91%. So one film is held out of every training (10-21 from November 2026: 79% right first, 89% in the top three with the colour looks). The model keeps the SHA-256 of the videos it learned from, and `tracker reid` says `"trained_on_this_film": true` (with a warning) on any of them. After `tracker reid` on the held-out film and an upload, score its export:

```bash
npx tsx scripts/score-looks.ts NAMES.json   # right first, top three, mean rank, by look alone (leave one shot out)
```

**Pretrained backbones (2026-12-04).** `scripts/reid-compare/` fine-tunes three networks on the same named crops (11-9 and 11-11 only, 40,112 crops, 21 players) and scores them on 10-21, which no model trained on: ranking players by look for a track in a later shot, against the players' looks from earlier shots (on a rented RTX 4090, about 12 minutes for all three).

| Look | Trained on | First track of a player in a shot, right first (62) | Every named track, right first (97) | Right on the surest 75% / 90% |
| --- | --- | --- | --- | --- |
| Colour (`region-lab-lda`) | nothing | 79% | 74% | 89% / 78% |
| `reid-cnn` in use (small network) | 7 films | 90% | 84% | 96% / 91% |
| Small network | 2 films | 89% | 81% | 92% / 87% |
| ResNet-50 (ImageNet) | 2 films | 90% | 85% | 96% / 89% |
| CLIP ViT-B/16 (OpenAI) | 2 films | 94% | 91% | 99% / 93% |
| Small network | 7 films | 90% | 84% | 93% / 89% |
| CLIP ViT-B/16 (OpenAI) | 7 films (108,158 crops, 23 players) | 95% | 90% | 99% / 92% |

CLIP fine-tuned on two films beats the model in use trained on seven, and training it on all seven named films (10-26 to 11-14 but 10-21, `run_all.sh`, about 25 minutes) holds it there: 90% right first on every named track against 84%, and 99% right on the three quarters it is surest of. More films did not move it further, so the gain is the pretrained backbone, not the data. The small network trained the same way lands on 84%, the number of the model in use, which checks the setup. Still one held-out film and 97 tracks (one track is about 1 point). CLIP's weights are MIT-licensed (open_clip). Rerun:

```bash
# on the GPU box, in one folder: the crops from earlier runs (crops-1109j.npz, crops-1111j.npz), 1021.webm, run1021/, names-1021.json
tracker/.venv/bin/python scripts/reid-compare/dump_crops.py run1021 1021.webm names-1021.json crops-1021.npz
python gpu_train2.py --train crops-1111j.npz crops-1109j.npz --test crops-1021.npz names-1021.json --color run1021/header.json --models small resnet50 clip
python eval_all.py small resnet50 clip
```

## Person outlines

With `[outlines]` on (the default), every detected box of a player also gets their outline, which the app draws
instead of the box ("Draw players as" in Player tracking; Boxes is still there). `outlines.py` cuts a square
crop around each box (1.35 times its height), runs RF-DETR Seg (`outlines.variant`, Apache-2.0 sizes only,
weights `rf-detr-seg-<variant>.pt` beside the detector's) on the batch of crops, and keeps the mask that best
fills the box. Crops show far-side players several times larger than whole tiles do, so their outlines follow
arms and legs. The mask edge is smoothed, then resampled to 32 points evenly along it, clockwise from the
top of the head, and stored on the box as base64 bytes relative to it (`outline` in tracking v1). The fixed
count and start let the app morph each outline into the next frame's while the video plays, and draw it as
a smooth curve.

It needs PyTorch on a GPU (ROCm or CUDA). On ONNX devices (DirectML, TensorRT, OpenVINO) and the CPU it is
skipped and the result has boxes only, unless `--set outlines.on_cpu=true` (slow: one model run per
player per tracked frame). Interpolated boxes carry no outline; the app borrows the track's nearest one.
The outlines are a second pass over the film once the people off the field are tagged, and those get none: a
track the coach brings back is drawn as a box. Films
tracked before this show boxes until they are tracked again.

## Devices and speed

Measured with `tracker bench` on the 45 s test clip (1080p, 28 tiles per frame), RF-DETR medium, on the RX 7800 XT under Windows:

| Device and runtime | Precision | Batch | ms per tile | ms per frame | Boxes vs FP32 |
| --- | --- | --- | --- | --- | --- |
| ROCm, PyTorch 2.9.1 | FP16 | 28 | 10.4 | 293 | all boxes with confidence 0.45 or more, 99.3% of all |
| ROCm, PyTorch 2.9.1 | FP32 | 28 | 40.3 | 1131 | reference |
| DirectML, ONNX Runtime 1.24 | FP32 | 28 | 20.3 | 570 | identical |
| CPU, ONNX Runtime 1.24 | FP32 | 1 | 108 | 3033 | identical |

At the default 15 Hz the whole pipeline runs about 4.9 times slower than real time on 1080p with FP16 (detection is most of it).
DirectML is the fallback if a driver update breaks AMD's PyTorch wheels.
The first GPU run compiles MIOpen kernels for a few minutes; they are cached under the tracker folder.

**Faster on the AMD GPU (to measure).** Three changes from the November 2026 speed research, none on by default until they are measured on real footage:

- `TORCH_ROCM_AOTRITON_ENABLE_EXPERIMENTAL=1` (environment): the fused attention kernels PyTorch keeps off for the RX 7000 series (it warns about it on every attention call; `detectors/rfdetr.py` silences the warning). Expected 10 to 30% less time per tile if the Windows wheel has the kernels for this card.
- `--set tiling.max_scale=1.33`: 18 tiles a 1080p frame instead of 28 (the tile count drops in steps; 1.35 to 1.40 still gives 24). Far players about 10% smaller, so check they are still found.
- `--set tracker.detect_every=2`: players detected on every second processed frame, the boxes between filled in from the tracks; the disc finder and camera motion still read every frame. About 1.8 times faster; more ID swaps in a fast stack is the risk.

To measure on the AMD PC, from PowerShell in the repo (`CLIP` a practice video, `T` a busy 2-minute window; run each line through `powershell -ExecutionPolicy Bypass -File` as above if scripts are blocked):

```powershell
# 1. Attention kernels: compare ms/tile of the fp16 rows, and their agreement column against the fp32 reference.
tracker\scripts\tracker.ps1 bench --video CLIP --frames 30 --devices rocm --precisions fp32,fp16 --batch-sizes 28
$env:TORCH_ROCM_AOTRITON_ENABLE_EXPERIMENTAL = '1'
tracker\scripts\tracker.ps1 bench --video CLIP --frames 30 --devices rocm --precisions fp32,fp16 --batch-sizes 28
# 2. Fewer tiles and frames: the same window three ways, then compare wall time and `quality` (track count, breaks).
tracker\scripts\tracker.ps1 track CLIP -o base --profile drone-night --start T --end T+120
tracker\scripts\tracker.ps1 track CLIP -o scale133 --profile drone-night --start T --end T+120 --set tiling.max_scale=1.33
tracker\scripts\tracker.ps1 track CLIP -o every2 --profile drone-night --start T --end T+120 --set tracker.detect_every=2
tracker\scripts\tracker.ps1 quality base\result.json.gz   # and the other two
```

Keep a change when its boxes agree (bench) or its tracks are not more broken (quality), and render a few seconds of a stack with `tracker render` to check by eye.

**TensorRT on an NVIDIA GPU (opt-in, untested on hardware so far).** `--device tensorrt` runs the exported ONNX model through ONNX Runtime's TensorRT provider with an FP16 engine built for this GPU, a whole frame of tiles (up to 32) per call. Install it with `tracker/scripts/cuda.sh setup-trt` after `setup` (Linux only here). The first run builds the engine (minutes) and caches it under `TRACKER_DATA_DIR/models/onnx/trt-cache/fp16`. TensorRT FP16 is often 2 to 4 times faster than PyTorch FP16 on small detectors, but DETR-style models have lost detections under it on some GPU and TensorRT versions (reported for a D-FINE model on an RTX 5090 with TensorRT 10.14), so it is never picked by `auto`.
Before tracking with it, compare its boxes with PyTorch's on real frames:

```bash
tracker/scripts/cuda.sh bench --video CLIP.mp4 --frames 30 --devices cuda,tensorrt --precisions fp32,fp16 --batch-sizes 28
```

The first FP32 row is the reference; use TensorRT only if its FP16 row keeps the boxes the reference has (the agreement column, as for ROCm FP16 above).

**OpenVINO on an Intel laptop (opt-in).** `--device openvino` runs the ONNX model through Intel's OpenVINO engine on the CPU, and `--device openvino-gpu` on the Intel integrated GPU, both through the `onnxruntime-ep-openvino` plugin, which loads into the installed ONNX Runtime instead of replacing it. On an Intel Windows laptop ONNX Runtime's own CPU provider measured 758 ms per tile and DirectML 1119 ms, so DirectML is no help there. The plugin is not in the lock file; `tracker.ps1` adds it when `FILM_ROOM_TRACKER_OPENVINO=1`. The GPU compiles the model on first use and caches it under `TRACKER_DATA_DIR/models/onnx/openvino-cache`. `openvino-gpu` counts as a graphics card for the tracking helper; `openvino` is a CPU and the helper refuses it. Compare both with the CPU provider before tracking with either:

```powershell
$env:FILM_ROOM_TRACKER_OPENVINO = '1'
powershell -ExecutionPolicy Bypass -File tracker\scripts\tracker.ps1 bench --video CLIP.mp4 --frames 10 --devices cpu,openvino,openvino-gpu --precisions fp32,fp16 --batch-sizes 1,16
```

Use the faster one only if its agreement column matches the CPU reference.

Measured on an Intel Windows laptop (10 frames of the 10/26 practice, 1080p, 28 tiles per frame):

| Device | Precision | Batch | ms per tile | ms per frame | Boxes vs CPU |
| --- | --- | --- | --- | --- | --- |
| CPU, ONNX Runtime 1.24.4 | FP32 | 1 | 757 | 21206 | reference |
| OpenVINO CPU | FP32 | 1 | 718 | 20097 | identical |
| OpenVINO Intel GPU | FP32 | 1 | 367 | 10271 | 99.4% of boxes with confidence 0.45 or more (best missed 0.53) |

The Intel GPU halves detection time. Its FP32 and FP16 rows gave identical boxes and speed, so the GPU probably computes in FP16 either way; treat its precision label as unverified.

### Training and masks on Windows

`tracker finetune`, `tracker reid-train --backbone clip` and `tracker masks` need packages the lock leaves out.
`scripts/cuda.sh` adds them on Linux; on a Windows PC with an NVIDIA card add them by hand after `tracker.ps1 doctor` works (the same packages, not yet run on Windows):

```powershell
$home_ = "$env:LOCALAPPDATA\film-room-tracker"
function Add-Package { & "$home_\tools\uv-0.13.6\uv.exe" pip install --python "$home_\venv\Scripts\python.exe" @args }
# tracker finetune
Add-Package 'rfdetr[train,loggers]==1.11.2' 'albumentations==2.0.8'
# tracker reid-train --backbone clip
Add-Package 'open_clip_torch==4.2.2' 'ftfy>=6.1' regex 'huggingface_hub>=0.24' 'timm>=1.0.15' safetensors
# tracker masks
Add-Package setuptools wheel 'hydra-core>=1.3.2' 'iopath>=0.1.10' 'tqdm>=4.66.1' 'pillow>=9.4.0'
$env:SAM2_BUILD_CUDA = '0'; Add-Package --no-build-isolation --no-deps 'sam2==1.1.0'
# Without this the next run removes them again.
$env:FILM_ROOM_TRACKER_NO_SYNC = '1'
```

Then run the command through `tracker.ps1` in the same window.

### Fine-tuning the detector

The pretrained RF-DETR has never seen night drone footage of ultimate. It can learn from frames the coach checked in the app: on the review screen, Name tab, **Train the detector**, pause on a frame (the panel suggests frames where tracks start, end or flicker mid-shot, spread over shots), **Check this frame**, drag a box around anyone without one, click boxes that are not people (or right-drag over several), Shift+click or Shift+drag anything too far or dark to tell (unsure), **Frame checked**. About 100 frames per night, a few from every shot, is a useful set. **Download labels** gives the file `tracker finetune` reads; it records each frame's shot.

On a machine with an NVIDIA GPU, after `scripts/cuda.sh setup` and then `scripts/cuda.sh train-setup` (RF-DETR's trainer and Albumentations, which tracking does not need; on Windows see [Training and masks on Windows](#training-and-masks-on-windows)), with the videos the films were tracked from:

```bash
tracker/scripts/cuda.sh finetune \
  --film 11-11.webm detector-labels-11-11.json \
  --film 11-18.webm detector-labels-11-18.json \
  --test 11-25.webm detector-labels-11-25.json \
  -o ~/film-room-detector
```

What it does (`finetune.py`):

- **Splits so the score means something.** Frames a second apart in one shot are near copies, so testing on shots the model trained on flatters it. The `--test` night (or, without it, the last `--film` when there are two or more) is never trained on. Training picks its best epoch, and the new detector's threshold is set, on whole shots held out of the training nights, never on the test frames. With a single night, whole shots are held out for the test and the report says the score is optimistic.
- **Trains on the tracker's own tiles,** at the profile's scale, keeping one in four tiles with nobody in them.
- **Learns nothing from unsure boxes:** a tile with one in it is left out of training, and a detection on one counts neither as a find nor as a false box.
- **Uses a small-data recipe:** RF-DETR's trainer from the pretrained weights, lr 5e-5 for the head and the encoder, an effective batch of 16, up to 80 epochs with early stopping (patience 15, ignoring the first 5), drop path 0.1, no expanded scale jitter, and photometric augmentation for stadium light and night video (brightness, contrast, gamma, noise, slight motion blur, recompression). `--epochs` and `--lr` change it.
- **Scores both detectors on the test night** at the same false boxes per frame (the old detector's at the profile threshold, matched on the held-out shots): share of people found, by player height (under 32, 32-48, 48-64, over 64 px), and a 95% interval for the gain from resampling shots.

The output folder holds the new `rf-detr-<variant>.pth`, `finetune.json` (one class, the person in slot 0, the suggested threshold, where it came from) and `eval.json`. A found box matches a checked person at IoU 0.5, or, for people under 48 px (where a few pixels between the coach's box and the detector's sink IoU), at IoU 0.3 or when it is centred on the person at a similar height. People shorter than the tracker's size filter keeps (`[filters] min_height_factor` of the smallest expected player) are not scored: the tracker drops them whatever the detector finds. Label consistently across nights: box everyone on or next to the field (bench included) and mark far background people (other fields) unsure, or a night full of tiny background people swamps the score.

`tracker detscore --film VIDEO LABELS -o DIR` scores a detector (the pretrained one, or `--models-dir`) on checked frames without training, under profile variants: by default the current settings, players drawn at 96 and 128 px on the tiles, and a looser aspect filter for sitting people (`--variant NAME key=value,...` for others). It prints recall by player height and false boxes per frame for each, and writes `missed-<variant>.jpg`, a sheet of the people each one missed, one row per height, to see whether misses are far players, the bench or something else before training at all.

Track with it only when the interval is above zero on a night it never saw: `TRACKER_DETECTOR_DIR=~/film-room-detector` with `--set detector.conf_threshold=<the suggested one>` (the ONNX and TensorRT caches for it are kept in that folder too). The fine-tuned weights come from Apache-2.0 RF-DETR weights and the coach's own labels, so they can be used like the pretrained ones.

## Sharing the GPU with Ollama

Ollama and the tracker share the same GPU.
With `TRACKER_GPU_SHARING=exclusive` (default), GPU work is coordinated through the same `TRACKER_DATA_DIR`; use that directory for the service and direct commands:

- GPU jobs, direct `track`, `bench`, and `doctor` (including the startup check) wait before allocating the detector when a lease is held or Ollama has a resident model (`GET /api/ps`).
  Tracking and benchmarks check leases between frames and poll Ollama at `TRACKER_OLLAMA_CHECK_SEC` intervals; jobs report `waiting_for_gpu` while blocked. `TRACKER_UNLOAD_OLLAMA=true` requests unloading instead of waiting for models to be removed manually. Explicit CPU work bypasses this gate.
- Before calling Ollama, take a lease with `POST /v1/gpu/lease` (`holder`, optional `ttl_sec` and `wait_sec`). Only start the request after `ready: true`, which means active GPU work has yielded and the lease is still current and unexpired. `ready: false` does not authorize GPU use.
  Finish within the lease lifetime (at most 5 minutes), then release it with `DELETE /v1/gpu/lease/{id}`. Requests that outlive a lease can overlap resumed tracking.
- Benchmark processing times exclude waits for GPU access. The service completes its startup device check before starting queued jobs.
- `/v1/health` reports `gpu_busy`, so the app can say "tracking is using the GPU" instead of queueing a hint.

With `shared`, both run at once and the tracker only logs that it is sharing: leases are still issued, with `ready: true` at once, but never pause tracking.

## Output

A succeeded job's folder holds `result.json.gz` (the whole document), `header.json` (everything but frames, plus a chunk list) and `chunks/NNNN.json.gz` (frames in 10 s windows).
The schema is defined once, in the app: `src/tracking/schema.ts`.
`npm run tracking:schema` exports it as JSON Schema into `src/film_room_tracker/schema/`, and the worker validates everything it writes against those files.
Shared fixtures in `tests/fixtures/schema/` are checked by both test suites.

- Times are seconds from the first frame of the file (from presentation timestamps), and YouTube time is `t + youtube_offset_sec`.
- Boxes are `[x, y, w, h]`, top-left, normalized 0 to 1 after rotation metadata; `video.width` and `video.height` are the upright size.
- Each track has an optional team estimate from torso colour (`A` lighter shirts, `B` darker, or `unknown`), always marked `estimate: true`.
  A track the colours leave without a team (too few torso samples, or `unknown`) takes the team whose mean look (`appearance`) is clearly nearer, by at least `teams.LOOKS_MARGIN`, at the lowest confidence (`teams.MIN_CONFIDENCE`). On the 10-26 and 11-9 practices, tracks that clear that margin matched their shirt-colour team 36 times out of 37 (leave-one-out); 8 tracks out of about 100 had no team.
- Short gaps inside a track are filled in and marked `interp: true` with `conf: null`.
- When the field filter ran, `pipeline.field_filter` holds its settings and how many tracks got each reason, and a suspected off-field track carries `off_field: {reason}` (see [Off-field people](#off-field-people)); without them the keys are absent.
- `pipeline.appearance` (on by default) says how each track's optional `appearance` was read: a 16-number `vector` for the whole track, `first` and `last` for its first and last 3 s, and `samples`; each chunk then has `thumbs`, a JPEG strip of three pictures of every track that starts in it (see [Appearance](#appearance)).
- When the job looked for the disc, `disc` lists its flights (see [Disc tracking](#disc-tracking-experimental)); without it the key is absent.
- `pipeline.camera_motion` (on by default, `[camera] enabled`) means every processed frame is listed, boxes or not, with `cam`: how the drone moved since the previous processed frame, as a homography on normalized coordinates (`src/film_room_tracker/camera.py`: the disc finder's optical flow, fitted with a homography because the field is a plane). It is null at the start of a shot and when the motion could not be measured. The app chains these to carry the coach's field anchor through a moving flight (README "Field mapping"). `--set camera.enabled=false` leaves it out.

## Choosing defaults

There is no hand-labelled ground truth for this footage yet, so HOTA, IDF1 and ID-switch counts cannot be computed honestly.
The defaults were chosen from the strongest evidence available:

- **FP16 vs FP32**: both precisions on the same frames, boxes matched one to one.
- **BoT-SORT vs ByteTrack, 15 vs 30 Hz**: the same clip through each, compared on proxies that do not need labels: tracks that start or end in the middle of the field (players do not appear or vanish there, so each one is a break or a swap), track lengths, and tracked boxes per frame against the people actually on screen, plus a look at the debug video in the clusters.

### Detecting every other frame at 30 fps

On recorded detections of 10-28's first 5 minutes (8,991 frames at 30 fps), scored against the coach's names with `tracker score-names`: tracking at 30 fps and running the detector on every frame gave identity F1 0.756, 51 switches, 4.19 tracks per named player-minute; every 2nd frame 0.785, 39 switches, 3.52 (purity 0.969 against 0.963, coverage 99.2% against 99.4%); every 3rd 0.746 (purity 0.923: swaps); every 4th 0.630. Between detections the tracker runs on its motion prediction, which seems to hold through a crowd better than a fresh, jittery box. `match_box_scale` 1.3 or 1.6 and a 4 s `track_buffer_sec` moved nothing beyond 1%.

`--set tracker.process_fps=30 --set tracker.detect_every=2` runs the detector as often as the 15 fps default, so it costs the same GPU time (more decoding and tracking on the CPU, and twice the frames in the result). Not yet the default: it was compared with 30 fps every frame, not with the 15 fps default, on one stretch of one film. Track the next film with it (`tracker agent --set ...` for Track this film) and compare its breaks and swaps with the others first.

### Venue matching

Anchors from a few frames of a film can map that film's other flights (`src/film_room_tracker/venue.py`). `tracker venue-save` makes a venue file from an anchor saved in the app (Field panel, Save as venue) and the video it was made on: the frame at 960 px, its frame-to-field mapping and the field size. `tracker venue-match RESULT VIDEO --venue FILE [--venue FILE...]` tries a frame every 3 s of each shot (at most 20, and a proposal per 150 s of a long shot) against each venue: SIFT features on the venue's field area only (lights and buildings are off the field's plane), a RANSAC homography, and two checks, 40 or more agreeing features and the paint lining up (correlation of a white top-hat of both pictures inside the field area, 0.3 or more). Upload its JSON in the app, check each proposal's lines and accept it.

On the 10-26 clip (46 s, one flight), with the first frame as the venue: frames 5 to 15 s later matched within 1 to 3 px of the recorded camera motion at 1080p, and frames 25 to 45 s later lined up better than the chained motion did (paint correlation 0.68 to 0.72 against 0.52 to 0.56): 25 s of chaining drifts several pixels and a direct match does not. One frame, mid-turn, found 21 features and 0.03 correlation and was refused. Across nights it does not work at this venue (November 2026): three cone anchors of 10-28 matched 14 of 10-28's 26 stretches, but 0 of 13 on 10-21 and 0 of 15 on 10-26, and on the 10-26 clip every frame found only 4 to 7 agreeing features (noise). The ground's texture (wear, cones, bags, shadows) changes from night to night, the night paint is too faint to carry a match, and the drone's views differ a lot. Use it within one film: anchor two or three frames of it and match that film.

### Tuning on the coach's names

`tracker score-names RESULT NAMED_RESULT NAMES.json` scores a run against the names the coach gave on another run of the same video (`src/film_room_tracker/score_names.py`): named boxes matched frame by frame, so a swap the coach fixed counts as the right answer. It reports coverage (named boxes found at all: read it first), identity F1 per shot, switches of a named player's track within a shot, tracks per minute of named player, and purity. A player named on two boxes at once is left out of that frame. The 10-28 run scored against itself: coverage 1.0, IDF1 0.91, 13 switches, 2.4 tracks per player-minute.

To sweep tracker settings without the detector, record one film's detections at 30 fps once (`TRACKER_RECORD_DETECTIONS=rec.pkl tracker track VIDEO -o base --set tracker.process_fps=30`), then replay variants on any CPU (`TRACKER_REPLAY_DETECTIONS=rec.pkl`, with `--set tracker.match_box_scale=1.3` and the like; `detcache.py` says how a 30 fps recording replays at 15 fps) and score each against the film's names. Use a film other than the held-out test film.

### Results on the test clip

The test clip is 45 s of the 10-26 practice file (source time 14:59 to 15:44, 1080p, 674 frames at 15 Hz).
It holds a tight stack, a spread, a hard cut between two drone flights at 21.2 s, a pull line-up, far players at 13 to 30 px, and a sideline bench.
"Player-sized breaks" counts tracks that start or end in the middle of the field on boxes at least the profile's smallest player height, away from the frame edge and from scene cuts.

| Run | GPU wall time | Tracks | 5 s or longer | Median track | Boxes per frame | Mid-field starts / ends | Player-sized breaks |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **BoT-SORT, 15 Hz, FP16, match IoU 0.1 (default)** | 219 s | 47 | 37 | 21.1 s | 17.4 | 13 / 13 | **3** |
| BoT-SORT, 15 Hz, FP16, library default matching | 207 s | 54 | 42 | 18.7 s | 17.5 | 21 / 21 | 17 |
| same, FP32 | 772 s | 54 | 42 | 19.0 s | 17.5 | 21 / 21 | 16 |
| same, 30 Hz | 410 s | 58 | 40 | 15.6 s | 17.4 | 25 / 22 | 12 |
| same, without camera-motion compensation | 205 s | 58 | 43 | 15.7 s | 17.5 | 25 / 24 | 26 |
| ByteTrack, 15 Hz, FP16 | 209 s | 54 | 45 | 21.0 s | 19.4 | 20 / 14 | 10 |
| ByteTrack, 30 Hz, FP16 | 407 s | 52 | 42 | 21.1 s | 19.4 | 17 / 10 | 5 |

What settled each default:

- **FP16.** On the same 40 frames FP16 kept every FP32 box with confidence 0.45 or more (the boxes that start and carry tracks), 99.3% of all boxes, at mean IoU 0.996; the few it missed all scored 0.23 or less, next to the 0.2 threshold.
  Tracking results were the same (54 tracks, 16 vs 17 breaks) and FP16 is 3.7 times faster.
- **BoT-SORT, with a looser match.** BoT-SORT's own first-match threshold (0.2, IoU times confidence) dropped small, fast players between 15 Hz frames; at 0.1 it had the fewest breaks of any run and no extra boxes.
  Its camera-motion compensation matters (turning it off made breaks worse, 26).
  ByteTrack also kept more boxes per frame (19.4), and the extras were mostly junk: lights or passers-by on the road far off the field and partial boxes on a player's upper body.
  In the stack, on stills every 0.3 to 1 s from 3 to 8 s, the default kept each player's ID, including the dark-shirt player who was split into two tracks with the library default.
  That is a spot check, not a frame-by-frame review.
- **15 Hz.** 30 Hz halves throughput for less than the matching change gained.
- **Medium detector, tile scale 1.48 for this 1080p footage.** Not re-tuned in this step; RF-DETR medium was the approved default.

**Checked again on clean footage (11-9 practice, 0:16 to 0:28 of the YouTube WebM, 15 Hz, recorded detections replayed).**
Proxies: on-field tracks, tracks under 3 s, tracks of 10 s or more, and jumps (a box's feet moving more than 0.6 box heights in one 15 Hz frame after the drone's recorded motion is taken out, which a player cannot do).

| Run | On-field tracks | Under 3 s | 10 s or longer | Jumps |
| --- | --- | --- | --- | --- |
| **Default** | 28 | 2 | 17 | 5 |
| `track_buffer_sec` 1 / 4 | 28 / 28 | 2 / 2 | 18 / 17 | 7 / 5 |
| Activation thresholds 0.35 / 0.55 | 33 / 27 | 5 / 4 | 16 / 17 | 9 / 5 |
| `min_match_iou` 0.2 / 0.5 | 30 / 51 | 3 / 35 | 12 / 1 | 5 / 0 |
| `minimum_consecutive_frames` 1 / 3 | 30 / 28 | 3 / 3 | 13 / 17 | 5 / 5 |
| Stitching 3 s, 2.5 box heights | 28 | 2 | 17 | 5 |
| ByteTrack | 34 | 10 | 9 | 25 |
| Without camera-motion compensation | 37 | 12 | 7 | 18 |

Nothing beat the defaults, so they stay. Twelve seconds of one practice is a small sample. Proxies stand in for labels until the coach names players, after which the app's `npm run tracking:score` (README "Scoring the tracking") counts breaks and swaps against those names.

A hand-labelled test clip (for HOTA, IDF1 and ID-switch counts with `trackers eval`) is the next step for tuning beyond this.

### One player boxed twice

Mid-stride the detector sometimes draws two boxes on one player, a narrow one and a wide one, for a few frames.
The tracker then keeps the old track on one box, starts a new track on the other, and the old one dies, so one player becomes two tracks.
Stitching joins such a pair when the new track starts at most `postprocess.stitch_max_overlap_sec` (0.4 s, 0 turns it off) before the old one ends and, over the frames they share, the smaller box lies on average 80% inside the other (never under 60%), with the usual size and shirt checks and ambiguity rule.
On the night clip at 7:58 this made one track of a player who had been two (15 tracks to 14, and never more than the 14 people on the field in a frame).

### CLIP-assisted tracklet linking (opt-in)

`tracker reid` can add a learned CLIP look to every track after detection and tracking finish. Then
`tracker stitch-looks RESULT -o NEW_RESULT` joins short, same-shot fragments when their boxes can continue
through the gap and the old track's end look matches the new track's start look. It uses the existing
unambiguous-motion rule, skips off-field tracks, and is limited to `reid-clip` results. Tracks with confident
but nearly identical-looking opposing shirt groups are left split; when both shirt estimates are weak, the
motion gate tightens. The source folder is never changed. The new folder includes `track-id-map.json` so
names from old IDs can be carried over or scored:

```bash
tracker reid out/practice --video practice.mp4 --model reid-clip.pt -o out/practice-clip
tracker stitch-looks out/practice-clip -o out/practice-linked
tracker score-names out/practice-linked out/practice-clip naming.json
```

**Measured on the saved CLIP runs for all eight practices** (no detector or GPU rerun). The 3 s gap,
1.5 box-height motion gate and 0.35 CLIP distance were evaluated against coach time-ranged names.
Confident opposing shirt groups veto near-identical looks (distance at most 0.20); if both shirt estimates
are below 0.30 confidence, the motion gate tightens to 0.30 box heights.

| Film | IDF1 before → after | Switches before → after | Tracks per named player-minute before → after | Purity before → after |
| --- | ---: | ---: | ---: | ---: |
| 10-21 | 0.8286 → 0.8376 | 32 → 31 | 1.588 → 1.573 | 1.0000 → 1.0000 |
| 10-26 | 0.8695 → 0.8859 | 46 → 42 | 1.152 → 1.107 | 0.9881 → 0.9881 |
| 10-28 | 0.8129 → 0.8232 | 47 → 43 | 1.797 → 1.756 | 1.0000 → 1.0000 |
| 11-02 | 0.7640 → 0.7767 | 141 → 134 | 1.853 → 1.810 | 0.9788 → 0.9788 |
| 11-04 | 0.8118 → 0.8228 | 72 → 68 | 2.411 → 2.356 | 1.0000 → 1.0000 |
| 11-09 | 0.6617 → 0.6683 | 148 → 143 | 2.254 → 2.216 | 1.0000 → 1.0000 |
| 11-11 | 0.7060 → 0.7110 | 417 → 413 | 2.854 → 2.838 | 0.9471 → 0.9471 |
| 11-14 | 0.8079 → 0.8158 | 79 → 74 | 1.784 → 1.744 | 1.0000 → 1.0000 |
| **Mean / total** | **0.7828 → 0.7927** | **982 → 948** | **1.962 → 1.925** | — |

At four-decimal precision, named-track purity did not fall on any film. One 10-26 link included three
frames labelled as a second player; it did not change the reported purity. This is an offline evaluation on
these eight exports, not a blind future-season test. Linking changes track IDs, so use the sidecar map when
carrying names forward. The default tracking and app flows do not apply it automatically.

### Crossings

When one player passes in front of another the tracker can hand each ID to the other player, and a name given before the crossing carries on to the wrong person.
`crossings.py` handles this in two steps.

**Different shirts: swapped back.** A cutter and their defender cross most, and they wear different shirts.
Before stitching, each crossing of two tracks whose torso colours are at least 25 CIELAB units apart is checked: when each torso in the 2 s after is at least 3 times nearer the other's shirt than its own, the two tracks exchange everything after the moment the shirts changed over.
Both players must be seen after the crossing.
When one is lost in it nothing is swapped: going by the one shirt left was wrong 2 times in 4 on film it had not seen (`IMPOSSIBLE.md`).
The log says how many were swapped back.

On two minutes of the 10-28 night practice, which it was tuned on, and two minutes of a daylight game, both against identities labelled by eye:

| | 10-28 practice (tuned on) | Daylight game |
|---|---|---|
| Tracks per player-minute | 5.67 to 5.25 | 2.22, no change |
| Times a player changed track | 58 to 48 | 19, no change |
| Median unbroken stretch | 8.2 s to 9.3 s | 16.8 s, no change |
| Tracks holding two or more players | 26 to 23 | 7, no change |
| Exchanges, right / wrong by eye | 4 / 0 | none made |

On film not looked at before the rule was final, it made 2 exchanges in two minutes of the practice (900 to 1020 s), both right, and none in 90 s of the game (1200 to 1290 s).
So it is worth something at a practice where the tracker swaps often, and nothing at that game.

**Anything else: cut.** After stitching, the same file finds every pair of tracks whose boxes overlapped (30% of the smaller box, 0.2 s or more) and came apart, and compares how each looked over the 3 s before and after (the appearance samples already taken, no second pass over the video). If each looks more like the other's earlier self (the swapped pairing at least 25% closer), both tracks are cut at the end of the crossing, and the app suggests names for the new pieces. Cutting is safe whichever way the truth goes; these looks are too weak to swap the tails back on, so that is left to the coach (Swap here, and the app's Crossings list).
`[postprocess] split_crossings = false` turns both off; the header's `stats.crossing_splits` counts the cuts. Swapping back needs `[teams]`, cutting needs `[appearance]`.

### Masks at crossings (experimental)

`tracker masks` (`masks.py`) follows Holmberg, "Selective Mask Propagation for Multi-Object Tracking" (arXiv 2606.13033): the box tracker is right most of the time, so a video segmentation model (SAM 2.1, Apache-2.0) runs only where identity is in doubt, and its answer is used only when it confidently contradicts the tracker. It runs on a finished result and its video, like `looks`, and writes a new folder.

- **Windows.** BoT-SORT's matching costs are not kept, so doubt is read from the boxes: a track ending away from the frame edge with another starting within 3 s and 5 player heights (gap: a tracker break, or a cut from Crossings or Shirt switches above), and with `--near` also two tracks' box centres within 0.5 heights. Events sharing a track join into windows of at most 10 s, never across a scene cut.
- **Masks.** Each window is cropped from the full-resolution frames around its players and scaled so a player is about 96 px tall (a 4K frame shrunk to SAM's 1024 px input leaves players a few pixels). SAM is seeded with each track's box at the last frame within 2 s before the window where the box overlaps no other, and followed to 1 s after it.
- **Decision.** A seed is sure when, in each of the last 3 frames, one box holds at least half its mask, no other box more than 20%, and the mask's size is sane. A sure mask that ends on another track claims that track's boxes from where it settled there. Claims are applied only when every frame still has each id at most once: two continuing tracks swapped back, or a cut tail joined back to its head. Unsure, empty or clashing masks change nothing.
- **Afterwards.** Appearance and thumbnails are read again for the changed result when it had them. `masks.json` lists every window, its seeds, where each mask landed and the outcome (`clean`, `swap`, `unsure`, `conflict`, `no-clear-seed`, `too-long`, `too-wide`).

Setup on an NVIDIA machine: `scripts/cuda.sh setup`, then `scripts/cuda.sh setup-masks` (SAM 2.1 built against the CUDA torch, without its optional CUDA extension); checkpoints download into `models/sam2` on first use. On Windows see [Training and masks on Windows](#training-and-masks-on-windows). Untested on ROCm. `scripts/masks-test.sh RESULT VIDEO NAMES.json` does the setup, a 20-window look, the whole film and `score-names` before and after in one go.

```bash
tracker masks out/practice --video practice.mp4 -o out/practice-masks --max-windows 50   # a quick look
tracker score-names out/practice-masks out/practice naming.json                      # against the coach's names
```

What it can reach, from the coach's names on 10-21 (run1021, 915 tracks, 115 named; boxes only, no model run yet): of 99 places a named player moves to a new track, about 65 are across a scene cut and 14 more are gaps over 3 s, which masks cannot follow. That leaves 17 breaks within a shot under 3 s, and none of the named tracks holds two players (no swap inside a track). Gap windows reach 12 of the 17 with the head track seeded (6 with the first settings, 1.5 s and 3 heights), in 268 windows and about 11,000 model frames, against 12,110 tracked frames in the film. Near windows (`--near`) added 38,000 model frames and none of the 17.

Measured once on 10-21 with SAM 2.1 small on an RTX 4090 (11 minutes): IDF1 0.828 to 0.856, but switches 30 to 37 and purity 1.000 to 0.990. Of the changes that touch named tracks, 8 joined the right player and 4 the wrong one, so it does not ship as is (`IMPOSSIBLE.md`). With a looks check (within 4.0) and new tracks joining from their first box, the 10-21 replay looked clean, but on 11-11, a film it was not shaped on, it joined 16 right and 15 wrong (IDF1 0.721 to 0.730, switches 341 to 349, purity 0.936 to 0.923): teammates' looks do not separate. Off the table until something tells teammates apart. A fix here moves at most about a sixth of the coach's re-naming on that film; cuts and long gaps are the rest.

### Shirt switches (games)

In a game the teams wear different jerseys, so a track whose torso colour switches from one team's shirt to the other's has two people in it: the tracker handed an ID over, often while one player was hidden behind the other, so the crossing check above never sees two boxes come apart.
With `--set postprocess.split_shirt_switches=true` (`shirts.py`), every torso sample is given the nearer of the film's two shirt colours (samples too close to call are left out), and a track is cut between two stretches of at least 1 s and 5 samples on different teams; shorter flickers (an arm, a shadow, someone in front) are ignored. Nothing happens when the two shirt colours are less than 25 CIELAB units apart.
Off by default: at a practice the two "teams" are whatever people wear, and night lights shift colours.

### Known weaknesses on this footage

- **Hard cuts.** The file joins several drone flights. At a cut every track ends and new IDs start, so the coach labels players again in each flight.
  Before cut detection, two IDs jumped onto other players at the cut.
- **Non-players are tracked.** About 17 boxes per frame for 14 players: the sideline bench, people on the far field and the road are people too.
  The tracker tags the ones it suspects and the app hides them until the coach restores them ([Off-field people](#off-field-people)); a standing spectator at the players' depth is not suspected.
  The field polygon (`--roi`) removes anything outside it, but it is per video because the drone moves.
- **Far players.** At 13 to 30 px tall (far end of the field, high passes) detections flicker, and most remaining mid-field breaks are these.
- **Tight stacks and marks.** Same-team players a few pixels apart have no cue to tell them apart.
  The spot check of this clip's stack showed no swap, but ID swaps in clusters remain the main risk.
  Labels in the app will be time-ranged so a swap can be split.
- **Team estimate.** Under these lights the two shirt groups are only about 38 Lab units apart, and torso colour is unreliable while a player is bent over or overlapping someone.
  One dark-shirt player was estimated as the lighter group during a dive, which also stopped an otherwise good stitch (a break is preferred to a swap).
  Bench and spectators get a group too. Group A is the lighter shirts, B the darker; it is always an estimate.
- **Occasional partial boxes.** A second, smaller box on a player's upper body appears now and then, mostly with ByteTrack.
- **Shadows and glare.** No shadow or light-tower false positives were seen on this clip; the shape filter rejects boxes that lie flat.
- **No ground truth yet.** Every figure above is a proxy or a visual check, not an accuracy score.
- **Speed.** About 4.9 times slower than real time on the RX 7800 XT for 1080p at 15 Hz (219 s for 45 s), so the 23-minute practice file takes about 1 h 50 min and a 60-minute game about 4.9 h.

## Disc tracking (experimental)

Off by default, because the original brief left the disc out as not reliably visible.
Turn it on per job with `--set disc.enabled=true` (on `submit`, `track` or the job API's `overrides`). The app shows the flights and drafts clips from them (app README, "Player tracking").
It looks at 30 frames a second (`disc.fps`), twice as often as players are tracked, in its own pass over the video after tracking, on the CPU.
Several frames are looked at side by side (`disc.find_all`), which gives the same result as one at a time: about 30 to 60 seconds per minute of 1080p film on a 6-core Ryzen 5 9600X that was also busy with other work, look back at releases included.
In the app it is the **Include throws** checkbox on Track this film (the helper turns this on for that request).
Measured cost of a whole film with it on: not yet measured (to be recorded after the 11-11 practice run).

How it works (`src/film_room_tracker/disc.py`):

1. Each frame (30 a second, `disc.fps`) is compared with the one a fifteenth of a second before it (`disc.compare_sec`, the gap the thresholds below were tuned at) after warping it to cancel the drone's motion (sparse optical flow and a partial affine fit). Frames between tracked ones use the player boxes of the tracked frames on both sides. The whole frame is used, also at 4K (`disc.full_resolution`).
2. Pixels that got brighter by at least `min_rise` than the brightest pixel within `align_slack_px` in the previous frame, and are now bright, form blobs. A flying disc moves far enough between processed frames to show up as one compact blob where it is now; lines, lights and anyone standing still cancel out, even when the motion estimate is a pixel or two off.
3. A blob is a candidate when it is disc-sized and bright, outside every player box grown by `box_margin` (white shoes and shirts move too), not in a cluster of change that the players do not explain, and inside the field polygon when the job has one.
4. After the run, candidates are chained with a constant-velocity prediction, chains broken for up to 0.6 s (behind a player) are joined, and only chains that are long, fast, dense and straight enough are kept as flights.
   A burst of overlapping flights (more than `max_concurrent_flights` at once) is the background during a camera move the motion estimate could not follow, and is dropped.
5. A flight that rides along with one player is dropped (`rider_*`): when the drone follows runners, a leg or a white shoe can streak straight and fast with them, and a held disc moves with its holder. A real disc moves relative to every player box.
6. Each flight is followed back through the pixels to the release (below), and the player tracks around it are ranked as the thrower.
   The same careful look (`disc.extend_search`) also walks forward from the flight's last point toward the catch (up to `disc.extend_max_sec`) and fills frames inside the flight that have no point, without the player-box mask but only within `release_gate_px` of where the flight puts the disc: a flight no longer ends where the disc first nears a player.
   On the real 15:05 throw (`tests/fixtures/disc/real-1505/`) looking at every frame doubles its sightings (22 to 44) with the same release, thrower and receiver; the clip ends at the catch, so the forward walk adds nothing there.
   The receiver is the player track closest to the path traced forward from where the flight ends (0.5 s), within 0.75 box heights.

In the result, `disc.flights` holds normalized centre points (gaps filled in and marked `interp: true`), the mean speed in frame heights per second, and `thrower_track_id` and `receiver_track_id` (or null), every flight marked `estimate: true`.
A flight may also carry `thrower_candidates` (up to three `{track_id, p}`, most likely first; the first is `thrower_track_id`) and `release` (`{t, xy}`, where the disc left the hand).
Both are optional additions to `tracking-v1`: results from before them stay valid, and the app shows the candidates only when they are there.
`disc.params` records every setting used.

### Who threw it: following the flight back to the release

The finder only keeps blobs outside every player box, so a flight starts after the disc has cleared the thrower and whoever stands next to the release.
Its first point therefore sits just past the marker, and "the track closest to the start of the path" names the marker (it did on the 15:05 throw of the test clip).
Box geometry alone cannot fix that: the marker is nearer the path than the thrower, and the evidence is in the pixels before the first point.

So `release.py` takes a second, short look (`disc.release_search`, on whenever the disc is): for each flight it decodes the 0.8 s or so before the first point (seeking to it, so a long file costs about 30 short decodes for 30 flights) and walks backward in time.
At each processed frame it accepts the newly bright blob nearest the straight-line prediction, using lower thresholds than the finder (`release_min_rise` 12, `release_min_luma` 100, blobs of 2 to 150 px) and no player-box mask.
A blob counts only within `release_gate_px` (10 px at 1080p) of the prediction, heading the way the flight does (cosine of at least `release_min_cos`) and at least `release_min_speed_ratio` as fast.
The walk stops after `release_max_misses` frames in a row without one, at a scene cut, or after `release_max_sec`.
The farthest point back is the `release`.
The release is not the earliest blob as found: a forward and backward (Rauch-Tung-Striebel) constant-velocity smoother runs over the walked-back points and the flight's first six, and the release takes the smoothed position at that time (`smoothed_release`). On simulated 15 Hz flights with 3 px of blob noise this cuts the release's error by about 30% (3.6 to 2.6 px) and costs 3% on flights curving far harder than a disc does; it is not yet checked against hand-marked releases.

`assign_owners` then gives each track whose box is within `owner_max_dist_box_h` of the release a likelihood: a Gaussian of its distance in box heights (`owner_reach_sigma_box_h`), against a phantom "nobody" track `owner_none_box_h` away.
The previous flight's receiver counts `owner_chain_gain` times as likely when that flight ended under `owner_chain_max_sec` earlier (whoever just caught it throws next: on the test clip track 9 catches at 7.3 s and throws at 9.7 s).
`p` is a track's share of the total, so it is a rough confidence, not calibrated odds.
The team estimate is deliberately not used: on this footage it follows lighting and distance, not shirts.
When the walk finds nothing, or nobody stands near where it ended, the path traced back 0.5 s from the first point decides, as before.

What it was tested on, and what that means: the rule was tuned on two throws of the test clip and checked on 19 more from the whole practice, with thrower and receiver read off video by eye (not by the coach).
It named the right thrower in 16 of those 19 (the old rule: 13), and in 10 of 11 where the labels were clear (old: 7).
It fixed the marker case four times and broke one, where the marker stood behind the thrower and the walk overshot onto them.
Receivers were not changed: nothing tried beat the old rule (9 of 11).
Treat the first candidate as a good suggestion, not a fact, which is why the app always shows the other candidates next to it and the coach picks.
`tests/fixtures/disc/real-1505/` holds the real 15:05 throw (see its README) and checks that the thrower is track 14 with the marker, track 12, as runner-up.

### What the defaults rest on

They were measured on the 10-26 practice as uploaded to YouTube (a 1080p re-encode), with a browser prototype of the same method, not on the original file:

- The disc was visible in 14 of 15 throws checked frame by frame, in open grass and in traffic, including in a marked thrower's hand and at a catch.
  The exception was faint while the drone moved.
- A flying disc is a white blur of roughly 10 to 60 pixels, at grey levels of about 140 to 210 against grass around 100 to 130.
- Cars on the far road move about 70 to 90 px/s; a disc on the far side moves at 200 px/s or more, hence `min_speed_px_s = 150`.
- The drone was moving during about 40% of the video, which is why camera-motion compensation is on.

Every setting is in `DiscSection` (`src/film_room_tracker/profiles.py`) and can be changed per job with `--set disc.<name>=<value>`.
Pixel sizes and speeds are at the profile's reference height and scale with the frame height.

### Test on the night drone footage

On 14:59 to 15:45 of the 10-26 practice, captured from the YouTube copy at 15 frames per second (the original file was not available):

| Setting | Throws found | False flights |
| --- | --- | --- |
| Player boxes from the RX 7800 XT run (first 10 s, which hold two throws) | 2 of 2 (15:05.1 to 15:06.4, 15:08.8 to 15:09.6) | 0 |
| No player boxes, all 46 s | 1 of 2 (the 15:08 pass is lost next to the players) | 1 (a white object at the frame edge while the drone moved) |
| No player boxes, all 46 s, before `align_slack_px`, box-aware isolation and the burst filter | 1 of 2 | 17 (lights off the field, white shirts) |

On the whole video (23 minutes, no player boxes, every reported flight checked by eye):

| Version | Real throws reported | False flights |
| --- | --- | --- |
| Before the flight-level checks | 27 | 53 |
| With `min_flight_area_px`, the moving-camera check and `max_speed_px_s = 1200` | 24 | 7 |

The false flights were blurred grass while the drone moved fast, and lights or reflections along the frame edge during pans. The three real throws lost were faint ones caught mid-pan.
These checks were tuned on this same video, so expect a little worse on another one.
Throws the finder never reported at all are not counted; checks by eye found three of them in 15:00 to 18:00, all right next to players, which player boxes help with.

The receiver of the 15:05 throw (track 9) is the thrower of the 15:08 pass, as it should be.
The 15:05 thrower came out as the marker (track 12), not the thrower in the red shirt (track 14): the release is next to the marker.
Two throws is a small sample; the 45 s test clip from the original file, run through the whole worker, is the next check.

On 0:16 to 0:28 of the 11-9 practice (the YouTube WebM, clean 30 fps, tracked at 15 Hz on the CPU), every throw marked by eye:

| Throw | Found | Thrower | Receiver |
| --- | --- | --- | --- |
| 0:16.5, short backhand past the mark | No (4 sightings outside boxes) | | |
| 0:22.4, low pass | Yes, after the size growth (before it, never a candidate) | Right (only candidate) | Right |
| 0:26.7, longer pass | Yes | Right (first of 2) | Wrong: the defender laying out was closer; the tracks of the receiver and that defender had also swapped at 0:22.7 |

So 2 of 3 found and no false flights left; the rider check dropped 5 false ones (a runner's shoes or legs while the drone panned), each checked by eye.

The next 30 s (0:28 to 0:58: the end of that point, a cut, a drill and the start of another point) holds 3 clear throws:

| Throw | Found | Thrower | Receiver |
| --- | --- | --- | --- |
| 0:30.6, high pass over a defender | No: the disc, big and near the drone, was a candidate in only 7 of 15 frames | | |
| 0:47.4, drill throw that lands and rolls | Only with `min_flight_sec` 0.25 (5 sightings over 0.27 s) | Right (first of 2) | None (incomplete) |
| 0:56.4 | Yes | Second of 2 (the marker ranked first) | Wrong (the receiver was further than the closest player) |

Two more were unclear by eye (a hand-off or an ID swap at 0:33.3, and a catch from a thrower off the frame at 0:41.5) and are not counted.
Over both stretches: 4 of 6 clear throws found, no false flights, the right thrower first in 3 of 4, the right receiver in 1 of the 3 caught. Receivers (still the closest box at the end of the flight) are the weak part.

### Known weaknesses

- **Not yet run on the original file or through the whole worker.** The numbers above come from a capture of the YouTube copy, with the worker's own player boxes for 10 s of it.
- **Drone footage only.** On a hand-held sideline phone video (Apr 26 game, 12 s, 1080p) every flight it reported was background during a pan: the camera's motion is not a flat shift there, because near and far things move differently. The burst filter cut those from 28 to 5, but none were the disc.
- **The disc in a hand is not tracked.** It sits inside a player box, so a flight starts just after the release and ends at the catch.
- **The receiver is the closest box.** A defender who is closer than the receiver gets named instead.
  The thrower is ranked from the release (above), but a release the walk overshoots (a marker behind the thrower) or that it never finds still names the wrong track, hence the candidate list.
- **Sunlit grass.** The brightness thresholds were set on night footage. For day film, try `disc.min_contrast` (a pixel must be that many grey levels brighter than the ground around it, off by default) with a lower `disc.min_luma`, and score the values with `tracker disc-score` before keeping them.
- **High throws can leave the field polygon** in the image. `--set disc.use_roi=false` looks everywhere, at the cost of flights from cars and passers-by.
- **Frames where the drone's motion cannot be estimated** (fast pans, too few features) produce noise; frames with more than `max_candidates_per_frame` candidates are skipped.
- **Short throws are dropped.** A flight needs 5 sightings over 0.25 s (at 30 a second since `disc.fps`; it was 15), outside player boxes (0.3 s until the 11-9 check below, which asked for a sixth sighting). A short pass that goes past the mark is hidden for part of its flight: the 3-to-6 backhand at 0:16.5 on the 11-9 practice was seen in only 4 frames.
- **Near players, the disc is bigger.** The size limits (`max_area_px`, `max_side_px`) are for the profile's typical player height and grow with the height of the players at the blob's row, up to `max_size_growth` times. Without that, the 11-9 practice's near disc streak (32 to 39 px long, 150 px in area, beside players 2.5 times the night profile's typical height) was never a candidate.
- **Stuttering files.** A screen capture or re-encode that repeats frames (the 10-26 file is 30 fps nominal with about 6 distinct frames a second) leaves the disc too far apart between real frames to link: `tracker throws` found 0 flights there. The finder skips a frame that repeats the previous one (at most 2 pixels differ by more than 25 grey levels), so repeats no longer break chains, and both commands log the count and warn when over a third of frames repeat. Track the original drone file instead.
- **White shoes and shirts of players the detector missed** can pass for a disc for a frame or two; straight-line linking rejects most of them.

### Measuring the finder: labels and a score

`tracker disc-label` opens a window on the original video file and walks through a stretch of it (at most 5 minutes at a time, every second frame by default):
left click where the disc is in the air, right click where it is in a hand or on the ground, `n` for no disc (`N` for the next second at once), `h` for in the air but not visible; the wheel zooms around the pointer, `a`/`d` or the arrow keys go back and on, `x` clears a frame, `q` saves and closes.
Every change is saved to the label file at once, and opening the same file again carries on where it stopped.

```bash
tracker disc-label game.mp4 -o game-disc.json --start 900 --end 1020
tracker throws RESULT_DIR --video game.mp4 --set disc.<name>=<value>   # try a setting
tracker disc-score RESULT_DIR game-disc.json                          # how it did
```

`tracker disc-score` reports, over the labelled stretch (`src/film_room_tracker/disc_eval.py`):
throws found (a run of in-the-air frames, found with 3 hits or half of its frames), recall (the share of in-the-air frames where a flight is within 1.2% of the frame height of the click, 13 px at 1080p), precision (the share of the flight positions reported on labelled frames that are right), and false flights per minute, with the times of the throws missed and the ids of the false flights.
A label file belongs to one file (its SHA-256 is recorded) and scores only results tracked from it.
A couple of minutes from each kind of footage (a night practice, a day game) is enough to compare settings; every change to the finder should be scored on them before and after.

### A learned disc finder (`disc.method`)

The motion finder above looks for a small bright thing that moved. It misses a disc against a white shirt, a bright sky or sunlit grass, and it finds the odd bright sock.
`tracker disc-train` learns the disc from the same label files instead (`src/film_room_tracker/disc_net.py`, needs PyTorch: `scripts/uv.sh sync --extra ml`): a small U-Net in the style of TrackNet looks at three frames a thirtieth of a second apart (shrunk to 1080 lines) and draws a heat map of where the disc is in the middle one.
Held discs are left out of its lesson (it should not learn that a disc in a hand is no disc, nor that it is one); every fifth 10-second stretch of the labels is kept back to check it, and the heat level that gives the best F1 on those frames is saved in the model.

```bash
tracker disc-train --film game-disc.json game.mp4 --film day-disc.json day.mp4 -o disc.pt   # a GPU makes this minutes, not hours
tracker throws RESULT_DIR --video game.mp4 --set disc.method=both --set disc.net_model=disc.pt
tracker disc-score RESULT_DIR test-disc.json   # labels it was not trained on
```

`disc.method` is `motion` (the default; the network is not used), `net` (the network alone; the motion finder is not run) or `both` (both, the motion finder's point kept where they agree).
The network's points go through the same linking, release and thrower steps as the motion finder's; the motion finder's noise checks (tiny, faint points while the camera moves) do not apply to them.
`disc.net_threshold` overrides the model's heat level, and `disc.net_skip_boxes = false` keeps points inside player boxes (they are dropped by default, as for the motion finder).
The result records the model's id (`disc.params.net_model`, the first 12 hex digits of its SHA-256), so a score always says which model it was.
A model is only as good as its labels: a few hundred in-the-air frames from each kind of footage is a start, and a model must be scored on labels it was not trained on before it becomes a profile's default.

## Development

```bash
npm run tracker:lint     # ruff check and format check
npm run tracker:test     # pytest (also part of npm test)
TRACKER_TEST_ML=1 tracker/scripts/uv.sh run pytest -m ml   # ONNX vs PyTorch parity, needs --extra ml
```

The tests use a fake, content-driven detector on synthetic videos, so they need neither the GPU nor PyTorch.
`tests/test_property_*.py` check rules on generated inputs; `docs/tracker-invariants.md` lists the rules, what relies on each and how far it was checked.

### Several films in one rented session

`scripts/batch.sh films.txt` tracks every film listed (`name|source|profile` per line; a source is a path or a Google Drive file id fetched with gdown, which needs the file shared as "Anyone with the link") with the disc on, skips finished ones, carries on past a failed one, and packs each result as `out/NAME.tar.gz`. Leave the profile out and each film gets the day or the night one.

To compare tracker settings without paying for detection again (`src/film_room_tracker/detcache.py`): run once with `TRACKER_RECORD_DETECTIONS=FILE`, then rerun the same video, `--start`/`--end`, frame rate and tiling with `TRACKER_REPLAY_DETECTIONS=FILE` and any `--set tracker.*` change. A replay that asks for different tiles stops with an error. The file is a pickle: only replay files you recorded yourself.
A recording made with `tracker.detect_every = 1` also replays with a larger `detect_every` (the frames not detected skip their answer), so record at `--set tracker.process_fps=30` once and both 30 fps and, with `--set tracker.detect_every=2`, 15 fps tracking replay from it on a CPU. `tracker.match_box_scale` (default 1, off) grows every box by that factor about its centre for matching only, as in buffered IoU: a small player who moves most of their width between processed frames still overlaps their track. Try 1.2 to 1.5 against 1, scored by `npm run tracking:score` with the coach's names carried over.

## Adding a remote backend

A rented-GPU backend implements `Backend` in `src/film_room_tracker/jobs/backend.py`: `prepare` (upload the video), `start`, `poll`, `cancel`, `collect` (cost record) and `running_cost_usd`.
The runner already enforces `TRACKER_MAX_USD_PER_JOB` before start (from `estimate_cost_usd`) and while running, and writes the cost log.
The job ID, job record and result format do not change.

## What leaves the machine

No footage or frames are sent to remote providers.
Running the tracker on a rented or shared GPU server (see [On Linux with an NVIDIA GPU](#on-linux-with-an-nvidia-gpu)) means copying the game file to that machine yourself; the tracker sends it nowhere else.
The tracker reads the video from local disk (or from an upload on the same machine), and results stay in `TRACKER_DATA_DIR` until a client fetches them.
When the coach uploads a job's result folder on the app's review screen, the browser sends only `header.json` and `chunks/` (boxes, times, and the source file's name and hash; no footage) to the app.
Ollama receives status requests and, when enabled, unload requests at `OLLAMA_BASE_URL` (localhost by default), with no footage attached. Setup downloads dependencies and model weights.
Keep the API bound to localhost for local-only uploads and result access.

The tracking helper (`tracker agent`) sends nothing but boxes and times to the site, the same files as the folder upload, over HTTPS with its own token.
It downloads the film from YouTube to this machine, deletes that download once tracking is done, and listens on no port.
