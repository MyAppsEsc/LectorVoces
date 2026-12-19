"""LectorVoces: lector de PDF en voz alta con voces naturales y voces clonadas.

Servidor FastAPI. Todo el estado (libros, voces, posición, caché de audio)
vive en el navegador; el servidor solo transforma: texto -> audio, audio -> audio limpio,
PDF escaneado -> texto (OCR), varios audios -> un MP3.
"""
import asyncio
import base64
import hashlib
import os
import secrets
import shutil
import subprocess
import tempfile
import time
import uuid
from pathlib import Path

import edge_tts
import httpx
from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

APP_PASSWORD = os.environ.get("APP_PASSWORD", "")
REPLICATE_API_TOKEN = os.environ.get("REPLICATE_API_TOKEN", "")
REPLICATE_MODEL = os.environ.get("REPLICATE_MODEL", "resemble-ai/chatterbox-multilingual")
GEMINI_API_KEY = os.environ.get("GEMINI_API_KEY", "")
GEMINI_MODEL = os.environ.get("GEMINI_MODEL", "")   # vacío = elegir solo un modelo Flash gratuito
STATIC_DIR = Path(__file__).resolve().parent.parent / "static"

app = FastAPI(title="LectorVoces")


# ---------------------------------------------------------------- seguridad
def check_auth(x_app_password: str = Header(default="")):
    if APP_PASSWORD and not secrets.compare_digest(x_app_password, APP_PASSWORD):
        raise HTTPException(status_code=401, detail="Contraseña incorrecta")


def run_ffmpeg(args: list[str], timeout: int = 300):
    proc = subprocess.run(
        ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", *args],
        capture_output=True, timeout=timeout,
    )
    if proc.returncode != 0:
        raise HTTPException(500, f"ffmpeg: {proc.stderr.decode(errors='ignore')[-400:]}")


# Efecto "grabación antigua": banda telefónica de gramófono + ligera saturación
# + un poco de ruido de fondo. Se aplica al audio generado si se pide.
VINTAGE_FILTER = (
    "highpass=f=300,lowpass=f=3400,"
    "acompressor=threshold=-18dB:ratio=4:attack=5:release=60,"
    "aecho=0.8:0.5:18:0.12,"
    "volume=1.3"
)


def apply_vintage(src: Path, dst: Path, strength: str):
    if strength == "fuerte":
        noise = "anoisesrc=color=brown:amplitude=0.035:r=24000"
        vol = "0.9"
    else:
        noise = "anoisesrc=color=pink:amplitude=0.012:r=24000"
        vol = "1.0"
    run_ffmpeg([
        "-i", str(src), "-f", "lavfi", "-i", noise,
        "-filter_complex",
        f"[0:a]aresample=24000,{VINTAGE_FILTER}[v];[1:a]volume={vol}[n];"
        f"[v][n]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[out]",
        "-map", "[out]", "-ac", "1", "-b:a", "64k", str(dst),
    ])


def to_mp3(src: Path, dst: Path):
    run_ffmpeg(["-i", str(src), "-ac", "1", "-ar", "24000", "-b:a", "64k", str(dst)])


# ---------------------------------------------------------------- voces
_voice_cache: dict = {"t": 0, "voices": []}


@app.get("/api/config", dependencies=[Depends(check_auth)])
async def config():
    return {"cloning": bool(REPLICATE_API_TOKEN), "model": REPLICATE_MODEL, "fonetica": bool(GEMINI_API_KEY)}


@app.get("/api/ping")
async def ping(x_app_password: str = Header(default="")):
    ok = not APP_PASSWORD or secrets.compare_digest(x_app_password, APP_PASSWORD)
    return {"ok": True, "auth": ok, "needsPassword": bool(APP_PASSWORD)}


@app.get("/api/selftest")
async def selftest():
    """Comprueba que la voz gratuita responde (sin datos del usuario)."""
    with tempfile.TemporaryDirectory() as td:
        out = Path(td) / "t.mp3"
        try:
            await edge_tts_to_file(TTSRequest(text="Prueba de voz."), out)
            return {"edge": "ok", "bytes": out.stat().st_size, "cloning": bool(REPLICATE_API_TOKEN)}
        except Exception as e:
            return {"edge": "error", "detail": str(getattr(e, "detail", e)), "cloning": bool(REPLICATE_API_TOKEN)}


