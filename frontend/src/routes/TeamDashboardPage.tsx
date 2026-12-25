import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api } from "../api/client";
import type { RosterDto, TournamentSummary, UpcomingMatchDto } from "../types/api";
import { Modal } from "../components/Modal";
import { AesImportDialog } from "../components/AesImportDialog";
import { StatsButton } from "../components/StatsButton";
import { SitePublishButton } from "../components/SitePublishButton";
import { TeamRenderQueue } from "../components/TeamRenderQueue";
import { TeamFullRendersPanel } from "../components/TeamFullRendersPanel";
import { TeamSeasonReelsPanel } from "../components/TeamSeasonReelsPanel";
import { TeamStoragePanel } from "../components/TeamStoragePanel";
import { displayName } from "../util/names";
import { formatTime } from "../util/time";

export function TeamDashboardPage() {
  const { team = "" } = useParams();
  const [tournaments, setTournaments] = useState<TournamentSummary[]>([]);
  const [roster, setRoster] = useState<RosterDto | null>(null);
  const [upcoming, setUpcoming] = useState<UpcomingMatchDto[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [importing, setImporting] = useState(false);
  // Edit-tournament form: the folder name never changes (it keys match
  // links, site addresses and upload templates), only the display names.
  const [editing, setEditing] = useState<string | null>(null);
  const [editAbbrev, setEditAbbrev] = useState("");
  const [editFull, setEditFull] = useState("");
  // New-tournament form. `name` is the folder slug (URL identifier);
  // `abbreviation` and `full_name` are optional display strings written
  // to the tournament.json sidecar - they back the {tournament_abbr}
  // and {tournament_full} template variables used by YouTube uploads.
  const [newName, setNewName] = useState("");
  const [newAbbrev, setNewAbbrev] = useState("");
  const [newFullName, setNewFullName] = useState("");

  const load = useCallback(async () => {
    try {
      setError(null);
      const [t, r] = await Promise.all([api.listTournaments(team), api.getRoster(team)]);
      setTournaments(t);
      // Matches put on the schedule here, on the site or from the phone.
      api.listUpcoming(team).then(setUpcoming).catch(() => setUpcoming([]));
      setRoster(r);
    } catch (e) {
      setError(String(e));
    }
  }, [team]);

  useEffect(() => { void load(); }, [load]);

  async function openEdit(name: string) {
    try {
      const info = await api.getTournamentInfo(team, name);
      setEditAbbrev(info.abbreviation ?? "");
      setEditFull(info.full_name ?? "");
      setEditing(name);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  async function saveEdit() {
    if (!editing) return;
    try {
      await api.putTournamentInfo(team, editing, {
        abbreviation: editAbbrev.trim() || null,
        full_name: editFull.trim() || null,
      });
      setEditing(null);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  async function deleteTournament(name: string) {
    if (!window.confirm(`Delete the tournament "${displayName(name)}"? Only one with no video can be deleted; its scheduled matches go with it.`)) return;
    try {
      await api.deleteTournament(team, name);
      await load();
    } catch (e) {
      // The server says which matches still hold footage.
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  async function createTournament() {
    const name = newName.trim();
    if (!name) return;
    try {
      const created = await api.createTournament(team, name);
      // Persist the display-name sidecar if either optional field was
      // filled in. We hit this endpoint AFTER createTournament so the
      // folder is guaranteed to exist (putTournamentInfo 404s otherwise).
      // Empty strings -> null so the backend stores "unset" rather than
      // an empty string masquerading as a real value.
      const abbr = newAbbrev.trim();
      const full = newFullName.trim();
      if (abbr || full) {
        try {
          await api.putTournamentInfo(team, created.name, {
            abbreviation: abbr || null,
            full_name: full || null,
          });
        } catch (e) {
          // Sidecar failure is non-fatal; the tournament folder is
          // created and the user can fill the fields on its dashboard.
          setError(
            `Tournament created, but failed to save display names: ${e}`
          );
        }
      }
      setNewName("");
      setNewAbbrev("");
      setNewFullName("");
      setCreating(false);
      await load();
    } catch (e) {
      setError(String(e));
    }
  }

  function closeCreate() {
    // Reset on close so a cancelled create doesn't pre-fill the next
    // attempt with leftover text.
    setNewName("");
    setNewAbbrev("");
    setNewFullName("");
    setCreating(false);
  }

  return (
    <div className="page">
      <div className="card">
        <div className="card-header">
          <h2>{displayName(team)}</h2>
          <div className="toolbar">
            <SitePublishButton />
            <StatsButton scope={{ team }} title={`${displayName(team)}: all matches`} />
            <Link
              className="button-like"
              to={`/teams/${encodeURIComponent(team)}/settings`}
              title="Team name, colour and logo (Roster), uploads, naming…"
            >
              ⚙ Settings
            </Link>
            <Link to="/" className="muted">← All teams</Link>
          </div>
        </div>
        {error && <div className="error">{error}</div>}
      </div>

      {upcoming.length > 0 && (
        <div className="card">
          <div className="card-header">
            <h2>Upcoming</h2>
            <span className="row-meta">Added here, on the site or from the phone. Add one from a tournament's page.</span>
          </div>
          <div className="list">
            {upcoming.map((m) => {
              const [tour, date, name] = m.key.split("/");
              return (
                <Link
                  key={m.key}
                  to={`/teams/${encodeURIComponent(team)}/tournaments/${encodeURIComponent(tour)}/dates/${encodeURIComponent(date)}/matches/${encodeURIComponent(name)}`}
                  className="list-row"
                >
                  <div>
                    <div>vs {m.opponent}</div>
                    <div className="row-meta">
                      {m.date}
                      {m.time ? ` ${formatTime(m.time)}` : ""} – {m.tournament_name}
                    </div>
                  </div>
                  <span className="muted">→</span>
                </Link>
              );
            })}
          </div>
        </div>
      )}

      <div className="card">
        <div className="card-header">
          <h2>Tournaments</h2>
          <span className="toolbar">
            <button onClick={() => setImporting(true)}>Import from AES…</button>
            <button className="primary" onClick={() => setCreating(true)}>+ New tournament</button>
          </span>
        </div>

        {tournaments.length === 0 && (
          <p className="muted">No tournaments yet.</p>
        )}

        <div className="list">
          {tournaments.map((t) => (
            <Link
              key={t.name}
              to={`/teams/${encodeURIComponent(team)}/tournaments/${encodeURIComponent(t.name)}`}
              className="list-row"
            >
              <div>
                <div>{displayName(t.name)}</div>
                <div className="row-meta">
                  {t.match_count} match{t.match_count === 1 ? "" : "es"}
                </div>
              </div>
              <span className="toolbar">
                {/* Inside the row's link: stop the click opening the tournament. */}
                <button
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    void openEdit(t.name);
                  }}
                >
                  Edit
                </button>
                <button
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    void deleteTournament(t.name);
                  }}
                >
                  Delete
                </button>
                <span className="muted">→</span>
              </span>
            </Link>
          ))}
        </div>
      </div>

      <TeamRenderQueue team={team} />

      <TeamFullRendersPanel team={team} />

      <TeamSeasonReelsPanel team={team} />

      <TeamStoragePanel team={team} />

      {/* Settings moved to their own page once there were two upload
          engines: a playlist is YouTube's vocabulary and a folder path
          is OneDrive's, and a single stack asked the reader to work out
          which half applied to them. */}
      <div className="card">
        <div className="card-header">
          <h2>Settings</h2>
          <Link
            className="primary button-like"
            to={`/teams/${encodeURIComponent(team)}/settings`}
          >
            Open settings
          </Link>
        </div>
        <p className="muted">
          Upload destinations, YouTube and OneDrive accounts, file naming,
          media server, and the roster.
        </p>
      </div>

      <AesImportDialog team={team} open={importing} onClose={() => setImporting(false)} onImported={() => void load()} />

      <Modal
        open={editing !== null}
        title={`Edit ${editing ? displayName(editing) : ""}`}
        onClose={() => setEditing(null)}
        width="min(520px, 92vw)"
      >
        <label>
          Abbreviation <span className="muted">(optional)</span>
          <input
            value={editAbbrev}
            onChange={(e) => setEditAbbrev(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && void saveEdit()}
            autoFocus
            title="Short name used in YouTube titles ({tournament_abbr})."
          />
        </label>
        <label style={{ marginTop: 8 }}>
          Full name <span className="muted">(optional)</span>
          <input
            value={editFull}
            onChange={(e) => setEditFull(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && void saveEdit()}
            title="Long name used in YouTube descriptions ({tournament_full})."
          />
        </label>
        <p className="muted" style={{ fontSize: 11, marginTop: 8 }}>
          The folder name stays as it is: match links, site addresses and upload templates use it.
        </p>
        <div className="toolbar" style={{ marginTop: 16, justifyContent: "flex-end" }}>
          <button onClick={() => setEditing(null)}>Cancel</button>
          <button className="primary" onClick={() => void saveEdit()}>Save</button>
        </div>
      </Modal>

      <Modal
        open={creating}
        title="New tournament"
        onClose={closeCreate}
        width="min(520px, 92vw)"
      >
        {/* Name = folder slug (URL identifier). The other two fields
            are optional display strings (sidecar in tournament.json)
            used by the YouTube upload templates. Pressing Enter in any
            field submits the form. */}
        <label>
          Tournament name
          <input
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && createTournament()}
            autoFocus
            placeholder="e.g. PSR_2026"
          />
        </label>
        <label style={{ marginTop: 8 }}>
          Abbreviation <span className="muted">(optional)</span>
          <input
            value={newAbbrev}
            onChange={(e) => setNewAbbrev(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && createTournament()}
            placeholder={newName ? newName.replace(/_/g, " ") : "e.g. PSR 26"}
            title="Short name used in YouTube titles (and {tournament_abbr} template variable). Falls back to the folder name with underscores replaced by spaces."
          />
        </label>
        <label style={{ marginTop: 8 }}>
          Full name <span className="muted">(optional)</span>
          <input
            value={newFullName}
            onChange={(e) => setNewFullName(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && createTournament()}
            placeholder={newAbbrev || (newName ? newName.replace(/_/g, " ") : "e.g. PSR Spring 2026")}
            title="Long name used in YouTube descriptions (and {tournament_full} template variable). Falls back to the abbreviation when empty."
          />
        </label>
        <p className="muted" style={{ fontSize: 11, marginTop: 8 }}>
          Both display names can be edited later from the tournament
          page; leave blank to fall back to the folder name.
        </p>
        <div className="toolbar" style={{ marginTop: 16, justifyContent: "flex-end" }}>
          <button onClick={closeCreate}>Cancel</button>
          <button className="primary" onClick={createTournament}>Create</button>
        </div>
      </Modal>
    </div>
  );
}
