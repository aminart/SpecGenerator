"""HTTP API for the spec generator.

Exposes the existing Python generation pipeline (context, journeys, Mermaid,
UX/HMI spec) and the document exports to the React frontend. When the
frontend has been built (frontend/dist), it is also served from here so the
whole app runs from a single process.
"""
from __future__ import annotations

import base64
import io
import json
import re
import time
import unicodedata
import zipfile
from functools import lru_cache
from pathlib import Path
from typing import Any, Literal

from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from context_generator import generate_context_markdown
from document_export import (
    diagrams_by_code,
    embed_diagrams_in_markdown,
    build_component_library_summary,
    build_context_docx_from_template,
    build_context_source_payload,
    build_docx_from_template,
    build_export_html,
    format_generation_error,
    get_context_default_title,
    get_context_document_subtitle,
    get_spec_default_title,
    get_spec_document_subtitle,
    is_timeout_error,
    normalize_markdown_title,
)
from journey_analysis import analyze_user_journeys_from_json
from generation_log import generation_journal, set_result
from json_analysis import analyze_json_structure, classify_component_scope
from markdown_cleanup import remove_html_breaks, unwrap_markdown_fence
from drawio_converter import NotADrawioFile
from mapline_converter import NotAMaplineFile
from markdown_converter import SUPPORTED_EXTENSIONS, convert_to_markdown
from mermaid_generator import generate_mermaid_flow_from_context
from app_info import APP_ID, APP_NAME, VERSION
from app_paths import frontend_dist_dir
import history_store
import settings_store
from openai_client import get_missing_settings, get_model_name, is_custom_configured
from settings_api import router as settings_router
from image_annotation import MAX_COMPONENTS, locate_components
from spec_generator import generate_spec
from translation import translate_markdown

SPEC_TEMPLATE_KEY = "ux_hmi_detailed"
FRONTEND_DIST = frontend_dist_dir()

Language = Literal["fr", "en"]
DetailLevel = Literal["compact", "standard", "detailed"]

app = FastAPI(title="Spec Generator API", version=VERSION)
app.include_router(settings_router)


class ModelChoiceMiddleware:
    """Model picked at launch time (header X-StudioDock-Model: "<connection id>|<model>" among the Studio Dock models):
    every call to the AI made while handling the request uses it. Pure ASGI, so the choice reaches the endpoint."""

    def __init__(self, app_: Any) -> None:
        self.app = app_

    async def __call__(self, scope: dict, receive: Any, send: Any) -> None:
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        key = dict(scope.get("headers") or []).get(b"x-studiodock-model", b"").decode("utf-8", "replace").strip()
        with settings_store.use_model(key or None):
            await self.app(scope, receive, send)


app.add_middleware(ModelChoiceMiddleware)


class SourceFile(BaseModel):
    name: str
    content: Any


class ContextRequest(BaseModel):
    designer_description: str = ""
    markdown_sources: list[SourceFile] = Field(default_factory=list)
    json_sources: list[SourceFile] = Field(default_factory=list)
    component_library: Any | None = None
    language: Language = "fr"
    # The interface always wants the most detailed document.
    detail_level: DetailLevel = "detailed"
    mode: Literal["standard", "light"] = "standard"


class MermaidRequest(BaseModel):
    markdown: str
    language: Language = "fr"
    # Sent by the frontend when the diagram it received does not parse: the model fixes it.
    previous_code: str | None = None
    error: str | None = None


class SpecRequest(BaseModel):
    business_context: str = ""
    spec_json: Any
    component_library: Any | None = None
    language: Language = "fr"
    # The interface always wants the most detailed document.
    detail_level: DetailLevel = "detailed"


class SpecComponent(BaseModel):
    id: str = Field(min_length=1, max_length=40)
    name: str = ""
    type: str = ""


class LocateComponentsRequest(BaseModel):
    image_base64: str = Field(min_length=1)
    image_mime: str = "image/png"
    width: int | None = None
    height: int | None = None
    components: list[SpecComponent] = Field(min_length=1)


class MarkdownDocument(BaseModel):
    name: str
    markdown: str


class MarkdownBundleRequest(BaseModel):
    documents: list[MarkdownDocument]


class TranslateRequest(BaseModel):
    markdown: str
    target_language: Language


class HistoryDocument(BaseModel):
    title: str = Field(default="", max_length=300)
    language: Literal["fr", "en"] = "fr"
    # The document as shown (result, translations, spec screenshot and its numbers): kept as is.
    document: dict[str, Any]


class HistoryCreate(HistoryDocument):
    kind: Literal["context", "spec"]


class ExportRequest(BaseModel):
    markdown: str
    language: Language = "fr"
    image_base64: str | None = None
    image_mime: str | None = None
    # Mermaid diagrams of the document drawn as PNG by the frontend: images in Word and HTML.
    diagrams: list[dict[str, str]] = []


