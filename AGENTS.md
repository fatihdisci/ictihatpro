# İçtihat Pro — agent devir rehberi

## 1. Özet

Türk hukuku için karar (Yargıtay, Danıştay, BAM hukuk, kanun yararına bozma) ve resmî mevzuat arama/okuma uygulaması: Next.js web arayüzü + sekiz salt okunur MCP aracı (Streamable HTTP) + Hermes/Telegram entegrasyonu. Veri kaynağı Adalet Bakanlığı Bedesten servisidir.

## 2. Son durum (2026-12-12)

- **Aktif sürüm:** `main` dalı, `d76edfd` (2026-12-11). Yerel kopya (`~/apps/ictihatpro`) temiz ve `origin/main` ile aynı; commitlenmemiş iş yok.
- **Nerede çalışıyor:** Vercel (bölge `fra1`, `vercel.json`). MCP uç noktası `https://ictihatpro.vercel.app/api/mcp`; `/api/health` 2026-12-12'de 200 döndü. Vercel proje ayarları/ortam değişkenleri bu repodan doğrulanamaz (doğrulanmadı: otomatik deploy tetikleyicisi, yani GitHub–Vercel bağlantısı). Bu makinede ictihat için çalışan bir LaunchAgent görünmüyor (`launchctl list` boş); Mac mini self-host yolu (`deploy/`, `SELF-HOST.md`) isteğe bağlı alternatiftir.
- **Eski kopya:** `~/Claude/Projects/ictihatpro` 26 Kasım (`c7d7767`) durumunda; kullanma.
- **Son işler (yeniden eskiye):**
  - 12-11 `cross-spawn` 7.1.2'ye yükseltildi (`npm audit` düzeltmesi)
  - 12-11 Bedesten geçici ağ hataları için yeniden deneme + MCP araç hatalarının günlüğe yazılması
  - 11-26 Agent devir belgeleri eklendi
  - 11-25 Kişisel Hermes Telegram araştırması, doğrulanmış karar dosyası (`ictihat-dosya` eklentisi)
  - 11-24 Künye ile doğrulanmış karar getirme; arama, kanıt ve MCP güvenilirliği iyileştirmeleri
  - 10-17 MCP güvenilirliği, kaynak doğrulama ve bağımlılık sertleştirmesi
  - 09-08 OpenAI Responses API ile sentez, seçilebilir OpenAI modelleri, README kaldırılıp sonradan yeniden yazıldı
  - 07-19/20 Editorial arayüz + Motion animasyonları, madde düzeyinde mevzuat erişimi, Upstash paylaşılan durum, DeepSeek katman ayrımı, embedding'in OpenAI'ye taşınması