@app.get("/api/voices", dependencies=[Depends(check_auth)])
async def voices():
    if time.time() - _voice_cache["t"] > 86400 or not _voice_cache["voices"]:
        try:
            allv = await edge_tts.list_voices()
        except Exception as e:  # sin red o servicio caído
            raise HTTPException(502, f"No se pudo obtener la lista de voces: {e}")
        sel = [
            {
                "id": v["ShortName"],
                "name": v.get("FriendlyName", v["ShortName"]),
                "locale": v["Locale"],
                "gender": v.get("Gender", ""),
            }
            for v in allv
            if v["Locale"].startswith(("es-", "ca-", "gl-", "eu-", "en-", "fr-", "it-", "pt-", "de-"))
        ]
        sel.sort(key=lambda v: (not v["locale"].startswith("es-ES"), not v["locale"].startswith("es-"), v["locale"], v["id"]))
        _voice_cache.update(t=time.time(), voices=sel)
    return _voice_cache["voices"]


class TTSRequest(BaseModel):
    text: str
    engine: str = "edge"          # "edge" (gratis) | "clone" (Replicate)
    voice: str = "es-ES-AlvaroNeural"
    rate: int = 0                 # -50..+50 (%)
    pitch: int = 0                # -50..+50 (Hz)
    reference: str | None = None  # data URI mp3 de la voz de referencia (clonación)
    exaggeration: float = 0.5
    cfg_weight: float = 0.5
    temperature: float = 0.8
    seed: int = 0
    language: str = "es"
    vintage: str = "no"           # "no" | "suave" | "fuerte"


async def edge_tts_to_file(req: TTSRequest, out: Path):
    rate = f"{max(-50, min(100, req.rate)):+d}%"
    pitch = f"{max(-50, min(50, req.pitch)):+d}Hz"
    last = None
    for attempt in range(3):
        try:
            comm = edge_tts.Communicate(req.text, req.voice, rate=rate, pitch=pitch)
            await comm.save(str(out))
            if out.stat().st_size > 0:
                return
        except Exception as e:
            last = e
            await asyncio.sleep(1 + attempt)
    raise HTTPException(502, f"Fallo en la voz gratuita: {last}")


async def replicate_tts_to_file(req: TTSRequest, out: Path):
    if not REPLICATE_API_TOKEN:
        raise HTTPException(400, "Falta REPLICATE_API_TOKEN en el servidor (Render > Environment).")
    if not req.reference:
        raise HTTPException(400, "Esta voz no tiene audio de referencia.")
    payload = {
        "input": {
            "text_to_synthesize": req.text[:300],
            "language_id": req.language,
            "reference_audio": req.reference,
            "exaggeration": req.exaggeration,
            "cfg_weight": req.cfg_weight,
            "temperature": req.temperature,
        }
    }
    if req.seed:
        payload["input"]["seed"] = req.seed
    headers = {
        "Authorization": f"Bearer {REPLICATE_API_TOKEN}",
        "Content-Type": "application/json",
        "Prefer": "wait=60",
    }
    url = f"https://api.replicate.com/v1/models/{REPLICATE_MODEL}/predictions"
    async with httpx.AsyncClient(timeout=180) as client:
        r = await client.post(url, json=payload, headers=headers)
        if r.status_code >= 400:
            raise HTTPException(502, f"Replicate {r.status_code}: {r.text[:400]}")
        pred = r.json()
        t0 = time.time()
        while pred.get("status") not in ("succeeded", "failed", "canceled"):
            if time.time() - t0 > 300:
                raise HTTPException(504, "Replicate tardó demasiado.")
            await asyncio.sleep(1.5)
            r = await client.get(pred["urls"]["get"], headers=headers)
            pred = r.json()
        if pred["status"] != "succeeded":
            raise HTTPException(502, f"Replicate: {pred.get('error') or pred['status']}")
        output = pred["output"]
        if isinstance(output, list):
            output = output[-1]
        if isinstance(output, dict):
            output = output.get("audio") or next(iter(output.values()))
        a = await client.get(output, headers={"Authorization": f"Bearer {REPLICATE_API_TOKEN}"}, follow_redirects=True)
        if a.status_code >= 400:
            raise HTTPException(502, "No se pudo descargar el audio de Replicate.")
        raw = out.with_suffix(".src")
        raw.write_bytes(a.content)
        to_mp3(raw, out)


