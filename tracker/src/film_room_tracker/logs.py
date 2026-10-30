"""One log format for the server, the CLI and job processes (job processes log into worker.log)."""

from __future__ import annotations

import logging
import os
import sys


def setup_logging(level: str | None = None) -> None:
    logging.basicConfig(
        level=(level or os.environ.get("TRACKER_LOG_LEVEL") or "INFO").upper(),
        format="%(asctime)s %(levelname)s %(name)s: %(message)s",
        datefmt="%Y-%m-%d %H:%M:%S",
        stream=sys.stderr,
        force=True,
    )
    # Download progress bars would flood job logs.
    os.environ.setdefault("TQDM_DISABLE", "1")
    # Libraries the pipeline imports are chatty at INFO.
    for noisy in ("rf-detr", "httpx", "urllib3", "PIL"):
        logging.getLogger(noisy).setLevel(logging.WARNING)
