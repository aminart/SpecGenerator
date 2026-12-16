"""History of the generated documents (contexts and specs), kept on this computer.

Each entry is one JSON file in `<config_dir>/historique/`. The frontend sends the
document as it is on screen (edits, translations, spec screenshot and its numbers);
the backend does not read it, it only keeps a few fields for the list.
"""
from __future__ import annotations

import json
import re
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from app_paths import config_dir

KINDS = ("context", "spec")
_ID_PATTERN = re.compile(r"^[0-9a-f]{32}$")
_lock = threading.Lock()


def history_dir() -> Path:
    return config_dir() / "historique"


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _path(entry_id: str) -> Path | None:
    # The id comes from the URL: never let it name another file.
    if not _ID_PATTERN.match(entry_id):
        return None
    return history_dir() / f"{entry_id}.json"


def _read(path: Path) -> dict[str, Any] | None:
    try:
        entry = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return entry if isinstance(entry, dict) and entry.get("kind") in KINDS else None


def _write(path: Path, entry: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(".tmp")
    temporary.write_text(json.dumps(entry, ensure_ascii=False), encoding="utf-8")
    temporary.replace(path)


def summary(entry: dict[str, Any]) -> dict[str, Any]:
    document = entry.get("document") or {}
    result = document.get("result") or {}
    alternates = result.get("alternates") or {}
    return {
        "id": entry["id"],
        "kind": entry["kind"],
        "title": entry.get("title") or "",
        "language": entry.get("language") or "fr",
        "languages": sorted({entry.get("language") or "fr", *alternates.keys()}),
        # Date of the generation: older documents are added to the history after it.
        "generated_at": result.get("generatedAt") or entry.get("created_at"),
        "created_at": entry.get("created_at"),
        "updated_at": entry.get("updated_at"),
        "has_image": bool(document.get("image")),
    }


def list_entries() -> list[dict[str, Any]]:
    folder = history_dir()
    if not folder.is_dir():
        return []
    entries = [summary(entry) for path in folder.glob("*.json") if (entry := _read(path))]
    entries.sort(key=lambda entry: (entry["generated_at"] or "", entry["created_at"] or ""), reverse=True)
    return entries


def get_entry(entry_id: str) -> dict[str, Any] | None:
    path = _path(entry_id)
    return _read(path) if path and path.exists() else None


def create_entry(kind: str, title: str, language: str, document: dict[str, Any]) -> dict[str, Any]:
    if kind not in KINDS:
        raise ValueError(f"Type de document inconnu : {kind}")
    now = _now()
    entry = {"id": uuid.uuid4().hex, "kind": kind, "title": title, "language": language, "created_at": now, "updated_at": now, "document": document}
    with _lock:
        _write(history_dir() / f"{entry['id']}.json", entry)
    return summary(entry)


def update_entry(entry_id: str, title: str, language: str, document: dict[str, Any]) -> dict[str, Any] | None:
    """Saves the document as it is now. The date changes only when something changed."""
    path = _path(entry_id)
    with _lock:
        entry = _read(path) if path and path.exists() else None
        if entry is None:
            return None
        if (entry.get("title"), entry.get("language"), entry.get("document")) != (title, language, document):
            entry.update(title=title, language=language, document=document, updated_at=_now())
            _write(path, entry)
    return summary(entry)


def delete_entry(entry_id: str) -> bool:
    path = _path(entry_id)
    with _lock:
        if not path or not path.exists():
            return False
        path.unlink()
    return True
