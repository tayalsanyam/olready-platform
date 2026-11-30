import Link from 'next/link';
import { sql } from '@/lib/db';
import { requireRole } from '@/lib/auth';
import { formatInr } from '@/lib/catalog';
import { gatewayStates } from '@/lib/payments';
import { opsActivateSub, opsMarkPaid, opsSavePack, opsToggleGateway } from '@/lib/actions/ops';
import { Badge, Card, Notice, PageTitle, sp } from '@/components/ui';
import { commissionDue, commissionTotals } from '@/lib/commission';
import { creditsOwed } from '@/lib/matching';
import { payMarkReceived, paySettleOwed, payWaive } from '@/lib/actions/desks';
import { fmtDate, fmtDateTime, fmtDay, fmtLongDate } from '@/lib/dates';

export const metadata = { title: 'Payments' };
type P = { searchParams: Promise<Record<string, string | string[]>> };

export default async function OpsPayments({ searchParams }: P) {
  const q = await searchParams;
  const me = await requireRole(['ops', 'admin', 'accounts']);
  const admin = me.role === 'admin';
  const tab = (['plans', 'commission', 'waiting', 'owed'] as const).find((t) => t === sp(q.tab)) ?? 'plans';
  const totals = await commissionTotals(sql);
  const [owedCount] = await sql<{ n: number }[]>`select count(*)::int as n from mkt.unlocks where credit_owed and not refunded`;
  const tabs = (
    <nav aria-label="Payments" className="mb-4 flex flex-wrap gap-x-1 border-b border-[var(--color-line)]">
      {([
        ['plans', 'Plans and transfers', null],
        ['commission', 'Commission due', totals.due_n],
        ['waiting', 'Waiting for receipts', null],
        ['owed', 'Matches to settle', owedCount.n],
      ] as const).map(([t, label, n]) => (
        <Link key={t} href={`/ops/payments${t === 'plans' ? '' : `?tab=${t}`}`} aria-current={tab === t ? 'page' : undefined}
          className={`-mb-px px-3 py-2 text-sm ${tab === t ? 'border-b-2 border-[var(--color-pink)] font-semibold' : 'text-[var(--color-muted)] hover:text-[var(--color-ink)]'}`}>
          {label} {n ? <span className="text-[var(--color-muted)]">{n}</span> : null}
        </Link>
      ))}
    </nav>
  );
  if (tab !== 'plans') return <Commission />;
  const [gateways, subs, transfers, packs, recent] = await Promise.all([
    gatewayStates(sql),
    sql<{ id: string; vendor: string; pack: string; amount_inr: number; created_at: Date }[]>`
      select s.id, v.business_name as vendor, p.name as pack, coalesce(o.amount_inr, p.price_inr) as amount_inr, s.created_at
      from mkt.vendor_subscriptions s join mkt.vendors v on v.id = s.vendor_id join mkt.packs p on p.id = s.pack_id
      left join mkt.orders o on o.id = s.order_id where s.status = 'pending_contract' order by s.created_at`,
    sql<{ id: string; vendor: string; pack: string; amount_inr: number; created_at: Date }[]>`
      select o.id, coalesce(v.business_name, pr.full_name) as vendor, coalesce(p.name, s.name, 'Ads wallet ₹' || o.wallet_topup_inr) as pack, o.amount_inr, o.created_at
      from mkt.orders o left join mkt.vendors v on v.id = o.vendor_id left join mkt.packs p on p.id = o.pack_id
      left join mkt.services s on s.code = o.service_code join mkt.profiles pr on pr.id = o.profile_id
      where o.status = 'created' and o.gateway = 'manual' order by o.created_at`,
    sql<{ id: number; code: string; name: string; kind: string; credits: number; price_inr: number; validity_days: number | null; active: boolean; description: string }[]>`
      select id, code, name, kind, credits, price_inr, validity_days, active, description from mkt.packs order by sort`,
    sql<{ id: string; vendor: string; pack: string; amount_inr: number; gateway: string; status: string; created_at: Date }[]>`
      select o.id, coalesce(v.business_name, pr.full_name) as vendor, coalesce(p.name, s.name, 'Ads wallet ₹' || o.wallet_topup_inr) as pack, o.amount_inr, o.gateway, o.status, o.created_at
      from mkt.orders o left join mkt.vendors v on v.id = o.vendor_id left join mkt.packs p on p.id = o.pack_id
      left join mkt.services s on s.code = o.service_code join mkt.profiles pr on pr.id = o.profile_id
      order by o.created_at desc limit 50`,
  ]);
  return (
    <>
      <PageTitle title="Payments" sub="Plans activate once the signed contract is uploaded; the tax invoice is issued on payment. Top-ups credit on payment." />
      <Notice error={q.error} ok={q.ok} />
      {tabs}
      <div className="grid gap-5 lg:grid-cols-2">
        <Card>
          <h2 className="font-semibold">Plans waiting for the signed contract</h2>
          {subs.length ? (
            <ul className="mt-2 space-y-3">
              {subs.map((s) => (
                <li key={s.id} className="rounded-lg border border-[var(--color-line)] p-3">
                  <div className="text-sm">
                    <b>{s.vendor}</b> · {s.pack} · {formatInr(s.amount_inr)}
                  </div>
                  <form action={opsActivateSub} className="mt-2 grid gap-2">
                    <input type="hidden" name="sub_id" value={s.id} />
                    <input name="invoice_url" className="input" placeholder="Invoice link (leave empty to use our own tax invoice)" />
                    <input name="contract_url" required className="input" placeholder="Signed contract link" />
                    <button className="btn btn-sm justify-self-start">Activate plan</button>
                  </form>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-1 text-sm text-[var(--color-muted)]">None.</p>
          )}
        </Card>
        <Card>
          <h2 className="font-semibold">Bank transfers to confirm</h2>
          {transfers.length ? (
            <ul className="mt-2 space-y-2">
              {transfers.map((t) => (
                <li key={t.id}>
                  <form action={opsMarkPaid} className="flex flex-wrap items-center gap-2 text-sm">
                    <input type="hidden" name="order_id" value={t.id} />
                    <span className="flex-1">
                      <b>{t.vendor}</b> · {t.pack} · {formatInr(t.amount_inr)} · <span className="font-mono">{t.id.slice(0, 8).toUpperCase()}</span>
                    </span>
                    <input name="reference" required className="input w-40 py-1" placeholder="Bank ref" />
                    <button className="btn btn-sm">Mark paid</button>
                  </form>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-1 text-sm text-[var(--color-muted)]">None.</p>
          )}
        </Card>
        <Card>
          <h2 className="font-semibold">Payment methods</h2>
          <ul className="mt-2 divide-y divide-[var(--color-line)] text-sm">
            {gateways.map((g) => (
              <li key={g.gateway} className="flex items-center justify-between gap-2 py-2">
                <span>
                  {g.gateway} {g.configured ? null : <Badge tone="warn">keys missing</Badge>}
                </span>
                {admin ? (
                  <form action={opsToggleGateway}>
                    <input type="hidden" name="gateway" value={g.gateway} />
                    <input type="hidden" name="enabled" value={g.enabled ? '0' : '1'} />
                    <button className={`btn btn-sm ${g.enabled ? '' : 'btn-ghost'}`}>{g.enabled ? 'On' : 'Off'}</button>
                  </form>
                ) : (
                  <Badge tone={g.enabled ? 'ok' : 'plain'}>{g.enabled ? 'on' : 'off'}</Badge>
                )}
              </li>
            ))}
          </ul>
          <p className="hint mt-2">When a method is off, vendors see it as temporarily unavailable.</p>
        </Card>
        <Card className="overflow-x-auto" tabIndex={0} role="region" aria-label="Table, scrolls sideways">
          <h2 className="font-semibold">Recent orders</h2>
          <table className="data stack mt-2">
            <tbody>
              {recent.map((o) => (
                <tr key={o.id}>
                  <td>{fmtDate(o.created_at)}</td>
                  <td>{o.vendor}</td>
                  <td>{o.pack}</td>
                  <td>{formatInr(o.amount_inr)}</td>
                  <td>{o.gateway}</td>
                  <td>
                    <Link className="underline" href={`/ops/orders/${o.id}`}>
                      {o.status}
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      </div>
      {admin ? (
        <Card className="mt-5 overflow-x-auto" tabIndex={0} role="region" aria-label="Table, scrolls sideways">
          <h2 className="font-semibold">Packs</h2>
          <p className="hint">
            Prices include GST and apply to new purchases only. Pro, Phoenix and Privy prices here are also the prices the sales
            site shows and charges; it picks up a change within a few minutes.
          </p>
          <div className="mt-2 space-y-2">
            {packs.map((p) => (
              <form key={p.id} action={opsSavePack} className="grid items-center gap-2 sm:grid-cols-[1fr_90px_110px_100px_2fr_70px_auto]">
                <input type="hidden" name="pack_id" value={p.id} />
                <input name="name" className="input py-1" defaultValue={p.name} aria-label="Name" />
                <input name="credits" className="input py-1" defaultValue={p.credits} aria-label="Credits" />
                <input name="price_inr" className="input py-1" defaultValue={p.price_inr} aria-label="Price ₹" />
                <input name="validity_days" className="input py-1" defaultValue={p.validity_days ?? ''} placeholder="days" aria-label="Validity days" />
                <input name="description" className="input py-1" defaultValue={p.description} aria-label="Description" />
                <label className="flex items-center gap-1 text-sm">
                  <input type="checkbox" name="active" defaultChecked={p.active} /> on
                </label>
                <button className="btn btn-ghost btn-sm">Save</button>
              </form>
            ))}
          </div>
        </Card>
      ) : null}
    </>
  );

  async function Commission() {
    const rows = tab === 'owed' ? [] : await commissionDue(sql, { waiting: tab === 'waiting' });
    const owed = tab === 'owed' ? await creditsOwed(sql) : [];
    const back = `/ops/payments?tab=${tab}`;
    return (
      <>
        <PageTitle title="Payments" sub="Commission from Olready Assured vendors falls due when they share the receipt for a stage. Rates and stages are set per desk and per vendor." />
        <Notice error={q.error} ok={q.ok} />
        {tabs}
        <div className="mb-4 grid gap-3 sm:grid-cols-3">
          <Card className="p-4"><p className="text-sm text-[var(--color-muted)]">Commission due</p><p className="text-xl font-semibold">{formatInr(totals.due)}</p><p className="hint">{totals.due_n} stages</p></Card>
          <Card className="p-4"><p className="text-sm text-[var(--color-muted)]">Overdue</p><p className="text-xl font-semibold text-[var(--color-bad)]">{formatInr(totals.overdue)}</p><p className="hint">{totals.overdue_n} stages</p></Card>
          <Card className="p-4"><p className="text-sm text-[var(--color-muted)]">Received this month</p><p className="text-xl font-semibold">{formatInr(totals.received_month)}</p></Card>
        </div>
        {tab === 'owed' ? (
          <Card className="overflow-x-auto p-0" tabIndex={0} role="region" aria-label="Matches to settle, scrolls sideways">
            {owed.length ? (
              <table className="data stack">
                <thead><tr><th>Vendor</th><th>Bride</th><th>Trade</th><th>Credits owed</th><th>Matched</th><th /></tr></thead>
                <tbody>
                  {owed.map((o) => (
                    <tr key={o.id}>
                      <td><Link href={`/ops/vendors/${o.vendor_id}`} className="font-semibold underline-offset-4 hover:underline">{o.vendor}</Link></td>
                      <td>{o.bride}</td><td>{o.category}</td><td>{o.cost}</td><td>{fmtDate(o.created_at)}</td>
                      <td><form action={paySettleOwed}><input type="hidden" name="unlock_id" value={o.id} /><button className="btn btn-ghost btn-sm">Mark settled</button></form></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : <p className="hint p-4">Nothing to settle. These are matches where the vendor had no credits left when the bride said yes.</p>}
          </Card>
        ) : (
          <Card className="overflow-x-auto p-0" tabIndex={0} role="region" aria-label="Commission, scrolls sideways">
            {rows.length ? (
              <table className="data stack">
                <thead><tr><th>Vendor</th><th>Desk</th><th>Bride and stage</th><th>Receipt</th><th>Commission</th><th>{tab === 'waiting' ? 'Status' : 'Due'}</th><th>Accounts contact</th><th /></tr></thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id}>
                      <td><Link href={`/ops/vendors/${r.vendor_id}#bookings`} className="font-semibold underline-offset-4 hover:underline">{r.vendor}</Link></td>
                      <td>{r.desk}</td>
                      <td>{r.bride_name}, {r.stage_label}</td>
                      <td>{r.receipt_inr ? `${formatInr(r.receipt_inr)} on ${fmtDate(r.receipt_on)}` : <span className="text-[var(--color-muted)]">Not shared</span>}</td>
                      <td className="font-semibold">{formatInr(r.amount_inr)}</td>
                      <td className={r.overdue ? 'font-semibold text-[var(--color-bad)]' : ''}>{tab === 'waiting' ? 'Waiting for receipt' : `${r.overdue ? 'Overdue since ' : ''}${fmtDate(r.due_on)}`}</td>
                      <td>{r.accounts_contact ?? <span className="text-[var(--color-muted)]">No contact saved</span>}</td>
                      <td>
                        {tab === 'commission' ? (
                          <details>
                            <summary className="cursor-pointer text-sm underline">Mark received</summary>
                            <form action={payMarkReceived} className="mt-2 flex flex-wrap gap-2">
                              <input type="hidden" name="item_id" value={r.id} />
                              <input type="hidden" name="_back" value={back} />
                              <input name="amount_inr" className="input w-28 py-1" defaultValue={r.amount_inr} inputMode="numeric" aria-label="Amount received" />
                              <input name="ref" className="input w-36 py-1" placeholder="UTR or reference" aria-label="Reference" />
                              <button className="btn btn-sm">Save</button>
                            </form>
                            {me.role === 'admin' || me.role === 'accounts' ? (
                              <form action={payWaive} className="mt-2 flex flex-wrap gap-2">
                                <input type="hidden" name="item_id" value={r.id} />
                                <input type="hidden" name="_back" value={back} />
                                <input name="reason" className="input w-40 py-1" placeholder="Why waive it" aria-label="Reason" />
                                <button className="btn btn-ghost btn-sm">Waive</button>
                              </form>
                            ) : null}
                          </details>
                        ) : (
                          <Link href={`/ops/vendors/${r.vendor_id}#bookings`} className="text-sm underline">Add receipt</Link>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : <p className="hint p-4">{tab === 'waiting' ? 'No stages waiting for a receipt.' : 'No commission due.'}</p>}
          </Card>
        )}
      </>
    );
  }
}
