import Link from 'next/link';
import { sql } from '@/lib/db';
import type { Profile } from '@/lib/auth';
import { formatInr } from '@/lib/catalog';
import { fmtDate, fmtDateTime } from '@/lib/dates';
import { ACTIVITY_KINDS, CONTACT_ALERTS, deskForCategory, deskMembers, SALES_STAGES, vendorActivity, vendorContacts } from '@/lib/desks';
import { CommissionStagesInput } from '@/components/CommissionStagesInput';
import { contractFor, vendorBookings } from '@/lib/commission';
import {
  deskAddContact, deskAddReceipt, deskCancelBooking, deskEndContract, deskLogActivity, deskRecordBooking, deskRemoveContact, deskSaveContract,
  deskSetOwner, deskSetStage, payMarkReceived, payWaive,
} from '@/lib/actions/desks';
import { Badge, Card, Field } from '@/components/ui';

type V = {
  id: string; category_id: number; status: string; sales_stage: string; sales_owner_id: string | null; next_follow_up_at: Date | null;
  last_contact_at: Date | null; assured: boolean;
};

const ITEM_TONE: Record<string, 'plain' | 'ok' | 'warn' | 'bad'> = { pending: 'plain', due: 'warn', received: 'ok', waived: 'plain' };
const ITEM_LABEL: Record<string, string> = { pending: 'Waiting for receipt', due: 'Due', received: 'Received', waived: 'Waived' };

