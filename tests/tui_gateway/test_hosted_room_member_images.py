"""A member's ``MEDIA:`` image becomes one attachment of its published room message."""
import sqlite3
import time
from contextlib import closing
from types import SimpleNamespace

import pytest

from gateway import hosted_room_discussion as discussion
from gateway import hosted_room_driver as driver
from gateway import hosted_rooms
from gateway.hosted_room_attachments import AttachmentNotFoundError, HostedRoomAttachmentStore
from persistence_assembly import open_persistence, profile_scope
from tui_gateway.hosted_room_service import HostedRoomService

PNG = b"\x89PNG\r\n\x1a\n" + b"image bytes"
PEER = {"kind": "peer", "peer_id": "mini", "installation_id": "install-mini", "profile": "remote",
        "capability_digest": "a" * 64}


@pytest.fixture(name="store")
def store_fixture(tmp_path):
    handle = open_persistence(profile_scope(home=tmp_path))
    yield handle
    handle.close()


@pytest.fixture(name="room")
def room_fixture(tmp_path, store):
    service = HostedRoomService(SimpleNamespace(), store=store, placement="profile")
    service.local_profiles = lambda: ("default", "ops")
    service.profile_homes = lambda: {"default": tmp_path, "ops": tmp_path}
    service.create_room(room_id="room", name="Room", members=[
        {"member_id": "default", "profile": "default", "handle": "hermes"},
        {"member_id": "ops", "profile": "ops", "handle": "ops"}])
    return service


def settle(service, store, text, *, event_id="ask"):
    service.send(room_id="room", event_id=event_id, payload={"text": "@hermes draw", "thread_id": "thread"})
    binding = service.bindings()[0]
    task = driver.list_tasks(store, placement="profile", room_id="room", status="queued")[0]
    lease = driver.acquire_lease(store, placement="profile", room_id="room", gateway_id=binding.gateway_id,
        authority_epoch=binding.authority_epoch, process_generation="test", ttl_seconds=30, clock=time.time)
    attempt = driver.start_task(store, task["identity"], lease, placement="profile",
                                expected_cancel_generation=0, clock=time.time)
    driver.settle_task(store, attempt, placement="profile", settlement_id="result", status="settled",
                       result={"text": text}, clock=time.time)
    return binding


def messages(service):
    return [e for e in service._events("room") if e["kind"] == "message.member"]


def publish(service, store, text):
    service.prepare_room(settle(service, store, text))
    message, = messages(service)
    return message


def view(service, store, message, item):
    binding = service.bindings()[0]
    return HostedRoomAttachmentStore(store).read_viewer(
        room_id="room", attachment_id=item["attachment_id"], event_id=message["event_id"],
        authority_gateway_id=binding.gateway_id, authority_epoch=binding.authority_epoch).data


def test_image_is_published_once_and_reaches_the_other_bot_only(tmp_path, store, room):
    image = tmp_path / "chart.png"
    image.write_bytes(PNG)
    message = publish(room, store, f"Here it is @ops\n\nMEDIA:{image}\n\nMEDIA:{image}")
    assert len(message["payload"].get("attachments", [])) == 1, "the image did not reach the room"
    item, = message["payload"]["attachments"]
    assert (item["kind"], item["name"], item["mime"]) == ("image", "chart.png", "image/png")
    assert message["payload"]["text"] == "Here it is @ops"
    assert str(tmp_path) not in str(message["payload"])
    assert view(room, store, message, item) == PNG
    image.unlink()
    room.prepare_room(room.bindings()[0])
    assert len(messages(room)) == 1
    task, = driver.list_tasks(store, placement="profile", room_id="room", status="queued")
    assert task["payload"]["target_profile"] == "ops"
    assert task["payload"]["attachments"] == [{**item, "event_id": message["event_id"]}]
    validated = discussion._validated_events(
        room._events("room"), room=discussion.validate_room(room._room("room"), local_profiles=("default", "ops")))
    event = next(e for e in validated if e.kind == "message.member")
    author = next(m for m in discussion.validate_room(
        room._room("room"), local_profiles=("default", "ops")).members if m.member_id == "default")
    assert discussion._event_attachments(event, author) == []


def test_image_only_reply_is_a_message_not_a_pass(tmp_path, store, room):
    (tmp_path / "chart.png").write_bytes(PNG)
    message = publish(room, store, f"MEDIA:{tmp_path / 'chart.png'}")
    assert message["payload"]["text"] == "chart.png"
    assert len(message["payload"]["attachments"]) == 1


def test_image_after_the_text_limit_is_still_found(tmp_path, store, room):
    (tmp_path / "chart.png").write_bytes(PNG)
    tag = f"\nMEDIA:{tmp_path / 'chart.png'}"
    message = publish(room, store, "x" * (discussion.MAX_MEMBER_TEXT_BYTES - 10) + tag)
    assert len(message["payload"]["attachments"]) == 1


def test_other_files_and_examples_stay_text(tmp_path, store, room):
    (tmp_path / "chart.png").write_bytes(PNG)
    (tmp_path / "report.pdf").write_bytes(b"%PDF-1.4")
    text = f"MEDIA:{tmp_path / 'report.pdf'}\n```\nMEDIA:{tmp_path / 'chart.png'}\n```"
    message = publish(room, store, text)
    assert message["payload"]["text"] == text
    assert "attachments" not in message["payload"]


def link_to(secret):
    def arrange(tmp_path, monkeypatch, image):
        monkeypatch.setenv("HOME", str(tmp_path))
        (tmp_path / secret).parent.mkdir(exist_ok=True)
        (tmp_path / secret).write_bytes(PNG)
        image.symlink_to(tmp_path / secret)
    return arrange


