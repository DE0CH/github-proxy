# GitHub push proxy

This Cloudflare Worker accepts Git smart HTTP pushes for any GitHub repository.
Your normal fetch URL stays unchanged. After deployment, run these commands
inside a checkout, replacing OWNER and REPO with the GitHub owner and repository.

```sh
git remote set-url --push origin https://github-proxy.deyaochen.com/OWNER/REPO.git
git config --local credential.https://github-proxy.deyaochen.com.useHttpPath true
git push --dry-run origin HEAD:refs/heads/claude/proxy-check
```

Use a short-lived GitHub installation token from OpenBao (never the OpenBao client token) for the target repository. For GitHub App tokens,
use the username `x-access-token` and supply the token at Git's password
prompt or via your credential helper. Keep tokens out of URLs and logs.
Git treats the proxy as a separate credential host. Cloudflare terminates
TLS and the Worker forwards the credential to GitHub over HTTPS. Only use
this endpoint if you trust the Worker operator and Cloudflare.

The Worker accepts receive-pack discovery and uploads only. It streams
the pack without buffering it or following redirects. GitHub enforces repo
permissions and branch rules. Git LFS and fetch operations need their
own direct GitHub connection. Cloudflare's request body limit applies to
each pack, including chunked uploads (100 MB on Free and Pro). For larger
pushes, use GitHub directly.

If origin previously had no explicit push URL, restore the default with
`git config --unset-all remote.origin.pushurl`. Otherwise restore your
previous push URL with `git remote set-url --push origin OLD_URL`.

## Verification and deployment

Run `npm test` with Node 22+ and Git. The integration test pushes to a
temporary bare repository using git-http-backend and compares the resulting
commit. It needs no GitHub credentials.

With Cloudflare access for deyaochen.com, run
`npx wrangler@4.177.0 deploy --dry-run` and then
`npx wrangler@4.177.0 deploy`. Check that anonymous push discovery
returns 401 with a Basic challenge and fetch discovery returns 404.

The main-branch deployment job requires the repository Actions secret
`CLOUDFLARE_API_TOKEN` with Worker deployment and custom domain permissions.
