import { audit, DomainError, type Db, type Sql } from './db';
import type { Profile, Role } from './auth';
import { BOOK } from './opsBooks';
import { createVendor } from './vendors';

/**
 * Ops as departments. One sales desk per trade owns that trade's vendors (prospect to renewal) and
 * that trade's needs once the lead desk has verified a bride. Desk settings live in the database and
 * are edited in Admin; nothing about a trade is hard-coded here.
 */

export type Question = { key: string; label: string };
export type Stage = { key: string; label: string };
export type CommissionStage = { key: string; label: string; share_pct: number; within_days: number };
export type Targets = { signups?: number; live?: number; plans_inr?: number; calls?: number; renewals?: number };

export type Desk = {
  id: number; category_id: number; slug: string; name: string; plural_name: string; unlock_cap: number;
  head_profile_id: string | null; head_name: string | null;
  lead_questions: Question[]; lead_stages: Stage[]; live_checks: string[]; sla_hours: number; targets: Targets;
  commission_pct: number; commission_stages: CommissionStage[];
};

const DESK_COLS = (db: Db) => db`
  d.id, d.category_id, c.slug, c.name, c.plural_name, c.unlock_cap, d.head_profile_id, h.full_name as head_name,
  d.lead_questions, d.lead_stages, d.live_checks, d.sla_hours, d.targets, d.commission_pct::float as commission_pct, d.commission_stages`;

export async function listDesks(db: Db) {
  return db<Desk[]>`
    select ${DESK_COLS(db)} from mkt.desks d join mkt.categories c on c.id = d.category_id
    left join mkt.profiles h on h.id = d.head_profile_id where c.active order by c.sort, c.name`;
}

export async function deskBySlug(db: Db, slug: string) {
  const [d] = await db<Desk[]>`
    select ${DESK_COLS(db)} from mkt.desks d join mkt.categories c on c.id = d.category_id
    left join mkt.profiles h on h.id = d.head_profile_id where c.slug = ${slug}`;
  return d ?? null;
}

export async function deskForCategory(db: Db, categoryId: number) {
  const [d] = await db<Desk[]>`
    select ${DESK_COLS(db)} from mkt.desks d join mkt.categories c on c.id = d.category_id
    left join mkt.profiles h on h.id = d.head_profile_id where d.category_id = ${categoryId}`;
  return d ?? null;
}

// ---------------------------------------------------------------- who sees what

/** Staff who see every desk. Sales people see only the desks they work in. */
export const ALL_DESKS: Role[] = ['admin', 'ops'];
export const DESK_ROLES: Role[] = ['admin', 'ops', 'sales'];

export type DeskMember = { profile_id: string; full_name: string; email: string; role: string; head: boolean };

/** Desk ids this person works in (as head or member). */
export async function myDeskIds(db: Db, profileId: string) {
  const rows = await db<{ id: number }[]>`
    select d.id from mkt.desks d where d.head_profile_id = ${profileId}
    union select desk_id from mkt.desk_members where profile_id = ${profileId}`;
  return rows.map((r) => r.id);
}

/** The desks this person may open, in menu order. */
export async function visibleDesks(db: Db, p: Pick<Profile, 'id' | 'role'>) {
  const all = await listDesks(db);
  if (ALL_DESKS.includes(p.role)) return all;
  if (p.role !== 'sales') return [];
  const mine = new Set(await myDeskIds(db, p.id));
  return all.filter((d) => mine.has(d.id));
}

export async function canUseDesk(db: Db, p: Pick<Profile, 'id' | 'role'>, deskId: number) {
  if (ALL_DESKS.includes(p.role)) return true;
  if (p.role !== 'sales') return false;
  return (await myDeskIds(db, p.id)).includes(deskId);
}

