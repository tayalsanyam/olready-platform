import Link from 'next/link';
import { sql } from '@/lib/db';
import { requireRole } from '@/lib/auth';
import { formatInr } from '@/lib/catalog';
import { listDesks } from '@/lib/desks';
import { Card, Notice, PageTitle } from '@/components/ui';

export const metadata = { title: 'Desks and commission' };
type P = { searchParams: Promise<Record<string, string | string[]>> };

export default async function Desks({ searchParams }: P) {
  const q = await searchParams;
  await requireRole(['admin'], '/ops/desks');
  const desks = await listDesks(sql);
  const people = await sql<{ desk_id: number; names: string }[]>`
    select m.desk_id, string_agg(coalesce(nullif(p.full_name, ''), p.email), ', ' order by p.full_name) as names
    from mkt.desk_members m join mkt.profiles p on p.id = m.profile_id group by m.desk_id`;
  return (
    <>
      <PageTitle
        title="Desks and commission"
        sub="One desk per trade. Open a desk to change its people, call questions, lead stages, checks, targets, default commission and commission stages."
      />
      <Notice error={q.error} ok={q.ok} />
      <Card className="overflow-x-auto p-0" tabIndex={0} role="region" aria-label="Desks, scrolls sideways">
        <table className="data stack">
          <thead>
            <tr>
              <th>Desk</th>
              <th>Head</th>
              <th>Sales people</th>
              <th>Call questions</th>
              <th>Lead stages</th>
              <th>Vendors per lead</th>
              <th>Act within</th>
              <th>Commission</th>
              <th>Monthly target</th>
            </tr>
          </thead>
          <tbody>
            {desks.map((d) => (
              <tr key={d.id}>
                <td>
                  <Link href={`/ops/desks/${d.slug}/settings`} className="font-semibold underline-offset-4 hover:underline">
                    {d.plural_name || d.name}
                  </Link>
                </td>
                <td>{d.head_name ?? <span className="text-[var(--color-muted)]">Not set</span>}</td>
                <td>{people.find((p) => p.desk_id === d.id)?.names ?? <span className="text-[var(--color-muted)]">None yet</span>}</td>
                <td>{d.lead_questions.length}</td>
                <td>{d.lead_stages.map((s) => s.label).join(', ') || <span className="text-[var(--color-muted)]">None</span>}</td>
                <td>{d.unlock_cap}</td>
                <td>{d.sla_hours} h</td>
                <td>
                  {d.commission_pct}%<div className="text-xs text-[var(--color-muted)]">{d.commission_stages.map((s) => `${s.label} ${s.share_pct}%`).join(', ')}</div>
                </td>
                <td>
                  {[d.targets.signups ? `${d.targets.signups} sign-ups` : '', d.targets.plans_inr ? formatInr(d.targets.plans_inr) : ''].filter(Boolean).join(', ') || (
                    <span className="text-[var(--color-muted)]">Not set</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </>
  );
}
