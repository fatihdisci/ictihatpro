#!/usr/bin/env python3
"""Save a verified MCP decision as a Telegram-ready UTF-8 file."""

import argparse
import hashlib
import http.client
import ipaddress
import json
import math
import os
import re
import stat
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import timezone
from email.utils import parsedate_to_datetime
from pathlib import Path

MAX_REPLY = 2 * 1024 * 1024
MAX_DOCUMENT = 8 * 1024 * 1024
# With the minimum 2000-character server page size the split point is at or
# after 60%. Even an 8 MiB all-ASCII document fits below this page limit.
MAX_PAGES = 8192
TOTAL_TIMEOUT = 270
REQUEST_TIMEOUT = 115
MAX_RETRY_DELAY = 35
MIN_RETRY_REQUEST_TIME = 10
RPC_PROTOCOL = "2025-03-26"
SOURCE_PREFIX = "https://mevzuat.adalet.gov.tr/ictihat/"
DECISION_NUMBER = re.compile(r"[0-9]{4}\s*/\s*[0-9]+(?:\s*-\s*[0-9]+)*")
INVALID_REPLY = "MCP yanıtı doğrulanamadı. Karar dosyası oluşturulmadı."


class DecisionError(Exception):
    """An error message safe to display to the Telegram user."""


class RateLimited(DecisionError):
    def __init__(self, seconds):
        self.seconds = seconds if type(seconds) is int and seconds >= 0 else None
        message = "Bedesten veya MCP istek sınırına ulaşıldı."
        if self.seconds is not None and 0 < self.seconds <= 86400:
            super().__init__(f"{message} {self.seconds} saniye sonra yeniden deneyin.")
        else:
            super().__init__(f"{message} Biraz sonra yeniden deneyin.")


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def connection(home):
    error = "İçtihatPro MCP bağlantı ayarı okunamadı. Hermes kurulumunu kontrol edin."
    try:
        with (home / "ictihatpro" / "connection.json").open("rb") as file:
            metadata = os.fstat(file.fileno())
            if not stat.S_ISREG(metadata.st_mode) or metadata.st_size > 8192:
                raise ValueError
            settings = json.loads(file.read(8193))
        url = settings["url"]
        token = settings.get("token")
        if not isinstance(url, str) or not url.isascii() or re.search(r"[\x00-\x20\x7f\\]", url):
            raise ValueError
        parts = urllib.parse.urlsplit(url)
        if not parts.hostname or parts.username is not None or parts.password is not None:
            raise ValueError
        if parts.query or parts.fragment or parts.path.rstrip("/") != "/api/mcp":
            raise ValueError
        if parts.scheme != "https":
            if parts.scheme != "http" or not ipaddress.ip_address(parts.hostname).is_loopback:
                raise ValueError
        if token is not None and (
            not isinstance(token, str)
            or not re.fullmatch(r"[-A-Za-z0-9._~+/]{32,512}={0,2}", token)
            or metadata.st_mode & 0o077
        ):
            raise ValueError
        return parts._replace(path="/api/mcp").geturl(), token
    except (OSError, ValueError, TypeError, KeyError, AttributeError, RecursionError):
        raise DecisionError(error) from None


def http_retry_seconds(value):
    if not value:
        return None
    value = value.strip()
    if re.fullmatch(r"[0-9]{1,10}", value):
        return int(value)
    try:
        date = parsedate_to_datetime(value)
        if date.tzinfo is None:
            date = date.replace(tzinfo=timezone.utc)
        return max(0, math.ceil(date.timestamp() - time.time()))
    except (OSError, OverflowError, TypeError, ValueError):
        return None


