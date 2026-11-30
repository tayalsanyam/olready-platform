import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { categoryId, cityId, liveVendor, profile, resetDb, testSql, topup } from './helpers';
import { advanceVerification, createEnquiry } from '@/lib/leads';
import {
  addDeskMember, addProspect, listDesks, canUseDesk, canUseVendor, deskBySlug, deskReport, deskVendors, logActivity, monthRange,
  parseCommissionStages, removeDeskMember, saveDesk, setSalesStage, setVendorOwner, stagesToText, visibleDesks,
} from '@/lib/desks';
import { addReceipt, endContract, markReceived, recordBooking, saveContract, splitCommission, vendorBookings, waiveStage, commissionDue } from '@/lib/commission';
import { deskNeeds, needOutcome, updateNeed } from '@/lib/deskLeads';
import { addCandidate, brideAnswer, candidates, creditsOwed, matchNeeds, sendShortlist, settleOwed, startMatching, suggestedForBride, updateCandidate } from '@/lib/matching';
import { balances } from '@/lib/leads';

import type { Role } from '@/lib/auth';

const sql = testSql();
const staff = async (role: Role, name?: string) => ({ ...(await profile(sql, role, name)), role });
afterAll(() => sql.end());
beforeAll(() => resetDb());

const STAGES = 'Advance | 40 | 7\nOn the day | 40 | 7\nFinal | 20 | 15';

async function verifiedNeed(catSlug: string, brideProfileId?: string) {
  const ops = await profile(sql, 'ops');
  const lead = await createEnquiry(sql, {
    brideProfileId: brideProfileId ?? null, name: 'Riya Sharma', phone: `98${Math.floor(10000000 + Math.random() * 89999999)}`,
    cityId: await cityId(sql, 'chandigarh'), eventDate: new Date(Date.now() + 90 * 864e5).toISOString().slice(0, 10),
    needs: [{ categoryId: await categoryId(sql, catSlug) }],
  });
  for (const s of [1, 2, 3] as const) await advanceVerification(sql, lead.id, s, ops.id);
  const [need] = await sql<{ id: string }[]>`select id from mkt.lead_needs where lead_id = ${lead.id}`;
  return { lead, need, ops };
}

describe('commission stages', () => {
  it('parses "label | share | days" lines and insists shares make 100%', () => {
    const s = parseCommissionStages(STAGES);
    expect(s.map((x) => [x.key, x.share_pct, x.within_days])).toEqual([['advance', 40, 7], ['on_the_day', 40, 7], ['final', 20, 15]]);
    expect(stagesToText(s)).toBe(STAGES);
    expect(() => parseCommissionStages('Advance | 50\nFinal | 40')).toThrow(/add up to 90%/);
    expect(() => parseCommissionStages('')).toThrow(/at least one/);
    expect(() => parseCommissionStages('Only | 100 | 400')).toThrow(/0 to 120/);
    // keys survive a rename of another line, so open items still match
    expect(parseCommissionStages('Advance | 100 | 3', s)[0].key).toBe('advance');
  });

  it('splits in whole rupees and the last stage takes the rounding', () => {
    const s = parseCommissionStages('A | 33.33 | 7\nB | 33.33 | 7\nC | 33.34 | 7');
    const parts = splitCommission(100001, 12, s);
    expect(parts.reduce((a, p) => a + p.amount_inr, 0)).toBe(Math.round(100001 * 0.12));
    expect(parts.every((p) => Number.isInteger(p.amount_inr))).toBe(true);
  });
});