- **Yarım kalan iş:** Tespit edilmedi (açık dal/TODO yok). Planlı geliştirmeler `README.tr.md` içindeki "Sonraki geliştirmeler" tablosunda.
- **Bilinen sorunlar:** Bedesten kotası (ölçülen 30 sn'de 10 istek) paylaşılır; yoğun kullanımda 429 görülür. Mevzuat önbelleği 24 saat; geçmiş tarihli yürürlük desteklenmez. Metin katmanı olmayan taramalı PDF'ler okunamaz (OCR yok).

## 3. Mimari ve dosya haritası

| Yol | Görev |
| --- | --- |
| `app/page.tsx`, `app/_components/`, `app/_lib/` | Web arayüzü (editorial tasarım, Motion animasyonları) |
| `app/api/mcp/route.ts` | Streamable HTTP MCP taşıması (oturumsuz, tek JSON-RPC/POST) |
| `app/api/chat`, `decision`, `login`, `health` | Web uçları; `health` yetkili cron çağrısında Bedesten'i de sınar |
| `lib/mcp.ts` | Sekiz MCP aracının tanımı |
| `lib/decision-lookup.ts`, `decision-citation.ts` | Künyeden karar bulma ve künye doğrulama |
| `lib/research.ts`, `semantic.ts`, `legal-search.ts`, `evidence.ts` | Konu araştırması, anlamsal sıralama, kanıt bütçesi |
| `lib/mevzuat.ts` | Mevzuat arama, madde ağacı, madde getirme |
| `lib/bedesten.ts`, `bedesten-http.ts` | Bedesten istemcisi, yeniden deneme |
| `lib/source-token.ts` | İmzalı kaynak belirteci (`SESSION_SECRET`'tan türetilir) |
| `lib/cache.ts`, `kv.ts`, `rate-limit.ts`, `mcp-rate-limit.ts` | Disk/Upstash önbellek ve kotalar |
| `lib/auth.ts` | Web parolası/oturum + MCP Bearer doğrulaması |
| `lib/deepseek.ts`, `models.ts` | Model sağlayıcıları (DeepSeek, OpenAI) |
| `integrations/hermes/` | Hermes becerisi `/ictihat`, `ictihat-dosya` eklentisi (`/karar`), `install.py`, Python testleri |
| `deploy/` | Mac LaunchAgent şablonu (`com.chillandbuild.ictihat.plist`) ve `run.sh` |
| `tests/` | Vitest; `*.live.test.ts` canlı servis ister |
| `README.md` (İngilizce), `README.tr.md` (Türkçe ayrıntı) | Proje tanıtımı, kurulum, durum ve sonraki geliştirmeler |
| `CONTRIBUTING.md`, `SECURITY.md`, `.github/ISSUE_TEMPLATE/` | Katkı kuralları, güvenlik bildirimi, issue şablonları |
| `MCP.md`, `SELF-HOST.md`, `integrations/hermes/README.md` | Araç sözleşmesi, self-host, Telegram kurulumu |

MCP araçları: `ictihat_ara`, `ictihat_getir`, `ictihat_kunye_ile_getir`, `ictihat_semantik_ara`, `mevzuat_ara`, `mevzuat_getir`, `mevzuat_madde_getir`, `mevzuat_madde_listesi`. Belirli madde için sıra: `mevzuat_ara` → `mevzuat_madde_listesi` → `mevzuat_madde_getir`.

## 4. Komutlar (package.json ve CI'dan doğrulandı)

```sh
npm ci                                   # kurulum (Node.js 22)
cp .env.example .env.local               # sonra değerleri doldur
npm run dev                              # geliştirme, :3000
npm run build && npm run start           # üretim derlemesi/çalıştırma
npm run typecheck
LIVE_BEDESTEN=0 LIVE_RESEARCH=0 LIVE_SEMANTIC=0 npm test   # çevrimdışı testler
python3 -B -m unittest integrations.hermes.test_decision_file integrations.hermes.test_plugin integrations.hermes.test_install
npm audit
```

CI (`.github/workflows/ci.yml`, her push/PR): `npm ci`, `npm test`, Hermes Python testleri, `typecheck`, `build`, `npm audit`. Canlı Bedesten testleri paylaşılan kotayı kullanır, sıralı çalıştır (komut `README.tr.md` içinde). Deploy: Vercel'e bağlıdır; ayrı bir deploy betiği yoktur (doğrulanmadı: tetikleme şekli). Self-host için `SELF-HOST.md`.

## 5. Ortam değişkenleri (yalnızca adlar; değerler `.env.local` / Vercel ayarlarında)

- Model: `DEEPSEEK_API_KEY`, `DEEPSEEK_BASE_URL`, `DEEPSEEK_MODEL`, `DEEPSEEK_MODEL_FAST`, `OPENAI_API_KEY`, `OPENAI_MODEL`, `OPENAI_EMBEDDING_MODEL`, `OPENAI_BASE_URL`
- Erişim: `APP_PASSWORD`, `SESSION_SECRET` (≥32 karakter), `MCP_AUTH_TOKEN` veya `MCP_AUTH_TOKEN_SHA256` (özet `vercel.json`'da durur), `TRUSTED_ORIGIN`, `COOKIE_SECURE`, `CRON_SECRET`
- Paylaşılan durum: `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`
- Ayar: `BEDESTEN_SHARED_LIMIT`, `BEDESTEN_SHARED_WINDOW_S`, `BEDESTEN_MIN_GAP_MS`, `SEMANTIC_CANDIDATES`, `SEMANTIC_MIN_SCORE`, `MAX_SOURCES`, `MAX_EVIDENCE_CHARS`, `CACHE_DIR`, `MCP_PAGE_CHARS`
- Test bayrakları: `LIVE_BEDESTEN`, `LIVE_RESEARCH`, `LIVE_SEMANTIC`
- Hermes tarafı: kişisel bağlantı dosyası Hermes profilinde `ictihatpro/connection.json`; Telegram için `TELEGRAM_BOT_TOKEN`, `TELEGRAM_ALLOWED_USERS`. Bu dosya ve değerler repoya girmez.

## 6. Kurallar ve konvansiyonlar

- Dil Türkçe (arayüz, belge, commit). Public repo: sır, anahtar, kişisel araştırma metni, gerçek belge yazma.
- Tam metin ve sayfalamada kaynak kimliğini, imzalı belirteci ve kota davranışını koru. Belge metni künyeyi doğrulayamıyorsa eşleşmeyi kesinleştirme.
- `sourceToken` yalnızca araçlar arası teknik belirteçtir; kullanıcıya gösterme.
- HTML/CSS/tarayıcı JS değiştirmeden önce Modern Web Guidance rehberlerini `DISABLE_TELEMETRY=1` ile sorgula; Baseline durumunu kontrol et.
- Canlı test, deploy, LaunchAgent/Hermes kurulumu, Telegram teslimi ve canlı ayar değişikliği yalnızca kullanıcı görevi açıkça kapsıyorsa.

## 7. Dokunma / dikkat

- Canlı Vercel dağıtımı ve `MCP_AUTH_TOKEN_SHA256` özeti: değiştirirsen Hermes bağlantısı kopar; özet ve istemci anahtarı birlikte güncellenir.
- Bedesten kotası paylaşılır; canlı testleri paralel çalıştırma.
- Kullanıcının Hermes profili ve Telegram botu canlıdır; `install.py`'yi önce `--dry-run` ile dene.
- `deploy/*.plist` içindeki yollar şablondur; gerçek yolla yalnızca self-host kurarken değiştir.
- Önbellek disk dizini (`CACHE_DIR`) ve Upstash anahtarlarında kişisel sorgu/karar metni olabilir; günlüğe/Git'e taşıma.

## 8. Sıradaki adımlar (`README.tr.md` "Sonraki geliştirmeler" ile uyumlu)

1. Konu aramasında isabet ölçümü: hukukçu etiketli sabit soru kümesi, ilk beş isabet oranı.
2. Gecikme/maliyet ölçümü: aşama süreleri, önbellek isabeti, 429 ve zaman aşımı; aday bütçesi ayarı.
3. Telegram ve kaynak erişimi: ilk sonuç/dosya teslim süresi takibi, anahtar yenileme ve yetkili sağlık kontrolü sınaması.
4. Mevzuatın zamana göre doğruluğu: değişiklik/yürürlük kaynağı belirlenmeden tarihsel sonuç sunma.