def _require_llm() -> None:
    if not is_custom_configured():
        raise HTTPException(
            status_code=503,
            detail=f"Paramètres de connexion incomplets : {', '.join(get_missing_settings())}. Renseignez-les dans Paramètres.",
        )


def _generation_error(exc: Exception) -> HTTPException:
    return HTTPException(status_code=504 if is_timeout_error(exc) else 500, detail=format_generation_error(exc))


def _aggregate_json_sources(sources: list[SourceFile]) -> str:
    if not sources:
        return ""
    if len(sources) == 1:
        return json.dumps(sources[0].content, ensure_ascii=False, indent=2)
    return json.dumps(
        {
            "source_type": "multi_json_context",
            "file_count": len(sources),
            "files": [{"file_name": source.name, "content": source.content} for source in sources],
        },
        ensure_ascii=False,
        indent=2,
    )


def _aggregate_markdown_sources(sources: list[SourceFile]) -> str:
    contents = [(source.name, str(source.content or "").strip()) for source in sources]
    contents = [(name, content) for name, content in contents if content]
    if len(contents) == 1:
        return contents[0][1]
    return "\n\n---\n\n".join(f"# Source Markdown: {name}\n\n{content}" for name, content in contents)


def _component_library_summary(component_library: Any | None) -> str:
    if component_library is None:
        return ""
    return build_component_library_summary(analyze_json_structure(component_library))


@lru_cache(maxsize=16)
def _cached_context_analysis(payload_text: str) -> tuple[dict[str, Any], dict[str, Any]]:
    payload = json.loads(payload_text)
    analysis = analyze_json_structure(payload)
    return analysis, analyze_user_journeys_from_json(payload, analysis)


def _safe_filename(title: str, fallback: str) -> str:
    ascii_title = unicodedata.normalize("NFKD", title).encode("ascii", "ignore").decode("ascii")
    slug = re.sub(r"[^A-Za-z0-9]+", "-", ascii_title).strip("-").lower()
    return slug[:60] or fallback


@app.get("/health")
def portal_health() -> dict[str, str]:
    """Portal contract: answers as soon as the server is up, whatever the AI settings."""
    return {"status": "ok", "app": APP_ID, "name": APP_NAME, "version": VERSION}


@app.get("/api/health")
def health() -> dict[str, Any]:
    return {
        "configured": is_custom_configured(),
        "missing": get_missing_settings(),
        "model": get_model_name(),
        # The model reads images: the component numbers can be placed on the screenshot automatically.
        "vision": settings_store.model_has_vision(),
    }


@app.post("/api/context/generate")
def generate_context(request: ContextRequest) -> dict[str, Any]:
    _require_llm()
    json_text = _aggregate_json_sources(request.json_sources)
    markdown_text = _aggregate_markdown_sources(request.markdown_sources)
    if not json_text and not markdown_text:
        raise HTTPException(status_code=400, detail="Veuillez fournir au moins un JSON global ou un fichier Markdown de contexte.")

    timing_start = time.perf_counter()
    context_source_text, _ = build_context_source_payload(json_text, markdown_text)
    analysis, journey_result = _cached_context_analysis(context_source_text)
    analysis_duration = time.perf_counter() - timing_start

    priority_parts: list[str] = []
    if markdown_text:
        priority_parts.append(f"# Markdown de contexte projet\n\n{markdown_text}")
    if request.designer_description.strip():
        priority_parts.append(f"# Description designer\n\n{request.designer_description.strip()}")

    # The designer description is already in the priority documents: it is not sent twice.
    generation_kwargs = dict(
        json_source=json_text,
        language=request.language,
        detail_level=request.detail_level,
        analysis=analysis,
        component_library_summary=_component_library_summary(request.component_library),
        priority_context_documents="\n\n---\n\n".join(priority_parts),
        detected_journeys=journey_result["journey_markdown"],
    )

    retried_light = False
    llm_start = time.perf_counter()
    sources = [source.name for source in request.json_sources + request.markdown_sources]
    with generation_journal("context", language=request.language, mode=request.mode, sources=sources):
        try:
            try:
                generated = generate_context_markdown(context_mode=request.mode, **generation_kwargs)
            except Exception as exc:
                if request.mode != "standard" or not is_timeout_error(exc):
                    raise
                retried_light = True
                llm_start = time.perf_counter()
                generated = generate_context_markdown(context_mode="light", **generation_kwargs)
        except Exception as exc:
            raise _generation_error(exc) from exc

        set_result(markdown=generated["markdown"], warnings=generated["warnings"], corrected=generated["corrected"], retried_light=retried_light)

    return {
        "markdown": generated["markdown"],
        "warnings": generated["warnings"],
        "corrected": generated["corrected"],
        "journey_markdown": journey_result["journey_markdown"],
        "journey_mermaid": journey_result["journey_mermaid"],
        "retried_light": retried_light,
        "timings": {
            "analysis": round(analysis_duration, 1),
            "llm": round(time.perf_counter() - llm_start, 1),
            "total": round(time.perf_counter() - timing_start, 1),
        },
    }


