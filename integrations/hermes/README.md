# Hermes ile Telegram'dan içtihat araştırması

Hermes'in mevcut Telegram botu kullanılır. Gateway mesajı kullanıcının izniyle kabul eder. `/karar` künyeyi doğrudan İçtihatPro'ya iletir. `/ictihat` konu araştırması ve madde seçimi için Hermes modelini ve MCP araçlarını kullanır.

| Telegram'a yazılacak mesaj | Beklenen yanıt |
| --- | --- |
| `/karar Yargıtay 12. HD, E. 2022/9482, K. 2023/3369` | Doğrulanmış kararın tamamını içeren TXT ve resmî bağlantı |
| `/ictihat TMK 166 maddesini getir` | Resmî madde ağacından bulunan 166. maddenin metni ve bağlantısı |
| `/ictihat Kiraya verenin konut ihtiyacı nasıl ispatlanır? Yargıtay kararlarını bul.` | Seçilen kapsamdaki doğrulanmış kararlar, künyeler ve bağlantılar |
| `İkinci kararın tam metnini dosya olarak gönder.` | Önceki sonuçlardaki ilgili kararın TXT eki |

Hermes konu sorularında hızlı taramayla başlar. Bu tarama ilk yanıtta en çok beş aday belgeyi açar ve üç doğrulanmış kaynağa kadar gösterir. “Ayrıntılı araştır” yazdığınızda geniş aday bütçesi kullanılır. Tarama sırasında Bedesten kotası veya bir kaynak hatası nedeniyle sonuç eksik kalırsa Hermes bunu bildirir.

## Tek kullanıcılı profil

Hermes'in etkin profilinde `TELEGRAM_BOT_TOKEN` ve yalnızca kendi sayısal Telegram kullanıcı kimliğinizi içeren `TELEGRAM_ALLOWED_USERS` tanımlı olmalıdır. `TELEGRAM_ALLOW_ALL_USERS` ve `GATEWAY_ALLOW_ALL_USERS` kapalı olmalıdır. Ek grup izinleri ve eşleştirilmiş kullanıcılar da erişim verebilir. Kişisel kullanımda mevcut botun özel sohbeti yeterlidir. [Hermes Telegram belgeleri](https://hermes-agent.nousresearch.com/docs/user-guide/messaging/telegram)

Tanımadığınız hesaplardan gelen özel mesajlara eşleştirme yanıtı verilmesini kapatmak için bu profile `hermes config set platforms.telegram.extra.unauthorized_dm_behavior ignore` ayarı uygulanabilir.

## Bağlantıyı kurma

Kurulum, etkin profilin `ictihatpro/connection.json` dosyasını okur. Bu dosya kişisel erişim anahtarını içerir ve yalnızca profil sahibince okunmalıdır. Varsayılan profil `~/.hermes`, diğer profiller için kök dizin `HERMES_HOME` değeridir.

Yeni bir kişisel sunucu kurarken aşağıdaki komut bir anahtar üretir, özel dosyaya yazar ve yalnızca SHA-256 özetini gösterir. Sunucunun URL'sini kendi dağıtımınıza göre değiştirin. Komut mevcut bağlantı dosyasını korur.

```sh
python3 - <<'PY'
import hashlib, json, os, secrets
from pathlib import Path
home = Path(os.environ.get("HERMES_HOME") or Path.home() / ".hermes")
directory = home / "ictihatpro"
directory.mkdir(mode=0o700, parents=True, exist_ok=True)
token = secrets.token_hex(32)
fd = os.open(directory / "connection.json", os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
with os.fdopen(fd, "w") as output:
    json.dump({"url": "https://ictihatpro.vercel.app/api/mcp", "token": token}, output)
print(hashlib.sha256(token.encode("ascii")).hexdigest())
PY
```

Bu özeti sunucuda `MCP_AUTH_TOKEN_SHA256` olarak yapılandırıp dağıtın. Bu repodaki Vercel dağıtımı özeti `vercel.json` içinden alır. Kendi dağıtımınızda bu alanı kendi özetinizle değiştirin. Başka cihazdaki mevcut kişisel sunucuya bağlanırken o sunucu için üretilmiş bağlantı dosyasını özel bir kanaldan aktarın ve dosya izinlerini `600` yapın. Anahtar yenilenirken sunucu özeti ve Hermes bağlantısı birlikte güncellenir.

Repo kökünde kurulum komutlarını çalıştırın. Ön izleme mevcut profilin durumunu okur. Kurulum `/ictihat` becerisini, yerel `ictihat-dosya` eklentisini, MCP başlığını ve Telegram komut menüsünü yapılandırır.

```sh
python3 integrations/hermes/install.py --dry-run
python3 integrations/hermes/install.py
hermes mcp test ictihatpro
hermes gateway restart
```

Gateway aynı Telegram botuyla yeniden bağlandığında `/karar` ve `/ictihat` komut menüsünde görünür. `/karar` tek başına örnek künyeyi gösterir. Kurulumdan sonra gateway'in çalıştığı makine ile MCP sunucusunun erişilebilir olması gerekir. [Hermes MCP belgeleri](https://hermes-agent.nousresearch.com/docs/user-guide/features/mcp)

## Dosya bütünlüğü ve sınırlar

Kararın tekil eşleşmesi ve metindeki esas/karar numaraları doğrulanır. Yardımcı, her sayfanın kimliğini ve sırasını kontrol eder. Birleştirilen UTF-8 metnin bayt sayısı ve SHA-256 özeti sunucudaki tam metinle eşleşince özel izinli TXT dosyası `cache/documents` altında oluşturulur ve Telegram'a eklenir. Kısmi veya belirsiz bir sonuçta kullanıcıya durum bilgisi verilir.

Bir aktarım en çok 8 MiB ve 270 saniye ile sınırlıdır. Kaynak en fazla 35 saniyelik bir bekleme süresi bildirirse, kalan süre elverdiğinde aynı karar isteği aktarım boyunca bir kez yinelenir. Büyük belgelerde resmî bağlantı kullanılabilir. Kaynak, Bedesten'de yayımlanan metindir. Metin katmanı bulunmayan taramalı PDF'ler için OCR gerekir. [MCP sayfalama ve hata sözleşmesi](../../MCP.md)
