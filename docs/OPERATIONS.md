# Operational notes

## Secrets
Use Cloudflare's Worker Settings → Variables and Secrets. Secret values are not tracked in Git and must not be entered into source/config files. Keep `APP_SECRET` stable after accounts are created; rotating it invalidates active sessions and OTP signatures.

## D1 migration lifecycle
D1 schema changes live in `worker/private/migrations`. Apply local migrations before local tests and apply remote migrations explicitly before a production deployment. Never use a local DB as proof that the remote D1 database has the schema.

## Matchmaking lifecycle
The `RandomMatchmaker` SQLite Durable Object is deliberately a single coordination instance (`getByName('global')`) so cross-target age preferences can be checked symmetrically. Each match requires:
1. Both accounts belong to the same safety cohort (teen or adult).
2. The first user's target accepts the second user's account band.
3. The second user's target accepts the first user's account band.
4. Neither account has blocked the other.
5. Optional topic preference is equal on both sides.

A waiting socket is removed by normal WebSocket close handling. Match messages exist only in the active socket session and are not written to D1.

## Public room lifecycle
Public messages are persisted to D1 with `expires_at` 24 hours after creation. A 15-minute scheduled trigger removes expired messages, expired sessions/OTPs and stale notifications.

## Before launch
- Configure Turnstile and verify its server-side Siteverify path.
- Configure a verified Resend sender and test OTP delivery.
- Set the administrator email list and test admin escalation.
- Complete age assurance, privacy notice, retention policy, reporting escalation and operational contact.
- Test Worker limits, WebSocket reconnect behavior, D1 schema, and DO migration in a staging environment.
