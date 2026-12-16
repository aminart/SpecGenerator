"""History of the generated documents: saved on disk, listed, reopened, updated, deleted."""
from __future__ import annotations

import shutil

import pytest

import history_store


@pytest.fixture(autouse=True)
def empty_history():
    shutil.rmtree(history_store.history_dir(), ignore_errors=True)
    yield
    shutil.rmtree(history_store.history_dir(), ignore_errors=True)


def _spec_document(markdown: str = "# Connexion\n") -> dict:
    return {
        "result": {"markdown": markdown, "alternates": {"en": {"markdown": "# Login\n"}}},
        "image": {"name": "login.png", "mime": "image/png", "base64": "iVBORw0KGgo="},
        "imageMarkers": [{"id": "#1", "x": 0.2, "y": 0.4}],
    }


def test_saved_document_is_listed_and_reopened(client):
    created = client.post("/api/history", json={"kind": "spec", "title": "Connexion", "language": "fr", "document": _spec_document()}).json()
    assert created["kind"] == "spec"
    assert created["has_image"] is True
    assert created["languages"] == ["en", "fr"]

    listed = client.get("/api/history").json()
    assert [entry["id"] for entry in listed] == [created["id"]]
    assert "document" not in listed[0]

    entry = client.get(f"/api/history/{created['id']}").json()
    assert entry["document"] == _spec_document()


def test_list_is_most_recent_first(client):
    first = client.post("/api/history", json={"kind": "context", "title": "A", "document": {"result": {"markdown": "# A"}}}).json()
    path = history_store.history_dir() / f"{first['id']}.json"
    path.write_text(path.read_text(encoding="utf-8").replace(first["created_at"], "2020-01-01T00:00:00+00:00"), encoding="utf-8")
    second = client.post("/api/history", json={"kind": "context", "title": "B", "document": {"result": {"markdown": "# B"}}}).json()
    assert [entry["id"] for entry in client.get("/api/history").json()] == [second["id"], first["id"]]


def test_update_keeps_the_date_when_nothing_changed(client):
    created = client.post("/api/history", json={"kind": "spec", "title": "Connexion", "document": _spec_document()}).json()
    path = history_store.history_dir() / f"{created['id']}.json"
    path.write_text(path.read_text(encoding="utf-8").replace(created["updated_at"], "2020-01-01T00:00:00+00:00"), encoding="utf-8")

    same = client.put(f"/api/history/{created['id']}", json={"title": "Connexion", "document": _spec_document()}).json()
    assert same["updated_at"] == "2020-01-01T00:00:00+00:00"

    edited = client.put(f"/api/history/{created['id']}", json={"title": "Connexion", "document": _spec_document("# Connexion\n\nModifié")}).json()
    assert edited["updated_at"] != "2020-01-01T00:00:00+00:00"
    assert client.get(f"/api/history/{created['id']}").json()["document"]["result"]["markdown"].endswith("Modifié")


def test_delete(client):
    created = client.post("/api/history", json={"kind": "context", "title": "A", "document": {"result": {"markdown": "# A"}}}).json()
    assert client.delete(f"/api/history/{created['id']}").json() == {"deleted": True}
    assert client.get("/api/history").json() == []
    assert client.get(f"/api/history/{created['id']}").status_code == 404
    assert client.put(f"/api/history/{created['id']}", json={"document": {}}).status_code == 404
    assert client.delete(f"/api/history/{created['id']}").status_code == 404


def test_unknown_kind_is_refused(client):
    assert client.post("/api/history", json={"kind": "other", "document": {}}).status_code == 422


@pytest.mark.parametrize("entry_id", ["config", "..config", "0" * 31, "A" * 32])
def test_ids_cannot_reach_other_files(client, entry_id):
    (history_store.history_dir().parent / "config.json").parent.mkdir(parents=True, exist_ok=True)
    assert client.get(f"/api/history/{entry_id}").status_code == 404
    assert client.delete(f"/api/history/{entry_id}").status_code == 404


def test_unreadable_files_are_skipped(client):
    history_store.history_dir().mkdir(parents=True)
    (history_store.history_dir() / ("f" * 32 + ".json")).write_text("{pas du json", encoding="utf-8")
    assert client.get("/api/history").json() == []


def test_listed_date_is_the_generation_date(client):
    document = {"result": {"markdown": "# A", "generatedAt": "2026-01-02T03:04:05Z"}}
    created = client.post("/api/history", json={"kind": "context", "title": "A", "document": document}).json()
    assert created["generated_at"] == "2026-01-02T03:04:05Z"
    newer = client.post("/api/history", json={"kind": "context", "title": "B", "document": {"result": {"markdown": "# B"}}}).json()
    assert [entry["id"] for entry in client.get("/api/history").json()] == [newer["id"], created["id"]]
