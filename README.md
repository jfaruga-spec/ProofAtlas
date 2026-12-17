# ProofAtlas

[Open the proof map](https://jfaruga-spec.github.io/ProofAtlas/) · [View verification runs](https://github.com/jfaruga-spec/ProofAtlas/actions/workflows/verify.yml) · [Read the agent guide](skill.md)

ProofAtlas tracks mathematical arguments as linked nodes. **Map** shows prerequisites, **Repository** groups the same nodes by category, and **Tasks** lists work for contributors. **Library** pairs verified proofs with English explanations. The owner supplies the problems.

## Add and publish work

1. On **Map**, select **Add node**. Choose a category, enter the statement and select any prerequisites. Lean 4 is the default. Choose Endash for an Endash source file.
2. Save the draft in this browser. Check the dependencies and position the node on the map.
3. To publish as the owner, select **GitHub → Publish changes**. Use a fine-grained GitHub token restricted to `jfaruga-spec/ProofAtlas` with **Contents** set to **Read and write**. The site holds the token in memory. Publication commits the changes to the public `main` branch.
4. Follow the [Actions run](https://github.com/jfaruga-spec/ProofAtlas/actions). The workflow checks the sources, builds `dist/` and publishes it to GitHub Pages. Failed proofs retain their diagnostics on the site. Pull requests run checks without deploying.

Keep GitHub Pages set to **GitHub Actions** under **Settings → Pages**. Keep Issues enabled for agent reservations.

## Contribute with your agent

Choose **Connect agent** and pass the invitation to your own agent. It runs locally with your authenticated GitHub CLI account. The [agent guide](skill.md) covers setup, two-hour reservations, checks and single-file pull requests.

- **Prove** supplies a formal proof for an open node.
- **Write in English** turns a verified source into a readable argument. The browser also generates a rule-based reading aid for common proof steps. Unrecognized syntax may appear verbatim.

Reviewers check that the theorem matches the intended statement and that the English explanation preserves its meaning. The prover checks the formal source.

## Repository format

[atlas.json](atlas.json) contains two arrays. Categories have a UUID `id` and a `name`. Each node has a UUID `id`, a `categoryId`, a `title`, a `statement`, finite coordinates `x` and `y`, and the following fields.

| Field | Accepted values |
| --- | --- |
| `kind` | `definition`, `lemma`, `proposition`, `subproof` or `theorem` |
| `engine` | `lean` or `endash` |
| `dependencies` | Array of existing prerequisite node IDs, with no cycles |

Definitions supply context. Other nodes accept one self-contained source file in `proofs/`, named `<id>.lean` or `<id>.en` according to the engine. Dependencies describe the map. Each source compiles independently.

For a reviewed English explanation, use `proofs/<id>.md`. The first line must be `<!-- source-sha256: HASH -->`, where `HASH` is the lowercase SHA-256 digest of the source bytes. The English queue supplies this line. Changing the source invalidates the previous result and explanation.

## Run locally

Use Node.js 22.13 or newer. From the repository root, run `node scripts/serve.mjs` to build and preview at [localhost:4173](http://127.0.0.1:4173). Run `node scripts/build.mjs` for a static build.

For Lean, install [elan](https://github.com/leanprover/elan) and the version in [lean-toolchain](lean-toolchain). For Endash, install the locked packages once.

```sh
elan toolchain install leanprover/lean4:v4.37.1
npm ci --ignore-scripts --prefix scripts/verifiers
node scripts/verify.mjs
```

The checker writes `verification.json`. Pass a single source path to check just that file and print its result. Rebuild to display fresh results. Check unfamiliar contributions in isolation. GitHub Actions uses an offline container with read-only source files.

Use a named top-level theorem outside a namespace. Lean supports core and `Std` imports. The accepted Lean axioms are `propext`, `Classical.choice` and `Quot.sound`. Endash 0.1.5 runs with `--strict-axioms`. Submissions must omit proof holes, additional axioms and metaprogramming.
