#!/usr/bin/env python3
"""Install the İçtihatPro skill and plugin into a personal Hermes profile."""

import argparse
import ast
import fcntl
import json
import os
import re
import shutil
import subprocess
import tempfile
import time
from pathlib import Path

if __package__:
    from .ictihat.scripts.decision_file import DecisionError, connection
else:
    from ictihat.scripts.decision_file import DecisionError, connection

BUNDLE_ROOT = Path(__file__).resolve().parent
MCP_PREFIX = "mcp_servers.ictihatpro"
TOKEN_KEY = "ICTIHATPRO_MCP_TOKEN"
PLUGIN_NAME = "ictihat-dosya"
MENU_KEY = "platforms.telegram.extra.command_menu.priority"
TOOLSETS_KEY = "platform_toolsets.telegram"
MARKER = ".ictihatpro-install"
BUNDLES = {
    Path("skills/ictihat"): ("SKILL.md", "scripts/decision_file.py"),
    Path("plugins/ictihat-dosya"): ("plugin.yaml", "__init__.py"),
}


class InstallError(Exception):
    """An installer failure safe to display."""


def cli(home, *args, missing_key=None):
    try:
        result = subprocess.run(
            ["hermes", *args], env={**os.environ, "HERMES_HOME": str(home)},
            stdin=subprocess.DEVNULL, capture_output=True, encoding="utf-8", timeout=45,
        )
    except (OSError, subprocess.TimeoutExpired):
        raise InstallError("Hermes CLI çalıştırılamadı.") from None
    if result.returncode:
        if missing_key and result.stderr.strip().endswith(f"Config key not set: {missing_key}"):
            return None
        raise InstallError(f"Hermes CLI {args[0]} {args[1]} işlemi başarısız oldu.")
    return result.stdout.strip()


def get_setting(home, key):
    value = cli(home, "config", "get", "--json", key, missing_key=key)
    if value is None:
        return None
    try:
        return json.loads(value)
    except ValueError:
        raise InstallError(f"Hermes ayarı okunamadı ({key}).") from None


def set_setting(home, key, value):
    encoded = value if isinstance(value, str) else json.dumps(value, ensure_ascii=False)
    cli(home, "config", "set", key, encoded)


def atomic_write(target, content):
    descriptor, filename = tempfile.mkstemp(prefix=".ictihatpro-", dir=target.parent)
    try:
        with os.fdopen(descriptor, "wb") as file:
            file.write(content)
            file.flush()
            os.fsync(file.fileno())
        os.replace(filename, target)
    finally:
        Path(filename).unlink(missing_ok=True)


