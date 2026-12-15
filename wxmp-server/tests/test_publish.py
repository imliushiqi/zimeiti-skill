"""Exercise /publish through Requests' real HTTP request serialization."""
from __future__ import annotations

import base64
import io
import json
from email import policy
from email.parser import BytesParser
import os
import sys
from pathlib import Path
import unittest
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

import requests
from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
with patch.dict(os.environ, {
    "WX_APP_ID": "test-app-id",
    "WX_APP_SECRET": "test-app-secret",
    "WX_TOKEN": "test-api-token",
    "WX_RATE_LIMIT": "30",
}):
    import wxmp_server as server


class PublishEncodingTests(unittest.TestCase):
    def setUp(self):
        self.outgoing = []
        self.payload = {
            "title": "中文标题：PARA 工作流",
            "author": "中文作者",
            "digest": "中文摘要——整理笔记",
            "content": "<p>中文正文，标点与链接。</p>",
            "content_source_url": "https://example.com/notes",
            "cover_base64": "data:image/png;base64,aW1hZ2U=",
        }
        self.replies = {
            "/cgi-bin/material/add_material": {"media_id": "test-cover-id"},
            "/cgi-bin/draft/add": {"media_id": "test-draft-id"},
            "/cgi-bin/draft/update": {"errcode": 0, "errmsg": "ok"},
            "/cgi-bin/media/uploadimg": {"url": "https://example.com/image.png"},
        }
        with server._rate_lock:
            server._rate_buckets.clear()
        self.enterContext(patch.object(
            server, "access_token", return_value="test-access-token",
        ))
        self.enterContext(patch.object(
            requests.Session, "send", side_effect=self._send,
        ))

    def _send(self, prepared, **kwargs):
        self.outgoing.append(prepared)
        path = prepared.path_url.split("?")[0]
        self.assertIn(path, self.replies)
        response = requests.Response()
        response.status_code = 200
        response._content = json.dumps(self.replies[path]).encode("utf-8")
        return response

    def _publish(self):
        response = server.app.test_client().put(
            "/publish", json=self.payload,
            headers={"Authorization": "Bearer test-api-token"},
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.get_json(), {"media_id": "test-draft-id"})
        self.assertEqual(len(self.outgoing), 2)
        draft = self.outgoing[1]
        self.assertEqual(draft.path_url.split("?")[0], "/cgi-bin/draft/add")
        return draft

    def test_draft_sends_chinese_as_utf8(self):
        draft = self._publish()
        article = json.loads(draft.body)["articles"][0]
        for field in ("title", "author", "digest", "content", "content_source_url"):
            with self.subTest(field=field):
                self.assertEqual(article[field], self.payload[field])
                self.assertIn(self.payload[field].encode("utf-8"), draft.body)
        self.assertEqual(article["thumb_media_id"], "test-cover-id")
        self.assertNotIn("cover_info", article)

    def test_draft_sends_emoji_as_utf8(self):
        self.payload["title"] = "中文与 emoji 🚀🧪"
        self.payload["content"] = "<p>正文 🚀🧪</p>"
        draft = self._publish()
        self.assertIn("🚀🧪".encode("utf-8"), draft.body)
        self.assertEqual(json.loads(draft.body)["articles"][0]["title"], self.payload["title"])

    def test_draft_preserves_json_special_characters(self):
        self.payload["content"] = '<p title="引用">中文 & emoji 🚀</p>\n' + r"字面量 \u4e2d 与 C:\notes"
        draft = self._publish()
        article = json.loads(draft.body)["articles"][0]
        self.assertEqual(article["content"], self.payload["content"])

    def test_draft_sets_json_content_type_and_byte_length(self):
        draft = self._publish()
        self.assertIsInstance(draft.body, bytes)
        self.assertEqual(draft.headers["Content-Type"], "application/json; charset=utf-8")
        self.assertEqual(int(draft.headers["Content-Length"]), len(draft.body))

    def test_create_and_update_crops_reproduce_the_two_source_covers(self):
        sources = {}
        self.payload.pop("cover_base64")
        self.payload["covers"] = {}
        for role, ratio, size, color in [("lead", "2.35_1", (940, 400), "red"),
                                         ("secondary", "1_1", (400, 400), "blue")]:
            source = Image.new("RGB", size, color)
            ImageDraw.Draw(source).rectangle((0, 0, size[0]-1, size[1]-1), outline="yellow")
            png = io.BytesIO()
            source.save(png, format="PNG")
            self.payload["covers"][role] = "data:image/png;base64," + base64.b64encode(png.getvalue()).decode()
            sources[ratio] = source

        for update in [False, True]:
            with self.subTest(update=update):
                self.outgoing.clear()
                if update:
                    article = json.loads(self._publish_update().body)["articles"]
                else:
                    article, = json.loads(self._publish().body)["articles"]
                self.assertEqual(article["thumb_media_id"], "test-cover-id")
                upload = self.outgoing[0]
                parts = BytesParser(policy=policy.default).parsebytes(
                    f'Content-Type: {upload.headers["Content-Type"]}\r\n\r\n'.encode() + upload.body)
                part, = parts.iter_parts()
                sheet = Image.open(io.BytesIO(part.get_payload(decode=True)))
                crops = article["cover_info"]["crop_percent_list"]
                self.assertCountEqual([c["ratio"] for c in crops], sources)
                for crop in crops:
                    bounds = [round(float(crop[k]) * extent) for k, extent in
                              zip(("x1", "y1", "x2", "y2"), sheet.size * 2)]
                    region = sheet.crop(bounds).convert("RGB")
                    expected = sources[crop["ratio"]]
                    self.assertEqual(region.size, expected.size)
                    self.assertTrue(region.tobytes() == expected.tobytes(), crop["ratio"])

    def test_sheet_is_uploaded_unchanged_with_both_crops_on_create_and_update(self):
        sheet = Image.new("RGB", (1340, 400), "red")
        sheet.paste("blue", (940, 0, 1340, 400))
        original = io.BytesIO()
        sheet.save(original, "PNG", compress_level=0)  # distinct from a re-encoded sheet
        self.payload.pop("cover_base64")
        self.payload["cover_sheet_base64"] = "data:image/png;base64," + base64.b64encode(original.getvalue()).decode()
        for update in (False, True):
            with self.subTest(update=update):
                self.outgoing.clear()
                if update:
                    article = json.loads(self._publish_update().body)["articles"]
                else:
                    article, = json.loads(self._publish().body)["articles"]
                self.assertEqual(article["thumb_media_id"], "test-cover-id")
                self.assertTrue(original.getvalue() in self.outgoing[0].body, "upload must preserve the PNG bytes")
                crops = article["cover_info"]["crop_percent_list"]
                bounds = {c["ratio"]: [round(float(c[k]) * n) for k, n in
                                      zip(("x1", "y1", "x2", "y2"), sheet.size * 2)] for c in crops}
                self.assertEqual(bounds, {"2.35_1": [0, 0, 940, 400], "1_1": [940, 0, 1340, 400]})

    def test_invalid_or_ambiguous_sheet_is_rejected_before_upload(self):
        small = io.BytesIO()
        Image.new("RGB", (940, 400)).save(small, "PNG")
        ordinary = self.payload.pop("cover_base64")
        for fields in [
            {"cover_sheet_base64": ordinary},  # not an image
            {"cover_sheet_base64": "data:image/png;base64," + base64.b64encode(small.getvalue()).decode()},
            {"cover_sheet_base64": ordinary, "cover_base64": ordinary},
            {"cover_sheet_base64": ordinary, "covers": {"lead": ordinary, "secondary": ordinary}},
        ]:
            response = server.app.test_client().put("/publish", json={**self.payload, **fields},
                                                    headers={"Authorization": "Bearer test-api-token"})
            self.assertEqual(response.status_code, 400)
            self.assertIn("cover_sheet_base64", response.get_json()["error"])
            self.assertEqual(self.outgoing, [])

    def test_bad_secondary_image_rejected_before_any_wechat_request(self):
        png = io.BytesIO()
        Image.new("RGB", (94, 40)).save(png, format="PNG")
        self.payload["covers"] = {
            "lead": "data:image/png;base64," + base64.b64encode(png.getvalue()).decode(),
            "secondary": self.payload.pop("cover_base64"),  # valid base64, not an image
        }
        response = server.app.test_client().put("/publish", json=self.payload,
                                                  headers={"Authorization": "Bearer test-api-token"})
        self.assertEqual(response.status_code, 400)
        self.assertIn("covers.secondary", response.get_json()["error"])
        self.assertEqual(self.outgoing, [])

    def test_cover_upload_remains_multipart(self):
        self._publish()
        cover = self.outgoing[0]
        self.assertEqual(cover.path_url.split("?")[0], "/cgi-bin/material/add_material")
        self.assertEqual(parse_qs(urlsplit(cover.path_url).query).get("type"), ["image"])
        self.assertTrue(cover.headers["Content-Type"].startswith("multipart/form-data; boundary="))
        self.assertIn(b'name="media"; filename="cover.png"', cover.body)
        self.assertIn(b"Content-Type: image/png\r\n\r\nimage\r\n", cover.body)

    def _publish_update(self, payload=None):
        response = server.app.test_client().put(
            "/publish/update", json=payload or {**self.payload, "media_id": "test-draft-id"},
            headers={"Authorization": "Bearer test-api-token"},
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.get_json(), {"ok": True, "media_id": "test-draft-id"})
        self.assertEqual(len(self.outgoing), 2)
        update = self.outgoing[1]
        self.assertEqual(update.path_url.split("?")[0], "/cgi-bin/draft/update")
        return update

    def test_draft_update_sends_media_id_index_and_article(self):
        update = self._publish_update()
        body = json.loads(update.body)
        self.assertEqual(body["media_id"], "test-draft-id")
        self.assertEqual(body["index"], 0)
        article = body["articles"]
        self.assertEqual(article["title"], self.payload["title"])
        self.assertEqual(article["content"], self.payload["content"])
        self.assertEqual(article["thumb_media_id"], "test-cover-id")
        self.assertEqual(article["digest"], self.payload["digest"])

    def test_draft_update_rejects_missing_media_id(self):
        response = server.app.test_client().put(
            "/publish/update", json=self.payload,
            headers={"Authorization": "Bearer test-api-token"},
        )
        self.assertEqual(response.status_code, 400)
        self.assertIn("media_id", response.get_json()["error"])

    def test_body_image_upload_remains_multipart(self):
        response = server.app.test_client().put(
            "/publish/img", data={"image": (io.BytesIO(b"image"), "body.png", "image/png")},
            headers={"Authorization": "Bearer test-api-token"},
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.get_json(), {"url": "https://example.com/image.png"})
        self.assertEqual(len(self.outgoing), 1)
        image = self.outgoing[0]
        self.assertTrue(image.headers["Content-Type"].startswith("multipart/form-data; boundary="))
        self.assertIn(b'name="media"; filename="body.png"', image.body)
        self.assertIn(b"Content-Type: image/png\r\n\r\nimage\r\n", image.body)

    def test_health_advertises_comment_capability(self):
        response = server.app.test_client().get("/health")
        self.assertEqual(response.status_code, 200)
        health = response.get_json()
        self.assertIs(health["ok"], True)
        self.assertIn("cover_sheet", health.get("capabilities", []))
        self.assertIn("comment", health.get("capabilities", []))

    def test_comment_flags_default_and_forward_on_create_and_update(self):
        cases = [
            ({}, 0, 0),
            ({"need_open_comment": 0, "only_fans_can_comment": 0}, 0, 0),
            ({"need_open_comment": 1, "only_fans_can_comment": 0}, 1, 0),
            ({"need_open_comment": 1}, 1, 0),
            ({"need_open_comment": 1, "only_fans_can_comment": 1}, 1, 1),
        ]
        for extra, expected_open, expected_fans in cases:
            for update in (False, True):
                with self.subTest(extra=extra, update=update):
                    self.outgoing.clear()
                    body = {**self.payload, **extra}
                    if update:
                        req = self._publish_update({**body, "media_id": "test-draft-id"})
                        article = json.loads(req.body)["articles"]
                    else:
                        response = server.app.test_client().put(
                            "/publish", json=body,
                            headers={"Authorization": "Bearer test-api-token"},
                        )
                        self.assertEqual(response.status_code, 200)
                        article = json.loads(self.outgoing[1].body)["articles"][0]
                    self.assertEqual(article["need_open_comment"], expected_open)
                    self.assertEqual(article["only_fans_can_comment"], expected_fans)

    def test_invalid_comment_flags_rejected_before_any_wechat_request(self):
        invalid_payloads = [
            {"need_open_comment": True},
            {"need_open_comment": False},
            {"need_open_comment": "1"},
            {"need_open_comment": 2},
            {"need_open_comment": -1},
            {"need_open_comment": None},
            {"only_fans_can_comment": True},
            {"only_fans_can_comment": False},
            {"only_fans_can_comment": "1"},
            {"only_fans_can_comment": 2},
            {"only_fans_can_comment": -1},
            {"only_fans_can_comment": None},
            {"need_open_comment": 0, "only_fans_can_comment": 1},
            {"only_fans_can_comment": 1},
        ]
        for extra in invalid_payloads:
            for endpoint, base in (("/publish", self.payload), ("/publish/update", {**self.payload, "media_id": "test-draft-id"})):
                with self.subTest(endpoint=endpoint, extra=extra):
                    self.outgoing.clear()
                    response = server.app.test_client().put(
                        endpoint, json={**base, **extra},
                        headers={"Authorization": "Bearer test-api-token"},
                    )
                    self.assertEqual(response.status_code, 400)
                    self.assertTrue(response.get_json()["error"])
                    self.assertEqual(self.outgoing, [])

    def test_wechat_comment_privilege_error_returns_502(self):
        self.replies["/cgi-bin/draft/add"] = {
            "errcode": 88000,
            "errmsg": "without comment privilege",
        }
        response = server.app.test_client().put(
            "/publish",
            json={**self.payload, "need_open_comment": 1, "only_fans_can_comment": 0},
            headers={"Authorization": "Bearer test-api-token"},
        )
        self.assertEqual(response.status_code, 502)
        self.assertIn("88000", response.get_json()["error"])


if __name__ == "__main__":
    unittest.main()
