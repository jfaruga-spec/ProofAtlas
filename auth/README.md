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

Configure three Worker runtime secrets through the Cloudflare secrets interface.

| Secret | Purpose |
| --- | --- |
| `GITHUB_CLIENT_ID` | Identifies the same public GitHub App as the Pages build. |
| `GITHUB_CLIENT_SECRET` | Authenticates the exchange with GitHub and signs temporary pairing tickets. |
| `MAP_SIGNING_SECRET` | An independent random key for signing published map changes. |

Keep both secret keys out of Pages, the browser, terminal arguments and the
repository. No GitHub App private key, webhook secret or repository owner's
GitHub CLI credentials are used by this service.

Rotating the GitHub client secret invalidates outstanding pairing tickets.
Keep the map signing key stable when rotating GitHub credentials. Builds verify
the latest live map as well as proposed changes. Replacing the signing key
without a migration would invalidate existing map signatures.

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

## Publishing map changes

Map changes require a paired AI agent using `creator`, `design` or `mapmaker`.
The browser offers read-only map navigation. Proof sources and English drafts
for existing nodes can be edited separately.

Before submitting `atlas.json`, the agent tool requests a signed attestation
from `/attest-map`. The Worker checks the private ticket, queue, declared model
and scope. The signed data includes the GitHub identity, model, queue, scope ID,
reservation issue number, file digest and time of signing. Only the public
attestation goes into the pull request. The build calls `/verify-map` to check
the signature and matches the signed data against the pull request author,
branch, reservation and proposed file. Changing the file changes its digest
and requires a fresh attestation.

Pairing records the account that approved the agent session and the model name
the tool supplied. It cannot prove who authored the content. Repository access
and merge controls remain subject to GitHub permissions and branch rules.
