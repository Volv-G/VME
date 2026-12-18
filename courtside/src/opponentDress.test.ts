import { test } from "node:test";
import assert from "node:assert/strict";
import { dressPayload } from "./opponentDress.ts";

const none = { club: null, color: null, colorTouched: false, badge: { kind: "unchanged" as const } };

test("nothing changed sends nothing, so VME keeps colour and badge", () => {
  assert.deepEqual(dressPayload({ ...none, color: "#123456" }), {});
});

test("a colour changed on its own is sent without a club", () => {
  assert.deepEqual(dressPayload({ ...none, color: "#abcdef", colorTouched: true }), { color: "#abcdef" });
});

test("a club picked sends the club and its colour", () => {
  assert.deepEqual(dressPayload({ ...none, club: "nw-jrs", color: "#04a8fa" }), { club: "nw-jrs", color: "#04a8fa" });
});

test("a club's badge on its own", () => {
  assert.deepEqual(dressPayload({ ...none, badge: { kind: "club", id: "prism" } }), { logo: "club:prism" });
});

test("an uploaded picture", () => {
  assert.deepEqual(dressPayload({ ...none, badge: { kind: "upload", base64: "iVBOR" } }), {
    logo: "upload",
    logo_upload: { base64: "iVBOR" },
  });
});

test("colour and badge together, no club", () => {
  assert.deepEqual(
    dressPayload({ club: null, color: "#000000", colorTouched: true, badge: { kind: "club", id: "ignite" } }),
    { color: "#000000", logo: "club:ignite" }
  );
});
