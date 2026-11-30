import { audit, DomainError, type Db, type Sql } from './db';
import { balances, brideCanAccessLead } from './leads';
import { queueEmail } from './email';
import { queueWhatsApp } from './whatsapp';

/**
 * Offline matching: for some brides the team finds the vendors. They call candidates, note who is free
 * and what they quote, and send her a shortlist. When she says yes to a vendor, that vendor gets her
 * details: Assured vendors pay commission on the booking; others pay the trade's usual lead credits.
 *
 * Who qualifies: brides with a relationship manager, needs no vendor opened within two days, towns with
 * fewer than three paying vendors in that trade, and any need a desk sends here by hand.
 */

export const MATCH_TABS = { waiting: 'To match', sent: 'Shortlist sent', answered: 'She answered', all: 'All' } as const;
export type MatchTab = keyof typeof MATCH_TABS;

const REASON_SQL = (db: Db) => db`
  case
    when n.matching_reason is not null then n.matching_reason
    when exists (select 1 from mkt.rm_engagements e where e.wedding_id = l.wedding_id and e.status = 'active') then 'Relationship manager'
    when l.verified_at < now() - interval '2 days' and not exists (select 1 from mkt.unlocks u where u.lead_need_id = n.id and not u.refunded) then 'Nobody opened it in two days'
    when (select count(*) from mkt.vendors v where v.category_id = n.category_id and v.status = 'live' and (v.city_id = l.city_id or l.city_id = any(v.service_city_ids))
          and exists (select 1 from mkt.vendor_subscriptions s where s.vendor_id = v.id and s.status = 'active' and (s.ends_at is null or s.ends_at > now()))) < 3
      then 'Few paying vendors in this town'
  end`;

export type MatchNeed = {
  id: string; lead_id: string; bride_name: string; category: string; category_id: number; city: string; event_date: string | null;
  budget_inr: number | null; reason: string; owner_name: string | null; candidates: number; available: number; shortlisted: number;
  sent_at: Date | null; yes: number; answered: number; brief: string; answers: Record<string, string>; matching_at: Date | null;
};

const NEED_SQL = (db: Db) => db`
  select n.id, n.lead_id, l.bride_name, c.name as category, n.category_id, ci.name as city, to_char(l.event_date, 'YYYY-MM-DD') as event_date,
    n.budget_inr, ${REASON_SQL(db)} as reason, o.full_name as owner_name, coalesce(n.brief, '') as brief, n.answers, n.matching_at,
    (select count(*) from mkt.match_candidates m where m.lead_need_id = n.id)::int as candidates,
    (select count(*) from mkt.match_candidates m where m.lead_need_id = n.id and m.call_result = 'available')::int as available,
    (select count(*) from mkt.match_candidates m where m.lead_need_id = n.id and m.shortlisted)::int as shortlisted,
    (select max(m.sent_at) from mkt.match_candidates m where m.lead_need_id = n.id) as sent_at,
    (select count(*) from mkt.match_candidates m where m.lead_need_id = n.id and m.bride_answer = 'yes')::int as yes,
    (select count(*) from mkt.match_candidates m where m.lead_need_id = n.id and m.bride_answer is not null)::int as answered
  from mkt.lead_needs n join mkt.leads l on l.id = n.lead_id join mkt.categories c on c.id = n.category_id join mkt.cities ci on ci.id = l.city_id
  left join mkt.profiles o on o.id = n.owner_profile_id`;

export async function matchNeeds(db: Db, tab: MatchTab = 'waiting') {
  const rows = await db<MatchNeed[]>`
    select * from (${NEED_SQL(db)} where l.status = 'verified' and n.status in ('open', 'capped')) x
    where x.reason is not null
    order by x.matching_at desc nulls last, x.event_date asc nulls last
    limit 300`;
  return rows.filter((r) =>
    tab === 'all' ? true : tab === 'waiting' ? !r.sent_at : tab === 'sent' ? Boolean(r.sent_at) && r.answered < r.shortlisted : r.answered > 0
  );
}

