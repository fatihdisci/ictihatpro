# İçtihatPro MCP

Kişisel sunucu sekiz salt okunur aracı Streamable HTTP üzerinden sunar.

```text
https://ictihatpro.vercel.app/api/mcp
```

Üretimde istemci her isteğe `Authorization: Bearer <kişisel anahtar>` başlığını ekler. Tarayıcı ön kontrolü `OPTIONS` anahtar gerektirmez. [Hermes ve Telegram kurulumu](integrations/hermes/README.md)

## Araçlar

- `ictihat_semantik_ara`: Doğal dilde araştırmayı tek çağrıda yürütür. Seçilen karar kaynaklarında doğrulanmış kararları ve `MEVZUAT` seçilmişse resmî metinden ilgili maddeleri ayrı dizilerde getirir. Varsayılan kapsamın tamamı açıktır: Yargıtay, Danıştay, BAM hukuk, kanun yararına bozma ve mevzuat.
- `ictihat_ara`: Kesin ifade, daire veya tarih filtreli aramalarda Yargıtay, Danıştay, BAM hukuk ve kanun yararına bozma kararlarını aday olarak arar.
- `ictihat_kunye_ile_getir` esas ve karar numaralarıyla belirli bir kararı bulur. Künyede mahkeme, daire veya tarih varsa eşleşmeyi bu bilgilerle daraltır. Tek eşleşmede doğrulanmış metnin ilk sayfasını ve resmî kaynak bağlantısını getirir.
- `ictihat_getir` sunucunun imzaladığı belirteçle karar metnini açar. Arama sonuçlarının esas ve karar numaralarını tam metinde doğrular ve künyeden bulunan kararın sonraki sayfalarını getirir.
- `mevzuat_ara`: Kanun, KHK, tüzük, yönetmelik, Cumhurbaşkanlığı düzenlemeleri, tebliğ ve mülga mevzuatta arama yapar.
- `mevzuat_getir`: Yalnızca arama sonucundaki imzalı belirteçle resmî mevzuat metnini getirir.
- `mevzuat_madde_listesi`: Mevzuatın resmî madde ağacını getirir. Madde numaraları ve başlıkları servisin verdiği veridir; metinden ayıklanmaz. `madde_no` veya `baslik_ara` ile daraltılır.
- `mevzuat_madde_getir`: Tek maddenin resmî metnini kesintisiz getirir; `gerekce=true` ile madde gerekçesini de döndürür.

### Madde erişimi neden ayrı

`mevzuat_getir` kanunun tamamını indirip odak sorusuna göre kesit üretir; uzun kanunlarda bu kesit eksik kalabilir ve madde sınırları metinden regex'le tahmin edilir. Belirli bir madde soruluyorsa (ör. "TMK 166") `mevzuat_ara → mevzuat_madde_listesi → mevzuat_madde_getir` sırası kullanılmalıdır: bu yolda madde numarası, başlığı ve kimliği resmî servisten gelir, metin kesintisizdir ve `evidenceComplete` her zaman `true` döner.

### Konu araştırmasında hızlı tarama

`ictihat_semantik_ara` için isteğe bağlı `hizli: true`, ilk yanıtı beş aday belge açma denemesi ve en fazla üç doğrulanmış kaynakla sınırlar. Daha düşük sunucu sınırları geçerlidir. Her kaynağın gösterilen pasajı en çok 1.600 karakterdir. Seçilen mahkemeler, mevzuat kapsamı, künye doğrulaması ve sıralama eşiği korunur. Geniş tarama için seçeneği kaldırın. Sonuçtaki kaynak belirteçleriyle metnin tamamına erişilebilir.

### Uzun belgelerde sayfalama

`ictihat_kunye_ile_getir` aracının `kunye` parametresine örneğin `Yargıtay 9. HD, E. 2023/1234, K. 2024/5678, T. 12.03.2024` biçiminde bir künye gönderilir. `status=found` ile dönen `text` alanı metnin ilk sayfasıdır. `nextPage` varsa aynı `sourceToken` ve `sayfa=nextPage` ile `ictihat_getir` çağrılır. `nextPage=null` olana kadar `text` alanları araya ayraç eklemeden sırayla birleştirilir. Belirteç doğrulanan metne bağlıdır. Belge değişirse künyeden aramayı tekrarlayıp ilk sayfadan başlanır.

Başarılı karar ve mevzuat belge yanıtlarında `documentBytes` ve `documentSha256` tam metnin UTF-8 bayt sayısını ve SHA-256 özetini verir. Değerler kesitte ve her sayfada aynıdır. Dosyaya dönüştüren istemci, sırasıyla alınan ham `text` alanlarını birleştirip iki değeri de doğrular. `sourceToken` opaktır.

