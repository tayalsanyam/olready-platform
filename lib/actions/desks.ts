'use server';

import { DomainError, sql } from '../db';
import { requireProfile, requireRole, type Role } from '../auth';
import {
  addContact, addDeskMember, addProspect, canUseDesk, DESK_ROLES, deskBySlug, logActivity, removeContact, removeDeskMember,
  requireDeskVendor, saveDesk, setSalesStage, setVendorOwner, type ActivityKind,
} from '../desks';
import { needOutcome, requireNeedDesk, updateNeed } from '../deskLeads';
import { addReceipt, cancelBooking, endContract, markReceived, recordBooking, saveContract, waiveStage } from '../commission';
import { addCandidate, brideAnswer, sendShortlist, settleOwed, startMatching, updateCandidate } from '../matching';
import { attempt, back, num, str } from './run';
import { stagesFromForm } from '@/components/CommissionStagesInput';

const MONEY: Role[] = ['admin', 'ops', 'accounts'];
const MATCH: Role[] = ['admin', 'ops'];

/** A date typed as YYYY-MM-DD (and optional HH:MM), read in India time. */
function indiaDate(fd: FormData, k: string, time = '10:00') {
  const d = str(fd, k);
  if (!d) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new DomainError('date', 'Pick a valid date');
  const t = str(fd, `${k}_time`) || time;
  return new Date(`${d}T${/^\d{2}:\d{2}$/.test(t) ? t : time}:00+05:30`);
}

async function deskFrom(fd: FormData) {
  const desk = await deskBySlug(sql, str(fd, 'desk'));
  if (!desk) throw new DomainError('not_found', 'Desk not found');
  return desk;
}

// ---------------------------------------------------------------- vendors on a desk

export async function deskLogActivity(fd: FormData) {
  const vendorId = str(fd, 'vendor_id');
  await attempt(back(fd, `/ops/vendors/${vendorId}`), async () => {
    const p = await requireRole(DESK_ROLES);
    await requireDeskVendor(sql, p, vendorId);
    await logActivity(sql, vendorId, p.id, {
      kind: str(fd, 'kind') as ActivityKind,
      outcome: str(fd, 'outcome'),
      body: str(fd, 'body'),
      nextFollowUp: indiaDate(fd, 'follow_up'),
    });
    return { ok: 'Logged' };
  });
}

export async function deskSetOwner(fd: FormData) {
  const vendorId = str(fd, 'vendor_id');
  await attempt(back(fd, `/ops/vendors/${vendorId}`), async () => {
    const p = await requireRole(DESK_ROLES);
    await requireDeskVendor(sql, p, vendorId);
    await setVendorOwner(sql, vendorId, str(fd, 'owner') || null, p.id);
    return { ok: 'Owner updated' };
  });
}

export async function deskSetStage(fd: FormData) {
  const vendorId = str(fd, 'vendor_id');
  await attempt(back(fd, `/ops/vendors/${vendorId}`), async () => {
    const p = await requireRole(DESK_ROLES);
    await requireDeskVendor(sql, p, vendorId);
    await setSalesStage(sql, vendorId, str(fd, 'stage'), p.id);
    return { ok: 'Stage updated' };
  });
}

export async function deskAddProspect(fd: FormData) {
  await attempt(back(fd, '/ops'), async () => {
    const p = await requireRole(DESK_ROLES);
    const desk = await deskFrom(fd);
    if (!(await canUseDesk(sql, p, desk.id))) throw new DomainError('not_your_desk', 'You do not work on this desk');
    const v = await addProspect(sql, desk, p.id, {
      business_name: str(fd, 'business_name'),
      city_id: num(fd, 'city_id') ?? 0,
      phone: str(fd, 'phone') || null,
      instagram: str(fd, 'instagram') || null,
      note: str(fd, 'note'),
      owner: str(fd, 'owner') || p.id,
      followUp: indiaDate(fd, 'follow_up'),
    });
    return { to: `/ops/vendors/${v.id}`, ok: 'Prospect added. Log your first call when you make it.' };
  });
}

export async function deskAddContact(fd: FormData) {
  const vendorId = str(fd, 'vendor_id');
  await attempt(`/ops/vendors/${vendorId}#contacts`, async () => {
    const p = await requireRole(DESK_ROLES);
    await requireDeskVendor(sql, p, vendorId);
    await addContact(sql, vendorId, {
      name: str(fd, 'name'), role: str(fd, 'role'), phone: str(fd, 'phone') || null, email: str(fd, 'email') || null,
      handles: str(fd, 'handles'), alerts: str(fd, 'alerts') || 'none',
    });
    return { ok: 'Contact added' };
  });
}

