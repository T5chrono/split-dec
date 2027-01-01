# Supply-chain posture

What protects the code this app installs and deploys, what is deliberately
*not* protected, and where the controls live that no file in this repo can
show you. Written after an OWASP A03 (Software Supply Chain Failures) review in
September 2026, and extended after an A04 (Cryptographic Failures) review the
same month — which is where the secrets register and the data classification
below came from.

The point of the second half is that an accepted risk and an oversight look
identical from outside. Everything below the line was considered and declined,
with a reason and a trigger for revisiting it.

The register is not exhaustive, and the omission is deliberate. Where writing
the gap down would itself be the thing an attacker needs — a control that is
off, next to the reason it stays off — the entry is kept in the maintainer's
private security record instead of here. Everything a reader of this repo can
already derive from the code stays in this file.

## Controls in this repository

| Control | Where |
| --- | --- |
| Full transitive pins, both ecosystems | `package-lock.json` (v3, `sha512-` integrity on every entry, every resolve on registry.npmjs.org), `requirements.txt` / `requirements-dev.txt` (`uv pip compile`, `==` on everything) |
| Artifact hashes, both ecosystems | `package-lock.json` (`sha512-` on every entry); `requirements.txt` / `requirements-dev.txt` (`--generate-hashes`, SHA-256 per artifact, added 2026-09-15). A pin names a version; a hash names the file, so a substituted mirror is refused rather than installed. Both installers check a hash they find without being asked — pip and uv alike — so no flag is set anywhere. `UV_REQUIRE_HASHES` was tried and reverted: as an env var it also governs Vercel's own hashless `vercel-runtime` install and fails the build. The half it would have added — refusing a requirement with no hash at all — is covered by `tests/test_requirements_locks.py`, inside the required `backend` check, because losing the hashes does not fail an install, it silently stops checking |
| Reproducible production install | `vercel.json` → `npm ci --ignore-scripts`, asserted by `tests/test_vercel_config.py` |
| No package install scripts run anywhere | `--ignore-scripts` in `vercel.json` and in the `frontend`/`audit` CI jobs; `.npmrc` → `ignore-scripts=true` covers a maintainer's own `npm install`, which the flags did not, on the machine holding the deploy credentials. `npm run build`/`test` are unaffected. Only one package in the tree declares one: `fsevents` (dev, darwin-only). `@sentry/cli` was the other until `@sentry/vite-plugin` 11 replaced it with `sentry`, which has no install step (2026-11-03) |
| Advisory scanning | `ci.yml` → `audit` job: `npm audit --audit-level=high`, and `pypa/gh-action-pip-audit` over both Python locks |
| Production build path covered | `ci.yml` → `frontend` job builds a second time with a dummy `SENTRY_AUTH_TOKEN` and fails if any `.map` survives into `dist/` — both the upload failure and a surviving map are silent by design |
| Lock freshness | `ci.yml` → `locks` job: constrained recompile of each `.in`, diffed against its `.txt` |
| Actions pinned to commit SHAs | all three workflows; the `github-actions` Dependabot group bumps them |
| Least-privilege workflow tokens | `permissions:` declared in every workflow; `persist-credentials: false` on every checkout |
| Agent workflows gated | `claude.yml` runs only for the repository owner and only with an explicit `--allowed-tools` list; `claude-code-review.yml` likewise, and cannot report green having said nothing |
| Branch protection | ruleset `SplitDecMaster`: PR required, `backend` / `frontend` / `claude-review` must pass, force-push and deletion blocked, **no bypass actors** |
| Runtime pinning | Node 24 (`package.json` engines), Python 3.12 (`.python-version`, matched in CI and on Vercel) |
| Least-privilege database role | `splitdec_app`, not the project owner — see CLAUDE.md and `tests/test_grants_pg.py` |
| Verified TLS to the database | `api/_src/db.py` + `supabase_ca.py`; asyncpg's default accepts any certificate and falls back to plaintext. `tests/test_db_tls.py` |
| No client-side storage of API responses | `Cache-Control: no-store` middleware in `api/_src/main.py`, plus Workbox kept out of `/api/`. `tests/test_cache_headers.py` |

## Controls that live in a dashboard

Not in version control, not visible to CI, and therefore the ones that rot
quietly. Check these at each release.

