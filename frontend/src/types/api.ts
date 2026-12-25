export interface PlayerDto {
  name: string;
  number: number;
  short_name?: string | null;
  profile_pic_path?: string | null;
}

export interface YouTubeConfigDto {
  privacy_status: "private" | "unlisted" | "public";
  playlist_id?: string | null;
  title_template?: string | null;
  description_template?: string | null;
  /** Player-reel upload templates. Extra placeholders: {player},
   *  {player_number}, {player_name}, {clip_count}, {chapters}. */
  reel_title_template?: string | null;
  reel_description_template?: string | null;
  /** Condensed-render upload templates (plays only). Same placeholders
   *  as the match templates; separate so one match's full and condensed
   *  videos don't end up identically named. */
  condensed_title_template?: string | null;
  condensed_description_template?: string | null;
}

/** Team-level render-output naming templates. Slashes in a template
 *  create subfolders inside the match's renders/ dir. All fields
 *  optional - empty means "use server default". */
export interface NamingConfigDto {
  /** Filename for full / preview renders. Default:
   *  `{label}_{timestamp}.mp4` */
  full_render_template?: string | null;
  /** Path (relative to renders/) for one per-event highlight clip.
   *  Default: `highlights/{team}/{player}/{action}/
   *           {date}_vs_{opponent}_{match_timestamp}_{action}.mp4` */
  highlight_template?: string | null;
  /** Path (relative to renders/) for one FocusIn/Out clip. Default:
   *  `focused/{team}/{player}/
   *   {date}_vs_{opponent}_{start_timestamp}-{end_timestamp}.mp4` */
  focused_template?: string | null;
  /** Player reels: one file per player (all of their plays). */
  reel_template?: string | null;
}

/** Per-team editing defaults (`roster.json -> editing`). */
export interface EditingConfigDto {
  /** A serve this many seconds after the previous event is dead space. */
  dead_space_seconds: number;
  /** Footage kept after the event before a dead-space cut. */
  dead_space_keep_after_seconds: number;
  /** Footage kept before the serve that ends it. */
  dead_space_keep_before_seconds: number;
}

export interface MediaServerConfigDto {
  /** Folder ON THE SERVER that a media server (Jellyfin, Plex, ...)
   *  plays from. Empty/null = the copy button stays hidden. */
  path?: string | null;
  /** Base name (no extension) for copied files. Same placeholders as
   *  the YouTube templates. Default:
   *  `{date}.{tournament_abbr}.M{match_index}.{opponent}` */
  filename_template?: string | null;
}

export interface RosterDto {
  team_name?: string | null;
  team_color?: string | null;
  /** Logo filename relative to the roster's own folder (team dir, or the
   *  match dir for an opponent roster). Managed by the /logo endpoints -
   *  omit it in a PUT/PATCH to leave the uploaded file untouched. */
  team_logo_path?: string | null;
  /** Team-level YouTube upload defaults. Optional on input - the server
   *  preserves any previously-saved settings when omitted. */
  youtube?: YouTubeConfigDto | null;
  upload?: UploadConfigDto | null;
  /** Team-level render-output naming templates. Optional - omitted
   *  block leaves previously-saved values intact. */
  naming?: NamingConfigDto | null;
  /** Media-server publishing target. Optional - omitted block leaves
   *  previously-saved values intact. */
  media_server?: MediaServerConfigDto | null;
  /** Editing defaults. Optional - omitted leaves the saved values. */
  editing?: EditingConfigDto | null;
  players: PlayerDto[];
}

export interface TournamentInfoDto {
  abbreviation?: string | null;
  full_name?: string | null;
}

/** One row of the stats table: a player, or the team total. */
export interface StatsLineDto {
  number: number | null;
  name: string;
  /** Event type -> count. */
  events: Record<string, number>;
  /** Rallies served (ending in a point), and how many of those we won. */
  serves: number;
  serves_won: number;
  /** Plays in the player's reel: every credited event, with those close
   *  together (a dig and the kill it set up) counted once. */
  plays: number;
}

export interface StatsDto {
  matches: number;
  /** Event types that occur, in display order. */
  columns: string[];
  players: StatsLineDto[];
  total: StatsLineDto;
}

/** What a stats table covers: a team, one of its tournaments, or a match. */
export interface StatsScope {
  team: string;
  tournament?: string;
  date?: string;
  match?: string;
}

