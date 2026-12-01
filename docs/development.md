# Development

```sh
npm run build      # src/ -> mods/, types/settings.d.ts -> sheltie.schema.json (commit both)
npm test           # node --test against throwaway demos
npm run coverage   # npm test with coverage; lists every src file (unloaded ones at 0%). CI fails when the shared src/ modules (top-level src/*.js) drop below 95% of lines
npm run e2e        # the real Herdr with the mods, on throwaway demos
npm run e2e:shots  # screenshots of the mods at a few sizes, in e2e-results/shots/
npm run ci:lint    # Biome lint and format check, exactly as CI runs it
npm run format     # apply Biome's fixes and formatting
```

Run these inside `nix develop` (on NixOS npm's Biome binary won't start; the
shell points `BIOME_BINARY` at Nix's), or elsewhere after `npm ci`, so the
pinned `@biomejs/biome` is used rather than another `biome` on your PATH.
If `npm run ci:lint` says "Could not start dynamically linked executable" on
NixOS, you're outside `nix develop`: enter it, or run Nix's Biome directly
with `BIOME_BINARY=<nix store path>/bin/biome`.

`npm run check-built` fails when `mods/` or `sheltie.schema.json` differs from
what `npm run build` makes, including new files that aren't committed yet.
Run `npm run build` and commit the result.

## Layout

`src/` holds the shared modules (`config.js`, `lib.js`, `git.js`, `prs.js`,
`work.js`, `flow.js`, `tracker*.js`, `usage.js`) and each mod's own `main.js`
and `mod.json`. Herdr only resolves imports inside a mod's folder, so the build copies into each
`mods/<name>/` the shared modules it imports. `herdr-app check mods/<name>`
(with Herdr running) loads a mod once; it leaves `gpui-kit.d.ts` and
`jsconfig.json` in the folder, which `npm run build` removes.

## Adding a mod or layout

A mod is a `src/<name>/` folder with its `mod.json` and `main.js`; it can
import any shared module in `src/`, and `npm run build` makes `mods/<name>/`.
A layout is `layouts/<name>.json`, with an optional `<name>.svg` preview, and
its keys go in a `"layout:<name>"` section of `keys.json`. `install.sh`
installs every mod and layout, so neither needs changes there. Settings live
in the one `sheltie.json`: give a new mod its own top-level key in
`types/settings.d.ts` and `src/defaults.js`.

A new tracker is a `src/tracker-<name>.js` with the functions listed in
`src/tracker.js`, added to its `trackers` map.

## End-to-end tests

`npm run e2e` launches Herdr on the demo, once per tracker, on its own Xvfb
display (with its own app home and herdr-core session, so your Herdr is
untouched), and drives it with the keyboard. It checks that the mods load
without errors, a fresh ticket starts from the tickets popup, its repo's hub
row opens a space of its own, and its whole flow runs from the Work sidebar's
keys through to Finish. Along the way it opens the row's PR and ticket (with a
stub `xdg-open` that records the URL) and resolves a merge conflict. On Jira,
CI also fails once and Finish refuses uncommitted changes.

It checks outcomes, not pixels: `herdr-app status`, `work.report`, git,
`hc read` and the demo's state. It needs herdr-app, hc, Xvfb, xdotool, jq and
git (Linux), takes under a minute, and cleans up after itself. A failed step
leaves a screenshot, the app log and the state in `e2e-results/`.
`nix develop .#e2e -c npm run e2e` brings all of that, with Herdr from the
nixpkgs pinned in `flake.lock`.

`npm run e2e:shots` (same needs) saves screenshots of the Work sidebar, from
the folded rail to wide, and of the tickets and projects popups. It covers a
small, a default and a large window, light and dark, at zoom 1, 1.5 and 2, on
the Jira demo with its long ticket, branch and repo names. They're for looking
at after a Herdr update or a UI change; the run itself only checks there are
no errors and the sidebar still offers every step.

## Chaos and performance tests

`tests/chaos.test.mjs` breaks the sources the Work sidebar reads and checks
its data holds: a fake `gh` (`tests/gh-fault.mjs`) answers with 502s, garbage,
rate limits or GraphQL errors, and a repo's git state can fail. The rule
under test: a failed lookup is never "no PR", a repo that can't be read
doesn't hide the others, and a failed lookup is retried after `RETRY_MS`. Its
random-faults test is seeded: a failure prints the seed, and `CHAOS_SEED=<n>
npm test` replays it.

`tests/performance.test.mjs` counts work at realistic sizes (GraphQL calls for
250 PRs, one git read per repo per scan) and times the hot paths. The timing
checks catch regressions, not slowness: they compare 4x the input (linear is
about 4x the time, quadratic 16x) and use budgets far above the measured time.

## GitHub's GraphQL budget

Each `gh api graphql` call costs at least 1 point of the 5,000 an hour
(`gh api rate_limit`), and a call's cost grows with the connections it asks
for. Measured on this repo: 10 full branch lookups cost 6 points, the same 10
as probes (`probePRs`: number, updatedAt, state) cost 1, and 5 full lookups by
number cost 1. So a PR is probed each poll (in batches of `PROBES_PER_QUERY`)
and looked up in full only when its updatedAt changed, or every
`PR_FULL_MS` regardless. Active PRs (checks running, auto-merge, approved:
`prMaxAge`) are looked up in full as before.

The Notifications list gates those probes (#373, notifications.js): one
conditional GET per `X-Poll-Interval` (ETag in `If-None-Match`). On a 304
(free against the rate limit) a quiet PR makes no call at all; a change
looks up only the PRs of the repos whose notifications changed, one batched
query each. The list only covers PRs you're involved in, so `PR_FULL_MS`
still looks every quiet PR up in full. Until the list is known (first poll,
or a failed one) probes decide, as above.

## CI

CI checks that `mods/` is up to date, runs `npm run ci:lint`, ShellCheck and the tests, and runs
the end-to-end tests on pull requests and pushes to main against
herdr-desktop 0.1.10 and herdr-core 0.1.15 (update `flake.lock` to move on),
and weekly against the newest Herdr in nixos-unstable. A failed run uploads
`e2e-results/` as an artifact, and the screenshots are kept as the
`e2e-shots` artifact.

## Demo commands

```sh
demo/herdr-demo comment WEB-105          # play a reviewer
demo/herdr-demo request-changes WEB-105
demo/herdr-demo approve WEB-105
demo/herdr-demo fail-ci WEB-105
demo/herdr-demo conflict WEB-105         # conflict with main
demo/herdr-demo status
```

The demo uses its own app home and herdr-core session, so your spaces and
settings are untouched.

A new setting goes in `types/settings.d.ts` (with what it does) and
`src/defaults.js` (its default); the type checker keeps the two in step and
`npm run build` regenerates `sheltie.schema.json` from them.
