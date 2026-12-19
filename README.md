# Anonymous — private Worker v3

Anonymous is a privacy-first chat and QnA app. The current runtime is a Cloudflare Worker with Static Assets, D1, and two SQLite-backed Durable Objects: `RoomHub` and `RandomMatchmaker`.

## Included

- Global public rooms. Messages are stored in D1 for 24 hours, and a Durable Object broadcasts room events over WebSockets.
- Random one-to-one chat. Waiting users are coordinated by a Durable Object; transcripts are not persisted. The two participants' selected age targets are checked in both directions. Teen accounts (13–17) never match with adult accounts.
- Email/password and email OTP sign-in.
- Anonymous QnA, answers, votes, bookmarks, ownership-aware edit/delete.
- Block, mute, report, notifications, admin report moderation and account suspension.
- Cyan/black space UI, mobile chat layout, PWA shell, offline shell fallback.

## Project layout

```text
public/                    Static app UI and PWA assets
worker/private/src/        Worker routes, crypto helpers, Durable Objects
worker/private/migrations/ D1 SQL migrations
worker/private/tests/      Node unit tests
legacy/source-v2/          Read-only snapshot of the previous source
```

## Cloudflare resources

- Worker: `private`
- D1: `private-anonymous-db` (`abed678c-6a5a-4b5c-82c8-0714280318b9`, APAC)
- D1 binding: `DB`
- Durable Object bindings: `ROOM_HUB`, `MATCHMAKER`
- Static assets binding: `ASSETS`

`wrangler.jsonc` is configured for the above existing Worker and D1 resource. The first Worker deployment registers the SQLite Durable Object classes through migration `v1`.

## Required Worker secrets and variables

Set these in Cloudflare Dashboard → Workers & Pages → `private` → Settings → Variables and Secrets. Mark secret values as **Secret**:

| Name | Type | Purpose |
|---|---|---|
| `APP_SECRET` | Secret | HMAC session and OTP token pepper. Use at least 32 random characters. |
| `TURNSTILE_SECRET` | Secret | Server-side Turnstile Siteverify. |
| `RESEND_API_KEY` | Secret | Sending OTP email through Resend. |
| `TURNSTILE_SITE_KEY` | Variable | Public Turnstile site key rendered in the browser. |
| `MAIL_FROM` | Variable | Verified sender, e.g. `Anonymous <no-reply@your-domain>`. |
| `ADMIN_EMAILS` | Variable | Comma-separated list of administrator email addresses. |

`APP_ENV=production` and `RANDOM_CHAT_ENABLED=true` are already in `wrangler.jsonc`. Do not put secret values in this repository, `.env`, workflow files, or chat messages. The application intentionally fails closed for account creation, login and OTP while the required security/email services are not configured.

### GitHub Actions secrets/variables

The workflow `.github/workflows/deploy-private-worker.yml` expects:

- Repository secret `CLOUDFLARE_API_TOKEN` with Workers Scripts Write, D1 Read/Write and applicable deployment permissions.
- Repository variable `CLOUDFLARE_ACCOUNT_ID` set to the Cloudflare account ID.

### Local development

Requirements: Node.js 22.5+.

```bash
cd worker/private
npm install
cp .dev.vars.example .dev.vars
npx wrangler d1 migrations apply private-anonymous-db --local
npm run dev
```

Set local Turnstile/Resend values only if testing auth flows. For local D1, the schema migration is applied by Wrangler. The `.dev.vars` file is ignored by Git.

### Deploy

After D1 has the migration and required Worker bindings exist:

```bash
cd worker/private
npx wrangler d1 migrations apply private-anonymous-db --remote
npx wrangler deploy --config wrangler.jsonc
```

Do not deploy production auth until `APP_SECRET`, Turnstile, and email variables are configured. The frontend remains browseable and guest global chat can be used without account secrets.

## Age safety

The service has a minimum declared account age of 13. Teen accounts use only the `13–17` matching target. Adult accounts may search `18+`, `18–25`, or `26+`; pairing requires each participant's actual account band to satisfy the other participant's selected target. Age bands are self-declared, not identity verification. This is not sufficient age assurance for a public service; add appropriate age-assurance and abuse-response controls before opening broadly.

## Tests and checks

```bash
cd worker/private
npm test
npm run check
```

Worker integration and live WebSocket tests require Wrangler's local runtime; D1 and Durable Object binding checks must be run against the target environment before production use.