/** A vendor belongs to the desk of its trade. */
export async function canUseVendor(db: Db, p: Pick<Profile, 'id' | 'role'>, vendorId: string) {
  if (ALL_DESKS.includes(p.role)) return true;
  if (p.role !== 'sales') return false;
  const [v] = await db<{ desk_id: number }[]>`
    select d.id as desk_id from mkt.vendors v join mkt.desks d on d.category_id = v.category_id where v.id = ${vendorId}`;
  return Boolean(v) && (await myDeskIds(db, p.id)).includes(v.desk_id);
}

export async function requireDeskVendor(db: Db, p: Pick<Profile, 'id' | 'role'>, vendorId: string) {
  if (!(await canUseVendor(db, p, vendorId))) throw new DomainError('not_your_desk', 'This vendor belongs to another desk');
}

export async function deskMembers(db: Db, deskId: number) {
  return db<DeskMember[]>`
    select p.id as profile_id, p.full_name, p.email, p.role, (d.head_profile_id = p.id) as head
    from mkt.desks d join mkt.profiles p on p.id = d.head_profile_id where d.id = ${deskId}
    union
    select p.id, p.full_name, p.email, p.role, false from mkt.desk_members m join mkt.profiles p on p.id = m.profile_id
    join mkt.desks d on d.id = m.desk_id where m.desk_id = ${deskId} and p.id is distinct from d.head_profile_id
    order by head desc, full_name`;
}

// ---------------------------------------------------------------- the desk's vendors

export const PIPELINE = {
  all: 'All',
  prospect: 'Prospect',
  contacted: 'Contacted',
  onboarding: 'Onboarding',
  live: 'Live, no plan',
  plan: 'On a plan',
  renewal: 'Renewal due',
  lapsed: 'Lapsed',
  paused: 'Paused',
} as const;
export type PipelineStage = keyof typeof PIPELINE;

// Before a profile is live the sales person sets the stage; after, plans and usage decide it.
const STAGE_SQL = `case
  when status in ('suspended', 'closed') then 'paused'
  when status = 'pending_review' then 'onboarding'
  when status = 'draft' then sales_stage
  when plan is not null and plan_days_left <= 30 then 'renewal'
  when plan is not null then 'plan'
  when last_plan is not null then 'lapsed'
  else 'live' end`;

export type DeskVendor = {
  id: string; slug: string; business_name: string; city: string; status: string; assured: boolean; phone: string | null;
  stage: Exclude<PipelineStage, 'all'>; owner_id: string | null; owner_name: string | null;
  next_follow_up_at: Date | null; last_contact_at: Date | null; attributes: Record<string, unknown>; starting_price_inr: number | null;
  plan: string | null; plan_credits: number | null; plan_used: number | null; plan_days_left: number | null; last_plan_ended: string | null;
  unlocks_30: number; photos: number;
};

export async function deskVendors(
  db: Db,
  categoryId: number,
  opts: { stage?: PipelineStage; owner?: string | null; due?: boolean; q?: string; assured?: boolean; limit?: number } = {}
) {
  const stage = opts.stage ?? 'all';
  const q = (opts.q ?? '').trim();
  const like = `%${q.replace(/[%_\\]/g, (m) => `\\${m}`)}%`;
  const digits = q.replace(/\D/g, '');
  return db<DeskVendor[]>`
    with b as (${BOOK(db)}), s as (select b.*, ${db.unsafe(STAGE_SQL)} as stage from b where b.category_id = ${categoryId})
    select s.id, s.slug, s.business_name, s.city, s.status, s.assured, s.phone, s.stage, s.sales_owner_id as owner_id, o.full_name as owner_name,
      s.next_follow_up_at, s.last_contact_at, s.attributes, s.starting_price_inr, s.plan, s.plan_credits, s.plan_used, s.plan_days_left,
      s.last_plan_ended, s.unlocks_30, s.photos
    from s left join mkt.profiles o on o.id = s.sales_owner_id
    where true
      ${stage !== 'all' ? db`and s.stage = ${stage}` : db``}
      ${opts.owner === 'none' ? db`and s.sales_owner_id is null` : opts.owner ? db`and s.sales_owner_id = ${opts.owner}` : db``}
      ${opts.due ? db`and s.next_follow_up_at < date_trunc('day', now() at time zone 'Asia/Kolkata') + interval '1 day'` : db``}
      ${opts.assured ? db`and s.assured` : db``}
      ${q ? db`and (s.business_name ilike ${like} or s.city ilike ${like} ${digits.length >= 4 ? db`or regexp_replace(coalesce(s.phone, ''), '\\D', '', 'g') like ${`%${digits}%`}` : db``})` : db``}
    order by s.next_follow_up_at asc nulls last, s.created_at desc
    limit ${opts.limit ?? 300}`;
}

