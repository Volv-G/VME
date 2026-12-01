export interface Env {
  DB: D1Database;
  /** R2: web copies of the reels (server/videos.ts). */
  VIDEOS?: R2Bucket;
  ACCESS_TEAM_DOMAIN: string;
  ACCESS_AUD: string;
  /** Secret shared with VME's publisher (`wrangler pages secret put`). */
  PUBLISH_TOKEN?: string;
  /** Secret: comma-separated emails that may do everything. */
  ADMIN_EMAILS?: string;
  /** Secret: the P-256 JWK that signs Web Push messages (server/push.ts). */
  VAPID_PRIVATE_KEY?: string;
  /** "1" in .dev.vars for local development without Access. */
  DEV_NO_AUTH?: string;
  /** Who you are under DEV_NO_AUTH (default dev@local). */
  DEV_EMAIL?: string;
}