describe('trade desks', () => {
  it('every category has a desk, and sales see only the desks they are on', async () => {
    const makeup = (await deskBySlug(sql, 'bridal-makeup'))!;
    const venues = (await deskBySlug(sql, 'venues'))!;
    expect(makeup.lead_questions.length).toBeGreaterThan(0);
    const [{ missing }] = await sql<{ missing: number }[]>`select count(*)::int as missing from mkt.categories c where not exists (select 1 from mkt.desks d where d.category_id = c.id)`;
    expect(missing).toBe(0);

    const neha = await staff('sales', 'Neha');
    const admin = await staff('admin');
    await addDeskMember(sql, makeup.id, neha.id);
    await expect(addDeskMember(sql, makeup.id, (await profile(sql, 'bride')).id)).rejects.toThrow(/Only sales/);
    expect((await visibleDesks(sql, neha)).map((d) => d.slug)).toEqual(['bridal-makeup']);
    expect((await visibleDesks(sql, admin)).length).toBe((await listDesks(sql)).length);
    expect(await visibleDesks(sql, await staff('accounts'))).toEqual([]);
    expect(await canUseDesk(sql, neha, venues.id)).toBe(false);

    const owner = await profile(sql, 'vendor');
    const mua = await liveVendor(sql, owner.id, 'bridal-makeup', 'chandigarh', 'Glow Studio');
    const hall = await liveVendor(sql, owner.id, 'venues', 'chandigarh', 'Big Hall');
    expect(await canUseVendor(sql, neha, mua.id)).toBe(true);
    expect(await canUseVendor(sql, neha, hall.id)).toBe(false);
    await expect(setVendorOwner(sql, hall.id, neha.id, admin.id)).rejects.toThrow(/works on this desk/);
    await setVendorOwner(sql, mua.id, neha.id, admin.id);
    expect((await deskVendors(sql, makeup.category_id, { owner: neha.id })).map((v) => v.id)).toContain(mua.id);

    // removing her from the desk unassigns her vendors
    await removeDeskMember(sql, makeup.id, neha.id);
    const [v] = await sql`select sales_owner_id from mkt.vendors where id = ${mua.id}`;
    expect(v.sales_owner_id).toBeNull();
  });

  it('prospects move to contacted on the first call, and the report counts it', async () => {
    const desk = (await deskBySlug(sql, 'decorators'))!;
    const arjun = await profile(sql, 'sales', 'Arjun');
    await addDeskMember(sql, desk.id, arjun.id);
    const v = await addProspect(sql, desk, arjun.id, { business_name: 'Petal Works', city_id: await cityId(sql, 'chandigarh'), phone: '9811122233', note: 'Met at expo' });
    let [row] = await sql`select sales_stage, sales_owner_id, status from mkt.vendors where id = ${v.id}`;
    expect(row).toMatchObject({ sales_stage: 'prospect', sales_owner_id: arjun.id, status: 'draft' });
    await expect(logActivity(sql, v.id, arjun.id, { kind: 'call' })).rejects.toThrow(/Write what happened/);
    const next = new Date(Date.now() + 2 * 864e5);
    await logActivity(sql, v.id, arjun.id, { kind: 'call', outcome: 'Interested', body: 'Wants pricing', nextFollowUp: next });
    [row] = await sql`select sales_stage, next_follow_up_at, last_contact_at from mkt.vendors where id = ${v.id}`;
    expect(row.sales_stage).toBe('contacted');
    expect(row.last_contact_at).not.toBeNull();
    await setSalesStage(sql, v.id, 'onboarding', arjun.id);
    const m = monthRange();
    const rep = await deskReport(sql, desk, m.from, m.to);
    const mine = rep.rows.find((r) => r.profile_id === arjun.id)!;
    expect(mine).toMatchObject({ calls: 1, prospects: 1 });
    expect(rep.funnel[0]).toEqual({ stage: 'Prospects added', n: 1 });
  });

  it('admin edits questions, stages and commission; bad commission is refused', async () => {
    const desk = (await deskBySlug(sql, 'photographers'))!;
    const admin = await profile(sql, 'admin');
    const base = {
      head: null, questions: 'Candid or traditional?\nDrone needed?', stages: 'Quote sent\nShoot booked', checks: 'Portfolio has 20 photos',
      sla_hours: 12, unlock_cap: 4, targets: { signups: 5 }, commission_pct: 9, commission_stages: 'Advance | 50 | 5\nDelivery | 50 | 10',
    };
    await expect(saveDesk(sql, desk.id, admin.id, { ...base, commission_stages: 'Advance | 50 | 5' })).rejects.toThrow(/must add up to 100/);
    await saveDesk(sql, desk.id, admin.id, base);
    const d = (await deskBySlug(sql, 'photographers'))!;
    expect(d.lead_questions.map((q) => q.label)).toEqual(['Candid or traditional?', 'Drone needed?']);
    expect(d.lead_stages.map((s) => s.key)).toEqual(['quote_sent', 'shoot_booked']);
    expect(d).toMatchObject({ sla_hours: 12, commission_pct: 9, unlock_cap: 4 });
    expect(d.commission_stages.map((s) => s.share_pct)).toEqual([50, 50]);
  });
});