export async function deskStageCounts(db: Db, categoryId: number, owner?: string | null) {
  const rows = await db<{ stage: PipelineStage; n: number }[]>`
    with b as (${BOOK(db)})
    select ${db.unsafe(STAGE_SQL)} as stage, count(*)::int as n from b where b.category_id = ${categoryId}
      ${owner === 'none' ? db`and b.sales_owner_id is null` : owner ? db`and b.sales_owner_id = ${owner}` : db``}
    group by 1`;
  const out = Object.fromEntries(Object.keys(PIPELINE).map((k) => [k, 0])) as Record<PipelineStage, number>;
  for (const r of rows) out[r.stage] = r.n;
  out.all = rows.reduce((a, r) => a + r.n, 0);
  return out;
}

// ---------------------------------------------------------------- working a vendor

export const ACTIVITY_KINDS = { call: 'Call', visit: 'Visit', whatsapp: 'WhatsApp', email: 'Email', note: 'Note' } as const;
export type ActivityKind = keyof typeof ACTIVITY_KINDS;
export const SALES_STAGES = { prospect: 'Prospect', contacted: 'Contacted', onboarding: 'Onboarding' } as const;

export type Activity = { id: number; kind: string; outcome: string; body: string; created_at: Date; who: string | null };

export async function vendorActivity(db: Db, vendorId: string, limit = 60) {
  return db<Activity[]>`
    select a.id, a.kind, a.outcome, a.body, a.created_at, p.full_name as who
    from mkt.vendor_activities a left join mkt.profiles p on p.id = a.profile_id
    where a.vendor_id = ${vendorId} order by a.created_at desc, a.id desc limit ${limit}`;
}

/** A call, visit, message or note, and when to follow up next. */
export async function logActivity(
  db: Db,
  vendorId: string,
  actor: string,
  input: { kind: ActivityKind; outcome?: string; body?: string; nextFollowUp?: Date | null }
) {
  if (!(input.kind in ACTIVITY_KINDS)) throw new DomainError('kind', 'Pick what you did');
  const body = (input.body ?? '').trim().slice(0, 2000);
  const outcome = (input.outcome ?? '').trim().slice(0, 120);
  if (!body && !outcome) throw new DomainError('empty', 'Write what happened');
  if (input.nextFollowUp && Number.isNaN(input.nextFollowUp.getTime())) throw new DomainError('date', 'Pick a valid follow-up date');
  await db`insert into mkt.vendor_activities (vendor_id, profile_id, kind, outcome, body) values (${vendorId}, ${actor}, ${input.kind}, ${outcome}, ${body})`;
  await db`
    update mkt.vendors set
      last_contact_at = case when ${input.kind} <> 'note' then now() else last_contact_at end,
      next_follow_up_at = ${input.nextFollowUp ?? null},
      sales_stage = case when status = 'draft' and sales_stage = 'prospect' and ${input.kind} <> 'note' then 'contacted' else sales_stage end
    where id = ${vendorId}`;
}

