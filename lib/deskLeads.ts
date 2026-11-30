import { audit, DomainError, type Db } from './db';
import type { Profile } from './auth';
import { canUseDesk, type Desk } from './desks';

/**
 * A trade desk's needs: what the lead desk verified for this trade, followed through the desk's own
 * stages to booked or lost. One need is one trade for one bride.
 */

export type DeskNeed = {
  id: string; lead_id: string; bride_name: string; phone: string; city: string; event_date: string | null; verified_at: Date | null;
  status: string; desk_stage: string | null; owner_id: string | null; owner_name: string | null; next_action: string; next_action_at: Date | null;
  answers: Record<string, string>; budget_inr: number | null; brief: string; unlock_cap: number; unlocks: number; quotes: number;
  functions: { name: string; date: string | null; town: string | null; guests: number | null }[]; matching_at: Date | null; overdue: boolean;
  vendors: { id: string; name: string }[];
};

export const NEED_TABS = (desk: Desk) => ({
  open: 'All open',
  new: 'New',
  ...Object.fromEntries(desk.lead_stages.map((s) => [`s:${s.key}`, s.label])),
  matching: 'In matching',
  booked: 'Booked',
  lost: 'Lost',
}) as Record<string, string>;

function tabWhere(db: Db, tab: string) {
  if (tab === 'new') return db`and n.status in ('open', 'capped') and n.desk_stage is null and n.matching_at is null`;
  if (tab === 'matching') return db`and n.status in ('open', 'capped') and n.matching_at is not null`;
  if (tab === 'booked') return db`and n.status = 'closed_booked'`;
  if (tab === 'lost') return db`and n.status = 'closed_by_bride'`;
  if (tab.startsWith('s:')) return db`and n.status in ('open', 'capped') and n.desk_stage = ${tab.slice(2)}`;
  return db`and n.status in ('open', 'capped')`;
}

const NEED_SELECT = (db: Db, desk: Desk) => db`
  select n.id, n.lead_id, l.bride_name, l.phone, ci.name as city, to_char(l.event_date, 'YYYY-MM-DD') as event_date, l.verified_at,
    n.status, n.desk_stage, n.owner_profile_id as owner_id, o.full_name as owner_name, n.next_action, n.next_action_at, n.answers,
    n.budget_inr, coalesce(n.brief, '') as brief, n.unlock_cap, n.matching_at,
    (select count(*) from mkt.unlocks u where u.lead_need_id = n.id and not u.refunded)::int as unlocks,
    (select count(*) from mkt.threads t where t.lead_need_id = n.id and t.status in ('quoted', 'quote_accepted', 'booked'))::int as quotes,
    coalesce((select json_agg(json_build_object('name', e.name, 'date', to_char(e.event_date, 'YYYY-MM-DD'), 'town', ec.name, 'guests', e.guests) order by e.sort, e.event_date nulls last)
      from mkt.lead_events e left join mkt.cities ec on ec.id = e.city_id where e.lead_id = l.id), '[]'::json) as functions,
    coalesce((select json_agg(json_build_object('id', v.id, 'name', v.business_name)) from mkt.unlocks u join mkt.vendors v on v.id = u.vendor_id
      where u.lead_need_id = n.id and not u.refunded), '[]'::json) as vendors,
    (n.status in ('open', 'capped') and ((n.next_action_at is not null and n.next_action_at < now())
      or (n.desk_stage is null and n.matching_at is null and l.verified_at < now() - make_interval(hours => ${desk.sla_hours})))) as overdue
  from mkt.lead_needs n join mkt.leads l on l.id = n.lead_id join mkt.cities ci on ci.id = l.city_id
  left join mkt.profiles o on o.id = n.owner_profile_id`;

export async function deskNeeds(db: Db, desk: Desk, opts: { tab?: string; owner?: string | null; overdue?: boolean; q?: string } = {}) {
  const q = (opts.q ?? '').trim();
  const like = `%${q.replace(/[%_\\]/g, (m) => `\\${m}`)}%`;
  const digits = q.replace(/\D/g, '');
  return db<DeskNeed[]>`
    select * from (${NEED_SELECT(db, desk)}
      where n.category_id = ${desk.category_id} and l.status = 'verified' ${tabWhere(db, opts.tab ?? 'open')}
        ${opts.owner === 'none' ? db`and n.owner_profile_id is null` : opts.owner ? db`and n.owner_profile_id = ${opts.owner}` : db``}
        ${q ? db`and (l.bride_name ilike ${like} or ci.name ilike ${like} ${digits.length >= 4 ? db`or l.phone like ${`%${digits}%`}` : db``})` : db``}
    ) x
    ${opts.overdue ? db`where x.overdue` : db``}
    order by x.overdue desc, x.next_action_at asc nulls last, x.verified_at asc
    limit 300`;
}

