# Courtside VB

The page families use to watch matches and highlights and follow scores
and stats. Hosted on Cloudflare's free plan at https://courtside-vb.pages.dev:

- **Pages** serves the React app (`src/`) and the API (`functions/api/`,
  with its logic in `server/`).
- **D1** (`vme-site`) holds what VME publishes - documents
  (`shared/docs.ts`) and small images - plus who may see what. See
  `schema.sql`.
- **Access** puts sign-in in front of everything. The API verifies the
  Access token itself (`functions/api/_middleware.ts`), so if Access is
  missing or misconfigured it refuses to serve data rather than leaking it.

VME is the source of truth. It pushes a full copy with
`backend/app/publish/site.py` - from the team page's "Publish to site"
button, and by itself a minute after YouTube uploads finish - and once a
minute fetches join requests and player edits (`site_sync.py`). Its URL
and secret live in `<VME data dir>/site.json`, outside the repo. Nothing
on the internet calls into VME.

## Who sees what

Anyone can sign in; signing in proves an email and opens nothing. People
get in through their team's invite link (`/join/<code>`, one per team, on `/admin`): they
claim a player (a parent, or the player) or the coach's
place, and wait for the admin to approve - on `/admin`, or from the 🔔 in
VME's header.

| | Team videos, stats | Reels | Edit a player |
|---|---|---|---|
| Admin (`ADMIN_EMAILS`, or made one on `/admin`) | every team | all | any |
| Coach | their team | all of the team's | - |
| Player / parent | their team | the claimed player's | the claimed player: name, photo |

The owners in `ADMIN_EMAILS` can make anyone already approved (a coach,
a parent) an admin from `/admin` - *Make admin* in *Who has access* - and
any admin can take that back; the owners themselves can only be changed
in Cloudflare. Admins and coaches can add a match to a team's schedule
(*＋ Add match* under *Upcoming*), picking one of the clubs set up in VME
for the opponent's name, colour and badge.

Rules live in `server/access.ts`; documents are trimmed per person in
`server/content.ts`. Player edits wait in `player_edits` until VME
applies them to its roster and republishes.

## Reels

Reels play on the site itself, from small web copies in the R2 bucket
`courtside-videos` (binding `VIDEOS`): OneDrive won't play a personal
file inside another site, and the 1080p HEVC originals don't play in most
browsers anyway. On every publish VME (`backend/app/publish/site_video.py`)
makes a 720p H.264 copy of each reel it put on OneDrive that has none yet
(about 2 Mbps, a fifth of the original), uploads it, and republishes so
the tile plays it; copies of re-rendered or deleted reels are pruned.
`/api/video/<key>` serves a copy with Range support, under the same rule
as the reel itself. Uploads stop at 9.5 GB to stay in R2's free 10 GB;
past that, reels keep their OneDrive link.

## Deploying

```
cd courtside
npm install
npx wrangler login            # once
npm run db:schema             # a new, empty database only (idempotent)
npx wrangler r2 bucket create courtside-videos   # once (R2 enabled in the dashboard)
npm run deploy:dry            # what deploy would apply; changes nothing
npm run deploy                # new migrations, then build + wrangler pages deploy
```

`npm run deploy` (scripts/deploy.mjs) applies every file in `migrations/`
the live database hasn't had, in name order, and records it in the
database's `_migrations` table; then it builds and deploys. A migration
whose change is already there (run by hand before) is recorded and
skipped; any other failure stops before the deploy. A schema change
therefore goes in as a new dated file in `migrations/` (and in
schema.sql, for a new database). `--local` runs the migrations on the
local database instead and doesn't deploy.

The account is `CLOUDFLARE_ACCOUNT_ID`, else the one in the script.

## Configuration

- `wrangler.toml` `[vars]`: `ACCESS_TEAM_DOMAIN` (https://<team>.cloudflareaccess.com)
  and `ACCESS_AUD` (the Access application's audience tag). Until both are
  set, every API read answers 503.
- Secret `PUBLISH_TOKEN` (`wrangler pages secret put PUBLISH_TOKEN`): the
  same value as `token` in VME's `site.json`.
- Secret `ADMIN_EMAILS`: comma-separated emails of the owners, admins who
  can't be removed on the site (others are made admins on `/admin`).
- Secret `VAPID_PRIVATE_KEY`: a P-256 private key as a JWK, which signs
  the join-request notifications admins turn on under `/admin` →
  Notifications (server/push.ts). Make one and store it without seeing it:
  `node -e "crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign']).then(k=>crypto.subtle.exportKey('jwk',k.privateKey)).then(j=>process.stdout.write(JSON.stringify(j)))" | npx wrangler pages secret put VAPID_PRIVATE_KEY`.
  A new key means every device has to turn notifications on again.
- Access: the site's application allows **Everyone** (any signed-in
  email) - the site decides the rest. A second, **Bypass** application
  covers `courtside-vb.pages.dev/api/publish` (and everything under it)
  so VME can publish and sync; those paths accept nothing but the token.

## Local development

```
npx wrangler d1 execute vme-site --local --file=schema.sql   # once
printf 'DEV_NO_AUTH=1\nPUBLISH_TOKEN=local\nADMIN_EMAILS=admin@test\n' > .dev.vars
npm run build && npx wrangler pages dev dist
```

`DEV_NO_AUTH` skips the Access check (you are `DEV_EMAIL`, or whoever an
`X-Dev-Email` header names); it only ever lives in `.dev.vars`, which is
not deployed or committed.