/** One player in the season reels panel. */
export interface SeasonPlayerDto {
  number: number;
  /** "#8 Kate G". */
  label: string;
  /** Plays across every match with footage, and in how many matches. */
  plays: number;
  matches: number;
  /** Set while a season render for them is in the queue. */
  job_state: "queued" | "rendering" | null;
}

export interface SeasonReelFileDto {
  /** Relative to the team's season reels folder: `<NN>_<player>/<file>`. */
  filename: string;
  number: number | null;
  label: string;
  size_bytes: number;
  created_at: number;
  /** Still being written by a running job. */
  rendering: boolean;
  has_thumbnail: boolean;
  /** Matches in the reel. */
  matches: number;
  onedrive_url: string | null;
  onedrive_uploaded_at: number | null;
  upload_state: "queued" | "uploading" | null;
}

export interface SeasonReelsDto {
  players: SeasonPlayerDto[];
  files: SeasonReelFileDto[];
  /** Matches with plays whose footage is gone, so they can't be rendered. */
  no_footage: string[];
}

/** Disk use of one match folder. Footage counts the clips and their
 *  preview proxies; "other" is match.json and the opponent logo. */
export interface MatchStorageDto {
  tournament: string;
  date: string;
  match: string;
  opponent: string;
  match_index: number | null;
  footage_bytes: number;
  footage_files: number;
  renders_bytes: number;
  renders_files: number;
  other_bytes: number;
  /** A full (not condensed) render exists. */
  has_full_render: boolean;
  /** A job for this match is queued or running; cleanup skips it. */
  busy: boolean;
}

export interface StorageDto {
  matches: MatchStorageDto[];
  total: { footage_bytes: number; renders_bytes: number; other_bytes: number };
  disk_free_bytes: number | null;
}

/** What to delete: the clips and their proxies, the renders, or both. */
export interface StorageCleanupIn {
  footage?: boolean;
  renders?: boolean;
}

export interface StorageCleanupDto {
  freed_bytes: number;
  matches: number;
  /** Matches left alone, each with the reason. */
  skipped: string[];
}

export interface TeamSummary {
  name: string;
  has_roster: boolean;
  tournament_count: number;
}

export interface TournamentSummary {
  team: string;
  name: string;
  match_count: number;
}

export interface MatchSummary {
  team: string;
  tournament: string;
  /** Date folder under the tournament. Also the canonical date string. */
  date: string;
  /** Match folder leaf (URL identifier), e.g. "03_North_Vipers". */
  name: string;
  /** 1-based match order on this date. Null for legacy unnumbered folders. */
  match_index: number | null;
  opponent: string;
  clip_count: number;
  has_match_json: boolean;
  has_video: boolean;
  /** Scheduled start, "HH:MM" local; null when not known. */
  start_time?: string | null;
  /** Footage or events exist; false = only on the schedule so far. */
  played?: boolean;
}

/** A match on the schedule, not played yet (GET /teams/{team}/upcoming). */
export interface UpcomingMatchDto {
  key: string;
  tournament: string;
  tournament_name: string;
  date: string;
  time: string | null;
  index: number | null;
  opponent: string;
}

/** An opponent the team has played, and the match that knows them best
 *  (roster, colour, badge). Passed back as `opponent_from` when
 *  creating a match, to reuse them. */
export interface OpponentDto {
  name: string;
  team_color: string | null;
  has_logo: boolean;
  player_count: number;
  tournament: string;
  date: string;
  match: string;
}

/** A club or school the opponents come from, set up ahead of time:
 *  picking it on a new match fills in the name, colour and badge. */
export interface ClubDto {
  id: string;
  name: string;
  /** The first is the club's main colour. */
  colors: string[];
  has_logo: boolean;
  /** Narrows the online search for the badge: a city, a state, the website. */
  hint: string;
}

/** A badge found online (POST /club-lookup), to be fetched by id. */
export interface LookupCandidate {
  id: string;
  /** Where the image is, to show; VME fetches it by `id` only. */
  url: string | null;
  source: string;
  title: string;
  /** The page it was found on (an article, the club's site), if any. */
  page: string | null;
}

/** Importing a schedule from an AES event (api/aes_import.py). */
export interface AesLook {
  event: { key: string; name: string };
  divisions: { id: number; name: string }[];
  division: number | null;
  teams: { id: number; name: string; club: string | null }[];
  suggested_team: number | null;
}

