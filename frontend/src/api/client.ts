import type {
  AesApplied,
  AesLook,
  AesPlan,
  AuthStatusDto,
  AutoCutsResultDto,
  ClipDto,
  ClubDto,
  LogoCleanup,
  LookupResult,
  EventDto,
  FullRenderDto,
  MatchDto,
  MatchSummary,
  UpcomingMatchDto,
  OpponentDto,
  QueueLane,
  QueueStateDto,
  RenderFileDto,
  RenderJobDto,
  RosterDto,
  SeasonReelFileDto,
  SeasonReelsDto,
  SiteRequestsDto,
  StatsDto,
  StatsScope,
  StorageCleanupDto,
  StorageCleanupIn,
  StorageDto,
  TeamSummary,
  TournamentInfoDto,
  TournamentSummary,
  YouTubeStatusDto,
} from "../types/api";

// import.meta.env.BASE_URL is "/" in dev and "/vme/" in production builds.
// API calls go to <BASE_URL>api/... so they sit alongside the SPA assets.
const BASE = `${import.meta.env.BASE_URL.replace(/\/$/, "")}/api`;

async function fetchJson<T>(path: string, init?: RequestInit): Promise<T> {
  // A FormData body must carry the browser's OWN Content-Type, because
  // that is what holds the multipart boundary. Setting
  // application/json over it leaves the server unable to find any
  // parts, which surfaces as a 422 that reads like the endpoint
  // rejecting the file rather than a header problem.
  const isForm =
    typeof FormData !== "undefined" && init?.body instanceof FormData;
  const headers = isForm
    ? { ...(init?.headers || {}) }
    : { "Content-Type": "application/json", ...(init?.headers || {}) };
  // `...init` first: spreading it after `headers` would replace the
  // merged object wholesale with the caller's own, silently dropping
  // the content type for anyone who passes a header of their own.
  // Retried only where a retry cannot do damage: a request that never
  // arrived, or a proxy saying it could not reach the app. Anything the
  // app itself answered - including a 500 - is reported as-is, because
  // a handler that got far enough to fail may also have got far enough
  // to save, and repeating it would duplicate the event.
  //
  // A body-carrying method is never retried here for the same reason;
  // creating an event retries at the caller, where it can first ask the
  // server whether the last attempt landed (see `createWithRetry`).
  const method = (init?.method ?? "GET").toUpperCase();
  const retriable = method === "GET" || method === "HEAD";
  let lastErr: unknown = null;
  for (let attempt = 0; attempt < (retriable ? 3 : 1); attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, 200 * attempt));
    let res: Response;
    try {
      res = await fetch(`${BASE}${path}`, { ...init, headers });
    } catch (e) {
      // `fetch` rejects only when the request did not complete - dropped
      // wifi, a closed socket - so nothing was processed.
      lastErr = e;
      continue;
    }
    if (!res.ok) {
      const text = await res.text();
      const err = new Error(`${res.status} ${res.statusText}: ${text}`);
      // 502/503/504 come from the proxy in front of the app, so the app
      // never saw the request; 408 is the request itself timing out.
      if (retriable && [408, 502, 503, 504].includes(res.status)) {
        lastErr = err;
        continue;
      }
      throw err;
    }
    return res.json() as Promise<T>;
  }
  throw lastErr ?? new Error(`${method} ${path} failed`);
}

const enc = encodeURIComponent;

/** Encode a path segment-by-segment so `/` separators stay literal.
 *  `encodeURIComponent` would turn them into `%2F`, which FastAPI's
 *  `{path}` converter does NOT decode back to a slash - so download
 *  / delete on nested render files (`highlights/.../foo.mp4`) would 404.
 */
function encPath(p: string): string {
  return p.split("/").map(encodeURIComponent).join("/");
}
// All match-scoped routes share this prefix. Match identity is now
// (team, tournament, date, match), so the URL carries a `/dates/<date>/`
// segment between the tournament and the match.
const matchBase = (
  team: string,
  tournament: string,
  date: string,
  match: string
) =>
  `/teams/${enc(team)}/tournaments/${enc(tournament)}` +
  `/dates/${enc(date)}/matches/${enc(match)}`;

