"""`tracker` command line.

Job verbs talk to a running `tracker serve` over HTTP (TRACKER_URL, TRACKER_API_TOKEN):
    tracker submit FILE [--film ID] [--upload] [--wait]    tracker status JOB    tracker list
    tracker cancel JOB    tracker result JOB -o out.json.gz    tracker logs JOB    tracker health
Local tools that need no server:
    tracker serve    tracker doctor    tracker bench    tracker track FILE -o DIR
    tracker cut SRC -o DEST --start S --duration D    tracker render RESULT --video SRC -o out.mp4
    tracker quality RESULT
    tracker looks RESULT --video SRC    tracker retag RESULT [-o DIR]     (fix a finished result; CPU only)
    tracker masks RESULT --video SRC -o DIR   (SAM 2 re-checks crossings and breaks; GPU)
    tracker throws RESULT --video SRC [--set disc.KEY=VALUE]           (find throws again; CPU only)
The tracking helper, which works the site's "Track this film" requests (outbound only, GPU only):
    tracker agent --site URL      (TRACKER_HELPER_TOKEN)

Every command ends with a forced exit: PyTorch's ROCm build on Windows can keep a finished
process alive.
"""

from __future__ import annotations

import argparse
import contextlib
import json
import logging
import os
import sys
import time
import traceback
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, get_args

from film_room_tracker import __version__
from film_room_tracker.config import ConfigError, Settings
from film_room_tracker.devices import DeviceRequest
from film_room_tracker.logs import setup_logging

log = logging.getLogger("film_room_tracker.cli")


class CliError(RuntimeError):
    pass


# -- HTTP client --------------------------------------------------------------------------------


class Client:
    def __init__(self, base_url: str, token: str | None) -> None:
        if not token:
            raise CliError("TRACKER_API_TOKEN is not set")
        self.base_url = base_url.rstrip("/")
        self.token = token

    def request(
        self,
        method: str,
        path: str,
        body: dict[str, Any] | None = None,
        data: Any = None,
        headers: dict[str, str] | None = None,
        raw: bool = False,
    ) -> Any:
        hdrs = {"Authorization": f"Bearer {self.token}", **(headers or {})}
        payload = data
        if body is not None:
            payload = json.dumps(body).encode()
            hdrs["Content-Type"] = "application/json"
        req = urllib.request.Request(self.base_url + path, data=payload, method=method, headers=hdrs)
        try:
            with urllib.request.urlopen(req, timeout=None if data is not None else 60) as resp:
                content = resp.read()
        except urllib.error.HTTPError as e:
            detail = e.read().decode(errors="replace")
            with contextlib.suppress(ValueError):
                detail = json.loads(detail).get("detail", detail)
            raise CliError(f"{method} {path}: HTTP {e.code}: {detail}") from None
        except urllib.error.URLError as e:
            raise CliError(f"cannot reach the tracker at {self.base_url}: {e.reason}") from None
        return content if raw else json.loads(content or b"{}")


def _client(args: argparse.Namespace) -> Client:
    return Client(
        args.url or os.environ.get("TRACKER_URL") or "http://127.0.0.1:8765",
        os.environ.get("TRACKER_API_TOKEN"),
    )


def _print_json(data: Any) -> None:
    print(json.dumps(data, indent=2))


def _job_line(job: dict[str, Any]) -> str:
    p = job.get("progress") or {}
    done, total = p.get("frames_done"), p.get("frames_total")
    pct = f" {100 * done / total:.0f}%" if done is not None and total else ""
    eta = f" eta {p['eta_sec']:.0f}s" if p.get("eta_sec") else ""
    dev = f" on {job['device']}" if job.get("device") else ""
    msg = f" - {job['message']}" if job.get("message") else ""
    err = f"\n  error: {job['error']}" if job.get("error") else ""
    return f"{job['job_id']} {job['status']}{pct}{eta}{dev}{msg}{err}"


# -- option helpers -----------------------------------------------------------------------------


