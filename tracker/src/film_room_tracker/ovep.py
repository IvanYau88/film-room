"""Intel's OpenVINO engine as an ONNX Runtime plugin (the `onnxruntime-ep-openvino` package).

The plugin loads into the ONNX Runtime already installed (onnxruntime-directml on Windows, onnxruntime on
Linux) instead of replacing it, so DirectML and the CPU provider keep working beside it. It is not in the
lock file: `tracker.ps1` installs it when FILM_ROOM_TRACKER_OPENVINO=1 (tracker README, "Devices and
speed").
"""

from __future__ import annotations

from typing import Any, Literal

OvTarget = Literal["CPU", "GPU"]
REGISTRATION_NAME = "openvino_ep"
_registered = False


class OpenVinoUnavailable(RuntimeError):
    pass


def _modules() -> tuple[Any, Any]:
    try:
        import onnxruntime as ort
    except ImportError as e:
        raise OpenVinoUnavailable("ONNX Runtime is not installed (install the ml extra)") from e
    try:
        import onnxruntime_ep_openvino as ov
    except ImportError as e:
        raise OpenVinoUnavailable(
            "the OpenVINO plugin is not installed (set FILM_ROOM_TRACKER_OPENVINO=1 for tracker.ps1, or "
            "`uv pip install onnxruntime-ep-openvino`)"
        ) from e
    if not hasattr(ort, "register_execution_provider_library"):
        raise OpenVinoUnavailable(f"ONNX Runtime {ort.__version__} cannot load plugins (it needs 1.23+)")
    return ort, ov


def ep_device(target: OvTarget) -> tuple[Any, str]:
    """Register the plugin once per process and return (the ONNX Runtime device for `target`, EP name)."""
    global _registered
    ort, ov = _modules()
    if not _registered:
        try:
            ort.register_execution_provider_library(REGISTRATION_NAME, ov.get_library_path())
        except Exception as e:  # a missing or mismatched DLL arrives as a plain RuntimeError
            raise OpenVinoUnavailable(f"ONNX Runtime {ort.__version__} could not load the plugin: {e}") from e
        _registered = True
    name = ov.get_ep_name()
    found = [d for d in ort.get_ep_devices() if d.ep_name == name]
    for d in found:
        # A machine with several GPUs lists them as GPU.0, GPU.1; the first is the integrated one.
        if str(d.ep_metadata.get("ov_device", "")).split(".")[0] == target:
            return d, name
    seen = ", ".join(str(d.ep_metadata.get("ov_device")) for d in found) or "none"
    raise OpenVinoUnavailable(f"OpenVINO sees no {target} device (it sees: {seen})")


def describe(target: OvTarget) -> dict[str, object]:
    ort, ov = _modules()
    d, _ = ep_device(target)
    details: dict[str, object] = {"onnxruntime": ort.__version__, "ov_device": d.ep_metadata.get("ov_device")}
    version = getattr(ov, "__version__", None)
    if version:
        details["openvino_ep"] = version
    return details
