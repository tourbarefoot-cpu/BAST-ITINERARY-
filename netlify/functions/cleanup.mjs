import { getStore } from "@netlify/blobs";

// Runs once a day: removes expired documents and abandoned (never finished) uploads.
export const config = { schedule: "@daily" };

export default async () => {
  const store = getStore("docs");
  const now = Date.now();
  const { blobs } = await store.list({ prefix: "meta/" });
  let removed = 0;
  for (const b of blobs) {
    const meta = await store.get(b.key, { type: "json" });
    if (!meta) continue;
    const expired = meta.expires && meta.expires < now;
    const abandoned = !meta.ready && now - meta.created > 24 * 3600 * 1000;
    if (!expired && !abandoned) continue;
    const pages = await store.list({ prefix: `pages/${meta.id}/` });
    for (const p of pages.blobs) await store.delete(p.key);
    await store.delete(`log/${meta.id}`);
    await store.delete(b.key);
    removed++;
  }
  console.log(`cleanup: removed ${removed} document(s)`);
};