def over_the_limit(tmp_path, monkeypatch, image):
    from gateway import hosted_room_member_media as member_media
    monkeypatch.setattr(member_media, "MAX_ATTACHMENT_BYTES", len(PNG) - 1)
    image.write_bytes(PNG)


@pytest.mark.parametrize("arrange", [
    pytest.param(link_to(".env"), id="env-link"),
    pytest.param(link_to(".ssh/id_ed25519"), id="ssh-link"),
    pytest.param(lambda tmp_path, monkeypatch, image: image.write_bytes(b"password=not-an-image"), id="text"),
    pytest.param(lambda tmp_path, monkeypatch, image: None, id="missing"),
    pytest.param(over_the_limit, id="large"),
])
def test_refused_image_leaves_a_notice_without_its_path(tmp_path, monkeypatch, store, room, arrange):
    image = tmp_path / "private-folder" / "shot.png"
    image.parent.mkdir()
    arrange(tmp_path, monkeypatch, image)
    message = publish(room, store, f"Look\nMEDIA:{image}")
    assert message["payload"]["text"].startswith("Look\n[Image not shared: shot.png (")
    assert "private-folder" not in message["payload"]["text"]
    assert "attachments" not in message["payload"]


def test_message_limits_keep_the_images_that_fit(tmp_path, monkeypatch, store, room):
    from gateway import hosted_room_member_media as member_media
    paths = [tmp_path / f"{n}.png" for n in range(9)]
    for n, path in enumerate(paths):
        path.write_bytes(PNG + bytes([n]))
    message = publish(room, store, "\n".join(f"MEDIA:{path}" for path in paths))
    assert len(message["payload"]["attachments"]) == 8
    assert "8.png (at most 8 images per message)" in message["payload"]["text"]
    monkeypatch.setattr(member_media, "MAX_MESSAGE_ATTACHMENT_BYTES", len(PNG) + 1)
    images = member_media.store_member_images(
        HostedRoomAttachmentStore(store), room_id="room", task_id="dtask:" + "b" * 64, home=tmp_path,
        text="\n".join(f"MEDIA:{path}" for path in paths[:2]))
    assert len(images.manifest) == 1 and "1.png (images exceed" in images.text


def test_refused_append_releases_the_image_and_the_retry_publishes_it(tmp_path, monkeypatch, store, room):
    (tmp_path / "chart.png").write_bytes(PNG)
    binding = settle(room, store, f"Done MEDIA:{tmp_path / 'chart.png'}")
    append, seen = hosted_rooms.append_event, []

    def refuse_once(*args, **kwargs):
        if kwargs["kind"] == "message.member" and not seen:
            seen.append(kwargs)
            raise OSError("disk went away")
        return append(*args, **kwargs)
    monkeypatch.setattr(hosted_rooms, "append_event", refuse_once)
    with pytest.raises(OSError, match="disk went away"):
        room.prepare_room(binding)
    item, = seen[0]["payload"]["attachments"]
    with closing(sqlite3.connect(tmp_path / "state.db")) as conn:
        assert conn.execute("SELECT state, event_id FROM hosted_room_attachments").fetchall() == [("uploaded", None)]
    with pytest.raises(AttachmentNotFoundError):
        view(room, store, seen[0], item)
    room.prepare_room(binding)
    message, = messages(room)
    assert message["payload"]["attachments"] == [item]
    assert view(room, store, message, item) == PNG


@pytest.mark.parametrize("change", ["deleted", "rewritten"])
def test_visible_reply_survives_a_crash_and_a_changed_file(tmp_path, monkeypatch, store, room, change):
    image = tmp_path / "chart.png"
    image.write_bytes(PNG)
    binding = settle(room, store, f"Done\nMEDIA:{image}")
    append = hosted_rooms.append_event

    def crash(*args, **kwargs):
        if kwargs["kind"] == "turn.settled":
            raise OSError("crash")
        return append(*args, **kwargs)
    with monkeypatch.context() as patch:
        patch.setattr(hosted_rooms, "append_event", crash)
        with pytest.raises(OSError, match="crash"):
            room.prepare_room(binding)
    before, = messages(room)
    image.unlink() if change == "deleted" else image.write_bytes(PNG + b"new")
    room.prepare_room(binding)
    assert messages(room) == [before]
    assert any(e["kind"] == "turn.settled" for e in room._events("room"))
    assert view(room, store, before, before["payload"]["attachments"][0]) == PNG


def test_path_is_read_under_the_author_profile(tmp_path, monkeypatch, store, room):
    from gateway import hosted_room_member_media as member_media
    from hermes_constants import get_hermes_home
    home = tmp_path / "profiles" / "writer"
    home.mkdir(parents=True)
    (tmp_path / "chart.png").write_bytes(PNG)
    room.profile_homes = lambda: {"default": home, "ops": tmp_path}
    seen, read = [], member_media._read_image
    monkeypatch.setattr(member_media, "_read_image", lambda path: (seen.append(get_hermes_home()), read(path))[1])
    publish(room, store, f"MEDIA:{tmp_path / 'chart.png'}")
    assert seen == [home]


def test_member_on_another_gateway_gets_no_file_and_no_image_rule():
    from gateway import hosted_room_member_media as member_media
    members = [{"member_id": "default", "profile": "default", "handle": "hermes"},
               {"member_id": "remote", "profile": "remote", "handle": "far", "target": PEER}]
    assert member_media.file_recipients(members) == (["default"], False)
    room = discussion.validate_room({
        "room_id": "room", "name": "Room", "authority_gateway_id": "gw", "authority_epoch": 1, "members": members},
        local_profiles=("default",))
    prompts = [discussion._build_prompt(room=room, member=member, messages=[], watermark=0, seen_through_seq=0)
               for member in room.members]
    assert ["MEDIA:" in prompt for prompt in prompts] == [True, False]