export async function deskRemoveContact(fd: FormData) {
  const vendorId = str(fd, 'vendor_id');
  await attempt(`/ops/vendors/${vendorId}#contacts`, async () => {
    const p = await requireRole(DESK_ROLES);
    await requireDeskVendor(sql, p, vendorId);
    await removeContact(sql, vendorId, num(fd, 'contact_id') ?? 0);
    return { ok: 'Contact removed' };
  });
}

// ---------------------------------------------------------------- Assured: contract and commission

export async function deskSaveContract(fd: FormData) {
  const vendorId = str(fd, 'vendor_id');
  await attempt(`/ops/vendors/${vendorId}#contract`, async () => {
    // Commission terms are money: Ops, Accounts and admins set them, not sales.
    const p = await requireRole(MONEY);
    await saveContract(sql, vendorId, p.id, {
      commission_pct: num(fd, 'commission_pct') ?? 0,
      stages_text: fd.has('cs_label_0') ? stagesFromForm(fd) : str(fd, 'stages'),
      starts_on: str(fd, 'starts_on') || null,
      ends_on: str(fd, 'ends_on') || null,
      pays_by: str(fd, 'pays_by'),
      notes: str(fd, 'notes'),
    });
    return { ok: 'Contract saved. This vendor is Olready Assured.' };
  });
}

export async function deskEndContract(fd: FormData) {
  const vendorId = str(fd, 'vendor_id');
  await attempt(`/ops/vendors/${vendorId}#contract`, async () => {
    const p = await requireRole(['admin', 'ops', 'accounts']);
    if (str(fd, 'confirm') !== 'yes') throw new DomainError('confirm', 'Tick the box to end the contract');
    await endContract(sql, vendorId, p.id);
    return { ok: 'Contract ended. The Assured tag is off.' };
  });
}

export async function deskRecordBooking(fd: FormData) {
  const vendorId = str(fd, 'vendor_id');
  await attempt(`/ops/vendors/${vendorId}#bookings`, async () => {
    const p = await requireRole([...DESK_ROLES, 'accounts']);
    if (p.role === 'sales') await requireDeskVendor(sql, p, vendorId);
    await recordBooking(sql, vendorId, p.id, {
      bride_name: str(fd, 'bride_name'),
      event_date: str(fd, 'event_date') || null,
      booking_value_inr: num(fd, 'booking_value_inr') ?? 0,
      need_id: str(fd, 'need_id') || null,
    });
    return { ok: 'Booking recorded with its commission stages' };
  });
}

export async function deskCancelBooking(fd: FormData) {
  const vendorId = str(fd, 'vendor_id');
  await attempt(`/ops/vendors/${vendorId}#bookings`, async () => {
    const p = await requireRole(MONEY);
    await cancelBooking(sql, num(fd, 'booking_id') ?? 0, vendorId, p.id);
    return { ok: 'Booking cancelled' };
  });
}

export async function deskAddReceipt(fd: FormData) {
  await attempt(back(fd, '/ops/payments?tab=commission'), async () => {
    const p = await requireRole([...DESK_ROLES, 'accounts']);
    const itemId = num(fd, 'item_id') ?? 0;
    if (p.role === 'sales') {
      const [r] = await sql<{ vendor_id: string }[]>`select b.vendor_id from mkt.commission_items i join mkt.assured_bookings b on b.id = i.booking_id where i.id = ${itemId}`;
      if (!r) throw new DomainError('not_found', 'Stage not found');
      await requireDeskVendor(sql, p, r.vendor_id);
    }
    await addReceipt(sql, itemId, p.id, { amount_inr: num(fd, 'amount_inr') ?? 0, paid_on: str(fd, 'paid_on'), note: str(fd, 'note') });
    return { ok: 'Receipt added. The commission for this stage is now due.' };
  });
}

export async function payMarkReceived(fd: FormData) {
  await attempt(back(fd, '/ops/payments?tab=commission'), async () => {
    const p = await requireRole(MONEY);
    await markReceived(sql, num(fd, 'item_id') ?? 0, p.id, { amount_inr: num(fd, 'amount_inr') ?? 0, ref: str(fd, 'ref'), on: str(fd, 'on') || null });
    return { ok: 'Commission marked received' };
  });
}

