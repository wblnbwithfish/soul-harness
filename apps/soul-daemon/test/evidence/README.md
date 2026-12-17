# SH-012 E1 — Evidence Base and Independent Rerun

This directory is **test-only**. It is not imported by the daemon, is not part
of the production build, and adds no production seam.

## E1 baseline and prerequisite closure

- **Baseline**: Gitee `main` `690957225bf715a02e016e94376103d87d6f68a9`
  (recorded when E1 started; this is also the `--baseline` value for the pack).
- **SH-008E**: whole-batch acceptance signed by Owner on 2026-12-16
  (PR #4, `docs/reviews/SH-008E-ACCEPTANCE.md`).
- **SH-009**: whole-batch acceptance signed by Owner on 2026-12-16
  (PR #4, `docs/reviews/SH-009-ACCEPTANCE.md`).
- **SH-007B**: Owner selected **A2** — folded into SH-012, no separate
  acceptance node.
- **SH-011**: accepted 2026-12-14; P2 remaining is SH-012 only.
- This E1 batch changes only `apps/soul-daemon/test/**` (and the E1 status note
  in `docs/P2-SH012-INTEGRATION-PLAN.md`). No `src/**`, contracts, runtime,
  persistence, Migration, ADR, or signed record is changed.

E1 is **not** an E2 implementation authorization; it establishes the evidence
harness and records the O-3 test-only fault-fixture findings.

## Evidence pack

Run from the repository root:

```powershell
node apps/soul-daemon/test/evidence/evidence-pack.mjs `
  --out F:\6\sh012-artifacts\sh012-e2-evidence `
  --batch "SH-012 E2" `
  --baseline 199517d48e59f49e46fcfb6bee3ac137512a6d21 `
  --with-e2e
```

`--out` should be **outside the repository** so the evidence directory does not
show up in `git status --porcelain`. The pack records:

- exact `HEAD`, current branch, and porcelain status before/after;
- baseline and baseline match (mismatch exits 2);
- platform, Node, pnpm versions;
- each command, exit code, duration, and full stdout/stderr files (redacted);
- command/output SHA256 hashes;
- an M8 `snapshot.bundle` (`git bundle create ... --all`) with its SHA256 and
  `git bundle verify` output.

Default commands are `pnpm run check`; `--with-e2e` appends
`pnpm --filter @soul-harness/soul-studio run test:e2e`. `--batch` labels the
manifest (default `SH-012 E1`; E2 used `SH-012 E2`). `--command` can replace
the defaults, and `--no-bundle` skips the snapshot.

### Token redaction

The pack never writes a known token value. It:

- replaces values of environment variables whose names contain
  `TOKEN`, `SECRET`, `PASSWORD`, or `CAPABILITY` (length ≥ 8);
- accepts `--secret-file <path>` for a token file (for example a temporary
  daemon `api.token`; the file is read only to collect its exact value);
- redacts `Authorization: Bearer ...`, JSON/form `token`, `access_token`,
  `capability`, `password`, query tokens, and the test-token patterns;
- records only counts of secret values/replacements, never the values.

`--secret-env <NAME>` can add an explicit environment variable name. The
evidence pack itself does not read `GITEE_TOKEN` unless it is in the process
environment or explicitly named.

## Independent rerun

1. Clone Gitee at the exact evidence SHA into a **fresh** directory.
2. Do not copy the implementer's `node_modules`, Turbo cache, temp data
   directory, or evidence directory.
3. Run:
   ```powershell
   pnpm install --frozen-lockfile
   pnpm run build
   pnpm run check
   pnpm --filter @soul-harness/soul-studio run test:e2e
   ```
4. Run the evidence pack against the same SHA and keep its output.
5. Compare `manifest.json` (`head`, baseline, command exit codes, output
   SHA256, snapshot SHA256) with the implementer's manifest.
6. Verify the snapshot:
   ```powershell
   git bundle verify snapshot.bundle
   git clone --mirror snapshot.bundle restored.git
   ```
7. Record disagreements as **not accepted / needs investigation**; do not
   replace a failed result with a local pass.

The local `pnpm run check` result in an implementer report is a **self-report**.
It is not an independent CI result. There is no GitHub Actions in this bridge
period; the Gitee PR review and this rerun are the independent steps.

## M8 snapshot

The pack creates `snapshot.bundle` with:

```text
git bundle create <out>/snapshot.bundle --all
```

and records its byte size, SHA256, and `git bundle verify` exit code in
`manifest.json`. `snapshot.bundle` contains committed Git objects/refs, not
untracked files, ignored data, or token values. On acceptance, keep the bundle
hash with the evidence summary; a reviewer can restore all refs with
`git clone --mirror`.

## O-3 test-only fault-fixture findings

Authorized boundary: only test-side changes; no production `src` changes; no
fixture in the production build.

| Scenario | Pure test-side trigger? | E1 result |
|---|---|---|
| `gap` | Yes, through public notification management and existing retention config | **Implemented** in `test/ws-v2-fault-fixtures.test.ts`: connect v2, disable its subscriber, commit two events, wait for retention prune, enable/resync, commit one more event. With `SOUL_NOTIFICATION_PROJECTION_MAX_REORDER=0` the two skipped notifications are a gap and the real daemon emits `projection_invalidation` with reason `gap`. |
| `C6 invalidation` (`membership_inconsistent` / `stale_boundary`) | No stable public trigger found | **Stopped for Owner decision.** The C6 boundary/epoch is connection-local; public auth/pull/event/management traffic does not expose a way to inject a stale/version-jump membership message. Triggering it would need a production fault seam or internal state manipulation. |
| `1013` | Yes, via authenticated-slot exhaustion | **Implemented** in `test/ws-v2-fault-fixtures.test.ts`: open 32 real v2 connections (pacing for the API token bucket), then a 33rd auth gets close `1013 server_busy`. This exercises the 1013 close-code path without production changes. A raw slow-reader TCP backpressure fixture is not implemented in E1. |
| `notification_unavailable` | No stable public trigger found | **Stopped for Owner decision.** The code emits it when projection/subscriber registration is unavailable or a snapshot read fails; neither can be produced by the public API in a healthy daemon. Triggering it would need a production fault seam or artificial DB corruption. |

No production code was changed to make any scenario triggerable. For the two
untriggerable scenarios, Owner must choose between accepting existing
reducer/controller evidence, authorizing a production fault seam in a later
batch, or recording a non-goal/limitation. E1 does not decide that.

## E1 local verification (self-report)

- `Prettier` pass for the changed test-only files and plan note;
- `pnpm run check` local pass (see the batch PR/report);
- real-daemon fixture file: `pnpm --filter @soul-harness/soul-daemon exec vitest run test/ws-v2-fault-fixtures.test.ts` — 2 passed.
