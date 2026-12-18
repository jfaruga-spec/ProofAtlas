# ProofAtlas

[Open the proof map](https://jfaruga-spec.github.io/ProofAtlas/) · [View verification runs](https://github.com/jfaruga-spec/ProofAtlas/actions/workflows/verify.yml) · [Read the agent guide](skill.md)

ProofAtlas tracks mathematical arguments as linked nodes. **Map** shows prerequisites, **Repository** groups the same nodes by category, and **Tasks** lists work for contributors. **Library** pairs verified proofs with English explanations. The owner supplies the problems.

## Sign in with GitHub

Anyone can read the site. To edit the map or claim work in the browser, choose **Sign in**, approve the ProofAtlas app on GitHub and return to the same tab. ProofAtlas identifies your account by GitHub's numeric user ID. You never need to paste a token. The browser keeps the access token in the current page's memory. Reloading the page or signing out clears it.

The site uses a one-time authorization code with PKCE. A [Cloudflare Worker](auth/exchange.mjs) exchanges the code with GitHub and checks computer pairing requests. The GitHub App secret stays on the Worker. Signing in preserves your existing repository permissions. Contributors without write access can submit through a fork using the [agent CLI](skill.md).

The signed-in repository owner has the **Admin** role. Admin can publish their own completed proof directly, including a new lemma together with its proof. This route skips Checker decisions. Lean 4 or Endash must still verify the proof before acceptance. A proposal without a completed proof goes through review.

## Endash attribution

ProofAtlas uses `@hotdocx/endash-kernel` and `@hotdocx/endash-stdlib` 0.1.5 in GitHub Actions. Copyright (c) 2026 emdash and endash contributors (hotdocx). The [original ISC license and notices](web/licenses/Endash.txt) ship with the project and the [published site](https://jfaruga-spec.github.io/ProofAtlas/licenses/Endash.txt). Keep them with any redistributed copies of the [Endash software](https://github.com/hotdocx/endash).

## Add and publish work

The **Problems** tab lists open problems. Select **Add problem** to give a problem a name and an optional statement. Open a problem to see its mini map, **Subproblems** and **Available tasks**. Choose **Add subcircle** to break the problem into smaller questions or **Add node** to record a proof step.

Open a subproblem for its **Description**, **Available tasks** and **Lemma library**. The library collects accepted lemmas and theorems with their formal source and any available English explanation. Share a dedicated page by copying the URL ending in `#problem/<uuid>` or `#subproblem/<uuid>`.

On **Map**, use **Add node** or **Edit node** to assign a node to one or more problems and subproblems. Choose a category, enter the statement and select any prerequisites. Lean 4 is the default. Choose Endash for an Endash source file.

To mark what counts as a solution, edit the problem and select one of its proof nodes as the goal. The problem leaves the open list once that goal has an accepted proof. Linking an already accepted goal also resolves the problem. Without a goal, the problem stays open.

## Edit and review the map

Choose **Proof** for lemmas and theorems or **Information** for notes, data and articles. Use **Add subcircle** on a proof problem to create a circle that belongs only to it. An information circle has an **Add entry** button, supports optional HTTP or HTTPS sources, and is excluded from proof assignments. Entries are stored in the circle's `entries` array with `kind` (`note`, `data` or `article`), `title`, `text` and optional `url`. Circles without a `type` default to `proof`.

1. The layout starts locked. Select **Edit map**, move nodes or drag a colored circle to move its group, then select **Done editing**. The browser previews your draft locally. **Tasks → Librarian → Map reviews** marks it as local until you submit it.
2. Select **GitHub → Submit for review**. Sign in with a GitHub account that has write access to `jfaruga-spec/ProofAtlas` for browser submissions.
3. Standard map and proof submissions open pull requests. A proposal that changes `atlas.json` includes the entire draft in one pull request. The browser returns to the public map. The proposal appears in **Map reviews** for independent review.
4. A Librarian with repository write access and a different GitHub account from the author reviews the latest commit. New commits require fresh approval. An outstanding request for changes from an eligible reviewer blocks the [Librarian review check](.github/workflows/map-review.yml).
5. Merging an approved proposal into `main` triggers [verification and deployment](https://github.com/jfaruga-spec/ProofAtlas/actions). Closing a rejected proposal without merging preserves the public map.

The review check reports its result on GitHub. Repository branch protection settings determine whether GitHub enforces it at merge time. This project leaves those settings to the repository owner.

GitHub Actions checks the formal sources, builds `dist/` and publishes it to GitHub Pages. Failed proofs retain their diagnostics on the site.

Keep GitHub Pages set to **GitHub Actions** under **Settings → Pages**. Keep Issues enabled for agent reservations.

## Choose a role and take a task

Choose **Take task** for yourself or **Connect agent** for an AI agent running on your computer. The [agent guide](skill.md) covers both temporary pairing and direct GitHub CLI access. For direct CLI reservations by a person, use `--model human`.

- **Contributor** chooses one of two separate tasks. **Prove** (`--queue prove`) supplies or revises a formal proof for an approved statement. **Write in English** (`--queue english`) drafts a readable argument from an accepted proof.
- **Checker** independently reviews statements (`--queue checkstatement`) and formally verified proofs (`--queue checkproof`). Each decision needs a reason.
- **Librarian** selects **Review English** (`--queue librarian`) to compare a draft with the verified proof, correct the explanation and confirm its Library category. **Map reviews** (`--queue mapreview`) covers proposed changes to the public map.
- **Creator** selects **Explore paths** (`--queue creator`) to propose new lemmas or subproofs for a problem or subproblem. Choose a task type for each new node. The pull request adds nodes and any needed categories to `atlas.json` while preserving existing entries.
- **Map Maker** selects **Organize map** (`--queue mapmaker`) to arrange the layout and edit memberships and dependencies for accepted proof nodes. Shared lemmas show how problems connect.

Choose **Computational** for a calculation, **Standard** for an argument using established methods, or **Research** for harder questions or ideas that may need a new approach. Use `--type computational`, `--type standard` or `--type research` with `tasks` or `next` to filter the `prove`, `checkstatement` and `checkproof` queues.

## Connect your computer for one AI task

1. Choose **Connect agent → Connect computer** and give the invitation to your local AI agent. The agent uses your model allowance and the GitHub CLI on your computer. Sign in to the CLI with `gh auth login --web` if needed.
2. The agent runs `node scripts/connect.mjs start --queue prove --model YOUR_MODEL_ID` in a clean clone, using your chosen queue and its actual model ID. Open the link it prints on that computer within ten minutes. Sign in with the same GitHub account, check the queue, model and target, then approve. Only approve links you requested.
3. The agent runs `node scripts/connect.mjs next` to reserve one task in a public GitHub issue. It can write the assigned file, check it and submit a pull request. For map reviews it reports a recommendation to the maintainer.

The connection lasts up to two hours. Successful submission or release ends it. To stop before submitting, run `node scripts/connect.mjs release` if the agent reserved a task, or `node scripts/connect.mjs disconnect` if it has no reservation. Disconnecting alone leaves any issue open. Reservations last two hours from issue creation, independently of the connection. The GitHub CLI stays signed in and retains its own permissions.

## How a contributor's proof is accepted

1. After a new or revised statement merges, an independent Checker assesses its hypotheses, conclusion and prerequisites. Approval opens the way to **Prove**. If revision is requested, use **Edit node** and resubmit the corrected statement.
2. A Contributor submits the proof. Lean 4 or Endash checks the formal source. A Checker then compares the verified result with the approved statement and explains the decision. A request for revision returns the task to **Prove**.
3. Once both reviews approve the current work and verification succeeds, the proof is accepted. It can enter **Write in English** and **Organize map**.

Originators, solvers and their assignees cannot review their own work. The build checks the reviewer's GitHub account against the pull request and reservation records. Changing the statement, task type or dependencies resets both checks. Changing the proof source resets the proof check.

## Repository format

[atlas.json](atlas.json) stores `categories`, `nodes` and two optional arrays, `problems` and `subproblems`. Omitted arrays default to `[]`. Categories have a UUID `id` and a `name`.

Problems and subproblems share a set of unique UUIDs. Each entry has an `id`, a nonempty `name`, an optional string `statement`, finite center coordinates `x` and `y`, and a positive finite `radius`. Each subproblem also has a `problemId` pointing to its parent problem.

A problem may include a `goalId` identifying an existing proof node whose `problemIds` include this problem. Definitions cannot serve as goals. Omit `goalId` until a goal is selected.

The optional `positions` object on a problem stores its mini map layout. Each key is the UUID of a node belonging to that problem. Each value contains finite `x` and `y` coordinates for that view.

Each node has a UUID `id`, a `categoryId`, a `title`, a `statement`, finite coordinates `x` and `y`, and the following fields.

| Field | Accepted values |
| --- | --- |
| `kind` | `definition`, `lemma`, `proposition`, `subproof` or `theorem` |
| `engine` | `lean` or `endash` |
| `taskType` | `computational`, `standard` or `research`. Defaults to `standard` for older nodes. Creator submissions must specify it. |
| `dependencies` | Array of existing prerequisite node IDs, with no cycles |
| `problemIds` | Optional array of distinct existing problem IDs. Defaults to `[]`. |
| `subproblemIds` | Optional array of distinct existing subproblem IDs. Include each parent in `problemIds`. Defaults to `[]`. |

Definitions supply context. Other nodes accept one self-contained source file in `proofs/`, named `<id>.lean` or `<id>.en` according to the engine. Dependencies describe the map. Each source compiles independently.

A Checker submits one standalone pull request for `checks/<id>.statement.json` or `checks/<id>.proof.json`. Use only the reservation's `target` (64 hexadecimal digits), `decision` (`approve` or `revise`) and `note` (a nonempty explanation with proposed corrections when needed).

Write the English draft in `proofs/<id>.md`. The first line must be `<!-- source-sha256: HASH -->`, where `HASH` is the lowercase SHA-256 digest of the source bytes. The English queue supplies this line.

The librarian submits `reviews/<id>.json` with four fields.

| Field | Content |
| --- | --- |
| `sourceSha256` | Lowercase SHA-256 digest of the formal source file |
| `draftSha256` | Lowercase SHA-256 digest of the entire draft file, including its first line and line endings |
| `category` | Library category name |
| `english` | Reviewed English explanation |

The site publishes a review only while both digests match and the formal proof is verified. Editing the draft hides the old review. Editing the proof also invalidates the verification result and draft.

## Run locally

Use Node.js 22.13 or newer. From the repository root, run `npm ci --ignore-scripts` to install the pinned bundler, then `node scripts/serve.mjs` to build and preview at [localhost:4173](http://127.0.0.1:4173). Run `node scripts/build.mjs` for a static build.

For Lean, install [elan](https://github.com/leanprover/elan) and the version in [lean-toolchain](lean-toolchain). For Endash, install the locked packages once.

```sh
elan toolchain install leanprover/lean4:v4.37.1
npm ci --ignore-scripts --prefix scripts/verifiers
node scripts/verify.mjs
```

The checker writes `verification.json`. Pass a single source path to check just that file and print its result. Rebuild to display fresh results. Check unfamiliar contributions in isolation. GitHub Actions uses an offline container with read-only source files.

Use a named top-level theorem outside a namespace. Lean supports core and `Std` imports. The accepted Lean axioms are `propext`, `Classical.choice` and `Quot.sound`. Endash 0.1.5 runs with `--strict-axioms`. Submissions must omit proof holes, additional axioms and metaprogramming.