def _parse_overrides(pairs: list[str]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for pair in pairs:
        key, sep, raw = pair.partition("=")
        if not sep:
            raise CliError(f"--set expects key=value, got {pair!r}")
        try:
            out[key] = json.loads(raw)
        except ValueError:
            out[key] = raw
    return out


def _parse_roi(raw: str | None) -> list[tuple[float, float]] | None:
    if not raw:
        return None
    pts = [tuple(float(v) for v in p.split(",")) for p in raw.split(";")]
    if len(pts) < 3 or any(len(p) != 2 for p in pts):
        raise CliError("--roi expects at least three x,y points separated by ';' (normalized 0 to 1)")
    return pts  # type: ignore[return-value]


def _add_job_options(p: argparse.ArgumentParser) -> None:
    p.add_argument("--film", dest="film_id", help="Film Room film id this video belongs to")
    p.add_argument("--youtube-id")
    p.add_argument(
        "--offset", dest="youtube_offset_sec", type=float, default=0.0, help="youtube_t = t + offset"
    )
    p.add_argument(
        "--profile", help="footage profile name or .toml path (default: day or night, from the film)"
    )
    p.add_argument(
        "--set",
        dest="overrides",
        action="append",
        default=[],
        metavar="KEY=VALUE",
        help="override a profile setting, e.g. --set tracker.algo=bytetrack",
    )
    p.add_argument("--variant", choices=["nano", "small", "medium", "large"])
    p.add_argument("--device", choices=get_args(DeviceRequest))
    p.add_argument("--precision", choices=["auto", "fp16", "fp32"])
    p.add_argument("--start", dest="start_sec", type=float, default=0.0, help="process from this file time")
    p.add_argument("--end", dest="end_sec", type=float, help="process up to this file time")
    p.add_argument("--roi", help="field polygon, normalized: 'x,y;x,y;x,y;...'")


def _job_options(args: argparse.Namespace) -> dict[str, Any]:
    return {
        "film_id": args.film_id,
        "youtube_id": args.youtube_id,
        "youtube_offset_sec": args.youtube_offset_sec,
        "profile": args.profile,
        "overrides": _parse_overrides(args.overrides),
        "variant": args.variant,
        "device": args.device,
        "precision": args.precision,
        "start_sec": args.start_sec,
        "end_sec": args.end_sec,
        "roi": _parse_roi(args.roi),
    }


# -- commands -----------------------------------------------------------------------------------


def cmd_serve(args: argparse.Namespace) -> int:
    import uvicorn

    from film_room_tracker.api import create_app
    from film_room_tracker.service import TrackerService

    settings = Settings.from_env()
    host = args.host or settings.host
    port = args.port or settings.port
    service = TrackerService(settings)
    app = create_app(service, run_doctor=not args.no_doctor)
    log.info("tracker %s serving on http://%s:%d (data in %s)", __version__, host, port, settings.data_dir)
    uvicorn.run(app, host=host, port=port, log_config=None, access_log=False)
    return 0


def cmd_agent(args: argparse.Namespace) -> int:
    from dataclasses import replace

    from film_room_tracker.agent import CPU_PROFILE, Agent, SiteClient, validate_site_url

    token = (os.environ.get("TRACKER_HELPER_TOKEN") or "").strip()
    if not token:
        raise CliError("TRACKER_HELPER_TOKEN is not set (the same token as on the site)")
    site = args.site or os.environ.get("TRACKER_SITE_URL")
    if not site:
        raise CliError("give the site's address with --site (or TRACKER_SITE_URL)")
    cookies = Path(args.cookies).expanduser() if args.cookies else None
    if cookies and not cookies.is_file():
        raise CliError(f"no such cookies file: {cookies}")
    settings = Settings.from_env()
    overrides = _parse_overrides(args.overrides)
    if args.cpu:
        settings = replace(settings, detector="yolox", device="cpu")
        overrides = {**CPU_PROFILE, **overrides}
    agent = Agent(
        settings,
        SiteClient(validate_site_url(site), token, kinds=args.kinds.split(",")),
        poll_sec=args.poll_sec,
        cookies_file=cookies,
        profile_overrides=overrides,
    )
    log.info("tracker %s helper (data in %s)", __version__, settings.data_dir)
    agent.run(once=args.once)
    return 0


def cmd_submit(args: argparse.Namespace) -> int:
    client = _client(args)
    opts = _job_options(args)
    if args.upload:
        path = Path(args.file)
        size = path.stat().st_size
        query = urllib.parse.urlencode({"filename": path.name, "options": json.dumps(opts)})
        with path.open("rb") as f:
            job = client.request(
                "POST",
                f"/v1/jobs/upload?{query}",
                data=f,
                headers={"Content-Type": "application/octet-stream", "Content-Length": str(size)},
            )
    else:
        job = client.request("POST", "/v1/jobs", body={"source_path": _server_path(args.file), **opts})
    print(job["job_id"])
    if args.wait:
        return _wait(client, job["job_id"])
    return 0


def _server_path(raw: str) -> str:
    """The service reads the path, so only make it absolute when it is a file on this machine.

    Anything else (for example a Windows path typed in WSL for a service on Windows) goes as given.
    """
    local = Path(raw)
    return str(local.resolve()) if local.is_file() else raw


def _wait(client: Client, job_id: str) -> int:
    last = ""
    while True:
        job = client.request("GET", f"/v1/jobs/{job_id}")
        line = _job_line(job)
        if line != last:
            print(line, file=sys.stderr)
            last = line
        if job["status"] in ("succeeded", "failed", "cancelled"):
            return 0 if job["status"] == "succeeded" else 1
        time.sleep(2)


def cmd_status(args: argparse.Namespace) -> int:
    job = _client(args).request("GET", f"/v1/jobs/{args.job}")
    _print_json(job) if args.json else print(_job_line(job))
    return 0


def cmd_list(args: argparse.Namespace) -> int:
    for job in _client(args).request("GET", f"/v1/jobs?limit={args.limit}")["jobs"]:
        print(_job_line(job))
    return 0


def cmd_cancel(args: argparse.Namespace) -> int:
    print(_job_line(_client(args).request("DELETE", f"/v1/jobs/{args.job}")))
    return 0


def cmd_result(args: argparse.Namespace) -> int:
    client = _client(args)
    path = f"/v1/jobs/{args.job}/result" + ("/header" if args.header else "")
    Path(args.output).write_bytes(client.request("GET", path, raw=True))
    print(args.output)
    return 0


def cmd_logs(args: argparse.Namespace) -> int:
    sys.stdout.write(
        _client(args).request("GET", f"/v1/jobs/{args.job}/log?lines={args.lines}", raw=True).decode()
    )
    return 0


def cmd_health(args: argparse.Namespace) -> int:
    _print_json(_client(args).request("GET", "/v1/health"))
    return 0


def cmd_doctor(args: argparse.Namespace) -> int:
    from film_room_tracker.devices import DeviceUnavailable, open_detector
    from film_room_tracker.gpu import GpuGate, LeaseFile, OllamaClient

    settings = Settings.from_env()
    device = args.device or settings.device
    gate = GpuGate(
        mode=settings.gpu_sharing,
        lease_file=LeaseFile(settings.lease_path),
        ollama=OllamaClient(settings.ollama_base_url),
        unload_ollama=settings.unload_ollama,
        check_interval_sec=settings.ollama_check_sec,
        on_wait=lambda message, lease: log.info("%s", message),
    )
    try:
        if device != "cpu" and settings.detector != "fake":
            gate.enter()
        opened = open_detector(
            device,
            settings.detector,
            args.variant or settings.variant,
            args.precision or settings.precision,
            settings.models_dir,
        )
    except DeviceUnavailable as e:
        gate.close()
        report: dict[str, Any] = {"ok": False, "error": str(e), "requested": device}
        print(json.dumps(report) if args.json else f"device check failed: {e}")
        return 1
    except BaseException:
        gate.close()
        raise
    line = opened.log_line()
    report = {"ok": True, "requested": device, "log_line": line, **opened.as_dict()}
    try:
        opened.detector.close()
    finally:
        gate.close()
    if args.json:
        print(json.dumps(report))
    else:
        log.info("%s", line)
        _print_json(report)
    return 0


def cmd_finetune(args: argparse.Namespace) -> int:
    import importlib.util

    from film_room_tracker.devices import open_detector
    from film_room_tracker.finetune import FinetuneError, finetune, format_report, rfdetr_trainer
    from film_room_tracker.profiles import load_profile

    # Checked before minutes of reading frames: RF-DETR's trainer is an optional install.
    missing = [m for m in ("pytorch_lightning", "albumentations") if importlib.util.find_spec(m) is None]
    if missing:
        raise CliError(
            f"training needs {', '.join(missing)}: run scripts/cuda.sh train-setup (after setup) first"
        )
    settings = Settings.from_env()
    profile = load_profile(args.profile or settings.profile, settings.profiles_dir).with_overrides(
        _parse_overrides(args.overrides)
    )
    variant = args.variant or settings.variant
    # Always from the pretrained weights: fine-tuning a fine-tuned detector again drifts.
    base = settings.data_dir / "models"

    def opened(models_dir: Path) -> Any:
        return open_detector(args.device, "rfdetr", variant, args.precision, models_dir).detector

    probe = opened(base)
    tile_px = probe.info.input_px
    probe.close()
    options: dict[str, Any] = {"device": args.train_device}
    if args.epochs is not None:
        options["epochs"] = args.epochs
    if args.lr is not None:
        options["lr"] = options["lr_encoder"] = args.lr
    try:
        report = finetune(
            [(Path(v), Path(lab)) for v, lab in args.film],
            (Path(args.test[0]), Path(args.test[1])) if args.test else None,
            Path(args.output),
            profile,
            variant,
            tile_px,
            rfdetr_trainer(variant, base),
            opened,
            base,
            train_options=options,
        )
    except FinetuneError as e:
        raise CliError(str(e)) from e
    print(format_report(report))
    return 0


#: What `tracker detscore` compares when no --variant is given: the profile as it is, players drawn larger
#: on the tiles (more tiles, slower), and the aspect filter loosened for people sitting or bending.
DETSCORE_VARIANTS: list[tuple[str, dict[str, Any]]] = [
    ("current", {}),
    ("tiles-96px", {"tiling.target_player_px": 96}),
    ("tiles-128px", {"tiling.target_player_px": 128, "tiling.max_scale": 3.5}),
    ("loose-aspect", {"filters.min_aspect": 0.3}),
]


def cmd_detscore(args: argparse.Namespace) -> int:
    from film_room_tracker.devices import open_detector
    from film_room_tracker.finetune import FinetuneError, detscore, format_detscore
    from film_room_tracker.profiles import load_profile

    settings = Settings.from_env()
    profile = load_profile(args.profile or settings.profile, settings.profiles_dir)
    variant = args.variant_model or settings.variant
    models_dir = Path(args.models_dir).expanduser() if args.models_dir else settings.models_dir
    variants = (
        [(name, _parse_overrides(sets.split(","))) for name, sets in args.variant]
        if args.variant
        else DETSCORE_VARIANTS
    )

    def opened() -> Any:
        return open_detector(args.device, "rfdetr", variant, args.precision, models_dir).detector

    probe = opened()
    tile_px = probe.info.input_px
    probe.close()
    try:
        report = detscore(
            [(Path(v), Path(lab)) for v, lab in args.film],
            profile,
            variants,
            tile_px,
            opened,
            Path(args.output),
        )
    except FinetuneError as e:
        raise CliError(str(e)) from e
    print(format_detscore(report))
    return 0


def cmd_bench(args: argparse.Namespace) -> int:
    from film_room_tracker.bench import format_table, run_bench
    from film_room_tracker.gpu import GpuGate, LeaseFile, OllamaClient
    from film_room_tracker.profiles import load_profile

    settings = Settings.from_env()
    profile = load_profile(args.profile or settings.profile, settings.profiles_dir).with_overrides(
        _parse_overrides(args.overrides)
    )
    report = run_bench(
        Path(args.video),
        profile,
        args.variant or settings.variant,
        settings.models_dir,
        devices=args.devices.split(","),
        precisions=args.precisions.split(","),
        batch_sizes=[int(b) for b in args.batch_sizes.split(",")],
        gate=GpuGate(
            mode=settings.gpu_sharing,
            lease_file=LeaseFile(settings.lease_path),
            ollama=OllamaClient(settings.ollama_base_url),
            unload_ollama=settings.unload_ollama,
            check_interval_sec=settings.ollama_check_sec,
            on_wait=lambda message, lease: log.info("%s", message),
        ),
        frame_count=args.frames,
        start_sec=args.start,
        end_sec=args.end,
    )
    print(format_table(report))
    if args.output:
        Path(args.output).write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    return 0


def cmd_track(args: argparse.Namespace) -> int:
    from film_room_tracker.gpu import GpuGate, LeaseFile, OllamaClient
    from film_room_tracker.jobs.models import new_job_id
    from film_room_tracker.pipeline import Hooks, PipelineSpec, run_pipeline
    from film_room_tracker.profiles import load_profile

    settings = Settings.from_env()
    opts = _job_options(args)
    profile = load_profile(
        opts["profile"] or settings.profile, settings.profiles_dir, Path(args.file)
    ).with_overrides(opts["overrides"])
    spec = PipelineSpec(
        job_id=args.job_id or new_job_id(),
        source_path=str(Path(args.file).resolve()),
        film_id=opts["film_id"],
        youtube_id=opts["youtube_id"],
        youtube_offset_sec=opts["youtube_offset_sec"],
        profile=profile,
        detector=settings.detector,
        variant=opts["variant"] or settings.variant,
        device=opts["device"] or settings.device,
        precision=opts["precision"] or settings.precision,
        start_sec=opts["start_sec"],
        end_sec=opts["end_sec"],
        roi=opts["roi"],
        models_dir=str(settings.models_dir),
    )
    out = Path(args.output)
    out.mkdir(parents=True, exist_ok=True)
    # Each frame's detections are saved next to the output as they are made: run the same command again
    # after a crash, restart or sleep and it carries on from there. Deleted once the result is written.
    checkpoint = out.with_name(out.name + ".detections")
    if args.fresh:
        checkpoint.unlink(missing_ok=True)
    spec = spec.model_copy(update={"checkpoint": str(checkpoint)})

    def progress(p: dict[str, Any]) -> None:
        if "frames_done" in p and p.get("fps"):
            log.info(
                "%d/%d frames, %.2f fps, eta %ss",
                p["frames_done"],
                p["frames_total"],
                p["fps"],
                p.get("eta_sec"),
            )

    hooks = Hooks(
        gate=GpuGate(
            mode=settings.gpu_sharing,
            lease_file=LeaseFile(settings.lease_path),
            ollama=OllamaClient(settings.ollama_base_url),
            unload_ollama=settings.unload_ollama,
            check_interval_sec=settings.ollama_check_sec,
            on_wait=lambda message, lease: log.info("%s", message),
        ),
        on_phase=lambda phase, message: log.info("%s: %s", phase, message),
        on_progress=progress,
        on_device=lambda opened: log.info("%s", opened.log_line()),
        progress_interval_sec=10.0,
    )
    result = run_pipeline(spec, out, hooks)
    print(
        json.dumps(
            {
                "result": str(result.written.result_path),
                "device": result.device,
                "wall_sec": round(result.wall_sec, 1),
                "tracks": len(result.header["tracks"]),
                **result.stats,
            }
        )
    )
    return 0


def cmd_cut(args: argparse.Namespace) -> int:
    from film_room_tracker.video import cut

    actual = cut(Path(args.src), Path(args.output), args.start, args.duration)
    print(json.dumps({"output": args.output, "source_start_sec": round(actual, 3)}))
    return 0


def cmd_render(args: argparse.Namespace) -> int:
    from film_room_tracker.render import load_result, render_still, render_video

    doc = load_result(Path(args.result))
    if args.still is not None:
        crop = tuple(float(v) for v in args.crop.split(",")) if args.crop else None
        t = render_still(
            doc, Path(args.video), args.still, Path(args.output), crop, args.width, args.color_by
        )  # type: ignore[arg-type]
        print(json.dumps({"output": args.output, "t": t}))
        return 0
    n = render_video(
        doc, Path(args.video), Path(args.output), args.start, args.end, args.width, args.color_by
    )
    print(json.dumps({"output": args.output, "frames": n}))
    return 0


def cmd_quality(args: argparse.Namespace) -> int:
    from film_room_tracker.evaluate import disc_quality, track_quality
    from film_room_tracker.render import load_result

    doc = load_result(Path(args.result))
    report = {"tracker": doc["pipeline"]["tracker"]["name"], "stats": doc["stats"], **track_quality(doc)}
    disc = disc_quality(doc)
    if disc is not None:
        report["disc"] = disc
    _print_json(report)
    return 0


def cmd_venue_save(args: argparse.Namespace) -> int:
    from film_room_tracker import venue

    anchor = json.loads(Path(args.anchor).read_text(encoding="utf-8"))
    doc = venue.save_venue(anchor, Path(args.video), name=args.name)
    out = Path(args.output)
    out.write_text(json.dumps(doc), encoding="utf-8")
    print(json.dumps({"venue": doc["name"], "output": str(out), "field": doc["field"]}))
    return 0


def cmd_venue_match(args: argparse.Namespace) -> int:
    from film_room_tracker import venue

    venues = [venue.Venue(json.loads(Path(p).read_text(encoding="utf-8"))) for p in args.venue]
    doc = venue.match_film(
        Path(args.result),
        Path(args.video),
        venues,
        on_progress=lambda done, total: log.info("%d/%d stretches", done, total),
    )
    out = Path(args.output)
    out.write_text(json.dumps(doc), encoding="utf-8")
    print(json.dumps({"output": str(out), "stretches": doc["stretches"], "proposals": len(doc["proposals"])}))
    return 0


def cmd_score_names(args: argparse.Namespace) -> int:
    from film_room_tracker.score_names import score_against_names

    _print_json(score_against_names(Path(args.result), Path(args.named), Path(args.names)))
    return 0


def cmd_looks(args: argparse.Namespace) -> int:
    from film_room_tracker.relook import add_looks

    src = Path(args.result)
    out = Path(args.output) if args.output else src
    header = add_looks(src, Path(args.video), out)
    looked = sum(1 for t in header["tracks"] if t.get("appearance"))
    print(json.dumps({"output": str(out), "tracks": len(header["tracks"]), "with_looks": looked}))
    return 0


def cmd_masks(args: argparse.Namespace) -> int:
    from dataclasses import replace

    from film_room_tracker import masks

    params = replace(masks.MaskParams(), gaps_only=not args.near, max_windows=args.max_windows)
    if args.model == "color":
        make: Any = masks.ColorPropagator
    else:
        try:
            import sam2  # noqa: F401
            import torch  # noqa: F401
        except ImportError:
            print(
                "masks needs PyTorch and SAM 2: set up with scripts/cuda.sh (or windows.sh), then "
                "`scripts/cuda.sh setup-masks`; or pass --model color for a dry run",
                file=sys.stderr,
            )
            return 2
        models_dir = Settings.from_env().models_dir

        def make() -> masks.Propagator:
            return masks.Sam2Propagator(args.model, models_dir, args.device, bf16=not args.fp32)

    report = masks.run_masks(
        Path(args.result), Path(args.video), Path(args.output), make, params, relook=not args.no_looks
    )
    print(json.dumps({"output": str(args.output), **{k: v for k, v in report.items() if k != "detail"}}))
    return 0


def cmd_reid_train(args: argparse.Namespace) -> int:
    from film_room_tracker import reid

    try:
        import torch  # noqa: F401
    except ImportError:
        print(
            "reid-train needs PyTorch: set the tracker up with scripts/windows.sh or scripts/cuda.sh",
            file=sys.stderr,
        )
        return 2
    films = [(Path(r), Path(v), Path(n)) for r, v, n in args.film]
    holdout = (Path(args.holdout[0]), Path(args.holdout[1]), Path(args.holdout[2])) if args.holdout else None
    if holdout is None:
        log.warning(
            "no --holdout: the model is not scored and carries no link numbers of its own, so the app weighs "
            "its looks by the numbers of an earlier model"
        )
    report = reid.train(
        films,
        Path(args.output),
        epochs=args.epochs or (10 if args.backbone == "small" else 12),
        confirmed_weight=args.confirmed_weight,
        on_epoch=lambda e, loss: log.info("epoch %d: loss %.3f", e + 1, loss),
        backbone=args.backbone,
        recipe=args.recipe,
        seed=args.seed,
        holdout=holdout,
        baseline=Path(args.baseline) if args.baseline else None,
        cache=Path(args.cache) if args.cache else None,
        pseudo=Path(args.pseudo) if args.pseudo else None,
        pseudo_margin=args.pseudo_margin,
    )
    print(json.dumps(report))
    if "rejected" in report:
        print(
            f"Not saved as {args.output}: worse than {args.baseline} on the held-out film (kept as "
            f"{report['rejected']}). Keep using {args.baseline}.",
            file=sys.stderr,
        )
        return 1
    return 0


def cmd_reid_eval(args: argparse.Namespace) -> int:
    from film_room_tracker import reid

    try:
        embedder, model_id = reid.load_embedder(Path(args.model))
    except ImportError:
        print(
            "reid-eval needs PyTorch: set the tracker up with scripts/windows.sh or scripts/cuda.sh",
            file=sys.stderr,
        )
        return 2
    seen = json.loads((Path(args.result) / "header.json").read_text(encoding="utf-8"))["video"]["sha256"]
    if seen in reid.trained_on(Path(args.model)):
        log.warning("%s trained on this film: its score here says little about other films", args.model)
    print(
        json.dumps(
            {"model": model_id}
            | reid.evaluate(embedder, Path(args.result), Path(args.video), Path(args.names))
        )
    )
    return 0


def cmd_reid(args: argparse.Namespace) -> int:
    from film_room_tracker import reid

    try:
        embedder, model_id = reid.load_embedder(Path(args.model))
    except ImportError:
        print(
            "reid needs PyTorch: set the tracker up with scripts/windows.sh or scripts/cuda.sh",
            file=sys.stderr,
        )
        return 2
    src = Path(args.result)
    out = Path(args.output) if args.output else src
    samples = Path(args.samples) if args.samples else None
    header = reid.embed(src, Path(args.video), embedder, out, model_id=model_id, samples_path=samples)
    looked = sum(1 for t in header["tracks"] if t.get("appearance"))
    # A film the model learned from scores too well: say so, so a held-out test film is never one.
    seen = header["video"]["sha256"] in reid.trained_on(Path(args.model))
    if seen:
        log.warning("the model was trained on this film's names: do not use it to test the model")
    print(
        json.dumps(
            {
                "output": str(out),
                "tracks": len(header["tracks"]),
                "with_looks": looked,
                "model": model_id,
                "trained_on_this_film": seen,
            }
        )
    )
    return 0


def cmd_stitch_looks(args: argparse.Namespace) -> int:
    from film_room_tracker.look_stitch import LookStitchParams, link_result

    params = LookStitchParams(
        max_gap_sec=args.max_gap_sec,
        max_dist_box_h=args.max_dist_box_h,
        max_look_distance=args.max_look_distance,
    )
    print(json.dumps(link_result(Path(args.result), Path(args.output), params)))
    return 0


def cmd_throws(args: argparse.Namespace) -> int:
    from film_room_tracker.rethrow import add_throws

    settings = Settings.from_env()
    src = Path(args.result)
    out = Path(args.output) if args.output else src
    header = add_throws(
        src, Path(args.video), out, args.profile, _parse_overrides(args.overrides), settings.profiles_dir
    )
    flights = header["disc"]["flights"]
    print(
        json.dumps(
            {
                "output": str(out),
                "candidates": header["disc"]["candidates"],
                "flights": len(flights),
                "released": sum(1 for f in flights if f.get("release")),
            }
        )
    )
    return 0


def cmd_disc_label(args: argparse.Namespace) -> int:
    from film_room_tracker.disc_label import label_video

    try:
        labels = label_video(
            Path(args.video), Path(args.output), args.start, args.end, every=args.every, screen_w=args.width
        )
    except ValueError as e:
        raise CliError(str(e)) from e
    counts: dict[str, int] = {}
    for lab in labels.labels:
        counts[lab.state] = counts.get(lab.state, 0) + 1
    print(json.dumps({"output": args.output, "labelled": len(labels.labels), **counts}))
    return 0


def cmd_disc_score(args: argparse.Namespace) -> int:
    from film_room_tracker.disc_eval import flights_from_header, format_score, load_labels, score

    header = json.loads((Path(args.result) / "header.json").read_text(encoding="utf-8"))
    labels = load_labels(Path(args.labels))
    if labels.video.get("sha256") and labels.video["sha256"] != header["video"].get("sha256"):
        raise CliError("the labels were made on another file than the one this result was tracked from")
    if not header.get("disc"):
        raise CliError(
            "this result has no disc flights: track with --set disc.enabled=true, or run `tracker throws`"
        )
    report = score(labels, flights_from_header(header), args.tolerance)
    print(json.dumps(report.to_json()) if args.json else format_score(report))
    return 0


def cmd_disc_train(args: argparse.Namespace) -> int:
    try:
        import torch  # noqa: F401
    except ImportError:
        print(
            "disc-train needs PyTorch: set the tracker up with scripts/windows.sh or scripts/cuda.sh",
            file=sys.stderr,
        )
        return 2
    from film_room_tracker import disc_net

    pairs = [(Path(lab), Path(vid)) for lab, vid in args.film]
    report = disc_net.train(
        pairs,
        Path(args.output),
        epochs=args.epochs,
        batch=args.batch,
        per_flight=args.per_flight,
        cache=Path(args.cache) if args.cache else None,
        on_epoch=lambda e, loss, val: log.info(
            "epoch %d: loss %.4f, held-back frames: %d found, %d missed, %d false at %.1f (F1 %.3f)",
            e + 1,
            loss,
            val["hits"],
            val["misses"],
            val["false"],
            val["threshold"],
            val["f1"],
        ),
    )
    print(json.dumps(report))
    return 0


def cmd_retag(args: argparse.Namespace) -> int:
    from film_room_tracker.retag import retag

    settings = Settings.from_env()
    src = Path(args.result)
    out = Path(args.output) if args.output else src
    summary = retag(src, out, args.profile, _parse_overrides(args.overrides), settings.profiles_dir)
    print(json.dumps({"output": str(out), **summary}))
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="tracker", description="Film Room player tracking worker")
    parser.add_argument("--version", action="version", version=__version__)
    sub = parser.add_subparsers(dest="command", required=True)

    def client_cmd(name: str, help_text: str) -> argparse.ArgumentParser:
        p = sub.add_parser(name, help=help_text)
        p.add_argument("--url", help="tracker service URL (default TRACKER_URL or http://127.0.0.1:8765)")
        return p

    p = sub.add_parser("serve", help="run the job API and the job runner")
    p.add_argument("--host")
    p.add_argument("--port", type=int)
    p.add_argument("--no-doctor", action="store_true", help="skip the device check at startup")
    p.set_defaults(func=cmd_serve)

    p = sub.add_parser(
        "agent",
        help="work the site's Track this film requests: download from YouTube, track locally, upload",
    )
    p.add_argument("--site", help="the site's address, https://... (default TRACKER_SITE_URL)")
    p.add_argument("--poll-sec", type=float, default=20.0, help="seconds between asks for work (default 20)")
    p.add_argument("--cpu", action="store_true", help="use YOLOX-Tiny with OpenCV on CPU instead of the GPU")
    p.add_argument("--cookies", help="a cookies.txt, for YouTube downloads that ask you to sign in")
    p.add_argument("--once", action="store_true", help="work one request, then exit")
    p.add_argument(
        "--kinds",
        default="track,field",
        help="which requests to take: track (GPU or --cpu), field (Fill in this film, CPU only), "
        "or both (default track,field)",
    )
    p.add_argument(
        "--set",
        dest="overrides",
        action="append",
        default=[],
        metavar="KEY=VALUE",
        help="override a profile setting for every job, e.g. --set tracker.detect_every=2",
    )
    p.set_defaults(func=cmd_agent)

    p = client_cmd("submit", "submit a video for tracking")
    p.add_argument("file")
    p.add_argument(
        "--upload", action="store_true", help="stream the file to the service instead of sending its path"
    )
    p.add_argument("--wait", action="store_true", help="poll until the job finishes")
    _add_job_options(p)
    p.set_defaults(func=cmd_submit)

    p = client_cmd("status", "show a job")
    p.add_argument("job")
    p.add_argument("--json", action="store_true")
    p.set_defaults(func=cmd_status)

    p = client_cmd("list", "list recent jobs")
    p.add_argument("--limit", type=int, default=20)
    p.set_defaults(func=cmd_list)

    p = client_cmd("cancel", "cancel a job")
    p.add_argument("job")
    p.set_defaults(func=cmd_cancel)

    p = client_cmd("result", "download a finished job's result")
    p.add_argument("job")
    p.add_argument("-o", "--output", required=True)
    p.add_argument("--header", action="store_true", help="only header.json (tracks, metadata, chunk list)")
    p.set_defaults(func=cmd_result)

    p = client_cmd("logs", "show a job's process log")
    p.add_argument("job")
    p.add_argument("--lines", type=int, default=200)
    p.set_defaults(func=cmd_logs)

    p = client_cmd("health", "show service health, device and GPU state")
    p.set_defaults(func=cmd_health)

    p = sub.add_parser("doctor", help="check the device: pick it, load the detector, run a forward pass")
    p.add_argument("--device", choices=get_args(DeviceRequest))
    p.add_argument("--variant", choices=["nano", "small", "medium", "large"])
    p.add_argument("--precision", choices=["auto", "fp16", "fp32"])
    p.add_argument("--json", action="store_true", help="one JSON line on stdout")
    p.set_defaults(func=cmd_doctor)

    p = sub.add_parser("bench", help="detector throughput and agreement on real frames")
    p.add_argument("--video", required=True)
    p.add_argument("--frames", type=int, default=30)
    p.add_argument("--start", type=float, default=0.0)
    p.add_argument("--end", type=float)
    p.add_argument("--devices", default="auto")
    p.add_argument("--precisions", default="fp32,fp16")
    p.add_argument("--batch-sizes", default="1,24")
    p.add_argument("--variant", choices=["nano", "small", "medium", "large"])
    p.add_argument("--profile")
    p.add_argument("--set", dest="overrides", action="append", default=[], metavar="KEY=VALUE")
    p.add_argument("-o", "--output", help="also write the report as JSON")
    p.set_defaults(func=cmd_bench)

    p = sub.add_parser(
        "finetune",
        help="fine-tune the person detector on frames checked in the app; score it against the old one",
    )
    p.add_argument(
        "--film",
        nargs=2,
        action="append",
        required=True,
        metavar=("VIDEO", "LABELS"),
        help="a night to train on: the video it was tracked from and its labels (repeat for more nights)",
    )
    p.add_argument(
        "--test",
        nargs=2,
        metavar=("VIDEO", "LABELS"),
        help="a night to score on and never train on (default: the last --film when there are two or more)",
    )
    p.add_argument("-o", "--output", required=True, help="folder for the new weights (TRACKER_DETECTOR_DIR)")
    p.add_argument("--epochs", type=int, help="most epochs (default 80, with early stopping)")
    p.add_argument("--lr", type=float, help="learning rate for the head and the encoder (default 5e-5)")
    p.add_argument("--train-device", default="cuda", help="where to train (default cuda)")
    p.add_argument("--device", default="auto", help="where to score both detectors (default auto)")
    p.add_argument("--precision", default="auto", choices=["auto", "fp16", "fp32"])
    p.add_argument("--variant", choices=["nano", "small", "medium", "large"])
    p.add_argument("--profile")
    p.add_argument("--set", dest="overrides", action="append", default=[], metavar="KEY=VALUE")
    p.set_defaults(func=cmd_finetune)

    p = sub.add_parser(
        "detscore",
        help="score the detector on frames checked in the app, under profile variants, with its misses",
    )
    p.add_argument("--film", nargs=2, action="append", required=True, metavar=("VIDEO", "LABELS"))
    p.add_argument(
        "--variant",
        nargs=2,
        action="append",
        metavar=("NAME", "KEY=VALUE,..."),
        help="a profile variant to score, e.g. big tiling.target_player_px=96 (default: a set of tile sizes)",
    )
    p.add_argument(
        "-o", "--output", required=True, help="folder for detscore.json and the missed-people sheets"
    )
    p.add_argument(
        "--models-dir", help="detector weights to score (default: the pretrained or TRACKER_DETECTOR_DIR)"
    )
    p.add_argument("--device", default="auto")
    p.add_argument("--precision", default="auto", choices=["auto", "fp16", "fp32"])
    p.add_argument("--model-variant", dest="variant_model", choices=["nano", "small", "medium", "large"])
    p.add_argument("--profile")
    p.set_defaults(func=cmd_detscore)

    p = sub.add_parser("track", help="run the pipeline in this process (no service) and write the result")
    p.add_argument("file")
    p.add_argument("-o", "--output", required=True, help="output directory")
    p.add_argument("--job-id")
    p.add_argument(
        "--fresh",
        action="store_true",
        help="start over: ignore detections saved by an earlier, stopped run of the same command "
        "(OUTPUT.detections)",
    )
    _add_job_options(p)
    p.set_defaults(func=cmd_track)

    p = sub.add_parser("cut", help="copy a segment of a video without re-encoding")
    p.add_argument("src")
    p.add_argument("-o", "--output", required=True)
    p.add_argument("--start", type=float, required=True)
    p.add_argument("--duration", type=float, required=True)
    p.set_defaults(func=cmd_cut)

    p = sub.add_parser("render", help="debug video or still with boxes and track IDs")
    p.add_argument("result", help="result directory or result.json.gz")
    p.add_argument("--video", required=True)
    p.add_argument("-o", "--output", required=True)
    p.add_argument("--start", type=float, default=0.0)
    p.add_argument("--end", type=float)
    p.add_argument("--still", type=float, help="render one still at this file time instead of a video")
    p.add_argument("--crop", help="still only: normalized x,y,w,h")
    p.add_argument("--width", type=int, help="output width (video: scale down; still crop: zoom to)")
    p.add_argument("--color-by", choices=["team", "id"], default="team")
    p.set_defaults(func=cmd_render)

    p = sub.add_parser(
        "looks",
        help="add how each player looks (appearance, thumbnails) to a result tracked without it; CPU only",
    )
    p.add_argument("result", help="result directory (header.json and chunks/)")
    p.add_argument("--video", required=True, help="the video file the result was tracked from")
    p.add_argument("-o", "--output", help="write here instead of over the result directory")
    p.set_defaults(func=cmd_looks)

    p = sub.add_parser(
        "masks",
        help="re-check crossings and breaks with SAM 2 masks and rename tails where it is sure (GPU)",
    )
    p.add_argument("result", help="result directory (header.json and chunks/)")
    p.add_argument("--video", required=True, help="the video file the result was tracked from")
    p.add_argument("-o", "--output", required=True, help="write the changed result and masks.json here")
    p.add_argument(
        "--model",
        default="small",
        choices=["tiny", "small", "base_plus", "large", "color"],
        help="SAM 2.1 size (default small); color: a shirt-colour stand-in, for dry runs",
    )
    p.add_argument("--device", default="cuda", help="PyTorch device (default cuda; ROCm also calls it cuda)")
    p.add_argument("--fp32", action="store_true", help="no bf16 autocast")
    p.add_argument(
        "--near", action="store_true", help="also where two boxes come close (about 3x the model time)"
    )
    p.add_argument("--max-windows", type=int, help="the first N windows only, for a quick look")
    p.add_argument("--no-looks", action="store_true", help="do not read appearance again after renaming")
    p.set_defaults(func=cmd_masks)

    p = sub.add_parser(
        "reid-train",
        help="learn how your players look from the names given in the app (naming export); CPU is enough",
    )
    p.add_argument(
        "--film",
        nargs=3,
        action="append",
        required=True,
        metavar=("RESULT", "VIDEO", "NAMES"),
        help="a tracked film: result directory, its video file, and the app's naming export (JSON); repeat",
    )
    p.add_argument("-o", "--output", required=True, help="model file to write, e.g. reid.pt")
    p.add_argument(
        "--backbone",
        choices=["small", "clip", "clip-l", "siglip", "dinov2"],
        default="small",
        help="small: trained from nothing, CPU (reid-cnn); clip: CLIP ViT-B/16 fine-tuned, GPU and "
        "scripts/cuda.sh setup-clip (reid-clip, better on a held-out film); clip-l: CLIP ViT-L/14; "
        "siglip, dinov2: SigLIP ViT-B/16 or DINOv2 ViT-B/14 through timm, fine-tuned the same way",
    )
    p.add_argument("--epochs", type=int, help="default 10 (small) or 12 (clip)")
    p.add_argument(
        "--confirmed-weight",
        type=float,
        default=2.0,
        help="how much a name confirmed in Check names counts against an ordinary one (default 2)",
    )
    p.add_argument(
        "--recipe",
        default="v1",
        help="v1: the recipe of the models in use (default); v2: crops of two people left out, a class per "
        "player per night, teammates pushed apart, balanced batches, occlusion (not better on 10-21 yet); "
        "v3: v2 with a centroid term in place of pushing teammates apart (9 points worse on CLIP); pairs: "
        "contrastive, no classifier; or a base plus parts, e.g. v1+night+pk (reid.PARTS)",
    )
    p.add_argument(
        "--seed", type=int, default=0, help="random seed: compare recipes over several (default 0)"
    )
    p.add_argument("--cache", help="folder to keep each film's crops in, so later trainings skip the videos")
    p.add_argument("--pseudo", help="teacher model: unnamed tracks it is sure of are added as weak names")
    p.add_argument(
        "--pseudo-margin",
        type=float,
        default=0.4,
        help="how much nearer the teacher's look must be to one player than the next (default 0.4)",
    )
    p.add_argument(
        "--holdout",
        nargs=3,
        metavar=("RESULT", "VIDEO", "NAMES"),
        help="a named film left out of training: the model is scored there and its link numbers fitted "
        "there and saved with it (strongly advised)",
    )
    p.add_argument(
        "--baseline",
        help="the model in use: with --holdout, a new model that does worse on the held-out film is not "
        "written to --output (exit code 1)",
    )
    p.set_defaults(func=cmd_reid_train)

    p = sub.add_parser(
        "reid-eval",
        help="score a reid-train model on a named film: right player first, and its link numbers there",
    )
    p.add_argument("--model", required=True, help="model file from reid-train")
    p.add_argument("--result", required=True, help="the film's result directory")
    p.add_argument("--video", required=True, help="the film's video file")
    p.add_argument("--names", required=True, help="the film's naming export (JSON)")
    p.set_defaults(func=cmd_reid_eval)

    p = sub.add_parser(
        "reid",
        help="give every track of a result its look from a reid-train model (replaces the colour looks)",
    )
    p.add_argument("result", help="result directory (header.json and chunks/)")
    p.add_argument("--video", required=True, help="the video file the result was tracked from")
    p.add_argument("--model", required=True, help="model file from reid-train")
    p.add_argument("-o", "--output", help="write here instead of over the result directory")
    p.add_argument("--samples", help="also save every crop's look (every 0.5 s of each track) to this .npz")
    p.set_defaults(func=cmd_reid)

    p = sub.add_parser(
        "stitch-looks",
        help="conservatively link nearby fragments in a reid-clip result; writes new IDs and a remap file",
    )
    p.add_argument("result", help="result directory with reid-clip endpoint looks")
    p.add_argument("-o", "--output", required=True, help="new output folder; the source is left unchanged")
    p.add_argument("--max-gap-sec", type=float, default=3.0)
    p.add_argument("--max-dist-box-h", type=float, default=1.5)
    p.add_argument("--max-look-distance", type=float, default=0.35)
    p.set_defaults(func=cmd_stitch_looks)

    p = sub.add_parser(
        "throws",
        help="find the disc's flights in a finished result again, from its boxes and the video; CPU only",
    )
    p.add_argument("result", help="result directory (header.json and chunks/)")
    p.add_argument("--video", required=True, help="the video file the result was tracked from")
    p.add_argument(
        "--profile", help="footage profile whose [disc] settings to use (default: the result's own)"
    )
    p.add_argument("--set", dest="overrides", action="append", default=[], metavar="KEY=VALUE")
    p.add_argument("-o", "--output", help="write here instead of over the result directory")
    p.set_defaults(func=cmd_throws)

    p = sub.add_parser(
        "disc-label",
        help="click the disc frame by frame on the original video, to score the disc finder (opens a window)",
    )
    p.add_argument("video", help="the original video file (the one results are tracked from)")
    p.add_argument("-o", "--output", required=True, help="label file (JSON); an existing one is carried on")
    p.add_argument("--start", type=float, required=True, help="seconds into the file")
    p.add_argument(
        "--end", type=float, required=True, help="seconds into the file (at most 300 s after --start)"
    )
    p.add_argument(
        "--every", type=int, default=2, help="label every Nth frame (default 2: 15 a second at 30 fps)"
    )
    p.add_argument("--width", type=int, default=1600, help="window width in pixels (default 1600)")
    p.set_defaults(func=cmd_disc_label)

    p = sub.add_parser(
        "disc-score", help="score a result's disc flights against a label file from disc-label"
    )
    p.add_argument("result", help="result directory (header.json and chunks/)")
    p.add_argument("labels", help="label file from `tracker disc-label`")
    p.add_argument(
        "--tolerance",
        type=float,
        default=0.012,
        help="a hit is this share of the frame height away (default 0.012)",
    )
    p.add_argument("--json", action="store_true", help="print the numbers as JSON")
    p.set_defaults(func=cmd_disc_score)

    p = sub.add_parser(
        "disc-train",
        help="train the disc network on disc-label files (needs a GPU); use it with --set disc.method=net",
    )
    p.add_argument(
        "--film",
        nargs=2,
        action="append",
        required=True,
        metavar=("LABELS", "VIDEO"),
        help="a label file from `tracker disc-label` and the video it was made on; repeat",
    )
    p.add_argument("-o", "--output", required=True, help="model file to write, e.g. disc.pt")
    p.add_argument("--epochs", type=int, default=30)
    p.add_argument("--batch", type=int, default=16)
    p.add_argument("--per-flight", type=int, default=2, help="training crops around each disc in flight")
    p.add_argument("--cache", help="where to keep the training crops (default: next to the model)")
    p.set_defaults(func=cmd_disc_train)

    p = sub.add_parser(
        "retag",
        help="apply the off-field rules (stray, crowd) to a finished result again; no video, no GPU",
    )
    p.add_argument("result", help="result directory (header.json and chunks/)")
    p.add_argument(
        "--profile", help="footage profile whose [field] settings to apply (default: the result's own)"
    )
    p.add_argument("--set", dest="overrides", action="append", default=[], metavar="KEY=VALUE")
    p.add_argument("-o", "--output", help="write here instead of over the result directory")
    p.set_defaults(func=cmd_retag)

    p = sub.add_parser("quality", help="track quality proxies for a result (no ground truth needed)")
    p.add_argument("result")
    p.set_defaults(func=cmd_quality)

    p = sub.add_parser(
        "venue-save",
        help="make a venue file from an anchor saved in the app (Field panel, Save as venue) and its video",
    )
    p.add_argument("anchor", help="the app's anchor export (JSON)")
    p.add_argument("video", help="the video the anchor was made on")
    p.add_argument("-o", "--output", required=True, help="venue file to write, e.g. field-1.venue.json")
    p.add_argument("--name", help="name of the venue (default: from the export)")
    p.set_defaults(func=cmd_venue_save)

    p = sub.add_parser(
        "venue-match",
        help="propose a field anchor for each shot of a tracked film from venue files (upload in the app)",
    )
    p.add_argument("result", help="result directory")
    p.add_argument("video", help="the result's video")
    p.add_argument("--venue", action="append", required=True, help="venue file from venue-save; repeat")
    p.add_argument("-o", "--output", required=True, help="proposals file to write (JSON)")
    p.set_defaults(func=cmd_venue_match)

    p = sub.add_parser(
        "score-names",
        help="score a result against the coach's names on another run of the same video (for tuning)",
    )
    p.add_argument("result", help="result directory to score")
    p.add_argument("named", help="result directory the names were given on")
    p.add_argument("names", help="the app's naming export of that run (JSON)")
    p.set_defaults(func=cmd_score_names)
    return parser


def main(argv: list[str] | None = None) -> None:
    args = build_parser().parse_args(argv)
    setup_logging()
    code = 1
    try:
        code = args.func(args)
    except (CliError, ConfigError, ValueError, FileNotFoundError) as e:
        print(f"tracker: {e}", file=sys.stderr)
        code = 2
    except KeyboardInterrupt:
        code = 130
    except Exception as e:
        traceback.print_exc()
        print(f"tracker: {type(e).__name__}: {e}", file=sys.stderr)
    finally:
        sys.stdout.flush()
        sys.stderr.flush()
        logging.shutdown()
        os._exit(code)


if __name__ == "__main__":
    main()