export async function setVendorOwner(db: Db, vendorId: string, ownerId: string | null, actor: string) {
  if (ownerId) {
    const [ok] = await db`
      select 1 from mkt.vendors v join mkt.desks d on d.category_id = v.category_id
      where v.id = ${vendorId} and (d.head_profile_id = ${ownerId} or exists (select 1 from mkt.desk_members m where m.desk_id = d.id and m.profile_id = ${ownerId}))`;
    if (!ok) throw new DomainError('not_member', 'Pick someone who works on this desk');
  }
  await db`update mkt.vendors set sales_owner_id = ${ownerId} where id = ${vendorId}`;
  const [o] = ownerId ? await db<{ full_name: string }[]>`select full_name from mkt.profiles where id = ${ownerId}` : [{ full_name: 'nobody' }];
  await db`insert into mkt.vendor_activities (vendor_id, profile_id, kind, body) values (${vendorId}, ${actor}, 'owner', ${`Owner set to ${o.full_name || 'a team member'}`})`;
}

export async function setSalesStage(db: Db, vendorId: string, stage: string, actor: string) {
  if (!(stage in SALES_STAGES)) throw new DomainError('stage', 'Pick a stage');
  const [v] = await db<{ status: string }[]>`select status from mkt.vendors where id = ${vendorId}`;
  if (!v) throw new DomainError('not_found', 'Vendor not found');
  if (v.status !== 'draft') throw new DomainError('live', 'Once a profile is submitted, its stage follows its plan');
  await db`update mkt.vendors set sales_stage = ${stage} where id = ${vendorId}`;
  await db`insert into mkt.vendor_activities (vendor_id, profile_id, kind, body) values (${vendorId}, ${actor}, 'stage', ${`Stage set to ${SALES_STAGES[stage as keyof typeof SALES_STAGES]}`})`;
}

/** A vendor not on Olready yet, for the desk to work on. Created as an unclaimed draft. */
export async function addProspect(
  sql: Sql,
  desk: Desk,
  actor: string,
  input: { business_name: string; city_id: number; phone?: string | null; instagram?: string | null; note?: string; owner?: string | null; followUp?: Date | null }
) {
  const v = await createVendor(
    sql,
    {
      business_name: input.business_name,
      category_id: desk.category_id,
      city_id: input.city_id,
      starting_price_inr: null,
      phone: input.phone || null,
      email: null,
      instagram: input.instagram || null,
      attributes: {},
    },
    { ownerProfileId: null, actor, partial: true }
  );
  await sql`update mkt.vendors set sales_owner_id = ${input.owner ?? actor}, sales_stage = 'prospect', next_follow_up_at = ${input.followUp ?? null} where id = ${v.id}`;
  await sql`insert into mkt.vendor_activities (vendor_id, profile_id, kind, body) values (${v.id}, ${actor}, 'stage', ${`Prospect added${input.note ? `: ${input.note.trim().slice(0, 300)}` : ''}`})`;
  return v;
}

// ---------------------------------------------------------------- contacts

export type Contact = { id: number; name: string; role: string; phone: string | null; email: string | null; handles: string; alerts: string };
export const CONTACT_ALERTS = { none: 'None', email: 'Email', whatsapp: 'WhatsApp', both: 'Email and WhatsApp' } as const;

export async function vendorContacts(db: Db, vendorId: string) {
  return db<Contact[]>`select id, name, role, phone, email, handles, alerts from mkt.vendor_contacts where vendor_id = ${vendorId} order by id`;
}

export async function addContact(db: Db, vendorId: string, input: Omit<Contact, 'id'>) {
  const name = input.name.trim().replace(/\s+/g, ' ');
  if (name.length < 2) throw new DomainError('name', 'Enter the contact name');
  const phone = (input.phone ?? '').replace(/[^\d+]/g, '');
  if (phone && phone.replace(/\D/g, '').length < 10) throw new DomainError('phone', 'Enter a 10-digit phone number');
  const email = (input.email ?? '').trim().toLowerCase();
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new DomainError('email', 'Enter a valid email');
  if (!phone && !email) throw new DomainError('reach', 'Add a phone number or an email');
  const [{ n }] = await db<{ n: number }[]>`select count(*)::int as n from mkt.vendor_contacts where vendor_id = ${vendorId}`;
  if (n >= 12) throw new DomainError('too_many', 'Up to 12 contacts per vendor');
  await db`
    insert into mkt.vendor_contacts (vendor_id, name, role, phone, email, handles, alerts)
    values (${vendorId}, ${name}, ${input.role.trim().slice(0, 60)}, ${phone || null}, ${email || null}, ${input.handles.trim().slice(0, 160)},
      ${input.alerts in CONTACT_ALERTS ? input.alerts : 'none'})`;
}