@app.post("/api/tts", dependencies=[Depends(check_auth)])
async def tts(req: TTSRequest):
    text = req.text.strip()
    if not text:
        raise HTTPException(400, "Texto vacío")
    req.text = text
    with tempfile.TemporaryDirectory() as td:
        out = Path(td) / "a.mp3"
        if req.engine == "clone":
            await replicate_tts_to_file(req, out)
        else:
            await edge_tts_to_file(req, out)
        if req.vintage in ("suave", "fuerte"):
            v = Path(td) / "v.mp3"
            await asyncio.to_thread(apply_vintage, out, v, req.vintage)
            out = v
        data = out.read_bytes()
    return Response(content=data, media_type="audio/mpeg", headers={"Cache-Control": "no-store"})


# ---------------------------------------------------------------- palabras extranjeras → fonética (Gemini)
GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta"
_gemini_model: dict = {"name": GEMINI_MODEL}

PROMPT_FONETICA = """Eres un experto en fonética para audiolibros en español de España.
En el texto de abajo, busca las palabras, nombres propios y expresiones que estén en OTRO idioma
(inglés, francés, alemán, italiano, latín, catalán, euskera, gallego, portugués, ruso transcrito, etc.)
y que un lector de voz español pronunciaría mal si las leyera tal como están escritas.

Para cada una, escribe cómo se pronuncian usando la ortografía española, con tilde en la sílaba tónica,
para que una voz sintética española las diga de forma natural. Ejemplos:
Shakespeare → Chéikspir · Wall Street → Uol Estrit · Goethe → Gúete · Bordeaux → Bordó ·
Churchill → Chérchil · Mussolini → Musolíni · Hitler → Jítler · Washington → Uóshinton ·
Wehrmacht → Vérmajt · Luftwaffe → Luftváfe · sine qua non → síne kua non · Sant Jordi → San Yordi ·
Gestapo → Guestápo · jazz → yas · whisky → güíski · Renault → Renó · Chamberlain → Chéimberlen

NO incluyas: palabras españolas; nombres que en español se leen igual o casi igual (Roma, París, Londres,
Alemania, Francia, Hugo, Napoleón, Marx); siglas (ONU, URSS); nombres ya castellanizados.
Usa como clave el texto EXACTO tal como aparece (mismas mayúsculas y tildes).
Responde SOLO con un objeto JSON {"original": "pronunciación", ...}. Si no hay ninguna, responde {}.

TEXTO:
"""


async def _elegir_modelo_gemini(client: httpx.AsyncClient) -> str:
    if _gemini_model["name"]:
        return _gemini_model["name"]
    r = await client.get(f"{GEMINI_URL}/models", params={"key": GEMINI_API_KEY, "pageSize": 200})
    r.raise_for_status()
    modelos = [m for m in r.json().get("models", [])
               if "generateContent" in m.get("supportedGenerationMethods", [])]
    nombres = [m["name"].split("/", 1)[-1] for m in modelos]
    malos = ("image", "tts", "audio", "live", "embedding", "vision", "thinking", "exp", "learnlm", "gemma")
    def puntos(n: str):
        if any(b in n for b in malos):
            return -1
        p = 0
        if "flash-lite" in n: p += 30
        elif "flash" in n: p += 20
        if "preview" in n: p -= 5
        if "latest" in n: p += 2
        # preferir versiones más nuevas
        import re as _re
        v = _re.findall(r"(\d+)\.(\d+)", n)
        if v: p += int(v[0][0]) * 0.5 + int(v[0][1]) * 0.05
        return p
    candidatos = sorted([n for n in nombres if puntos(n) >= 0], key=puntos, reverse=True)
    if not candidatos:
        raise HTTPException(502, "No encuentro un modelo Gemini disponible para esta clave.")
    _gemini_model["name"] = candidatos[0]
    return candidatos[0]


class FoneticaRequest(BaseModel):
    texto: str


