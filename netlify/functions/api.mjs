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

const secret = () => process.env.ADMIN_PASSWORD || "";

function safeEq(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}

async function isAdmin(req) {
  if (!secret()) return false;
  const ok = safeEq(req.headers.get("x-admin-key") || "", secret());
  if (!ok) await new Promise((r) => setTimeout(r, 600)); // slow down guessing
  return ok;
}

const sign = (id, exp) =>
  createHmac("sha256", secret()).update(`${id}.${exp}`).digest("base64url");

function makeToken(id) {
  const exp = Date.now() + SESSION_MS;
  return `${exp}.${sign(id, exp)}`;
}

function checkToken(id, token) {
  const [exp, sig] = String(token || "").split(".");
  if (!exp || !sig || Number(exp) < Date.now()) return false;
  return safeEq(sig, sign(id, exp));
}

const clean = (s, n) => String(s ?? "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, n);

export default async (req) => {
  if (!secret()) return json({ error: "Server not configured: set ADMIN_PASSWORD in Netlify." }, 500);

  const store = getStore("docs");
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
      return json({ title: meta.title, pages: meta.pages, name, token: makeToken(id), ttl: SESSION_MS });
    }

    if (route === "img" && m === "GET") {
      if (!ID_RE.test(id || "") || !/^\d{1,3}$/.test(n || "")) return json({ error: "Not found" }, 404);
      if (!checkToken(id, req.headers.get("x-view-token"))) return json({ error: "Session expired" }, 401);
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

    // ---------- admin ----------
    if (!(await isAdmin(req))) return json({ error: "Wrong password" }, 401);

    if (route === "create" && m === "POST") {
      const body = await req.json().catch(() => ({}));
      const pages = Number(body.pages);
      if (!Number.isInteger(pages) || pages < 1 || pages > MAX_PAGES)
        return json({ error: `Pages must be 1-${MAX_PAGES}` }, 400);
      const days = Number(body.expiresDays) || 0;
      const newId = randomBytes(16).toString("base64url"); // 22 chars, unguessable
      await store.setJSON(`meta/${newId}`, {
        id: newId,
        title: clean(body.title, 120) || "Document",
        pages,
        created: Date.now(),
        expires: days > 0 ? Date.now() + days * 86400000 : null,
        ready: false,
      });
      return json({ id: newId });
    }

    if (route === "upload" && m === "PUT") {
      if (!ID_RE.test(id || "") || !/^\d{1,3}$/.test(n || "")) return json({ error: "Bad request" }, 400);
      const meta = await store.get(`meta/${id}`, { type: "json" });
      if (!meta || Number(n) < 1 || Number(n) > meta.pages) return json({ error: "Bad page" }, 400);
      const buf = await req.arrayBuffer();
      if (buf.byteLength === 0 || buf.byteLength > MAX_PAGE_BYTES) return json({ error: "Bad image size" }, 413);
      const b = new Uint8Array(buf);
      if (!(b[0] === 0xff && b[1] === 0xd8)) return json({ error: "Must be JPEG" }, 400);
      await store.set(`pages/${id}/${n}`, buf);
      return json({ ok: true });
    }

    if (route === "finish" && m === "POST") {
      if (!ID_RE.test(id || "")) return json({ error: "Bad request" }, 400);
      const meta = await store.get(`meta/${id}`, { type: "json" });
      if (!meta) return json({ error: "Not found" }, 404);
      for (let i = 1; i <= meta.pages; i++) {
        if (!(await store.getMetadata(`pages/${id}/${i}`))) return json({ error: `Page ${i} missing` }, 400);
      }
      meta.ready = true;
      await store.setJSON(`meta/${id}`, meta);
      return json({ ok: true });
    }

    if (route === "list" && m === "GET") {
      const { blobs } = await store.list({ prefix: "meta/" });
      const docs = [];
      for (const b of blobs) {
        const meta = await store.get(b.key, { type: "json" });
        if (!meta) continue;
        const log = (await store.get(`log/${meta.id}`, { type: "json" })) || [];
        docs.push({ ...meta, views: log.length });
      }
      docs.sort((a, b) => b.created - a.created);
      return json({ docs });
    }

    if (route === "log" && m === "GET") {
      if (!ID_RE.test(id || "")) return json({ error: "Bad request" }, 400);
      return json({ log: (await store.get(`log/${id}`, { type: "json" })) || [] });
    }

    if (route === "doc" && m === "DELETE") {
      if (!ID_RE.test(id || "")) return json({ error: "Bad request" }, 400);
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
