"""Small JSON files shared between the tracker service and job processes (progress, done, lease)."""

from __future__ import annotations

import json
import os
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

# On Windows, opening a file while another process swaps it into place (and swapping it in or deleting
# it while another process has it open) fails with "access denied" for a moment. Both sides treat that
# as transient: readers report "not there yet", writers retry.
_REPLACE_ATTEMPTS = 50
_REPLACE_RETRY_SEC = 0.02


def read_json(path: Path, retries: int = 0) -> dict[str, Any] | None:
    """The file's JSON, or None while it is missing, half-written or briefly locked.

    With `retries`, a locked file is read again a few times before giving up.
    """
    for attempt in range(retries + 1):
        try:
            data: dict[str, Any] = json.loads(path.read_text(encoding="utf-8"))
            return data
        except PermissionError:
            if attempt == retries:
                return None
            time.sleep(_REPLACE_RETRY_SEC)
        except (FileNotFoundError, ValueError):
            return None
    return None


def write_json_atomic(path: Path, data: dict[str, Any]) -> None:
    tmp = path.with_name(path.name + f".{os.getpid()}.tmp")
    tmp.write_text(json.dumps(data), encoding="utf-8")
    _retry_while_locked(lambda: tmp.replace(path))


def delete_file(path: Path) -> None:
    _retry_while_locked(lambda: path.unlink(missing_ok=True))


def _retry_while_locked(action: Callable[[], object]) -> None:
    for attempt in range(_REPLACE_ATTEMPTS):
        try:
            action()
            return
        except PermissionError:
            if attempt == _REPLACE_ATTEMPTS - 1:
                raise
            time.sleep(_REPLACE_RETRY_SEC)
