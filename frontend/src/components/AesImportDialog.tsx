import { useEffect, useState } from "react";
import { api } from "../api/client";
import type { AesLook, AesPlan, ClubDto } from "../types/api";
import { Modal } from "./Modal";

/**
 * Import a team's schedule from an AES event: paste the results page's
 * address, pick the division and the team, see what would happen, then
 * import. Nothing is written before Import; importing again later
 * updates the same matches (new times, courts) instead of adding them
 * twice.
 *
 * Each opponent's club starts on the most similar of VME's clubs (or
 * none); it can be changed to another, to a new club, or to none.
 */
const LAST_URL = "vme.aesImport.lastUrl";

const ACTION: Record<string, string> = {
  new: "New",
  update: "Changed",
  same: "Unchanged",
  played: "Played - left alone",
};

export function AesImportDialog({ team, open, onClose, onImported }: {
  team: string;
  open: boolean;
  onClose: () => void;
  onImported: () => void;
}) {
  const [url, setUrl] = useState(() => {
    try {
      return localStorage.getItem(`${LAST_URL}.${team}`) ?? "";
    } catch {
      return "";
    }
  });
  // The address that was read: preview and import use it, not the live text box.
  const [readUrl, setReadUrl] = useState("");
  const [look, setLook] = useState<AesLook | null>(null);
  const [division, setDivision] = useState<number | null>(null);
  const [aesTeam, setAesTeam] = useState<number | null>(null);
  const [plan, setPlan] = useState<AesPlan | null>(null);
  const [clubs, setClubs] = useState<ClubDto[]>([]);
  // Event club name -> VME club id, "new", or "" (none).
  const [clubChoice, setClubChoice] = useState<Record<string, string>>({});
  const [skip, setSkip] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  useEffect(() => {
    if (open) void api.listClubs().then(setClubs).catch(() => setClubs([]));
  }, [open]);

  async function step<T>(what: string, f: () => Promise<T>): Promise<T | undefined> {
    setBusy(what);
    setError(null);
    try {
      return await f();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return undefined;
    } finally {
      setBusy(null);
    }
  }

  async function doLook(div?: number | null) {
    setPlan(null);
    setDone(null);
    const r = await step("Reading the event…", () => api.aesLook(team, url.trim(), div));
    if (r) setReadUrl(url.trim());
    if (!r) return;
    try {
      localStorage.setItem(`${LAST_URL}.${team}`, url.trim());
    } catch {
      /* only a convenience */
    }
    setLook(r);
    setDivision(r.division);
    setAesTeam(r.suggested_team);
  }

  async function doPreview() {
    if (division == null || aesTeam == null) return;
    const p = await step("Reading the schedule…", () => api.aesPreview(team, readUrl, division, aesTeam));
    if (!p) return;
    setPlan(p);
    setSkip(new Set());
    setClubChoice(Object.fromEntries(p.clubs.map((c) => [c.name, c.club_id ?? ""])));
  }

  async function doImport() {
    if (!plan || division == null || aesTeam == null) return;
    const choice = Object.fromEntries(Object.entries(clubChoice).map(([k, v]) => [k, v === "" ? null : v]));
    const r = await step("Importing…", () => api.aesImport(team, readUrl, division, aesTeam, choice, [...skip]));
    if (!r) return;
    setDone(
      `${r.added.length} added, ${r.updated.length} updated` +
        (r.clubs_created.length ? `, ${r.clubs_created.length} club(s) created` : "") +
        ". The site and the phone get them with the next publish.",
    );
    setPlan(null);
    onImported();
  }

  const toImport = plan?.matches.filter((m) => (m.action === "new" || m.action === "update") && !skip.has(m.match.id)) ?? [];

  return (
    <Modal open={open} title="Import from AES" onClose={onClose} width="min(820px, 94vw)">
      <p className="muted" style={{ marginTop: 0 }}>
        Paste the event's results page from AES (results.advancedeventsystems.com). VME reads only that event's public
        schedule, when you click.
      </p>
      <div style={{ display: "flex", gap: 8 }}>
        <input
          style={{ flex: 1 }}
          value={url}
          onChange={(e) => {
            setUrl(e.target.value);
            // Another address: what was read and previewed no longer applies.
            setLook(null);
            setPlan(null);
            setDone(null);
            setDivision(null);
            setAesTeam(null);
          }}
          placeholder="https://results.advancedeventsystems.com/event/…/divisions/…/overview"
          onKeyDown={(e) => e.key === "Enter" && url.trim() && !busy && void doLook()}
        />
        <button className="primary" disabled={!url.trim() || !!busy} onClick={() => void doLook()}>
          Read
        </button>
      </div>

      {look && (
        <div style={{ marginTop: 12, display: "grid", gap: 8 }}>
          <strong>{look.event.name}</strong>
          <label>
            Division
            <select
              value={division ?? ""}
              onChange={(e) => {
                const d = Number(e.target.value);
                setDivision(d);
                void doLook(d);
              }}
            >
              {division == null && <option value="">Choose…</option>}
              {look.divisions.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </label>
          {division != null && look.teams.length === 0 && <p className="muted">No teams found in this division.</p>}
          {look.teams.length > 0 && (
            <label>
              Our team on AES
              <select value={aesTeam ?? ""} onChange={(e) => {
                  setAesTeam(Number(e.target.value));
                  setPlan(null); // the preview was for another team
                  setDone(null);
                }}>
                {aesTeam == null && <option value="">Choose…</option>}
                {look.teams.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                    {t.club ? ` (${t.club})` : ""}
                  </option>
                ))}
              </select>
            </label>
          )}
          <div>
            <button disabled={division == null || aesTeam == null || !!busy} onClick={() => void doPreview()}>
              Preview
            </button>
          </div>
        </div>
      )}

      {plan && (
        <div style={{ marginTop: 14 }}>
          <p className="muted">
            Tournament: <strong>{plan.tournament}</strong> {plan.tournament_exists ? "(already in VME)" : "(new)"}
          </p>
          <table className="aes-plan">
            <thead>
              <tr>
                <th />
                <th>When</th>
                <th>Court</th>
                <th>Opponent</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {plan.matches.map((m) => {
                const can = m.action === "new" || m.action === "update";
                return (
                  <tr key={m.match.id} className={can ? "" : "muted"}>
                    <td>
                      {can && (
                        <input
                          type="checkbox"
                          checked={!skip.has(m.match.id)}
                          onChange={(e) => {
                            const next = new Set(skip);
                            if (e.target.checked) next.delete(m.match.id);
                            else next.add(m.match.id);
                            setSkip(next);
                          }}
                        />
                      )}
                    </td>
                    <td>
                      {m.match.date} {m.match.time ?? ""}
                    </td>
                    <td>{m.match.court ?? ""}</td>
                    <td>{m.match.opponent}</td>
                    <td>
                      {ACTION[m.action]}
                      {m.changes.length ? ` (${m.changes.join(", ")})` : ""}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          {plan.clubs.length > 0 && (
            <>
              <h4 style={{ marginBottom: 4 }}>Opponents' clubs</h4>
              <p className="muted" style={{ marginTop: 0 }}>
                A new match takes its club's colour and badge. The most similar club is picked; change it if it's wrong.
              </p>
              {plan.clubs.map((c) => (
                <label key={c.name} style={{ display: "flex", gap: 8, alignItems: "center" }}>
                  <span style={{ flex: 1 }}>{c.name}</span>
                  <select value={clubChoice[c.name] ?? ""} onChange={(e) => setClubChoice({ ...clubChoice, [c.name]: e.target.value })}>
                    <option value="">No club</option>
                    <option value="new">New club "{c.name}"</option>
                    {clubs.map((k) => (
                      <option key={k.id} value={k.id}>
                        {k.name}
                        {k.id === c.club_id ? " (closest)" : ""}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </>
          )}

          <div className="toolbar" style={{ marginTop: 12 }}>
            <button className="primary" disabled={!toImport.length || !!busy} onClick={() => void doImport()}>
              Import {toImport.length} match{toImport.length === 1 ? "" : "es"}
            </button>
            {!toImport.length && <span className="muted">Nothing new to import.</span>}
          </div>
        </div>
      )}

      {busy && <p className="muted">{busy}</p>}
      {error && <div className="error">{error}</div>}
      {done && <p>{done}</p>}
    </Modal>
  );
}
