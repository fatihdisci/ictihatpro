# Contributing to İçtihat Pro

Thank you for helping make Turkish legal research more reliable. Issues and pull requests are welcome in English or Turkish. *Katkılar Türkçe veya İngilizce olabilir.*

## Before you start

- For anything larger than a small fix, open an issue first so we can agree on the approach.
- Read [MCP.md](MCP.md) before changing tool behaviour. Tool names, parameters and the response fields (`verified`, `evidenceComplete`, `nextPage`, `sourceToken`, `documentSha256`) form a contract that existing clients depend on.
- The project's conventions for contributors and coding agents are in [AGENTS.md](AGENTS.md) (Turkish).

## Development setup

Use Node.js 22, the version CI runs, and install from the lockfile:

```sh
npm ci
cp .env.example .env.local   # set SESSION_SECRET to at least 32 random characters
npm run dev
```

Without `MCP_AUTH_TOKEN` and `MCP_AUTH_TOKEN_SHA256`, the local MCP endpoint at `http://localhost:3000/api/mcp` accepts requests without a token. Model keys are only needed for semantic ranking and the web research assistant.

## Checks

Every pull request must pass the same checks as CI:

```sh
npm test
npm run typecheck
npm run build
npm audit
python3 -B -m unittest integrations.hermes.test_decision_file integrations.hermes.test_plugin integrations.hermes.test_install
```

The default test suite makes no network calls. Add or update tests with every behaviour change; tests for HTTP clients mock `fetch`.

Live tests (`*.live.test.ts`) call the Ministry of Justice service and share its rate limit of about 10 requests per 30 seconds. Run them only when your change needs it, one file at a time, never in parallel. The command is in [README.tr.md](README.tr.md#doğrulama).

## Rules that protect users

- **Never weaken verification.** A decision may only be returned as verified when its docket and decision numbers match the full text. If the text cannot confirm a citation, return `unverified`, `ambiguous` or `not_found` instead of guessing.
- **Respect the upstream service.** Do not raise the default Bedesten request rate or add parallel fetching that bypasses the shared limiter in `lib/bedesten-http.ts`.
- **Keep tools read-only.**
- **No secrets or personal data in the repository.** Do not commit API keys, tokens, `.env` files, cache directories, personal research queries or documents obtained from real cases. Use invented values in tests.

## Pull requests

- Keep each pull request focused on one change and describe what changed and how you tested it.
- User-facing text in the web interface and MCP tool descriptions is in Turkish. Keep it in Turkish.
- Commit messages may be in Turkish or English.
- By submitting a contribution you agree that it is licensed under the project's [AGPL-3.0-only](LICENSE) license.

## Reporting data problems

If a tool returns a wrong decision, a broken article or a mismatched citation, open a "Bug report" issue with the citation or law number and the tool you used. Do not paste confidential case details.
