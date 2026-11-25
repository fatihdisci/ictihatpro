"""Native Hermes entry points for verified decision attachments."""

import json
import os
from pathlib import Path
import subprocess
import sys

TOOL_NAME = "ictihat_karar_dosyasi"
TOOLSET = "ictihat_dosya"
DESCRIPTION = "Doğrulanmış kararın yayımlanan tam metnini Telegram için TXT dosyası olarak hazırlar."
USAGE = "Kullanım: /karar Yargıtay 12. HD, E. 2022/9482, K. 2023/3369, T. 15.05.2023"
FAILED = "Karar dosyası hazırlanamadı. Hermes İçtihatPro kurulumunu kontrol edin."
TIMEOUT = "Karar indirme süresi doldu. Yeniden deneyin."
HELPER_TIMEOUT = 285  # Helper's 270-second download budget plus startup/write overhead.


def _active_home():
    from hermes_constants import get_hermes_home

    return get_hermes_home().resolve()


def _prepare(value, *, from_token=False):
    if not isinstance(value, str):
        return {"error": "Karar bilgisi metin olarak verilmelidir."}
    value = value if from_token else value.strip()
    if not value or len(value) > (6000 if from_token else 1000):
        return {"error": "Geçerli bir karar künyesi veya kaynak belirteci gerekli."}
    if from_token and any(character.isspace() for character in value):
        return {"error": "Karar kaynak belirteci geçersiz. Künyeyle yeniden arayın."}

    try:
        home = _active_home()
        helper = home / "skills" / "ictihat" / "scripts" / "decision_file.py"
        argv = [sys.executable, "-I", "-X", "utf8", str(helper)]
        if from_token:
            argv.append("--source-token")
        env = {"HERMES_HOME": str(home)}
        for key in ("SSL_CERT_FILE", "SSL_CERT_DIR"):
            if key in os.environ:
                env[key] = os.environ[key]
        completed = subprocess.run(
            argv, input=value, encoding="utf-8", env=env, capture_output=True, timeout=HELPER_TIMEOUT,
        )
    except subprocess.TimeoutExpired:
        return {"error": TIMEOUT}
    except (OSError, ValueError, RuntimeError):
        return {"error": FAILED}

    output = completed.stdout.strip()
    if completed.returncode == 1 and output and "MEDIA:" not in output:
        return {"error": output}
    message, separator, media = output.rpartition("\nMEDIA:")
    if completed.returncode != 0 or not separator or not message or "MEDIA:" in message or "\n" in media:
        return {"error": FAILED}
    path = Path(media)
    try:
        directory = (home / "cache" / "documents").resolve()
        if not path.is_absolute() or path.suffix != ".txt" or path.resolve(strict=True).parent != directory or not path.is_file():
            return {"error": FAILED}
    except (OSError, ValueError, RuntimeError):
        return {"error": FAILED}
    return {"ok": True, "message": message, "attachment": f"MEDIA:{media}"}


def _slash(raw_args):
    if not raw_args.strip():
        return USAGE
    result = _prepare(raw_args)
    if "error" in result:
        return result["error"]
    return result["message"] + "\n" + result["attachment"]


def _tool(args):
    if ("kunye" in args) == ("source_token" in args):
        result = {"error": "Karar künyesini ya da imzalı kaynak belirtecini tek başına gönderin."}
    elif "source_token" in args:
        result = _prepare(args["source_token"], from_token=True)
    else:
        result = _prepare(args["kunye"])
    return json.dumps(result, ensure_ascii=False)


def register(ctx):
    ctx.register_command("karar", handler=_slash, description=DESCRIPTION, args_hint="[karar künyesi]")
    ctx.register_tool(
        name=TOOL_NAME,
        toolset=TOOLSET,
        description=DESCRIPTION,
        handler=_tool,
        schema={
            "name": TOOL_NAME,
            "description": DESCRIPTION + " Yalnızca kunye veya source_token alanını gönderin.",
            "parameters": {
                "type": "object",
                "properties": {
                    "kunye": {"type": "string", "description": "Mahkeme, daire, esas ve karar numaraları ve varsa tarihi içeren künye."},
                    "source_token": {"type": "string", "description": "Daha önce İçtihatPro MCP aracından alınan imzalı sourceToken."},
                },
                "additionalProperties": False,
            },
        },
    )
