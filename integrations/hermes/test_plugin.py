import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch


class HermesPluginTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory(prefix="ictihat-hermes-test-")
        self.addCleanup(directory.cleanup)
        self.home = Path(directory.name).resolve()
        self.document = self.home / "cache" / "documents" / "ictihat-931940300-test.txt"
        self.document.parent.mkdir(parents=True)
        self.document.write_text("Kararın yayımlanan metni 🏛️.\n", encoding="utf-8")
        self.message = "Doğrulanan kararın tam metni.\nhttps://mevzuat.adalet.gov.tr/ictihat/931940300"
        self.attachment = f"MEDIA:{self.document}"

        module_path = Path(__file__).with_name("ictihat-dosya") / "__init__.py"
        spec = importlib.util.spec_from_file_location("ictihat_test_plugin", module_path)
        plugin = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(plugin)
        self.enterContext(patch.object(plugin, "_active_home", return_value=self.home))
        context = Mock()
        plugin.register(context)
        command = context.register_command.call_args.args[0]
        self.slash = context.register_command.call_args.kwargs["handler"]
        self.assertEqual(command, "karar")
        self.assertEqual(context.register_command.call_args.kwargs["args_hint"], "[karar künyesi]")
        tool = context.register_tool.call_args.kwargs
        self.assertEqual(tool["name"], "ictihat_karar_dosyasi")
        self.assertEqual(tool["toolset"], "ictihat_dosya")
        self.tool = tool["handler"]
        self.runner = self.enterContext(patch.object(plugin.subprocess, "run"))
        self.runner.return_value = subprocess.CompletedProcess([], 0, f"{self.message}\n{self.attachment}\n", "")

    def test_empty_slash_has_usage_and_no_download(self):
        self.assertIn("/karar", self.slash(" \n "))
        self.runner.assert_not_called()

    def test_slash_passes_citation_on_stdin_and_returns_native_attachment(self):
        citation = "E. 2022/9482 K. 2023/3369 ; $(echo güvenli)"
        with patch.dict(os.environ, {"TELEGRAM_BOT_TOKEN": "test-secret", "SSL_CERT_FILE": "/certs/default.pem"}):
            self.assertEqual(self.slash(citation), f"{self.message}\n{self.attachment}")
        args, kwargs = self.runner.call_args
        self.assertEqual(args[0], [sys.executable, "-I", "-X", "utf8", str(self.home / "skills/ictihat/scripts/decision_file.py")])
        self.assertEqual(kwargs["input"], citation)
        self.assertEqual(kwargs["env"]["HERMES_HOME"], str(self.home))
        self.assertEqual(kwargs["env"]["SSL_CERT_FILE"], "/certs/default.pem")
        self.assertNotIn("TELEGRAM_BOT_TOKEN", kwargs["env"])
        self.assertFalse(kwargs.get("shell", False))

    def test_tool_uses_json_and_passes_token_on_stdin(self):
        token = "header.signature"
        result = json.loads(self.tool({"source_token": token}))
        self.assertEqual(result, {"ok": True, "message": self.message, "attachment": self.attachment})
        args, kwargs = self.runner.call_args
        self.assertEqual(args[0][-1], "--source-token")
        self.assertNotIn(token, args[0])
        self.assertEqual(kwargs["input"], token)

    def test_tool_requires_exactly_one_input(self):
        for arguments in ({}, {"kunye": "citation", "source_token": "signed"}, {"kunye": "x" * 1001}, {"source_token": None}):
            self.assertIn("error", json.loads(self.tool(arguments)))
        self.runner.assert_not_called()

    def test_helper_failure_and_timeout_are_safe(self):
        self.runner.return_value = subprocess.CompletedProcess([], 1, "Birden fazla karar eşleşti.\n", "sensitive stderr")
        self.assertEqual(self.slash("citation"), "Birden fazla karar eşleşti.")
        self.runner.side_effect = subprocess.TimeoutExpired("child", 285, output="sensitive partial result")
        message = self.slash("citation")
        self.assertIn("süresi doldu", message)
        self.assertNotIn("sensitive", message)

    def test_unexpected_media_path_is_rejected(self):
        other = self.home / "outside.txt"
        other.write_text("outside", encoding="utf-8")
        link = self.document.with_name("symlink.txt")
        link.symlink_to(other)
        for path in (other, link, self.document.with_name("missing.txt")):
            with self.subTest(path=path):
                self.runner.return_value = subprocess.CompletedProcess([], 0, f"{self.message}\nMEDIA:{path}", "")
                message = self.slash("citation")
                self.assertNotIn("MEDIA:", message)
                self.assertIn("hazırlanamadı", message)


if __name__ == "__main__":
    unittest.main()