describe('Assured contracts and commission', () => {
  it('a booking snapshots the contract; a receipt makes a stage due; received and waived settle it', async () => {
    const admin = await profile(sql, 'admin');
    const owner = await profile(sql, 'vendor');
    const v = await liveVendor(sql, owner.id, 'venues', 'chandigarh', 'Rosewood');
    await expect(recordBooking(sql, v.id, admin.id, { bride_name: 'Ishita', booking_value_inr: 400000 })).rejects.toThrow(/contract/);
    await expect(saveContract(sql, v.id, admin.id, { commission_pct: 60, stages_text: STAGES })).rejects.toThrow(/at most 50/);
    await saveContract(sql, v.id, admin.id, { commission_pct: 8, stages_text: STAGES, starts_on: '2026-11-01' });
    const [{ assured }] = await sql`select assured from mkt.vendors where id = ${v.id}`;
    expect(assured).toBe(true);

    await recordBooking(sql, v.id, admin.id, { bride_name: 'Ishita Goyal', booking_value_inr: 400000, event_date: '2027-02-10' });
    // changing the contract later does not change what this booking owes
    await saveContract(sql, v.id, admin.id, { commission_pct: 10, stages_text: 'All | 100 | 7' });
    const [b] = await vendorBookings(sql, v.id);
    expect(b.commission_pct).toBe(8);
    expect(b.items.map((i) => i.amount_inr)).toEqual([12800, 12800, 6400]);
    expect(b.items.every((i) => i.status === 'pending')).toBe(true);

    const [adv, day, fin] = b.items;
    await addReceipt(sql, adv.id, admin.id, { amount_inr: 160000, paid_on: '2026-11-20' });
    const [due] = await sql`select status, to_char(due_on, 'YYYY-MM-DD') as due_on from mkt.commission_items where id = ${adv.id}`;
    expect(due).toEqual({ status: 'due', due_on: '2026-11-27' });
    expect((await commissionDue(sql)).some((r) => Number(r.id) === adv.id)).toBe(true);
    await markReceived(sql, adv.id, admin.id, { amount_inr: 12800, ref: 'UTR123' });
    await expect(addReceipt(sql, adv.id, admin.id, { amount_inr: 1, paid_on: '2026-11-21' })).rejects.toThrow(/already settled/);
    await expect(waiveStage(sql, fin.id, admin.id, '')).rejects.toThrow(/why/);
    await waiveStage(sql, fin.id, admin.id, 'Goodwill');
    const statuses = await sql`select id, status from mkt.commission_items where booking_id = ${b.id} order by id`;
    expect(statuses.map((s) => s.status)).toEqual(['received', 'pending', 'waived']);
    expect(day.status).toBe('pending');

    await endContract(sql, v.id, admin.id);
    const [after] = await sql`select assured from mkt.vendors where id = ${v.id}`;
    expect(after.assured).toBe(false);
    expect((await vendorBookings(sql, v.id)).length).toBe(1);
  });
});

describe('desk lead stages', () => {
  it('a desk moves a need through its own stages and closes it', async () => {
    const desk = (await deskBySlug(sql, 'venues'))!;
    const karan = await profile(sql, 'sales', 'Karan');
    await addDeskMember(sql, desk.id, karan.id);
    const { need } = await verifiedNeed('venues');
    expect((await deskNeeds(sql, desk, { tab: 'new' })).map((n) => n.id)).toContain(need.id);
    await expect(updateNeed(sql, desk, need.id, karan.id, { stage: 'nope', owner: null, next_action: '', next_action_at: null })).rejects.toThrow(/stages/);
    const stage = desk.lead_stages[0].key;
    await updateNeed(sql, desk, need.id, karan.id, {
      stage, owner: karan.id, next_action: 'Site visit', next_action_at: new Date(Date.now() - 3600e3),
      answers: { [desk.lead_questions[0].key]: '300 guests', junk: 'ignored' },
    });
    const [n] = await sql`select desk_stage, owner_profile_id, answers from mkt.lead_needs where id = ${need.id}`;
    expect(n.desk_stage).toBe(stage);
    expect(Object.keys(n.answers)).toEqual([desk.lead_questions[0].key]);
    expect((await deskNeeds(sql, desk, { overdue: true })).map((x) => x.id)).toContain(need.id);
    await needOutcome(sql, desk, need.id, karan.id, 'booked');
    const [closed] = await sql`select status, booked_outside from mkt.lead_needs where id = ${need.id}`;
    expect(closed).toEqual({ status: 'closed_booked', booked_outside: true });
  });
});