export async function matchNeed(db: Db, needId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(needId)) return null;
  const [n] = await db<MatchNeed[]>`${NEED_SQL(db)} where n.id = ${needId}`;
  return n ?? null;
}

/** Hands a need to matching by hand (from a desk or the lead desk). */
export async function startMatching(db: Db, needId: string, actor: string, reason = 'Sent by the team') {
  const r = await db`update mkt.lead_needs set matching_at = coalesce(matching_at, now()), matching_reason = coalesce(matching_reason, ${reason})
    where id = ${needId} and status in ('open', 'capped') returning id`;
  if (!r.length) throw new DomainError('closed', 'This need is closed');
  await audit(db, actor, 'need.matching', 'need', needId, { reason });
}

export type Candidate = {
  id: number; vendor_id: string | null; name: string; slug: string | null; town: string | null; phone: string | null; starting_price_inr: number | null;
  rating: number | null; earn: string; call_result: string; quote_inr: number | null; note: string; shortlisted: boolean; sent_at: Date | null;
  bride_answer: string | null; free: boolean | null;
};

const EARN = (db: Db) => db`
  case when v.id is null then 'Not on Olready'
    when ct.vendor_id is not null then 'Commission ' || trim(to_char(ct.commission_pct, 'FM990.##')) || '%'
    else c.unlock_credit_cost || ' lead credit' || case when c.unlock_credit_cost = 1 then '' else 's' end end`;

export async function candidates(db: Db, needId: string) {
  return db<Candidate[]>`
    select m.id, m.vendor_id, coalesce(v.business_name, m.outside_name) as name, v.slug, ci.name as town, coalesce(v.phone, m.outside_phone) as phone,
      v.starting_price_inr, (select round(avg((r.rating_artist + r.rating_service) / 2.0), 1)::float from mkt.reviews r where r.vendor_id = v.id and r.status = 'published') as rating,
      ${EARN(db)} as earn, m.call_result, m.quote_inr, m.note, m.shortlisted, m.sent_at, m.bride_answer,
      case when v.id is not null and l.event_date is not null then not mkt.vendor_busy(v.id, l.event_date) end as free
    from mkt.match_candidates m join mkt.lead_needs n on n.id = m.lead_need_id join mkt.leads l on l.id = n.lead_id
    join mkt.categories c on c.id = n.category_id
    left join mkt.vendors v on v.id = m.vendor_id left join mkt.cities ci on ci.id = v.city_id
    left join mkt.vendor_contracts ct on ct.vendor_id = v.id
    where m.lead_need_id = ${needId}
    order by m.shortlisted desc, (m.call_result = 'available') desc, m.id`;
}

export type Suggestion = { id: string; name: string; town: string; starting_price_inr: number | null; rating: number | null; earn: string; free: boolean | null; paying: boolean };

/** Live vendors of the trade who serve her towns and are not candidates yet. Free on her date and Assured first. */
export async function suggestVendors(db: Db, needId: string, opts: { freeOnly?: boolean; assuredOnly?: boolean } = {}) {
  return db<Suggestion[]>`
    with need as (select n.id, n.category_id, l.event_date, mkt.need_city_ids(n.id) as towns from mkt.lead_needs n join mkt.leads l on l.id = n.lead_id where n.id = ${needId})
    select * from (
      select v.id, v.business_name as name, ci.name as town, v.starting_price_inr,
        (select round(avg((r.rating_artist + r.rating_service) / 2.0), 1)::float from mkt.reviews r where r.vendor_id = v.id and r.status = 'published') as rating,
        ${EARN(db)} as earn,
        case when need.event_date is not null then not mkt.vendor_busy(v.id, need.event_date) end as free,
        exists (select 1 from mkt.vendor_subscriptions s where s.vendor_id = v.id and s.status = 'active' and (s.ends_at is null or s.ends_at > now())) as paying,
        ct.vendor_id is not null as assured
      from need join mkt.vendors v on v.category_id = need.category_id and v.status = 'live'
        and (v.city_id = any(need.towns) or v.service_city_ids && need.towns)
      join mkt.categories c on c.id = v.category_id join mkt.cities ci on ci.id = v.city_id
      left join mkt.vendor_contracts ct on ct.vendor_id = v.id
      where not exists (select 1 from mkt.match_candidates m where m.lead_need_id = need.id and m.vendor_id = v.id)
    ) s
    where true ${opts.freeOnly ? db`and s.free is not false` : db``} ${opts.assuredOnly ? db`and s.assured` : db``}
    order by s.free desc nulls last, s.assured desc, s.paying desc, s.rating desc nulls last, s.name
    limit 30`;
}