export async function deskNeedCounts(db: Db, desk: Desk, owner?: string | null) {
  const tabs = Object.keys(NEED_TABS(desk));
  const out: Record<string, number> = {};
  for (const t of tabs) {
    const [{ n }] = await db<{ n: number }[]>`
      select count(*)::int as n from mkt.lead_needs n join mkt.leads l on l.id = n.lead_id
      where n.category_id = ${desk.category_id} and l.status = 'verified' ${tabWhere(db, t)}
        ${owner === 'none' ? db`and n.owner_profile_id is null` : owner ? db`and n.owner_profile_id = ${owner}` : db``}`;
    out[t] = n;
  }
  return out;
}

export async function deskNeed(db: Db, desk: Desk, needId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(needId)) return null;
  const [n] = await db<DeskNeed[]>`${NEED_SELECT(db, desk)} where n.id = ${needId} and n.category_id = ${desk.category_id}`;
  return n ?? null;
}

/** The desk a need belongs to, checked against who is asking. */
export async function requireNeedDesk(db: Db, p: Pick<Profile, 'id' | 'role'>, needId: string) {
  const [r] = await db<{ desk_id: number; category_id: number }[]>`
    select d.id as desk_id, d.category_id from mkt.lead_needs n join mkt.desks d on d.category_id = n.category_id where n.id = ${needId}`;
  if (!r) throw new DomainError('not_found', 'Need not found');
  if (!(await canUseDesk(db, p, r.desk_id))) throw new DomainError('not_your_desk', 'This need belongs to another desk');
  return r;
}

export async function updateNeed(
  db: Db,
  desk: Desk,
  needId: string,
  actor: string,
  input: { stage: string | null; owner: string | null; next_action: string; next_action_at: Date | null; answers?: Record<string, string> }
) {
  if (input.stage && !desk.lead_stages.some((s) => s.key === input.stage)) throw new DomainError('stage', 'Pick one of this desk’s stages');
  if (input.owner) {
    const [ok] = await db`
      select 1 from mkt.desks d where d.id = ${desk.id}
        and (d.head_profile_id = ${input.owner} or exists (select 1 from mkt.desk_members m where m.desk_id = d.id and m.profile_id = ${input.owner}))`;
    if (!ok) throw new DomainError('owner', 'Pick someone who works on this desk');
  }
  if (input.next_action_at && Number.isNaN(input.next_action_at.getTime())) throw new DomainError('date', 'Pick a valid date');
  const answers = input.answers
    ? Object.fromEntries(
        desk.lead_questions.map((q) => [q.key, String(input.answers?.[q.key] ?? '').trim().slice(0, 300)]).filter(([, v]) => v)
      )
    : null;
  await db`
    update mkt.lead_needs set desk_stage = ${input.stage}, owner_profile_id = ${input.owner}, next_action = ${input.next_action.trim().slice(0, 160)},
      next_action_at = ${input.next_action_at} ${answers ? db`, answers = ${db.json(answers)}` : db``}
    where id = ${needId} and category_id = ${desk.category_id}`;
  await audit(db, actor, 'need.desk_update', 'need', needId, { stage: input.stage });
}

/** Booked (with whom, if one of the vendors who opened it), lost, or handed to offline matching. */
export async function needOutcome(db: Db, desk: Desk, needId: string, actor: string, outcome: 'booked' | 'lost' | 'matching' | 'reopen', vendorId?: string | null) {
  const [n] = await db<{ status: string }[]>`select status from mkt.lead_needs where id = ${needId} and category_id = ${desk.category_id}`;
  if (!n) throw new DomainError('not_found', 'Need not found');
  if (outcome === 'booked') {
    if (vendorId) {
      const [ok] = await db`select 1 from mkt.vendors where id = ${vendorId} and category_id = ${desk.category_id}`;
      if (!ok) throw new DomainError('vendor', 'Pick a vendor from this trade');
    }
    await db`update mkt.lead_needs set status = 'closed_booked', booked_vendor_id = ${vendorId ?? null}, booked_outside = ${!vendorId}, next_action_at = null where id = ${needId}`;
  } else if (outcome === 'lost') {
    await db`update mkt.lead_needs set status = 'closed_by_bride', next_action_at = null where id = ${needId}`;
  } else if (outcome === 'matching') {
    if (!['open', 'capped'].includes(n.status)) throw new DomainError('closed', 'This need is closed');
    await db`update mkt.lead_needs set matching_at = coalesce(matching_at, now()), matching_reason = coalesce(matching_reason, 'Sent by the desk') where id = ${needId}`;
  } else {
    await db`update mkt.lead_needs set status = 'open', booked_vendor_id = null, booked_outside = false where id = ${needId} and status in ('closed_booked', 'closed_by_bride')`;
  }
  await audit(db, actor, `need.${outcome}`, 'need', needId, { vendorId: vendorId ?? null });
}
