/**
 * The schedule and live streams.
 *
 * Upcoming matches are VME's (the team doc's `upcoming`). Changes made
 * here - by a coach or the admin on the site, or from the streaming
 * phone (server/phone.ts) - wait in `schedule_edits` until VME fetches
 * them on its next sync, applies them and republishes; until then they
 * show as pending.
 *
 * A stream is live while the phone keeps saying so: it reports when it
 * starts, every few minutes while it goes on, and when it stops. One that
 * falls silent (phone died, signal gone) stops counting after STALE_MS.
 *
 * The phone also sends its score as it goes (phone_scores). It stands in
 * for a match VME hasn't tagged yet - scores, never stats - and VME's own
 * score replaces it once VME has the full video tagged (`scored` on the match).
 */
import type { Env } from "../shared/env";
import type { LiveStream, ScheduleChange } from "../shared/docs";
import { blobBytes, fromBase64, HttpError, toBase64 } from "./http";

const STALE_MS = 20 * 60 * 1000;
const CLUB = /^[a-z0-9][a-z0-9-]{0,63}$/;
const COLOR = /^#[0-9a-fA-F]{6}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]?\d|2[0-3]):[0-5]\d$/;
const KEY = /^[^/\x00-\x1f]{1,120}\/\d{4}-\d{2}-\d{2}\/[^/\x00-\x1f]{1,120}$/;

export interface ScheduleEditIn {
  action?: string;
  key?: string | null;
  tournament?: string | null;
  date?: string | null;
  time?: string | null;
  opponent?: string | null;
  /** A club's id in VME: the opponent takes its colour and badge. */
  club?: string | null;
  /** #rrggbb: the opponent's colour, one of the club's or any. */
  color?: string | null;
  /** The badge alone, keeping the opponent's name and colour:
   *  "club:<id>" for that club's badge, or "upload" with `logo_upload`. */
  logo?: string | null;
  /** The picture for logo "upload": PNG, JPEG or WebP, base64. */
  logo_upload?: { base64?: string } | null;
}

/** An uploaded badge waits here, in `images`, until VME has it. */
const pendingLogoKey = (id: number) => `pending/schedule/${id}`;
const MAX_LOGO = 512 * 1024;

/** The uploaded picture's bytes, if it is a PNG, JPEG or WebP. */
function uploadedLogo(e: ScheduleEditIn): Uint8Array {
  let bytes: Uint8Array;
  try {
    bytes = fromBase64(String(e.logo_upload?.base64 || ""));
  } catch {
    throw new HttpError(400, "The badge did not arrive whole.");
  }
  if (!bytes.length) throw new HttpError(400, "Which picture?");
  if (bytes.length > MAX_LOGO) throw new HttpError(413, "That picture is too large.");
  const png = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8;
  const webp = String.fromCharCode(...bytes.subarray(0, 4)) === "RIFF" && String.fromCharCode(...bytes.subarray(8, 12)) === "WEBP";
  if (!png && !jpeg && !webp) throw new HttpError(400, "The badge must be a PNG, JPEG or WebP picture.");
  return bytes;
}

function text(v: unknown, max: number): string | null {
  if (v == null) return null;
  const s = String(v).trim();
  if (s.length > max) throw new HttpError(400, "Too long.");
  return s || null;
}

/** Leave a change for VME. `by` is an email, or "phone". */
export async function queueScheduleEdit(env: Env, team: string, e: ScheduleEditIn, by: string): Promise<number> {
  const action = e.action;
  if (action !== "add" && action !== "update" && action !== "delete") throw new HttpError(400, "Unknown action.");
  const key = text(e.key, 300);
  const tournament = text(e.tournament, 120);
  const date = text(e.date, 10);
  const time = text(e.time, 5);
  const opponent = text(e.opponent, 120);
  const club = text(e.club, 64);
  const color = text(e.color, 7);
  const logo = text(e.logo, 80);
  if (logo && logo !== "upload" && !(logo.startsWith("club:") && CLUB.test(logo.slice(5)))) {
    throw new HttpError(400, "Unknown badge.");
  }
  const upload = logo === "upload" ? uploadedLogo(e) : null;
  if (action !== "add" && (!key || !KEY.test(key))) throw new HttpError(400, "Which match?");
  // With a club the opponent's name can be left to VME (the club's).
  if (action === "add" && (!tournament || !(opponent || club) || !date)) {
    throw new HttpError(400, "A new match needs a tournament, a date and an opponent.");
  }
  if (date && !DATE.test(date)) throw new HttpError(400, "Date must be YYYY-MM-DD.");
  if (time && !TIME.test(time)) throw new HttpError(400, "Time must be HH:MM.");
  if (club && !CLUB.test(club)) throw new HttpError(400, "Unknown club.");
  if (color && !COLOR.test(color)) throw new HttpError(400, "Colour must be #rrggbb.");
  const now = Date.now();
  if (logo) {
    // Needs the logo column (migrations/2026-12-badges.sql).
    const row = await env.DB.prepare(
      `INSERT INTO schedule_edits (team, action, key, tournament, date, time, opponent, club, color, logo, submitted_by, submitted_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`
    )
      .bind(team, action, key, tournament, date, time, opponent, club, color?.toLowerCase() ?? null, logo, by, now)
      .first<{ id: number }>();
    if (upload) {
      await env.DB.prepare("INSERT OR REPLACE INTO images (key, mime, data, updated_at) VALUES (?, ?, ?, ?)")
        .bind(pendingLogoKey(row!.id), "application/octet-stream", upload, now)
        .run();
    }
    return row!.id;
  }
  if (club || color) {
    const row = await env.DB.prepare(
      `INSERT INTO schedule_edits (team, action, key, tournament, date, time, opponent, club, color, submitted_by, submitted_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`
    )
      .bind(team, action, key, tournament, date, time, opponent, club, color?.toLowerCase() ?? null, by, now)
      .first<{ id: number }>();
    return row!.id;
  }
  // Without them, the columns a database not yet migrated lacks
  // (migrations/2026-11-clubs.sql) aren't named.
  const row = await env.DB.prepare(
    `INSERT INTO schedule_edits (team, action, key, tournament, date, time, opponent, submitted_by, submitted_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`
  )
    .bind(team, action, key, tournament, date, time, opponent, by, now)
    .first<{ id: number }>();
  return row!.id;
}

