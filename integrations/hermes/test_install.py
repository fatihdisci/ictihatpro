import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from integrations.hermes import install

FAKE_TOKEN = "private-test-token-one-two-three-000123456"
MCP_URL = "https://example.com/api/mcp"


class InstallerTests(unittest.TestCase):
    def test_preserves_env_entries_and_replaces_only_own_key(self):
        with tempfile.TemporaryDirectory() as temp:
            env_path = Path(temp) / ".env"
            env_path.write_bytes(b"# Retain this\r\nOTHER_KEY=another-value\r\n"
                                 b"ICTIHATPRO_MCP_TOKEN=previous-token\n"
                                 b"export ICTIHATPRO_MCP_TOKEN = duplicated\n"
                                 b"FINAL_KEY=tail-with-no-newline")
            original_prefix = b"# Retain this\r\nOTHER_KEY=another-value\r\nFINAL_KEY=tail-with-no-newline\n"
            for _ in range(2):
                install.save_token(env_path, FAKE_TOKEN)
                self.assertEqual(env_path.read_bytes(), original_prefix + f"{install.TOKEN_KEY}={FAKE_TOKEN}\n".encode())
                self.assertEqual(env_path.stat().st_mode & 0o777, 0o600)

    def test_telegram_preserves_server_selection(self):
        with patch.object(install, "get_setting", return_value={"custom": {}}):
            self.assertEqual(install.telegram_toolsets(Path("."), ["hermes-telegram"]),
                             ["hermes-telegram", "ictihat_dosya"])
            self.assertEqual(install.telegram_toolsets(Path("."), ["hermes-telegram", "custom"]),
                             ["hermes-telegram", "custom", "mcp-ictihatpro", "ictihat_dosya"])
            self.assertEqual(install.telegram_toolsets(Path("."), ["custom", "hermes-telegram", "ictihatpro", "terminal"]),
                             ["custom", "hermes-telegram", "ictihatpro", "terminal", "ictihat_dosya"])
            self.assertEqual(install.telegram_toolsets(Path("."), ["hermes-telegram", "no_mcp", "custom"]),
                             ["hermes-telegram", "mcp-ictihatpro", "ictihat_dosya"])

    def test_menu_moves_only_own_commands_to_front(self):
        self.assertEqual(install.menu_order(None), ["karar", "ictihat"])
        self.assertEqual(install.menu_order("other"), ["karar", "ictihat", "other"])
        self.assertEqual(install.menu_order(["help", "ictihat", "other", "/KARAR"]),
                         ["karar", "ictihat", "help", "other"])

    def test_refuses_to_overwrite_existing_skill(self):
        with tempfile.TemporaryDirectory() as temp:
            home = Path(temp)
            skill = home / "skills" / "ictihat"
            skill.mkdir(parents=True)
            original = skill / "SKILL.md"
            original.write_text("A different skill")
            with self.assertRaisesRegex(install.InstallError, "korunuyor"):
                install.bundle_updates(home)
            self.assertEqual(original.read_text(), "A different skill")

    def test_dry_run_and_repeatable_install_leave_token_out_of_cli_calls(self):
        with tempfile.TemporaryDirectory() as temp:
            home = Path(temp).resolve()
            config = home / "ictihatpro" / "connection.json"
            config.parent.mkdir()
            config.write_text(json.dumps({"url": MCP_URL, "token": FAKE_TOKEN}))
            config.chmod(0o600)
            calls = []
            active = False

            def cli(profile, *args, **kwargs):
                nonlocal active
                self.assertEqual(profile, home)
                self.assertNotIn(FAKE_TOKEN, " ".join(args))
                calls.append(args)
                if args == ("config", "get", "--json", "plugins.enabled"):
                    return json.dumps(["ictihat-dosya"] if active else [])
                if args[:2] == ("plugins", "enable"):
                    active = True
                return str(home / ".env") if args == ("config", "env-path") else None

            with patch.object(install, "cli", side_effect=cli):
                install.install(home, dry_run=True)
                self.assertFalse((home / ".env").exists())
                self.assertFalse((home / "skills").exists())
                self.assertEqual(len(calls), 4)
                for _ in range(2):
                    install.install(home, dry_run=False)
            self.assertEqual(calls.count(("plugins", "enable", "ictihat-dosya", "--no-allow-tool-override")), 1)
            self.assertIn(("config", "set", "mcp_servers.ictihatpro.headers.Authorization",
                           "Bearer ${ICTIHATPRO_MCP_TOKEN}"), calls)
            self.assertTrue((home / "skills" / "ictihat" / "SKILL.md").exists())
            self.assertTrue((home / "plugins" / "ictihat-dosya" / "plugin.yaml").exists())
            self.assertEqual((home / ".env").read_text().count(install.TOKEN_KEY), 1)

    def test_existing_mcp_collision_leaves_files_and_config_untouched(self):
        for conflict in (
            {"url": "https://other.example.com/api/mcp"},
            {"command": "different-server"},
            {"transport": "stdio", "url": MCP_URL},
        ):
            with self.subTest(conflict=conflict), tempfile.TemporaryDirectory() as temp:
                home = Path(temp).resolve()
                source = home / "ictihatpro" / "connection.json"
                source.parent.mkdir()
                source.write_text(json.dumps({"url": MCP_URL, "token": FAKE_TOKEN}))
                source.chmod(0o600)
                env = home / ".env"
                env.write_text("OTHER_KEY=retained\n")

                def cli(profile, *args, **kwargs):
                    if args == ("config", "env-path"):
                        return str(env)
                    self.assertEqual(args, ("config", "get", "--json", install.MCP_PREFIX))
                    return json.dumps(conflict)

                with patch.object(install, "cli", side_effect=cli), self.assertRaises(install.InstallError):
                    install.install(home, dry_run=False)
                self.assertEqual(env.read_text(), "OTHER_KEY=retained\n")
                self.assertFalse((home / "skills").exists())
                self.assertFalse((home / "plugins").exists())
                self.assertFalse((home / ".env.lock").exists())

    def test_same_endpoint_trailing_slash_allows_reinstall(self):
        with patch.object(install, "get_setting", return_value={"url": MCP_URL + "/", "enabled": False}):
            install.check_server_target(Path("."), MCP_URL)


if __name__ == "__main__":
    unittest.main()