export async function removeContact(db: Db, vendorId: string, contactId: number) {
  await db`delete from mkt.vendor_contacts where id = ${contactId} and vendor_id = ${vendorId}`;
}

// ---------------------------------------------------------------- desk settings

const KEY = (label: string) =>
  label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 40) || 'x';

/** Labels typed one per line become [{key,label}], keeping keys of labels that already existed. */
export function linesToItems(text: string, existing: { key: string; label: string }[], max: number, what: string) {
  const labels = text
    .split('\n')
    .map((l) => l.trim().replace(/\s+/g, ' ').slice(0, 80))
    .filter(Boolean);
  if (labels.length > max) throw new DomainError('too_many', `Up to ${max} ${what}`);
  const used = new Set<string>();
  return labels.map((label) => {
    const prior = existing.find((e) => e.label.toLowerCase() === label.toLowerCase());
    let key = prior?.key ?? KEY(label);
    while (used.has(key)) key = `${key}_2`;
    used.add(key);
    return { key, label };
  });
}

/** "Booking advance | 40 | 7" per line. Shares must add up to 100. */
export function parseCommissionStages(text: string, existing: CommissionStage[] = []): CommissionStage[] {
  const rows = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (!rows.length) throw new DomainError('stages', 'Add at least one commission stage');
  if (rows.length > 6) throw new DomainError('stages', 'Up to 6 commission stages');
  const items = linesToItems(rows.map((r) => r.split('|')[0]).join('\n'), existing, 6, 'commission stages');
  const out = rows.map((r, i) => {
    const [, share, days] = r.split('|').map((x) => (x ?? '').trim());
    const share_pct = Number(String(share ?? '').replace('%', ''));
    const within_days = days ? Number(days.replace(/\D/g, '')) : 7;
    if (!Number.isFinite(share_pct) || share_pct <= 0 || share_pct > 100) throw new DomainError('share', `Give "${items[i].label}" a share between 1 and 100`);
    if (!Number.isInteger(within_days) || within_days < 0 || within_days > 120) throw new DomainError('days', `Days to pay for "${items[i].label}" must be 0 to 120`);
    return { key: items[i].key, label: items[i].label, share_pct, within_days };
  });
  const total = Math.round(out.reduce((a, s) => a + s.share_pct, 0) * 100) / 100;
  if (total !== 100) throw new DomainError('total', `Commission stage shares add up to ${total}%. They must add up to 100%.`);
  return out;
}

export const stagesToText = (s: CommissionStage[]) => s.map((x) => `${x.label} | ${x.share_pct} | ${x.within_days}`).join('\n');

