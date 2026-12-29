"""Build the assistant's vector knowledge base: the user-facing app knowledge, the method notes and every product name.

Embeddings come from the Worker (POST /api/admin/agent/embed, admin token), which calls the same embedding model the assistant
uses when a question arrives, so the two always match. Only chunks whose text changed are embedded again.
"""
from __future__ import annotations

import os
import time
from pathlib import Path

import requests

from . import agent_data

ROOT = Path(__file__).resolve().parents[2]
UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) tereflow-pipeline"}
DEFAULT_SITE = "https://tereflow.tiwaak.com"


def knowledge_chunks(conn) -> list:
    out = []
    kb = ROOT / "docs" / "agent-knowledge.md"
    if kb.exists():
        out += agent_data.chunk_markdown(kb.read_text(encoding="utf-8"), "app", "/guide")
    from . import product_intel
    for k, v in product_intel.METHODS.items():
        if isinstance(v, str):
            out.append({"source": "method", "ref": k, "title": f"Method: {k}", "url": "/intel", "body": f"Method: {k}\n{v}"[:1900]})
    out += agent_data.product_chunks(conn)
    return out


def make_embedder(site: str, token: str):
    url = site.rstrip("/") + "/api/admin/agent/embed"

    def embed(texts: list) -> list:
        last = None
        for attempt in range(4):
            try:
                r = requests.post(url, json={"texts": texts}, headers={**UA, "Authorization": f"Bearer {token}"}, timeout=120)
                if r.status_code == 200:
                    return r.json()["vectors"]
                last = f"HTTP {r.status_code}: {r.text[:200]}"
                if r.status_code in (400, 401, 403, 404):
                    break
            except requests.RequestException as e:
                last = str(e)
            time.sleep(2 + attempt * 3)
        raise RuntimeError(f"Embedding failed: {last}")

    return embed


def run(conn, site: str | None = None, dry_run: bool = False, log=print) -> dict:
    chunks = knowledge_chunks(conn)
    by = {}
    for c in chunks:
        by[c["source"]] = by.get(c["source"], 0) + 1
    log(f"chunks by source: {by}")
    if dry_run:
        return {"chunks": len(chunks), "by_source": by}
    token = (os.environ.get("TEREFLOW_ADMIN_TOKEN") or "").strip().strip('"')
    if not token:
        raise RuntimeError("TEREFLOW_ADMIN_TOKEN is not set (it is in .env); the Worker needs it to embed text.")
    site = site or os.environ.get("PUBLIC_SITE_URL") or DEFAULT_SITE
    meta = requests.get(site.rstrip("/") + "/api/admin/agent/settings", headers={**UA, "Authorization": f"Bearer {token}"}, timeout=60)
    if meta.status_code != 200:
        raise RuntimeError(f"Could not read assistant settings from {site}: HTTP {meta.status_code}")
    model = meta.json()["embedding_model"]
    res = agent_data.index_chunks(conn, chunks, make_embedder(site, token), model, log=log)
    log(res)
    return res
