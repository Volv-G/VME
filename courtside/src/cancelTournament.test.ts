// Run with `npm test` (Node's own test runner; no extra packages).
import { test } from "node:test";
import assert from "node:assert/strict";
import { cancellable } from "./cancelTournament.ts";

const m = (key: string, tournament: string, date: string) => ({ key, tournament, tournament_name: tournament.replace(/_/g, " "), date });

test("groups upcoming matches by tournament, with counts and first day, soonest first", () => {
  const got = cancellable(
    [m("B/2027-02-01/1", "Later_Cup", "2027-02-01"), m("A/2026-12-21/2", "Jamboree", "2026-12-21"), m("A/2026-12-20/1", "Jamboree", "2026-12-20")],
    [],
  );
  assert.deepEqual(got.map((t) => [t.slug, t.keys.length, t.firstDate]), [
    ["Jamboree", 2, "2026-12-20"],
    ["Later_Cup", 1, "2027-02-01"],
  ]);
  assert.equal(got[0].name, "Jamboree");
});

test("a match already waiting to be cancelled is left out, and a tournament with none left", () => {
  const up = [m("A/1", "Jamboree", "2026-12-20"), m("A/2", "Jamboree", "2026-12-20"), m("C/1", "Cup", "2026-12-22")];
  const got = cancellable(up, [{ action: "delete", key: "A/1" }, { action: "delete", key: "C/1" }]);
  assert.deepEqual(got.map((t) => [t.slug, t.keys]), [["Jamboree", ["A/2"]]]);
});

test("other waiting changes (moves, adds) don't hide a match", () => {
  const got = cancellable([m("A/1", "Jamboree", "2026-12-20")], [{ action: "update", key: "A/1" }, { action: "add" }]);
  assert.equal(got[0].keys.length, 1);
});

test("nothing upcoming, nothing to cancel", () => {
  assert.deepEqual(cancellable([], []), []);
});
