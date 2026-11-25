# Mac mini üzerinde çalıştırma

## 1. Kurulum

```bash
cd /projenin/tam/yolu/ictihat-asistani
npm ci
cp .env.example .env.local
openssl rand -hex 32
```

Üretilen rastgele değeri `.env.local` içindeki `SESSION_SECRET` alanına yazın. OpenAI veya DeepSeek anahtarını, model seçimini ve uygulama parolasını doldurun. OpenAI için `OPENAI_API_KEY` ve isteğe bağlı `OPENAI_MODEL=gpt-5.6-terra` kullanabilirsiniz.

MCP için ayrıca bağımsız bir `MCP_AUTH_TOKEN` veya bu anahtarın `MCP_AUTH_TOKEN_SHA256` özetini tanımlayın. Hermes aynı Mac'te çalışıyorsa MCP URL'si olarak `http://127.0.0.1:3000/api/mcp` kullanılabilir. [Tek kullanıcılı Hermes kurulumu](integrations/hermes/README.md)

```bash
npm run build
npm run start
```

`http://localhost:3000` açılıyorsa kurulum tamamdır.

## 2. Otomatik başlatma

`deploy/com.chillandbuild.ictihat.plist` içindeki iki örnek proje yolunu gerçek tam yolunuzla değiştirin. Ardından:

```bash
chmod +x deploy/run.sh
cp deploy/com.chillandbuild.ictihat.plist ~/Library/LaunchAgents/
launchctl load ~/Library/LaunchAgents/com.chillandbuild.ictihat.plist
```

Güncellemeden sonra:

```bash
npm install
npm run build
launchctl kickstart -k gui/$(id -u)/com.chillandbuild.ictihat
```

## 3. Dışarıdan erişim

Sadece kendi cihazlarınız kullanacaksa Tailscale en kapalı seçenektir. HTTP üzerinden Tailscale IP'si kullanacaksanız `.env.local` içine şunu ekleyin:

```dotenv
COOKIE_SECURE=false
```

Cloudflare Tunnel ve HTTPS kullanacaksanız varsayılan `COOKIE_SECURE=auto` yeterlidir. Uygulamayı doğrudan modem port yönlendirmesiyle internete açmayın.

## 4. Önbellek

Kararlar varsayılan olarak işletim sisteminin geçici dizinindeki `ictihat-asistani-cache` klasörüne yazılır. Yerel dosyalar kullanıcı hesabına özel izinlerle oluşturulur. Yeniden başlatmalar arasında kalıcı bir dizin kullanmak için `CACHE_DIR` değerini tanımlayın. Karar kayıtları 30 gün, mevzuat ve madde kayıtları 24 saat boyunca yeniden kullanılabilir.
