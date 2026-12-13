# İçtihat Asistanı

## Durum

| | |
| --- | --- |
| Çalışan sürüm | `main`, `d76edfd` (2026-12-11) |
| Nerede çalışıyor | Vercel (`fra1`), `https://ictihatpro.vercel.app` (MCP: `/api/mcp`) |
| Son aşama | Bedesten ağ hatalarında yeniden deneme, MCP hata günlüğü, bağımlılık güvenlik düzeltmesi |
| Sıradaki iş | Arama isabeti ölçümü (bkz. "Sonraki geliştirmeler") |

Agent devri için: [AGENTS.md](AGENTS.md)

## Klasör haritası

`app/` web arayüzü ve HTTP uçları · `lib/` Bedesten, mevzuat, arama ve MCP mantığı · `integrations/hermes/` Telegram/Hermes entegrasyonu · `deploy/` Mac self-host şablonları · `tests/` Vitest testleri

Türk hukuk araştırması için web arayüzü ve sekiz salt okunur MCP aracı. Karar ve mevzuat metinleri Adalet Bakanlığının Bedesten servisinden alınır.

| Amaç | Kullanım | Sonuç |
| --- | --- | --- |
| Künyesi bilinen kararı bulmak | Web'de **Künyeden karar bul** veya MCP'de `ictihat_kunye_ile_getir` | Esas ve karar numaralarıyla arama, verilen daire ve tarihle eşleştirme, belge başlığında numara doğrulaması ve tam metin |
| Bir uyuşmazlığa ilişkin kararları araştırmak | Web'de **Hukuk araştırması** veya MCP'de `ictihat_semantik_ara` | Seçilen koleksiyonlarda konu sorgusu, karar metninin doğrulanması, kavram filtresi ve anlamsal sıralama |
| Bir kanunun belirli maddesini okumak | MCP'de `mevzuat_ara` → `mevzuat_madde_listesi` → `mevzuat_madde_getir` | Resmî madde ağacından seçilmiş maddenin metni ve varsa gerekçesi |

Örnek künye olarak `Yargıtay 12. HD, E. 2022/9482, K. 2023/3369, T. 15.05.2023` kullanılabilir. Künye araması ve belge okuma model anahtarı gerektirmez. Metin çıkarma, yayımlanan HTML ve düz metin belgelerinin yanı sıra metin katmanı olan PDF'leri destekler.

## Bir asistanla başlama

Depo kökünü açıp çalışılacak dalı veya commit’i ve hedefi belirtin. Asistandan [proje rehberini](AGENTS.md) okumasını isteyin. Örneğin “Künyeden karar bulma akışını incele, kaynak kimliği ve tam metin doğrulamasını çevrimdışı testlerle sınayıp sonucu bildir” diye başlayabilirsiniz.

