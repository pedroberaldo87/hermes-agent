"""Images a room member shares with ``MEDIA:<absolute path>`` in its settled reply.

The room log never carries a host path a viewer could resolve, so the image bytes become ordinary
event-bound room attachments when the reply is published. Paths are checked under the authoring
member's own profile (its delivery policy and, on Docker, its sandbox mounts). Only images are taken:
a tag for any other file type stays in the text exactly as the member wrote it.
"""

from __future__ import annotations

import hashlib
import logging
import os
import re
from collections.abc import Iterator, Mapping, Sequence
from contextlib import contextmanager
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any

from gateway.hosted_room_attachments import (
    MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS_PER_MESSAGE, MAX_MESSAGE_ATTACHMENT_BYTES, AttachmentError,
    AttachmentQuotaError, HostedRoomAttachmentStore)
from gateway.hosted_room_discussion import EventPlan, PublicationPlan, is_pass_text

logger = logging.getLogger(__name__)

_IMAGE_EXTS = frozenset({".png", ".jpg", ".jpeg", ".gif", ".webp"})
_MANIFEST_FIELDS = ("attachment_id", "kind", "name", "size", "mime")
_MAX_NAME_CHARS = 120


class _Refused(Exception):
    """This image is not shared; the message is the reason the room reads."""


@dataclass(frozen=True)
class MemberImages:
    """The reply text without its image tags, and the stored images it shares."""
    text: str
    manifest: tuple[dict[str, Any], ...]


def _image_tags(text: str) -> list[tuple[int, int, str]]:
    """``(start, end, path)`` of each image tag; tags in code, quotes and JSON values are examples."""
    from gateway.platforms.base import _mask_media_scan_text, _media_tag_matches, _normalize_media_tag_path
    tags = []
    for match in _media_tag_matches(_mask_media_scan_text(text)):
        path = _normalize_media_tag_path(match.group("path"))
        if os.path.splitext(path)[1].lower() in _IMAGE_EXTS:
            tags.append((*match.span(), path))
    return tags


def _display_name(path: str) -> str:
    """The file's own name, bounded and printable: never its directory."""
    name = "".join(c for c in re.split(r"[\\/]", path)[-1] if c.isprintable() and c not in "[]").strip()
    stem, ext = os.path.splitext(name)
    return stem[:_MAX_NAME_CHARS] + ext if stem else "image" + ext


def _read_image(path: str) -> tuple[bytes, str]:
    from gateway.platforms.base import validate_media_delivery_path
    from gateway.session_ingress_media import sniff_image_mime
    if (safe := validate_media_delivery_path(path)) is None:
        raise _Refused("file not found or not allowed")
    try:
        with open(safe, "rb") as handle:
            data = handle.read(MAX_ATTACHMENT_BYTES + 1)
    except OSError as exc:
        raise _Refused("file could not be read") from exc
    if len(data) > MAX_ATTACHMENT_BYTES:
        raise _Refused(f"larger than {MAX_ATTACHMENT_BYTES // 1_000_000} MB")
    if (mime := sniff_image_mime(data)) is None:
        raise _Refused("not a PNG, JPEG, GIF or WebP image")
    return data, mime


def store_member_images(
    store: HostedRoomAttachmentStore, *, room_id: str, task_id: str, text: str, home: Path | None,
) -> MemberImages | None:
    """Store the images *text* shares, or None when it names none.

    A refused image leaves a short notice with its file name and the reason, so it never holds the reply
    back. Uploads are keyed by turn, position and content: a repeated publication reuses them, and a file
    that changed in between is a new upload while the unused one expires. Storage failures propagate, and
    the room prepares the same settled turn again.
    """
    if not (tags := _image_tags(text)):
        return None
    from gateway.run import _profile_runtime_scope
    digest = task_id.removeprefix("dtask:")
    manifest: list[dict[str, Any]] = []
    outcomes: dict[str, str] = {}
    names: list[str] = []
    total = 0

    def share(path: str) -> str:
        nonlocal total
        name = _display_name(path)
        try:
            if home is None:
                raise _Refused("this bot's profile is not available")
            if len(manifest) >= MAX_ATTACHMENTS_PER_MESSAGE:
                raise _Refused(f"at most {MAX_ATTACHMENTS_PER_MESSAGE} images per message")
            data, mime = _read_image(path)
            if total + len(data) > MAX_MESSAGE_ATTACHMENT_BYTES:
                raise _Refused(f"images exceed {MAX_MESSAGE_ATTACHMENT_BYTES // 1_000_000} MB per message")
            saved = store.put(
                room_id=room_id, kind="image", name=name, mime=mime, data=data,
                upload_id=f"dmedia:{digest}:{len(manifest)}:{hashlib.sha256(data).hexdigest()[:16]}")
        except _Refused as exc:
            return f"[Image not shared: {name} ({exc})]"
        except AttachmentQuotaError:
            return f"[Image not shared: {name} (attachment storage is full)]"
        except AttachmentError as exc:
            logger.warning("room %s: member image refused: %s", room_id, exc)
            return f"[Image not shared: {name} (could not be stored)]"
        manifest.append({key: saved[key] for key in _MANIFEST_FIELDS})
        names.append(name)
        total += len(data)
        return ""

    pieces, cursor = [], 0
    scope = _no_scope() if home is None else _profile_runtime_scope(home, hydrate_secrets=False)
    with scope:
        for start, end, path in tags:
            # The same file named twice in one reply is one image (and one notice).
            replacement = "" if path in outcomes else share(path)
            outcomes[path] = replacement
            pieces += [text[cursor:start], replacement]
            cursor = end
    shared = re.sub(r"\n{3,}", "\n\n", "".join([*pieces, text[cursor:]])).strip()
    # A message needs words: an image-only reply is captioned with its file names.
    return MemberImages(", ".join(names) if is_pass_text(shared) else shared, tuple(manifest))


@contextmanager
def _no_scope() -> Iterator[None]:
    yield


def member_message(publication: PublicationPlan) -> EventPlan | None:
    return next((event for event in publication.events if event.kind == "message.member"), None)


def with_message_payload(publication: PublicationPlan, payload: Mapping[str, Any]) -> PublicationPlan:
    """*publication* with its member message carrying *payload*."""
    return replace(publication, events=tuple(
        replace(event, payload=payload) if event.kind == "message.member" else event for event in publication.events))


def file_recipients(members: Sequence[Mapping[str, Any]]) -> tuple[list[str], bool]:
    """Members whose route carries files, and whether that is everyone. A member on another gateway gets
    the words only: its dispatch has no field for files, so binding one would fail its turn."""
    local = [str(member["member_id"]) for member in members
             if (member.get("target") or {}).get("kind", "local") == "local"]
    return local, len(local) == len(members)