export async function saveDesk(
  db: Db,
  deskId: number,
  actor: string,
  input: {
    head: string | null; questions: string; stages: string; checks: string; sla_hours: number; unlock_cap: number;
    targets: Targets; commission_pct: number; commission_stages: string;
  }
) {
  const [d] = await db<{ lead_questions: Question[]; lead_stages: Stage[]; commission_stages: CommissionStage[]; category_id: number }[]>`
    select lead_questions, lead_stages, commission_stages, category_id from mkt.desks where id = ${deskId}`;
  if (!d) throw new DomainError('not_found', 'Desk not found');
  const questions = linesToItems(input.questions, d.lead_questions, 12, 'call questions');
  const stages = linesToItems(input.stages, d.lead_stages, 8, 'lead stages');
  const checks = input.checks
    .split('\n')
    .map((l) => l.trim().slice(0, 120))
    .filter(Boolean)
    .slice(0, 15);
  const commission = parseCommissionStages(input.commission_stages, d.commission_stages);
  if (!Number.isInteger(input.sla_hours) || input.sla_hours < 1 || input.sla_hours > 240) throw new DomainError('sla', 'Act within must be 1 to 240 hours');
  if (!Number.isInteger(input.unlock_cap) || input.unlock_cap < 1 || input.unlock_cap > 20) throw new DomainError('cap', 'Vendors per lead must be 1 to 20');
  if (!(input.commission_pct >= 0 && input.commission_pct <= 50)) throw new DomainError('pct', 'Commission must be 0 to 50%');
  const targets: Targets = {};
  for (const k of ['signups', 'live', 'plans_inr', 'calls', 'renewals'] as const) {
    const v = input.targets[k];
    if (v != null) {
      if (!Number.isInteger(v) || v < 0) throw new DomainError('target', 'Targets must be whole numbers');
      targets[k] = v;
    }
  }
  if (input.head) {
    const [ok] = await db`select 1 from mkt.profiles where id = ${input.head} and role in ('admin', 'ops', 'sales')`;
    if (!ok) throw new DomainError('head', 'The desk head must be a sales person, Ops or an admin');
  }
  await db`
    update mkt.desks set head_profile_id = ${input.head}, lead_questions = ${db.json(questions)}, lead_stages = ${db.json(stages)},
      live_checks = ${db.json(checks)}, sla_hours = ${input.sla_hours}, targets = ${db.json(targets as never)},
      commission_pct = ${input.commission_pct}, commission_stages = ${db.json(commission as never)}, updated_at = now()
    where id = ${deskId}`;
  await db`update mkt.categories set unlock_cap = ${input.unlock_cap} where id = ${d.category_id}`;
  await audit(db, actor, 'desk.save', 'desk', String(deskId), { questions: questions.length, stages: stages.length });
}

export async function addDeskMember(db: Db, deskId: number, profileId: string) {
  const [p] = await db<{ role: string }[]>`select role from mkt.profiles where id = ${profileId}`;
  if (!p || !['sales', 'ops', 'admin'].includes(p.role)) throw new DomainError('role', 'Only sales people, Ops and admins can work on a desk');
  await db`insert into mkt.desk_members (desk_id, profile_id) values (${deskId}, ${profileId}) on conflict do nothing`;
}

export async function removeDeskMember(db: Db, deskId: number, profileId: string) {
  await db`delete from mkt.desk_members where desk_id = ${deskId} and profile_id = ${profileId}`;
  await db`update mkt.vendors v set sales_owner_id = null from mkt.desks d
    where d.id = ${deskId} and v.category_id = d.category_id and v.sales_owner_id = ${profileId} and d.head_profile_id is distinct from ${profileId}`;
}

// ---------------------------------------------------------------- reporting

export type ReportRow = {
  profile_id: string; name: string; calls: number; logged: number; overdue: number; prospects: number;
  signed: number; live: number; plans_inr: number; plans: number; renewed: number; lost: number;
};

