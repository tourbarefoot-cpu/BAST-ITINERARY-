(() => {
  const $ = (id) => document.getElementById(id);
  const docId = location.pathname.split("/").filter(Boolean).pop() || "";
  let session = null; // {title,pages,name,token}
  let zoom = 1;
  let token = 0;

  // ---------- deterrents (cannot stop a camera or OS screenshot; watermark covers that) ----------
  ["contextmenu", "dragstart", "selectstart", "copy", "cut"].forEach((e) =>
    document.addEventListener(e, (ev) => { if (ev.target.tagName !== "INPUT") ev.preventDefault(); })
  );
  document.addEventListener("keydown", (e) => {
    const k = (e.key || "").toLowerCase();
    const mod = e.metaKey || e.ctrlKey;
    if ((mod && ["s", "p", "c", "u", "a"].includes(k)) || (e.metaKey && e.shiftKey && ["3", "4", "5"].includes(k))) {
      e.preventDefault(); e.stopPropagation();
    }
    if (k === "printscreen") {
      e.preventDefault();
      try { navigator.clipboard.writeText(" "); } catch (_) {}
      pause();
    }
  });
  const pause = () => { if (session) { $("viewer").classList.add("blur"); $("cover").hidden = false; } };
  const resume = () => { $("viewer").classList.remove("blur"); $("cover").hidden = true; };
  document.addEventListener("visibilitychange", () => (document.hidden ? pause() : resume()));
  window.addEventListener("blur", pause);
  window.addEventListener("focus", resume);
  window.addEventListener("beforeprint", pause);

  // ---------- gate ----------
  $("gateForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    $("err").textContent = "";
    try {
      const r = await fetch(`/api/open/${encodeURIComponent(docId)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: $("who").value }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "Could not open");
      session = d;
      $("gate").hidden = true;
      $("bar").hidden = false;
      $("ttl").textContent = d.title;
      document.title = d.title;
      // session lasts 30 min; ask again after that
      setTimeout(() => location.reload(), d.ttl - 5000);
      render();
    } catch (err) {
      $("err").textContent = err.message;
    }
  });

  // ---------- render (canvas only: no <img>, no file URL to save) ----------
  function stamp(ctx, w, h, text) {
    const size = Math.max(14, Math.round(w / 38));
    ctx.save();
    ctx.font = `${size}px -apple-system, system-ui, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.translate(w / 2, h / 2);
    ctx.rotate(-Math.PI / 6);
    const tw = ctx.measureText(text).width + size * 3;
    const th = size * 4.5;
    const span = Math.hypot(w, h);
    for (const [color, off] of [["rgba(0,0,0,0.16)", 0], ["rgba(255,255,255,0.22)", 1]]) {
      ctx.fillStyle = color;
      for (let y = -span; y < span; y += th)
        for (let x = -span; x < span; x += tw) ctx.fillText(text, x + off, y + off);
    }
    ctx.restore();
  }

  async function render() {
    const my = ++token;
    const view = $("viewer");
    view.textContent = "";
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cssW = Math.min(window.innerWidth - 16, 900) * zoom;
    const when = new Date().toLocaleString();
    const text = `${session.name} · ${when}`;
    for (let i = 1; i <= session.pages; i++) {
      if (my !== token) return;
      const r = await fetch(`/api/img/${encodeURIComponent(docId)}/${i}`, {
        headers: { "x-view-token": session.token },
        cache: "no-store",
      });
      if (!r.ok) { view.textContent = r.status === 401 ? "Session expired. Reload." : "Failed to load page."; return; }
      const bmp = await createImageBitmap(await r.blob());
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(cssW * dpr);
      canvas.height = Math.round((cssW * dpr * bmp.height) / bmp.width);
      canvas.style.width = Math.round(cssW) + "px";
      const ctx = canvas.getContext("2d");
      ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
      bmp.close && bmp.close();
      stamp(ctx, canvas.width, canvas.height, text);
      view.appendChild(canvas);
    }
  }

  $("zi").addEventListener("click", () => { zoom = Math.min(3, zoom * 1.2); render(); });
  $("zo").addEventListener("click", () => { zoom = Math.max(0.5, zoom / 1.2); render(); });
  let rt;
  window.addEventListener("resize", () => { clearTimeout(rt); rt = setTimeout(() => session && render(), 300); });
})();
