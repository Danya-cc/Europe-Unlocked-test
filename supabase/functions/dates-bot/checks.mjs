import { instant, normalize, addedSlots, renderCards } from "./cards.mjs";
import { createHash, timingSafeEqual } from "node:crypto";

export async function handleChecks(req, db, serviceKey, preview) {
  const hash = value => createHash("sha256").update(value).digest();
  if (!serviceKey || !timingSafeEqual(hash(req.headers.get("Authorization") ?? ""), hash("Bearer " + serviceKey)))
    return new Response(null,{status:403});
  try {
    const {checkedAt, checks} = await req.json();
    const stamp = instant(checkedAt);
    if (!Array.isArray(checks) || !checks.length || checks.length > 240) throw new Error("Invalid check batch");
    const cards = await db.begin(async tx => {
      if (!preview) await tx`select pg_advisory_xact_lock(18645, 6)`;
      const routes = await tx`select r.country,r.city,r.status,c.flag,c.destination,t.name,t.location,t.zone
        from posting.dates_routes r join posting.dates_countries c on c.code=r.country join posting.dates_cities t on t.code=r.city`;
      const rows = [], streams = new Set();
      for (const check of checks) {
        const {country, city, category, operator, url} = check;
        const route = routes.find(r=>r.country === country && r.city === city);
        if (!route || (!preview && route.status !== "verified")) throw new Error("Route unavailable for this operation");
        if (![category,operator].every(s=>typeof s === "string" && s.trim() === s && s.length && s.length <= 80 && !/[\r\n]/.test(s))) throw new Error("Invalid booking labels");
        const link = new URL(url);
        if (link.protocol !== "https:" || link.username || link.password || url.length > 1024) throw new Error("Invalid booking link");
        const stream = JSON.stringify([country,city,operator,category,url]);
        if (streams.has(stream)) throw new Error("Duplicate city check");
        streams.add(stream);
        const slots = normalize(check.slots,route.zone);
        const [prior] = await tx`select checked_at,slots from posting.dates_checks where country=${country} and city=${city}
          and operator=${operator} and category=${category} and url=${url}`;
        if (prior && new Date(prior.checked_at) >= stamp) continue;
        rows.push({...route,operator,category,url,slots:addedSlots(slots,prior?.slots ?? [])});
        if (!preview) await tx`insert into posting.dates_checks(country,city,operator,category,url,checked_at,slots)
          values (${country},${city},${operator},${category},${url},${stamp},${tx.json(slots)})
          on conflict(country,city,operator,category,url) do update set checked_at=excluded.checked_at,slots=excluded.slots`;
      }
      const result = renderCards(rows,stamp);
      if (!preview) for (const card of result) await tx`insert into posting.dates_cards(checked_at,payload) values(${stamp},${tx.json(card)})`;
      return result;
    });
    return Response.json({cards});
  } catch (err) {
    if (err?.code) return Response.json({error:"Storage unavailable"},{status:503});
    return Response.json({error:"Invalid check data",detail:err instanceof Error ? err.message : undefined},{status:400});
  }
}
