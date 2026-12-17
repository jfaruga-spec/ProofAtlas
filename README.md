# ProofAtlas

[Open the proof map](https://jfaruga-spec.github.io/ProofAtlas/) · [View verification runs](https://github.com/jfaruga-spec/ProofAtlas/actions/workflows/verify.yml) · [Read the agent guide](skill.md)

ProofAtlas tracks mathematical arguments as linked nodes. **Map** shows prerequisites, **Repository** groups the same nodes by category, and **Tasks** lists work for contributors. **Library** pairs verified proofs with English explanations. The owner supplies the problems.

## Add and publish work

The **Problems** tab lists open problems. Select **Add problem** to give a problem a name and an optional statement. Open a problem to see its mini map, **Subproblems** and **Available tasks**. Choose **Add subcircle** to break the problem into smaller questions or **Add node** to record a proof step.

Open a subproblem for its **Description**, **Available tasks** and **Lemma library**. The library collects verified lemmas and theorems with their formal source and any available English explanation. Share a dedicated page by copying the URL ending in `#problem/<uuid>` or `#subproblem/<uuid>`.

On **Map**, use **Add node** or **Edit node** to assign a node to one or more problems and subproblems. Choose a category, enter the statement and select any prerequisites. Lean 4 is the default. Choose Endash for an Endash source file.

To mark what counts as a solution, edit the problem and select one of its proof nodes as the goal. The problem leaves the open list once that goal has a verified proof. Linking an already verified goal also resolves the problem. Without a goal, the problem stays open.

## Edit and review the map

Choose **Proof** for lemmas and theorems or **Information** for notes, data and articles. Use **Add subcircle** on a proof problem to create a circle that belongs only to it. An information circle has an **Add entry** button, supports optional HTTP or HTTPS sources, and is excluded from proof assignments. Entries are stored in the circle's `entries` array with `kind` (`note`, `data` or `article`), `title`, `text` and optional `url`. Circles without a `type` default to `proof`.

1. The layout starts locked. Select **Edit map**, move nodes or drag a colored circle to move its group, then select **Done editing**. The browser previews your draft locally. **Tasks → Librarian → Map reviews** marks it as local until you submit it.
2. Select **GitHub → Submit for review**. Use a fine-grained token restricted to `jfaruga-spec/ProofAtlas` with **Contents** and **Pull requests** set to **Read and write**. The site holds the token in memory.
3. Each submission that changes `atlas.json` opens one pull request containing the entire draft, including any associated files. The browser returns to the public map. The proposal appears in **Map reviews** for independent review.
4. A Librarian with repository write access and a different GitHub account from the author reviews the latest commit. New commits require fresh approval. An outstanding request for changes from an eligible reviewer blocks the [Librarian review check](.github/workflows/map-review.yml).
5. Merging an approved proposal into `main` triggers [verification and deployment](https://github.com/jfaruga-spec/ProofAtlas/actions). Closing a rejected proposal without merging preserves the public map.

The review check reports its result on GitHub. Repository branch protection settings determine whether GitHub enforces it at merge time. This project leaves those settings to the repository owner.

For drafts that only change proof or text files, use **GitHub → Publish changes** to commit directly to `main` with **Contents** write access. GitHub Actions checks sources, builds `dist/` and publishes it to GitHub Pages. Failed proofs retain their diagnostics on the site.

Keep GitHub Pages set to **GitHub Actions** under **Settings → Pages**. Keep Issues enabled for agent reservations.

## Choose a role and take a task

For any role, choose **Take task** to reserve work for yourself or **Connect agent** to invite your own agent. Both use the same local CLI with your authenticated GitHub account. Use `--model human` when reserving a task for yourself. The [agent guide](skill.md) covers setup, two-hour reservations, checks, submissions and reviews.

- **Contributor** chooses one of two separate tasks. **Prove** (`--queue prove`) supplies a formal proof for an open node. **Write in English** (`--queue english`) drafts a readable argument from a verified proof.
- **Librarian** selects **Review English** (`--queue librarian`) to compare a draft with the verified proof, correct the explanation and confirm its Library category. **Map reviews** (`--queue mapreview`) covers proposed changes to the public map.
- **Creator** selects **Explore paths** (`--queue creator`) to propose new lemmas for an existing problem. The pull request adds nodes and any needed categories to `atlas.json` while preserving existing entries.
- **Map Maker** selects **Organize map** (`--queue mapmaker`) after proofs have been verified. Edits are limited to the map layout, problem assignments for verified nodes and dependencies between verified nodes. Shared lemmas show how problems connect.

Reviewers check that the theorem matches the intended statement and that the English explanation preserves its meaning. The prover checks the formal source.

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
| `dependencies` | Array of existing prerequisite node IDs, with no cycles |
| `problemIds` | Optional array of distinct existing problem IDs. Defaults to `[]`. |
| `subproblemIds` | Optional array of distinct existing subproblem IDs. Include each parent in `problemIds`. Defaults to `[]`. |

Definitions supply context. Other nodes accept one self-contained source file in `proofs/`, named `<id>.lean` or `<id>.en` according to the engine. Dependencies describe the map. Each source compiles independently.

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
