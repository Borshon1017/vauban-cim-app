"""Retrieval (the R in RAG): search over the project's own texts and the approved comments.

Two sources:
- docs: the "Legend and information" texts of the app (privacy, what is collected, who sees what) in FR and EN,
  and docs/MAP-DATA-AND-API.md (where the map data comes from)
- comments: the approved comments that get_hotspots() already shows on the public map, tied to their square

Two ways to rank the chunks. By default it is lexical (BM25, no API and no key needed). If an embedding endpoint is
configured, it is semantic instead: the index lives in memory as a numpy matrix, and embeddings are cached by text, so
refreshing the comments only embeds the new ones. If the embedding call ever fails, the index drops back to lexical.
"""
import hashlib
import html
import logging
import math
import re
import unicodedata
from collections import Counter
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol

import numpy as np

from .data import Cell

log = logging.getLogger("vauban_agent")


class Embedder(Protocol):
    def embed(self, texts: list[str]) -> np.ndarray: ...


class HashEmbedder:
    """Offline fallback and test embedder: hashed bag of words (and word pairs). Crude, but deterministic."""

    def __init__(self, dim: int = 512):
        self.dim = dim

    def embed(self, texts: list[str]) -> np.ndarray:
        out = np.zeros((len(texts), self.dim), dtype=np.float32)
        for i, t in enumerate(texts):
            words = re.findall(r"\w+", t.lower())
            for tok in words + [a + " " + b for a, b in zip(words, words[1:])]:
                out[i, int(hashlib.md5(tok.encode()).hexdigest(), 16) % self.dim] += 1
        return out


# small French + English stopword list: enough to keep "the / la / de / is / est" from drowning the real words
STOPWORDS = set("""a an and are as at be by can do does for from has have how i in is it its me my of on or our
that the their there these this to was we what when where which who why will with you your
au aux avec ce ces dans de des du elle en est et il ils je la le les leur lui ma mais me mes moi mon ne nos notre nous
on ou par pas pour qu que qui sa se ses son sur ta te tes toi ton tu un une vos votre vous y ont sont suis es
quoi quel quelle quels quelles comment pourquoi""".split())


def tokenize(text: str) -> list[str]:
    """Lowercase, strip accents, drop stopwords and short words, cut a plural 's' / 'x' (crossings = crossing)."""
    text = unicodedata.normalize("NFKD", text.lower()).encode("ascii", "ignore").decode()
    out = []
    for w in re.findall(r"[a-z0-9]+", text):
        if w in STOPWORDS or len(w) < 2:
            continue
        if len(w) > 3 and w[-1] in "sx":
            w = w[:-1]
        out.append(w)
    return out


@dataclass
class Chunk:
    id: str
    kind: str          # "doc" or "comment"
    text: str
    meta: dict


def _clean(s: str) -> str:
    s = re.sub(r"<[^>]+>", "", s.replace("\\n", " "))
    return html.unescape(s).replace(" ", " ").replace("‑", "-").strip()


def app_info_chunks(i18n_js: Path) -> list[Chunk]:
    """The info.* texts for each language, read straight from src/i18n.js."""
    src = i18n_js.read_text(encoding="utf-8")
    sections = {"fr": src[src.index("  fr: {"):src.index("  en: {")], "en": src[src.index("  en: {"):]}
    chunks = []
    for lang, block in sections.items():
        for key, _, val in re.findall(r"'(info\.[\w.]+)':\s*([\"'])((?:(?!\2)[^\\]|\\.)*)\2", block):
            text = _clean(val)
            if len(text) > 40:
                chunks.append(Chunk(f"doc:{key}.{lang}", "doc", text, {"lang": lang, "source": "app info"}))
    return chunks


def markdown_chunks(md: Path, source: str) -> list[Chunk]:
    parts = re.split(r"\n(?=## )", md.read_text(encoding="utf-8"))
    out = []
    for i, part in enumerate(parts):
        text = re.sub(r"`", "", part).strip()
        if len(text) > 80:
            out.append(Chunk(f"doc:{md.stem.lower()}-{i}", "doc", text[:1800], {"lang": "en", "source": source}))
    return out