`ictihat_getir` ve `mevzuat_getir` varsayılan olarak odakla ilişkili bir kesit döndürür. Belge kesildiğinde `evidenceComplete=false` olur ve `totalPages` alanı belgenin kaç sayfa olduğunu bildirir. Tam metni sırayla okumak için son yanıttaki `sourceToken` ve `sayfa=nextPage` ile aynı araç çağrılır. Yanıttaki belirteç, metne ve sayfa boyutuna bağlıdır. Belge değişirse arama tekrarlanır ve ilk sayfadan başlanır. `nextPage` sonraki sayfayı, `null` sayfalamanın sonunu belirtir; kesit modunda eksik metni okumaya başlamak için `nextPage=1` döner. Sayfalar mümkünse satır sonlarında bölünür; uzun ve satır sonu olmayan metinlerde karakter sınırı uygulanır. Semantik aramada da her karar ve mevzuat kaynağı için `evidenceComplete` alanı döner. Sayfa boyutu `MCP_PAGE_CHARS` ile 2.000–60.000 karakter arasında değiştirilebilir (varsayılan 25.000). Var olmayan bir sayfa istenirse son sayfayı tekrarlamak yerine hata döner. Madde listesi de `nextPage` alanını kullanır.

## Hata ve eksik sonuç sözleşmesi

- Araç hataları `isError=true` döndürür. `structuredContent.error` ve `message` hatayı açıklar; Bedesten kotasında ayrıca `statusCode=429` ve `retryAfterSeconds` bulunur.
- Künye araması bire bir eşleşme yoksa `status=not_found`, birden fazla bire bir eşleşme varsa `status=ambiguous`, metin doğrulanamadıysa `status=unverified` ve geçersiz künyede `status=invalid` döndürür. Birden fazla eşleşmede `candidates` alanındaki künyeler aramayı daraltmak için kullanılabilir.
- Semantik arama, seçilen kaynaklardan bazıları taranamadığında veya semantik servis yerine kelime eşleşmesi kullanıldığında `partial=true` ve `warnings` döndürür. Bu uyarılar yanıt hazırlanırken dikkate alınmalıdır.
- Boş semantik sonuç `verified=false` olur. Servis araması başarısız olmuşsa bu durum “kaynak bulunamadı” olarak gizlenmez.
- Başarılı semantik sıralamada eşik altında kalan kararlar tekrar eklenmez. Mevzuat madde seçiminde `AND` koşulları sessizce gevşetilmez; uzun madde kesitleri `evidenceComplete=false` ile işaretlenir.
- Geçersiz takvim günü ve ters tarih aralığı resmî servise gönderilmeden reddedilir. Boş veya bozuk base64 belge içeriği kaynak olarak kabul edilmez.

## HTTP taşıması ve önbellek

Sunucu oturumsuz çalışır. Her `POST`, `Content-Type: application/json` ve `Accept: application/json, text/event-stream` başlıklarıyla tek bir JSON-RPC mesajı taşır. Geçerli erişim bilgisiyle yapılan `GET` ve `DELETE` istekleri 405 döndürür. Erişim doğrulaması gövde okuma ve kota sayımından önce çalışır.

İstek gövdesi, `Content-Length` başlığından bağımsız olarak gerçek UTF-8 byte sayısıyla 100.000 byte ile sınırlıdır. Yanıtlarda CORS ve `Cache-Control: no-store` korunur. İstek 110 saniyede tamamlanmazsa 504 döner; istemci bağlantıyı iptal ettiğinde veya işlem bittiğinde MCP sunucusu kapatılır. HTTP kota yanıtının `Retry-After` başlığı tarayıcı istemcilerine açıktır.

Kararlar 30 gün, mevzuat ve madde metinleri 24 saat önbellekte tutulur. Mevzuatın ardışık sayfaları aynı belge önbelleğini kullanır. KV'den okumak kaydın yaşını sıfırlamaz; zaman damgası olmayan eski kayıtlar yeniden indirilir. Disk kayıtları atomik olarak yazılır. Önbellek süresi boyunca değişiklikler gecikmeli görülebileceğinden yürürlük kontrolü ayrıca yapılmalıdır.

## Geliştirme kontrolleri

Geliştirme ve CI ortamında Node.js 22.12 veya üzeri bir 22.x sürümü kullanın. `.github/workflows/ci.yml`, her push ve pull request için temiz kurulum, test, tür kontrolü, üretim derlemesi ve bağımlılık güvenlik taramasını çalıştırır.

```sh
npm test
npm run typecheck
npm run build
```

Varsayılan testler resmî servis ve model API'lerine ağ çağrısı yapmaz. Resmî karar, mevzuat, madde ve gerekçe uçlarını ayrıca kontrol etmek için:

```sh
LIVE_BEDESTEN=1 npx vitest run tests/bedesten.live.test.ts tests/mevzuat-madde.live.test.ts tests/mcp-madde.live.test.ts --fileParallelism=false
```

Canlı testler Bedesten kotasını paylaşır; paralel çalıştırılmamalıdır. Semantik model ve araştırma canlı testleri ayrıca ilgili API anahtarlarını gerektirir.

## Kapsam sınırı

