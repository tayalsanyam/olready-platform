import { audit, DomainError, type Db, type Sql } from './db';
import { deskForCategory, parseCommissionStages, type CommissionStage } from './desks';

/**
 * Olready Assured: vendors on a commission contract. The rate and the stages it is paid in default
 * from the vendor's desk and can be changed per vendor. Each booking copies the rate and stages in,
 * so changing a contract later does not change what was agreed for a wedding already booked.
 * A stage falls due when the vendor shares the receipt for it.
 */

export type Contract = {
  vendor_id: string; commission_pct: number; stages: CommissionStage[]; starts_on: string | null; ends_on: string | null;
  pays_by: string; notes: string; updated_at: Date;
};

export async function contractFor(db: Db, vendorId: string) {
  const [c] = await db<Contract[]>`
    select vendor_id, commission_pct::float as commission_pct, stages, to_char(starts_on, 'YYYY-MM-DD') as starts_on,
      to_char(ends_on, 'YYYY-MM-DD') as ends_on, pays_by, notes, updated_at
    from mkt.vendor_contracts where vendor_id = ${vendorId}`;
  return c ?? null;
}

const isoDate = (s: string | null | undefined, what: string) => {
  if (!s) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(s))) throw new DomainError('date', `Pick a valid ${what}`);
  return s;
};

/** Makes the vendor Assured, or updates their contract. Stages: "Label | share | days" per line. */
export async function saveContract(
  db: Db,
  vendorId: string,
  actor: string,
  input: { commission_pct: number; stages_text: string; starts_on?: string | null; ends_on?: string | null; pays_by?: string; notes?: string }
) {
  const [v] = await db<{ category_id: number }[]>`select category_id from mkt.vendors where id = ${vendorId}`;
  if (!v) throw new DomainError('not_found', 'Vendor not found');
  if (!(input.commission_pct > 0 && input.commission_pct <= 50)) throw new DomainError('pct', 'Commission must be more than 0 and at most 50%');
  const prior = await contractFor(db, vendorId);
  const desk = await deskForCategory(db, v.category_id);
  const stages = parseCommissionStages(input.stages_text, prior?.stages ?? desk?.commission_stages ?? []);
  const starts = isoDate(input.starts_on, 'start date');
  const ends = isoDate(input.ends_on, 'end date');
  if (starts && ends && ends < starts) throw new DomainError('dates', 'The contract must end after it starts');
  await db`
    insert into mkt.vendor_contracts (vendor_id, commission_pct, stages, starts_on, ends_on, pays_by, notes, updated_by, updated_at)
    values (${vendorId}, ${input.commission_pct}, ${db.json(stages as never)}, ${starts}, ${ends}, ${(input.pays_by ?? '').trim().slice(0, 120)},
      ${(input.notes ?? '').trim().slice(0, 1000)}, ${actor}, now())
    on conflict (vendor_id) do update set commission_pct = excluded.commission_pct, stages = excluded.stages, starts_on = excluded.starts_on,
      ends_on = excluded.ends_on, pays_by = excluded.pays_by, notes = excluded.notes, updated_by = excluded.updated_by, updated_at = now()`;
  await db`update mkt.vendors set assured = true where id = ${vendorId}`;
  const summary = `${input.commission_pct}% in ${stages.length} stage${stages.length === 1 ? '' : 's'}: ${stages.map((s) => `${s.label} ${s.share_pct}%`).join(', ')}`;
  await db`insert into mkt.vendor_activities (vendor_id, profile_id, kind, body) values (${vendorId}, ${actor}, 'contract', ${`${prior ? 'Contract changed' : 'Contract signed'}: ${summary}`})`;
  await audit(db, actor, prior ? 'contract.update' : 'contract.create', 'vendor', vendorId, { pct: input.commission_pct, stages: stages.length });
}

