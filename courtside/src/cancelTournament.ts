/** Which tournaments a coach can cancel in one go: those with upcoming
 *  matches that aren't already being cancelled (a delete waiting for VME).
 *  Pure, so it is tested without the page. */

export type Cancellable = {
  /** VME's folder name: what the upcoming matches are grouped by. */
  slug: string;
  name: string;
  /** The keys of the matches still to cancel. */
  keys: string[];
  /** The first of their days, YYYY-MM-DD. */
  firstDate: string;
};

type Match = { key: string; tournament: string; tournament_name: string; date: string };
type Pending = { action: string; key?: string | null };

export function cancellable(upcoming: Match[], pending: Pending[]): Cancellable[] {
  const going = new Set(pending.filter((p) => p.action === "delete" && p.key).map((p) => p.key));
  const by = new Map<string, Cancellable>();
  for (const m of upcoming) {
    if (going.has(m.key)) continue;
    const t = by.get(m.tournament) ?? { slug: m.tournament, name: m.tournament_name, keys: [], firstDate: m.date };
    t.keys.push(m.key);
    if (m.date < t.firstDate) t.firstDate = m.date;
    by.set(m.tournament, t);
  }
  return [...by.values()].sort((a, b) => a.firstDate.localeCompare(b.firstDate) || a.name.localeCompare(b.name));
}
