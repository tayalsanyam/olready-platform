import Link from 'next/link';
import { sql } from '@/lib/db';
import { formatInr } from '@/lib/catalog';
import { fmtDate, fmtDateTime } from '@/lib/dates';
import { companyDesks, myDay } from '@/lib/myDay';
import { Card } from '@/components/ui';

/** The person's own list for today: vendors to follow up, needs to move. */
export async function MyDay({ profileId }: { profileId: string }) {
  const { followUps, needs } = await myDay(sql, profileId);
  if (!followUps.length && !needs.length) return null;
  return (
    <div className="mb-5 grid gap-4 lg:grid-cols-2">
      <Card>
        <h2 className="font-semibold">My follow-ups today</h2>
        {followUps.length ? (
          <ul className="mt-2 divide-y divide-[var(--color-line)] text-sm">
            {followUps.map((f) => (
              <li key={f.id} className="flex justify-between gap-3 py-2">
                <span>
                  <Link href={`/ops/vendors/${f.id}`} className="font-semibold underline-offset-4 hover:underline">
                    {f.business_name}
                  </Link>{' '}
                  <span className="text-[var(--color-muted)]">{f.desk}</span>
                </span>
                <span className={f.late ? 'font-semibold text-[var(--color-bad)]' : ''}>{fmtDate(f.next_follow_up_at)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="hint mt-2">None due.</p>
        )}
      </Card>
      <Card>
        <h2 className="font-semibold">My leads to move</h2>
        {needs.length ? (
          <ul className="mt-2 divide-y divide-[var(--color-line)] text-sm">
            {needs.map((n) => (
              <li key={n.id} className="flex justify-between gap-3 py-2">
                <span>
                  <Link href={`/ops/desks/${n.slug}?tab=leads&need=${n.id}#need`} className="font-semibold underline-offset-4 hover:underline">
                    {n.bride_name}
                  </Link>{' '}
                  <span className="text-[var(--color-muted)]">
                    {n.desk}
                    {n.next_action ? `: ${n.next_action}` : ''}
                  </span>
                </span>
                <span className={n.late ? 'font-semibold text-[var(--color-bad)]' : ''}>{n.next_action_at ? fmtDateTime(n.next_action_at) : 'No next step set'}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="hint mt-2">None waiting.</p>
        )}
      </Card>
    </div>
  );
}

/** For admins: every desk on one line. */
export async function CompanyDesks() {
  const rows = await companyDesks(sql);
  return (
    <Card className="mb-5 overflow-x-auto p-0" tabIndex={0} role="region" aria-label="Desks, scrolls sideways">
      <h2 className="px-4 pt-4 font-semibold">Desks</h2>
      <table className="data stack mt-2">
        <thead>
          <tr>
            <th>Desk</th>
            <th>People</th>
            <th>Vendors</th>
            <th>Live</th>
            <th>On a plan</th>
            <th>Prospects</th>
            <th>Follow-ups overdue</th>
            <th>Open leads</th>
            <th>Leads nobody picked up</th>
            <th>Signed up this month</th>
            <th>Sold this month</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((d) => (
            <tr key={d.slug}>
              <td>
                <Link href={`/ops/desks/${d.slug}`} className="font-semibold underline-offset-4 hover:underline">
                  {d.name}
                </Link>
                <div className="text-xs text-[var(--color-muted)]">{d.head ? `Head: ${d.head}` : 'No head'}</div>
              </td>
              <td>{d.people}</td>
              <td>{d.vendors}</td>
              <td>{d.live}</td>
              <td>{d.on_plan}</td>
              <td>{d.prospects}</td>
              <td className={d.overdue_follow_ups ? 'font-semibold text-[var(--color-bad)]' : ''}>{d.overdue_follow_ups}</td>
              <td>{d.open_needs}</td>
              <td className={d.waiting_needs ? 'font-semibold text-[var(--color-bad)]' : ''}>{d.waiting_needs}</td>
              <td>{d.signed_month}</td>
              <td>{formatInr(d.sold_month)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}
