import {channels, freshMs, groupPosts, readFeed, renderGroup} from "./france-feeds.js";
import {wasOpenCard} from "./date-card.js";

const booking = "https://visa.vfsglobal.com/rus/ru/fra/book-an-appointment";
const botName = "Europe_Unlocked_Dates_test_bot";
const closureReplyWindowSeconds = 10 * 60;
const closureNotice = [
  "🇫🇷 <b>Запись на эти даты закрыта</b>",
  "Все места из этой карточки заняты.",
  "🔔 Как только появятся новые даты подачи на визу во Францию, мы сообщим!",
].join("\n\n");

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
  return {id:card.id,message_id:card.message_id,body:formatted.body,is_open:formatted.open,
    queueClosureReply: !opening && formatted.reportedClosed === true};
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
  if (dest?.bot_username!==botName || String(dest.chat_id)!==globalThis.Deno?.env.get("TEST_DATES_CHAT_ID") || String(dest.topic_id)!==globalThis.Deno?.env.get("TEST_DATES_TOPIC_ID")) throw new Error("Dates topic not configured");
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
    await db`update dates_bot.cards set state='ready',message_id=${messageId},delivered_body=${card.body},retry_at=now(),
      closure_reply_status=case when ${card.is_open} then null when ${card.queueClosureReply} then 'pending' else closure_reply_status end,
      closure_reply_after=case when ${card.is_open} then null when ${card.queueClosureReply} then now() else closure_reply_after end
      where id=${card.id}`;
    delivered++;
  }
  return {delivered,closureReplies:await deliverClosureReplies(db,token,telegram,dest)};
}

function closureDates(posts) {
  return [...new Set(Object.values(posts).flatMap(post=>post.seen))].sort().join(",");
}

export async function claimClosureReply(db) {
  return await db.begin(async tx => {
    // Serialize the duplicate check with the reservation across concurrent polls.
    await tx`select pg_advisory_xact_lock(18645, 8)`;
    await tx`update dates_bot.cards set closure_reply_status='unknown'
      where closure_reply_status='sending' and closure_reply_after<=now()`;
    const cards = await tx`select id,message_id,city,category,posts from dates_bot.cards
      where closure_reply_status='pending' and closure_reply_after<=now() and not is_open
        and state='ready' and body=delivered_body and message_id is not null
      order by closure_reply_after,id limit 12 for update skip locked`;
    for (const card of cards) {
      const recent = await tx`select posts from dates_bot.cards where id<>${card.id}
        and city=${card.city} and category=${card.category}
        and closure_reply_status in ('sending','sent','unknown')
        and closure_reply_after>now()-(${closureReplyWindowSeconds} * interval '1 second')`;
      const dates = closureDates(card.posts);
      if (recent.some(other=>closureDates(other.posts) === dates)) {
        await tx`update dates_bot.cards set closure_reply_status=null,closure_reply_after=null
          where id=${card.id}`;
        continue;
      }
      const lease = new Date(Date.now()+90_000);
      await tx`update dates_bot.cards set closure_reply_status='sending',closure_reply_after=${lease}
        where id=${card.id}`;
      return {id:card.id,message_id:card.message_id,lease};
    }
    return null;
  });
}

export async function sendClosureReply(telegram, token, dest, messageId) {
  const result = await telegram(token,"sendMessage",{
    chat_id:String(dest.chat_id),
    message_thread_id:dest.topic_id,
    reply_parameters:{message_id:Number(messageId),allow_sending_without_reply:false},
    text:closureNotice,
    parse_mode:"HTML",
  });
  if (String(result.chat?.id)!==String(dest.chat_id) || result.message_thread_id!==dest.topic_id ||
      !Number.isSafeInteger(result.message_id) || result.reply_to_message?.message_id!==Number(messageId)) {
    throw new Error("Unconfirmed closure reply");
  }
}

async function deliverClosureReplies(db, token, telegram, dest) {
  let sent = 0;
  for (let i=0; i<4; i++) {
    const card = await claimClosureReply(db);
    if (!card) break;
    let status = "sent";
    let retryAfter = 0;
    try {
      await sendClosureReply(telegram,token,dest,card.message_id);
      sent++;
    } catch (err) {
      const msg = String(err?.message ?? "");
      const rateLimit = msg.match(/^sendMessage: .*retry after (\d+)/i);
      if (rateLimit) {
        status = "pending";
        retryAfter = Number(rateLimit[1]);
      } else {
        // A timeout may occur after Telegram accepted the reply. Avoid duplicate messages.
        status = msg.startsWith("sendMessage: ") ? "failed" : "unknown";
      }
      console.error("France closure reply",card.id,status);
    }
    await db`update dates_bot.cards set closure_reply_status=${status},
      closure_reply_after=now()+(${retryAfter} * interval '1 second')
      where id=${card.id} and closure_reply_status='sending' and closure_reply_after=${card.lease}`;
    if (retryAfter) break;
  }
  return sent;
}

export async function collectFranceFeeds(db, tokenFor, telegram) {
  const checkedAt = new Date();
  const sources = await db`select channel,last_id from dates_bot.sources`;
  const results = await Promise.allSettled(channels.map(channel=>
    readFeed(channel,Number(sources.find(s=>s.channel===channel)?.last_id ?? 0),+checkedAt)));
  const changed = await savePoll(db,results,checkedAt);
  const delivery = await deliverCards(db,tokenFor,telegram);
  return {sources:results.map((r,i)=>({channel:channels[i],ok:r.status==="fulfilled"})),changed,...delivery};
}