/** One row per person on the desk for [from, to). Everything is counted from what happened, nothing typed in. */
export async function deskReport(db: Db, desk: Desk, from: Date, to: Date) {
  const members = await deskMembers(db, desk.id);
  const ids = members.map((m) => m.profile_id);
  if (!ids.length) return { rows: [] as ReportRow[], totals: null as null | Omit<ReportRow, 'profile_id' | 'name'>, funnel: [] as { stage: string; n: number }[] };
  const rows = await db<ReportRow[]>`
    with people as (select unnest(${ids}::uuid[]) as id),
    dv as (select v.* from mkt.vendors v where v.category_id = ${desk.category_id})
    select p.id as profile_id, coalesce(nullif(pr.full_name, ''), pr.email) as name,
      (select count(*) from mkt.vendor_activities a join dv on dv.id = a.vendor_id where a.profile_id = p.id and a.kind in ('call', 'visit', 'whatsapp', 'email') and a.created_at >= ${from} and a.created_at < ${to})::int as calls,
      (select count(*) from mkt.vendor_activities a join dv on dv.id = a.vendor_id where a.profile_id = p.id and a.created_at >= ${from} and a.created_at < ${to})::int as logged,
      (select count(*) from dv where dv.sales_owner_id = p.id and dv.next_follow_up_at < now())::int as overdue,
      (select count(*) from mkt.vendor_activities a join dv on dv.id = a.vendor_id where a.profile_id = p.id and a.kind = 'stage' and a.body like 'Prospect added%' and a.created_at >= ${from} and a.created_at < ${to})::int as prospects,
      (select count(*) from dv join mkt.profiles o on o.id = dv.owner_profile_id where dv.sales_owner_id = p.id and o.created_at >= ${from} and o.created_at < ${to})::int as signed,
      (select count(*) from dv where dv.sales_owner_id = p.id and dv.verified_at >= ${from} and dv.verified_at < ${to})::int as live,
      (select coalesce(sum(o.amount_inr), 0) from mkt.orders o join dv on dv.id = o.vendor_id where dv.sales_owner_id = p.id and o.status = 'paid' and o.paid_at >= ${from} and o.paid_at < ${to})::int as plans_inr,
      (select count(*) from mkt.orders o join dv on dv.id = o.vendor_id where dv.sales_owner_id = p.id and o.status = 'paid' and o.paid_at >= ${from} and o.paid_at < ${to})::int as plans,
      (select count(*) from mkt.vendor_subscriptions s join dv on dv.id = s.vendor_id where dv.sales_owner_id = p.id and s.starts_at >= ${from} and s.starts_at < ${to}
        and exists (select 1 from mkt.vendor_subscriptions e where e.vendor_id = s.vendor_id and e.id <> s.id and e.starts_at < s.starts_at))::int as renewed,
      (select count(*) from mkt.vendor_subscriptions s join dv on dv.id = s.vendor_id where dv.sales_owner_id = p.id and s.ends_at >= ${from} and s.ends_at < ${to} and s.ends_at < now()
        and not exists (select 1 from mkt.vendor_subscriptions n where n.vendor_id = s.vendor_id and n.id <> s.id and n.starts_at >= s.starts_at and n.status in ('active', 'pending_contract')))::int as lost
    from people p join mkt.profiles pr on pr.id = p.id
    order by plans_inr desc, calls desc`;
  const sum = (k: keyof ReportRow) => rows.reduce((a, r) => a + (r[k] as number), 0);
  const totals = {
    calls: sum('calls'), logged: sum('logged'), overdue: sum('overdue'), prospects: sum('prospects'), signed: sum('signed'),
    live: sum('live'), plans_inr: sum('plans_inr'), plans: sum('plans'), renewed: sum('renewed'), lost: sum('lost'),
  };
  const funnel = [
    { stage: 'Prospects added', n: totals.prospects },
    { stage: 'Vendors called or visited', n: (await db<{ n: number }[]>`select count(distinct a.vendor_id)::int as n from mkt.vendor_activities a join mkt.vendors v on v.id = a.vendor_id where v.category_id = ${desk.category_id} and a.kind in ('call', 'visit', 'whatsapp', 'email') and a.created_at >= ${from} and a.created_at < ${to}`)[0].n },
    { stage: 'Signed up', n: totals.signed },
    { stage: 'Profile live', n: totals.live },
    { stage: 'Bought a plan or top-up', n: totals.plans },
  ];
  return { rows, totals, funnel };
}

/** The first day of this month and of next, in India time. */
export function monthRange(ym?: string | null) {
  const now = new Date(Date.now() + 5.5 * 3600e3);
  const [y, m] = ym && /^\d{4}-\d{2}$/.test(ym) ? ym.split('-').map(Number) : [now.getUTCFullYear(), now.getUTCMonth() + 1];
  const from = new Date(Date.UTC(y, m - 1, 1) - 5.5 * 3600e3);
  const to = new Date(Date.UTC(y, m, 1) - 5.5 * 3600e3);
  return { from, to, label: new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, 1))), ym: `${y}-${String(m).padStart(2, '0')}` };
}