MCP değişikliklerinde [araç ve HTTP sözleşmesine](MCP.md), Telegram akışında [Hermes entegrasyon rehberine](integrations/hermes/README.md) bakın. İlk doğrulama için [rehberdeki çevrimdışı komutları](AGENTS.md#yerel-doğrulama) kullanın. Canlı Bedesten, model ve Telegram kontrollerini göreviniz gerektirdiğinde ayrıca belirtin.

## Telegram'dan kullanım

Hermes botuna özel sohbette `/karar Yargıtay 12. HD, E. 2022/9482, K. 2023/3369` yazın. Bu komut kararı model çağrısı kullanmadan indirir. Hermes, yayımlanan tam metni UTF-8 TXT olarak ekler ve resmî kayıt bağlantısını verir. Aynı künyeyle birden fazla kayıt eşleşirse komuta daire veya tarih ekleyebilirsiniz.

`/ictihat TMK 166 maddesini getir` bir maddeyi, `/ictihat Konut ihtiyacı nedeniyle tahliyede hangi deliller aranıyor?` ise konu araştırmasını başlatır. Ardından “ikinci kararın tam metnini dosya olarak gönder” yazabilirsiniz. Bot, kişisel Hermes gateway'i ve sekiz MCP aracı aynı akışta kullanılır. [Hermes kurulumu ve Telegram erişimi](integrations/hermes/README.md)

## Çalıştırma

CI, Node.js 22 kullanır. Yerel geliştirme için kilit dosyasındaki bağımlılıkları `npm ci` ile kurup `.env.example` dosyasını `.env.local` olarak kopyalayın. Web parolasını ve en az 32 karakterlik rastgele bir `SESSION_SECRET` ayarlayın. İmzalı MCP kaynak belirteçleri de aynı sunucu sırrından türetilir. Model destekli araştırma için kullandığınız sağlayıcının API anahtarını ekleyip `npm run dev` komutunu çalıştırın.

Web arayüzü `/`, Streamable HTTP MCP sunucusu `/api/mcp` yolundadır. Üretimde web girişi parola, MCP ise kişisel Bearer anahtarı kullanır. [MCP araçları ve kurulum](MCP.md) · [Mac üzerinde çalıştırma](SELF-HOST.md)

## Doğrulama

`npm test` çevrimdışı sunucu testlerini çalıştırır. CI ayrıca Hermes'in Python testlerini, tür kontrolünü, üretim derlemesini ve bağımlılık güvenlik taramasını çalıştırır. Resmî kaynak uyumluluğunu doğrulamak için aşağıdaki testleri sırayla çalıştırın. Bunlar model anahtarı kullanmaz.

```sh
BEDESTEN_RATE_REFILL_S=6 BEDESTEN_RATE_MAX_WAIT_S=45 LIVE_BEDESTEN=1 npm test -- tests/bedesten.live.test.ts tests/mevzuat-madde.live.test.ts tests/mcp-madde.live.test.ts --fileParallelism=false
```

Dört mahkeme koleksiyonundaki sabit künyeler için testler hem belge kimliğini hem de tam metnin doğrudan indirilen kayıtla eşitliğini denetler. Model kullanan uçtan uca kontrollerin ayrı anahtar ve etkinleştirme bayrakları vardır.

## Sonraki geliştirmeler

| Öncelik | Mevcut sınır | Önerilen çalışma ve başarı ölçüsü |
| --- | --- | --- |
| 1. Arama isabeti | Künye testleri kimlik doğruluğunu ölçüyor. Konu aramasında ilk sonuçların hukukçu açısından isabeti için ölçülmüş bir başlangıç değeri yok. | Hukukçuların etiketlediği, farklı mahkeme ve konuları içeren sabit bir soru kümesi oluşturun. Her sıralama değişikliğinde ilk beşte ilgili karar sayısını, bilinen ilgili kararların bulunma oranını ve beklenen boş sonuçları karşılaştırın. |
| 2. Gecikme ve maliyet | Varsayılan aday sayısı 20. Soğuk önbellekte belge indirmeleri aynı Bedesten kotasını paylaşırken planlama ve model çağrıları da süre tüketiyor. | Sorgu ve belge metni kaydetmeden aşama sürelerini, önbellek isabetini, 429 sayısını ve zaman aşımını ölçün. Aday bütçesini düşürmenin p95 yanıt süresine ve ilk beş isabetine etkisini birlikte değerlendirin. |
| 3. Telegram ve kaynak erişimi | Tek kullanıcıya ait MCP anahtarı ve ayrı araştırma, genel işlem ve devam sayfası kotaları uygulanıyor. Bedesten'in günlük erişilebilirliği dış servise bağlı. | İşletim takibinde ilk sonuca ulaşma ve tam dosyanın teslim sürelerini ayrı ölçün. Anahtar yenilemeyi ve yetkili sağlık kontrolünü kurulum değişikliğinden sonra sınayın. |
| 4. Mevzuatın zamana göre doğruluğu | Mevzuat önbelleği 24 saatlik ve madde erişimi servisin sunduğu sürüme dayanıyor. Geçmiş bir tarihteki yürürlük ayrı bir veri gereksinimi. | Tarihe göre mevzuat araştırması için değişiklik ve yürürlük kaynaklarını belirleyin. Sürümü ve yürürlük aralığı bilinen maddelerle doğrulamadan tarihsel sonuç sunmayın. |

## Lisans

Telif hakkı (C) 2026 Fatih Dişçi. İçtihat Pro, [GNU Affero Genel Kamu Lisansı sürüm 3](LICENSE) (`AGPL-3.0-only`) ile yayımlanan özgür yazılımdır. Değiştirilmiş bir sürümü ağ üzerinden başkalarının kullanımına sunan kişi, o sürümün kaynak kodunu da aynı lisansla kullanıcılara sunmak zorundadır.
