"""Component numbers placed on the feature screenshot by a model that reads images."""
from __future__ import annotations

import json

import pytest

import settings_store
from image_annotation import parse_positions

COMPONENTS = [
    {"id": "#1", "name": "Input email, Input password", "type": "Champ"},
    {"id": "#2", "name": "Button/Primary", "type": "Bouton"},
    {"id": "#3", "name": "-", "type": "Case à cocher"},
]
PAYLOAD = {"image_base64": "aGVsbG8=", "image_mime": "image/png", "width": 800, "height": 600, "components": COMPONENTS}


@pytest.fixture(autouse=True)
def clean(monkeypatch):
    monkeypatch.delenv("CUSTOM_VISION", raising=False)
    settings_store.clear_settings()
    yield
    settings_store.clear_settings()


def test_vision_is_off_by_default_and_saved_per_model(monkeypatch):
    assert settings_store.model_has_vision("mistral-small") is False
    settings_store.set_model_vision("pixtral", True)
    assert settings_store.model_has_vision("pixtral") is True
    assert settings_store.model_has_vision("mistral-small") is False
    settings_store.set_model_vision("pixtral", False)
    assert settings_store.model_has_vision("pixtral") is False
    monkeypatch.setenv("CUSTOM_VISION", "1")
    assert settings_store.model_has_vision("mistral-small") is True


def test_settings_screen_saves_the_vision_choice(client):
    body = {"api_base": "https://llm.example/v1", "api_key": "sk-test", "model": "pixtral", "timeout": 300, "vision": True}
    assert client.put("/api/settings", json=body).json()["vision"] is True
    # Another model of the same connection does not inherit it.
    assert client.put("/api/settings", json={**body, "model": "mistral-small", "vision": None}).json()["vision"] is False
    # Leaving the field out keeps the saved choice.
    assert client.put("/api/settings", json={k: v for k, v in body.items() if k != "vision"}).json()["vision"] is True


def test_health_tells_whether_the_model_reads_images(client):
    assert client.get("/api/health").json()["vision"] is False
    settings_store.set_model_vision(settings_store.get_effective_settings().model, True)
    assert client.get("/api/health").json()["vision"] is True


def test_locating_is_refused_without_vision(fake_llm, client):
    response = client.post("/api/spec/locate-components", json=PAYLOAD)
    assert response.status_code == 400
    assert "ne lit pas les images" in response.json()["detail"]
    assert fake_llm.calls == []


def test_locating_sends_the_image_and_the_components(fake_llm, client):
    settings_store.set_model_vision(settings_store.get_effective_settings().model, True)
    fake_llm.queue(json.dumps({"components": [
        {"id": "#1", "box": [100, 200, 900, 400]},
        {"id": "2", "box": [500, 700, 700, 760]},
        {"id": "#3", "box": None},
        {"id": "#9", "box": [0, 0, 10, 10]},
    ]}))
    response = client.post("/api/spec/locate-components", json=PAYLOAD)
    assert response.status_code == 200
    assert response.json()["positions"] == [{"id": "#1", "x": 0.1, "y": 0.2}, {"id": "#2", "x": 0.5, "y": 0.7}]

    call = fake_llm.calls[0]
    assert call["response_format"] == {"type": "json_object"}
    assert call["temperature"] == 0
    text, image = call["messages"][1]["content"]
    assert "#2: Button/Primary · Bouton" in text["text"]
    assert "800 × 600 pixels" in text["text"]
    assert image["image_url"]["url"] == "data:image/png;base64,aGVsbG8="


def test_positions_accept_fractions_points_and_clamp():
    answer = '```json\n{"components": [{"id": "#1", "x": 0.25, "y": 0.5}, {"id": "#2", "box": [1200, -5, 1300, 40]}, {"id": "#1", "x": 0.9, "y": 0.9}]}\n```'
    assert parse_positions(answer, ["#1", "#2"]) == [{"id": "#1", "x": 0.25, "y": 0.5}, {"id": "#2", "x": 1.0, "y": 0.0}]
    assert parse_positions("pas de JSON", ["#1"]) == []


def test_the_journal_does_not_keep_the_image():
    from generation_log import _without_images

    message = {"role": "user", "content": [{"type": "text", "text": "x"}, {"type": "image_url", "image_url": {"url": "data:image/png;base64," + "A" * 4096}}]}
    cleaned = _without_images(message)
    assert cleaned["content"][0] == {"type": "text", "text": "x"}
    assert "AAAA" not in json.dumps(cleaned)
