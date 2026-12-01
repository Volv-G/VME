import { useEffect, useState } from "react";
import { post } from "./api";

/**
 * "Notify me on this device": join requests as notifications from the
 * browser (server/push.ts), on each phone or computer an admin turns it
 * on for. The subscription lives in the browser; the site keeps a copy
 * to send to, refreshed whenever this page is opened.
 */
type State = "loading" | "unsupported" | "off" | "on" | "denied";

const supported = () =>
  typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

function keyBytes(b64u: string): Uint8Array<ArrayBuffer> {
  const b64 = b64u.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

async function current(): Promise<PushSubscription | null> {
  const reg = await navigator.serviceWorker.getRegistration("/");
  return (await reg?.pushManager.getSubscription()) ?? null;
}

export function PushSetting() {
  const [state, setState] = useState<State>("loading");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!supported()) {
      setState("unsupported");
      return;
    }
    if (Notification.permission === "denied") {
      setState("denied");
      return;
    }
    current()
      .then((sub) => {
        if (sub && Notification.permission === "granted") {
          setState("on");
          // The site's copy may be gone (pruned, a new database): send it again.
          void post("/api/push/subscribe", sub.toJSON()).catch(() => {});
        } else {
          setState("off");
        }
      })
      .catch(() => setState("off"));
  }, []);

  async function run(f: () => Promise<void>) {
    setBusy(true);
    setError(null);
    setMsg(null);
    try {
      await f();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const turnOn = () =>
    run(async () => {
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        setState(permission === "denied" ? "denied" : "off");
        return;
      }
      const reg = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
      await navigator.serviceWorker.ready;
      const r = await fetch("/api/push", { credentials: "same-origin" });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(data.error || r.statusText);
      // One made with another key (the site's key changed) can't be reused.
      await (await reg.pushManager.getSubscription())?.unsubscribe();
      const sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: keyBytes(data.key),
      });
      await post("/api/push/subscribe", sub.toJSON());
      setState("on");
      setMsg("On. Try “Send a test”.");
    });

  const turnOff = () =>
    run(async () => {
      const sub = await current();
      if (sub) {
        await post("/api/push/unsubscribe", { endpoint: sub.endpoint }).catch(() => {});
        await sub.unsubscribe();
      }
      setState("off");
    });

  const test = () =>
    run(async () => {
      const r = await post<{ sent: number; failed: number }>("/api/push/test", {});
      setMsg(
        r.failed
          ? `Sent to ${r.sent} of your devices; ${r.failed} didn't take it.`
          : `Sent to ${r.sent === 1 ? "your device" : `your ${r.sent} devices`}. It should show in a few seconds.`
      );
    });

  return (
    <section>
      <h2>Notifications</h2>
      {state === "loading" && <p className="muted small">…</p>}
      {state === "unsupported" && (
        <p className="muted small">This browser can't show notifications from the site. Firefox, Chrome, Edge and Samsung Internet can.</p>
      )}
      {state === "denied" && (
        <p className="muted small">
          Notifications are blocked for this site in the browser. Allow them in the site's settings (the icon by the
          address), then reload.
        </p>
      )}
      {state === "off" && (
        <>
          <p className="muted small">Get each request to join as a notification on this phone or computer, the moment it's made.</p>
          <button className="primary" disabled={busy} onClick={() => void turnOn()}>
            Notify me on this device
          </button>
        </>
      )}
      {state === "on" && (
        <>
          <p className="muted small">This device is notified of each request to join.</p>
          <span className="actions">
            <button disabled={busy} onClick={() => void test()}>Send a test</button>
            <button disabled={busy} onClick={() => void turnOff()}>Turn off here</button>
          </span>
        </>
      )}
      {msg && <p className="muted small">{msg}</p>}
      {error && <p className="error">{error}</p>}
    </section>
  );
}