export async function payWaive(fd: FormData) {
  await attempt(back(fd, '/ops/payments?tab=commission'), async () => {
    const p = await requireRole(['admin', 'accounts']);
    await waiveStage(sql, num(fd, 'item_id') ?? 0, p.id, str(fd, 'reason'));
    return { ok: 'Stage waived' };
  });
}

export async function paySettleOwed(fd: FormData) {
  await attempt('/ops/payments?tab=owed', async () => {
    const p = await requireRole(MONEY);
    await settleOwed(sql, str(fd, 'unlock_id'), p.id);
    return { ok: 'Marked settled' };
  });
}

// ---------------------------------------------------------------- needs on a desk

export async function deskUpdateNeed(fd: FormData) {
  const needId = str(fd, 'need_id');
  await attempt(back(fd, '/ops'), async () => {
    const p = await requireRole(DESK_ROLES);
    const own = await requireNeedDesk(sql, p, needId);
    const desk = await deskFrom(fd);
    if (desk.id !== own.desk_id) throw new DomainError('not_your_desk', 'This need belongs to another desk');
    const answers: Record<string, string> = {};
    for (const q of desk.lead_questions) answers[q.key] = str(fd, `answer_${q.key}`);
    await updateNeed(sql, desk, needId, p.id, {
      stage: str(fd, 'stage') || null,
      owner: str(fd, 'owner') || null,
      next_action: str(fd, 'next_action'),
      next_action_at: indiaDate(fd, 'next_action_at'),
      answers: fd.has('answers') ? answers : undefined,
    });
    return { ok: 'Saved' };
  });
}

export async function deskNeedOutcome(fd: FormData) {
  const needId = str(fd, 'need_id');
  await attempt(back(fd, '/ops'), async () => {
    const p = await requireRole(DESK_ROLES);
    const own = await requireNeedDesk(sql, p, needId);
    const desk = await deskFrom(fd);
    if (desk.id !== own.desk_id) throw new DomainError('not_your_desk', 'This need belongs to another desk');
    const outcome = str(fd, 'outcome') as 'booked' | 'lost' | 'matching' | 'reopen';
    if (!['booked', 'lost', 'matching', 'reopen'].includes(outcome)) throw new DomainError('outcome', 'Pick what happened');
    await needOutcome(sql, desk, needId, p.id, outcome, str(fd, 'vendor_id') || null);
    return { ok: { booked: 'Marked booked', lost: 'Marked lost', matching: 'Sent to offline matching', reopen: 'Reopened' }[outcome] };
  });
}

/** Answers to each trade's questions, saved from the lead desk's call sheet. */
export async function leadSaveAnswers(fd: FormData) {
  const leadId = str(fd, 'lead_id');
  await attempt(`/ops/leads/${leadId}#call-sheet`, async () => {
    const p = await requireRole(['ops', 'admin']);
    const needs = await sql<{ id: string; questions: { key: string }[]; answers: Record<string, string> }[]>`
      select n.id, d.lead_questions as questions, n.answers from mkt.lead_needs n join mkt.desks d on d.category_id = n.category_id
      where n.lead_id = ${leadId} and n.status <> 'removed'`;
    for (const n of needs) {
      const a: Record<string, string> = {};
      for (const q of n.questions) {
        const v = str(fd, `a_${n.id}_${q.key}`).slice(0, 300);
        if (v) a[q.key] = v;
      }
      await sql`update mkt.lead_needs set answers = ${sql.json(a)} where id = ${n.id}`;
    }
    await sql`insert into mkt.audit_log (actor_profile_id, action, entity, entity_id, data) values (${p.id}, 'lead.answers', 'lead', ${leadId}, ${sql.json({ needs: needs.length })})`;
    return { ok: 'Answers saved. Each desk sees its own.' };
  });
}

// ---------------------------------------------------------------- offline matching

export async function matchStart(fd: FormData) {
  const needId = str(fd, 'need_id');
  await attempt(back(fd, `/ops/matching/${needId}`), async () => {
    const p = await requireRole([...MATCH, 'sales']);
    if (p.role === 'sales') await requireNeedDesk(sql, p, needId);
    await startMatching(sql, needId, p.id, str(fd, 'reason') || 'Sent by the team');
    return { to: p.role === 'sales' ? undefined : `/ops/matching/${needId}`, ok: 'In offline matching' };
  });
}

export async function matchAdd(fd: FormData) {
  const needId = str(fd, 'need_id');
  await attempt(`/ops/matching/${needId}`, async () => {
    const p = await requireRole(MATCH);
    await addCandidate(sql, needId, p.id, { vendor_id: str(fd, 'vendor_id') || null, outside_name: str(fd, 'outside_name'), outside_phone: str(fd, 'outside_phone') });
    return { ok: 'Added to the call list' };
  });
}