/** Ends the contract: the vendor is no longer Assured. Bookings already recorded keep their commission. */
export async function endContract(db: Db, vendorId: string, actor: string) {
  await db`delete from mkt.vendor_contracts where vendor_id = ${vendorId}`;
  await db`update mkt.vendors set assured = false where id = ${vendorId}`;
  await db`insert into mkt.vendor_activities (vendor_id, profile_id, kind, body) values (${vendorId}, ${actor}, 'contract', 'Contract ended; no longer Assured')`;
  await audit(db, actor, 'contract.end', 'vendor', vendorId, {});
}

/** Splits the commission across stages in whole rupees; the last stage takes the rounding. */
export function splitCommission(value: number, pct: number, stages: CommissionStage[]) {
  const total = Math.round((value * pct) / 100);
  let given = 0;
  return stages.map((s, i) => {
    const amount = i === stages.length - 1 ? total - given : Math.round((total * s.share_pct) / 100);
    given += amount;
    return { ...s, amount_inr: amount };
  });
}

export async function recordBooking(
  sql: Sql,
  vendorId: string,
  actor: string,
  input: { bride_name: string; event_date?: string | null; booking_value_inr: number; need_id?: string | null }
) {
  return sql.begin(async (tx) => {
    const c = await contractFor(tx, vendorId);
    if (!c) throw new DomainError('no_contract', 'Add a commission contract before recording bookings');
    const bride = input.bride_name.trim().replace(/\s+/g, ' ');
    if (bride.length < 2) throw new DomainError('bride', 'Enter the bride’s name');
    if (!Number.isInteger(input.booking_value_inr) || input.booking_value_inr < 1000) throw new DomainError('value', 'Enter the booking value in rupees');
    const event = isoDate(input.event_date, 'wedding date');
    if (input.need_id) {
      const [ok] = await tx`select 1 from mkt.lead_needs n join mkt.vendors v on v.category_id = n.category_id where n.id = ${input.need_id} and v.id = ${vendorId}`;
      if (!ok) throw new DomainError('need', 'That request is for another trade');
    }
    const [b] = await tx<{ id: number }[]>`
      insert into mkt.assured_bookings (vendor_id, lead_need_id, bride_name, event_date, booking_value_inr, commission_pct, created_by)
      values (${vendorId}, ${input.need_id ?? null}, ${bride}, ${event}, ${input.booking_value_inr}, ${c.commission_pct}, ${actor}) returning id`;
    for (const s of splitCommission(input.booking_value_inr, c.commission_pct, c.stages)) {
      await tx`
        insert into mkt.commission_items (booking_id, stage_key, stage_label, share_pct, amount_inr, within_days)
        values (${b.id}, ${s.key}, ${s.label}, ${s.share_pct}, ${s.amount_inr}, ${s.within_days})`;
    }
    await tx`insert into mkt.vendor_activities (vendor_id, profile_id, kind, body)
      values (${vendorId}, ${actor}, 'booking', ${`Booking recorded: ${bride}, ₹${input.booking_value_inr.toLocaleString('en-IN')} at ${c.commission_pct}%`})`;
    await audit(tx, actor, 'booking.create', 'vendor', vendorId, { booking: b.id, value: input.booking_value_inr });
    return b.id;
  });
}

type ItemRow = { id: number; vendor_id: string; status: string; within_days: number; stage_label: string; bride_name: string };
async function item(db: Db, id: number) {
  const [r] = await db<ItemRow[]>`
    select i.id, b.vendor_id, i.status, i.within_days, i.stage_label, b.bride_name
    from mkt.commission_items i join mkt.assured_bookings b on b.id = i.booking_id where i.id = ${id} and b.status = 'open'`;
  if (!r) throw new DomainError('not_found', 'Commission stage not found');
  return r;
}

