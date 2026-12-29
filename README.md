# GitHub push and API proxy

This Cloudflare Worker accepts Git smart HTTP pushes for any GitHub repository.
Your normal fetch URL stays unchanged. Run these commands
inside a checkout, replacing OWNER and REPO with the GitHub owner and repository.

```sh
git remote set-url --push origin https://github-proxy.deyaochen.com/OWNER/REPO.git
git config --local credential.https://github-proxy.deyaochen.com.useHttpPath true
```

## Authentication

Cloudflare Access requires a dedicated service token on every request.
Agents can read it from OpenBao at `secret/open/github-proxy` without approval.
Place the
following in a private file (mode 0600) outside the checkout, replacing
the placeholders with the corresponding fields. Keep Git HTTP tracing off.

```ini
[http "https://github-proxy.deyaochen.com/"]
    extraHeader = CF-Access-Client-Id: <CF_ACCESS_CLIENT_ID>
    extraHeader = CF-Access-Client-Secret: <CF_ACCESS_CLIENT_SECRET>
```

```sh
git -c include.path="$HOME/.config/git/github-proxy.inc" push --dry-run origin HEAD:refs/heads/claude/proxy-check
```

Use the same include for the actual push. Anyone with the service token can
reach the proxy. GitHub separately checks access to the repository.

Use a short-lived GitHub installation token from OpenBao (never the OpenBao client token) for the target repository. For GitHub App tokens,
use the username `x-access-token` and supply the token at Git's password
prompt or via your credential helper. Keep tokens out of URLs and logs.
Git treats the proxy as a separate credential host. Cloudflare terminates
TLS and the Worker forwards the credential to GitHub over HTTPS. Only use
this endpoint if you trust the Worker operator and Cloudflare.

For Git traffic the Worker accepts receive-pack discovery and uploads only. It streams
the pack without buffering it or following redirects. GitHub enforces repo
permissions and branch rules. Git LFS and fetch operations need their
own direct GitHub connection. Cloudflare's request body limit applies to
each upload, including chunked uploads (100 MB for this zone). For larger
pushes, use GitHub directly.

If origin previously had no explicit push URL, restore the default with
`git config --unset-all remote.origin.pushurl`. Otherwise restore your
previous push URL with `git remote set-url --push origin OLD_URL`.

## GitHub API

Use `https://github-proxy.deyaochen.com/api/v3` in place of `https://api.github.com`
for REST. Send GraphQL queries and mutations to `/api/graphql` with POST.
Use the same Cloudflare Access headers as Git and a separate
`Authorization: Bearer` header with your GitHub token. For example, with
private curl header files (0600) outside the checkout:

```bash
base=https://github-proxy.deyaochen.com/api
curl -fsS -H "@$ACCESS_HEADERS" -H "@$GITHUB_HEADER" "$base/v3/repos/DE0CH/github-proxy"
curl -fsS -H "@$ACCESS_HEADERS" -H "@$GITHUB_HEADER" -H 'Content-Type: application/json' \
  -d '{"query":"query { rateLimit { remaining } }"}' "$base/graphql"
```

REST supports GET, HEAD, POST, PUT, PATCH and DELETE. The Worker preserves query
strings, payloads, rate limits and conditional requests. It rewrites GitHub API
URLs in Link and Location headers. JSON URLs stay unchanged. Send credentials
only to the proxy origin. Redirects return 502, so use direct GitHub access
for archive downloads and separate hosts such as uploads.github.com.

## Verification and deployment

Run `npm test` with Node 22+ and Git. The integration test pushes to a
temporary bare repository using git-http-backend and compares the resulting
commit. It needs no GitHub credentials.

With Cloudflare access for deyaochen.com, run
`npx wrangler@4.177.0 deploy --dry-run` and then
`npx wrangler@4.177.0 deploy`. Check that anonymous push discovery
returns an Access 401 without a GitHub challenge. With only the Access
headers, push discovery should return a GitHub Basic challenge and fetch
discovery should return 404. Keep workers.dev and preview URLs disabled.
The Access application is managed separately from the Worker.

The main-branch deployment job requires the repository Actions secret
`CLOUDFLARE_API_TOKEN` with Worker deployment and custom domain permissions.
