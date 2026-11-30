import Link from 'next/link';
import { sql } from '@/lib/db';
import { requireRole } from '@/lib/auth';
import { formatInr } from '@/lib/catalog';
import { fmtDate } from '@/lib/dates';
import { MATCH_TABS, matchNeeds, type MatchTab } from '@/lib/matching';
import { Badge, Card, Empty, Notice, PageTitle, sp } from '@/components/ui';

export const metadata = { title: 'Offline matching' };
type P = { searchParams: Promise<Record<string, string | string[]>> };

export default async function Matching({ searchParams }: P) {
  const q = await searchParams;
  await requireRole(['ops', 'admin'], '/ops/matching');
  const tab = (Object.keys(MATCH_TABS) as MatchTab[]).find((t) => t === sp(q.tab)) ?? 'waiting';
  const all = await matchNeeds(sql, 'all');
  const count = (t: MatchTab) =>
    all.filter((r) => (t === 'all' ? true : t === 'waiting' ? !r.sent_at : t === 'sent' ? Boolean(r.sent_at) && r.answered < r.shortlisted : r.answered > 0)).length;
  const rows = all.filter((r) => (tab === 'all' ? true : tab === 'waiting' ? !r.sent_at : tab === 'sent' ? Boolean(r.sent_at) && r.answered < r.shortlisted : r.answered > 0));
  return (
    <>
      <PageTitle
        title="Offline matching"
        sub="We find the vendors, call them and send her a shortlist. For brides with a relationship manager, needs nobody opened in two days, towns with few paying vendors, and anything a desk sends here."
      />
      <Notice error={q.error} ok={q.ok} />
      <nav aria-label="Matching" className="mb-3 flex flex-wrap gap-x-1 border-b border-[var(--color-line)]">
        {(Object.keys(MATCH_TABS) as MatchTab[]).map((t) => (
          <Link
            key={t}
            href={`/ops/matching${t === 'waiting' ? '' : `?tab=${t}`}`}
            aria-current={tab === t ? 'page' : undefined}
            className={`-mb-px px-3 py-2 text-sm ${tab === t ? 'border-b-2 border-[var(--color-pink)] font-semibold' : 'text-[var(--color-muted)] hover:text-[var(--color-ink)]'}`}
          >
            {MATCH_TABS[t]} <span className="text-[var(--color-muted)]">{count(t)}</span>
          </Link>
        ))}
      </nav>
      {rows.length ? (
        <Card className="overflow-x-auto p-0" tabIndex={0} role="region" aria-label="Needs to match, scrolls sideways">
          <table className="data stack">
            <thead>
              <tr>
                <th>Bride</th>
                <th>Needs</th>
                <th>Date and town</th>
                <th>Budget</th>
                <th>Why matching</th>
                <th>Progress</th>
                <th>Owner</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>
                    <Link href={`/ops/matching/${r.id}`} className="font-semibold underline-offset-4 hover:underline">
                      {r.bride_name}
                    </Link>
                  </td>
                  <td>{r.category}</td>
                  <td>
                    {r.event_date ? fmtDate(r.event_date) : 'No date'}, {r.city}
                  </td>
                  <td>{r.budget_inr ? formatInr(r.budget_inr) : <span className="text-[var(--color-muted)]">Not said</span>}</td>
                  <td>
                    <Badge tone={r.matching_at ? 'gold' : 'plain'}>{r.reason}</Badge>
                  </td>
                  <td>
                    {r.sent_at
                      ? `${r.shortlisted} sent, ${r.yes} yes, ${r.answered - r.yes} no`
                      : r.candidates
                        ? `${r.candidates} on the list, ${r.available} free, ${r.shortlisted} shortlisted`
                        : 'Not started'}
                  </td>
                  <td>{r.owner_name ?? <span className="text-[var(--color-muted)]">No owner</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      ) : (
        <Empty title="Nothing to match here" art={null}>
          Needs appear here on their own when they qualify, or when a desk sends one.
        </Empty>
      )}
    </>
  );
}
