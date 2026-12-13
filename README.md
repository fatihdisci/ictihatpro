# İçtihat Pro

[![MCP checks](https://github.com/fatihdisci/ictihatpro/actions/workflows/ci.yml/badge.svg)](https://github.com/fatihdisci/ictihatpro/actions/workflows/ci.yml)

**Verified Turkish case law and legislation for AI assistants.** İçtihat Pro is an open-source [Model Context Protocol](https://modelcontextprotocol.io) server and web app. It lets Codex, ChatGPT, Claude and other MCP clients search and read decisions of the Turkish Court of Cassation (Yargıtay), the Council of State (Danıştay) and the regional appeal courts, plus official Turkish legislation. It verifies each citation against the published full text before returning it.

> Türkçe özet için [aşağıya](#türkçe) bakın. Ayrıntılı Türkçe belge: [README.tr.md](README.tr.md)

## Why it matters

Turkish legal research depends on precedent. Lawyers cite court decisions by court, chamber, docket number (*esas*), decision number (*karar*) and date. The Ministry of Justice publishes these decisions and the full body of legislation through its public **Bedesten** service. That service has no official API for AI tools, and general-purpose language models often invent decision numbers or misquote statutes.

İçtihat Pro closes that gap:

- **No invented citations.** A decision is returned as verified only after its docket and decision numbers are matched in the downloaded full text.
- **Exact statute text.** Articles come from the official article tree with their real numbers, not from text guessed out of a long document.
- **Complete documents.** Long decisions and statutes are paged with signed continuation tokens, SHA-256 digests and byte counts, so a client can rebuild the full text and check it.
- **Read-only and public data.** Every tool only reads publicly published Ministry of Justice data.

## MCP tools

The server exposes eight read-only tools over Streamable HTTP at `/api/mcp`. The full tool and HTTP contract (Turkish) is in [MCP.md](MCP.md).

| Tool | What it does |
| --- | --- |
| `ictihat_semantik_ara` | Natural-language legal research across the selected decision collections and legislation. Returns verified decisions and relevant statute articles in separate lists. |
| `ictihat_ara` | Keyword search with boolean operators and chamber/date filters. Returns candidates to verify. |
| `ictihat_kunye_ile_getir` | Finds one specific decision from its citation (court, chamber, *esas*, *karar*, date) and returns the verified first page. |
| `ictihat_getir` | Opens a decision's full text with a signed source token, page by page. |
| `mevzuat_ara` | Searches laws, decrees, regulations, communiqués and repealed legislation. |
| `mevzuat_getir` | Returns the official text of a piece of legislation, as a focused excerpt or page by page. |
| `mevzuat_madde_listesi` | Lists the official article tree of a law. |
| `mevzuat_madde_getir` | Returns one article verbatim, optionally with its legislative reasoning (*gerekçe*). |

Collections covered: Yargıtay, Danıştay, regional courts of appeal (civil, *BAM hukuk*) and *kanun yararına bozma* decisions, and the official legislation collection.

## Connecting an MCP client

The hosted instance at `ictihatpro.vercel.app` is a personal deployment. It requires the maintainer's personal bearer token and is not a public service. To use İçtihat Pro, [run your own instance](#running-your-own-instance) and generate your own token.

**Codex CLI**

```sh
export ICTIHATPRO_MCP_TOKEN=<your token>
codex mcp add ictihatpro --url https://<your-deployment>/api/mcp --bearer-token-env-var ICTIHATPRO_MCP_TOKEN
```

Or in `~/.codex/config.toml`:

```toml
[mcp_servers.ictihatpro]
url = "https://<your-deployment>/api/mcp"
bearer_token_env_var = "ICTIHATPRO_MCP_TOKEN"
```

**Claude Code**

```sh
claude mcp add --transport http ictihatpro https://<your-deployment>/api/mcp --header "Authorization: Bearer $ICTIHATPRO_MCP_TOKEN"
```

**Other clients:** add a Streamable HTTP server with the URL above and send `Authorization: Bearer <token>` on every request. The server publishes instructions so clients use the tools for Turkish legal questions without being told the tool names. Example prompt: *"Yargıtay 9. HD, E. 2013/15932, K. 2015/12395 kararını getir."*

A Telegram workflow through the Hermes agent is documented in [integrations/hermes/README.md](integrations/hermes/README.md) (Turkish).

## Running your own instance

Requirements: Node.js 22 (the version CI uses) and npm.

```sh
npm ci
cp .env.example .env.local
npm run dev            # http://localhost:3000, MCP at /api/mcp
```

Set these in `.env.local` (all names and comments are in [.env.example](.env.example)):

| Variable | Purpose |
| --- | --- |
| `SESSION_SECRET` | Required. At least 32 random characters (`openssl rand -hex 32`). Signs session cookies and MCP source tokens. |
| `APP_PASSWORD` | Password for the web interface. |
| `MCP_AUTH_TOKEN` or `MCP_AUTH_TOKEN_SHA256` | Required in production. Your personal MCP bearer token, or only its SHA-256 digest. Without either, local development accepts requests without a token. |
| `OPENAI_API_KEY` and/or `DEEPSEEK_API_KEY` | Optional. Enable semantic ranking and the web research assistant. Citation lookup, keyword search and legislation tools need no model key. |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | Recommended on serverless hosts. Shares rate limits and cache between instances. |

Generate a token and its digest:

```sh
TOKEN=$(openssl rand -hex 32)
printf %s "$TOKEN" | shasum -a 256
```

**Vercel:** import the repository, set the variables above in the project settings and deploy. `vercel.json` contains the maintainer's `MCP_AUTH_TOKEN_SHA256`. Replace that value with the digest of your own token, or remove it and set `MCP_AUTH_TOKEN` as a project variable.

**A single machine:** `npm run build && npm run start`. A macOS LaunchAgent template and remote-access notes are in [SELF-HOST.md](SELF-HOST.md) (Turkish).

## Development

```sh
npm test               # offline tests, no network calls
npm run typecheck
npm run build
npm audit
python3 -B -m unittest integrations.hermes.test_decision_file integrations.hermes.test_plugin integrations.hermes.test_install
```

CI runs the same checks on every push and pull request. Live tests against Bedesten are opt-in and share the service's rate limit, so run them one file at a time (see [README.tr.md](README.tr.md#doğrulama)). See [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request.

## Limitations

- **Not legal advice.** The tools return published texts and citations; they do not interpret the law.
- **Unofficial client.** İçtihat Pro is not affiliated with or endorsed by the Ministry of Justice of the Republic of Türkiye. It uses the public Bedesten endpoints, which can change or become unavailable without notice.
- **Rate limit.** Bedesten allows about 10 requests per 30 seconds per IP. The server throttles itself to stay below that, so heavy use returns `429` with a retry time.
- **Coverage.** Criminal decisions of the regional courts of appeal, regional administrative court decisions and first-instance decisions are not included as separate collections.
- **Point in time.** Legislation is cached for 24 hours and reflects the current consolidated text. Historical versions in force on a past date are not supported.
- **Scanned PDFs.** Documents without a text layer cannot be read (no OCR).

## Acknowledgements

The Bedesten request schema, legislation types, chamber codes and rate-limiting approach were studied from [saidsurucu/yargi-mcp](https://github.com/saidsurucu/yargi-mcp), [saidsurucu/mevzuat-mcp](https://github.com/saidsurucu/mevzuat-mcp) and [saidsurucu/yargi-cli](https://github.com/saidsurucu/yargi-cli) (MIT). See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Security

Please report vulnerabilities privately, as described in [SECURITY.md](SECURITY.md).

## License

Copyright (C) 2026 Fatih Dişçi

İçtihat Pro is free software, licensed under the [GNU Affero General Public License v3.0 only](LICENSE) (`AGPL-3.0-only`). If you modify it and let others use it over a network, you must offer them the source code of your modified version under the same license.

---

## Türkçe

İçtihat Pro, Türk hukuku araştırması için açık kaynaklı bir MCP sunucusu ve web uygulamasıdır. Codex, ChatGPT, Claude ve diğer MCP istemcileri Yargıtay, Danıştay, BAM hukuk dairesi ve kanun yararına bozma kararlarını, ayrıca resmî mevzuatı Adalet Bakanlığının Bedesten servisinden arar ve okur. Karar künyeleri tam metinde doğrulanmadan sonuç olarak verilmez. Kanun maddeleri resmî madde ağacından, numarasıyla ve kesintisiz gelir.

- **Kurulum ve çalıştırma:** [README.tr.md](README.tr.md) ve [SELF-HOST.md](SELF-HOST.md)
- **Araçlar ve HTTP sözleşmesi:** [MCP.md](MCP.md)
- **Telegram (Hermes) kullanımı:** [integrations/hermes/README.md](integrations/hermes/README.md)
- **Katkı ve güvenlik bildirimi:** [CONTRIBUTING.md](CONTRIBUTING.md), [SECURITY.md](SECURITY.md)

`ictihatpro.vercel.app` adresindeki sunucu kişisel kullanım içindir ve kişisel anahtar ister. Kendi kullanımınız için kendi örneğinizi kurun. Araçlar hukukî görüş vermez; yalnızca yayımlanmış metinleri ve künyeleri getirir. Proje Adalet Bakanlığı ile bağlantılı değildir. Lisans: [GNU AGPL-3.0](LICENSE).