describe('offline matching', () => {
  it('shortlist, send, her yes opens the lead: Assured pays no credits, others pay or owe', async () => {
    const bride = await profile(sql, 'bride', 'Tanya Jain');
    const { need, ops } = await verifiedNeed('bridal-makeup', bride.id);
    await startMatching(sql, need.id, ops.id, 'RM bride');
    expect((await matchNeeds(sql, 'waiting')).map((m) => m.id)).toContain(need.id);

    const o1 = await profile(sql, 'vendor');
    const o2 = await profile(sql, 'vendor');
    const o3 = await profile(sql, 'vendor');
    const assured = await liveVendor(sql, o1.id, 'bridal-makeup', 'chandigarh', 'Assured Artist');
    const paid = await liveVendor(sql, o2.id, 'bridal-makeup', 'chandigarh', 'Credit Artist');
    const broke = await liveVendor(sql, o3.id, 'bridal-makeup', 'chandigarh', 'Broke Artist');
    await saveContract(sql, assured.id, ops.id, { commission_pct: 12, stages_text: STAGES });
    await topup(sql, paid.id, 10);
    const venue = await liveVendor(sql, o1.id, 'venues', 'chandigarh', 'Wrong Trade');
    await expect(addCandidate(sql, need.id, ops.id, { vendor_id: venue.id })).rejects.toThrow(/this trade/);
    for (const v of [assured, paid, broke]) await addCandidate(sql, need.id, ops.id, { vendor_id: v.id });
    await addCandidate(sql, need.id, ops.id, { outside_name: 'Local Parlour', outside_phone: '98111 22233' });

    const list = await candidates(sql, need.id);
    expect(list.find((c) => c.vendor_id === assured.id)!.earn).toBe('Commission 12%');
    expect(list.find((c) => c.vendor_id === null)!.earn).toBe('Not on Olready');
    await expect(sendShortlist(sql, need.id, ops.id)).rejects.toThrow(/Shortlist at least one/);
    await expect(updateCandidate(sql, list[0].id, { call_result: 'call_back', quote_inr: null, note: '', shortlisted: true })).rejects.toThrow(/free/);
    for (const c of list) await updateCandidate(sql, c.id, { call_result: 'available', quote_inr: 25000, note: 'Free that day', shortlisted: true });
    expect(await sendShortlist(sql, need.id, ops.id)).toBe(4);
    await expect(updateCandidate(sql, list[0].id, { call_result: 'available', quote_inr: 1, note: '', shortlisted: true })).rejects.toThrow(/Already sent/);
    const [mail] = await sql`select template from mkt.email_outbox where template = 'match_shortlist' order by created_at desc limit 1`;
    expect(mail.template).toBe('match_shortlist');

    const shown = await suggestedForBride(sql, bride.id);
    expect(shown).toHaveLength(4);
    const stranger = await profile(sql, 'bride');
    const id = (vid: string | null) => list.find((c) => c.vendor_id === vid)!.id;
    await expect(brideAnswer(sql, id(assured.id), stranger.id, 'yes')).rejects.toThrow(/not found/);

    expect((await brideAnswer(sql, id(assured.id), bride.id, 'yes')).charged).toBe('commission');
    expect((await balances(sql, assured.id)).topup).toBe(0);
    const before = (await balances(sql, paid.id)).topup;
    const r = await brideAnswer(sql, id(paid.id), bride.id, 'yes');
    expect(r.charged).toMatch(/credits/);
    expect((await balances(sql, paid.id)).topup).toBeLessThan(before);
    expect((await brideAnswer(sql, id(paid.id), bride.id, 'no')).already).toBe(true);
    expect((await brideAnswer(sql, id(broke.id), bride.id, 'yes')).charged).toBe('owed');
    expect((await brideAnswer(sql, id(null), bride.id, 'yes')).charged).toBeNull();

    const unlocks = await sql`select vendor_id, via, credit_owed from mkt.unlocks where lead_need_id = ${need.id} order by created_at`;
    expect(unlocks.map((u) => u.via)).toEqual(['match', 'match', 'match']);
    const [threads] = await sql`select count(*)::int as n from mkt.threads where lead_need_id = ${need.id}`;
    expect(threads.n).toBe(3);
    const owed = await creditsOwed(sql);
    const mine = owed.find((o) => o.vendor_id === broke.id)!;
    expect(mine).toBeTruthy();
    await settleOwed(sql, mine.id, ops.id);
    expect((await creditsOwed(sql)).some((o) => o.vendor_id === broke.id)).toBe(false);
  });
});
