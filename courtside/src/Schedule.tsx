import { useState } from "react";
import type { ClubsDoc, LiveStream, ScheduleChange, TeamDoc, UpcomingMatch } from "../shared/docs";
import { formatDate, formatTime, imageUrl, post, useApi } from "./api";
import { Crest } from "./common";
import { cancellable, type Cancellable } from "./cancelTournament";
import { initialChoice, OTHER, tournamentToSend } from "./tournamentChoice";
import { dressPayload, type Badge } from "./opponentDress";

/** A picture picked for a badge, shrunk to fit `max` px and made a PNG
 *  (which also drops whatever the camera wrote into it). */
async function badgePicture(file: File, max = 256): Promise<{ url: string; base64: string }> {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(bmp.width * scale));
  c.height = Math.max(1, Math.round(bmp.height * scale));
  c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close();
  const url = c.toDataURL("image/png");
  return { url, base64: url.slice(url.indexOf(",") + 1) };
}

/**
 * What's coming up, and what's on now.
 *
 * Upcoming matches are VME's; a coach or the admin can add one here, or
 * move or cancel one, and the phone at the gym can too. Those changes
 * wait on the site until VME picks them up (within a minute while its PC
 * is on), so until then they're listed as "waiting for VME".
 *
 * Adding one, a club set up in VME can be picked: it fills in the
 * opponent's name (which can then be made particular, "NW Jrs. Grey")
 * and the colour, and VME gives the match the club's badge.
 */

type Club = ClubsDoc["clubs"][number];

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

const when = (date: string | null, time: string | null) =>
  [date ? formatDate(date) : "", formatTime(time)].filter(Boolean).join(" · ");

/** The big "on now" notice at the top of a team (or match) page, with
 *  the match's thumbnail when it has one (`thumbFor`: image key). */
export function LiveBanner({
  streams,
  teamName,
  thumbFor,
}: {
  streams: LiveStream[];
  teamName: string;
  thumbFor?: (s: LiveStream) => string | null | undefined;
}) {
  if (!streams.length) return null;
  return (
    <div className="live-banners">
      {streams.map((s) => {
        const thumb = thumbFor?.(s);
        return (
        <a key={s.id} className="live-banner" href={s.url} target="_blank" rel="noreferrer">
          {thumb && <img className="live-thumb" src={imageUrl(thumb)} alt="" width={160} height={90} />}
          <span className="live-dot" aria-hidden />
          <span className="live-text">
            <strong>Live now</strong>
            <span>
              {teamName}
              {s.opponent ? ` vs ${s.opponent}` : ""}
            </span>
          </span>
          <span className="live-watch">Watch ▶</span>
        </a>
        );
      })}
    </div>
  );
}

export function LiveChip({ stream }: { stream: LiveStream }) {
  return (
    <a className="live-chip" href={stream.url} target="_blank" rel="noreferrer" title="Watch the live stream">
      ● LIVE
    </a>
  );
}