export interface AesEventMatch {
  id: string;
  date: string;
  time: string | null;
  court: string | null;
  opponent: string;
  opponent_club: string | null;
  pool: string | null;
}

export interface AesPlan {
  team: string;
  event: { key: string; name: string };
  tournament: string;
  tournament_exists: boolean;
  matches: {
    match: AesEventMatch;
    action: "new" | "update" | "same" | "played";
    key: string | null;
    changes: string[];
    club: string | null;
  }[];
  clubs: { name: string; club_id: string | null; club_name: string | null; score: number }[];
}

export interface AesApplied {
  added: string[];
  updated: string[];
  clubs_created: string[];
}

export interface LookupResult {
  query: string;
  candidates: LookupCandidate[];
  colors: { hex: string; source: string }[];
  notes: string[];
}

/** How a found badge is cleaned up; it always comes out as RGBA PNG. */
export interface LogoCleanup {
  remove_bg: boolean;
  tolerance: number;
  holes: boolean;
  trim: boolean;
  square: boolean;
}

export interface ClipDto {
  id: string;
  filename: string;
  frame_count: number;
  fps: number;
  width: number;
  height: number;
  /** Unix timestamp (UTC seconds) when the recording started. May be null
   *  for legacy clips that haven't been re-probed. */
  start_recording_time: number | null;
}

export interface GameStateDto {
  home_score: number;
  away_score: number;
  home_sets: number;
  away_sets: number;
  serving_team: "home" | "away" | null;
  /** Home jerseys that are liberos at this point: the match's own list
   *  until a `liberos` event changes it. Absent from an older backend. */
  liberos?: number[];
  /** Position number (1-6) -> player jersey number, or null when empty. */
  home_positions: Record<number, number | null>;
  away_positions: Record<number, number | null>;
  game_started: boolean;
  game_ended: boolean;
  in_cut_region: boolean;
  ball_served_since_last_score: boolean;
}

export interface EventDto {
  type: string;
  id: number;
  payload: Record<string, unknown>;
  global_frame: number | null;
  /** Wall-clock moment of the event, Unix milliseconds. Null when this
   *  match's clips carry no recording times, and on clip transitions.
   *  The server keeps it in step with `global_frame`. */
  at_ms: number | null;
  /** Server-computed game state snapshot AFTER this event. Null for ClipTransition. */
  state: GameStateDto | null;
}

export interface MatchDto {
  team: string;
  tournament: string;
  date: string;
  /** Match folder leaf (URL identifier). */
  name: string;
  /** 1-based match order on this date. */
  match_index: number | null;
  opponent: string;
  fps: number;
  clips: ClipDto[];
  events: EventDto[];
  home_roster: RosterDto;
  opponent_roster: RosterDto;
  /** Home jersey numbers designated libero for this match (back row
   *  only). The controls panel sends one off automatically when a
   *  rotation carries them to P4. Per match - it changes between
   *  tournaments - so it is set from the match editor, not the roster.
   *
   *  Optional because the frontend deploys on build while the backend
   *  waits on a service restart: between the two, a running server
   *  answers without this field. Read it through the `liberos`
   *  fallback in ControlsPanel, never directly. */
  liberos?: number[];
  /** Player-reel padding around a tagged action, in seconds. `null`
   *  means this match uses the server defaults below. */
  reel_lead_seconds: number | null;
  reel_tail_seconds: number | null;
  /** The defaults in force, so the UI can show them as placeholders
   *  instead of hardcoding numbers that live on the backend. */
  reel_lead_default: number;
  reel_tail_default: number;
  /** Where the timeline was left: zoom factor, and the frame at its left
   *  edge. Stored on the match, so it survives a reload and follows the
   *  match between machines. */
  timeline_zoom: number;
  timeline_anchor_frame: number;
  /** Where the playhead was left, as a global frame. */
  playhead_frame: number;
  /** Scoreboard drawn with the away team on the left. */
  sides_swapped: boolean;
  /** Scheduled start, "HH:MM" local on `date`. */
  start_time?: string | null;
  /** The team's editing defaults - here because `home_roster` comes
   *  without its admin blocks. */
  editing: EditingConfigDto;
}