@app.post("/api/fonetica", dependencies=[Depends(check_auth)])
async def fonetica(req: FoneticaRequest):
    if not GEMINI_API_KEY:
        raise HTTPException(400, "Falta GEMINI_API_KEY en el servidor.")
    texto = req.texto[:12000]
    import json as _json
    async with httpx.AsyncClient(timeout=120) as client:
        modelo = await _elegir_modelo_gemini(client)
        cuerpo = {
            "contents": [{"role": "user", "parts": [{"text": PROMPT_FONETICA + texto}]}],
            "generationConfig": {"temperature": 0.1, "responseMimeType": "application/json"},
        }
        ultimo = ""
        for intento in range(4):
            r = await client.post(f"{GEMINI_URL}/models/{modelo}:generateContent",
                                  params={"key": GEMINI_API_KEY}, json=cuerpo)
            if r.status_code == 429:             # límite por minuto del plan gratuito: esperar
                await asyncio.sleep(15 * (intento + 1)); ultimo = "límite de uso de Gemini"; continue
            if r.status_code == 404 and not GEMINI_MODEL:   # modelo retirado: elegir otro
                _gemini_model["name"] = ""; modelo = await _elegir_modelo_gemini(client); continue
            if r.status_code >= 400:
                raise HTTPException(502, f"Gemini {r.status_code}: {r.text[:300]}")
            try:
                partes = r.json()["candidates"][0]["content"]["parts"]
                bruto = "".join(p.get("text", "") for p in partes).strip()
                bruto = bruto.strip("`").removeprefix("json").strip()
                mapa = _json.loads(bruto) if bruto else {}
            except Exception as e:
                ultimo = f"respuesta no válida ({e})"; continue
            if not isinstance(mapa, dict):
                mapa = {}
            # solo palabras que aparecen de verdad en el texto
            limpio = {str(k).strip(): str(v).strip() for k, v in mapa.items()
                      if isinstance(k, str) and isinstance(v, str) and k.strip() and v.strip()
                      and k.strip() in texto and k.strip() != v.strip() and len(k) <= 60}
            return {"mapa": limpio, "modelo": modelo}
    raise HTTPException(502, f"Gemini no respondió bien: {ultimo}")


# ---------------------------------------------------------------- preparar referencia
@app.post("/api/voice/prepare", dependencies=[Depends(check_auth)])
async def prepare_voice(
    file: UploadFile = File(...),
    start: float = Form(0),
    duration: float = Form(20),
    clean: str = Form("normal"),  # "no" | "normal" | "fuerte"
):
    """Recorta y limpia una grabación (audio o vídeo) para usarla como voz de referencia."""
    duration = max(3.0, min(30.0, duration))
    with tempfile.TemporaryDirectory() as td:
        src = Path(td) / ("in" + Path(file.filename or "x").suffix[:8])
        with src.open("wb") as f:
            shutil.copyfileobj(file.file, f)
        filters = []
        if clean in ("normal", "fuerte"):
            # Grabaciones antiguas: quitar zumbido grave, siseo agudo y ruido de fondo
            filters += ["highpass=f=90", "lowpass=f=7500"]
            filters += ["afftdn=nf=-25:nr=12" if clean == "normal" else "afftdn=nf=-20:nr=24:nt=w",]
            if clean == "fuerte":
                filters += ["adeclick", "anlmdn=s=7"]
        filters += ["loudnorm=I=-18:TP=-2:LRA=11", "silenceremove=start_periods=1:start_threshold=-45dB"]
        out = Path(td) / "ref.mp3"
        await asyncio.to_thread(run_ffmpeg, [
            "-ss", str(max(0.0, start)), "-t", str(duration), "-i", str(src),
            "-vn", "-af", ",".join(filters), "-ac", "1", "-ar", "24000", "-b:a", "48k", str(out),
        ])
        data = out.read_bytes()
    if len(data) < 2000:
        raise HTTPException(400, "El fragmento resultante está vacío; revisa el inicio y la duración.")
    return {"dataUri": "data:audio/mpeg;base64," + base64.b64encode(data).decode(), "bytes": len(data)}


@app.post("/api/voice/probe", dependencies=[Depends(check_auth)])
async def probe(file: UploadFile = File(...)):
    with tempfile.TemporaryDirectory() as td:
        src = Path(td) / ("in" + Path(file.filename or "x").suffix[:8])
        with src.open("wb") as f:
            shutil.copyfileobj(file.file, f)
        p = subprocess.run(
            ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", str(src)],
            capture_output=True, text=True,
        )
    try:
        return {"duration": float(p.stdout.strip())}
    except ValueError:
        raise HTTPException(400, "No reconozco ese archivo de audio o vídeo.")


# ---------------------------------------------------------------- OCR (PDF escaneados)
OCR_JOBS: dict[str, dict] = {}
OCR_DIR = Path(tempfile.gettempdir()) / "lector_ocr"
OCR_DIR.mkdir(exist_ok=True)


def _ocr_worker(job_id: str, pdf: Path, pages: list[int], lang: str):
    job = OCR_JOBS[job_id]
    try:
        for i, p in enumerate(pages):
            if job.get("cancel"):
                break
            base = pdf.parent / f"p{p}"
            subprocess.run(
                ["pdftoppm", "-r", "250", "-gray", "-f", str(p), "-l", str(p), "-png", "-singlefile", str(pdf), str(base)],
                capture_output=True, timeout=120,
            )
            img = base.with_suffix(".png")
            text = ""
            if img.exists():
                r = subprocess.run(["tesseract", str(img), "-", "-l", lang, "--psm", "3"],
                                   capture_output=True, text=True, timeout=180)
                text = r.stdout
                img.unlink(missing_ok=True)
            job["pages"][str(p)] = text
            job["done"] = i + 1
        job["status"] = "done"
    except Exception as e:
        job["status"] = "error"
        job["error"] = str(e)
    finally:
        shutil.rmtree(pdf.parent, ignore_errors=True)


