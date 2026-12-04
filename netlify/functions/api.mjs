import { getStore } from "@netlify/blobs";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const config = { path: "/api/*" };

const MAX_PAGE_BYTES = 4 * 1024 * 1024; // Netlify sync functions cap request bodies at ~6 MB
const MAX_PAGES = 200;
const SESSION_MS = 30 * 60 * 1000;
const ID_RE = /^[A-Za-z0-9_-]{22}$/;

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

let cachedSecret = null;
async function getSecret(store) {
  if (cachedSecret) return cachedSecret;
  let sec = await store.get("secret", { type: "text" });
  if (!sec) {
    sec = randomBytes(32).toString("base64url");
    await store.set("secret", sec);
  }
  return (cachedSecret = sec);
}
const hash = (k) => createHmac("sha256", "owner").update(String(k)).digest("base64url");

function safeEq(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}

const sign = (sec, id, exp) =>
  createHmac("sha256", sec).update(`${id}.${exp}`).digest("base64url");

function makeToken(sec, id) {
  const exp = Date.now() + SESSION_MS;
  return `${exp}.${sign(sec, id, exp)}`;
}

function checkToken(sec, id, token) {
  const [exp, sig] = String(token || "").split(".");
  if (!exp || !sig || Number(exp) < Date.now()) return false;
  return safeEq(sig, sign(sec, id, exp));
}

const clean = (s, n) => String(s ?? "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, n);

export default async (req) => {
  const store = getStore("docs");
  const sec = await getSecret(store);
  const url = new URL(req.url);
  const parts = url.pathname.replace(/^\/api\/?/, "").split("/").filter(Boolean);
  const [route, id, n] = parts;
  const m = req.method;

  try {
    // ---------- public ----------
    if (route === "open" && m === "POST") {
      if (!ID_RE.test(id || "")) return json({ error: "Not found" }, 404);
      const meta = await store.get(`meta/${id}`, { type: "json" });
      if (!meta || !meta.ready) return json({ error: "This link is not available." }, 404);
      if (meta.expires && meta.expires < Date.now()) return json({ error: "This link has expired." }, 410);
      const body = await req.json().catch(() => ({}));
      const name = clean(body.name, 60);
      if (name.length < 2) return json({ error: "Please enter your name or email." }, 400);
      const log = (await store.get(`log/${id}`, { type: "json" })) || [];
      log.push({ name, t: Date.now() });
      await store.setJSON(`log/${id}`, log.slice(-500));
      return json({ title: meta.title, pages: meta.pages, name, token: makeToken(sec, id), ttl: SESSION_MS });
    }

    if (route === "img" && m === "GET") {
      if (!ID_RE.test(id || "") || !/^\d{1,3}$/.test(n || "")) return json({ error: "Not found" }, 404);
      if (!checkToken(sec, id, req.headers.get("x-view-token"))) return json({ error: "Session expired" }, 401);
      const meta = await store.get(`meta/${id}`, { type: "json" });
      if (!meta || !meta.ready || (meta.expires && meta.expires < Date.now())) return json({ error: "Not found" }, 404);
      const buf = await store.get(`pages/${id}/${n}`, { type: "arrayBuffer" });
      if (!buf) return json({ error: "Not found" }, 404);
      return new Response(buf, {
        headers: {
          "content-type": "image/jpeg",
          "cache-control": "no-store, max-age=0",
          "x-robots-tag": "noindex",
          "content-disposition": "inline",
        },
      });
    }

    // ---------- owner (no password: each upload gets a private key kept in the uploader's browser) ----------
    if (route === "create" && m === "POST") {
      const body = await req.json().catch(() => ({}));
      const pages = Number(body.pages);
      if (!Number.isInteger(pages) || pages < 1 || pages > MAX_PAGES)
        return json({ error: `Pages must be 1-${MAX_PAGES}` }, 400);
      const days = Number(body.expiresDays) || 0;
      const newId = randomBytes(16).toString("base64url"); // 22 chars, unguessable
      const ownerKey = randomBytes(16).toString("base64url");
      await store.setJSON(`meta/${newId}`, {
        id: newId,
        title: clean(body.title, 120) || "Document",
        pages,
        created: Date.now(),
        expires: days > 0 ? Date.now() + days * 86400000 : null,
        ready: false,
        owner: hash(ownerKey),
      });
      return json({ id: newId, ownerKey });
    }

    // everything below needs the document id and its owner key
    if (!ID_RE.test(id || "")) return json({ error: "Not found" }, 404);
    const meta = await store.get(`meta/${id}`, { type: "json" });
    if (!meta || !safeEq(hash(req.headers.get("x-owner-key") || ""), meta.owner)) {
      await new Promise((r) => setTimeout(r, 400));
      return json({ error: "Not found" }, 404);
    }

    if (route === "upload" && m === "PUT") {
      if (!/^\d{1,3}$/.test(n || "") || Number(n) < 1 || Number(n) > meta.pages) return json({ error: "Bad page" }, 400);
      const buf = await req.arrayBuffer();
      if (buf.byteLength === 0 || buf.byteLength > MAX_PAGE_BYTES) return json({ error: "Bad image size" }, 413);
      const b = new Uint8Array(buf);
      if (!(b[0] === 0xff && b[1] === 0xd8)) return json({ error: "Must be JPEG" }, 400);
      await store.set(`pages/${id}/${n}`, buf);
      return json({ ok: true });
    }

    if (route === "finish" && m === "POST") {
      for (let i = 1; i <= meta.pages; i++) {
        if (!(await store.getMetadata(`pages/${id}/${i}`))) return json({ error: `Page ${i} missing` }, 400);
      }
      meta.ready = true;
      await store.setJSON(`meta/${id}`, meta);
      return json({ ok: true });
    }

    if (route === "info" && m === "GET") {
      const log = (await store.get(`log/${id}`, { type: "json" })) || [];
      const { owner, ...pub } = meta;
      return json({ ...pub, views: log.length, log: log.slice(-30) });
    }

    if (route === "doc" && m === "DELETE") {
      const { blobs } = await store.list({ prefix: `pages/${id}/` });
      for (const b of blobs) await store.delete(b.key);
      await store.delete(`meta/${id}`);
      await store.delete(`log/${id}`);
      return json({ ok: true });
    }

    return json({ error: "Not found" }, 404);
  } catch (e) {
    console.error(e);
    return json({ error: "Server error" }, 500);
  }
};