def save_token(env_path, token):
    env_lock = env_path.with_name(env_path.name + ".lock")
    descriptor = os.open(env_lock, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    try:
        deadline = time.monotonic() + 15
        while True:
            try:
                fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                if time.monotonic() >= deadline:
                    raise InstallError("Hermes .env dosyası kullanımda. Biraz sonra yeniden deneyin.") from None
                time.sleep(0.1)
        if env_path.is_symlink() or env_path.exists() and not env_path.is_file():
            raise InstallError("Hermes .env yolu normal bir dosya olmalı.")
        content = env_path.read_bytes() if env_path.exists() else b""
        key = TOKEN_KEY.encode("ascii")
        assignment = re.compile(rb"^[ \t]*(?:export[ \t]+)?" + key + rb"[ \t]*=[^\r\n]*(?:\r?\n|$)", re.M)
        remainder = assignment.sub(b"", content)
        line = key + b"=" + token.encode("ascii") + b"\n"
        if remainder and not remainder.endswith(b"\n"):
            remainder += b"\n"
        updated = remainder + line
        if updated != content or env_path.stat().st_mode & 0o077:
            atomic_write(env_path, updated)
    finally:
        os.close(descriptor)


def bundle_updates(home):
    updates = []
    for relative, files in BUNDLES.items():
        root = home / relative
        marker = root / MARKER
        checked_paths = [root, root.parent, marker]
        for name in files:
            target = root / name
            checked_paths += [target, target.parent]
        if any(path.is_symlink() for path in checked_paths):
            raise InstallError(f"Sembolik bağlantı üzerinden kurulum yapılamadı ({relative}).")
        payload = [(root / name, (BUNDLE_ROOT / relative.name / name).read_bytes()) for name in files]
        owned = marker.is_file() and marker.read_bytes() == b"ictihatpro v1\n"
        if root.exists() and not owned and not all(path.is_file() and path.read_bytes() == data for path, data in payload):
            raise InstallError(f"Mevcut Hermes paketi korunuyor ({relative}).")
        updates += [(marker, b"ictihatpro v1\n"), *payload]
    return updates


def menu_order(current):
    if current is None:
        current = []
    elif isinstance(current, str):
        current = [current]
    if not isinstance(current, list):
        raise InstallError("Telegram menü sıralaması bir liste olmalı.")
    names = {"karar", "ictihat"}
    return ["karar", "ictihat", *(item for item in current if str(item).strip().lstrip("/").lower() not in names)]


def telegram_toolsets(home, current):
    if isinstance(current, str) and current.strip().startswith("["):
        try:
            current = ast.literal_eval(current.strip())
        except (SyntaxError, ValueError):
            raise InstallError("Telegram araç seçimi okunamadı.") from None
    if not isinstance(current, list) or not all(isinstance(item, str) for item in current):
        raise InstallError("Telegram araç seçimi bir liste olmalı.")
    aliases = get_setting(home, "mcp_servers")
    if aliases is not None and not isinstance(aliases, dict):
        raise InstallError("Hermes MCP sunucu listesi okunamadı.")
    names = set(aliases or {}) | {"ictihatpro"}
    mcp_names = names | {f"mcp-{name}" for name in names}
    updated = list(current)
    if "no_mcp" in current:
        updated = [name for name in current if name not in mcp_names and name != "no_mcp"]
        updated.append("mcp-ictihatpro")
    elif mcp_names.intersection(current) and not {"ictihatpro", "mcp-ictihatpro"}.intersection(current):
        updated.append("mcp-ictihatpro")
    # A list with no MCP choices continues to select all globally enabled servers.
    if "ictihat_dosya" not in updated:
        updated.append("ictihat_dosya")
    return updated


def check_server_target(home, url):
    current = get_setting(home, MCP_PREFIX)
    if current is None:
        return
    if not isinstance(current, dict) or "command" in current or str(current.get("transport")).lower() == "stdio":
        raise InstallError("ictihatpro adı başka bir Hermes MCP bağlantısı tarafından kullanılıyor.")
    existing_url = current.get("url")
    if existing_url is not None and (not isinstance(existing_url, str) or existing_url.rstrip("/") != url):
        raise InstallError("ictihatpro adı farklı bir URL'ye bağlı. Önce Hermes'teki mevcut sunucuyu yeniden adlandırın.")


def plugin_enabled(home):
    enabled = get_setting(home, "plugins.enabled")
    if not isinstance(enabled, list) or PLUGIN_NAME not in enabled:
        return False
    disabled = get_setting(home, "plugins.disabled")
    return not isinstance(disabled, list) or PLUGIN_NAME not in disabled


def install(home, dry_run):
    url, token = connection(home)
    if token is None:
        raise InstallError("Hermes connection.json dosyasında geçerli bir MCP belirteci olmalı.")
    env_path = Path(cli(home, "config", "env-path")).resolve()
    if env_path.parent != home or env_path.name != ".env":
        raise InstallError("Hermes CLI beklenen profilin .env dosyasını kullanmıyor.")
    check_server_target(home, url)
    updates = bundle_updates(home)
    priority = menu_order(get_setting(home, MENU_KEY))
    current_tools = get_setting(home, TOOLSETS_KEY)
    tools = telegram_toolsets(home, current_tools) if current_tools is not None else None
    if dry_run:
        return
    needs_activation = not plugin_enabled(home)
    save_token(env_path, token)
    for target, content in updates:
        target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        if not target.is_file() or target.read_bytes() != content:
            atomic_write(target, content)
    for field, value in (
        ("url", url), ("headers.Authorization", "Bearer ${" + TOKEN_KEY + "}"),
        ("timeout", 120), ("connect_timeout", 20), ("enabled", True),
    ):
        set_setting(home, f"{MCP_PREFIX}.{field}", value)
    set_setting(home, MENU_KEY, priority)
    if needs_activation:
        cli(home, "plugins", "enable", PLUGIN_NAME, "--no-allow-tool-override")
    if tools is not None:
        set_setting(home, TOOLSETS_KEY, tools)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    default_home = os.environ.get("HERMES_HOME") or Path.home() / ".hermes"
    parser.add_argument("--home", type=Path, default=Path(default_home), help="Hermes profil dizini")
    parser.add_argument("--dry-run", action="store_true", help="Kurulumu değişiklik yapmadan denetle")
    args = parser.parse_args()
    if not shutil.which("hermes"):
        parser.exit(1, "Hermes CLI PATH içinde bulunamadı.\n")
    try:
        install(args.home.expanduser().resolve(), args.dry_run)
    except (DecisionError, InstallError) as error:
        parser.exit(1, f"{error}\n")
    except (OSError, ValueError):
        parser.exit(1, "Kurulum tamamlanamadı. Hermes profilindeki dosya izinlerini kontrol edin.\n")
    print("Hermes kurulumu değişiklik yapılmadan denetlendi." if args.dry_run else "İçtihatPro, Hermes profiline kuruldu. Gateway yeniden başlatılınca /karar ve /ictihat kullanılabilir.")


if __name__ == "__main__":
    main()