/** Which engine uploads what, per team. */
export interface UploadConfigDto {
  match_destination: "youtube" | "onedrive";
  reel_destination: "youtube" | "onedrive";
  onedrive_folder?: string | null;
  /** Filename without extension; empty keeps the render's own name. */
  onedrive_match_name?: string | null;
  onedrive_reel_name?: string | null;
  onedrive_share_links: boolean;
}

/** One upload account the server can act as. */
export interface AuthStatusDto {
  provider: string;
  connected: boolean;
  /** Scopes the saved grant actually carries, read from the token file. */
  scopes: string[];
  client: { present: boolean; kind: "web" | "installed" | null };
  /** The callback that must be registered with the provider. */
  redirect_uri: string;
  reason: string;
}

export interface RenderJobDto {
  id: string;
  team: string;
  tournament: string;
  date: string;
  match: string;
  label: string;
  /** What sort of render this job represents.
   *  - "full"               whole match, one output
   *  - "preview"            window around `playhead_frame`, one output
   *  - "highlights"         one mp4 per highlight (rally bounds)
   *  - "focused_highlights" one mp4 per FocusIn/FocusOut span
   *  - "condensed"          whole match, plays only (serve -> point)
   *  - "player_reels"       one file per player, all of their plays
   *                         concatenated, with a chapter sidecar
   *  - "season_reel"        one player's plays from every match; a
   *                         team-level job (no tournament/date/match)
   *  - "season_reel_upload" a season reel to OneDrive */
  kind:
    | "full"
    | "condensed"
    | "preview"
    | "highlights"
    | "focused_highlights"
    | "player_reels"
    | "youtube_upload"
    | "media_server_copy"
    | "season_reel"
    | "season_reel_upload";
  /** Render parameters captured at enqueue time. */
  playhead_frame: number | null;
  seconds_around: number | null;
  /** Display helpers - filled by the backend so the queue UI doesn't need
   *  to refetch each match.json. */
  opponent: string;
  match_index: number | null;
  /** Immediate jobs (previews) bypass the queue and run right away. */
  immediate: boolean;
  status: "pending" | "running" | "done" | "failed" | "cancelled";
  percent: number;
  phase: string;
  message: string;
  output_filename: string | null;
  error: string | null;
  created_at: number;
  started_at: number | null;
  finished_at: number | null;
  cancel_requested: boolean;
}

/** Aggregate state of the global render queue. */
/** The independent worker lanes. "upload" is YouTube's; the name
 *  predates OneDrive and is what the API calls it. */
export type QueueLane = "render" | "upload" | "onedrive";

export interface QueueLaneStateDto {
  /** True when this lane's dispatcher is processing its pending jobs. */
  active: boolean;
  pending: number;
  running: number;
  total: number;
}

export interface QueueStateDto {
  /**
   * The RENDER lane's active flag, not an aggregate - uploads run in a
   * separate lane that can be on while rendering is off.
   */
  active: boolean;
  /** Counts across every lane. */
  pending: number;
  running: number;
  total: number;
  /** Partial: a server that predates a lane simply does not report it,
   *  and a missing lane must read as "nothing there", not crash. */
  lanes: Partial<Record<QueueLane, QueueLaneStateDto>>;
}

export interface RenderFileDto {
  filename: string;
  size_bytes: number;
  /** Unix seconds; file mtime, used as creation proxy. */
  created_at: number;
}

/** A full-match render listed on the team dashboard, with optional
 *  YouTube upload state read from the per-render sidecar. */
