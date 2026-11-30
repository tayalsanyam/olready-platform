import Link from 'next/link';
import { notFound } from 'next/navigation';
import { sql } from '@/lib/db';
import { requireRole } from '@/lib/auth';
import { deskBySlug, deskMembers } from '@/lib/desks';
import { CommissionStagesInput } from '@/components/CommissionStagesInput';
import { adminDeskMember, adminSaveDesk } from '@/lib/actions/desks';
import { Card, Field, Notice, PageTitle } from '@/components/ui';

export const metadata = { title: 'Desk settings' };
type P = { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string | string[]>> };

export default async function DeskSettings({ params, searchParams }: P) {
  const [{ slug }, q] = await Promise.all([params, searchParams]);
  await requireRole(['admin'], `/ops/desks/${slug}/settings`);
  const desk = await deskBySlug(sql, slug);
  if (!desk) notFound();
  const members = await deskMembers(sql, desk.id);
  const staff = await sql<{ id: string; name: string; role: string }[]>`
    select id, coalesce(nullif(full_name, ''), email) as name, role from mkt.profiles where role in ('sales', 'ops', 'admin') order by role, full_name`;
  const t = desk.targets;
  return (
    <>
      <PageTitle
        title={`${desk.plural_name} desk settings`}
        sub="Every value here can be changed. Changes apply from now: needs keep the stage they are in if it still exists, and bookings keep the commission agreed when they were recorded."
        action={
          <Link href={`/ops/desks/${slug}`} className="btn btn-ghost btn-sm">
            Open the desk
          </Link>
        }
      />
      <Notice error={q.error} ok={q.ok} />

      <Card id="people" className="mb-4">
        <h2 className="font-semibold">People</h2>
        <p className="hint mt-1">Sales people see only the desks they are on. The head is set below with the other settings.</p>
        <ul className="mt-3 divide-y divide-[var(--color-line)] text-sm">
          {members.map((m) => (
            <li key={m.profile_id} className="flex items-center justify-between gap-3 py-2">
              <span>
                <b>{m.full_name || m.email}</b> <span className="text-[var(--color-muted)]">{m.head ? 'Desk head' : m.role === 'sales' ? 'Sales' : m.role === 'ops' ? 'Ops' : 'Admin'}</span>
              </span>
              {!m.head ? (
                <form action={adminDeskMember}>
                  <input type="hidden" name="desk" value={slug} />
                  <input type="hidden" name="profile_id" value={m.profile_id} />
                  <input type="hidden" name="op" value="remove" />
                  <button className="btn btn-ghost btn-sm">Remove</button>
                </form>
              ) : null}
            </li>
          ))}
          {!members.length ? <li className="py-2 text-[var(--color-muted)]">Nobody yet.</li> : null}
        </ul>
        <form action={adminDeskMember} className="mt-3 flex flex-wrap items-end gap-2">
          <input type="hidden" name="desk" value={slug} />
          <input type="hidden" name="op" value="add" />
          <Field label="Add a person">
            <select name="profile_id" className="input w-auto" required>
              <option value="">Choose</option>
              {staff
                .filter((s) => !members.some((m) => m.profile_id === s.id))
                .map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.role === 'sales' ? 'Sales' : s.role === 'ops' ? 'Ops' : 'Admin'})
                  </option>
                ))}
            </select>
          </Field>
          <button className="btn btn-sm">Add</button>
        </form>
        <p className="hint mt-2">
          Someone missing? Give them the Sales role in <Link href="/ops/staff" className="underline">Staff</Link> first.
        </p>
      </Card>

      <form action={adminSaveDesk} className="grid gap-4 lg:grid-cols-2">
        <input type="hidden" name="desk" value={slug} />
        <Card>
          <h2 className="font-semibold">Leads</h2>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <Field label="Desk head">
              <select name="head" className="input" defaultValue={desk.head_profile_id ?? ''}>
                <option value="">Not set</option>
                {staff.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Act within, hours" hint="From verification to the desk's first action">
              <input name="sla_hours" className="input" inputMode="numeric" defaultValue={desk.sla_hours} />
            </Field>
            <Field label="Vendors who may open each lead">
              <input name="unlock_cap" className="input" inputMode="numeric" defaultValue={desk.unlock_cap} />
            </Field>
          </div>
          <div className="mt-3">
            <Field label="Questions on the verification call" hint="One per line. The lead desk asks these; answers travel with the need.">
              <textarea name="questions" rows={6} className="input" defaultValue={desk.lead_questions.map((x) => x.label).join('\n')} />
            </Field>
          </div>
          <div className="mt-3">
            <Field label="Lead stages after verification, in order" hint="One per line. Booked and lost are always there.">
              <textarea name="stages" rows={5} className="input" defaultValue={desk.lead_stages.map((x) => x.label).join('\n')} />
            </Field>
          </div>
        </Card>
        <Card>
          <h2 className="font-semibold">Commission for Assured vendors</h2>
          <p className="hint mt-1">The default for new contracts in this trade. Each vendor's own contract can change it.</p>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <Field label="Commission, % of booking">
              <input name="commission_pct" className="input" inputMode="decimal" defaultValue={desk.commission_pct} />
            </Field>
          </div>
          <div className="mt-3">
            <p className="mb-1 text-sm font-semibold">Commission stages</p>
            <CommissionStagesInput stages={desk.commission_stages} />
          </div>
          <h2 className="mt-5 font-semibold">Vendors</h2>
          <div className="mt-3">
            <Field label="Checks before a profile goes live" hint="One per line">
              <textarea name="checks" rows={5} className="input" defaultValue={desk.live_checks.join('\n')} />
            </Field>
          </div>
          <h2 className="mt-5 font-semibold">Monthly targets for the desk</h2>
          <div className="mt-3 grid gap-3 sm:grid-cols-3">
            <Field label="Sign-ups">
              <input name="t_signups" className="input" inputMode="numeric" defaultValue={t.signups ?? ''} />
            </Field>
            <Field label="Profiles live">
              <input name="t_live" className="input" inputMode="numeric" defaultValue={t.live ?? ''} />
            </Field>
            <Field label="Sold, ₹">
              <input name="t_plans_inr" className="input" inputMode="numeric" defaultValue={t.plans_inr ?? ''} />
            </Field>
            <Field label="Calls and visits">
              <input name="t_calls" className="input" inputMode="numeric" defaultValue={t.calls ?? ''} />
            </Field>
            <Field label="Renewals">
              <input name="t_renewals" className="input" inputMode="numeric" defaultValue={t.renewals ?? ''} />
            </Field>
          </div>
        </Card>
        <div className="lg:col-span-2">
          <button className="btn">Save desk</button>
        </div>
      </form>
    </>
  );
}