export async function addCandidate(db: Db, needId: string, actor: string, input: { vendor_id?: string | null; outside_name?: string; outside_phone?: string }) {
  const [n] = await db<{ category_id: number; status: string }[]>`select category_id, status from mkt.lead_needs where id = ${needId}`;
  if (!n || !['open', 'capped'].includes(n.status)) throw new DomainError('closed', 'This need is closed');
  const [{ c }] = await db<{ c: number }[]>`select count(*)::int as c from mkt.match_candidates where lead_need_id = ${needId}`;
  if (c >= 25) throw new DomainError('too_many', 'Up to 25 candidates per need');
  if (input.vendor_id) {
    const [v] = await db`select 1 from mkt.vendors where id = ${input.vendor_id} and category_id = ${n.category_id}`;
    if (!v) throw new DomainError('vendor', 'Pick a vendor from this trade');
    await db`insert into mkt.match_candidates (lead_need_id, vendor_id, created_by) values (${needId}, ${input.vendor_id}, ${actor}) on conflict do nothing`;
  } else {
    const name = (input.outside_name ?? '').trim().replace(/\s+/g, ' ');
    if (name.length < 2) throw new DomainError('name', 'Enter the vendor’s name');
    const phone = (input.outside_phone ?? '').replace(/[^\d+]/g, '');
    await db`insert into mkt.match_candidates (lead_need_id, outside_name, outside_phone, created_by) values (${needId}, ${name.slice(0, 80)}, ${phone || null}, ${actor})`;
  }
  await db`update mkt.lead_needs set matching_at = coalesce(matching_at, now()) where id = ${needId}`;
}

export const CALL_RESULTS = { todo: 'Not called', available: 'Available', not_available: 'Not available', call_back: 'Call back' } as const;

export async function updateCandidate(
  db: Db,
  id: number,
  input: { call_result: string; quote_inr: number | null; note: string; shortlisted: boolean }
) {
  if (!(input.call_result in CALL_RESULTS)) throw new DomainError('result', 'Pick a call result');
  if (input.quote_inr != null && (!Number.isInteger(input.quote_inr) || input.quote_inr <= 0)) throw new DomainError('quote', 'Enter the quote in rupees');
  if (input.shortlisted && input.call_result !== 'available') throw new DomainError('not_available', 'Shortlist only vendors who said they are free');
  const r = await db`
    update mkt.match_candidates set call_result = ${input.call_result}, quote_inr = ${input.quote_inr}, note = ${input.note.trim().slice(0, 300)},
      shortlisted = ${input.shortlisted}
    where id = ${id} and sent_at is null returning id`;
  if (!r.length) throw new DomainError('sent', 'Already sent to her; it cannot be changed now');
}

