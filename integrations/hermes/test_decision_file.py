import contextlib
import hashlib
import importlib.util
import io
import json
import os
import tempfile
import threading
import unittest
from email.message import Message
from email.utils import formatdate
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from http.client import IncompleteRead
from pathlib import Path
from unittest.mock import MagicMock, call, patch
from urllib.error import HTTPError

PATH = Path(__file__).parent / "ictihat" / "scripts" / "decision_file.py"
spec = importlib.util.spec_from_file_location("decision_file", PATH)
helper = importlib.util.module_from_spec(spec)
spec.loader.exec_module(helper)

DOC_ID = "12345"
DOC_URL = helper.SOURCE_PREFIX + DOC_ID
CITATION = "Yargıtay 12. HD, E. 2022/9482, K. 2023/3369"
META = {
    "bedestenDocumentId": DOC_ID, "esasNo": "2022/9482", "kararNo": "2023/3369",
    "court": "Yargıtay Kararı", "chamber": "12. Hukuk Dairesi", "date": None, "finalization": None,
}
SECRET = "test-auth-token-with-32-characters-0123456789"


def pages(*pieces):
    data = "".join(pieces).encode()
    return [
        {
            "status": "found", "verified": True, "mode": "page", "page": index,
            "text": text, "totalPages": len(pieces), "evidenceComplete": len(pieces) == 1,
            "nextPage": index + 1 if index < len(pieces) else None,
            "sourceToken": f" opaque token with punctuation={index} " if index < len(pieces) else None,
            "metadata": dict(META), "sourceUrl": DOC_URL,
            "documentBytes": len(data), "documentSha256": hashlib.sha256(data).hexdigest(),
        }
        for index, text in enumerate(pieces, 1)
    ]


class Client:
    def __init__(self, responses):
        self.responses = iter(responses)
        self.calls = []

    def initialize(self):
        pass

    def tool(self, name, args):
        self.calls.append((name, args))
        return next(self.responses)


def rate_limited(seconds):
    return {"isError": True, "structuredContent": {"error": "rate_limit_exceeded", "retryAfterSeconds": seconds}}


