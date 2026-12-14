"""Places the numbers of the spec's components table on the feature screenshot.

Only for a model that reads images (setting « Le modèle lit les images », see settings_store.model_has_vision):
the screenshot and the list of components go to the model, which answers in JSON with the box of each
component it sees. The badge goes at the top-left corner of the box. Positions are fractions of the image
(0 = left / top, 1 = right / bottom); the user moves them afterwards when they are off."""
from __future__ import annotations

import json
import re
from typing import Any

from openai_client import complete, get_openai_client

# Coordinates asked on a 0-1000 grid: the scale vision models handle best.
GRID = 1000.0
MAX_COMPONENTS = 80

SYSTEM_PROMPT = (
    "You locate user interface components on a screenshot, for a UX specification. "
    "You answer with JSON only, and you never invent a component you cannot see."
)


def _component_lines(components: list[dict[str, str]]) -> str:
    lines = []
    for component in components[:MAX_COMPONENTS]:
        detail = " · ".join(part for part in (component.get("name", ""), component.get("type", "")) if part and part != "-")
        lines.append(f"- {component['id']}: {detail or 'no name'}")
    return "\n".join(lines)


def build_messages(
    image_base64: str, image_mime: str, components: list[dict[str, str]], width: int | None = None, height: int | None = None
) -> list[dict[str, Any]]:
    size = f" The image is {width} × {height} pixels." if width and height else ""
    instructions = (
        "Here is the screenshot of a feature and the components listed in its specification "
        "(id: Figma layer name · component type).\n\n"
        f"{_component_lines(components)}\n\n"
        f"For each component, give the box that surrounds it on the screenshot.{size} "
        "Coordinates are on a 0 to 1000 grid for both axes, whatever the image size: "
        "0,0 is the top-left corner of the image, 1000,1000 the bottom-right corner. "
        "A row that names several layers (e.g. two fields) gets the box that surrounds all of them. "
        "When a component cannot be seen on the screenshot (hidden layer, other state), give null.\n\n"
        'Answer with this JSON object only: {"components": [{"id": "<id as listed>", "box": [x_min, y_min, x_max, y_max]}, '
        '{"id": "<id>", "box": null}]}'
    )
    return [
        {"role": "system", "content": SYSTEM_PROMPT},
        {
            "role": "user",
            "content": [
                {"type": "text", "text": instructions},
                {"type": "image_url", "image_url": {"url": f"data:{image_mime};base64,{image_base64}"}},
            ],
        },
    ]


def _parse_object(text: str) -> dict[str, Any]:
    text = text.strip()
    fenced = re.search(r"```(?:json)?\s*(.*?)```", text, re.DOTALL)
    if fenced:
        text = fenced.group(1).strip()
    start, end = text.find("{"), text.rfind("}")
    if start == -1 or end <= start:
        return {}
    try:
        value = json.loads(text[start : end + 1])
    except json.JSONDecodeError:
        return {}
    return value if isinstance(value, dict) else {}


def _number(value: Any) -> float | None:
    return float(value) if isinstance(value, (int, float)) and not isinstance(value, bool) else None


def _clamp(value: float) -> float:
    return round(min(1.0, max(0.0, value)), 4)


def parse_positions(answer: str, known_ids: list[str]) -> list[dict[str, float | str]]:
    """Badge positions read from the model's answer: unknown ids, duplicates and missing boxes are dropped."""
    data = _parse_object(answer)
    items = data.get("components") if isinstance(data.get("components"), list) else data.get("positions")
    if not isinstance(items, list):
        return []
    by_key = {_key(identifier): identifier for identifier in known_ids}
    positions: list[dict[str, float | str]] = []
    seen: set[str] = set()
    for item in items:
        if not isinstance(item, dict):
            continue
        identifier = by_key.get(_key(item.get("id")))
        if identifier is None or identifier in seen:
            continue
        point = _point(item)
        if point is None:
            continue
        seen.add(identifier)
        positions.append({"id": identifier, "x": point[0], "y": point[1]})
    return positions


def _key(value: Any) -> str:
    return re.sub(r"[\s#]", "", str(value or "")).lower()


def _point(item: dict[str, Any]) -> tuple[float, float] | None:
    box = item.get("box")
    if isinstance(box, list) and len(box) == 4:
        numbers = [_number(value) for value in box]
        if any(number is None for number in numbers):
            return None
        x_min, y_min, x_max, y_max = numbers  # type: ignore[misc]
        if x_max < x_min:
            x_min, x_max = x_max, x_min
        if y_max < y_min:
            y_min, y_max = y_max, y_min
        x, y = x_min, y_min
        scale = 1.0 if max(x_max, y_max) <= 1.0 else GRID
    else:
        x, y = _number(item.get("x")), _number(item.get("y"))
        if x is None or y is None:
            return None
        scale = 1.0 if max(x, y) <= 1.0 else GRID
    return _clamp(x / scale), _clamp(y / scale)


def locate_components(
    image_base64: str, image_mime: str, components: list[dict[str, str]], width: int | None = None, height: int | None = None
) -> list[dict[str, float | str]]:
    client = get_openai_client()
    answer = complete(client, build_messages(image_base64, image_mime, components, width, height), temperature=0, json_mode=True)
    return parse_positions(answer, [component["id"] for component in components[:MAX_COMPONENTS]])
