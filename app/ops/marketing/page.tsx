import Link from 'next/link';
import { sql } from '@/lib/db';
import { requireRole } from '@/lib/auth';
import { formatInr } from '@/lib/catalog';
import { fmtDate } from '@/lib/dates';
import { monthRange } from '@/lib/desks';
import { CAPTURE_SOURCES } from '@/lib/captures';
import { mktSaveSpend } from '@/lib/actions/desks';
import { Card, Field, Notice, PageTitle, sp } from '@/components/ui';

export const metadata = { title: 'Marketing' };
type P = { searchParams: Promise<Record<string, string | string[]>> };

const SOURCE_LABEL: Record<string, string> = {
  website: 'Website request', instagram: 'Instagram', direct_request: 'Request to one vendor', shortlist: 'From a shortlist', ops: 'Added by the team',
  legacy: 'Earlier platform', meta: 'Meta lead form', import: 'Imported sheet',
};

export default async function Marketing({ searchParams }: P) {
  const q = await searchParams;
  await requireRole(['ops', 'admin', 'marketing'], '/ops/marketing');
  const m = monthRange(sp(q.month));
  const prev = monthRange(new Date(m.from.getTime() - 86400e3).toISOString().slice(0, 7));
  const next = monthRange(new Date(m.to.getTime() + 2 * 86400e3).toISOString().slice(0, 7));
  const [sources, captures, spend, banners, coupons, boosts] = await Promise.all([
    sql<{ source: string; campaign: string; leads: number; verified: number; booked: number; top: string | null }[]>`
      with m as (
        select l.id, l.source, coalesce(l.campaign, '') as campaign, l.status from mkt.leads l where l.created_at >= ${m.from} and l.created_at < ${m.to})
      select g.source, g.campaign, g.leads, g.verified, g.booked,
        (select c.name from m join mkt.lead_needs n on n.lead_id = m.id join mkt.categories c on c.id = n.category_id
          where m.source = g.source and m.campaign = g.campaign group by c.name order by count(*) desc limit 1) as top
      from (
        select m.source, m.campaign, count(*)::int as leads, count(*) filter (where m.status = 'verified')::int as verified,
          count(*) filter (where exists (select 1 from mkt.lead_needs n where n.lead_id = m.id and n.status = 'closed_booked'))::int as booked
        from m group by 1, 2) g
      order by g.leads desc`,
    sql<{ source: string; n: number; converted: number }[]>`
      select source, count(*)::int as n, count(*) filter (where lead_id is not null)::int as converted
      from mkt.captures where created_at >= ${m.from} and created_at < ${m.to} group by 1 order by 2 desc`.catch(() => []),
    sql<{ source: string; campaign: string; amount_inr: number }[]>`
      select source, campaign, amount_inr from mkt.campaign_spend where month = ${`${m.ym}-01`} order by source, campaign`,
    sql<{ id: string; headline: string; placement: string; month: string; status: string }[]>`
      select id, headline, placement, to_char(month, 'YYYY-MM-DD') as month, status from mkt.banners
      where status in ('approved', 'live', 'pending') and month >= date_trunc('month', current_date) order by month limit 10`.catch(() => []),
    sql<{ code: string; note: string; ends_at: Date | null; uses: number }[]>`
      select c.code, c.note, c.ends_at, (select count(*) from mkt.orders o where o.coupon_code = c.code and o.status = 'paid')::int as uses
      from mkt.coupons c where c.active and (c.ends_at is null or c.ends_at > now()) order by c.created_at desc limit 10`,
    sql<{ id: string; vendor: string; ends_on: string | null; visits: number }[]>`
      select b.id, v.business_name as vendor, to_char(b.ends_on, 'YYYY-MM-DD') as ends_on,
        (select count(*) from mkt.boost_visits bv where bv.boost_id = b.id)::int as visits
      from mkt.boosts b join mkt.vendors v on v.id = b.vendor_id where b.status = 'active' order by b.created_at desc limit 10`.catch(() => []),
  ]);
  const spendFor = (source: string, campaign: string) => spend.find((s) => s.source === source && s.campaign === campaign)?.amount_inr ?? null;
  const totalSpend = spend.reduce((a, s) => a + s.amount_inr, 0);
  const totalVerified = sources.reduce((a, s) => a + s.verified, 0);
  return (
    <>
      <PageTitle title="Marketing" sub="Where brides came from, what it cost, and what is running now. Spend is typed in; everything else is counted." />
      <Notice error={q.error} ok={q.ok} />
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Link href={`/ops/marketing?month=${prev.ym}`} className="btn btn-ghost btn-sm">
          {prev.label}
        </Link>
        <h2 className="text-lg font-semibold">{m.label}</h2>
        <Link href={`/ops/marketing?month=${next.ym}`} className="btn btn-ghost btn-sm">
          {next.label}
        </Link>
      </div>
      <div className="mb-4 grid gap-3 sm:grid-cols-4">
        <Card className="p-4"><p className="text-sm text-[var(--color-muted)]">Requests</p><p className="text-xl font-semibold">{sources.reduce((a, s) => a + s.leads, 0)}</p></Card>
        <Card className="p-4"><p className="text-sm text-[var(--color-muted)]">Verified brides</p><p className="text-xl font-semibold">{totalVerified}</p></Card>
        <Card className="p-4"><p className="text-sm text-[var(--color-muted)]">Spend entered</p><p className="text-xl font-semibold">{formatInr(totalSpend)}</p></Card>
        <Card className="p-4"><p className="text-sm text-[var(--color-muted)]">Cost per verified bride</p><p className="text-xl font-semibold">{totalSpend && totalVerified ? formatInr(Math.round(totalSpend / totalVerified)) : 'Not known'}</p></Card>
      </div>

      <Card className="overflow-x-auto p-0" tabIndex={0} role="region" aria-label="Sources, scrolls sideways">
        <h2 className="px-4 pt-4 font-semibold">Where brides came from</h2>
        {sources.length ? (
          <table className="data stack mt-2">
            <thead>
              <tr>
                <th>Source and campaign</th>
                <th>Spend</th>
                <th>Requests</th>
                <th>Verified</th>
                <th>Booked</th>
                <th>Cost per verified bride</th>
                <th>Most asked for</th>
              </tr>
            </thead>
            <tbody>
              {sources.map((s) => {
                const sp2 = spendFor(s.source, s.campaign);
                return (
                  <tr key={`${s.source}:${s.campaign}`}>
                    <td>
                      <b>{SOURCE_LABEL[s.source] ?? s.source}</b>
                      <div className="text-xs text-[var(--color-muted)]">{s.campaign || 'No campaign'}</div>
                    </td>
                    <td>{sp2 != null ? formatInr(sp2) : <span className="text-[var(--color-muted)]">Not entered</span>}</td>
                    <td>{s.leads}</td>
                    <td>{s.verified}</td>
                    <td>{s.booked}</td>
                    <td className="font-semibold">{sp2 && s.verified ? formatInr(Math.round(sp2 / s.verified)) : <span className="font-normal text-[var(--color-muted)]">No spend</span>}</td>
                    <td>{s.top ?? ''}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : (
          <p className="hint p-4">No requests this month.</p>
        )}
      </Card>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Card>
          <h2 className="font-semibold">Numbers left on the site</h2>
          {captures.length ? (
            <ul className="mt-2 divide-y divide-[var(--color-line)] text-sm">
              {captures.map((c) => (
                <li key={c.source} className="flex justify-between py-2">
                  <span>{CAPTURE_SOURCES[c.source as keyof typeof CAPTURE_SOURCES] ?? c.source}</span>
                  <span>
                    {c.n} left, {c.converted} became requests
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="hint mt-2">None this month.</p>
          )}
        </Card>
        <Card>
          <h2 className="font-semibold">Enter spend for {m.label}</h2>
          <form action={mktSaveSpend} className="mt-3 grid gap-3 sm:grid-cols-3">
            <input type="hidden" name="month" value={m.ym} />
            <input type="hidden" name="_back" value={`/ops/marketing?month=${m.ym}`} />
            <Field label="Source">
              <select name="source" className="input">
                {Object.entries(SOURCE_LABEL).map(([k, l]) => (
                  <option key={k} value={k}>
                    {l}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Campaign" hint="Exactly as it shows above">
              <input name="campaign" className="input" />
            </Field>
            <Field label="Spend, ₹">
              <input name="amount_inr" className="input" inputMode="numeric" required />
            </Field>
            <div className="sm:col-span-3">
              <button className="btn btn-sm">Save spend</button>
            </div>
          </form>
        </Card>
      </div>

      <Card className="mt-4">
        <h2 className="font-semibold">Running now</h2>
        <div className="mt-3 grid gap-4 md:grid-cols-3">
          <div>
            <h3 className="text-sm font-semibold">
              <Link href="/ops/promotions" className="underline">
                Promotions
              </Link>
            </h3>
            <ul className="mt-1 space-y-1 text-sm">
              {banners.map((b) => (
                <li key={b.id}>
                  {b.headline} <span className="text-[var(--color-muted)]">({b.status}, {fmtDate(b.month)})</span>
                </li>
              ))}
              {!banners.length ? <li className="text-[var(--color-muted)]">None</li> : null}
            </ul>
          </div>
          <div>
            <h3 className="text-sm font-semibold">
              <Link href="/ops/coupons" className="underline">
                Discount codes
              </Link>
            </h3>
            <ul className="mt-1 space-y-1 text-sm">
              {coupons.map((c) => (
                <li key={c.code}>
                  <b>{c.code}</b> {c.uses} used{c.ends_at ? `, until ${fmtDate(c.ends_at)}` : ''}
                </li>
              ))}
              {!coupons.length ? <li className="text-[var(--color-muted)]">None</li> : null}
            </ul>
          </div>
          <div>
            <h3 className="text-sm font-semibold">Boosts</h3>
            <ul className="mt-1 space-y-1 text-sm">
              {boosts.map((b) => (
                <li key={b.id}>
                  {b.vendor}: {b.visits} visits{b.ends_on ? `, until ${fmtDate(b.ends_on)}` : ''}
                </li>
              ))}
              {!boosts.length ? <li className="text-[var(--color-muted)]">None</li> : null}
            </ul>
          </div>
        </div>
        <p className="hint mt-3">
          Email and WhatsApp broadcasts are in <Link href="/ops/emails" className="underline">Email</Link>; content is under Content in the menu.
        </p>
      </Card>
    </>
  );
}