class McpClient:
    def __init__(self, url, token):
        self.url = url
        self.token = token
        self.opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
        self.deadline = time.monotonic() + TOTAL_TIMEOUT
        self.protocol = RPC_PROTOCOL
        self.request_id = 0
        self.used_retry = False

    def request(self, method, params=None):
        message = {"jsonrpc": "2.0", "method": method}
        if params is not None:
            message["params"] = params
        notification = method == "notifications/initialized"
        if not notification:
            self.request_id += 1
            message["id"] = self.request_id
        headers = {
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
            "MCP-Protocol-Version": self.protocol,
        }
        if self.token is not None:
            headers["Authorization"] = "Bearer " + self.token
        remaining = self.deadline - time.monotonic()
        if remaining <= 0:
            raise DecisionError("Karar indirme süresi doldu. Yeniden deneyin.")
        try:
            request = urllib.request.Request(self.url, json.dumps(message).encode(), headers, method="POST")
            with self.opener.open(request, timeout=min(remaining, REQUEST_TIMEOUT)) as response:
                if notification and response.status == 202:
                    return None
                if response.headers.get_content_type() != "application/json":
                    raise DecisionError(INVALID_REPLY)
                body = bytearray()
                while time.monotonic() < self.deadline:
                    chunk = response.read1(min(65536, MAX_REPLY + 1 - len(body)))
                    if not chunk:
                        break
                    body.extend(chunk)
                    if len(body) > MAX_REPLY:
                        raise DecisionError(INVALID_REPLY)
                else:
                    raise DecisionError("Karar indirme süresi doldu. Yeniden deneyin.")
        except urllib.error.HTTPError as error:
            try:
                if error.code in (401, 403):
                    raise DecisionError("İçtihatPro MCP erişimi doğrulanamadı. Hermes bağlantı ayarını kontrol edin.")
                if error.code == 429:
                    wait = error.headers.get("Retry-After") if error.headers else None
                    raise RateLimited(http_retry_seconds(wait)) from None
                if error.code == 504:
                    raise DecisionError("Karar indirme süresi doldu. Yeniden deneyin.")
                raise DecisionError(f"İçtihatPro MCP isteği tamamlanamadı (HTTP {error.code}).")
            finally:
                error.close()
        except (OSError, ValueError, http.client.HTTPException):
            raise DecisionError("İçtihatPro MCP bağlantısı tamamlanamadı. Yeniden deneyin.") from None
        try:
            reply = json.loads(body)
            if not isinstance(reply, dict) or reply.get("jsonrpc") != "2.0" or reply.get("id") != self.request_id:
                raise ValueError
            result = reply["result"]
            if not isinstance(result, dict) or "error" in reply:
                raise ValueError
            return result
        except (ValueError, KeyError, RecursionError):
            raise DecisionError(INVALID_REPLY) from None

    def initialize(self):
        result = self.request("initialize", {
            "protocolVersion": RPC_PROTOCOL,
            "capabilities": {},
            "clientInfo": {"name": "ictihatpro-hermes", "version": "1.0.0"},
        })
        protocol = result.get("protocolVersion")
        if protocol not in (RPC_PROTOCOL, "2025-06-18", "2025-11-25"):
            raise DecisionError(INVALID_REPLY)
        self.protocol = protocol
        self.request("notifications/initialized")

    def tool(self, name, args):
        try:
            return self._call_tool(name, args)
        except RateLimited as error:
            seconds = error.seconds
            if (
                name not in ("ictihat_getir", "ictihat_kunye_ile_getir")
                or self.used_retry or seconds is None or seconds > MAX_RETRY_DELAY
                or time.monotonic() + seconds + MIN_RETRY_REQUEST_TIME > self.deadline
            ):
                raise
            self.used_retry = True
            if seconds:
                time.sleep(seconds)
        return self._call_tool(name, args)

    def _call_tool(self, name, args):
        result = self.request("tools/call", {"name": name, "arguments": args})
        data = result.get("structuredContent")
        if not isinstance(data, dict):
            raise DecisionError(INVALID_REPLY)
        if data.get("error") == "rate_limit_exceeded":
            raise RateLimited(data.get("retryAfterSeconds"))
        if result.get("isError") is True and data.get("status") != "invalid":
            raise DecisionError("Karar metni alınamadı veya kaynak belirteci geçersiz. Künyeyle yeniden arayın.")
        return data


def label(value):
    if not isinstance(value, str) or len(value) > 160:
        return ""
    # Aday listesi serbest metin veya MEDIA direktifi içermemeli.
    return re.sub(r"[^\w .,'’()/\-]", " ", value, flags=re.UNICODE).strip()


def checked_metadata(record):
    if not isinstance(record, dict):
        raise DecisionError(INVALID_REPLY)
    doc_id = record.get("bedestenDocumentId")
    numbers = record.get("esasNo"), record.get("kararNo")
    if not isinstance(doc_id, str) or not re.fullmatch(r"[0-9]{4,20}", doc_id):
        raise DecisionError(INVALID_REPLY)
    if any(not isinstance(number, str) or len(number) > 70 or not DECISION_NUMBER.fullmatch(number.strip()) for number in numbers):
        raise DecisionError(INVALID_REPLY)
    return doc_id


def lookup_failure(data):
    messages = {
        "invalid": "Künyeyi E. 2022/9482, K. 2023/3369 biçiminde yazın. Varsa mahkeme, daire ve tarihi ekleyin.",
        "not_found": "Bu künyeyle eşleşen Bedesten kaydı bulunamadı.",
        "unverified": "Bedesten kaydının tam metni künyeyle doğrulanamadı.",
    }
    status = data.get("status")
    if status == "ambiguous":
        message = "Birden fazla karar eşleşti. Mahkeme, daire veya tarih ekleyin."
        if isinstance(data.get("candidates"), list):
            for item in data["candidates"][:5]:
                try:
                    doc_id = checked_metadata(item)
                except DecisionError:
                    continue
                parts = [label(item.get(key)) for key in ("court", "chamber", "date")]
                parts.extend("".join(item[key].split()) + " " + short for key, short in (("esasNo", "E."), ("kararNo", "K.")))
                message += "\n• " + " · ".join(part for part in parts if part) + "\n" + SOURCE_PREFIX + doc_id
        raise DecisionError(message)
    raise DecisionError(messages.get(status, INVALID_REPLY) if isinstance(status, str) else INVALID_REPLY)


