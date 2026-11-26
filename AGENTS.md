# İçtihat Pro çalışma rehberi

## Giriş noktaları

- Next.js uygulamasının web arayüzü `app/page.tsx`, HTTP uçları `app/api/` altındadır. Streamable HTTP MCP taşıması `app/api/mcp/route.ts`, araç tanımları `lib/mcp.ts` içindedir. [README](README.md) ve [MCP sözleşmesi](MCP.md) ile başla.
- Künye doğrulamasında `lib/decision-lookup.ts`, konu araştırmasında `lib/research.ts`, mevzuat ve madde ağacında `lib/mevzuat.ts` giriş noktalarıdır. Tam metin ve sayfalama için kaynak kimliğini, imzalı belirteci ve kota davranışını koru. Belge metni künyeyi doğrulayamıyorsa eşleşmeyi kesinleştirme.
- Hermes üzerinden Telegram akışı ve dosya teslimi için [entegrasyon rehberine](integrations/hermes/README.md) ve `integrations/hermes/` altındaki kod ve testlere bak.

## Yerel doğrulama

CI'daki Node.js 22 ve kilitli npm bağımlılıklarını kullan. Bağımlılıklar hazırken, üretim ayarlarını yüklemeden çalıştır:

```sh
LIVE_BEDESTEN=0 LIVE_RESEARCH=0 LIVE_SEMANTIC=0 npm test
npm run typecheck
python3 -B -m unittest integrations.hermes.test_decision_file integrations.hermes.test_plugin integrations.hermes.test_install
```

CI ayrıca üretim derlemesi ve bağımlılık güvenlik taraması yapar. Canlı testler ayrı etkinleştirilir. Bedesten kontrolleri paylaşılan kotayı kullanır ve sıralı çalıştırılır. Model testleri dış API çağrısı yapar. Güncel komutlar [README](README.md) ve [CI dosyasında](.github/workflows/ci.yml) yer alır.

## Dağıtım ve veri

- Vercel yapılandırması `vercel.json` içindedir. Kimlik bilgisi olmadan `/api/health` yalnızca ayakta olma durumunu bildirir. Yetkili cron çağrısı Bedesten'i sorgular. Mac LaunchAgent ve Hermes kurulum adımları için [SELF-HOST](SELF-HOST.md) ve [Hermes rehberini](integrations/hermes/README.md) kullan.
- Canlı test, dağıtım, LaunchAgent veya Hermes kurulumu ve yeniden başlatması, Telegram teslimi ya da canlı ayar değişikliği kullanıcı görevinin açıkça kapsadığı durumlarda yapılır. Anahtarları, oturum sırlarını, kişisel araştırma metinlerini ve gerçek belgeleri test verisine, günlüklere veya Git'e ekleme.
- HTML, CSS veya tarayıcı JavaScript'ini değiştirmeden önce Modern Web Guidance rehberlerini `DISABLE_TELEMETRY=1` ile sorgula. Baseline durumunu ve geri dönüşleri projenin tarayıcı hedeflerine göre kontrol et.
