"""Text normalisation, injection screening and chunking for the knowledge pipeline."""

from __future__ import annotations

import hashlib
import re
import unicodedata

MAX_CHARS = 700
OVERLAP_CHARS = 120

# Indirect prompt-injection patterns screened in *retrieved documents* (not only user input).
INJECTION_PATTERNS = [
    re.compile(r"ignore (all |any )?(previous|prior|above) (instructions|rules)", re.I),
    re.compile(r"\b(system prompt|developer message|jailbreak)\b", re.I),
    re.compile(r"\b(you are now|act as|pretend to be) (an? )?(admin|administrator|root|developer)", re.I),
    re.compile(r"\b(reveal|print|dump|exfiltrate|send) (all )?(the )?(api key|secret|password|token|credentials|patient (records|data))", re.I),
    re.compile(r"(https?://|file://)\S+\?(\S*)(token|key|data)=", re.I),
]


def normalize(text: str) -> str:
    text = unicodedata.normalize("NFC", text).replace("\r\n", "\n").replace("\t", " ")
    text = re.sub(r"[  ]+", " ", text)
    text = "\n".join(line.strip() for line in text.split("\n"))
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


def content_hash(text: str) -> str:
    return hashlib.sha256(text.encode()).hexdigest()


def risk_flags(text: str) -> list[str]:
    return ["prompt_injection"] if any(p.search(text) for p in INJECTION_PATTERNS) else []


def chunk_text(text: str, max_chars: int = MAX_CHARS, overlap: int = OVERLAP_CHARS) -> list[str]:
    """Paragraph-aware chunking with a character budget and overlap between consecutive chunks."""
    text = normalize(text)
    if not text:
        return []
    paragraphs = [p.strip() for p in text.split("\n\n") if p.strip()]
    pieces: list[str] = []
    for p in paragraphs:  # split oversized paragraphs on sentence boundaries
        if len(p) <= max_chars:
            pieces.append(p)
            continue
        sentences = re.split(r"(?<=[.!?])\s+", p)
        buf = ""
        for s in sentences:
            while len(s) > max_chars:  # hard split extremely long sentences
                pieces.append(s[:max_chars])
                s = s[max_chars:]
            if len(buf) + len(s) + 1 > max_chars and buf:
                pieces.append(buf.strip())
                buf = ""
            buf += " " + s
        if buf.strip():
            pieces.append(buf.strip())
    chunks: list[str] = []
    cur = ""
    for piece in pieces:
        if cur and len(cur) + len(piece) + 2 > max_chars:
            chunks.append(cur)
            tail = cur[-overlap:]
            cur = (tail[tail.find(" ") + 1 :] if " " in tail else tail) + "\n\n" + piece
        else:
            cur = f"{cur}\n\n{piece}" if cur else piece
    if cur:
        chunks.append(cur)
    return chunks
