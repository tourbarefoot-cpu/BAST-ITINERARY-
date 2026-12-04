(() => {
  const $ = (id) => document.getElementById(id);
  pdfjsLib.GlobalWorkerOptions.workerSrc = "/vendor/pdf.worker.min.js";

  // Each upload gets a private owner key, kept only in this browser.
  const mine = () => { try { return JSON.parse(localStorage.getItem("docs") || "[]"); } catch (_) { return []; } };
  const saveMine = (a) => { try { localStorage.setItem("docs", JSON.stringify(a)); } catch (_) {} };

  const status = (t, bad) => { $("status").textContent = t; $("status").className = bad ? "bad" : ""; };

  async function api(path, opts = {}, ownerKey = "") {
    const r = await fetch("/api/" + path, {
      ...opts,
      headers: { "x-owner-key": ownerKey, ...(opts.headers || {}) },
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || `Error ${r.status}`);
    return d;
  }

  function toJpeg(canvas) {
    return new Promise((res) => {
      let q = 0.82;
      const attempt = () =>
        canvas.toBlob((b) => (b.size > 3.5 * 1024 * 1024 && q > 0.4 ? ((q -= 0.15), attempt()) : res(b)), "image/jpeg", q);
      attempt();
    });
  }

  $("go").addEventListener("click", async () => {
    const f = $("file").files[0];
    if (!f) return status("Choose a PDF.", true);
    $("go").disabled = true;
    $("result").hidden = true;
    try {
      status("Reading PDF…");
      const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(await f.arrayBuffer()), isEvalSupported: false }).promise;
      const title = $("title").value.trim() || f.name.replace(/\.pdf$/i, "");
      const { id, ownerKey } = await api("create", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title, pages: pdf.numPages, expiresDays: Number($("exp").value) }),
      });
      saveMine([{ id, key: ownerKey }, ...mine()]);
      for (let i = 1; i <= pdf.numPages; i++) {
        status(`Processing page ${i} of ${pdf.numPages}…`);
        const page = await pdf.getPage(i);
        const base = page.getViewport({ scale: 1 });
        const vp = page.getViewport({ scale: 1500 / base.width });
        const c = document.createElement("canvas");
        c.width = Math.floor(vp.width);
        c.height = Math.floor(vp.height);
        const ctx = c.getContext("2d");
        ctx.fillStyle = "#fff";
        ctx.fillRect(0, 0, c.width, c.height);
        await page.render({ canvasContext: ctx, viewport: vp }).promise;
        const blob = await toJpeg(c);
        await api(`upload/${id}/${i}`, { method: "PUT", headers: { "content-type": "image/jpeg" }, body: blob }, ownerKey);
        c.width = c.height = 0;
      }
      await api(`finish/${id}`, { method: "POST" }, ownerKey);
      $("link").value = `${location.origin}/v/${id}`;
      $("result").hidden = false;
      status("Done. Share this link:");
      loadList();
    } catch (e) {
      status(e.message, true);
    } finally {
      $("go").disabled = false;
    }
  });

  $("copy").addEventListener("click", async () => {
    const v = $("link").value;
    try { await navigator.clipboard.writeText(v); status("Link copied."); }
    catch (_) { $("link").select(); status("Select and copy the link."); }
  });

  async function loadList() {
    const box = $("list");
    box.textContent = "";
    const keep = [];
    const docs = [];
    for (const m of mine()) {
      try { docs.push({ ...(await api(`info/${m.id}`, {}, m.key)), key: m.key }); keep.push(m); }
      catch (_) { /* deleted or expired on the server */ }
    }
    saveMine(keep);
    if (!docs.length) { box.textContent = "No documents yet."; return; }
    docs.sort((x, y) => y.created - x.created);
    for (const d of docs) {
      const el = document.createElement("div");
      el.className = "doc";
      const b = document.createElement("b");
      b.textContent = d.title;
      const s = document.createElement("small");
      const exp = d.expires ? (d.expires < Date.now() ? "expired" : "expires " + new Date(d.expires).toLocaleDateString()) : "no expiry";
      s.textContent = `${d.pages} pages · ${d.views} views · ${d.ready ? exp : "incomplete upload"}`;
      const row = document.createElement("div");
      row.className = "row";
      const log = document.createElement("div");
      log.className = "log";
      const mk = (label, cls, fn) => {
        const x = document.createElement("button");
        x.textContent = label;
        if (cls) x.className = cls;
        x.addEventListener("click", fn);
        row.appendChild(x);
      };
      mk("Copy link", "", async () => {
        const u = `${location.origin}/v/${d.id}`;
        try { await navigator.clipboard.writeText(u); status("Link copied."); } catch (_) { status(u); }
      });
      mk("Viewers", "", () => {
        log.textContent = d.log.length ? d.log.slice().reverse().map((x) => `${x.name} — ${new Date(x.t).toLocaleString()}`).join("\n") : "No views yet.";
        log.style.whiteSpace = "pre-line";
      });
      mk("Delete", "del", async () => {
        if (!confirm(`Delete "${d.title}"? The link stops working immediately.`)) return;
        await api(`doc/${d.id}`, { method: "DELETE" }, d.key);
        loadList();
      });
      el.append(b, s, row, log);
      box.appendChild(el);
    }
  }
  $("refresh").addEventListener("click", loadList);
  loadList();
})();
