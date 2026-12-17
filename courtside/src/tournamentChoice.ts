/**
 * Picking the tournament for a new match: one of VME's tournaments (the
 * team doc's `tournament_names`, published by VME), or "Other" and a
 * name typed in for one VME doesn't have yet. VME makes the folder when
 * it applies the change.
 */
export interface TournamentName {
  /** VME's folder name. */
  slug: string;
  name: string;
}

/** The select's value for "Other…". Not a valid folder name in VME. */
export const OTHER = "__other__";

/** The select's first value: `preferred` (a slug) if VME has it, else
 *  the first tournament, else Other - there is nothing to pick. */
export function initialChoice(names: TournamentName[], preferred?: string | null): string {
  if (preferred && names.some((n) => n.slug === preferred)) return preferred;
  return names[0]?.slug ?? OTHER;
}

/**
 * What to send as the match's `tournament`: the folder name of the one
 * picked, or of the one typed when VME already has it under that name
 * (any case), so a retyped name doesn't make a second folder; otherwise
 * the typed name. "" when nothing is chosen.
 */
export function tournamentToSend(names: TournamentName[], choice: string, typed: string): string {
  if (choice !== OTHER) return names.some((n) => n.slug === choice) ? choice : "";
  const text = typed.trim();
  const known = names.find((n) => n.name.toLowerCase() === text.toLowerCase() || n.slug.toLowerCase() === text.toLowerCase());
  return known?.slug ?? text;
}