/** The vendor shared the receipt for this stage: the stage's commission falls due. */
export async function addReceipt(db: Db, itemId: number, actor: string, input: { amount_inr: number; paid_on: string; note?: string }) {
  const it = await item(db, itemId);
  if (it.status === 'received' || it.status === 'waived') throw new DomainError('done', 'This stage is already settled');
  if (!Number.isInteger(input.amount_inr) || input.amount_inr <= 0) throw new DomainError('amount', 'Enter the amount on the receipt');
  const on = isoDate(input.paid_on, 'receipt date');
  if (!on) throw new DomainError('date', 'Enter the date on the receipt');
  await db`
    update mkt.commission_items set status = 'due', receipt_inr = ${input.amount_inr}, receipt_on = ${on}, receipt_note = ${(input.note ?? '').trim().slice(0, 300)},
      due_on = ${on}::date + within_days, updated_at = now()
    where id = ${itemId}`;
  await db`insert into mkt.vendor_activities (vendor_id, profile_id, kind, body)
    values (${it.vendor_id}, ${actor}, 'receipt', ${`Receipt for ${it.bride_name}, ${it.stage_label}: ₹${input.amount_inr.toLocaleString('en-IN')} on ${on}`})`;
}

export async function markReceived(db: Db, itemId: number, actor: string, input: { amount_inr: number; ref?: string; on?: string | null }) {
  const it = await item(db, itemId);
  if (it.status === 'received') throw new DomainError('done', 'Already marked received');
  if (!Number.isInteger(input.amount_inr) || input.amount_inr <= 0) throw new DomainError('amount', 'Enter the amount received');
  const on = isoDate(input.on, 'date') ?? new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
  await db`
    update mkt.commission_items set status = 'received', received_inr = ${input.amount_inr}, received_on = ${on},
      received_ref = ${(input.ref ?? '').trim().slice(0, 120)}, updated_at = now()
    where id = ${itemId}`;
  await db`insert into mkt.vendor_activities (vendor_id, profile_id, kind, body)
    values (${it.vendor_id}, ${actor}, 'commission', ${`Commission received for ${it.bride_name}, ${it.stage_label}: ₹${input.amount_inr.toLocaleString('en-IN')}`})`;
  await audit(db, actor, 'commission.received', 'commission_item', String(itemId), { amount: input.amount_inr });
}

export async function waiveStage(db: Db, itemId: number, actor: string, reason: string) {
  const it = await item(db, itemId);
  if (it.status === 'received') throw new DomainError('done', 'Already received');
  if (reason.trim().length < 3) throw new DomainError('reason', 'Say why it is waived');
  await db`update mkt.commission_items set status = 'waived', received_ref = ${reason.trim().slice(0, 120)}, updated_at = now() where id = ${itemId}`;
  await db`insert into mkt.vendor_activities (vendor_id, profile_id, kind, body) values (${it.vendor_id}, ${actor}, 'commission', ${`Waived ${it.stage_label} for ${it.bride_name}: ${reason.trim()}`})`;
  await audit(db, actor, 'commission.waive', 'commission_item', String(itemId), { reason });
}

export async function cancelBooking(db: Db, bookingId: number, vendorId: string, actor: string) {
  const r = await db`update mkt.assured_bookings set status = 'cancelled' where id = ${bookingId} and vendor_id = ${vendorId} returning id`;
  if (!r.length) throw new DomainError('not_found', 'Booking not found');
  await db`insert into mkt.vendor_activities (vendor_id, profile_id, kind, body) values (${vendorId}, ${actor}, 'booking', 'Booking cancelled')`;
}

export type BookingItem = {
  id: number; stage_key: string; stage_label: string; share_pct: number; amount_inr: number; within_days: number; status: string;
  receipt_inr: number | null; receipt_on: string | null; due_on: string | null; received_inr: number | null; received_on: string | null; received_ref: string; overdue: boolean;
};
export type Booking = {
  id: number; bride_name: string; event_date: string | null; booking_value_inr: number; commission_pct: number; status: string; created_at: Date;
  items: BookingItem[]; total: number; received: number; due_now: number;
};