@app.post("/api/ocr", dependencies=[Depends(check_auth)])
async def ocr_start(file: UploadFile = File(...), pages: str = Form(""), lang: str = Form("spa")):
    job_id = uuid.uuid4().hex[:12]
    d = OCR_DIR / job_id
    d.mkdir()
    pdf = d / "in.pdf"
    with pdf.open("wb") as f:
        shutil.copyfileobj(file.file, f)
    if pages.strip():
        plist = sorted({int(x) for x in pages.split(",") if x.strip().isdigit()})
    else:
        info = subprocess.run(["pdfinfo", str(pdf)], capture_output=True, text=True).stdout
        n = next((int(l.split()[-1]) for l in info.splitlines() if l.startswith("Pages:")), 0)
        plist = list(range(1, n + 1))
    if lang not in ("spa", "eng", "fra", "ita", "por", "deu", "cat", "spa+eng"):
        lang = "spa"
    OCR_JOBS[job_id] = {"status": "running", "total": len(plist), "done": 0, "pages": {}, "t": time.time()}
    asyncio.get_running_loop().run_in_executor(None, _ocr_worker, job_id, pdf, plist, lang)
    # limpieza de trabajos viejos
    for k in [k for k, v in OCR_JOBS.items() if time.time() - v["t"] > 6 * 3600]:
        OCR_JOBS.pop(k, None)
    return {"job": job_id, "total": len(plist)}


@app.get("/api/ocr/{job_id}", dependencies=[Depends(check_auth)])
async def ocr_status(job_id: str, since: int = 0):
    job = OCR_JOBS.get(job_id)
    if not job:
        raise HTTPException(404, "Trabajo no encontrado (¿se reinició el servidor?)")
    return {"status": job["status"], "total": job["total"], "done": job["done"],
            "error": job.get("error"), "pages": job["pages"]}


@app.delete("/api/ocr/{job_id}", dependencies=[Depends(check_auth)])
async def ocr_cancel(job_id: str):
    if job_id in OCR_JOBS:
        OCR_JOBS[job_id]["cancel"] = True
    return {"ok": True}


# ---------------------------------------------------------------- exportar
@app.post("/api/merge", dependencies=[Depends(check_auth)])
async def merge(files: list[UploadFile] = File(...), title: str = Form("audio"), gap: float = Form(0.35)):
    """Une varios fragmentos de audio en un único MP3 con una pausa entre ellos."""
    if len(files) > 2000:
        raise HTTPException(400, "Demasiados fragmentos")
    with tempfile.TemporaryDirectory() as td:
        tdp = Path(td)
        silence = tdp / "sil.wav"
        run_ffmpeg(["-f", "lavfi", "-i", "anullsrc=r=24000:cl=mono", "-t", str(max(0, min(3, gap))), str(silence)])
        lst = tdp / "list.txt"
        lines = []
        for i, f in enumerate(files):
            raw = tdp / f"{i:05d}.mp3"
            with raw.open("wb") as o:
                shutil.copyfileobj(f.file, o)
            wav = tdp / f"{i:05d}.wav"
            await asyncio.to_thread(run_ffmpeg, ["-i", str(raw), "-ac", "1", "-ar", "24000", str(wav)])
            lines.append(f"file '{wav}'")
            if gap > 0:
                lines.append(f"file '{silence}'")
        lst.write_text("\n".join(lines))
        out = tdp / "out.mp3"
        await asyncio.to_thread(run_ffmpeg, ["-f", "concat", "-safe", "0", "-i", str(lst),
                                             "-ac", "1", "-b:a", "96k", str(out)], 900)
        data = out.read_bytes()
    safe = "".join(c for c in title if c.isalnum() or c in " -_").strip() or "audio"
    return Response(content=data, media_type="audio/mpeg",
                    headers={"Content-Disposition": f'attachment; filename="{safe}.mp3"'})


# ---------------------------------------------------------------- frontend
@app.get("/")
async def index():
    return FileResponse(STATIC_DIR / "index.html", headers={"Cache-Control": "no-cache"})


app.mount("/", StaticFiles(directory=STATIC_DIR), name="static")