Uygulama karar aramasında `YARGITAYKARARI`, `DANISTAYKARAR`, `ISTINAFHUKUK` ve `KYB` koleksiyonlarını kullanır; `YERELHUKUK` kapsamdan çıkarılmıştır. `ISTINAFHUKUK`, Bölge Adliye Mahkemelerinin hukuk kararlarını kapsar. Bölge Adliye Mahkemesi ceza kararları ile Bölge İdare Mahkemesi kararları bu entegrasyonda ayrı koleksiyon olarak bulunmaz. Bir Danıştay kararının içinde Bölge İdare Mahkemesi kararından söz edilmesi, o kararın ayrı tam metnine erişildiği anlamına gelmez.

## Güvenlik modeli

- Araçların tamamı salt-okunurdur ve kamuya açık Adalet Bakanlığı verisini sorgular.
- Karar kaynağı doğrulanmış metindir. `ictihat_getir` ile metni açmak veya künye aramasında sonraki sayfaları okumak için 30 dakika geçerli, HMAC imzalı kaynak belirteci kullanılır.
- İmza anahtarı mevcut `SESSION_SECRET` değerinden ayrı bir bağlam etiketiyle türetilir.
- DeepSeek anahtarı MCP yanıtına veya ChatGPT'ye gönderilmez.
- Kişisel anahtarın saatlik kotaları semantik araştırma için 12, geçerli imzalı devam sayfaları için 240, genel işlemler için 60 çağrıdır. Sağlayıcı kotası ayrıca uygulanır. Paylaşılan KV tanımlandığında MCP sayaçları sunucu örnekleri arasında ortaktır.
- Üretimde `MCP_AUTH_TOKEN` veya `MCP_AUTH_TOKEN_SHA256` gerekir. İkinci seçenek, sunucuda rastgele üretilmiş anahtarın yalnızca SHA-256 özetini tutar. İkisi de tanımlıysa `MCP_AUTH_TOKEN` önceliklidir. Anahtar ayarı eksik ya da biçimi geçersizse üretim erişimi 401 verir. Yerel geliştirmede her iki değişkenin kaldırılması anahtarsız test yapılmasına izin verir.
- `GET /api/health` uygulamanın ayakta olduğunu bildirir. Vercel Cron `CRON_SECRET` değerini Bearer olarak gönderdiğinde karar araması, mevzuat araması ve madde ağacı ayrıca sınanır. Bu kontrollerin ortak kotası saatte dörttür.

## ChatGPT'de bağlama

Codex masaüstü uygulamasında `Settings → MCP servers → Add server` yolundan Streamable HTTP sunucusu eklenebilir. Bu proje için alanlar şöyledir:

1. **Ad:** `İçtihat ve Mevzuat Asistanı`
2. **Tür:** `Akış destekli HTTP`
3. **URL:** `https://ictihatpro.vercel.app/api/mcp`
4. İstemcinin Bearer anahtarı alanına kişisel MCP anahtarını girin. Özel HTTP başlığı destekleyen istemcilerde aynı değer `Authorization: Bearer <kişisel anahtar>` olarak ayarlanabilir.
5. Kaydettikten sonra uygulamayı yeniden başlatın ve yeni bir görevde `/mcp` ile bağlantıyı doğrulayın.

Sunucu, doğal dildeki Türk hukuku sorularında araçlar adını anılmadan önce kullanılacak şekilde yönergeler yayımlar. Örneğin “Muvazaalı işlemde ispat yükü için ilgili kararları ve kanun maddelerini getir” doğrudan yazılabilir. Araç seçimi istemci modelinin kararı olduğundan yüzde yüz zorlayıcı bir anahtar yoktur; MCP bağlantısı etkin ve araçlar açık olmalıdır. `sourceToken` yalnızca kararın veya mevzuatın uzun metnini açmak için araçlar arasında kullanılır; kullanıcıya gösterilmez.

İstemcinin kimlik doğrulama seçeneği kişisel Bearer başlığını desteklemelidir. Önceden anahtarsız bağlanan istemciler bu dağıtımda 401 alır. Aşağıdaki ChatGPT OAuth akışı kişisel Bearer erişimine alternatiftir.


### ChatGPT: kişisel OAuth bağlantısı

ChatGPT’de özel MCP sunucusu adresi: `https://ictihatpro.vercel.app/api/mcp`. Kimlik doğrulama seçimi **OAuth**; istemci tanımlama **CIMD**. İstemci kimliği veya belirteci sohbete yapıştırılmaz. Bağlantı sırasında açılan `https://ictihatpro.vercel.app/oauth/authorize` sayfasında İçtihatPro site parolanı kullan ve izin ver. Bağlantıyı salt okunur bir mevzuat sorgusuyla doğrula.

Üretimde site parolası, oturum imzası ve yazılabilir paylaşılan Upstash Redis gerekir. OAuth kapatmak için `MCP_OAUTH_DISABLED=1`. Geçerli kod kısa ömürlü ve tek kullanımlık, PKCE S256 zorunludur. Erişim en fazla bir saat; dönen yenileme belirteçleri ilk yetkiden itibaren toplam 30 gün geçerli. Klasik MCP Bearer erişimi ve ana web uygulamasının oturumu değişmez. OAuth herkese açık anonim erişim vermez.