/** Changes waiting for VME: one team's, or (for VME and the phone) all.
 *  `withLogos` (VME's sync only): an uploaded badge rides along as
 *  `logo_data`, base64. */
export async function pendingSchedule(
  env: Env,
  team?: string,
  withLogos = false
): Promise<(ScheduleChange & { team: string; logo_data?: string | null })[]> {
  const q = team
    ? env.DB.prepare("SELECT * FROM schedule_edits WHERE team = ? ORDER BY id").bind(team)
    : env.DB.prepare("SELECT * FROM schedule_edits ORDER BY id");
  const rows: (ScheduleChange & { team: string; logo_data?: string | null })[] = (
    await q.all<ScheduleChange & { team: string }>()
  ).results;
  if (withLogos) {
    for (const r of rows) {
      if (r.logo !== "upload") continue;
      const img = await env.DB.prepare("SELECT data FROM images WHERE key = ?").bind(pendingLogoKey(r.id)).first<{ data: unknown }>();
      r.logo_data = img ? toBase64(blobBytes(img.data)) : null;
    }
  }
  return rows;
}

export async function ackSchedule(env: Env, ids: unknown[]): Promise<void> {
  const clean = ids.map(Number).filter(Number.isInteger);
  if (!clean.length) return;
  await env.DB.batch(
    clean.flatMap((id) => [
      env.DB.prepare("DELETE FROM schedule_edits WHERE id = ?").bind(id),
      // Its uploaded badge, if any: VME has it now.
      env.DB.prepare("DELETE FROM images WHERE key = ?").bind(pendingLogoKey(id)),
    ])
  );
}

export interface LiveIn {
  team?: string;
  /** The phone may send its score with a heartbeat too (see ScoreIn). */
  score?: unknown;
  date?: string | null;
  id?: string;
  match_key?: string | null;
  opponent?: string;
  title?: string;
  url?: string;
  live?: boolean;
}

/** The phone saying a stream started, is still going, or stopped. */
/** The phone's thumbnail of a live stream, in `images`. Not under
 *  img/, which every VME publish replaces wholesale. */
export const liveThumbKey = (team: string, id: string) => `live/${team}/${id}`;
/** A phone match slug: also a path segment of the image key. */
const LIVE_ID = /^[A-Za-z0-9._-]{1,200}$/;
const MAX_THUMB = 300 * 1024;

/** Store the phone's JPEG for a stream (body: the JPEG itself). */
export async function putLiveThumb(env: Env, team: string, id: string, request: Request): Promise<void> {
  if (!LIVE_ID.test(id)) throw new HttpError(400, "Which match?");
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.length > MAX_THUMB) throw new HttpError(413, "Thumbnail too large.");
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new HttpError(400, "A JPEG, please.");
  await env.DB.prepare("INSERT OR REPLACE INTO images (key, mime, data, updated_at) VALUES (?, ?, ?, ?)")
    .bind(liveThumbKey(team, id), "image/jpeg", bytes, Date.now())
    .run();
}