@app.post("/api/context/mermaid")
def generate_mermaid(request: MermaidRequest) -> dict[str, str]:
    _require_llm()
    with generation_journal("mermaid", language=request.language, fix=bool(request.previous_code and request.error)):
        try:
            return {
                "mermaid": generate_mermaid_flow_from_context(
                    request.markdown, request.language, previous_code=request.previous_code, error=request.error
                )
            }
        except Exception as exc:
            raise _generation_error(exc) from exc



@app.post("/api/spec/locate-components")
def locate_spec_components(request: LocateComponentsRequest) -> dict[str, Any]:
    """Positions of the components table numbers on the screenshot, for a model that reads images."""
    _require_llm()
    if not settings_store.model_has_vision():
        raise HTTPException(
            status_code=400,
            detail="Le modèle configuré ne lit pas les images : placez les numéros à la main, ou cochez « Le modèle lit les images » dans Paramètres si c’est le cas.",
        )
    if not request.image_mime.startswith("image/"):
        raise HTTPException(status_code=400, detail="L’image doit être au format PNG, JPEG ou WEBP.")
    components = [component.model_dump() for component in request.components]
    timing_start = time.perf_counter()
    with generation_journal("locate_components", components=len(components)):
        try:
            positions = locate_components(request.image_base64, request.image_mime, components, request.width, request.height)
        except Exception as exc:
            raise _generation_error(exc) from exc
        set_result(positions=positions)
    return {
        "positions": positions,
        "skipped": max(0, len(components) - MAX_COMPONENTS),
        "timings": {"total": round(time.perf_counter() - timing_start, 1)},
    }


@app.post("/api/spec/generate")
def generate_spec_document(request: SpecRequest) -> dict[str, Any]:
    _require_llm()
    timing_start = time.perf_counter()
    analysis = analyze_json_structure(request.spec_json)
    scope = classify_component_scope(analysis)
    business_context = request.business_context.strip()

    with generation_journal("spec", language=request.language, scope=scope["scope"], has_context=bool(business_context)):
        try:
            generated = generate_spec(
                json_source=json.dumps(request.spec_json, ensure_ascii=False, indent=2),
                # The context goes in once, as the priority source: passing it a second time as
                # business context only doubled the prompt.
                business_context="",
                language=request.language,
                detail_level=request.detail_level,
                template_key=SPEC_TEMPLATE_KEY,
                analysis=analysis,
                custom_template=None,
                component_library_summary=_component_library_summary(request.component_library),
                priority_context_documents=f"# Contexte de référence\n\n{business_context}" if business_context else None,
                component_scope_label=scope["label"],
                component_scope_rationale=scope["rationale"],
            )
        except Exception as exc:
            raise _generation_error(exc) from exc

        set_result(
            markdown=generated["markdown"],
            warnings=generated["warnings"],
            corrected=generated["corrected"],
            inventory=generated["inventory"],
        )

    return {
        "markdown": generated["markdown"],
        "warnings": generated["warnings"],
        "corrected": generated["corrected"],
        "inventory": generated["inventory"],
        "scope": scope,
        "timings": {"total": round(time.perf_counter() - timing_start, 1)},
    }


@app.post("/api/translate/{kind}")
def translate_document(kind: Literal["context", "spec"], request: TranslateRequest) -> dict[str, Any]:
    """Translates a generated (possibly edited) document into the other language."""
    _require_llm()
    if not request.markdown.strip():
        raise HTTPException(status_code=400, detail="Le document à traduire est vide.")
    timing_start = time.perf_counter()
    with generation_journal(f"translate_{kind}", language=request.target_language):
        try:
            translated = translate_markdown(request.markdown, request.target_language)
        except Exception as exc:
            raise _generation_error(exc) from exc
        set_result(markdown=translated["markdown"], warnings=translated["warnings"])
    return {
        "markdown": translated["markdown"],
        "warnings": translated["warnings"],
        "language": request.target_language,
        "timings": {"total": round(time.perf_counter() - timing_start, 1)},
    }


@app.get("/api/history")
def history_list() -> list[dict[str, Any]]:
    """Generated documents kept on this computer, most recent first (without their content)."""
    return history_store.list_entries()


@app.post("/api/history")
def history_create(request: HistoryCreate) -> dict[str, Any]:
    return history_store.create_entry(request.kind, request.title, request.language, request.document)


@app.get("/api/history/{entry_id}")
def history_get(entry_id: str) -> dict[str, Any]:
    entry = history_store.get_entry(entry_id)
    if entry is None:
        raise HTTPException(status_code=404, detail="Ce document n’est plus dans l’historique.")
    return entry