def valid_token(token):
    return isinstance(token, str) and len(token) <= 6000 and bool(token.strip())


def download(client, value, from_token):
    client.initialize()
    if from_token:
        current = client.tool("ictihat_getir", {"sourceToken": value, "sayfa": 1})
    else:
        current = client.tool("ictihat_kunye_ile_getir", {"kunye": value})
        if current.get("status") != "found":
            lookup_failure(current)
    metadata = current.get("metadata")
    doc_id = checked_metadata(metadata)
    source_url = SOURCE_PREFIX + doc_id
    total_pages = current.get("totalPages")
    expected_bytes = current.get("documentBytes")
    expected_digest = current.get("documentSha256")
    if (
        type(total_pages) is not int or type(expected_bytes) is not int
        or not 1 <= total_pages <= expected_bytes
        or not isinstance(expected_digest, str) or not re.fullmatch(r"[0-9a-f]{64}", expected_digest)
    ):
        raise DecisionError(INVALID_REPLY)
    if total_pages > MAX_PAGES or expected_bytes > MAX_DOCUMENT:
        raise DecisionError("Karar dosya aktarımı için çok uzun. Resmî kaydı açın.\n" + source_url)

    output = bytearray()
    for page in range(1, total_pages + 1):
        last_page = page == total_pages
        next_page = current.get("nextPage")
        token = current.get("sourceToken")
        content = current.get("text")
        if (
            current.get("verified") is not True or current.get("mode") != "page"
            or type(current.get("page")) is not int or current["page"] != page
            or type(current.get("totalPages")) is not int or current["totalPages"] != total_pages
            or current.get("evidenceComplete") is not (total_pages == 1)
            or current.get("metadata") != metadata or current.get("sourceUrl") != source_url
            or type(current.get("documentBytes")) is not int or current["documentBytes"] != expected_bytes
            or current.get("documentSha256") != expected_digest
            or "nextPage" not in current or "sourceToken" not in current
            or (next_page is not None if last_page else type(next_page) is not int or next_page != page + 1)
            or (token is not None if last_page else not valid_token(token))
            or not isinstance(content, str) or not content
        ):
            raise DecisionError(INVALID_REPLY)
        try:
            if len(content.encode("utf-16-le")) // 2 > 60000:
                raise ValueError
            output.extend(content.encode("utf-8"))
        except ValueError:
            raise DecisionError(INVALID_REPLY) from None
        if len(output) > expected_bytes:
            raise DecisionError(INVALID_REPLY)
        if not last_page:
            try:
                current = client.tool("ictihat_getir", {"sourceToken": token, "sayfa": next_page})
            except DecisionError as error:
                raise DecisionError(f"{error}\n{source_url}") from None
    if len(output) != expected_bytes or hashlib.sha256(output).hexdigest() != expected_digest:
        raise DecisionError(INVALID_REPLY)
    return doc_id, source_url, output


def write_attachment(home, doc_id, data):
    # Hermes bu dizindeki belgeleri Telegram'a dosya olarak gönderebilir.
    directory = (home / "cache" / "documents").resolve()
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    descriptor, temporary = tempfile.mkstemp(prefix=f"ictihat-{doc_id}-", suffix=".tmp", dir=directory)
    path = Path(temporary)
    target = path.with_suffix(".txt")
    try:
        with os.fdopen(descriptor, "wb") as file:
            file.write(data)
        path.replace(target)
    finally:
        path.unlink(missing_ok=True)
    return target


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-token", action="store_true", help="Standart girdiden künye yerine imzalı kaynak belirteci oku")
    args = parser.parse_args()
    try:
        max_bytes = 24000 if args.source_token else 4000
        query = sys.stdin.buffer.read(max_bytes + 1)
        if len(query) > max_bytes:
            raise DecisionError("Karar bilgisi fazla uzun.")
        value = query.decode("utf-8")
        if not args.source_token:
            value = value.strip()
        if not value or args.source_token and not valid_token(value) or not args.source_token and len(value) > 1000:
            raise DecisionError("Geçerli bir karar künyesi gerekli.")
        home = Path(os.environ.get("HERMES_HOME") or Path.home() / ".hermes")
        url, token = connection(home)
        doc_id, source_url, data = download(McpClient(url, token), value, args.source_token)
        output = write_attachment(home, doc_id, data)
    except DecisionError as error:
        print(error)
        return 1
    except (OSError, ValueError):
        print("Karar dosyası oluşturulamadı. Hermes bağlantısını ve dosya izinlerini kontrol edin.")
        return 1
    print(f"Doğrulanan kararın tam metni.\n{source_url}\nMEDIA:{output}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
