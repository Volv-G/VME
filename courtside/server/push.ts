/**
 * Web Push: a join request appears on the admins' phones and computers
 * the moment it is made, through the browser's own push service
 * (Mozilla's for Firefox, Google's for Chrome, Samsung's, Microsoft's).
 * Nothing to install and no account anywhere: an admin taps "Notify me
 * on this device" on /admin, the browser hands over a subscription (an
 * endpoint URL and a key), and the site keeps it in `push_subs`.
 *
 * The message is encrypted for that browser (RFC 8291, aes128gcm), so
 * the push service relays it without reading it, and signed with the
 * site's VAPID key (RFC 8292) so the service knows it is from us. The
 * private key is the secret VAPID_PRIVATE_KEY (a P-256 JWK); its public
 * half is what browsers subscribe with, served by GET /api/push.
 *
 * Only admins can subscribe, and only those still admins are sent to:
 * someone no longer an admin keeps a row but gets nothing.
 *
 *   GET  /api/push              {key}: the public key to subscribe with
 *   POST /api/push/subscribe    the browser's PushSubscription JSON
 *   POST /api/push/unsubscribe  {endpoint}
 *   POST /api/push/test         send yourself a test, on every device
 */
import type { Env } from "../shared/env";
import type { Membership } from "../shared/api";
import { allAdmins, type Viewer } from "./access";
import { Names } from "./content";
import { HttpError, json, readBody } from "./http";

// ---- base64url -------------------------------------------------------

export function b64u(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function unb64u(s: string): Uint8Array {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

const enc = new TextEncoder();

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let i = 0;
  for (const p of parts) {
    out.set(p, i);
    i += p.length;
  }
  return out;
}

async function hmac(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, data));
}

// ---- encryption (RFC 8291) -------------------------------------------

export interface Keys {
  /** The browser's public key, 65 bytes uncompressed P-256, base64url. */
  p256dh: string;
  /** The browser's 16-byte auth secret, base64url. */
  auth: string;
}

/** For the RFC's test vector only: a fixed salt and sender key. */
export interface Fixed {
  salt: Uint8Array;
  privateJwk: JsonWebKey;
}

/** The request body for one push: header (salt, record size, our
 *  one-time public key) and the payload in a single record. */
export async function encrypt(keys: Keys, plaintext: Uint8Array, fixed?: Fixed): Promise<Uint8Array> {
  const uaPublic = unb64u(keys.p256dh);
  const authSecret = unb64u(keys.auth);
  const ecdh = { name: "ECDH", namedCurve: "P-256" } as const;

  let asPrivate: CryptoKey;
  let asPublic: Uint8Array;
  if (fixed) {
    asPrivate = await crypto.subtle.importKey("jwk", fixed.privateJwk, ecdh, false, ["deriveBits"]);
    asPublic = concat(new Uint8Array([4]), unb64u(fixed.privateJwk.x!), unb64u(fixed.privateJwk.y!));
  } else {
    const pair = (await crypto.subtle.generateKey(ecdh, true, ["deriveBits"])) as CryptoKeyPair;
    asPrivate = pair.privateKey;
    asPublic = new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer);
  }
  const uaKey = await crypto.subtle.importKey("raw", uaPublic, ecdh, false, []);
  const secret = new Uint8Array(
    // `public` is the standard name; the Workers types spell it `$public`.
    await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey } as unknown as SubtleCryptoDeriveKeyAlgorithm, asPrivate, 256)
  );

  // HKDF by hand: each output is no longer than one hash, so one round.
  const prkKey = await hmac(authSecret, secret);
  const ikm = await hmac(prkKey, concat(enc.encode("WebPush: info\0"), uaPublic, asPublic, new Uint8Array([1])));
  const salt = fixed?.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const prk = await hmac(salt, ikm);
  const cek = (await hmac(prk, concat(enc.encode("Content-Encoding: aes128gcm\0"), new Uint8Array([1])))).slice(0, 16);
  const nonce = (await hmac(prk, concat(enc.encode("Content-Encoding: nonce\0"), new Uint8Array([1])))).slice(0, 12);

  const aes = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  // 0x02: the last (and only) record, no padding.
  const sealed = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, aes, concat(plaintext, new Uint8Array([2])))
  );
  const header = new Uint8Array(21);
  new DataView(header.buffer).setUint32(16, 4096);
  header.set(salt, 0);
  header[20] = asPublic.length;
  return concat(header, asPublic, sealed);
}

// ---- VAPID (RFC 8292) ------------------------------------------------

function vapidJwk(env: Env): JsonWebKey {
  if (!env.VAPID_PRIVATE_KEY) throw new HttpError(503, "Notifications aren't set up on the site (VAPID_PRIVATE_KEY).");
  try {
    const { kty, crv, x, y, d } = JSON.parse(env.VAPID_PRIVATE_KEY) as JsonWebKey;
    return { kty, crv, x, y, d };
  } catch {
    throw new HttpError(503, "VAPID_PRIVATE_KEY is not a JWK.");
  }
}

/** The public key browsers subscribe with (uncompressed P-256). */
export function vapidPublic(env: Env): string {
  const k = vapidJwk(env);
  return b64u(concat(new Uint8Array([4]), unb64u(k.x!), unb64u(k.y!)));
}