/** The sales side of a vendor: who owns them, what was said, who to call there, and their commission. */
export async function VendorCrm({ v, me }: { v: V; me: Pick<Profile, 'id' | 'role'> }) {
  const desk = await deskForCategory(sql, v.category_id);
  const [members, activity, contacts, contract, bookings] = await Promise.all([
    desk ? deskMembers(sql, desk.id) : Promise.resolve([]),
    vendorActivity(sql, v.id),
    vendorContacts(sql, v.id),
    contractFor(sql, v.id),
    vendorBookings(sql, v.id),
  ]);
  const money = ['admin', 'ops', 'accounts'].includes(me.role);
  const late = v.next_follow_up_at && new Date(v.next_follow_up_at).getTime() < Date.now();
  const back = `/ops/vendors/${v.id}`;
  const dueNow = bookings.reduce((a, b) => a + b.due_now, 0);
  return (
    <div className="mb-5 grid gap-5 lg:grid-cols-[minmax(0,1fr)_22rem]">
      <div className="space-y-5">
        <Card id="contract">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold">Commission contract</h2>
            {contract ? <Badge tone="gold">Olready Assured</Badge> : <Badge>No contract</Badge>}
          </div>
          {contract ? (
            <p className="mt-1 text-sm">
              <b>{contract.commission_pct}% of each booking</b>, paid in {contract.stages.length} stage{contract.stages.length === 1 ? '' : 's'}:{' '}
              {contract.stages.map((s) => `${s.label} ${s.share_pct}% within ${s.within_days} days`).join('; ')}.
              {contract.starts_on || contract.ends_on ? ` Runs ${fmtDate(contract.starts_on) || 'from signing'} to ${fmtDate(contract.ends_on) || 'open-ended'}.` : ''}
              {contract.pays_by ? ` Pays by ${contract.pays_by}.` : ''}
            </p>
          ) : (
            <p className="hint mt-1">A vendor on a commission contract shows as Olready Assured. The desk default is filled in below, and anything can be changed before saving.</p>
          )}
          {money ? (
          <details className="mt-3">
            <summary className="cursor-pointer text-sm font-semibold">{contract ? 'Change the contract' : 'Make this vendor Assured'}</summary>
            <form action={deskSaveContract} className="mt-3 grid gap-3 sm:grid-cols-2">
              <input type="hidden" name="vendor_id" value={v.id} />
              <Field label="Commission, % of booking">
                <input name="commission_pct" className="input" inputMode="decimal" required defaultValue={contract?.commission_pct ?? desk?.commission_pct ?? 10} />
              </Field>
              <Field label="They pay by">
                <input name="pays_by" className="input" defaultValue={contract?.pays_by ?? ''} placeholder="Bank transfer, GST invoice" />
              </Field>
              <Field label="Starts">
                <input type="date" name="starts_on" className="input" defaultValue={contract?.starts_on ?? ''} />
              </Field>
              <Field label="Ends">
                <input type="date" name="ends_on" className="input" defaultValue={contract?.ends_on ?? ''} />
              </Field>
              <div className="sm:col-span-2">
                <p className="mb-1 text-sm font-semibold">Stages</p>
                <CommissionStagesInput stages={contract?.stages ?? desk?.commission_stages ?? []} />
              </div>
              <div className="sm:col-span-2">
                <Field label="Notes">
                  <textarea name="notes" rows={2} className="input" defaultValue={contract?.notes ?? ''} />
                </Field>
              </div>
              <div className="sm:col-span-2">
                <button className="btn">{contract ? 'Save contract' : 'Save and make Assured'}</button>
              </div>
            </form>
            {contract && money ? (
              <form action={deskEndContract} className="mt-3 flex flex-wrap items-center gap-2 border-t border-[var(--color-line)] pt-3 text-sm">
                <input type="hidden" name="vendor_id" value={v.id} />
                <label className="flex items-center gap-2">
                  <input type="checkbox" name="confirm" value="yes" /> End the contract and remove the Assured tag
                </label>
                <button className="btn btn-ghost btn-sm">End contract</button>
              </form>
            ) : null}
          </details>
          ) : (
            <p className="hint mt-3">Ops or Accounts sets and changes commission terms. Tell them what the vendor agreed.</p>
          )}
        </Card>

        {contract || bookings.length ? (
          <Card id="bookings" className="overflow-x-auto">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-semibold">Bookings, receipts and commission</h2>
              {dueNow ? <span className="text-sm font-semibold text-[var(--color-bad)]">{formatInr(dueNow)} due now</span> : null}
            </div>
            {bookings.length ? (
              <div className="mt-3 space-y-4">
                {bookings.map((b) => (
                  <div key={b.id} className="rounded-xl border border-[var(--color-line)] p-3">
                    <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
                      <span>
                        <b>{b.bride_name}</b>
                        {b.event_date ? `, wedding ${fmtDate(b.event_date)}` : ''}. Booking {formatInr(b.booking_value_inr)} at {b.commission_pct}%: commission{' '}
                        {formatInr(b.total)}, received {formatInr(b.received)}.
                      </span>
                      {b.status === 'cancelled' ? (
                        <Badge tone="bad">Cancelled</Badge>
                      ) : money ? (
                        <form action={deskCancelBooking}>
                          <input type="hidden" name="vendor_id" value={v.id} />
                          <input type="hidden" name="booking_id" value={b.id} />
                          <button className="text-xs underline">Cancel booking</button>
                        </form>
                      ) : null}
                    </div>
                    <table className="data mt-2">
                      <thead>
                        <tr>
                          <th>Stage</th>
                          <th>Commission</th>
                          <th>Receipt</th>
                          <th>Due</th>
                          <th>Status</th>
                          <th />
                        </tr>
                      </thead>
                      <tbody>
                        {b.items.map((i) => (
                          <tr key={i.id}>
                            <td>
                              {i.stage_label} <span className="text-[var(--color-muted)]">{i.share_pct}%</span>
                            </td>
                            <td>{formatInr(i.amount_inr)}</td>
                            <td>{i.receipt_inr ? `${formatInr(i.receipt_inr)} on ${fmtDate(i.receipt_on)}` : <span className="text-[var(--color-muted)]">None yet</span>}</td>
                            <td className={i.overdue ? 'font-semibold text-[var(--color-bad)]' : ''}>{i.due_on ? fmtDate(i.due_on) : ''}</td>
                            <td>
                              <Badge tone={i.overdue ? 'bad' : ITEM_TONE[i.status]}>{i.overdue ? 'Overdue' : ITEM_LABEL[i.status]}</Badge>
                              {i.status === 'received' ? <div className="text-xs text-[var(--color-muted)]">{formatInr(i.received_inr)} {i.received_ref}</div> : null}
                            </td>
                            <td>
                              {b.status === 'open' && i.status === 'pending' ? (
                                <details>
                                  <summary className="cursor-pointer text-xs underline">Add receipt</summary>
                                  <form action={deskAddReceipt} className="mt-2 flex flex-wrap gap-2">
                                    <input type="hidden" name="item_id" value={i.id} />
                                    <input type="hidden" name="_back" value={`${back}#bookings`} />
                                    <input name="amount_inr" className="input w-28 py-1" placeholder="₹ on receipt" inputMode="numeric" required aria-label="Amount on receipt" />
                                    <input type="date" name="paid_on" className="input w-auto py-1" required aria-label="Date on receipt" />
                                    <input name="note" className="input w-40 py-1" placeholder="Note" aria-label="Note" />
                                    <button className="btn btn-sm">Add</button>
                                  </form>
                                </details>
                              ) : null}
                              {b.status === 'open' && i.status === 'due' && money ? (
                                <details>
                                  <summary className="cursor-pointer text-xs underline">Mark received</summary>
                                  <form action={payMarkReceived} className="mt-2 flex flex-wrap gap-2">
                                    <input type="hidden" name="item_id" value={i.id} />
                                    <input type="hidden" name="_back" value={`${back}#bookings`} />
                                    <input name="amount_inr" className="input w-28 py-1" defaultValue={i.amount_inr} inputMode="numeric" aria-label="Amount received" />
                                    <input name="ref" className="input w-40 py-1" placeholder="UTR or reference" aria-label="Reference" />
                                    <button className="btn btn-sm">Save</button>
                                  </form>
                                  {me.role === 'admin' || me.role === 'accounts' ? (
                                    <form action={payWaive} className="mt-2 flex flex-wrap gap-2">
                                      <input type="hidden" name="item_id" value={i.id} />
                                      <input type="hidden" name="_back" value={`${back}#bookings`} />
                                      <input name="reason" className="input w-48 py-1" placeholder="Why waive it" aria-label="Reason to waive" />
                                      <button className="btn btn-ghost btn-sm">Waive</button>
                                    </form>
                                  ) : null}
                                </details>
                              ) : null}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ))}
              </div>
            ) : (
              <p className="hint mt-2">No bookings recorded yet.</p>
            )}
            {contract ? (
              <form action={deskRecordBooking} className="mt-4 grid gap-3 border-t border-[var(--color-line)] pt-3 sm:grid-cols-4">
                <input type="hidden" name="vendor_id" value={v.id} />
                <Field label="Bride">
                  <input name="bride_name" className="input" required />
                </Field>
                <Field label="Wedding date">
                  <input type="date" name="event_date" className="input" />
                </Field>
                <Field label="Booking value, ₹">
                  <input name="booking_value_inr" className="input" inputMode="numeric" required />
                </Field>
                <div className="flex items-end">
                  <button className="btn">Record booking</button>
                </div>
              </form>
            ) : null}
          </Card>
        ) : null}

        <Card id="contacts" className="overflow-x-auto">
          <h2 className="font-semibold">Contacts for coordination</h2>
          <p className="hint mt-1">People at the vendor the team calls. Never shown to brides.</p>
          {contacts.length ? (
            <table className="data stack mt-2">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Role</th>
                  <th>Phone</th>
                  <th>Email</th>
                  <th>Call them for</th>
                  <th>Alerts</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {contacts.map((c) => (
                  <tr key={c.id}>
                    <td className="font-semibold">{c.name}</td>
                    <td>{c.role}</td>
                    <td>{c.phone ? <a href={`tel:${c.phone}`} className="underline">{c.phone}</a> : ''}</td>
                    <td>{c.email ?? ''}</td>
                    <td>{c.handles}</td>
                    <td>{CONTACT_ALERTS[c.alerts as keyof typeof CONTACT_ALERTS]}</td>
                    <td>
                      <form action={deskRemoveContact}>
                        <input type="hidden" name="vendor_id" value={v.id} />
                        <input type="hidden" name="contact_id" value={c.id} />
                        <button className="text-xs underline">Remove</button>
                      </form>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
          <form action={deskAddContact} className="mt-3 grid gap-2 sm:grid-cols-3">
            <input type="hidden" name="vendor_id" value={v.id} />
            <input name="name" className="input" placeholder="Name" required aria-label="Contact name" />
            <input name="role" className="input" placeholder="Role: owner, accounts, coordinator" aria-label="Role" />
            <input name="phone" className="input" placeholder="Phone" inputMode="tel" aria-label="Phone" />
            <input name="email" className="input" placeholder="Email" type="email" aria-label="Email" />
            <input name="handles" className="input" placeholder="Call them for" aria-label="Call them for" />
            <select name="alerts" className="input" aria-label="Alerts">
              {Object.entries(CONTACT_ALERTS).map(([k, l]) => (
                <option key={k} value={k}>
                  Alerts: {l}
                </option>
              ))}
            </select>
            <div className="sm:col-span-3">
              <button className="btn btn-sm">Add contact</button>
            </div>
          </form>
        </Card>
      </div>

      <div className="space-y-5">
        <Card>
          <h2 className="font-semibold">Sales</h2>
          <p className="mt-1 text-sm">
            {desk ? (
              <>
                <Link href={`/ops/desks/${desk.slug}`} className="underline">
                  {desk.plural_name} desk
                </Link>
                .{' '}
              </>
            ) : null}
            Last contact {v.last_contact_at ? fmtDateTime(v.last_contact_at) : 'never'}.
          </p>
          <p className={`mt-1 text-sm ${late ? 'font-semibold text-[var(--color-bad)]' : ''}`}>
            Next follow-up: {v.next_follow_up_at ? fmtDate(v.next_follow_up_at) : 'not set'}
          </p>
          <form action={deskSetOwner} className="mt-3 flex items-end gap-2">
            <input type="hidden" name="vendor_id" value={v.id} />
            <input type="hidden" name="_back" value={back} />
            <Field label="Owner">
              <select name="owner" className="input" defaultValue={v.sales_owner_id ?? ''}>
                <option value="">No owner</option>
                {members.map((m) => (
                  <option key={m.profile_id} value={m.profile_id}>
                    {m.full_name || m.email}
                  </option>
                ))}
              </select>
            </Field>
            <button className="btn btn-ghost btn-sm">Set</button>
          </form>
          {v.status === 'draft' ? (
            <form action={deskSetStage} className="mt-2 flex items-end gap-2">
              <input type="hidden" name="vendor_id" value={v.id} />
              <input type="hidden" name="_back" value={back} />
              <Field label="Stage">
                <select name="stage" className="input" defaultValue={v.sales_stage}>
                  {Object.entries(SALES_STAGES).map(([k, l]) => (
                    <option key={k} value={k}>
                      {l}
                    </option>
                  ))}
                </select>
              </Field>
              <button className="btn btn-ghost btn-sm">Set</button>
            </form>
          ) : null}
        </Card>
        <Card>
          <h2 className="font-semibold">Log a call or note</h2>
          <form action={deskLogActivity} className="mt-3 space-y-2">
            <input type="hidden" name="vendor_id" value={v.id} />
            <input type="hidden" name="_back" value={back} />
            <div className="flex flex-wrap gap-2 text-sm">
              {Object.entries(ACTIVITY_KINDS).map(([k, l], i) => (
                <label key={k} className="flex items-center gap-1">
                  <input type="radio" name="kind" value={k} defaultChecked={i === 0} /> {l}
                </label>
              ))}
            </div>
            <input name="outcome" className="input" placeholder="Outcome: interested, call back, sent plans" aria-label="Outcome" />
            <textarea name="body" rows={3} className="input" placeholder="What was said" aria-label="What was said" />
            <Field label="Next follow-up">
              <input type="date" name="follow_up" className="input" />
            </Field>
            <button className="btn btn-sm">Log it</button>
          </form>
        </Card>
        <Card>
          <h2 className="font-semibold">Activity</h2>
          {activity.length ? (
            <ol className="mt-3 space-y-3">
              {activity.map((a) => (
                <li key={a.id} className="border-l-2 border-[var(--color-line)] pl-3 text-sm">
                  <p className="text-xs text-[var(--color-muted)]">
                    {fmtDateTime(a.created_at)}, {a.who ?? 'System'}, {ACTIVITY_KINDS[a.kind as keyof typeof ACTIVITY_KINDS] ?? a.kind}
                  </p>
                  {a.outcome ? <p className="font-semibold">{a.outcome}</p> : null}
                  {a.body ? <p className="whitespace-pre-line">{a.body}</p> : null}
                </li>
              ))}
            </ol>
          ) : (
            <p className="hint mt-2">Nothing logged yet.</p>
          )}
        </Card>
      </div>
    </div>
  );
}