export function UpcomingSection({ t, onChanged }: { t: TeamDoc; onChanged: () => void }) {
  const [editing, setEditing] = useState<UpcomingMatch | "new" | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const clubsDoc = useApi<ClubsDoc>(t.can_manage ? "/api/doc/clubs" : null);
  const clubs = clubsDoc.state === "ok" ? clubsDoc.doc.clubs : [];
  const upcoming = (t.upcoming ?? []).filter((m) => m.date >= today());
  const pending = t.pending_schedule ?? [];
  const live = t.live ?? [];
  const pendingFor = (key: string) => pending.filter((p) => p.key === key);
  const added = pending.filter((p) => p.action === "add");
  const toCancel = cancellable(upcoming, pending);
  if (!upcoming.length && !added.length && !t.can_manage) return null;
  return (
    <section>
      <h2>
        Upcoming
        {t.can_manage && toCancel.length > 0 && !cancelling && (
          <button type="button" className="small-action" onClick={() => setCancelling(true)}>
            Cancel a tournament…
          </button>
        )}
        {t.can_manage && editing !== "new" && (
          // The first button takes the free space (margin-left: auto); this one sits beside it.
          <button type="button" className="small-action" style={toCancel.length > 0 && !cancelling ? { marginLeft: 8 } : undefined} onClick={() => setEditing("new")}>
            ＋ Add match
          </button>
        )}
      </h2>
      {cancelling && (
        <CancelTournamentPanel
          team={t.slug}
          options={toCancel}
          onClose={() => setCancelling(false)}
          onSent={() => (setCancelling(false), onChanged())}
        />
      )}
      {editing === "new" && (
        <ScheduleForm t={t} clubs={clubs} onDone={(changed) => (setEditing(null), changed && onChanged())} />
      )}
      {upcoming.length === 0 && added.length === 0 && editing !== "new" && (
        <p className="muted small">Nothing scheduled.</p>
      )}
      {(upcoming.length > 0 || added.length > 0) && (
        <div className="list">
          {upcoming.map((m) => {
            const waiting = pendingFor(m.key);
            const stream = live.find((s) => s.match_key === m.key);
            if (editing !== "new" && editing?.key === m.key) {
              return <ScheduleForm key={m.key} t={t} clubs={clubs} match={m} onDone={(changed) => (setEditing(null), changed && onChanged())} />;
            }
            return (
              <div key={m.key} className="row upcoming-row">
                {m.thumb ? (
                  <img className="upcoming-thumb" src={imageUrl(m.thumb)} alt="" width={128} height={72} loading="lazy" />
                ) : (
                  (m.opponent_logo || m.opponent_color) && (
                    <Crest src={m.opponent_logo ?? null} color={m.opponent_color ?? undefined} label={m.opponent} size={32} />
                  )
                )}
                <span className="row-main">
                  <span>vs {m.opponent}</span>
                  <span className="muted small">
                    {when(m.date, m.time)} · {m.tournament_name}
                  </span>
                  {waiting.map((p) => (
                    <span key={p.id} className="chip chip-pending">
                      {describe(p)} - waiting for VME
                    </span>
                  ))}
                </span>
                {stream && <LiveChip stream={stream} />}
                {t.can_manage && !stream && (
                  <button type="button" className="small-action" onClick={() => setEditing(m)}>
                    Edit
                  </button>
                )}
              </div>
            );
          })}
          {added.map((p) => (
            <div key={p.id} className="row upcoming-row">
              <span className="row-main">
                <span>vs {p.opponent || clubs.find((c) => c.id === p.club)?.name || p.club}</span>
                <span className="muted small">
                  {when(p.date, p.time)} · {p.tournament}
                </span>
              </span>
              <span className="chip chip-pending">waiting for VME</span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

/** Cancel all of a tournament's upcoming matches: one delete each, the
 *  same as the Cancel match button, sent one after another. A failure
 *  stops it; what was sent stays waiting for VME. */
function CancelTournamentPanel({ team, options, onClose, onSent }: { team: string; options: Cancellable[]; onClose: () => void; onSent: () => void }) {
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function cancel(o: Cancellable) {
    const n = o.keys.length;
    if (!window.confirm(`Cancel ${n} match${n === 1 ? "" : "es"} of ${o.name}?`)) return;
    setBusy(true);
    setError(null);
    let sent = 0;
    try {
      for (const key of o.keys) {
        setProgress(`Cancelling ${sent + 1} of ${n}…`);
        await post(`/api/schedule/${encodeURIComponent(team)}`, { action: "delete", key });
        sent++;
      }
      onSent();
    } catch (e) {
      // Stop here; the ones already sent are queued and show as waiting.
      setError(`${e instanceof Error ? e.message : String(e)} (${sent} of ${n} cancelled)`);
      setBusy(false);
      setProgress("");
    }
  }

  return (
    <div className="form schedule-form">
      <strong>Cancel a tournament</strong>
      <p className="muted small">All its upcoming matches are cancelled. VME takes them off the schedule on its next sync.</p>
      {options.map((o) => (
        <div key={o.slug} className="row">
          <span className="row-main">
            <span>{o.name}</span>
            <span className="muted small">
              {o.keys.length} match{o.keys.length === 1 ? "" : "es"}, {formatDate(o.firstDate)}
            </span>
          </span>
          <button type="button" className="small-action" disabled={busy} onClick={() => void cancel(o)}>
            Cancel these
          </button>
        </div>
      ))}
      {progress && <p className="muted small">{progress}</p>}
      {error && <p className="error">{error}</p>}
      <div className="form-row">
        <button type="button" disabled={busy} onClick={onClose}>
          Close
        </button>
      </div>
    </div>
  );
}

function describe(p: ScheduleChange): string {
  if (p.action === "delete") return "Cancelled";
  const parts = [p.date && formatDate(p.date), p.time && formatTime(p.time), p.opponent && `vs ${p.opponent}`].filter(Boolean);
  return `Changing to ${parts.join(", ") || "-"}`;
}

/** Add a match, or change / cancel `match`. */
function ScheduleForm({ t, clubs, match, onDone }: { t: TeamDoc; clubs: Club[]; match?: UpcomingMatch; onDone: (changed: boolean) => void }) {
  const names = t.tournament_names ?? t.tournaments.map((x) => ({ slug: x.slug, name: x.name }));
  // One of VME's tournaments, or Other and a name typed in.
  const [choice, setChoice] = useState(() => initialChoice(names, t.tournaments[0]?.slug));
  const [typed, setTyped] = useState("");
  const [date, setDate] = useState(match?.date ?? today());
  const [time, setTime] = useState(match?.time ?? "");
  const [opponent, setOpponent] = useState(match?.opponent ?? "");
  const [club, setClub] = useState<Club | null>(null);
  // The opponent's colour: what the match has until changed here.
  const [color, setColor] = useState<string | null>(match?.opponent_color ?? null);
  const [colorTouched, setColorTouched] = useState(false);
  // "" (unchanged, or the club's), "club:<id>" or "upload".
  const [badgeChoice, setBadgeChoice] = useState("");
  const [upload, setUpload] = useState<{ url: string; base64: string } | null>(null);
  const pickColor = (c: string) => {
    setColor(c);
    setColorTouched(true);
  };
  const badgeClub = badgeChoice.startsWith("club:") ? clubs.find((c) => c.id === badgeChoice.slice(5)) : undefined;
  const badgePreview =
    badgeChoice === "upload"
      ? upload?.url
      : badgeClub?.logo
        ? imageUrl(badgeClub.logo)
        : club?.logo
          ? imageUrl(club.logo)
          : match?.opponent_logo
            ? imageUrl(match.opponent_logo)
            : null;
  const [busy, setBusy] = useState(false);

  /** The club's name goes in unless another was typed, and its main colour. */
  function pickClub(id: string) {
    const picked = clubs.find((c) => c.id === id) ?? null;
    const typed = opponent.trim().toLowerCase();
    const replaceable = !typed || (club && typed === club.name.toLowerCase()) || (match && typed === match.opponent.toLowerCase());
    if (picked && replaceable) setOpponent(picked.name);
    setClub(picked);
    setColor(picked?.colors[0] ?? match?.opponent_color ?? null);
  }
  const [error, setError] = useState<string | null>(null);

  async function send(body: Record<string, unknown>) {
    setBusy(true);
    setError(null);
    try {
      await post(`/api/schedule/${encodeURIComponent(t.slug)}`, body);
      onDone(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }

  function save(e: React.FormEvent) {
    e.preventDefault();
    let badge: Badge = { kind: "unchanged" };
    if (badgeChoice.startsWith("club:")) badge = { kind: "club", id: badgeChoice.slice(5) };
    if (badgeChoice === "upload") {
      if (!upload) {
        setError("Choose a picture for the badge, or leave the badge as it is.");
        return;
      }
      badge = { kind: "upload", base64: upload.base64 };
    }
    const dress = dressPayload({ club: club?.id ?? null, color, colorTouched, badge });
    if (match) {
      void send({ action: "update", key: match.key, date, time: time || null, opponent: opponent.trim(), ...dress });
    } else {
      const tournament = tournamentToSend(names, choice, typed);
      if (!tournament) {
        setError("Choose a tournament, or type one in.");
        return;
      }
      void send({ action: "add", tournament, date, time: time || null, opponent: opponent.trim(), ...dress });
    }
  }

  return (
    <form className="form schedule-form" onSubmit={save}>
      {!match && (
        <>
          <label>
            Tournament
            <select className="select" value={choice} onChange={(e) => setChoice(e.target.value)}>
              {names.map((n) => (
                <option key={n.slug} value={n.slug}>
                  {n.name}
                </option>
              ))}
              <option value={OTHER}>{names.length ? "Other…" : "New tournament…"}</option>
            </select>
          </label>
          {choice === OTHER && (
            <label>
              <span>Tournament name <span className="muted small">(VME adds it)</span></span>
              <input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="e.g. Spring Fling 2027" required autoFocus={names.length > 0} />
            </label>
          )}
        </>
      )}
      {clubs.length > 0 && (
        <label>
          <span>Club <span className="muted small">(fills in the name, colour and badge)</span></span>
          <select className="select" value={club?.id ?? ""} onChange={(e) => pickClub(e.target.value)}>
            <option value="">{match ? "Unchanged" : "None"}</option>
            {clubs.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="club-colors">
        {badgePreview ? (
          <img className="crest" src={badgePreview} alt="" width={28} height={28} />
        ) : (
          <span className="crest crest-blank" style={{ width: 28, height: 28, background: color ?? "#888888" }} aria-hidden />
        )}
        <span className="muted small">Colour</span>
        {club?.colors.map((c) => (
          <button
            key={c}
            type="button"
            className={`swatch${color === c ? " picked" : ""}`}
            style={{ background: c }}
            title={c}
            aria-label={`Colour ${c}`}
            onClick={() => pickColor(c)}
          />
        ))}
        <input type="color" value={color ?? "#888888"} onChange={(e) => pickColor(e.target.value)} title="The opponent's colour" />
      </div>
      <label>
        Badge
        <select className="select" value={badgeChoice} onChange={(e) => setBadgeChoice(e.target.value)}>
          <option value="">{club ? "The club's" : match ? "Unchanged" : "None"}</option>
          {clubs
            .filter((c) => c.logo)
            .map((c) => (
              <option key={c.id} value={`club:${c.id}`}>
                {c.name}'s badge
              </option>
            ))}
          <option value="upload">Upload a picture…</option>
        </select>
      </label>
      {badgeChoice === "upload" && (
        <input
          type="file"
          accept="image/png,image/jpeg,image/webp"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (!f) return;
            badgePicture(f)
              .then(setUpload)
              .catch(() => setError("That picture could not be read."));
          }}
        />
      )}
      <label>
        Opponent
        <input value={opponent} onChange={(e) => setOpponent(e.target.value)} required={!club} maxLength={120} placeholder={club?.name} />
      </label>
      <div className="form-row">
        <label>
          Date
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
        </label>
        <label>
          <span>Time <span className="muted small">(optional)</span></span>
          <input type="time" value={time} onChange={(e) => setTime(e.target.value)} />
        </label>
      </div>
      {error && <p className="error">{error}</p>}
      <div className="actions">
        <button type="submit" className="primary" disabled={busy}>
          {match ? "Save" : "Add match"}
        </button>
        <button type="button" onClick={() => onDone(false)} disabled={busy}>
          Cancel
        </button>
        {match && (
          <button
            type="button"
            className="danger"
            disabled={busy}
            onClick={() => confirm(`Take ${match.opponent} on ${formatDate(match.date)} off the schedule?`) && void send({ action: "delete", key: match.key })}
          >
            Cancel match
          </button>
        )}
      </div>
      <p className="muted small">VME applies this within a minute while its PC is on.</p>
    </form>
  );
}