async function vapidAuth(env: Env, endpoint: string): Promise<string> {
  const key = await crypto.subtle.importKey("jwk", vapidJwk(env), { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const head = b64u(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const body = b64u(
    enc.encode(
      JSON.stringify({
        aud: new URL(endpoint).origin,
        exp: Math.floor(Date.now() / 1000) + 12 * 3600,
        // Who to contact about these pushes: the site itself, not an email.
        sub: "https://courtside-vb.pages.dev",
      })
    )
  );
  // WebCrypto's ECDSA signature is r||s, which is what ES256 wants.
  const sig = new Uint8Array(
    await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, enc.encode(`${head}.${body}`))
  );
  return `vapid t=${head}.${body}.${b64u(sig)}, k=${vapidPublic(env)}`;
}

// ---- subscriptions ---------------------------------------------------

interface Sub {
  endpoint: string;
  p256dh: string;
  auth: string;
  email: string;
}

export interface Message {
  title: string;
  body: string;
  /** A later message with the same tag replaces this one on the device. */
  tag?: string;
  /** Opened when the notification is tapped. */
  url?: string;
}

/** Send to each subscription; drop those the push service says are gone. */
async function sendAll(env: Env, subs: Sub[], msg: Message, topic?: string): Promise<{ sent: number; failed: number }> {
  const payload = enc.encode(JSON.stringify(msg));
  let sent = 0;
  let failed = 0;
  await Promise.all(
    subs.map(async (s) => {
      try {
        const headers: Record<string, string> = {
          authorization: await vapidAuth(env, s.endpoint),
          "content-encoding": "aes128gcm",
          "content-type": "application/octet-stream",
          // Kept a day for a phone that's off; delivered at once when it's on.
          ttl: "86400",
          urgency: "high",
        };
        if (topic) headers.topic = topic;
        const r = await fetch(s.endpoint, {
          method: "POST",
          headers,
          body: await encrypt(s, payload),
          signal: AbortSignal.timeout(8000),
        });
        if (r.ok) {
          sent++;
          return;
        }
        failed++;
        if (r.status === 404 || r.status === 410) {
          await env.DB.prepare("DELETE FROM push_subs WHERE endpoint = ?").bind(s.endpoint).run();
        } else {
          console.warn("push refused", r.status, new URL(s.endpoint).host, (await r.text()).slice(0, 200));
        }
      } catch (e) {
        failed++;
        console.warn("push failed", new URL(s.endpoint).host, String(e));
      }
    })
  );
  return { sent, failed };
}

async function adminSubs(env: Env): Promise<Sub[]> {
  const admins = new Set(await allAdmins(env));
  const { results } = await env.DB.prepare("SELECT endpoint, p256dh, auth, email FROM push_subs").all<Sub>();
  return results.filter((s) => admins.has(s.email));
}

/**
 * Tell every admin's devices about a new request. Never throws: a push
 * that fails must not fail the request it announces (the email still
 * goes, and /admin still shows it).
 */
export async function pushRequest(env: Env, memberId: number): Promise<void> {
  try {
    if (!env.VAPID_PRIVATE_KEY) return;
    const subs = await adminSubs(env);
    if (!subs.length) return;
    const m = await env.DB.prepare("SELECT * FROM members WHERE id = ?").bind(memberId).first<Membership>();
    if (!m) return;
    const d = await new Names(env).describe(m);
    const who = d.role === "coach" ? "as a coach" : `for ${d.player_name}`;
    await sendAll(
      env,
      subs,
      {
        title: `Join request: ${d.team_name}`,
        body: `${d.email} ${who}${d.note ? `\n“${d.note}”` : ""}`,
        tag: `join-${memberId}`,
        url: "/admin",
      },
      `join-${memberId}`
    );
  } catch (e) {
    console.warn("push for request", memberId, String(e));
  }
}

/** `local`: plain http allowed too, for a test receiver under DEV_NO_AUTH. */
function cleanSub(body: unknown, local = false): { endpoint: string; p256dh: string; auth: string } {
  const b = (body ?? {}) as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
  const endpoint = String(b.endpoint || "");
  const p256dh = String(b.keys?.p256dh || "");
  const auth = String(b.keys?.auth || "");
  let ok = false;
  try {
    ok =
      endpoint.length < 2000 &&
      (new URL(endpoint).protocol === "https:" || (local && new URL(endpoint).protocol === "http:")) &&
      unb64u(p256dh).length === 65 &&
      unb64u(auth).length === 16;
  } catch {
    ok = false;
  }
  if (!ok) throw new HttpError(400, "That isn't a push subscription.");
  return { endpoint, p256dh, auth };
}

/** /api/push/* for a signed-in admin. */
export async function pushRoute(path: string, request: Request, env: Env, v: Viewer): Promise<Response> {
  if (!v.admin) throw new HttpError(403, "Admins only.");
  const method = request.method;
  if (path === "push" && method === "GET") return json({ key: vapidPublic(env) });
  if (path === "push/subscribe" && method === "POST") {
    const s = cleanSub(await readBody(request), env.DEV_NO_AUTH === "1");
    await env.DB.prepare(
      "INSERT OR REPLACE INTO push_subs (endpoint, p256dh, auth, email, created_at) VALUES (?, ?, ?, ?, ?)"
    )
      .bind(s.endpoint, s.p256dh, s.auth, v.email, Date.now())
      .run();
    return json({ ok: true });
  }
  if (path === "push/unsubscribe" && method === "POST") {
    const { endpoint } = await readBody<{ endpoint?: string }>(request);
    await env.DB.prepare("DELETE FROM push_subs WHERE endpoint = ? AND email = ?").bind(String(endpoint || ""), v.email).run();
    return json({ ok: true });
  }
  if (path === "push/test" && method === "POST") {
    const { results } = await env.DB.prepare("SELECT endpoint, p256dh, auth, email FROM push_subs WHERE email = ?")
      .bind(v.email)
      .all<Sub>();
    if (!results.length) throw new HttpError(400, "No device of yours is set to be notified.");
    const r = await sendAll(env, results, {
      title: "Courtside VB",
      body: "Notifications work. Join requests will show up like this.",
      tag: "test",
      url: "/admin",
    });
    return json(r);
  }
  throw new HttpError(404, "Not found");
}