@app.put("/api/history/{entry_id}")
def history_update(entry_id: str, request: HistoryDocument) -> dict[str, Any]:
    saved = history_store.update_entry(entry_id, request.title, request.language, request.document)
    if saved is None:
        raise HTTPException(status_code=404, detail="Ce document n’est plus dans l’historique.")
    return saved


@app.delete("/api/history/{entry_id}")
def history_delete(entry_id: str) -> dict[str, bool]:
    if not history_store.delete_entry(entry_id):
        raise HTTPException(status_code=404, detail="Ce document n’est plus dans l’historique.")
    return {"deleted": True}


@app.post("/api/markdown/convert")
def convert_document(file: UploadFile = File(...)) -> dict[str, str]:
    filename = file.filename or "document"
    extension = Path(filename).suffix.lower()
    if extension not in SUPPORTED_EXTENSIONS:
        raise HTTPException(
            status_code=415,
            detail=f"Format non pris en charge ({extension or 'inconnu'}). Formats acceptés : {', '.join(sorted(SUPPORTED_EXTENSIONS))}.",
        )
    # "schema.drawio.png" -> "schema"
    stem = re.sub(r"\.(drawio|dio)$", "", Path(filename).stem, flags=re.IGNORECASE)
    try:
        markdown_text = convert_to_markdown(file.file.read(), extension, stem)
    except (NotADrawioFile, NotAMaplineFile) as exc:
        raise HTTPException(status_code=422, detail=f"{filename} : {exc}") from exc
    except Exception as exc:
        raise HTTPException(status_code=422, detail=f"Conversion impossible de {filename} : {exc}") from exc
    if not markdown_text.strip():
        raise HTTPException(status_code=422, detail=f"Aucun texte exploitable n'a été trouvé dans {filename}.")
    return {"name": f"{stem}.md", "markdown": markdown_text}


@app.post("/api/markdown/bundle")
def bundle_markdown(request: MarkdownBundleRequest) -> Response:
    buffer = io.BytesIO()
    used_names: set[str] = set()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        for document in request.documents:
            name, index = document.name, 1
            while name in used_names:
                index += 1
                name = f"{Path(document.name).stem}-{index}.md"
            used_names.add(name)
            archive.writestr(name, document.markdown)
    return Response(
        content=buffer.getvalue(),
        media_type="application/zip",
        headers={"Content-Disposition": 'attachment; filename="markdown.zip"'},
    )


@app.post("/api/export/{kind}/{fmt}")
def export_document(kind: Literal["context", "spec"], fmt: Literal["md", "html", "docx"], request: ExportRequest) -> Response:
    # Documents generated before the fence cleanup may still be wrapped in ```markdown.
    request.markdown = remove_html_breaks(unwrap_markdown_fence(request.markdown), request.language)
    if kind == "context":
        title = normalize_markdown_title(request.markdown, get_context_default_title(request.language))
        subtitle = get_context_document_subtitle(request.language)
    else:
        title = normalize_markdown_title(request.markdown, get_spec_default_title(request.language))
        subtitle = get_spec_document_subtitle(request.language)

    image_data = request.image_base64 if kind == "spec" else None
    image_mime = request.image_mime if image_data else None
    filename = _safe_filename(title, kind)
    diagrams = diagrams_by_code(request.diagrams)

    if fmt == "md":
        content: bytes = request.markdown.encode("utf-8")
        media_type = "text/markdown; charset=utf-8"
    elif fmt == "html":
        html_markdown = embed_diagrams_in_markdown(request.markdown, diagrams)
        content = build_export_html(html_markdown, title, subtitle, None, request.language, image_data, image_mime).encode("utf-8")
        media_type = "text/html; charset=utf-8"
    else:
        if kind == "context":
            content = build_context_docx_from_template(request.markdown, title, subtitle, request.language, diagrams)
        else:
            image_bytes = base64.b64decode(image_data) if image_data else None
            content = build_docx_from_template(request.markdown, title, subtitle, request.language, image_bytes, diagrams)
        media_type = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"

    return Response(
        content=content,
        media_type=media_type,
        headers={"Content-Disposition": f'attachment; filename="{filename}.{fmt}"'},
    )


if FRONTEND_DIST.is_dir():
    app.mount("/assets", StaticFiles(directory=FRONTEND_DIST / "assets"), name="assets")

    @app.get("/{full_path:path}", include_in_schema=False)
    def serve_frontend(full_path: str) -> FileResponse:
        candidate = FRONTEND_DIST / full_path
        if full_path and candidate.is_file() and FRONTEND_DIST in candidate.resolve().parents:
            return FileResponse(candidate)
        return FileResponse(FRONTEND_DIST / "index.html")
