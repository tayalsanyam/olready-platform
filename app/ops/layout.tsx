import { openCaptureCount } from '@/lib/captures';
import { openErrorCount } from '@/lib/errors';
import { requireStaff, type Role } from '@/lib/auth';
import { sql } from '@/lib/db';
import { visibleDesks } from '@/lib/desks';
import { OpsNav, type OpsGroup } from './OpsNav';

export const dynamic = 'force-dynamic';
export const metadata = { title: { default: 'Ops', template: '%s | Ops' }, robots: { index: false } };

const ROLE_NAME: Record<string, string> = {
  admin: 'Admin', ops: 'Operations', content: 'Content', rm: 'Relationship manager', sales: 'Sales', accounts: 'Accounts', marketing: 'Marketing',
};

/** Ops as departments: your day, the trade desks you work on, leads, money, marketing, then admin. */
export default async function OpsLayout({ children }: { children: React.ReactNode }) {
  const p = await requireStaff();
  const is = (...roles: Role[]) => roles.includes(p.role);
  const ops = is('ops', 'admin');
  const admin = is('admin');
  const desks = await visibleDesks(sql, p);
  // Per desk: vendors to follow up today plus verified needs nobody has picked up. Sales people count their own.
  const deskCounts = desks.length
    ? await sql<{ category_id: number; n: number }[]>`
        select c.id as category_id,
          (select count(*) from mkt.vendors v where v.category_id = c.id and v.next_follow_up_at < date_trunc('day', now() at time zone 'Asia/Kolkata') + interval '1 day'
             ${p.role === 'sales' ? sql`and v.sales_owner_id = ${p.id}` : sql``})::int
          + (select count(*) from mkt.lead_needs n join mkt.leads l on l.id = n.lead_id
             where n.category_id = c.id and l.status = 'verified' and n.status = 'open' and n.desk_stage is null and n.matching_at is null
             ${p.role === 'sales' ? sql`and (n.owner_profile_id is null or n.owner_profile_id = ${p.id})` : sql``})::int as n
        from mkt.categories c where c.id = any(${desks.map((d) => d.category_id)})`
    : [];
  const countFor = (id: number) => deskCounts.find((d) => d.category_id === id)?.n ?? 0;
  const [c] = ops
    ? await sql<{ leads: number; capped: number; vendors: number; transfers: number; flagged: number; reviews: number; banners: number; rm: number; weddings: number; matching: number; commission: number }[]>`
        select
          (select count(*) from mkt.leads where status in ('new','verifying'))::int as leads,
          (select count(*) from mkt.lead_needs where status = 'capped' and reopen_rounds < 2)::int as capped,
          (select count(*) from mkt.vendors where status = 'pending_review')::int + (select count(*) from mkt.vendor_claims where status = 'submitted')::int as vendors,
          (select count(*) from mkt.orders where status = 'created' and gateway = 'manual')::int as transfers,
          (select count(*) from mkt.messages where review_status = 'flagged')::int as flagged,
          (select count(*) from mkt.reviews where status = 'pending')::int + (select count(*) from mkt.review_disputes where status in ('open','proof_submitted'))::int as reviews,
          (select count(*) from mkt.banners where status = 'pending')::int as banners,
          (select count(*) from mkt.rm_engagements where status = 'pending_approval')::int as rm,
          (select count(*) from mkt.real_weddings where status = 'submitted')::int as weddings,
          (select count(*) from mkt.lead_needs where matching_at is not null and status = 'open')::int as matching,
          (select count(*) from mkt.commission_items where status = 'due' and due_on < current_date)::int as commission`
    : [null];
  const [money] = is('accounts')
    ? await sql<{ transfers: number; commission: number }[]>`
        select (select count(*) from mkt.orders where status = 'created' and gateway = 'manual')::int as transfers,
          (select count(*) from mkt.commission_items where status = 'due' and due_on < current_date)::int as commission`
    : [null];
  const errors = ops ? await openErrorCount(sql) : 0;
  const captures = ops ? await openCaptureCount(sql) : 0;
  const groups: OpsGroup[] = [
    { title: 'Home', items: [{ href: '/ops', label: 'My day' }] },
    ...(desks.length
      ? [{ title: 'Trade desks', items: desks.map((d) => ({ href: `/ops/desks/${d.slug}`, label: d.plural_name || d.name, count: countFor(d.category_id) })) }]
      : []),
    ...(ops || is('rm')
      ? [
          {
            title: 'Leads',
            items: [
              ...(ops
                ? [
                    { href: '/ops/leads', label: 'Lead desk', count: (c?.leads ?? 0) + (c?.capped ?? 0) + captures },
                    { href: '/ops/matching', label: 'Offline matching', count: c?.matching },
                  ]
                : []),
              { href: '/ops/rm', label: p.role === 'rm' ? 'My brides' : 'Relationship managers', count: c?.rm },
            ],
          },
        ]
      : []),
    ...(ops || is('accounts', 'marketing')
      ? [
          {
            title: 'Money and marketing',
            items: [
              ...(ops || is('accounts')
                ? [{ href: '/ops/payments', label: 'Payments', count: ((c ?? money)?.transfers ?? 0) + ((c ?? money)?.commission ?? 0) }]
                : []),
              ...(ops || is('marketing')
                ? [
                    { href: '/ops/marketing', label: 'Marketing' },
                    { href: '/ops/promotions', label: 'Promotions', count: c?.banners },
                    { href: '/ops/coupons', label: 'Discount codes' },
                    { href: '/ops/emails', label: 'Email' },
                  ]
                : []),
              ...(ops ? [{ href: '/ops/whatsapp', label: 'WhatsApp' }] : []),
            ],
          },
        ]
      : []),
    ...(ops || is('content', 'marketing')
      ? [
          {
            title: 'Content',
            items: [
              { href: '/ops/content', label: 'Real weddings', count: c?.weddings },
              { href: '/ops/articles', label: 'Articles' },
              { href: '/ops/collections', label: 'Collections' },
              { href: '/ops/classes', label: 'Classes' },
            ],
          },
        ]
      : []),
    ...(ops
      ? [
          {
            title: 'Admin',
            items: [
              { href: '/ops/vendors', label: 'All vendors', count: c?.vendors },
              { href: '/ops/reviews', label: 'Reviews', count: c?.reviews },
              { href: '/ops/moderation', label: 'Moderation', count: c?.flagged },
              ...(admin ? [{ href: '/ops/desks', label: 'Desks and commission' }] : []),
              { href: '/ops/data', label: 'Data' },
              { href: '/ops/assistant', label: 'Ask the data' },
              { href: '/ops/bride-ai', label: 'Ask Olready' },
              ...(admin ? [{ href: '/ops/catalog', label: 'Categories' }] : []),
              { href: '/ops/places', label: 'Places' },
              { href: '/ops/errors', label: 'Errors', count: errors },
              ...(admin
                ? [
                    { href: '/ops/staff', label: 'Staff' },
                    { href: '/ops/settings', label: 'Settings' },
                  ]
                : []),
            ],
          },
        ]
      : []),
    { title: 'You', items: [{ href: '/mfa?next=/ops', label: 'My authenticator' }] },
  ];
  return (
    <div className="ops-shell -mt-6 bg-[#f5f4f6] pb-10 pt-6">
      <div className="mx-auto max-w-[1480px] px-4 lg:grid lg:grid-cols-[14.5rem_minmax(0,1fr)] lg:gap-6">
        <OpsNav groups={groups} who={`${p.full_name || p.email} · ${ROLE_NAME[p.role] ?? p.role}`} />
        <div className="min-w-0">{children}</div>
      </div>
    </div>
  );
}