def comment_chunks(cells: list[Cell]) -> list[Chunk]:
    out = []
    for c in cells:
        for j, text in enumerate(dict.fromkeys(c.comments)):   # same comment twice in a square: keep one
            out.append(Chunk(f"comment:{c.id}:{j}", "comment", text,
                             {"cell": c.id, "topic": c.topic, "lat": round(c.lat, 6), "lon": round(c.lon, 6)}))
    return out


class KnowledgeIndex:
    """Search over docs and comments. embedder=None means lexical (BM25)."""

    def __init__(self, embedder: Embedder | None = None):
        self.embedder = embedder
        self._cache: dict[str, np.ndarray] = {}
        self.docs: list[Chunk] = []
        self.comments: list[Chunk] = []
        self._matrix = np.zeros((0, 1), dtype=np.float32)
        self._rows: list[Chunk] = []
        self._tf: list[Counter] = []
        self._df: Counter = Counter()
        self._avg_len = 1.0

    @property
    def mode(self) -> str:
        return "embeddings" if self.embedder else "lexical"

    def _vectors(self, texts: list[str]) -> np.ndarray:
        missing = [t for t in dict.fromkeys(texts) if t not in self._cache]
        if missing:
            for t, v in zip(missing, self.embedder.embed(missing)):
                n = np.linalg.norm(v)
                self._cache[t] = v / n if n else v
        return np.stack([self._cache[t] for t in texts]) if texts else np.zeros((0, 1), dtype=np.float32)

    def _rebuild(self) -> None:
        self._rows = self.docs + self.comments
        texts = [c.text for c in self._rows]
        if self.embedder:
            try:
                self._matrix = self._vectors(texts)
                return
            except Exception as e:    # the embedding service is down, out of credit, ...: never take the app down with it
                log.warning("embeddings unavailable (%s: %s); using lexical search instead", type(e).__name__, str(e)[:120])
                self.embedder = None
        self._tf = [Counter(tokenize(t)) for t in texts]
        self._df = Counter(w for tf in self._tf for w in tf)
        self._avg_len = (sum(sum(tf.values()) for tf in self._tf) / len(self._tf)) if self._tf else 1.0

    def set_docs(self, docs: list[Chunk]) -> None:
        self.docs = docs
        self._rebuild()

    def set_comments(self, comments: list[Chunk]) -> None:
        if [c.id + c.text for c in comments] != [c.id + c.text for c in self.comments]:
            self.comments = comments
            self._rebuild()

    def _bm25(self, query: str, k1: float = 1.5, b: float = 0.75) -> np.ndarray:
        n = len(self._rows)
        scores = np.zeros(n)
        for w in set(tokenize(query)):
            df = self._df.get(w, 0)
            if not df:
                continue
            idf = math.log(1 + (n - df + 0.5) / (df + 0.5))
            for i, tf in enumerate(self._tf):
                f = tf.get(w, 0)
                if f:
                    scores[i] += idf * f * (k1 + 1) / (f + k1 * (1 - b + b * sum(tf.values()) / self._avg_len))
        return scores

    def search(self, query: str, k: int = 5, kind: str | None = None, topic: str | None = None) -> list[tuple[Chunk, float]]:
        if not self._rows:
            return []
        if self.embedder:
            try:
                return self._top(self._matrix @ self._vectors([query])[0], k, kind, topic)
            except Exception as e:    # the embedding service stopped answering: switch to lexical for good
                log.warning("query embedding failed (%s); using lexical search instead", type(e).__name__)
                self.embedder = None
                self._rebuild()
        return self._top(self._bm25(query), k, kind, topic)

    def _top(self, scores, k, kind, topic):
        hits = []
        for i in np.argsort(-scores):
            c = self._rows[int(i)]
            if self.embedder is None and scores[i] <= 0:
                break                         # lexical: no shared word, no hit
            if (kind and c.kind != kind) or (topic and c.meta.get("topic", topic) != topic):
                continue
            hits.append((c, float(scores[i])))
            if len(hits) == k:
                break
        return hits
