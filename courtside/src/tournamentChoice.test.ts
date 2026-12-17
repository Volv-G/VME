// Run with `npm test` (Node's own test runner; no extra packages).
import { test } from "node:test";
import assert from "node:assert/strict";
import { initialChoice, OTHER, tournamentToSend } from "./tournamentChoice.ts";

const names = [
  { slug: "PSR_2026", name: "PSR 2026" },
  { slug: "Willamette_Classic_2026", name: "Willamette Classic 2026" },
];

test("starts on the preferred tournament when VME has it", () => {
  assert.equal(initialChoice(names, "Willamette_Classic_2026"), "Willamette_Classic_2026");
});

test("starts on the first tournament when the preferred one is missing or unset", () => {
  assert.equal(initialChoice(names, "Gone_2025"), "PSR_2026");
  assert.equal(initialChoice(names), "PSR_2026");
});

test("starts on Other when VME has no tournaments", () => {
  assert.equal(initialChoice([], "PSR_2026"), OTHER);
});

test("a picked tournament is sent as its folder name", () => {
  assert.equal(tournamentToSend(names, "PSR_2026", "ignored"), "PSR_2026");
});

test("a pick VME doesn't have sends nothing", () => {
  assert.equal(tournamentToSend(names, "Not_There", ""), "");
});

test("a typed name VME already has is sent as its folder, any case", () => {
  assert.equal(tournamentToSend(names, OTHER, "  willamette classic 2026 "), "Willamette_Classic_2026");
  assert.equal(tournamentToSend(names, OTHER, "psr_2026"), "PSR_2026");
});

test("a new typed name is sent as typed, trimmed", () => {
  assert.equal(tournamentToSend(names, OTHER, "  Spring Fling 2027 "), "Spring Fling 2027");
});

test("Other with nothing typed sends nothing", () => {
  assert.equal(tournamentToSend(names, OTHER, "   "), "");
});