export async function matchUpdate(fd: FormData) {
  const needId = str(fd, 'need_id');
  await attempt(`/ops/matching/${needId}`, async () => {
    await requireRole(MATCH);
    await updateCandidate(sql, num(fd, 'candidate_id') ?? 0, {
      call_result: str(fd, 'call_result'),
      quote_inr: num(fd, 'quote_inr'),
      note: str(fd, 'note'),
      shortlisted: fd.get('shortlisted') === 'on',
    });
    return { ok: 'Saved' };
  });
}

export async function matchSend(fd: FormData) {
  const needId = str(fd, 'need_id');
  await attempt(`/ops/matching/${needId}`, async () => {
    const p = await requireRole(MATCH);
    const n = await sendShortlist(sql, needId, p.id);
    return { ok: `Sent ${n} vendor${n === 1 ? '' : 's'} to her` };
  });
}

/** The bride's yes or no on a vendor the team suggested. */
export async function brideMatchAnswer(fd: FormData) {
  await attempt('/me#suggested', async () => {
    const p = await requireProfile('/me');
    const answer = str(fd, 'answer') === 'yes' ? 'yes' : 'no';
    const r = await brideAnswer(sql, num(fd, 'candidate_id') ?? 0, p.id, answer);
    if (r.already) return { ok: 'You already answered' };
    return { ok: answer === 'yes' ? 'Done. They have your details and will message you here.' : 'Noted. We will not share your details with them.' };
  });
}

// ---------------------------------------------------------------- admin: desks

export async function adminSaveDesk(fd: FormData) {
  const slug = str(fd, 'desk');
  await attempt(`/ops/desks/${slug}/settings`, async () => {
    const p = await requireRole(['admin']);
    const desk = await deskFrom(fd);
    const n = (k: string) => {
      const v = num(fd, k);
      return v == null ? undefined : Math.round(v);
    };
    await saveDesk(sql, desk.id, p.id, {
      head: str(fd, 'head') || null,
      questions: str(fd, 'questions'),
      stages: str(fd, 'stages'),
      checks: str(fd, 'checks'),
      sla_hours: n('sla_hours') ?? 24,
      unlock_cap: n('unlock_cap') ?? desk.unlock_cap,
      targets: { signups: n('t_signups'), live: n('t_live'), plans_inr: n('t_plans_inr'), calls: n('t_calls'), renewals: n('t_renewals') },
      commission_pct: num(fd, 'commission_pct') ?? 0,
      commission_stages: fd.has('cs_label_0') ? stagesFromForm(fd) : str(fd, 'commission_stages'),
    });
    return { ok: 'Desk saved' };
  });
}

export async function adminDeskMember(fd: FormData) {
  const slug = str(fd, 'desk');
  await attempt(`/ops/desks/${slug}/settings#people`, async () => {
    await requireRole(['admin']);
    const desk = await deskFrom(fd);
    const who = str(fd, 'profile_id');
    if (!who) throw new DomainError('who', 'Pick a person');
    if (str(fd, 'op') === 'remove') await removeDeskMember(sql, desk.id, who);
    else await addDeskMember(sql, desk.id, who);
    return { ok: str(fd, 'op') === 'remove' ? 'Removed from the desk; their vendors are unassigned' : 'Added to the desk' };
  });
}

// ---------------------------------------------------------------- marketing

export async function mktSaveSpend(fd: FormData) {
  await attempt(back(fd, '/ops/marketing'), async () => {
    const p = await requireRole(['admin', 'ops', 'marketing']);
    const month = str(fd, 'month');
    if (!/^\d{4}-\d{2}$/.test(month)) throw new DomainError('month', 'Pick a month');
    const source = str(fd, 'source');
    if (!source) throw new DomainError('source', 'Pick a source');
    const amount = num(fd, 'amount_inr');
    if (amount == null || amount < 0 || !Number.isInteger(amount)) throw new DomainError('amount', 'Enter the spend in rupees');
    await sql`
      insert into mkt.campaign_spend (month, source, campaign, amount_inr, updated_by)
      values (${`${month}-01`}, ${source.slice(0, 40)}, ${str(fd, 'campaign').slice(0, 80)}, ${amount}, ${p.id})
      on conflict (month, source, campaign) do update set amount_inr = excluded.amount_inr, updated_by = excluded.updated_by, updated_at = now()`;
    return { ok: 'Spend saved' };
  });
}