/** Sends her every shortlisted vendor not sent yet: in her account, by email and on WhatsApp if she opted in. */
export async function sendShortlist(db: Db, needId: string, actor: string) {
  const rows = await db<{ id: number }[]>`
    update mkt.match_candidates set sent_at = now() where lead_need_id = ${needId} and shortlisted and sent_at is null returning id`;
  if (!rows.length) throw new DomainError('empty', 'Shortlist at least one available vendor first');
  const [l] = await db<{ bride_name: string; email: string | null; phone: string; whatsapp_opt_in: boolean; category: string; total: number }[]>`
    select l.bride_name, coalesce(p.email, l.email) as email, l.phone, l.whatsapp_opt_in, c.plural_name as category,
      (select count(*) from mkt.match_candidates m where m.lead_need_id = n.id and m.sent_at is not null)::int as total
    from mkt.lead_needs n join mkt.leads l on l.id = n.lead_id join mkt.categories c on c.id = n.category_id
    left join mkt.profiles p on p.id = l.bride_profile_id where n.id = ${needId}`;
  const first = l.bride_name.split(' ')[0];
  if (l.email) await queueEmail(db, l.email, 'match_shortlist', { name: first, category: l.category.toLowerCase(), count: l.total }, `match:${needId}:${l.total}`);
  if (l.whatsapp_opt_in) {
    await queueWhatsApp(db, l.phone, 'match_shortlist', [first, l.category.toLowerCase(), String(l.total), `${process.env.NEXT_PUBLIC_SITE_URL ?? ''}/me`], `match:${needId}:${l.total}`).catch(() => null);
  }
  await audit(db, actor, 'match.send', 'need', needId, { sent: rows.length });
  return rows.length;
}

export type Suggested = {
  id: number; need_id: string; category: string; vendor_name: string; slug: string | null; quote_inr: number | null; note: string;
  bride_answer: string | null; sent_at: Date; on_olready: boolean;
};

/** What the bride sees in her account: vendors the team suggested, with their quotes. */
export async function suggestedForBride(db: Db, profileId: string) {
  return db<Suggested[]>`
    select m.id, n.id as need_id, c.name as category, coalesce(v.business_name, m.outside_name) as vendor_name, v.slug, m.quote_inr, m.note,
      m.bride_answer, m.sent_at, v.id is not null as on_olready
    from mkt.match_candidates m join mkt.lead_needs n on n.id = m.lead_need_id join mkt.leads l on l.id = n.lead_id
    join mkt.categories c on c.id = n.category_id left join mkt.vendors v on v.id = m.vendor_id
    where m.sent_at is not null and (l.bride_profile_id = ${profileId}
      or exists (select 1 from mkt.wedding_members wm where wm.wedding_id = l.wedding_id and wm.profile_id = ${profileId}))
    order by m.sent_at desc, m.id`;
}

/**
 * Her answer. A yes on a vendor who is on Olready gives that vendor her details, the same way opening a
 * lead does. Assured vendors are not charged credits (they pay commission on the booking); others pay
 * the trade's lead cost, and if they have no credits left the debt is recorded for Payments.
 */
export async function brideAnswer(sql: Sql, candidateId: number, profileId: string, answer: 'yes' | 'no') {
  return sql.begin(async (tx) => {
    const [m] = await tx<{ id: number; lead_need_id: string; lead_id: string; vendor_id: string | null; bride_answer: string | null; sent_at: Date | null }[]>`
      select m.id, m.lead_need_id, n.lead_id, m.vendor_id, m.bride_answer, m.sent_at
      from mkt.match_candidates m join mkt.lead_needs n on n.id = m.lead_need_id where m.id = ${candidateId} for update of m`;
    if (!m || !m.sent_at) throw new DomainError('not_found', 'Suggestion not found');
    if (!(await brideCanAccessLead(tx, m.lead_id, profileId))) throw new DomainError('not_found', 'Suggestion not found');
    if (m.bride_answer) return { already: true, charged: null as string | null };
    await tx`update mkt.match_candidates set bride_answer = ${answer}, answered_at = now() where id = ${candidateId}`;
    let charged: string | null = null;
    if (answer === 'yes' && m.vendor_id) charged = await matchUnlock(tx, m.lead_need_id, m.vendor_id, profileId);
    await audit(tx, profileId, `match.${answer}`, 'match_candidate', String(candidateId), { charged });
    return { already: false, charged };
  });
}