export interface FullRenderDto {
  /** Where a future upload of this file would go, from the team's
   *  config and this file's kind. Drives the button label. */
  upload_destination: "youtube" | "onedrive";
  /** Set once a OneDrive upload has been recorded. The URL is the
   *  anonymous share link when the drive allowed one, else the
   *  signed-in webUrl. */
  onedrive_item_id?: string | null;
  onedrive_uploaded_at?: number | null;
  onedrive_url?: string | null;
  /** Whether OneDrive took VME's custom thumbnail. `thumbnail_synced`
   *  is the YouTube answer and is always false for a OneDrive row. */
  onedrive_thumbnail_set?: boolean;
  team: string;
  tournament: string;
  date: string;
  match: string;
  filename: string;
  size_bytes: number;
  created_at: number;
  opponent: string;
  match_index: number | null;
  /** "full" = whole match, "condensed" = the plays only, "reel" = one
   *  player's reel. */
  kind?: "full" | "condensed" | "reel";
  /** For reels: the player the reel belongs to, e.g. "#8 Kate G". */
  player_label?: string;
  /** A render job is writing this file right now - the renderer writes
   *  straight to the final name, so it is already in the listing. */
  rendering?: boolean;
  /** A generated `<file>.thumbnail.jpg` exists next to the render. */
  has_thumbnail?: boolean;
  thumbnail_synced?: boolean;
  youtube_video_id?: string | null;
  youtube_uploaded_at?: number | null;
  /** privacyStatus YouTube actually applied (read back from the upload
   *  response). When this differs from `youtube_requested_privacy_status`
   *  the upload was silently downgraded - most often because the OAuth
   *  client is in Google Cloud Console's "Testing" publishing state. */
  youtube_privacy_status?: string | null;
  youtube_requested_privacy_status?: string | null;
  /** Live state of an outstanding upload job for this file: "queued"
   *  (waiting for the render queue), "uploading", or "waiting" (parked
   *  until the daily quota resets or YouTube stops throttling). Absent
   *  when nothing is outstanding. */
  upload_state?: "queued" | "uploading" | "waiting" | null;
  /** The upload job's own message, so a row can say why it's waiting. */
  upload_detail?: string;
  /** A local thumbnail YouTube hasn't accepted, still being retried by
   *  the background worker. */
  thumbnail_pending?: boolean;
  /** Same, but the worker gave up - needs a manual re-push. */
  thumbnail_refused?: boolean;
}

/** Whether the backend can upload to YouTube right now.
 *  `configured=false` => UI disables the upload button and shows
 *  `reason` as a tooltip. */
/** Today's YouTube Data API spend. `videos.insert` costs 1600 of a
 *  default project's 10000 units/day, so `uploads_remaining` is the
 *  number that matters: it is usually 6 at the start of a day. */
export interface YouTubeQuotaDto {
  day: string;
  spent: number;
  limit: number;
  remaining: number;
  seconds_until_reset: number;
  uploads_today: number;
  /** Videos that still fit in today's API units - forced to 0 while
   *  `uploads_blocked`, since quota you can't spend isn't capacity. */
  uploads_remaining: number;
  /** Unix time until which YouTube is expected to keep refusing NEW
   *  VIDEOS on this channel (a separate ceiling from the API quota:
   *  400 `uploadLimitExceeded`, undocumented, clears as earlier
   *  uploads age out). 0 when no refusal has been seen. */
  upload_limit_until?: number;
  uploads_blocked?: boolean;
}

export interface YouTubeStatusDto {
  configured: boolean;
  reason: string;
  has_client_secret: boolean;
  has_token: boolean;
  library_installed: boolean;
  quota?: YouTubeQuotaDto;
}

export interface AutoCutsResultDto {
  match: MatchDto;
  added: number;
  skipped_existing: number;
  skipped_missing_time: number;
  skipped_too_short: number;
  added_set_ends: number;
  /** GameStart / GameEnd lifecycle events inserted by the run (0 or 1 each). */
  added_game_start: number;
  added_game_end: number;
  skipped_too_close: number;
}

export type Team = "home" | "away";

export const EVENT_TYPES = [
  "game_start",
  "game_end",
  "set_end",
  "first_serve",
  "ball_served",
  "score",
  "score_correction",
  "kill",
  "ace",
  "assist",
  "block",
  "block_point",
  "dive",
  "dig",
  "perfect_pass",
  "positive_attack",
  "highlight",
  "substitution",
  "libero_rotation",
  "liberos",
  "rotation",
  "replay",
  "cut_start",
  "cut_end",
  // Tagged on the phone; cut from the render like a cut_start/cut_end
  // pair (see components/cutTypes.ts).
  "timeout_start",
  "timeout_end",
  "clip_transition",
  "message",
  "focus_in",
  "focus_out",
] as const;

export type EventType = (typeof EVENT_TYPES)[number];

/** Someone on the public site asking to be a team's player or coach. */
export interface SiteRequestDto {
  id: number;
  email: string;
  team: string;
  team_name: string;
  role: "player" | "coach";
  number: number | null;
  player_name: string;
  note: string;
  requested_at: number;
}

export interface SiteRequestsDto {
  requests: SiteRequestDto[];
  last_sync: number | null;
  error: string | null;
}
