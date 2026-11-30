import type { Db } from './db';

/** What one person should do today: their vendor follow-ups and the needs they own that want action. */
export async function myDay(db: Db, profileId: string) {
  const [followUps, needs] = await Promise.all([
    db<{ id: string; business_name: string; desk: string; slug: string; next_follow_up_at: Date; late: boolean }[]>`
      select v.id, v.business_name, c.plural_name as desk, c.slug, v.next_follow_up_at,
        v.next_follow_up_at < now() - interval '1 hour' as late
      from mkt.vendors v join mkt.categories c on c.id = v.category_id
      where v.sales_owner_id = ${profileId} and v.next_follow_up_at < date_trunc('day', now() at time zone 'Asia/Kolkata') + interval '1 day'
      order by v.next_follow_up_at limit 50`,
    db<{ id: string; bride_name: string; desk: string; slug: string; next_action: string; next_action_at: Date | null; late: boolean }[]>`
      select n.id, l.bride_name, c.plural_name as desk, c.slug, n.next_action, n.next_action_at, n.next_action_at < now() as late
      from mkt.lead_needs n join mkt.leads l on l.id = n.lead_id join mkt.categories c on c.id = n.category_id
      where n.owner_profile_id = ${profileId} and n.status in ('open', 'capped')
        and (n.next_action_at is null or n.next_action_at < date_trunc('day', now() at time zone 'Asia/Kolkata') + interval '1 day')
      order by n.next_action_at nulls first limit 50`,
  ]);
  return { followUps, needs };
}

export type DeskSummary = {
  slug: string; name: string; head: string | null; people: number; vendors: number; live: number; on_plan: number; prospects: number;
  overdue_follow_ups: number; open_needs: number; waiting_needs: number; signed_month: number; sold_month: number;
};

/** One line per desk for the admin's company view. */
export async function companyDesks(db: Db) {
  return db<DeskSummary[]>`
    select c.slug, c.plural_name as name, h.full_name as head,
      ((select count(*) from mkt.desk_members m where m.desk_id = d.id) + case when d.head_profile_id is null then 0 else 1 end)::int as people,
      (select count(*) from mkt.vendors v where v.category_id = c.id)::int as vendors,
      (select count(*) from mkt.vendors v where v.category_id = c.id and v.status = 'live')::int as live,
      (select count(distinct s.vendor_id) from mkt.vendor_subscriptions s join mkt.vendors v on v.id = s.vendor_id
        where v.category_id = c.id and s.status = 'active' and (s.ends_at is null or s.ends_at > now()))::int as on_plan,
      (select count(*) from mkt.vendors v where v.category_id = c.id and v.status = 'draft')::int as prospects,
      (select count(*) from mkt.vendors v where v.category_id = c.id and v.next_follow_up_at < now())::int as overdue_follow_ups,
      (select count(*) from mkt.lead_needs n join mkt.leads l on l.id = n.lead_id where n.category_id = c.id and l.status = 'verified' and n.status in ('open', 'capped'))::int as open_needs,
      (select count(*) from mkt.lead_needs n join mkt.leads l on l.id = n.lead_id where n.category_id = c.id and l.status = 'verified' and n.status = 'open'
        and n.desk_stage is null and n.matching_at is null and l.verified_at < now() - make_interval(hours => d.sla_hours))::int as waiting_needs,
      (select count(*) from mkt.vendors v join mkt.profiles o on o.id = v.owner_profile_id
        where v.category_id = c.id and o.created_at >= date_trunc('month', now() at time zone 'Asia/Kolkata'))::int as signed_month,
      (select coalesce(sum(o.amount_inr), 0) from mkt.orders o join mkt.vendors v on v.id = o.vendor_id
        where v.category_id = c.id and o.status = 'paid' and o.paid_at >= date_trunc('month', now() at time zone 'Asia/Kolkata'))::int as sold_month
    from mkt.desks d join mkt.categories c on c.id = d.category_id left join mkt.profiles h on h.id = d.head_profile_id
    where c.active order by c.sort, c.name`;
}
