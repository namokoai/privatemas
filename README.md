# Anonymous — Cloudflare Worker

Anonymous is a privacy-first chat and QnA app. The production runtime is a Cloudflare Worker with Static Assets, D1, and two SQLite-backed Durable Objects: `RoomHub` and `RandomMatchmaker`.

## Live Worker

- Worker name: `private`
- URL: https://private.namoko-aiknowladge.workers.dev
- D1 database: `private-anonymous-db` (APAC)
- D1 binding: `DB`
- Durable Object bindings: `ROOM_HUB`, `MATCHMAKER`
- Static assets binding: `ASSETS`

## Included

- Global public rooms. Messages are stored in D1 for 24 hours, and a Durable Object broadcasts room events over WebSockets.
- Random one-to-one chat. Waiting users are coordinated by a Durable Object; transcripts are not persisted. Adult accounts can choose exact target ranges from 18–120 (for example 40–40 or 40–66); Juvenile accounts can still start matching within 13–17. Both participants' selected ranges are checked in both directions. Teen accounts never match with adult accounts.
- Email/password and email OTP sign-in; these remain locked until the required secrets and public Turnstile key are configured.
- Anonymous QnA, answers, votes, bookmarks, ownership-aware edit/delete.
- Block, mute, report, notifications, admin report moderation and account suspension.
- Cyan/black space UI, fixed mobile chat composer, visible global cooldown countdown, three-state random chat flow, PWA shell.
- `public/audio/` is an asset drop folder for audio you own or are licensed to use. No audio is bundled or auto-played.

## Project layout

```text
public/                    Static app UI and PWA assets
public/audio/              User-provided music/audio assets
worker/private/src/        Worker routes, crypto helpers, Durable Objects
worker/private/migrations/ D1 SQL migrations
worker/private/tests/      Node unit tests
scripts/                   Local deployment helper
docs/                      Operational notes
.github/workflows/         GitHub Actions deployment workflow
```

## Cloudflare bindings and migration

`worker/private/wrangler.jsonc` is configured for the existing Worker and D1 resource. The first Worker deployment registers the SQLite Durable Object classes through migration `v1`.

The remote D1 migration `0001_initial.sql` has been applied. Its application tables include users, sessions, OTP tokens, rooms, public messages, QnA, blocks, mutes, reports, notifications and audit logs.

## Required Worker secrets and variables

Set these in Cloudflare Dashboard → Workers & Pages → `private` → Settings → Variables and Secrets. Mark values in the Secret column as **Secret**, not plain text.

| Name | Type | Purpose |
|---|---|---|
| `APP_SECRET` | Secret | HMAC session and OTP signing key. Use a cryptographically random value of at least 32 characters and keep it stable. |
| `TURNSTILE_SECRET` | Secret | Server-side Turnstile Siteverify key. |
| `RESEND_API_KEY` | Secret | Sends email OTP using Resend. |
| `TURNSTILE_SITE_KEY` | Variable | Public Turnstile site key rendered in the browser. |
| `MAIL_FROM` | Variable | Verified sender, e.g. `Anonymous <no-reply@your-domain>`. |
| `ADMIN_EMAILS` | Variable | Comma-separated administrator email addresses. |

`APP_ENV=production` and `RANDOM_CHAT_ENABLED=true` are already set in the Worker configuration. Do not put real secret values in this repository, `.env`, workflow files, or chat messages. Account creation, login and OTP deliberately fail closed until the required settings exist.

### GitHub Actions deployment

The workflow `.github/workflows/deploy-private-worker.yml` runs on changes to `public/**` or `worker/private/**`, and can also be started manually from the Actions tab. Before using it, add:

- Repository **secret** `CLOUDFLARE_API_TOKEN` with permission to deploy Workers and apply D1 migrations.
- Repository **variable** `CLOUDFLARE_ACCOUNT_ID` with the Cloudflare account ID.

The workflow runs source checks and tests, applies pending remote D1 migrations, then deploys Worker code and static assets. Worker runtime secrets listed above are configured separately in the Cloudflare Dashboard and are not copied into GitHub.

### Local development

Requirements: Node.js 22.5+.

```bash
cd worker/private
npm install
cp .dev.vars.example .dev.vars
npx wrangler d1 migrations apply private-anonymous-db --local
npm run dev
```

The `.dev.vars` file is ignored by Git. Use test-only credentials for local development.

### Manual deploy

After Wrangler is authenticated to the Cloudflare account:

```bash
cd worker/private
npx wrangler d1 migrations apply private-anonymous-db --remote --config wrangler.jsonc
npx wrangler deploy --config wrangler.jsonc
```

The Worker is already deployed to the URL above.

## Age safety and launch checklist

The service has a minimum declared account age of 13. Each account stores an exact self-declared age (13–120) and a derived cohort. Juvenile accounts (13–17) can start matching within 13–17 only. Adult accounts (18+) can enter a custom minimum/maximum target age from 18–120. Pairing checks both target ranges against the participants' exact ages, and teen/adult cohorts are always separated. Existing accounts are prompted once to add an exact age after this migration; accounts without it cannot enter random matching.

Age is self-declared, not identity verification. Keep age assurance, moderation coverage, abuse response, privacy notice, retention policy and operational contact in the launch checklist.

## Tests and checks

```bash
cd worker/private
npm test
npm run check
```

The included Node tests cover core validation and age-target rules. Production WebSocket end-to-end testing and operational moderation checks still need to be performed with real test accounts.