export async function reportLive(env: Env, b: LiveIn): Promise<void> {
  const team = text(b.team, 120);
  const id = text(b.id, 200);
  if (!team || !id) throw new HttpError(400, "Which team and match?");
  const now = Date.now();
  if (!b.live) {
    await env.DB.prepare("UPDATE live SET ended_at = ?, updated_at = ? WHERE team = ? AND id = ?")
      .bind(now, now, team, id)
      .run();
    // Its thumbnail is only shown while it is on.
    await env.DB.prepare("DELETE FROM images WHERE key = ?").bind(liveThumbKey(team, id)).run();
    return;
  }
  const url = text(b.url, 500);
  // Only a YouTube watch link: it is put on a page for families to tap.
  if (!url || !/^https:\/\/(www\.)?(youtube\.com|youtu\.be)\//.test(url)) throw new HttpError(400, "A YouTube link, please.");
  const key = text(b.match_key, 300);
  await env.DB.prepare(
    `INSERT INTO live (team, id, match_key, opponent, title, url, started_at, updated_at, ended_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)
     ON CONFLICT (team, id) DO UPDATE SET
       match_key = excluded.match_key, opponent = excluded.opponent, title = excluded.title,
       url = excluded.url, updated_at = excluded.updated_at, ended_at = NULL,
       -- A stream that had stopped and starts again is a new start.
       started_at = CASE WHEN live.ended_at IS NULL AND live.updated_at > ? THEN live.started_at ELSE excluded.started_at END`
  )
    .bind(team, id, key && KEY.test(key) ? key : null, text(b.opponent, 120) ?? "", text(b.title, 200) ?? "", url, now, now, now - STALE_MS)
    .run();
}

/** Streams on now: one team's, or every team's. */
export async function liveNow(env: Env, team?: string): Promise<LiveStream[]> {
  const since = Date.now() - STALE_MS;
  const sql = `SELECT team, id, match_key, opponent, title, url, started_at,
                      EXISTS (SELECT 1 FROM images i WHERE i.key = 'live/' || live.team || '/' || live.id) AS has_thumb
                 FROM live
               WHERE ended_at IS NULL AND updated_at > ?${team ? " AND team = ?" : ""} ORDER BY started_at`;
  const q = team ? env.DB.prepare(sql).bind(since, team) : env.DB.prepare(sql).bind(since);
  return (await q.all<LiveStream & { has_thumb: number }>()).results.map(({ has_thumb, ...s }) => ({
    ...s,
    thumb: has_thumb ? liveThumbKey(s.team, s.id) : null,
  }));
}

export interface PhoneScore {
  home_sets: number;
  away_sets: number;
  sets: [number, number][];
  home: number;
  away: number;
  ended: boolean;
}

export interface ScoreIn {
  team?: string;
  id?: string;
  match_key?: string | null;
  opponent?: string;
  date?: string | null;
  score?: unknown;
}

const n = (v: unknown) => (Number.isInteger(v) && (v as number) >= 0 && (v as number) < 100 ? (v as number) : null);

function cleanScore(s: unknown): PhoneScore | null {
  if (!s || typeof s !== "object") return null;
  const o = s as Record<string, unknown>;
  const sets = Array.isArray(o.sets) ? o.sets : [];
  if (sets.length > 7) return null;
  const pairs: [number, number][] = [];
  for (const p of sets) {
    if (!Array.isArray(p) || p.length !== 2 || n(p[0]) === null || n(p[1]) === null) return null;
    pairs.push([p[0], p[1]]);
  }
  const hs = n(o.home_sets), as = n(o.away_sets), h = n(o.home ?? 0), a = n(o.away ?? 0);
  if (hs === null || as === null || h === null || a === null) return null;
  return { home_sets: hs, away_sets: as, sets: pairs, home: h, away: a, ended: o.ended === true };
}

/** The phone's latest score for one of its matches. */
export async function reportScore(env: Env, b: ScoreIn): Promise<void> {
  const team = text(b.team, 120);
  const id = text(b.id, 200);
  if (!team || !id) throw new HttpError(400, "Which team and match?");
  const score = cleanScore(b.score);
  if (!score) throw new HttpError(400, "Bad score.");
  const key = text(b.match_key, 300);
  const date = text(b.date, 10);
  await env.DB.prepare(
    `INSERT OR REPLACE INTO phone_scores (team, id, match_key, opponent, date, score, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(team, id, key && KEY.test(key) ? key : null, text(b.opponent, 120) ?? "", date && DATE.test(date) ? date : null, JSON.stringify(score), Date.now())
    .run();
}

/** Match key -> the phone's latest score for it (matches the phone knows VME's key for). */
export async function phoneScores(env: Env, team: string): Promise<Map<string, PhoneScore>> {
  const rows = await env.DB.prepare(
    "SELECT match_key, score FROM phone_scores WHERE team = ? AND match_key IS NOT NULL ORDER BY updated_at"
  )
    .bind(team)
    .all<{ match_key: string; score: string }>();
  return new Map(rows.results.map((r) => [r.match_key, JSON.parse(r.score) as PhoneScore]));
}

/** Match key -> the YouTube link of its latest stream, live or over. */
export async function streamLinks(env: Env, team: string): Promise<Map<string, string>> {
  const rows = await env.DB.prepare(
    "SELECT match_key, url FROM live WHERE team = ? AND match_key IS NOT NULL ORDER BY started_at"
  )
    .bind(team)
    .all<{ match_key: string; url: string }>();
  return new Map(rows.results.map((r) => [r.match_key, r.url]));
}
