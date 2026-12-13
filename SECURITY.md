# Security policy

## Supported versions

Only the latest commit on `main` is supported. Fixes are not backported.

## Reporting a vulnerability

Please do not open a public issue for security problems.

1. Use GitHub's private reporting: open the repository's **Security** tab and choose **Report a vulnerability**.
2. If that option is not available, open an issue titled `Security contact request` that contains **no technical details**. The maintainer will reply with a private channel.

Include the affected endpoint or tool, the steps to reproduce, and the impact you observed. Never include real access tokens, even expired ones.

You can expect an acknowledgement within 7 days. Please allow time for a fix before any public disclosure.

## Scope

In scope:

- Authentication of the MCP endpoint (`/api/mcp`) and the web login
- Forgery or reuse of signed source tokens
- Ways to make the server act as an open proxy, exceed its upstream rate limits or exhaust its quotas
- Leakage of server-side secrets, cache contents or model API keys in responses or logs
- Injection through tool parameters or fetched documents

Out of scope:

- The availability or content of the Ministry of Justice's Bedesten service itself
- Rate limiting that works as documented (`429` responses)
- Findings that require a stolen bearer token or access to the server's environment

## Handling secrets as a self-hoster

- Generate tokens with `openssl rand -hex 32` and store them only in environment variables or your platform's secret store.
- Prefer `MCP_AUTH_TOKEN_SHA256`, so the server keeps only a digest of your token.
- Replace the digest in `vercel.json` with your own before deploying; it belongs to the maintainer's instance.
- Rotate the token and its digest together if you suspect exposure.