async function matchUnlock(tx: Db, needId: string, vendorId: string, actor: string) {
  const [already] = await tx`select 1 from mkt.unlocks where lead_need_id = ${needId} and vendor_id = ${vendorId} and not refunded`;
  if (already) return 'already';
  const [info] = await tx<{ cost: number; assured: boolean; business: string; email: string | null; phone: string | null; whatsapp_alerts: boolean; bride: string; category: string; round: number }[]>`
    select c.unlock_credit_cost as cost, exists (select 1 from mkt.vendor_contracts ct where ct.vendor_id = v.id) as assured,
      v.business_name as business, coalesce(p.email, v.email) as email, v.phone, coalesce(v.whatsapp_alerts, false) as whatsapp_alerts,
      l.bride_name as bride, c.name as category, n.reopen_rounds as round
    from mkt.vendors v join mkt.lead_needs n on n.id = ${needId} join mkt.leads l on l.id = n.lead_id join mkt.categories c on c.id = n.category_id
    left join mkt.profiles p on p.id = v.owner_profile_id where v.id = ${vendorId}`;
  let kind: 'plan' | 'topup' = 'plan';
  let spent = 0;
  let owed = false;
  let note = 'You are on a commission contract, so no credits were used.';
  if (!info.assured) {
    await tx`select pg_advisory_xact_lock(hashtext(${'credits:' + vendorId}))`;
    const bal = await balances(tx, vendorId);
    if (bal.planUsable && bal.plan >= info.cost) kind = 'plan';
    else if (bal.topup >= info.cost) kind = 'topup';
    else owed = true;
    spent = owed ? 0 : info.cost;
    note = owed
      ? `This match costs ${info.cost} credit${info.cost === 1 ? '' : 's'} and your balance was empty; our team will be in touch to settle it.`
      : `${info.cost} credit${info.cost === 1 ? '' : 's'} used, as for any lead you open.`;
  }
  const [u] = await tx<{ id: string }[]>`
    insert into mkt.unlocks (lead_need_id, vendor_id, credits_spent, credit_kind, round, via, credit_owed)
    values (${needId}, ${vendorId}, ${spent}, ${kind}, ${info.round}, 'match', ${owed}) returning id`;
  if (spent) await tx`insert into mkt.credit_ledger (vendor_id, credit_kind, delta, reason, ref_id, created_by) values (${vendorId}, ${kind}, ${-spent}, 'unlock', ${u.id}, ${actor})`;
  await tx`insert into mkt.threads (lead_need_id, vendor_id) values (${needId}, ${vendorId}) on conflict do nothing`;
  const first = info.bride.split(' ')[0];
  if (info.email) await queueEmail(tx, info.email, 'vendor_matched', { business: info.business, bride: first, category: info.category.toLowerCase(), charge: note }, `matched:${u.id}`);
  if (info.whatsapp_alerts) {
    await queueWhatsApp(tx, info.phone, 'vendor_matched', [info.business, first, info.category.toLowerCase(), `${process.env.NEXT_PUBLIC_SITE_URL ?? ''}/vendor/threads`], `matched:${u.id}`).catch(() => null);
  }
  return info.assured ? 'commission' : owed ? 'owed' : `${spent} credits`;
}

/** Matches where the vendor had no credits: for Payments to settle. */
export async function creditsOwed(db: Db) {
  return db<{ id: string; vendor_id: string; vendor: string; bride: string; category: string; cost: number; created_at: Date }[]>`
    select u.id, u.vendor_id, v.business_name as vendor, l.bride_name as bride, c.name as category, c.unlock_credit_cost as cost, u.created_at
    from mkt.unlocks u join mkt.vendors v on v.id = u.vendor_id join mkt.lead_needs n on n.id = u.lead_need_id
    join mkt.leads l on l.id = n.lead_id join mkt.categories c on c.id = n.category_id
    where u.credit_owed and not u.refunded order by u.created_at`;
}

export async function settleOwed(db: Db, unlockId: string, actor: string) {
  const r = await db`update mkt.unlocks set credit_owed = false where id = ${unlockId} and credit_owed returning id`;
  if (!r.length) throw new DomainError('not_found', 'Nothing owed on that match');
  await audit(db, actor, 'match.owed_settled', 'unlock', unlockId, {});
}
