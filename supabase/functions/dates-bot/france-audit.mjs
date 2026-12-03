// Only the short-stay Moscow routes approved for the pilot. A fee is not a route identifier.
export function franceCategory(label) {
  const name = String(label).replace(/^🌍\s*/, "").trim().replace(/\s+/g, " ");
  if (/^(?:short stay )?all kind of other short stay visas$/i.test(name)) return "standard";
  if (/^prime time(?:\s*\(\s*\d+(?:[.,]\d+)?\s*euros?\s*\))?\s+short stay all kind of other short stay visas$/i.test(name)) return "prime_time";
  return null;
}

export function radarPosts(html) {
  const posts = [];
  for (const block of html.split(/data-post="vfsradar\//).slice(1)) {
    const id = block.match(/^(\d+)"/)?.[1];
    const time = block.match(/<time\b[^>]*datetime="([^"]+)"/)?.[1];
    const body = block.match(/class="[^"]*tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/)?.[1];
    if (!id || !body || !Number.isFinite(Date.parse(time))) continue;
    const plain = body.replace(/<[^>]*>/g," ").replace(/&nbsp;/g," ").replace(/\s+/g," ");
    if (!/Новые места в Москве(?:\s|!|&)/u.test(plain)) continue;
    const category = franceCategory(plain.match(/Тип:\s*(.*?)\s*Даты:/)?.[1]);
    if (!category) continue;
    const dates = [...new Set([...plain.matchAll(/\b(\d\d)\/(\d\d)\/(\d{4})\b/g)].map(m=>m[3]+"-"+m[2]+"-"+m[1]))].sort();
    if (dates.length) posts.push({id,time,category,dates});
  }
  return posts;
}

export function matchingPost(sample, posts) {
  return posts.find(post => post.category === sample.category &&
    Math.abs(Date.parse(post.time) - Number(new Date(sample.observed_at))) <= 10 * 60_000 &&
    Math.abs(Date.parse(post.time) - Number(new Date(sample.checked_at))) <= 10 * 60_000 &&
    post.dates.join(",") === sample.dates.join(","));
}

export async function compareFrance(db, drafts, checkedAt) {
  const matched = await db`select 1 from posting.france_radar_samples where radar_post is not null limit 1`;
  if (matched.length) return;
  for (const d of drafts) {
    const category = franceCategory(d.category);
    if (!category || d.city !== "Москва") continue;
    const dates = [...new Set(d.slots.map(s=>s.date))].sort();
    await db`insert into posting.france_radar_samples(event_id, category, dates, observed_at, checked_at)
      values(${d.id},${category},${db.json(dates)},${d.observedAt},${checkedAt})
      on conflict do nothing`;
  }
  const pending = await db`select * from posting.france_radar_samples
    where checked_at >= now()-interval '30 minutes' and radar_post is null order by checked_at`;
  if (!pending.length) return;
  const response = await fetch("https://t.me/s/vfsradar?q=" + encodeURIComponent("Москве"),{signal:AbortSignal.timeout(8000)});
  if (!response.ok) throw new Error("VFS Radar HTTP " + response.status);
  const posts = radarPosts(await response.text());
  for (const sample of pending) {
    const post = matchingPost(sample,posts);
    if (!post) continue;
    await db`update posting.france_radar_samples set radar_post=${post.id},radar_time=${post.time}
      where event_id=${sample.event_id} and dates=${db.json(sample.dates)} and radar_post is null`;
    return;
  }
}
