/**
 * What a schedule form sends about the opponent's look: a club (name,
 * colour and badge), a colour on its own, a badge on its own - one
 * club's badge, or a picture uploaded. Anything left alone is not sent,
 * so VME keeps what the match already has.
 */
export type Badge =
  | { kind: "unchanged" }
  | { kind: "club"; id: string }
  | { kind: "upload"; base64: string };

export interface Dress {
  /** A club picked: VME gives the opponent its colour and badge. */
  club: string | null;
  color: string | null;
  /** Was the colour changed in the form? Untouched, it isn't sent. */
  colorTouched: boolean;
  badge: Badge;
}

export function dressPayload(d: Dress): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (d.club) out.club = d.club;
  if ((d.club || d.colorTouched) && d.color) out.color = d.color;
  if (d.badge.kind === "club") out.logo = `club:${d.badge.id}`;
  if (d.badge.kind === "upload") {
    out.logo = "upload";
    out.logo_upload = { base64: d.badge.base64 };
  }
  return out;
}
