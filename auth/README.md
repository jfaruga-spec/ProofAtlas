# GitHub sign-in for ProofAtlas

The public site reads two GitHub Actions **variables** during the Pages build.
`PROOFATLAS_CLIENT_ID` is the public client ID of the [GitHub App](https://github.com/apps/proofatlas-by-jfaruga-spec).
`PROOFATLAS_EXCHANGE` is the HTTPS URL of the Worker ending in `/exchange`.
A change to either variable takes effect after a new Pages build.

The app has a callback at `https://jfaruga-spec.github.io/ProofAtlas/` (including the trailing slash).
Install it on ProofAtlas only. Repository contents and pull requests need write access
for contributors who already have permission to publish from the browser.
Webhook delivery is disabled. User tokens inherit the intersection of the user's
and the app's permissions. Participants without write permission use GitHub CLI
to contribute through a fork.

## Worker deployment

From the repository root with an authenticated Wrangler CLI, run

```sh
wrangler deploy auth/exchange.mjs --name proofatlas-login-341563910 --compatibility-date 2026-01-01 --no-bundle --keep-vars
```

The two runtime secrets in the Worker are `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET`.
Use the Cloudflare secrets interface when rotating them. Keep the GitHub client secret
out of the Pages build, browser, terminal arguments and repository. No GitHub App
private key, webhook secret or repository owner's GitHub CLI credentials are used
by this service. Rotate the secret to invalidate outstanding pairing tickets.

## Data flow

The browser stores a one-use random state and PKCE verifier in session storage for
the GitHub redirect. The callback rejects requests older than ten minutes, removes
the query string and sends the code and verifier to the Worker. Only the access
token and its lifetime are returned. The browser keeps the token in memory and
clears it on sign-out, expiration or reload. Users can revoke access under
[GitHub application settings](https://github.com/settings/apps/authorizations).

The pairing page requires explicit approval. The Worker rechecks the user's
numeric GitHub ID and login before signing the agent's nonce, port, account,
queue, model, optional task selectors and expiry. The browser delivers only a
signed ticket to the local listener. The CLI validates the ticket through
`/verify-pair` and compares the entire request before opening a local session.

Pairing limits the ProofAtlas helper to one task and at most two hours.
It does not restrict software with independent terminal access, change GitHub
permissions or sign anyone out of GitHub CLI. Only use coding agents you trust.
Never publish private pairing links or tickets.
