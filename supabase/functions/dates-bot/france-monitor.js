import {channels, freshMs, groupPosts, readFeed, renderGroup} from "./france-feeds.js";
import {wasOpenCard} from "./date-card.js";

const booking = "https://visa.vfsglobal.com/rus/ru/fra/book-an-appointment";
const botName = "Europe_Unlocked_Dates_bot";

async function savePoll(db, results, checkedAt) {
  return await db.begin(async tx => {
    await tx`select pg_advisory_xact_lock(18645, 7)`;
    const sources = await tx`select * from dates_bot.sources`;
    const since = {}, posts = [];
    for (const [index, result] of results.entries()) {
      const channel = channels[index];
      const state = sources.find(s=>s.channel===channel);
      if (!state || (state.checked_at && +state.checked_at>=+checkedAt)) continue;
      since[channel] = +state.enabled_since;
      if (result.status==="rejected") {
        const error = String(result.reason?.message ?? "Feed unavailable").slice(0,180);
        await tx`update dates_bot.sources set checked_at=${checkedAt},error=${error} where channel=${channel}`;
        continue;
      }
      const {last,posts:observations} = result.value;
      if (Number(state.last_id)>last) continue; // An older Telegram cache must not reverse edits.
      posts.push(...observations);
      await tx`update dates_bot.sources set checked_at=${checkedAt},last_ok=${checkedAt},
        last_id=${last},error=null where channel=${channel}`;
    }
    if (!posts.length) return 0;
    const rows = await tx`select id,city,category,started_at,posts from dates_bot.cards
      where started_at > now()-interval '2 days' or observed_at > now()-interval '2 days'`;
    const groups = rows.map(r=>({id:r.id,city:r.city,category:r.category,started:+r.started_at,posts:r.posts}));
    const changed = groupPosts(groups,posts,since,+checkedAt);
    for (const g of changed) {
      const card = renderGroup(g,+checkedAt);
      await tx`insert into dates_bot.cards(id,city,category,started_at,observed_at,posts,body,is_open)
        values(${g.id},${g.city},${g.category},${new Date(g.started)},${new Date(card.at)},${tx.json(g.posts)},${card.body},${card.open})
        on conflict(id) do update set observed_at=excluded.observed_at,posts=excluded.posts,
          body=excluded.body,is_open=excluded.is_open where dates_bot.cards.posts<>excluded.posts`;
    }
    return changed.length;
  });
}

export function prepareDelivery(card, now) {
  const opening = !card.message_id || !wasOpenCard(card.delivered_body);
  const formatted = renderGroup(card,now,opening);
  // Never send a closed alert or revive one on a stale update.
  if (opening && !formatted.open) return null;
  return {id:card.id,message_id:card.message_id,body:formatted.body,is_open:formatted.open};
}

async function claimCard(db) {
  return await db.begin(async tx => {
    // sendMessage has no idempotency token. Never replay an unconfirmed send.
    await tx`update dates_bot.cards set state='unknown' where state='sending' and message_id is null and retry_at<=now()`;
    const cards = await tx`select id,city,category,posts,message_id,delivered_body from dates_bot.cards
      where state<>'unknown' and retry_at<=now() and body is distinct from delivered_body
        and (message_id is not null or (is_open and observed_at>=now()-(${freshMs} * interval '1 millisecond')))
      order by observed_at desc,id limit 12 for update skip locked`;
    for (const card of cards) {
      const delivery = prepareDelivery(card,Date.now());
      if (!delivery) {
        await tx`update dates_bot.cards set is_open=false,body=coalesce(delivered_body,body)
          where id=${card.id}`;
        continue;
      }
      if (card.message_id && delivery.body===card.delivered_body) {
        await tx`update dates_bot.cards set body=delivered_body,is_open=${delivery.is_open} where id=${card.id}`;
        continue;
      }
      await tx`update dates_bot.cards set body=${delivery.body},is_open=${delivery.is_open},
        state='sending',retry_at=now()+interval '90 seconds' where id=${card.id}`;
      return delivery;
    }
  });
}

async function deliverCards(db, tokenFor, telegram) {
  const [dest] = await db`select chat_id,topic_id,bot_username from dates_bot.destination where singleton and test_message_id is not null`;
  if (dest?.bot_username!==botName || String(dest.chat_id)!=="-1005899788768" || dest.topic_id!==6) throw new Error("Dates topic not configured");
  const token = tokenFor(botName);
  if (!token) throw new Error("Dates bot token missing");
  let delivered = 0;
  for (let i=0; i<12; i++) {
    const card = await claimCard(db);
    if (!card) break;
    const method = card.message_id ? "editMessageText" : "sendMessage";
    let messageId = card.message_id;
    try {
      const target = card.message_id ? {message_id:Number(card.message_id)} : {message_thread_id:dest.topic_id};
      const result = await telegram(token,method,{chat_id:String(dest.chat_id),...target,text:card.body,parse_mode:"HTML",
        link_preview_options:{is_disabled:true},reply_markup:{inline_keyboard:card.is_open ?
          [[{text:"Открыть запись в VFS Global",url:booking}]] : []}});
      if (String(result.chat?.id)!==String(dest.chat_id) || result.message_thread_id!==dest.topic_id ||
          !Number.isSafeInteger(result.message_id)) throw new Error("Unconfirmed Telegram receipt");
      messageId = result.message_id;
    } catch (err) {
      const msg = String(err?.message ?? "");
      if (!(card.message_id && msg.includes("message is not modified"))) {
        const explicit = msg.startsWith(method + ": ");
        const state = explicit || card.message_id ? "ready" : "unknown";
        const wait = Math.max(30,Number(msg.match(/retry after (\d+)/i)?.[1]) || 0);
        await db`update dates_bot.cards set state=${state},retry_at=now()+(${wait} * interval '1 second') where id=${card.id}`;
        console.error("France feed delivery",card.id,method,state);
        break;
      }
    }
    await db`update dates_bot.cards set state='ready',message_id=${messageId},delivered_body=${card.body},retry_at=now() where id=${card.id}`;
    delivered++;
  }
  return delivered;
}

export async function collectFranceFeeds(db, tokenFor, telegram) {
  const checkedAt = new Date();
  const sources = await db`select channel,last_id from dates_bot.sources`;
  const results = await Promise.allSettled(channels.map(channel=>
    readFeed(channel,Number(sources.find(s=>s.channel===channel)?.last_id ?? 0),+checkedAt)));
  const changed = await savePoll(db,results,checkedAt);
  const delivered = await deliverCards(db,tokenFor,telegram);
  return {sources:results.map((r,i)=>({channel:channels[i],ok:r.status==="fulfilled"})),changed,delivered};
}
