import Link from 'next/link';
import { notFound } from 'next/navigation';
import { sql } from '@/lib/db';
import { requireRole } from '@/lib/auth';
import { formatInr } from '@/lib/catalog';
import { fmtDate, fmtDateTime } from '@/lib/dates';
import { deskForCategory } from '@/lib/desks';
import { CALL_RESULTS, candidates, matchNeed, suggestVendors } from '@/lib/matching';
import { matchAdd, matchSend, matchStart, matchUpdate } from '@/lib/actions/desks';
import { Badge, Card, Field, Notice, PageTitle, sp } from '@/components/ui';

export const metadata = { title: 'Match a bride' };
type P = { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[]>> };

const TONE: Record<string, 'plain' | 'ok' | 'bad' | 'warn'> = { todo: 'plain', available: 'ok', not_available: 'bad', call_back: 'warn' };

export default async function MatchOne({ params, searchParams }: P) {
  const [{ id }, q] = await Promise.all([params, searchParams]);
  await requireRole(['ops', 'admin'], `/ops/matching/${id}`);
  const n = await matchNeed(sql, id);
  if (!n) notFound();
  const freeOnly = sp(q.free) !== '0';
  const assuredOnly = sp(q.assured) === '1';
  const [cands, sugg, desk] = await Promise.all([candidates(sql, id), suggestVendors(sql, id, { freeOnly, assuredOnly }), deskForCategory(sql, n.category_id)]);
  const unsent = cands.filter((c) => c.shortlisted && !c.sent_at).length;
  return (
    <>
      <PageTitle
        title={`${n.bride_name}: ${n.category.toLowerCase()}`}
        sub={
          <>
            {n.event_date ? fmtDate(n.event_date) : 'No date yet'}, {n.city}. {n.budget_inr ? `Budget ${formatInr(n.budget_inr)}. ` : ''}Why matching: {n.reason}.{' '}
            <Link href={`/ops/leads/${n.lead_id}`} className="underline">
              Whole request
            </Link>
          </>
        }
        action={
          <Link href="/ops/matching" className="btn btn-ghost btn-sm">
            All matching
          </Link>
        }
      />
      <Notice error={q.error} ok={q.ok} />
      {!n.matching_at ? (
        <Card className="mb-4">
          <form action={matchStart} className="flex flex-wrap items-center justify-between gap-3">
            <input type="hidden" name="need_id" value={id} />
            <input type="hidden" name="reason" value={n.reason} />
            <p className="text-sm">This need qualifies ({n.reason.toLowerCase()}). Take it on so the desk knows the matching team has it.</p>
            <button className="btn btn-sm">Take it on</button>
          </form>
        </Card>
      ) : null}

      {desk && desk.lead_questions.some((x) => n.answers?.[x.key]) ? (
        <Card className="mb-4">
          <h2 className="font-semibold">From the verification call</h2>
          <dl className="mt-2 grid gap-x-6 gap-y-2 text-sm sm:grid-cols-3">
            {desk.lead_questions
              .filter((x) => n.answers?.[x.key])
              .map((x) => (
                <div key={x.key}>
                  <dt className="text-[var(--color-muted)]">{x.label}</dt>
                  <dd className="font-medium">{n.answers[x.key]}</dd>
                </div>
              ))}
          </dl>
          {n.brief ? <p className="mt-2 text-sm">{n.brief}</p> : null}
        </Card>
      ) : null}

      <Card className="overflow-x-auto p-0" tabIndex={0} role="region" aria-label="Call list, scrolls sideways">
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 pt-4">
          <h2 className="font-semibold">Call list</h2>
          <form action={matchSend}>
            <input type="hidden" name="need_id" value={id} />
            <button className="btn btn-sm" disabled={!unsent}>
              {unsent ? `Send ${unsent} to ${n.bride_name.split(' ')[0]}` : 'Shortlist vendors to send'}
            </button>
          </form>
        </div>
        {cands.length ? (
          <table className="data stack mt-2">
            <thead>
              <tr>
                <th>Vendor</th>
                <th>Starts at</th>
                <th>Rating</th>
                <th>Free that day</th>
                <th>We earn</th>
                <th>Call result, quote and note</th>
                <th>Her answer</th>
              </tr>
            </thead>
            <tbody>
              {cands.map((c) => (
                <tr key={c.id}>
                  <td>
                    {c.vendor_id ? (
                      <Link href={`/ops/vendors/${c.vendor_id}`} className="font-semibold underline-offset-4 hover:underline">
                        {c.name}
                      </Link>
                    ) : (
                      <b>{c.name}</b>
                    )}
                    <div className="text-xs text-[var(--color-muted)]">
                      {c.town ?? 'Not on Olready'} {c.phone ? <a href={`tel:${c.phone}`} className="underline">{c.phone}</a> : null}
                    </div>
                  </td>
                  <td>{c.starting_price_inr ? formatInr(c.starting_price_inr) : ''}</td>
                  <td>{c.rating ?? ''}</td>
                  <td>{c.free == null ? <span className="text-[var(--color-muted)]">Not known</span> : c.free ? 'Free' : <span className="text-[var(--color-bad)]">Booked or closed</span>}</td>
                  <td>{c.earn}</td>
                  <td>
                    {c.sent_at ? (
                      <span className="text-sm">
                        <Badge tone={TONE[c.call_result]}>{CALL_RESULTS[c.call_result as keyof typeof CALL_RESULTS]}</Badge> {c.quote_inr ? formatInr(c.quote_inr) : ''} {c.note}
                        <span className="block text-xs text-[var(--color-muted)]">Sent {fmtDateTime(c.sent_at)}</span>
                      </span>
                    ) : (
                      <form action={matchUpdate} className="flex flex-wrap items-center gap-2">
                        <input type="hidden" name="need_id" value={id} />
                        <input type="hidden" name="candidate_id" value={c.id} />
                        <select name="call_result" defaultValue={c.call_result} className="input w-auto py-1" aria-label="Call result">
                          {Object.entries(CALL_RESULTS).map(([k, l]) => (
                            <option key={k} value={k}>
                              {l}
                            </option>
                          ))}
                        </select>
                        <input name="quote_inr" defaultValue={c.quote_inr ?? ''} className="input w-28 py-1" placeholder="Quote ₹" inputMode="numeric" aria-label="Quote" />
                        <input name="note" defaultValue={c.note} className="input w-44 py-1" placeholder="What they said" aria-label="Note" />
                        <label className="flex items-center gap-1 text-sm">
                          <input type="checkbox" name="shortlisted" defaultChecked={c.shortlisted} /> Shortlist
                        </label>
                        <button className="btn btn-ghost btn-sm">Save</button>
                      </form>
                    )}
                  </td>
                  <td>
                    {c.bride_answer === 'yes' ? <Badge tone="ok">Yes</Badge> : c.bride_answer === 'no' ? <Badge tone="bad">No</Badge> : c.sent_at ? <span className="text-[var(--color-muted)]">Waiting</span> : ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="hint p-4">Nobody on the list yet. Add vendors from the suggestions below, or someone not on Olready.</p>
        )}
      </Card>

      <div className="mt-4 grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Card className="overflow-x-auto">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-semibold">Suggested vendors</h2>
            <form className="flex flex-wrap items-center gap-3 text-sm">
              <label className="flex items-center gap-1">
                <input type="checkbox" name="free" value="1" defaultChecked={freeOnly} /> Free on her date
              </label>
              <input type="hidden" name="free" value="0" />
              <label className="flex items-center gap-1">
                <input type="checkbox" name="assured" value="1" defaultChecked={assuredOnly} /> Assured only
              </label>
              <button className="btn btn-ghost btn-sm" data-quiet="">
                Show
              </button>
            </form>
          </div>
          {sugg.length ? (
            <table className="data stack mt-2">
              <thead>
                <tr>
                  <th>Vendor</th>
                  <th>Starts at</th>
                  <th>Rating</th>
                  <th>Free that day</th>
                  <th>We earn</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {sugg.map((s) => (
                  <tr key={s.id}>
                    <td>
                      <b>{s.name}</b>
                      <div className="text-xs text-[var(--color-muted)]">
                        {s.town}
                        {s.paying ? ', on a plan' : ''}
                      </div>
                    </td>
                    <td>{s.starting_price_inr ? formatInr(s.starting_price_inr) : ''}</td>
                    <td>{s.rating ?? ''}</td>
                    <td>{s.free == null ? 'Not known' : s.free ? 'Free' : 'Booked'}</td>
                    <td>{s.earn}</td>
                    <td>
                      <form action={matchAdd}>
                        <input type="hidden" name="need_id" value={id} />
                        <input type="hidden" name="vendor_id" value={s.id} />
                        <button className="btn btn-ghost btn-sm">Add to call list</button>
                      </form>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="hint mt-2">No more live vendors in her towns. Untick the filters, or add someone not on Olready.</p>
          )}
        </Card>
        <Card>
          <h2 className="font-semibold">Someone not on Olready</h2>
          <p className="hint mt-1">If she picks them, the {n.category.toLowerCase()} desk can sign them up.</p>
          <form action={matchAdd} className="mt-3 space-y-2">
            <input type="hidden" name="need_id" value={id} />
            <Field label="Name">
              <input name="outside_name" className="input" required />
            </Field>
            <Field label="Phone">
              <input name="outside_phone" className="input" inputMode="tel" />
            </Field>
            <button className="btn btn-sm">Add to call list</button>
          </form>
        </Card>
      </div>
    </>
  );
}