| Setting | Expected | Where |
| --- | --- | --- |
| Dependency graph, Dependabot alerts, Dependabot security updates | all enabled | GitHub → Settings → Code security |
| Secret scanning + push protection | enabled (free on public repos) | GitHub → Settings → Code security |
| Code scanning (CodeQL default setup, `default` query suite) | enabled 2026-12-03; not a required check | GitHub → Settings → Code security |
| Workflow permissions | *Read repository contents*, and "allow Actions to create and approve pull requests" **off** | GitHub → Settings → Actions → General |
| Private vulnerability reporting | enabled — `SECURITY.md` points at it | GitHub → Settings → Code security |
| Firewall rule "CSP report flood limit" | `path equals /api/csp-report`, 100 req/60s per IP, deny 5m | Vercel project — inspect with `vercel firewall rules list` |
| Firewall rule "Unsubscribe flood limit" | `path equals /api/unsubscribe`, 30 req/60s per IP, deny 5m. Added 2026-09-25; before that the route had only its in-process bucket, a per-instance floor. 30 matches that bucket on purpose — one-click POSTs come from the mail provider's servers, so recipients share IPs | Vercel project — inspect with `vercel firewall rules list` |
| Deploy hooks on the Vercel project | **none** — each one is an unauthenticated URL that builds and deploys production for whoever holds it, with no commit behind it. Confirmed 2026-09-15 (`vercel deploy-hooks ls`) | Vercel project → Settings → Git |
| Vercel access tokens | **none** — a token is a `vercel --prod` outside git entirely. The CLI login is a session credential and does not appear in this list, which is the better arrangement. Confirmed 2026-09-15 (`vercel api /v5/user/tokens`) | Vercel → Account Settings → Tokens |
| Vercel team members | **one**, `t5chrono`, OWNER. Confirmed 2026-09-15 (`vercel api /v2/teams/<id>/members`) | Vercel → Team Settings → Members |
| Deployment protection | SSO on, `all_except_custom_domains` — previews need a login, production does not. Confirmed 2026-09-15 | Vercel project → Settings → Deployment Protection |
| Inbound mail aliases | `privacy@` and `support@` both forwarding, each as an **explicit alias** — a catch-all alone was observed not to deliver | ImprovMX (the domain's MX records point there) |
| `SENTRY_AUTH_TOKEN` | project-scoped, production only | Vercel env vars |
| Auth email templates | match `docs/auth-email-templates.md` | Supabase dashboard |
| Database grants | `AUDIT_DATABASE_URL=<production> pytest tests/test_grants_pg.py` | run per release |
| Refresh-token rotation + reuse detection | both enabled — confirmed 2026-09-08 | Supabase → Authentication → Sessions |
| Password policy | Minimum length **12**, matching `MIN_PASSWORD_LENGTH` — must not be *lowered* to meet the client. The **Password requirements** dropdown left unset (it reads "Select an option"), deliberately; see below. Set 2026-09-12 | Supabase → Authentication → Sign In / Providers → Email |
| Secure password change | **on** — a session older than 24 hours cannot change a password without an emailed one-time code, which is how a stolen session is stopped from locking the owner out. Sessions created by a recovery link are exempt in Supabase's own code, so the forgot-password flow is unaffected; `errReauthNeeded` explains the refusal to anyone else. Its weaker sibling "Require current password when updating" is inert while every account is OAuth-only — Supabase applies it only to accounts that already have a password. Confirmed 2026-09-12 | Supabase → Authentication → Sign In / Providers → Email |
| Anonymous sign-ins | **disabled**. Two other things now refuse one regardless: `verify_jwt` rejects a token claiming `is_anonymous`, and the mirroring trigger cannot write a `public.users` row without an email address. Only the first of those is a decision rather than an accident. Confirmed 2026-09-12 | Supabase → Authentication → Sign In / Providers |
| Auth redirect allow-list | Site URL `https://split-dec.app`. Six redirect URLs, **no host wildcards**: the apex and `www.` hosts with and without `/reset-password`, `https://split-dec.vercel.app`, and `http://localhost:5173/**`. A seventh entry, or any `*` in a hostname, is drift. Confirmed 2026-09-12 | Supabase → Authentication → URL Configuration |
| CAPTCHA protection | **off, deliberately** — enabling it rejects every auth call until the client sends a token, and the widget is a third-party script on the origin holding the Supabase session. Confirmed 2026-09-12 | Supabase → Authentication → Attack Protection |
| Auth rate limits | Supabase defaults: 30 emails/h (project-wide, auth mail only), 150 token refreshes and 30 token verifications and 30 sign-ups+sign-ins per 5 min per IP. **IP address forwarding off** — on, a caller holding a secret key chooses the IP it is limited by. Confirmed 2026-09-12 | Supabase → Authentication → Rate Limits |
| Access token expiry | **900s**, against Supabase's own recommendation of 3600. Stateless verification means this is the revocation window; see the accepted risk below. Confirmed 2026-09-12 | Supabase → Authentication → Sessions |
| `SUPABASE_JWT_SECRET` | **absent** — verified 2026-09-08 | Vercel env vars |
| Supabase pooler CA | `Supabase Root 2021 CA`, expires **2031-04-26** | `AUDIT_DATABASE_URL=<production> pytest tests/test_db_tls_pg.py` — a rotation arrives as a connection failure, not a warning |

### Whether an alert is actually received

The rows above are controls that stop something happening. These are the ones
that decide whether anybody *finds out* — and they rot the same way, with the
extra twist that their failure mode is silence, which is also what working
correctly looks like on a quiet week. Added 2026-09-17 after a review pointed
out that this document inventoried every control except the ones carrying its
own findings to a person.

| Setting | Expected | Where |
| --- | --- | --- |
| Sentry issue alert rules | One per project, both **enabled**, both named "Send a notification for high priority issues" — `splitdec-api` #797498, `splitdec-frontend` #797497. Conditions: a new high-priority issue, or an existing one escalating. These are Sentry's **auto-created defaults** from project creation (2026-09-01, seven seconds apart); nobody designed them, they merely happen to fit. No metric alert rules exist, so there is per-issue alerting and no rate-spike alerting. Confirmed 2026-09-17 | Sentry → `splitdec-api` / `splitdec-frontend` → Alerts |
| Sentry notification target | **Email only**, to `issue_owners` with fallthrough `ActiveMembers`. No ownership rules are configured, so every alert falls through to the org's active members — one account, the maintainer's. No Slack, no PagerDuty, no webhook: if that mailbox is not read, the alert is not received. Confirmed 2026-09-17 | Sentry → Settings → Notifications |
| Does an ERROR actually page? | **Yes, proven once.** `splitdec-api` rule #797498 last triggered 2026-09-08T10:11:50Z, thirteen seconds after `SPLITDEC-API-2` (the `/api/health/sentry` probe, `level: error`) was first seen. So error-level → high priority → rule fires → email. **The one link still unproven** is that a `logentry` event — what `LoggingIntegration` makes of `logger.error`, and therefore what every alert added in September 2026 actually is — is classified the same as the `message` event that probe produced. Both carry `level: error` and Sentry's priority is level-derived, so it should be; nothing has demonstrated it. The cheap test is to unset `RESEND_API_KEY` on a preview deployment and send one invitation | Sentry → Alerts → rule history |
| Browser DSN rate limit | **100/hour**, set deliberately because a public DSN is a public write endpoint. Note what it costs: the drops are silent and they land *during* a widespread incident, which is exactly when the events matter most | Sentry → `splitdec-frontend` → Client Keys |
| Prevent Storing of IP Addresses | **off** — Sentry stores a city-level location derived from the reporting IP, which `src/lib/legal.ts` discloses rather than denies. Turning it on narrows that and is a `LEGAL_UPDATED` question, not a free win | Sentry → `splitdec-api` → Security & Privacy |
| Sentry uptime monitor | five-minute ping of `/api/health`. It is also what made release-health traffic the bulk of this project's Sentry volume before `auto_session_tracking=False` | Sentry → Crons / Uptime |
| Function log drain | **none, and that is a known gap.** Vercel retains runtime logs for about an hour with no export on this tier, so every `logger.*` line in `api/_src/` is a live-debugging aid and never a forensic record. Anything that must survive the hour has to be a Sentry event — which is why the levels in `emailer.py` and `monitoring.py` were raised rather than merely logged | Vercel project → Settings → Log Drains |
| Supabase auth logs | not drained and not monitored. Sign-in and failed sign-in happen entirely inside Supabase and never reach the function, so `api/_src/auth.py` cannot see them and its own 401s are a different population | Supabase → Logs |

Inbound mail is the one row above with no account to log into from CI at all,
and it fails silently in the direction that matters: a dead alias bounces or
swallows mail without anything here noticing. What the MX records say is at
least checkable from anywhere:

```bash
nslookup -type=MX split-dec.app   # expect mx1/mx2.improvmx.com
```

That confirms mail reaches the forwarder, not that a given alias exists behind
it. The only real test is sending to the address and seeing it arrive — worth
doing for `privacy@` in particular, which the Privacy Policy publishes as the
contact for GDPR requests, where silence is a compliance problem rather than an
inconvenience.

Verifying the GitHub half without clicking through the UI:

```bash
gh api repos/T5chrono/split-dec --jq .security_and_analysis
gh api repos/T5chrono/split-dec/actions/permissions/workflow
gh api repos/T5chrono/split-dec/dependabot/alerts --jq '[.[] | select(.state=="open")] | length'
```

## Secrets register

Names, blast radius and what should make you rotate one. No values: those live
in Vercel's environment, in Supabase, and nowhere else. Owner is the
maintainer for all of them, which is the point of writing it down — there is
nobody to escalate to, so the runbook has to exist before the day it is needed.

| Secret | Where it lives | What it is worth | Rotate when |
| --- | --- | --- | --- |
| `DATABASE_URL` (the `splitdec_app` password) | Vercel env, local `.env` | Read/write on the eight application tables. Not the owner role — no `auth` schema, no role administration, nothing outside `public` | Suspected exposure, a laptop lost, or a contractor's access ending. Not on a schedule |
| `RESEND_API_KEY` | Vercel env | Sending as the verified domain. The blast radius is the domain's reputation, which money cannot buy back | Suspected exposure; also the natural rehearsal target, see below |
| `HEALTH_PROBE_KEY` | Vercel env, local `.env` | Opening one pooler connection per call and reading its latency, plus the Sentry probe. Lowest value here | Suspected exposure. **Rotated 2026-09-08** — the previous value was unrecoverable, see below |
| `UNSUBSCRIBE_SECRET` | Vercel env, local `.env` | Signing the unsubscribe links in invitation email. Holding it lets you unsubscribe any address you can name — a denial of service against invitations, not a disclosure | Suspected exposure. **Rotating invalidates every link already in somebody's inbox**; the suppressions themselves survive, because the table is keyed by an unpeppered digest for exactly that reason (api/_src/unsubscribe.py) |
| `SENTRY_AUTH_TOKEN` | Vercel env, production build only | Uploading source maps to the `split-dec` Sentry org | Suspected exposure |
| `SENTRY_DSN` | Vercel env | Writing events into the `splitdec-api` Sentry project. Not public, unlike its browser twin | Suspected exposure |
| `SUPABASE_JWT_SECRET` | **should not be set** | A symmetric minting credential: anything holding it can *issue* valid tokens. `ALLOW_LEGACY_HS256` is off, so nothing reads it | If it is set anywhere, the action is to remove it, not to rotate it |
| `VITE_SUPABASE_ANON_KEY`, `VITE_SENTRY_DSN` | committed | Public by construction — they ship inside the bundle | Never; they are not secrets |

The other Vercel variables — `SUPABASE_URL`, `APP_URL`, `RESEND_FROM` — hold no
secret and are listed here only so the register can be read against the
dashboard and every name accounted for. Anything in Vercel that is not on one
of these two lists is something nobody has thought about.


**Every secret in the Vercel project is stored Sensitive, which means nobody
can read it back — including you.** The project has the sensitive-variables
setting on, so a value added there is write-only from that moment: the
dashboard shows `Hidden`, and `vercel env pull` writes the literal string
`[SENSITIVE]` rather than failing, which is a trap worth knowing because the
pulled file *looks* like it worked. There is no recovery path and no support
ticket that retrieves it. **The local `.env` is therefore the only copy of
`HEALTH_PROBE_KEY`**, and losing it means rotating again rather than looking it
up. That is exactly what happened on 2026-09-08: the key could not be read from
anywhere, so it was replaced (32 chars from `secrets.token_urlsafe`, set in
Vercel, production redeployed, `.env` updated) rather than recovered.

Two consequences for the others. `DATABASE_URL` is also unreadable, so the
`.env` copy is the only one — which raises the stakes on the rotation procedure
below rather than lowering them. And a secret that is *not* in `.env` and not in
a password manager is, in practice, already lost; the register above is the list
of things to check that against.

**Rotating `DATABASE_URL` is a short outage, and pretending otherwise is worse
than scheduling one.** The role has exactly one password: the moment
`ALTER ROLE splitdec_app PASSWORD …` runs, every new connection fails until the
Vercel variable is updated and a deploy picks it up, and with `NullPool` on a
serverless function *every* request opens a new connection. Budget a couple of
minutes and do it deliberately. The genuinely seamless version is a second role
— create `splitdec_app_next`, apply the same grants (`20260904100000` is the
list), cut the variable over, drop the old one — which is worth the trouble
only if the rotation is planned rather than urgent.

**Rehearse on `RESEND_API_KEY`, never on the database.** A rehearsal whose
failure mode is a production outage is not a control, it is a second incident.
Resend's key can be rotated in the dashboard, updated in Vercel, and verified
by sending one invitation; if it goes wrong the app falls back to a mailto
draft, which is the behaviour it already has without a key at all.

## Data classification

There is no encryption of individual columns, and there should not be. What the
database holds, and what protects it:

| Data | Where | Protection |
| --- | --- | --- |
| Email address, display name, avatar URL | `public.users` | Supabase's disk encryption; the `splitdec_app` role reaches nothing else; FastAPI is the only reader |
| Group and expense names, categories, dates | `public.groups`, `public.expenses` | same |
| Amounts and per-person splits | `NUMERIC(14,4)` columns | same |
| Invitation recipient addresses | `public.group_invitations` (plaintext, deleted with the account), `public.write_events.recipient_hash` (SHA-256, pruned after ~24h — see `ratelimit.recipient_key`) | same |

**Application-level column encryption is rejected, not deferred.**
`users.email` is UNIQUE and drives lowercased invitation matching, and the
amounts are summed inside the balances CTE — encrypting either breaks the
feature it belongs to. And a key held by the same function that holds
`DATABASE_URL` protects nothing against the compromise that matters, which is
the function itself.

So the at-rest control is the provider's, and the in-transit half is now real
on both legs: browser → function over HTTPS with HSTS, function → database with
a verified certificate (`api/_src/db.py`, which until September 2026 accepted
any certificate at all). `src/lib/legal.ts` still claims only the in-transit
half, which is incomplete rather than false; adding an at-rest sentence waits
on dated evidence from Supabase about disk and backup encryption, because an
unverified promise in a privacy policy is worse than a silence.

---

## Accepted risks

### No second reviewer

**Risk.** Required approvals on `master` are 0, so one person authors and
promotes to production.

**Why accepted.** There is one committer. GitHub does not allow self-approval,
so any number above 0 makes every PR unmergeable — the fix is unavailable, not
declined. A `CODEOWNERS` file has the same problem: at 0 required approvals it
is auto-satisfied by the author, so it would be routing documentation dressed
up as an approval boundary.

**Compensating controls.** Three required checks with no bypass actors, the
maintainer included; an automated Claude review on every PR and on every push
to one, which cannot report green having posted nothing.

**Revisit when.** A second committer joins — that day, set approvals to 1 and
add `CODEOWNERS` over `.github/**`, `vercel.json`, `package-lock.json` and
`requirements*.txt`.

### `.github/workflows/**` can be weakened in the PR that is then judged by it

**Risk.** `ci.yml` runs from the PR head on `pull_request`, so a PR could
weaken a required check and be accepted on the weakened version.

**Why accepted.** Same root cause as above: it is the 0-approval problem
restated, and the mitigations are the same. `claude-code-review.yml` at least
declines to run at all when it differs from the default branch, so that file
cannot be quietly rewritten.

**Revisit when.** As above.

**Raised again** by an external review on 2026-09-15, which proposed a
`pull_request_target` policy workflow validating critical workflow files
against SHA-256 digests held outside the repo. Declined: it buys tamper
evidence, not a second reviewer — the review says so itself — and it is a
standing piece of machinery to maintain for a gap that closes on its own the
day a second committer joins.

### No SBOM and no build provenance attestation

**Risk.** Nothing ties the bytes served in production to a reviewed commit,
its lockfiles and a CI result.

**Why accepted.** Attestation in particular would be theatre here: Vercel
rebuilds from source per environment rather than promoting one immutable
artifact, so attesting CI's `dist/` attests bytes nobody serves. An SBOM is
cheap to produce but answers a question that `npm ls` and `git log` over the
lockfile already answer for a two-ecosystem, single-maintainer app.

**Revisit when.** The deployment model changes to promote a built artifact, or
someone asks for an SBOM.

### Production deploys are bound to a green commit by circumstance, not by a gate

**Risk.** Vercel deploys whatever reaches `master` and asks nothing about its
checks. The binding is a property of the git path — `master` is protected, needs
a PR, needs `backend`/`frontend`/`claude-review` green, and has no bypass actor,
the maintainer included — so a commit that arrives that way has passed. Nothing
checks a deploy that arrives another way: a deploy hook URL, a CLI token, or a
`promote`/`rollback`, which re-points production at an older build with no commit
behind it at all.

**Why accepted.** The ways around the git path do not currently exist, which is a
weaker statement than a gate but a checkable one. Verified 2026-09-15:

| Checked | Result | How |
| --- | --- | --- |
| Deploy hooks | none | `vercel deploy-hooks ls` |
| Access tokens | none | `vercel api /v5/user/tokens` |
| Team members | one, OWNER | `vercel api /v2/teams/<id>/members` |
| Production deploys | 7 of 7 on `master`, required checks green | `git merge-base --is-ancestor`, plus the commit's check-runs |
| Deploy provenance | every entry names a repo, commit and branch; no CLI deploy, no `promote`, no `rollback` | `vercel activity` |

Two notes for whoever re-runs that. Git Bash rewrites a leading-slash argument
into a Windows path, so the `vercel api` calls need `MSYS_NO_PATHCONV=1`. And a
`master` commit carries **two** required checks, not three: `claude-review` runs
on `pull_request`, so it gates the PR head before the merge and never appears on
the merge commit that triggers the deploy.

**Revisit when.** A deploy hook or access token is created, a second member joins
the Vercel team, or the deployment model changes. Re-run the table above at each
release — it is five commands and it is the only thing standing in for a gate.

### `TEST_DATABASE_URL` is available to `pull_request` runs

**Risk.** A real Postgres credential is exposed to the `backend` job on PRs, so
a holder of push access could move it.

**Why accepted.** GitHub withholds secrets from fork `pull_request` runs, so
reaching it requires write access to this repo already — at which point the
credential is the least of it. The database is disposable and holds no real
data. Removing it would strip the *required* `backend` check of
`tests/test_locks_pg.py` and `tests/test_balances_pg.py`, the only verification
of the row-lock protocol anywhere, since SQLite silently drops those clauses.

**Revisit when.** A second committer joins, or the test database stops being
disposable.

### Every merge to `master` deploys to 100% of users at once

**Risk.** No canary. `VitePWA({ registerType: "autoUpdate" })` additionally
pushes a new service worker to every installed PWA client at once, so a bad
dependency bump reaches everyone.

**Why accepted.** A canary needs traffic to split and somebody watching the
split; neither exists. `autoUpdate` is deliberate — the alternative strands
installed clients on an old app shell, which is the failure the chunk-load
reload in `main.tsx` exists to catch.

**Compensating controls.** Vercel instant rollback; a preview deployment on
every `develop` push and every PR. For dependency-bump PRs specifically, open
the preview before merging — those are the class that breaks at runtime rather
than at build time, so a green build proves less than usual.

### Dependabot PRs get no Claude review

**Risk.** The one PR class that changes the supply chain is the one class the
automated reviewer skips.

**Why accepted.** The reason is sound and documented in
`claude-code-review.yml`: for `pull_request` the workflow runs from the PR's own
head, and a Dependabot PR can edit `.github/workflows`, so restoring the review
would mean putting the OAuth token within reach of a branch nobody here wrote.

**Compensating controls.** The `audit` and `locks` jobs run on those PRs, and
are exactly the review a dependency bump needs.

**Raised again** by the same review on 2026-09-15, proposing a blocking
runtime audit gate. Declined for the reason above: a required check that can
be held red by an unfixable advisory in somebody else's package trains the one
person who reads these checks to stop reading them.

### Production configuration lives in dashboards

**Risk.** The Vercel Firewall rules, Vercel env vars, the Supabase auth email
templates, the out-of-band `splitdec_app` role and hand-applied migrations are
all outside version control, PR review and CI.

**Why accepted.** Rebuilding them as infrastructure-as-code is a larger project
than the app. The migration files are already the stated source of truth; what
was missing was a way to notice drift, not a way to declare intent.

**Compensating controls.** The dashboard table above is the inventory, checked
per release; `tests/test_grants_pg.py` reads the live catalogs and is the only
thing that checks what the database actually says.

### `npm audit` has no per-advisory ignore

**Risk.** A high-severity advisory in a dev-only package with no fix available
turns the `audit` job red and keeps it red.

**Why accepted.** The job is deliberately **not** a required status check, so a
red `audit` informs rather than blocks. If one lands and cannot be fixed, the
levers are `--omit=dev`, raising `--audit-level`, or a wrapper such as
`audit-ci` — choose one, narrow it as far as it will go, and record it here
with a date.

### `deepmerge` prototype poisoning (GHSA-gcqx-w48m-w2h4)

**Risk.** `deepmerge` 4.2.0–4.3.1 lets a crafted source object inject
properties into the merged result's prototype (CVE-2026-93753, low). 4.3.1
is in the tree via `vite-plugin-pwa` → `workbox-build` →
`@rollup/plugin-node-resolve`, and no fixed release exists — 4.3.1 is the
latest, from 2023. npm's only offered fix is a `vite-plugin-pwa` downgrade to
0.2.1, which would break the build.

**Why accepted.** The vulnerable path needs attacker-controlled input to the
merge, and there is none. `@rollup/plugin-node-resolve` 16.0.3 calls it once,
as `deepMerge({}, defaults)` over a constant in its own source. It runs only
while the service worker is built, and nothing from it reaches `dist/`
(checked by grepping the build). Below the `audit` job's `high` threshold, so
nothing is red. Dependabot alert #64 dismissed as "vulnerable code not
actually used", 2026-10-29.

**Revisit when.** `deepmerge` ships a fix, `@rollup/plugin-node-resolve` starts
passing user options through `deepMerge`, or anything in the runtime bundle
starts depending on it.

### `glob` / `minimatch` in the build tools (GHSA-3g3m-2fjr-6pw4, GHSA-qxr8-q827-836c, GHSA-g3hv-75wg-m249, GHSA-c859-jr93-m5j4, GHSA-ph72-6qx5-m2gq, GHSA-w4g8-mp59-hhc3)

**Risk.** `glob` 11.1.0 and its `minimatch` 10.2.6 carry four moderate
advisories: pattern-expansion denial of service, an `AbortSignal` timeout that
does not stop traversal, and `minimatch.escape()` output that does not match
its input literally. They are in the tree only via `vite-plugin-pwa` →
`workbox-build` 7.4.1, which pins `glob@^11`, and npm's only offered fix is a
`vite-plugin-pwa` downgrade to 1.1.0, which would break the build.

**Why accepted.** The patterns are the `globPatterns` in `vite.config.ts` and
the directory is `dist/` — our own constants over our own build output, with no
outside input. It runs only while the service worker is generated and nothing
from it reaches `dist/`. Below the `audit` job's `high` threshold, so nothing
is red. Not forced with an `overrides` entry, because swapping a major version
of the matcher under `workbox-build` changes which files get precached, and a
wrong precache list fails silently in installed PWAs rather than in CI.
The same pass (2026-12-03) cleared the critical `cross-spawn` and the moderate
`terser` advisories with a plain `npm audit fix`. The two `glob` alerts
closed on their own; Dependabot alerts #70 and #73 (`minimatch`) were dismissed
as "vulnerable code not actually used", 2026-12-03.

**Added 2027-01-01.** Two more `glob` advisories, one moderate
(GHSA-ph72-6qx5-m2gq, the `includeChildMatches: false` option) and one low
(GHSA-w4g8-mp59-hhc3, a custom `childrenIgnored()`), both fixed only in `glob`
15. They reach `workbox-build`'s 11.1.0 and also the 14.0.9 under
`@sentry/vite-plugin`, whose latest release still asks for `glob@^14`. Accepted
on the same grounds: build time only, our own patterns over `dist/`, and neither
package passes `includeChildMatches` at all. The same pass cleared the five open
alerts on Sentry's copy of `glob`/`minimatch` and the moderate `semver` ReDoS.

**Revisit when.** `workbox-build` and `@sentry/bundler-plugins` move to `glob` ≥
15.0.14, or a `high` advisory lands on this path.

### No breached-password screening

**Risk.** Nothing checks a chosen password against known-leaked lists, so a
password that appears in every credential-stuffing corpus is accepted as long
as it is twelve characters long. `iloveyousomuch` passes.

**Why accepted.** Supabase screens against HaveIBeenPwned, and the feature is
Pro-plan and above; this organisation is on free. It is unavailable rather than
declined — the security advisor
(`get_advisors`, type `security`) reports it as the project's only open finding
and will keep doing so.

**Compensating controls.** A twelve-character minimum, which is the lever that
is free. Character classes are **not** used as a substitute and would not be
one: NIST SP 800-63B tells verifiers not to impose them, because they are
satisfied predictably (`P@ssw0rd` meets all four), and they do not catch the
phrase case either — `iloveyousomuch1` passes those too. Google sign-in is
offered first on the login screen and handles the password elsewhere; as of
2026-09-12 every account uses it and none has a password at all.

**Revisit when.** The project moves to Pro — that day, enable leaked-password
protection. Note that turning on character classes at the same time would make
`errWeakPassword` untrue, since it names a length and nothing else
(`src/lib/authErrors.ts` carries that warning next to the constant).

### No account lockout on failed sign-ins

**Risk.** Nothing locks an account after repeated wrong passwords. Guessing is
limited only by Supabase's per-IP throttle — 30 sign-in attempts per five
minutes — which an attacker spread across addresses walks straight past.

**Why accepted.** Supabase Auth has no lockout at any plan; it is unavailable
rather than declined. Building one in FastAPI would not help either: sign-in
never touches this API, it goes from the browser to Supabase directly.

**Compensating controls.** The twelve-character minimum, which is what actually
makes guessing impractical. Google sign-in, which has Google's own abuse
handling behind it, is offered first and is what every account currently uses.

**Revisit when.** Supabase ships lockout, or a sign-in path appears that this
API can see.

### No MFA

**Risk.** A password alone is enough to sign in. There is no second factor, and
no step-up before destructive actions like deleting an account.

**Why accepted.** A deliberate product decision, not an oversight. MFA that is
worth having needs enrolment, recovery codes and a story for the person who
loses their phone — and getting that story wrong locks people out of their own
ledger permanently, which is a worse outcome than the one it prevents for an
app that holds who-owes-whom for a holiday. Supabase supports TOTP if that
changes.

**Compensating controls.** Google sign-in carries whatever second factor the
account already has, and covers every account today.

**Revisit when.** The app holds something worth more than a shared expense
history, or a user asks for it.

### Session tokens are held in `localStorage`

**Risk.** `persistSession: true` (`src/lib/supabase.ts`) keeps the access and
refresh tokens where any script running on the origin can read them. Script
injection therefore means account takeover, not just a defaced page.

**Why accepted.** It is the standard trade for a single-page app with no
server-side session: the alternative — a `HttpOnly` cookie — needs a backend
that participates in the auth handshake, which would mean moving sign-in out of
supabase-js and into FastAPI. That is a large change to the one part of this
system that is currently somebody else's problem, and it buys nothing unless
script injection is possible in the first place.

**Compensating controls.** The whole point of the enforced CSP: `default-src
'self'`, a hash-pinned `script-src` with no `unsafe-inline`, and `connect-src`
limited to this origin plus Supabase and Sentry — so an injected script has
nowhere to send what it reads. No user content is ever rendered as markup.
Refresh-token rotation with reuse detection limits how long a stolen refresh
token stays usable.

**Revisit when.** The CSP has to be loosened for any reason. That is the
assumption this entry rests on, so weakening it moves this risk from accepted
to open.

### A stolen access token stays valid until it expires

**Risk.** `api/_src/auth.py` verifies tokens by signature alone and never asks
Supabase whether the session still exists. Signing out revokes the session at
Supabase but cannot reach a token already issued, so a leaked one keeps working
until `exp`.

**Why accepted.** Checking revocation would mean a call to Supabase, or a
session table read, on every single API request — the cost of the design that
makes this function cheap and fast. The exposure is bounded by the expiry, and
that is a dial rather than a fix.

**Compensating controls.** Access token expiry set to **900s** rather than the
recommended 3600. `Cache-Control: no-store` on every API response, so a token
is not sitting in a disk cache. Sentry is configured never to capture request
bodies or headers beyond an allow-list, so tokens do not leak into error
reports.

**Revisit when.** The expiry is raised, or a token is found in a log.

### No audit record of an irreversible deletion

**Risk.** Any member of a group may delete it, and `purge_group` is a *hard*
delete — expenses, splits, settlements, invitations and members all leave the
database, taking `created_by`/`updated_by` with them. Nothing anywhere records
that it happened or who did it. The `write_events` tombstones are not that
record: `record_write` prunes them after about a day and `delete_account` drops
the caller's own. So a stolen session can erase a group's whole financial
history and leave no trace.

**Why accepted.** Raised by an external review on 2026-09-17, which rated it a
blocker and proposed an append-only `audit_events` table written in the
mutation's own transaction. Declined for three reasons, in order of weight.

It is **new retention of personal data** — who deleted what, when, for twelve
months — on an application whose entire privacy position is that it collects
almost nothing. That is a `src/lib/legal.ts` change and a `LEGAL_UPDATED` bump,
and it makes every user permanently more observed so that one hypothetical
dispute could be settled.

It adds code to the **delete path**, which includes `delete_account`. A write
that fails there either blocks an erasure request over our own bookkeeping, or
has to be written so it cannot block one — at which point it is a record that
is allowed to be missing exactly when somebody wanted it missing.

And it **recovers nothing**. It reports that a group was deleted; it does not
bring the group back. The control that would actually help is a backup, which
is a plan question tracked elsewhere and not a code change.

**Compensating controls.** Ledger rows already carry `created_by`/`updated_by`
while they exist, so every surviving row says who last touched it. Group
deletion requires zero balances, so nothing can be erased mid-debt. The blast
radius is one group's history of who owed whom for dinner; no money moves
through this application.

**Revisit when.** A real dispute occurs that this record would have settled, or
the application starts handling actual payments. Either of those changes the
calculation completely.

### No tamper-evident export of the audit record

**Risk.** One person holds every credential — Supabase, Vercel, GitHub,
Sentry — so any record this deployment keeps is a record that same person can
alter or delete. No record here proves anything to a third party.

**Why accepted.** The same 2026-09-17 review proposed a hash chain (each row
carrying a fingerprint of the row before it, so a removal or an edit breaks the
sequence) exported daily by a GitHub Action which would publish only the head
fingerprint to the public repository. Rewriting history would then require
rewriting a visible public commit — tamper-*evident*, and deliberately not
tamper-proof, since nothing stops the one identity that holds everything.

Declined as moot: it anchors the `audit_events` table above, which does not
exist and is not going to. Declined on its own merits too. Anchoring answers
"prove to an outside party that you did not rewrite your own records", and this
deployment has no outside party — no auditor, no regulator, no counterparty
disputing a charge. Its users are people splitting a restaurant bill, and
SplitDec never touches their money; it records who owes what and they settle
between themselves.

**Revisit when.** The audit record above is ever built. Not before — there is
nothing to anchor.

### Function and auth logs are not retained

**Risk.** Vercel keeps runtime logs for roughly an hour on this plan and offers
no drain from it, so every `logger` line in `api/_src/` is a live-debugging aid
and never a forensic record. Supabase's auth logs — where sign-ins and *failed*
sign-ins actually live, since neither ever reaches this function — are likewise
neither drained nor monitored. Investigating anything more than an hour after
it happened is not possible.

**Why accepted.** A log drain is a paid Vercel feature and Supabase's auth-log
export is likewise above this plan, so on the current tiers it is unavailable
rather than declined. Beyond cost, wherever the logs went would be a new
processor handling user data, with the `src/lib/legal.ts` change that implies.

**Compensating controls.** This is the reasoning behind the 2026-09-17 logging
work, and it is why that work raised *levels* rather than adding log lines:
anything worth waking somebody for is an ERROR, and an ERROR is a Sentry event,
which is durable, searchable and alerted on. The three Resend failure paths,
`monitoring.alert`, a missing `SENTRY_DSN` and a flush that timed out all take
that route. Logs carry the rest, and the rest is for reading while an incident
is still in progress.

**Revisit when.** The project moves to Vercel Pro for another reason — add the
drain that day, it is nearly free at that point — or an incident is missed
because the logs had already expired.

### Unsubscribe tokens never expire

**Risk.** `mint_token` signs a digest of the recipient address and nothing
else, so the capability in every invitation email's unsubscribe link is
perpetual. It travels in the query string, which platform request logs record
verbatim, and `redact_url` covers Sentry rather than the access log. Anyone who
can read such a log holds a permanent ability to suppress invitation mail to
that address.

**Why accepted.** Raised by the 2026-09-17 review, which rated it minor and
downgraded it during its own deliberation. The blast radius is one address's
invitation email, and the capability does exactly what its holder's victim
could already do by following the link themselves; it discloses nothing and
reaches no account. Against that, an expiry needs a timestamp inside the signed
payload, a version flag, an acceptance window for links already sitting in
inboxes, and a sunset date enforced by a test — a standing piece of machinery
for a bounded nuisance.

**Compensating controls.** The token is an HMAC and unforgeable without
`UNSUBSCRIBE_SECRET`. Rotating that secret invalidates every outstanding link
at once, and the suppressions themselves survive it, because
`email_suppressions` is keyed by the unpeppered digest rather than by an HMAC —
that choice exists for precisely this reason (`api/_src/unsubscribe.py`). So the
blunt instrument is available and costs only the outstanding links.

**Revisit when.** Link abuse is actually reported, or invitation volume grows
enough that a suppressed address is a commercial rather than a cosmetic
problem. Rotate the secret first; build the expiry only if that proves
insufficient.

### Declined from the 2026-09-25 error-handling review

The review raised sixteen findings against the API's error handling. Nine were
fixed (PRs #133–#135: JWKS outages, the CSP collector, idempotency
discrimination, database timeouts and the rest); the entries below are the
ones that were not, each checked against the code and production before it
was declined. A future review raising one of them again should start here.

### A missing `DATABASE_URL` crashes before Sentry starts

**Risk.** `config.py` defaults `DATABASE_URL` to `""` and `db.py` builds its
engine at import, which raises before `main.py` calls `init_monitoring()`. So a
deployment missing the variable fails every request and sends Sentry nothing.

**Why accepted.** It is not silent, only absent from one channel: the Vercel
runtime log carries the traceback, and the Sentry uptime monitor on
`/api/health` sees every request fail within five minutes. It can only happen
at deploy time, never to a running deployment. The fix — initialising
monitoring before importing the app — reorders `api/index.py`, whose shape
Vercel uses to decide between ASGI and WSGI (see CLAUDE.md), which is a larger
risk than the one it removes.

**Revisit when.** The uptime monitor is removed, or a configuration value is
added whose absence breaks only *some* requests, which the monitor would not see.

### Every failed invitation email is its own Sentry event

**Risk.** The three Resend failure paths in `emailer.py` each `logger.error`
with no cooldown, so a provider outage produces one event per attempted send,
each also waiting on the response flush.

**Why accepted.** Volume is bounded by `INVITE_MAX_GLOBAL` (300 a day). Sentry
groups them into one issue, so the alert arrives once. And unlike the JWKS
outage, where every event is the same fact, each of these is a distinct person
who did not get their invitation — worth a record.

**Revisit when.** The global invitation cap is raised well past 300, or Sentry's
monthly error quota comes under pressure.

### Renaming a group is not metered

**Risk.** `rename_group` charges no `write_events` row, so a member who has
spent every quota can still rename their group in a loop. Each rename is an
`UPDATE` on the group row, which briefly conflicts with the `FOR SHARE` lock
ledger writes take on it.

**Why accepted.** The quotas meter what piles up — rows, emails — and a rename
overwrites one column. It costs about what a `GET` costs, and reads are not
metered either. The contention lands only on the caller's own group, whose
members that person can already inconvenience in worse ways.

**Revisit when.** A rename gains a side effect — a notification, an email, an
entry in a history — at which point it creates something and needs a window.

### `GET /invitations/mine` is not paged

**Risk.** It returns every pending invitation addressed to the caller. The
partial unique index allows one pending invitation per group, not per address,
so the list has no fixed ceiling.

**Why accepted.** `INVITE_MAX_PER_RECIPIENT` caps one address at 3 invitations
a day from everyone combined, so even a determined stranger reaches about 1,100
in a year, and declining one removes it. Paging would change the response shape
and the screen for a list nobody has seen grow past a handful.

**Revisit when.** The per-recipient cap is raised, or a real account's list is
seen above a few dozen.

### `GET /groups` is not paged

**Risk.** It returns every group the caller belongs to.

**Why accepted.** Nobody can add you to a group: a membership exists only
because you created the group (25 a day) or accepted an invitation. The only
person a long list slows down is the person who built it.

**Revisit when.** Anything adds members without their consent — a direct-add
endpoint returning, an import, an admin tool.

### `/api/health/db` fails with a bare 500

**Risk.** When the database is unreachable the probe answers Starlette's generic
"Internal Server Error" rather than a structured body the way
`/api/health/sentry` does.

**Why accepted.** The route is gated by `HEALTH_PROBE_KEY`, and a non-200 is
already the signal a monitor reads; the exception itself reaches Sentry. A
structured body is where `str(exc)` tends to end up, and a database error's text
can carry the connection string.

**Revisit when.** A monitor needs to tell kinds of database failure apart — and
then return a fixed category, never the exception text.

### The unsubscribe token has no length limit

**Risk.** `POST /api/unsubscribe?token=` accepts a token of any length before
checking it.

**Why accepted.** `verify_token` does a shape check, two base64 decodes and a
length check before any HMAC — work that grows linearly with the input, with
nothing expensive to multiply. The rate limits (the in-process bucket and the
Firewall rule above) run first, and the platform caps URL length. The obvious
fix is worse than the gap: `Query(max_length=...)` answers with FastAPI's 422,
which echoes the offending input back on the one unauthenticated route that
writes.

**Revisit when.** `verify_token` gains anything superlinear, or the token format
changes. If a bound is ever added, check the length inside the handler and
answer generically.