export const api = {
  // ---- Player stats -------------------------------------------------------
  async getStats(scope: StatsScope): Promise<StatsDto> {
    const { team, tournament, date, match } = scope;
    const base =
      tournament && date && match
        ? matchBase(team, tournament, date, match)
        : tournament
          ? `/teams/${enc(team)}/tournaments/${enc(tournament)}`
          : `/teams/${enc(team)}`;
    return fetchJson<StatsDto>(`${base}/stats`);
  },

  // ---- Public site --------------------------------------------------------
  async siteStatus(): Promise<{ configured: boolean; url: string | null }> {
    return fetchJson(`/site/status`);
  },
  async publishSite(): Promise<{ docs: number; images: number; url: string }> {
    return fetchJson(`/site/publish`, { method: "POST" });
  },
  async siteRequests(): Promise<SiteRequestsDto> {
    return fetchJson(`/site/requests`);
  },
  async decideSiteRequest(id: number, action: "approve" | "decline"): Promise<SiteRequestsDto> {
    return fetchJson(`/site/requests/${id}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action }),
    });
  },

  // ---- Season reels -------------------------------------------------------
  async listSeasonReels(team: string): Promise<SeasonReelsDto> {
    return fetchJson<SeasonReelsDto>(`/teams/${enc(team)}/season-reels`);
  },
  /** Finished season reels only - cheap, for the renders list to poll. */
  async listSeasonReelFiles(team: string): Promise<SeasonReelFileDto[]> {
    return fetchJson<SeasonReelFileDto[]>(`/teams/${enc(team)}/season-reels/files`);
  },
  async renderSeasonReel(team: string, jersey: number): Promise<RenderJobDto> {
    return fetchJson<RenderJobDto>(`/teams/${enc(team)}/season-reels`, {
      method: "POST",
      body: JSON.stringify({ jersey }),
    });
  },
  async uploadSeasonReel(team: string, filename: string): Promise<RenderJobDto> {
    return fetchJson<RenderJobDto>(`/teams/${enc(team)}/season-reels/upload`, {
      method: "POST",
      body: JSON.stringify({ filename }),
    });
  },
  async deleteSeasonReel(team: string, filename: string): Promise<void> {
    await fetchJson<unknown>(
      `/teams/${enc(team)}/season-reels/files/${encPath(filename)}`,
      { method: "DELETE" }
    );
  },
  seasonReelUrl(team: string, filename: string, inline = false): string {
    return (
      `${BASE}/teams/${enc(team)}/season-reels/files/${encPath(filename)}` +
      (inline ? "?inline=1" : "")
    );
  },
  seasonReelThumbnailUrl(team: string, filename: string): string {
    return `${BASE}/teams/${enc(team)}/season-reels/files/${encPath(filename)}/thumbnail`;
  },

  // ---- Disk use -----------------------------------------------------------
  async getStorage(team: string): Promise<StorageDto> {
    return fetchJson<StorageDto>(`/teams/${enc(team)}/storage`);
  },
  /** Delete footage and/or renders of one match, or of every match of
   *  the team when `match` is left out. */
  async cleanupStorage(
    body: StorageCleanupIn,
    team: string,
    match?: { tournament: string; date: string; match: string }
  ): Promise<StorageCleanupDto> {
    const base = match
      ? matchBase(team, match.tournament, match.date, match.match)
      : `/teams/${enc(team)}`;
    return fetchJson<StorageCleanupDto>(`${base}/storage/cleanup`, {
      method: "POST",
      body: JSON.stringify(body),
    });
  },

  // ---- Teams + roster ---------------------------------------------------
  async listTeams(): Promise<TeamSummary[]> {
    return fetchJson<TeamSummary[]>("/teams");
  },
  async createTeam(name: string): Promise<TeamSummary> {
    return fetchJson<TeamSummary>(`/teams?name=${enc(name)}`, { method: "POST" });
  },
  async getRoster(team: string): Promise<RosterDto> {
    return fetchJson<RosterDto>(`/teams/${enc(team)}/roster`);
  },
  async putRoster(team: string, roster: RosterDto): Promise<RosterDto> {
    return fetchJson<RosterDto>(`/teams/${enc(team)}/roster`, {
      method: "PUT",
      body: JSON.stringify(roster),
    });
  },

  // ---- Tournaments ------------------------------------------------------
  async listTournaments(team: string): Promise<TournamentSummary[]> {
    return fetchJson<TournamentSummary[]>(`/teams/${enc(team)}/tournaments`);
  },
  async createTournament(team: string, name: string): Promise<TournamentSummary> {
    return fetchJson<TournamentSummary>(`/teams/${enc(team)}/tournaments`, {
      method: "POST",
      body: JSON.stringify({ name }),
    });
  },
  async deleteTournament(team: string, tournament: string): Promise<void> {
    await fetchJson<unknown>(`/teams/${enc(team)}/tournaments/${enc(tournament)}`, {
      method: "DELETE",
    });
  },
  async getTournamentInfo(
    team: string,
    tournament: string
  ): Promise<TournamentInfoDto> {
    return fetchJson<TournamentInfoDto>(
      `/teams/${enc(team)}/tournaments/${enc(tournament)}/info`
    );
  },
  async putTournamentInfo(
    team: string,
    tournament: string,
    info: TournamentInfoDto
  ): Promise<TournamentInfoDto> {
    return fetchJson<TournamentInfoDto>(
      `/teams/${enc(team)}/tournaments/${enc(tournament)}/info`,
      { method: "PUT", body: JSON.stringify(info) }
    );
  },

  // ---- Team-wide full renders + YouTube uploads -------------------------
  async listTeamFullRenders(team: string): Promise<FullRenderDto[]> {
    return fetchJson<FullRenderDto[]>(`/teams/${enc(team)}/full-renders`);
  },
  async youtubeStatus(): Promise<YouTubeStatusDto> {
    return fetchJson<YouTubeStatusDto>(`/youtube/status`);
  },
  async enqueueYouTubeUpload(
    team: string,
    tournament: string,
    date: string,
    match: string,
    body: {
      filename: string;
      titleOverride?: string;
      descriptionOverride?: string;
      privacyOverride?: string;
      playlistOverride?: string;
    }
  ): Promise<RenderJobDto> {
    return fetchJson<RenderJobDto>(
      `${matchBase(team, tournament, date, match)}/uploads/youtube`,
      {
        method: "POST",
        body: JSON.stringify({
          filename: body.filename,
          title_override: body.titleOverride ?? null,
          description_override: body.descriptionOverride ?? null,
          privacy_override: body.privacyOverride ?? null,
          playlist_override: body.playlistOverride ?? null,
        }),
      }
    );
  },

  /** Forget a render's YouTube upload record so it can be uploaded again.
   *
   *  Deleting a video on YouTube leaves the local `.youtube.json`
   *  sidecar behind, which keeps the UI showing "on YouTube" with no
   *  upload button. By default the server verifies the video is really
   *  gone (1 quota unit) and refuses if it still exists; `force` skips
   *  that check. */
  // ---- Render thumbnails -------------------------------------------------
  //
  // `cacheBust` is required after a regenerate: the URL is stable, so
  // without it the browser keeps showing the previous image.
  renderThumbnailUrl(
    team: string,
    tournament: string,
    date: string,
    match: string,
    filename: string,
    cacheBust?: number | string
  ): string {
    const q = cacheBust ? `?v=${encodeURIComponent(String(cacheBust))}` : "";
    return (
      `${BASE}${matchBase(team, tournament, date, match)}/renders/` +
      `${encPath(filename)}/thumbnail${q}`
    );
  },
  /** Rebuild the thumbnail; when `push` and the render is uploaded, the
   *  live YouTube thumbnail is replaced too. */
  async regenerateThumbnail(
    team: string,
    tournament: string,
    date: string,
    match: string,
    filename: string,
    push = true
  ): Promise<{
    generated: boolean;
    pushed: boolean;
    message: string;
    /** Where the render is hosted, or null when it isn't uploaded yet.
     *  Decides whether `pushed: false` means "refused" or "nothing to
     *  push to". */
    destination: "youtube" | "onedrive" | null;
    video_id?: string;
    item_id?: string;
    size_bytes?: number;
  }> {
    return fetchJson(
      `${matchBase(team, tournament, date, match)}/renders/` +
        `${encPath(filename)}/thumbnail?push=${push ? "true" : "false"}`,
      { method: "POST" }
    );
  },

  async forgetYouTubeUpload(
    team: string,
    tournament: string,
    date: string,
    match: string,
    filename: string,
    force = false
  ): Promise<{ cleared: boolean; video_id?: string; reason?: string }> {
    return fetchJson(
      `${matchBase(team, tournament, date, match)}/uploads/youtube/` +
        `${encPath(filename)}?verify=${force ? "false" : "true"}`,
      { method: "DELETE" }
    );
  },

  // ---- Team / opponent logos --------------------------------------------
  //
  // Logos are plain files served by the backend, so the UI just points
  // an <img> at these URLs. `cacheBust` matters because the filename is
  // fixed (`logo.png`): without it the browser keeps showing the old
  // image after a replacement upload.
  teamLogoUrl(team: string, cacheBust?: number | string): string {
    const q = cacheBust ? `?v=${encodeURIComponent(String(cacheBust))}` : "";
    return `${BASE}/teams/${enc(team)}/logo${q}`;
  },
  opponentLogoUrl(
    team: string,
    tournament: string,
    date: string,
    match: string,
    cacheBust?: number | string
  ): string {
    const q = cacheBust ? `?v=${encodeURIComponent(String(cacheBust))}` : "";
    return `${BASE}${matchBase(team, tournament, date, match)}/opponent-logo${q}`;
  },
  async uploadTeamLogo(team: string, file: File): Promise<{ team_logo_path: string }> {
    const form = new FormData();
    form.append("file", file);
    const res = await fetch(`${BASE}/teams/${enc(team)}/logo`, {
      method: "PUT",
      body: form,
    });
    if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
    return res.json();
  },
  async deleteTeamLogo(team: string): Promise<{ deleted: boolean }> {
    return fetchJson(`/teams/${enc(team)}/logo`, { method: "DELETE" });
  },
  playerPhotoUrl(team: string, number: number, cacheBust?: number | string): string {
    const q = cacheBust ? `?v=${encodeURIComponent(String(cacheBust))}` : "";
    return `${BASE}/teams/${enc(team)}/players/${number}/photo${q}`;
  },
  async uploadPlayerPhoto(
    team: string,
    number: number,
    file: File
  ): Promise<{ profile_pic_path: string }> {
    const form = new FormData();
    form.append("file", file);
    const res = await fetch(`${BASE}/teams/${enc(team)}/players/${number}/photo`, {
      method: "PUT",
      body: form,
    });
    if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
    return res.json();
  },
  async deletePlayerPhoto(team: string, number: number): Promise<{ deleted: boolean }> {
    return fetchJson(`/teams/${enc(team)}/players/${number}/photo`, {
      method: "DELETE",
    });
  },

  async uploadOpponentLogo(
    team: string,
    tournament: string,
    date: string,
    match: string,
    file: File
  ): Promise<{ team_logo_path: string }> {
    const form = new FormData();
    form.append("file", file);
    const res = await fetch(
      `${BASE}${matchBase(team, tournament, date, match)}/opponent-logo`,
      { method: "PUT", body: form }
    );
    if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
    return res.json();
  },
  async deleteOpponentLogo(
    team: string,
    tournament: string,
    date: string,
    match: string
  ): Promise<{ deleted: boolean }> {
    return fetchJson(
      `${matchBase(team, tournament, date, match)}/opponent-logo`,
      { method: "DELETE" }
    );
  },

  // ---- Clubs ------------------------------------------------------------
  async listClubs(): Promise<ClubDto[]> {
    return fetchJson<ClubDto[]>("/clubs");
  },
  async createClub(body: { name: string; colors: string[]; hint?: string }): Promise<ClubDto> {
    return fetchJson<ClubDto>("/clubs", { method: "POST", body: JSON.stringify(body) });
  },
  async updateClub(id: string, body: { name?: string; colors?: string[]; hint?: string }): Promise<ClubDto> {
    return fetchJson<ClubDto>(`/clubs/${enc(id)}`, { method: "PUT", body: JSON.stringify(body) });
  },
  async deleteClub(id: string): Promise<{ deleted: boolean }> {
    return fetchJson(`/clubs/${enc(id)}`, { method: "DELETE" });
  },
  clubLogoUrl(id: string, cacheBust?: number | string): string {
    const q = cacheBust ? `?v=${encodeURIComponent(String(cacheBust))}` : "";
    return `${BASE}/clubs/${enc(id)}/logo${q}`;
  },
  async uploadClubLogo(id: string, file: File): Promise<ClubDto> {
    const form = new FormData();
    form.append("file", file);
    return fetchJson<ClubDto>(`/clubs/${enc(id)}/logo`, { method: "PUT", body: form });
  },
  async deleteClubLogo(id: string): Promise<ClubDto> {
    return fetchJson<ClubDto>(`/clubs/${enc(id)}/logo`, { method: "DELETE" });
  },
  async aesLook(team: string, url: string, division?: number | null): Promise<AesLook> {
    return fetchJson<AesLook>(`/teams/${enc(team)}/aes/look`, { method: "POST", body: JSON.stringify({ url, division: division ?? null }) });
  },
  async aesPreview(team: string, url: string, division: number, aesTeam: number): Promise<AesPlan> {
    return fetchJson<AesPlan>(`/teams/${enc(team)}/aes/preview`, {
      method: "POST",
      body: JSON.stringify({ url, division, aes_team: aesTeam }),
    });
  },
  async aesImport(
    team: string,
    url: string,
    division: number,
    aesTeam: number,
    clubs: Record<string, string | null>,
    skip: string[],
  ): Promise<AesApplied> {
    return fetchJson<AesApplied>(`/teams/${enc(team)}/aes/import`, {
      method: "POST",
      body: JSON.stringify({ url, division, aes_team: aesTeam, clubs, skip }),
    });
  },
  async lookupClub(name: string, hint: string): Promise<LookupResult> {
    return fetchJson<LookupResult>("/club-lookup", { method: "POST", body: JSON.stringify({ name, hint }) });
  },
  /** A found badge as found, small - for the list to choose from. */
  lookupThumbUrl(candidate: string): string {
    return `${BASE}/club-lookup/${enc(candidate)}/image?raw=1`;
  },
  /** Hand an uploaded or pasted image to the logo editor; it is then
   *  cleaned up through lookupImage like a found one. */
  async uploadLogoSource(file: File): Promise<{ id: string }> {
    const form = new FormData();
    form.append("file", file);
    return fetchJson<{ id: string }>("/club-lookup/upload", { method: "POST", body: form });
  },
  /** A found badge cleaned up, and its main colours. */
  async lookupImage(candidate: string, opts: LogoCleanup, signal?: AbortSignal): Promise<{ blob: Blob; colors: string[]; size: string }> {
    const q = new URLSearchParams({
      remove_bg: opts.remove_bg ? "1" : "0",
      tolerance: String(opts.tolerance),
      holes: opts.holes ? "1" : "0",
      trim: opts.trim ? "1" : "0",
      square: opts.square ? "1" : "0",
    });
    const res = await fetch(`${BASE}/club-lookup/${enc(candidate)}/image?${q}`, { signal });
    if (!res.ok) {
      const body = await res.json().catch(() => null);
      throw new Error(body?.detail || `${res.status} ${res.statusText}`);
    }
    const colors = (res.headers.get("X-Colors") || "").split(",").filter(Boolean);
    return { blob: await res.blob(), colors, size: res.headers.get("X-Size") || "" };
  },

  // ---- Matches ----------------------------------------------------------
  async listMatches(team: string, tournament: string): Promise<MatchSummary[]> {
    return fetchJson<MatchSummary[]>(
      `/teams/${enc(team)}/tournaments/${enc(tournament)}/matches`
    );
  },
  async listUpcoming(team: string): Promise<UpcomingMatchDto[]> {
    return fetchJson<UpcomingMatchDto[]>(`/teams/${enc(team)}/upcoming`);
  },
  async listOpponents(team: string): Promise<OpponentDto[]> {
    return fetchJson<OpponentDto[]>(`/teams/${enc(team)}/opponents`);
  },
  async createMatch(
    team: string,
    tournament: string,
    payload: {
      opponent: string;
      date: string;
      match_index?: number | null;
      /** An earlier match to copy the opponent's roster, colour and
       *  badge from. */
      opponent_from?: { tournament: string; date: string; match: string } | null;
      /** Scheduled start, "HH:MM" local. */
      start_time?: string | null;
      /** A club to take the opponent's colour and badge from. */
      club?: string | null;
      /** The opponent's colour: one of the club's, or any. */
      opponent_color?: string | null;
    }
  ): Promise<MatchDto> {
    return fetchJson<MatchDto>(
      `/teams/${enc(team)}/tournaments/${enc(tournament)}/matches`,
      { method: "POST", body: JSON.stringify(payload) }
    );
  },
  async getMatch(
    team: string,
    tournament: string,
    date: string,
    match: string
  ): Promise<MatchDto> {
    return fetchJson<MatchDto>(matchBase(team, tournament, date, match));
  },
  async patchMatch(
    team: string,
    tournament: string,
    date: string,
    match: string,
    body: Record<string, unknown>
  ): Promise<MatchDto> {
    return fetchJson<MatchDto>(matchBase(team, tournament, date, match), {
      method: "PATCH",
      body: JSON.stringify(body),
    });
  },
  // ---- upload connections ------------------------------------------
  async authStatus(provider: "google" | "microsoft"): Promise<AuthStatusDto> {
    return fetchJson<AuthStatusDto>(`/auth/${provider}/status`);
  },
  async authStart(
    provider: "google" | "microsoft",
    returnTo: string
  ): Promise<{ auth_url: string }> {
    return fetchJson(
      `/auth/${provider}/start?return_to=${encodeURIComponent(returnTo)}`,
      { method: "POST" }
    );
  },
  async authDisconnect(provider: "google" | "microsoft"): Promise<AuthStatusDto> {
    return fetchJson<AuthStatusDto>(`/auth/${provider}/disconnect`, {
      method: "POST",
    });
  },
  async microsoftClient(
    clientId: string,
    clientSecret: string
  ): Promise<AuthStatusDto> {
    return fetchJson<AuthStatusDto>("/auth/microsoft/client", {
      method: "POST",
      body: JSON.stringify({ client_id: clientId, client_secret: clientSecret }),
    });
  },
  async googleAuthStatus(): Promise<AuthStatusDto> {
    return fetchJson<AuthStatusDto>("/auth/google/status");
  },
  async googleAuthStart(returnTo: string): Promise<{ auth_url: string }> {
    return fetchJson(
      `/auth/google/start?return_to=${encodeURIComponent(returnTo)}`,
      { method: "POST" }
    );
  },
  async googleAuthDisconnect(): Promise<AuthStatusDto> {
    return fetchJson<AuthStatusDto>("/auth/google/disconnect", { method: "POST" });
  },
  async googleAuthClientSecret(file: File): Promise<AuthStatusDto> {
    const form = new FormData();
    form.append("file", file);
    // No Content-Type header: the browser must set the multipart
    // boundary itself, and naming it here breaks the parse server-side.
    return fetchJson<AuthStatusDto>("/auth/google/client-secret", {
      method: "POST",
      body: form,
    });
  },

  /** Shift one event along the timeline by `seconds` (may be negative). */
  /** Drop `id` immediately after `afterId` (null = the very start).
   *  The moved event lands one frame past its new neighbour. */
  async moveEvent(
    team: string,
    tournament: string,
    date: string,
    match: string,
    id: number,
    afterId: number | null
  ): Promise<MatchDto> {
    return fetchJson<MatchDto>(
      `${matchBase(team, tournament, date, match)}/events/${id}/move`,
      { method: "POST", body: JSON.stringify({ after_event_id: afterId }) }
    );
  },
  async nudgeEvent(
    team: string,
    tournament: string,
    date: string,
    match: string,
    eventId: number,
    seconds: number
  ): Promise<MatchDto> {
    return fetchJson<MatchDto>(
      `${matchBase(team, tournament, date, match)}/events/${eventId}/nudge`,
      { method: "POST", body: JSON.stringify({ seconds }) }
    );
  },
  /** Import an event log captured elsewhere (the phone) onto this match. */
  async importEvents(
    team: string,
    tournament: string,
    date: string,
    match: string,
    body: { events: unknown[]; liberos?: number[]; replace?: boolean }
  ): Promise<{
    imported: number;
    snapped: number;
    skipped: string[];
    match: MatchDto;
  }> {
    return fetchJson(
      `${matchBase(team, tournament, date, match)}/events/import`,
      { method: "POST", body: JSON.stringify(body) }
    );
  },
  async deleteMatch(
    team: string,
    tournament: string,
    date: string,
    match: string
  ): Promise<void> {
    await fetchJson<unknown>(matchBase(team, tournament, date, match), {
      method: "DELETE",
    });
  },

  // ---- Clips ------------------------------------------------------------
  /** Upload a clip file using the chunked / resumable protocol.
   *
   *  Why chunked: IIS/ARR use signed int32 byte counters internally and
   *  silently stall single requests larger than ~2 GiB even when
   *  maxAllowedContentLength is raised. Full-length match clips are
   *  routinely 2-3 GiB, so they have to be split into smaller PUTs.
   *  Each chunk request is well under the barrier and any one chunk
   *  failing can be retried (or the whole upload resumed by querying
   *  the session's `received` and slicing from there).
   *
   *  Protocol (matches backend `app/api/clips.py`):
   *    1. POST .../clips/uploads        -> {session_id, received: 0}
   *    2. PUT  .../clips/uploads/{sid}/chunk?offset=N   (repeat)
   *    3. POST .../clips/uploads/{sid}/finalize         -> MatchDto
   *  Cancel via DELETE .../clips/uploads/{sid}.
   *
   *  `signal` lets the caller abort mid-upload (we also DELETE the
   *  server session so the .part file is cleaned up). Progress is
   *  reported per chunk (~50 events for a 3 GiB clip at 32 MiB chunks)
   *  which is plenty smooth for a progress bar.
   */
  async uploadClip(
    team: string,
    tournament: string,
    date: string,
    match: string,
    file: File,
    onProgress?: (pct: number) => void,
    signal?: AbortSignal
  ): Promise<MatchDto> {
    const CHUNK_SIZE = 32 * 1024 * 1024; // 32 MiB - well under the 2 GiB IIS cap
    const base = `${BASE}${matchBase(team, tournament, date, match)}/clips/uploads`;

    // --- 1. open session
    const startRes = await fetch(base, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ filename: file.name, total_size: file.size }),
      signal,
    });
    if (!startRes.ok) {
      throw new Error(`session create failed: ${startRes.status} ${await startRes.text()}`);
    }
    const session = (await startRes.json()) as {
      session_id: string;
      received: number;
    };
    const sid = session.session_id;

    // Wrap the rest so we DELETE the session on abort / failure to free
    // the server-side .part file. Avoids accumulating orphan tempfiles
    // when uploads are repeatedly cancelled.
    const cleanup = () => {
      // Best-effort; ignore failures (session might already be gone).
      fetch(`${base}/${sid}`, { method: "DELETE" }).catch(() => {});
    };
    const onAbort = () => cleanup();
    signal?.addEventListener("abort", onAbort);

    try {
      // --- 2. upload chunks sequentially
      let received = session.received;
      while (received < file.size) {
        const end = Math.min(received + CHUNK_SIZE, file.size);
        const chunk = file.slice(received, end);
        const putRes = await fetch(`${base}/${sid}/chunk?offset=${received}`, {
          method: "PUT",
          headers: { "Content-Type": "application/octet-stream" },
          body: chunk,
          signal,
        });
        if (!putRes.ok) {
          throw new Error(`chunk upload failed: ${putRes.status} ${await putRes.text()}`);
        }
        const state = (await putRes.json()) as { received: number };
        received = state.received;
        if (onProgress) onProgress((100 * received) / file.size);
      }

      // --- 3. finalize -> server probes, transcodes if needed, returns MatchDto
      const finRes = await fetch(`${base}/${sid}/finalize`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal,
      });
      if (!finRes.ok) {
        throw new Error(`finalize failed: ${finRes.status} ${await finRes.text()}`);
      }
      return (await finRes.json()) as MatchDto;
    } catch (err) {
      // If the failure wasn't an abort, still try to clean up the
      // server session so it doesn't sit there until the TTL fires.
      if (!signal?.aborted) cleanup();
      throw err;
    } finally {
      signal?.removeEventListener("abort", onAbort);
    }
  },

  /** Server-side import: instruct the backend to copy/move a file or a
   *  directory of files from a local path on the server into the match
   *  folder. Skips HTTP body transfer entirely - best option when the
   *  browser and the server are on the same machine and the user knows
   *  where the source clips live on disk.
   */
  async importClipPath(
    team: string,
    tournament: string,
    date: string,
    match: string,
    sourcePath: string,
    mode: "copy" | "move" = "copy"
  ): Promise<{ imported: string[]; match: MatchDto }> {
    return fetchJson(
      `${matchBase(team, tournament, date, match)}/clips/import-path`,
      {
        method: "POST",
        body: JSON.stringify({ source_path: sourcePath, mode }),
      }
    );
  },
  /** The video files an import of `sourcePath` would bring in - the file
   *  itself, or a folder's videos in import order - without importing. */
  async listImportPath(
    team: string,
    tournament: string,
    date: string,
    match: string,
    sourcePath: string
  ): Promise<{ source_path: string; name: string; size: number }[]> {
    const r = await fetchJson<{
      files: { source_path: string; name: string; size: number }[];
    }>(`${matchBase(team, tournament, date, match)}/clips/import-path/list`, {
      method: "POST",
      body: JSON.stringify({ source_path: sourcePath }),
    });
    return r.files;
  },
  /** Server-side import of ONE file, with progress.
   *
   *  The server copies on its own, so there is no request body to count
   *  bytes of; it publishes how far the copy has got under an id chosen
   *  here, and this polls it while the import request is open. `phase`
   *  turns to "processing" once the bytes are across and the clip is
   *  being probed (and transcoded, if its frame rate differs). Aborting
   *  `signal` asks the server to stop the copy. */
  async importClipFile(
    team: string,
    tournament: string,
    date: string,
    match: string,
    sourcePath: string,
    mode: "copy" | "move",
    onProgress: (pct: number, phase: "copying" | "processing") => void,
    signal?: AbortSignal
  ): Promise<{ imported: string[]; match: MatchDto }> {
    const base = `${matchBase(team, tournament, date, match)}/clips/import-path`;
    // Not crypto.randomUUID: that only exists on a secure origin, and
    // the editor is often opened over plain http on the LAN.
    const id =
      Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
    let done = false;
    void (async () => {
      while (!done) {
        await new Promise((r) => setTimeout(r, 500));
        if (done) break;
        try {
          const p = await fetchJson<{
            phase: "copying" | "processing";
            copied: number;
            total: number;
          }>(`${base}/progress/${id}`);
          if (!done) {
            onProgress(p.total > 0 ? (p.copied / p.total) * 100 : 0, p.phase);
          }
        } catch {
          // Not registered yet, or already finished: the next poll or
          // the import's own response settles it.
        }
      }
    })();
    const onAbort = () => {
      void fetchJson(`${base}/progress/${id}`, { method: "DELETE" }).catch(
        () => undefined
      );
    };
    signal?.addEventListener("abort", onAbort);
    try {
      return await fetchJson(`${base}/file`, {
        method: "POST",
        body: JSON.stringify({ source_path: sourcePath, mode, import_id: id }),
      });
    } finally {
      done = true;
      signal?.removeEventListener("abort", onAbort);
    }
  },
  async reorderClips(
    team: string,
    tournament: string,
    date: string,
    match: string,
    clipIds: string[]
  ): Promise<MatchDto> {
    return fetchJson<MatchDto>(
      `${matchBase(team, tournament, date, match)}/clips`,
      { method: "PUT", body: JSON.stringify({ clip_ids: clipIds }) }
    );
  },
  /** Correct a clip's recording time. `startRecordingTime` is Unix
   *  seconds, or null for "unknown"; `shiftFollowing` applies the same
   *  correction to every later clip. */
  async setClipTime(
    team: string,
    tournament: string,
    date: string,
    match: string,
    clipId: string,
    startRecordingTime: number | null,
    shiftFollowing: boolean
  ): Promise<MatchDto> {
    return fetchJson<MatchDto>(
      `${matchBase(team, tournament, date, match)}/clips/${clipId}`,
      {
        method: "PATCH",
        body: JSON.stringify({
          start_recording_time: startRecordingTime,
          shift_following: shiftFollowing,
        }),
      }
    );
  },
  async deleteClip(
    team: string,
    tournament: string,
    date: string,
    match: string,
    clipId: string
  ): Promise<MatchDto> {
    return fetchJson<MatchDto>(
      `${matchBase(team, tournament, date, match)}/clips/${clipId}`,
      { method: "DELETE" }
    );
  },
  async autoCuts(
    team: string,
    tournament: string,
    date: string,
    match: string,
    opts: { hasIntroClip?: boolean } = {}
  ): Promise<AutoCutsResultDto> {
    return fetchJson<AutoCutsResultDto>(
      `${matchBase(team, tournament, date, match)}/clips/auto-cuts`,
      {
        method: "POST",
        body: JSON.stringify({ has_intro_clip: !!opts.hasIntroClip }),
      }
    );
  },

  // ---- Events -----------------------------------------------------------
  async createEvent(
    team: string,
    tournament: string,
    date: string,
    match: string,
    body: { type: string; clip_id?: string; local_frame?: number; payload?: Record<string, unknown> }
  ): Promise<MatchDto> {
    return fetchJson<MatchDto>(
      `${matchBase(team, tournament, date, match)}/events`,
      { method: "POST", body: JSON.stringify(body) }
    );
  },
  async patchEvent(
    team: string,
    tournament: string,
    date: string,
    match: string,
    eventId: number,
    body: { clip_id?: string; local_frame?: number; payload?: Record<string, unknown> }
  ): Promise<MatchDto> {
    return fetchJson<MatchDto>(
      `${matchBase(team, tournament, date, match)}/events/${eventId}`,
      { method: "PATCH", body: JSON.stringify(body) }
    );
  },
  /** Move every timestamped event by `seconds` (negative = earlier).
   *  Clip transitions stay put. */
  async shiftEvents(
    team: string,
    tournament: string,
    date: string,
    match: string,
    seconds: number
  ): Promise<{ moved: number; clamped: number; match: MatchDto }> {
    return fetchJson(
      `${matchBase(team, tournament, date, match)}/events/shift`,
      { method: "POST", body: JSON.stringify({ seconds }) }
    );
  },
  /** Insert a cut pair over each span (global frames), in one save.
   *  Spans that would re-pair with a cut already there are skipped. */
  async insertCuts(
    team: string,
    tournament: string,
    date: string,
    match: string,
    spans: { start: number; end: number }[]
  ): Promise<{ inserted: number; skipped: number; match: MatchDto }> {
    return fetchJson(
      `${matchBase(team, tournament, date, match)}/events/cuts`,
      {
        method: "POST",
        body: JSON.stringify({
          spans: spans.map((s) => ({ start_frame: s.start, end_frame: s.end })),
        }),
      }
    );
  },
  /** Collapse a libero's exit + re-entry substitutions into one
   *  libero rotation, in one save. */
  async collapseLiberoSwap(
    team: string,
    tournament: string,
    date: string,
    match: string,
    exitId: number,
    entryId: number
  ): Promise<{ event_id: number; match: MatchDto }> {
    return fetchJson(
      `${matchBase(team, tournament, date, match)}/events/libero-rotation`,
      { method: "POST", body: JSON.stringify({ exit_id: exitId, entry_id: entryId }) }
    );
  },
  /** Empty the event list. Clip transitions survive - they are
   *  structure, not tagging. */
  async clearEvents(
    team: string,
    tournament: string,
    date: string,
    match: string
  ): Promise<MatchDto> {
    return fetchJson<MatchDto>(
      `${matchBase(team, tournament, date, match)}/events`,
      { method: "DELETE" }
    );
  },
  async deleteEvent(
    team: string,
    tournament: string,
    date: string,
    match: string,
    eventId: number
  ): Promise<MatchDto> {
    return fetchJson<MatchDto>(
      `${matchBase(team, tournament, date, match)}/events/${eventId}`,
      { method: "DELETE" }
    );
  },

  // ---- Render queue -----------------------------------------------------
  /**
   * Enqueue a render job. Returns the new job in `pending` status.
   *
   * The job does NOT start until the global queue is active
   * (`startQueue()`); this lets the user line up several renders without
   * the server tying up CPU mid-edit.
   */
  async enqueueRender(
    team: string,
    tournament: string,
    date: string,
    match: string,
    opts: {
      label?: string;
      /** Render kind. Defaults to "full" server-side. */
      kind?:
        | "full"
        | "condensed"
        | "preview"
        | "highlights"
        | "focused_highlights"
        | "player_reels";
      /** Source/global frame to center a preview around (omit for full render). */
      playheadFrame?: number;
      /** Half-window length in seconds for preview (defaults to 30 on the server). */
      secondsAround?: number;
      /** When true, bypass the queue and start rendering immediately. */
      immediate?: boolean;
    } = {}
  ): Promise<RenderJobDto> {
    return fetchJson<RenderJobDto>(
      `${matchBase(team, tournament, date, match)}/renders`,
      {
        method: "POST",
        body: JSON.stringify({
          label: opts.label,
          kind: opts.kind,
          playhead_frame: opts.playheadFrame,
          seconds_around: opts.secondsAround,
          immediate: opts.immediate,
        }),
      }
    );
  },
  async cancelRender(jobId: string): Promise<RenderJobDto> {
    return fetchJson<RenderJobDto>(`/jobs/${jobId}/cancel`, { method: "POST" });
  },
  async deleteJob(jobId: string): Promise<void> {
    await fetchJson<unknown>(`/jobs/${jobId}`, { method: "DELETE" });
  },
  /** Queue a fresh copy of a finished job. Returns the NEW job - the
   *  original keeps its error and its output for comparison. */
  async retryJob(jobId: string): Promise<RenderJobDto> {
    return fetchJson<RenderJobDto>(`/jobs/${jobId}/retry`, { method: "POST" });
  },
  /** Forget finished jobs. `statuses` defaults to all terminal ones;
   *  pending/running jobs are never removed (cancel those instead). */
  async clearJobs(
    team: string,
    statuses?: ("done" | "failed" | "cancelled")[]
  ): Promise<{ removed: number }> {
    const q = new URLSearchParams({ team });
    if (statuses?.length) q.set("statuses", statuses.join(","));
    return fetchJson<{ removed: number }>(`/jobs/clear?${q.toString()}`, {
      method: "POST",
    });
  },
  async listTeamJobs(team: string): Promise<RenderJobDto[]> {
    return fetchJson<RenderJobDto[]>(`/teams/${enc(team)}/jobs`);
  },
  async getQueueState(): Promise<QueueStateDto> {
    return fetchJson<QueueStateDto>(`/queue/state`);
  },
  /** Start one lane, or both when `lane` is omitted. */
  async startQueue(lane?: QueueLane): Promise<QueueStateDto> {
    const q = lane ? `?lane=${lane}` : "";
    return fetchJson<QueueStateDto>(`/queue/start${q}`, { method: "POST" });
  },
  /** Stop one lane, or both when `lane` is omitted. */
  async stopQueue(lane?: QueueLane): Promise<QueueStateDto> {
    const q = lane ? `?lane=${lane}` : "";
    return fetchJson<QueueStateDto>(`/queue/stop${q}`, { method: "POST" });
  },
  jobEventsUrl(jobId: string): string {
    return `${BASE}/jobs/${jobId}/events`;
  },
  async listRenders(
    team: string,
    tournament: string,
    date: string,
    match: string
  ): Promise<RenderFileDto[]> {
    return fetchJson<RenderFileDto[]>(
      `${matchBase(team, tournament, date, match)}/renders`
    );
  },
  async deleteRender(
    team: string,
    tournament: string,
    date: string,
    match: string,
    filename: string
  ): Promise<void> {
    await fetchJson<unknown>(
      `${matchBase(team, tournament, date, match)}/renders/${encPath(filename)}`,
      { method: "DELETE" }
    );
  },
  downloadUrl(
    team: string,
    tournament: string,
    date: string,
    match: string,
    filename: string
  ): string {
    return `${BASE}${matchBase(team, tournament, date, match)}/renders/${encPath(filename)}`;
  },
  /** Same file, served `Content-Disposition: inline` so a <video> plays
   *  it instead of the browser offering a download. Range requests are
   *  supported, so seeking works without fetching the whole match. */
  renderStreamUrl(
    team: string,
    tournament: string,
    date: string,
    match: string,
    filename: string
  ): string {
    return (
      `${BASE}${matchBase(team, tournament, date, match)}/renders/` +
      `${encPath(filename)}?inline=1`
    );
  },
  /** Copy a render (and its Jellyfin images) to the team's media-server
   *  folder. Returns immediately: the copy itself runs as a job, which
   *  shows up in the render queue with progress. */
  async copyToMediaServer(
    team: string,
    tournament: string,
    date: string,
    match: string,
    filename: string,
    force = false
  ): Promise<{
    skipped: boolean;
    target: string;
    images?: string[];
    message: string;
    job?: RenderJobDto;
  }> {
    return fetchJson(
      `${matchBase(team, tournament, date, match)}/renders/` +
        `${encPath(filename)}/media-server${force ? "?force=true" : ""}`,
      { method: "POST" }
    );
  },
  clipStreamUrl(
    team: string,
    tournament: string,
    date: string,
    match: string,
    clipId: string,
    /** Editing size (720 / 540 / 360); 0 or absent for the original. */
    q = 0
  ): string {
    const base = `${BASE}${matchBase(team, tournament, date, match)}/media/clips/${clipId}/stream`;
    return q ? `${base}?q=${q}` : base;
  },
  /** Whether a clip can be played yet: `native`, `ready` (proxy built),
   *  `building` with progress 0..1, or `failed`. Asking starts the
   *  proxy for a clip that needs one. */
  async clipPreviewStatus(
    team: string,
    tournament: string,
    date: string,
    match: string,
    clipId: string,
    /** With an editing size: the state of that reduced copy instead,
     *  `native` meaning the clip is no bigger already. Starts its build. */
    q = 0
  ): Promise<{ state: string; progress: number; error?: string | null }> {
    return fetchJson(
      `${matchBase(team, tournament, date, match)}/media/clips/${clipId}/preview` +
        (q ? `?q=${q}` : "")
    );
  },
};

export type {
  AutoCutsResultDto,
  ClipDto,
  RenderFileDto,
  EventDto,
  MatchDto,
  MatchSummary,
  QueueStateDto,
  RenderJobDto,
  RosterDto,
  TeamSummary,
  TournamentSummary,
};