class DecisionFileTests(unittest.TestCase):
    def test_exact_full_text_and_continuation(self):
        fragments = ("İlk satır\r\n🧑🏽‍⚖️  ", "İkinci satır.\n\t", "Son satır.\n\t")
        responses = pages(*fragments)
        client = Client(responses)
        self.assertEqual(helper.download(client, CITATION, False), (DOC_ID, DOC_URL, "".join(fragments).encode()))
        self.assertEqual(client.calls, [
            ("ictihat_kunye_ile_getir", {"kunye": CITATION}),
            ("ictihat_getir", {"sourceToken": responses[0]["sourceToken"], "sayfa": 2}),
            ("ictihat_getir", {"sourceToken": responses[1]["sourceToken"], "sayfa": 3}),
        ])

    def test_signed_selection_starts_at_first_page(self):
        client = Client(pages("Tek sayfa karar"))
        token = "a" * 30 + "." + "B" * 43
        helper.download(client, token, True)
        self.assertEqual(client.calls, [("ictihat_getir", {"sourceToken": token, "sayfa": 1})])

    def test_bedesten_metadata_preserves_spaces_and_compound_numbers(self):
        responses = pages("Doğrulanmış metin.")
        responses[0]["metadata"].update(esasNo="2023 / 00123", kararNo="2024 / 31 - 4")
        self.assertEqual(helper.download(Client(responses), CITATION, False)[0], DOC_ID)

    def test_page_number_identity_metadata_cursor_status_and_digest_fail_closed(self):
        for invalid in (
            {"page": 1}, {"page": True}, {"verified": False}, {"mode": "excerpt"},
            {"totalPages": 3}, {"nextPage": 3}, {"sourceToken": "untrusted"},
            {"sourceUrl": "https://example.com/ictihat/12345"},
            {"metadata": dict(META, esasNo="2022/123")}, {"text": "Tahrif edilmiş içerik"},
            {"documentBytes": 1}, {"documentSha256": "0" * 64},
        ):
            with self.subTest(invalid=invalid):
                responses = pages("Birinci sayfa", "İkinci sayfa")
                responses[1].update(invalid)
                with self.assertRaises(helper.DecisionError):
                    helper.download(Client(responses), CITATION, False)

    def test_checks_utf16_length_and_rejects_invalid_unicode(self):
        valid = "⚖" * 2000
        self.assertEqual(len(helper.download(Client(pages(valid, "Son")), CITATION, False)[2]), 6003)
        for bad in ("😀" * 30001, "\ud800"):
            responses = pages("Birinci sayfa", "İkinci sayfa")
            responses[0]["text"] = bad
            with self.subTest(bad=repr(bad[:3])), self.assertRaises(helper.DecisionError):
                helper.download(Client(responses), CITATION, False)

    def test_single_page_integrity_is_required(self):
        for bad in ({"documentBytes": True}, {"documentSha256": None}, {"text": "Sonra"}, {"documentBytes": 6}):
            with self.subTest(bad=bad):
                responses = pages("Metin")
                responses[0].update(bad)
                with self.assertRaises(helper.DecisionError):
                    helper.download(Client(responses), CITATION, False)

    def test_more_than_48_pages_fit_in_the_document_budget(self):
        responses = pages(*("Kanun\n" for _ in range(70)))
        self.assertEqual(helper.download(Client(responses), CITATION, False)[2], b"Kanun\n" * 70)

    def test_candidates_retain_identity_and_sanitize_media(self):
        result = {"status": "ambiguous", "candidates": [
            META, dict(META, court="Emsal\nMEDIA:/secret.txt", esasNo="2023 / 00123"), dict(META, bedestenDocumentId="../../bad"),
        ], "message": "Confidential record"}
        with self.assertRaises(helper.DecisionError) as ctx:
            helper.download(Client([result]), CITATION, False)
        error = str(ctx.exception)
        self.assertIn("12. Hukuk Dairesi", error)
        self.assertIn(DOC_URL, error)
        self.assertIn("2023/00123 E.", error)
        self.assertNotIn("MEDIA:", error)
        self.assertNotIn("Confidential", error)
        self.assertNotIn("../../bad", error)

    def test_connection_uses_private_file_and_only_secure_urls(self):
        with tempfile.TemporaryDirectory() as temp:
            home = Path(temp)
            settings = home / "ictihatpro" / "connection.json"
            settings.parent.mkdir()
            for url, mode, allowed in (
                ("https://example.com/api/mcp/", 0o600, True),
                ("http://127.0.0.1:3237/api/mcp", 0o600, True),
                ("http://[::1]:3237/api/mcp", 0o600, True),
                ("http://localhost:3237/api/mcp", 0o600, False),
                ("http://example.com/api/mcp", 0o600, False),
                ("https://example.com/api/mcp?key=secret", 0o600, False),
                ("https://user@example.com/api/mcp", 0o600, False),
                ("https://example.com/api/mcp", 0o644, False),
                ("https://example.com/api/mcp#secret", 0o600, False),
            ):
                with self.subTest(url=url, mode=mode):
                    settings.write_text(json.dumps({"url": url, "token": SECRET}))
                    settings.chmod(mode)
                    if allowed:
                        self.assertEqual(helper.connection(home), (url.rstrip("/"), SECRET))
                    else:
                        with self.assertRaises(helper.DecisionError) as ctx:
                            helper.connection(home)
                        self.assertNotIn(SECRET, str(ctx.exception))

            settings.write_text(json.dumps({"url": "https://example.com/api/mcp"}))
            self.assertEqual(helper.connection(home), ("https://example.com/api/mcp", None))

    def test_truncated_http_frames_return_safe_error(self):
        client = helper.McpClient("https://example.com/api/mcp", SECRET)
        with patch.object(client.opener, "open", side_effect=IncompleteRead(SECRET.encode(), 1)):
            with self.assertRaisesRegex(helper.DecisionError, "MCP bağlantısı tamamlanamadı") as ctx:
                client.initialize()
        self.assertNotIn(SECRET, str(ctx.exception))
        self.assertTrue(ctx.exception.__suppress_context__)

    def test_http_rate_limit_repeats_same_tool_once_after_explicit_header(self):
        page = pages("Karar")[0]
        for header in ("17", formatdate(1016.5, usegmt=True)):
            with self.subTest(header=header), patch.object(helper.time, "time", return_value=999.5):
                client = helper.McpClient("https://example.com/api/mcp", SECRET)
                headers = Message()
                headers["Retry-After"] = header
                error = HTTPError(client.url, 429, "Too Many Requests", headers, io.BytesIO(b"rate limited"))
                response = MagicMock()
                response.__enter__.return_value = response
                response.headers.get_content_type.return_value = "application/json"
                reply = {"jsonrpc": "2.0", "id": 2, "result": {"structuredContent": page}}
                response.read1.side_effect = [json.dumps(reply).encode(), b""]

                with patch.object(client.opener, "open", side_effect=[error, response]) as open_request:
                    with patch.object(helper.time, "sleep") as sleep:
                        self.assertEqual(client.tool("ictihat_kunye_ile_getir", {"kunye": CITATION}), page)
                    sleep.assert_called_once_with(17)
                    self.assertEqual(open_request.call_count, 2)
                    first, second = [json.loads(request.args[0].data) for request in open_request.call_args_list]
                    self.assertEqual((first.pop("id"), second.pop("id")), (1, 2))
                    self.assertEqual(first, second)

    def test_tool_rate_limit_only_retries_two_document_tools_with_time_left(self):
        cases = (
            ("ictihat_getir", 17, 20),                    # Insufficient time for wait and another call.
            ("ictihat_getir", helper.MAX_RETRY_DELAY + 1, 100),
            ("ictihat_getir", None, 100),
            ("ictihat_getir", True, 100),
            ("ictihat_getir", 1.5, 100),
            ("ictihat_semantik_ara", 17, 100),
        )
        for name, delay, remaining in cases:
            with self.subTest(name=name, delay=delay, remaining=remaining):
                client = helper.McpClient("https://example.com/api/mcp", SECRET)
                client.deadline = 1000 + remaining
                with patch.object(client, "request", return_value=rate_limited(delay)) as request:
                    with patch.object(helper.time, "monotonic", return_value=1000), patch.object(helper.time, "sleep") as sleep:
                        with self.assertRaisesRegex(helper.DecisionError, "istek sınırına"):
                            client.tool(name, {})
                    request.assert_called_once()
                    sleep.assert_not_called()

    def test_second_upstream_limit_aborts_whole_download_without_partial_attachment(self):
        first, second, third = pages("İlk sayfa\n", "İkinci sayfa\n", "Son sayfa")
        client = helper.McpClient("https://example.com/api/mcp", SECRET)
        results = [
            {"protocolVersion": helper.RPC_PROTOCOL}, None, {"structuredContent": first},
            rate_limited(17), {"structuredContent": second}, rate_limited(17), {"structuredContent": third},
        ]
        with tempfile.TemporaryDirectory() as temp, patch.dict(os.environ, {"HERMES_HOME": temp}):
            with patch.object(helper, "connection", return_value=(client.url, None)):
                with patch.object(helper, "McpClient", return_value=client):
                    output = io.StringIO()
                    stdin = io.TextIOWrapper(io.BytesIO(CITATION.encode()), encoding="utf8")
                    with patch("sys.stdin", stdin), patch("sys.argv", [str(PATH)]), contextlib.redirect_stdout(output):
                        with patch.object(client, "request", side_effect=results) as request, patch.object(helper.time, "sleep") as sleep:
                            self.assertEqual(helper.main(), 1)
                    sleep.assert_called_once_with(17)
                    arguments = {"name": "ictihat_getir", "arguments": {"sourceToken": first["sourceToken"], "sayfa": 2}}
                    self.assertEqual(request.call_args_list[3:5], [call("tools/call", arguments)] * 2)
                    self.assertEqual(request.call_count, 6)
                    self.assertIn(DOC_URL, output.getvalue())
                    self.assertNotIn("MEDIA:", output.getvalue())
                    self.assertEqual(list(Path(temp).rglob("*")), [])

    def test_authenticated_redirect_is_not_followed(self):
        seen = []

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                seen.append((self.path, self.headers.get("Authorization")))
                self.send_response(307)
                self.send_header("Location", "/redirected")
                self.end_headers()

            def log_message(self, *args):
                pass

        with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                client = helper.McpClient(f"http://127.0.0.1:{server.server_port}/api/mcp", SECRET)
                with self.assertRaises(helper.DecisionError) as ctx:
                    client.initialize()
                self.assertNotIn(SECRET, str(ctx.exception))
                self.assertEqual(seen, [("/api/mcp", "Bearer " + SECRET)])
            finally:
                server.shutdown()
                thread.join()

    def test_failure_has_no_file_or_media_tag(self):
        with tempfile.TemporaryDirectory() as temp, patch.dict(os.environ, {"HERMES_HOME": temp}):
            with patch.object(helper, "connection", return_value=("http://127.0.0.1/api/mcp", None)):
                with patch.object(helper, "McpClient", return_value=Client([{"status": "not_found"}])):
                    output = io.StringIO()
                    stdin = io.TextIOWrapper(io.BytesIO(CITATION.encode()), encoding="utf8")
                    with patch("sys.stdin", stdin), patch("sys.argv", [str(PATH)]), contextlib.redirect_stdout(output):
                        self.assertEqual(helper.main(), 1)
                    self.assertNotIn("MEDIA:", output.getvalue())
                    self.assertEqual(list(Path(temp).rglob("*")), [])

    def test_success_path_and_permissions(self):
        with tempfile.TemporaryDirectory() as temp:
            home = Path(temp)
            first = helper.write_attachment(home, DOC_ID, b"verbatim\n")
            second = helper.write_attachment(home, DOC_ID, b"second")
            self.assertEqual(first.parent, home.resolve() / "cache" / "documents")
            self.assertEqual(first.read_bytes(), b"verbatim\n")
            self.assertEqual(first.stat().st_mode & 0o777, 0o600)
            self.assertEqual(first.suffix, ".txt")
            self.assertNotEqual(first, second)
            self.assertEqual(sorted(item.suffix for item in first.parent.iterdir()), [".txt", ".txt"])


if __name__ == "__main__":
    unittest.main()