const ITEMS_JSON = (db: Db) => db`
  coalesce((select json_agg(json_build_object('id', i.id, 'stage_key', i.stage_key, 'stage_label', i.stage_label, 'share_pct', i.share_pct, 'amount_inr', i.amount_inr,
      'within_days', i.within_days, 'status', i.status, 'receipt_inr', i.receipt_inr, 'receipt_on', to_char(i.receipt_on, 'YYYY-MM-DD'),
      'due_on', to_char(i.due_on, 'YYYY-MM-DD'), 'received_inr', i.received_inr, 'received_on', to_char(i.received_on, 'YYYY-MM-DD'),
      'received_ref', i.received_ref, 'overdue', i.status = 'due' and i.due_on < current_date) order by i.id)
    from mkt.commission_items i where i.booking_id = b.id), '[]'::json)`;

export async function vendorBookings(db: Db, vendorId: string) {
  const rows = await db<Omit<Booking, 'total' | 'received' | 'due_now'>[]>`
    select b.id, b.bride_name, to_char(b.event_date, 'YYYY-MM-DD') as event_date, b.booking_value_inr, b.commission_pct::float as commission_pct,
      b.status, b.created_at, ${ITEMS_JSON(db)} as items
    from mkt.assured_bookings b where b.vendor_id = ${vendorId} order by b.created_at desc limit 100`;
  return rows.map((b) => ({
    ...b,
    total: b.items.reduce((a, i) => a + i.amount_inr, 0),
    received: b.items.reduce((a, i) => a + (i.received_inr ?? 0), 0),
    due_now: b.status === 'open' ? b.items.filter((i) => i.status === 'due').reduce((a, i) => a + i.amount_inr, 0) : 0,
  }));
}

export type DueRow = {
  id: number; vendor_id: string; vendor: string; desk: string; bride_name: string; stage_label: string; amount_inr: number; status: string;
  receipt_inr: number | null; receipt_on: string | null; due_on: string | null; overdue: boolean; accounts_contact: string | null;
};

/** For Payments: every stage that is due (overdue first), or waiting for a receipt. */
export async function commissionDue(db: Db, opts: { waiting?: boolean } = {}) {
  return db<DueRow[]>`
    select i.id, b.vendor_id, v.business_name as vendor, c.plural_name as desk, b.bride_name, i.stage_label, i.amount_inr, i.status,
      i.receipt_inr, to_char(i.receipt_on, 'YYYY-MM-DD') as receipt_on, to_char(i.due_on, 'YYYY-MM-DD') as due_on,
      (i.status = 'due' and i.due_on < current_date) as overdue,
      (select vc.name || coalesce(' ' || vc.phone, '') from mkt.vendor_contacts vc where vc.vendor_id = v.id order by (vc.role ilike '%account%') desc, vc.id limit 1) as accounts_contact
    from mkt.commission_items i join mkt.assured_bookings b on b.id = i.booking_id and b.status = 'open'
    join mkt.vendors v on v.id = b.vendor_id join mkt.categories c on c.id = v.category_id
    where i.status = ${opts.waiting ? 'pending' : 'due'}
    order by i.due_on asc nulls last, b.created_at
    limit 300`;
}

export async function commissionTotals(db: Db) {
  const [r] = await db<{ due: number; overdue: number; due_n: number; overdue_n: number; received_month: number }[]>`
    select coalesce(sum(i.amount_inr) filter (where i.status = 'due'), 0)::int as due,
      coalesce(sum(i.amount_inr) filter (where i.status = 'due' and i.due_on < current_date), 0)::int as overdue,
      count(*) filter (where i.status = 'due')::int as due_n,
      count(*) filter (where i.status = 'due' and i.due_on < current_date)::int as overdue_n,
      coalesce(sum(i.received_inr) filter (where i.status = 'received' and i.received_on >= date_trunc('month', current_date)), 0)::int as received_month
    from mkt.commission_items i join mkt.assured_bookings b on b.id = i.booking_id and b.status = 'open'`;
  return r;
}
