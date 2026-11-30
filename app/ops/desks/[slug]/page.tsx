import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { sql } from '@/lib/db';
import { requireRole } from '@/lib/auth';
import { fieldsFor, displayValue, formatInr, listCities } from '@/lib/catalog';
import { fmtDate, fmtDateTime } from '@/lib/dates';
import {
  canUseDesk, deskBySlug, deskMembers, deskReport, deskStageCounts, deskVendors, DESK_ROLES, monthRange, PIPELINE, type PipelineStage,
} from '@/lib/desks';
import { deskNeed, deskNeedCounts, deskNeeds, NEED_TABS } from '@/lib/deskLeads';
import { deskAddProspect, deskNeedOutcome, deskUpdateNeed, matchStart } from '@/lib/actions/desks';
import { Badge, Card, Empty, Field, Notice, PageTitle, sp } from '@/components/ui';

export const dynamic = 'force-dynamic';
type P = { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string | string[]>> };

export async function generateMetadata({ params }: P) {
  const d = await deskBySlug(sql, (await params).slug);
  return { title: d ? `${d.plural_name} desk` : 'Desk' };
}

const STAGE_TONE: Record<string, 'plain' | 'ok' | 'warn' | 'bad' | 'gold'> = {
  prospect: 'plain', contacted: 'plain', onboarding: 'warn', live: 'plain', plan: 'ok', renewal: 'warn', lapsed: 'bad', paused: 'plain',
};

export default async function DeskPage({ params, searchParams }: P) {
  const [{ slug }, q] = await Promise.all([params, searchParams]);
  const me = await requireRole(DESK_ROLES, `/ops/desks/${slug}`);
  const desk = await deskBySlug(sql, slug);
  if (!desk) notFound();
  if (!(await canUseDesk(sql, me, desk.id))) redirect('/ops?error=That desk is not yours');
  const tab = (['vendors', 'leads', 'report'] as const).find((t) => t === sp(q.tab)) ?? 'vendors';
  const members = await deskMembers(sql, desk.id);
  // Sales people start on their own work; heads and Ops start on the whole desk.
  const ownerParam = sp(q.owner) ?? (me.role === 'sales' && desk.head_profile_id !== me.id ? 'me' : 'all');
  const owner = ownerParam === 'me' ? me.id : ownerParam === 'all' ? null : ownerParam;
  const base = `/ops/desks/${slug}`;
  const link = (over: Record<string, string | null>) => {
    const u = new URLSearchParams();
    const cur: Record<string, string | null> = { tab, owner: ownerParam, stage: sp(q.stage) ?? null, due: sp(q.due) ?? null, q: sp(q.q) ?? null, month: sp(q.month) ?? null };
    for (const [k, v] of Object.entries({ ...cur, ...over })) if (v && !(k === 'owner' && v === (me.role === 'sales' ? 'me' : 'all'))) u.set(k, v);
    return `${base}?${u.toString()}`;
  };

  return (
    <>
      <PageTitle
        title={desk.plural_name || desk.name}
        sub={`Desk head: ${desk.head_name ?? 'not set'}. ${members.length ? `Team: ${members.map((m) => m.full_name || m.email).join(', ')}.` : 'Nobody works on this desk yet.'}`}
        action={
          me.role === 'admin' ? (
            <Link href={`${base}/settings`} className="btn btn-ghost btn-sm">
              Desk settings
            </Link>
          ) : null
        }
      />
      <Notice error={q.error} ok={q.ok} />
      <nav aria-label="Desk" className="mb-4 inline-flex gap-1 rounded-xl border border-[var(--color-line)] bg-white p-1">
        {(['vendors', 'leads', 'report'] as const).map((t) => (
          <Link
            key={t}
            href={link({ tab: t, stage: null })}
            aria-current={tab === t ? 'page' : undefined}
            className={`rounded-lg px-3 py-1.5 text-sm ${tab === t ? 'bg-[var(--color-ink)] font-semibold text-white' : 'hover:bg-[var(--color-tint)]'}`}
          >
            {{ vendors: 'Vendors', leads: 'Leads', report: 'Report' }[t]}
          </Link>
        ))}
      </nav>
      {tab === 'vendors' ? <Vendors /> : tab === 'leads' ? <Leads /> : <Report />}
    </>
  );

  async function OwnerFilter({ hidden }: { hidden: Record<string, string> }) {
    return (
      <form className="flex flex-wrap items-center gap-2 text-sm" role="search">
        {Object.entries(hidden).map(([k, v]) => (
          <input key={k} type="hidden" name={k} value={v} />
        ))}
        <label className="flex items-center gap-1.5 text-[var(--color-muted)]">
          Sales person
          <select name="owner" defaultValue={ownerParam} className="input w-auto py-1.5 text-[var(--color-ink)]">
            <option value="me">Mine</option>
            <option value="all">Everyone</option>
            <option value="none">No owner</option>
            {members.map((m) => (
              <option key={m.profile_id} value={m.profile_id}>
                {m.full_name || m.email}
              </option>
            ))}
          </select>
        </label>
        <input name="q" defaultValue={sp(q.q) ?? ''} className="input max-w-xs py-1.5" placeholder="Name, town or phone" aria-label="Find" />
        <label className="flex items-center gap-1.5">
          <input type="checkbox" name="due" value="1" defaultChecked={sp(q.due) === '1'} /> {tab === 'leads' ? 'Overdue' : 'Follow-up due'}
        </label>
        <button className="btn btn-sm" data-quiet="">
          Show
        </button>
      </form>
    );
  }

  async function Vendors() {
    const stage = (Object.keys(PIPELINE) as PipelineStage[]).find((s) => s === sp(q.stage)) ?? 'all';
    const [counts, rows, fields, cities] = await Promise.all([
      deskStageCounts(sql, desk!.category_id, owner === null ? null : ownerParam === 'none' ? 'none' : owner),
      deskVendors(sql, desk!.category_id, { stage, owner: ownerParam === 'none' ? 'none' : owner, due: sp(q.due) === '1', q: sp(q.q) }),
      fieldsFor(sql, desk!.category_id),
      listCities(sql),
    ]);
    const cols = fields.filter((f) => f.on_card).slice(0, 3);
    const today = Date.now();
    return (
      <>
        <nav aria-label="Stage" className="mb-3 flex flex-wrap gap-x-1 border-b border-[var(--color-line)]">
          {(Object.keys(PIPELINE) as PipelineStage[]).map((s) => (
            <Link
              key={s}
              href={link({ stage: s === 'all' ? null : s })}
              aria-current={stage === s ? 'page' : undefined}
              className={`-mb-px px-3 py-2 text-sm ${stage === s ? 'border-b-2 border-[var(--color-pink)] font-semibold' : 'text-[var(--color-muted)] hover:text-[var(--color-ink)]'}`}
            >
              {PIPELINE[s]} <span className="text-[var(--color-muted)]">{counts[s]}</span>
            </Link>
          ))}
        </nav>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <OwnerFilter hidden={{ tab: 'vendors', ...(stage !== 'all' ? { stage } : {}) }} />
          <span className="hint">Sorted by next follow-up</span>
        </div>
        {rows.length ? (
          <Card className="overflow-x-auto p-0" tabIndex={0} role="region" aria-label="Vendors, scrolls sideways">
            <table className="data stack">
              <thead>
                <tr>
                  <th>Vendor</th>
                  <th>Stage</th>
                  <th>Starts at</th>
                  {cols.map((c) => (
                    <th key={c.key}>{c.label}</th>
                  ))}
                  <th>Plan and usage</th>
                  <th>Owner</th>
                  <th>Last contact</th>
                  <th>Next follow-up</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((v) => {
                  const late = v.next_follow_up_at && new Date(v.next_follow_up_at).getTime() < today;
                  return (
                    <tr key={v.id}>
                      <td>
                        <Link href={`/ops/vendors/${v.id}?desk=${slug}`} className="font-semibold underline-offset-4 hover:underline">
                          {v.business_name}
                        </Link>
                        <div className="text-xs text-[var(--color-muted)]">
                          {v.city}
                          {v.phone ? (
                            <>
                              {' '}
                              <a href={`tel:${v.phone}`} className="underline">
                                {v.phone}
                              </a>
                            </>
                          ) : null}{' '}
                          {v.assured ? <Badge tone="gold">Assured</Badge> : null}
                        </div>
                      </td>
                      <td>
                        <Badge tone={STAGE_TONE[v.stage]}>{PIPELINE[v.stage]}</Badge>
                      </td>
                      <td>{v.starting_price_inr ? formatInr(v.starting_price_inr) : <span className="text-[var(--color-muted)]">Not given</span>}</td>
                      {cols.map((c) => (
                        <td key={c.key}>{displayValue(c, v.attributes?.[c.key]) ?? <span className="text-[var(--color-muted)]">Not given</span>}</td>
                      ))}
                      <td>
                        {v.plan ? (
                          <>
                            {v.plan}, {v.plan_used ?? 0} of {v.plan_credits} used
                            <div className="text-xs text-[var(--color-muted)]">{v.plan_days_left} days left</div>
                          </>
                        ) : v.last_plan_ended ? (
                          <span className="text-[var(--color-muted)]">Ended {fmtDate(v.last_plan_ended)}</span>
                        ) : (
                          <span className="text-[var(--color-muted)]">No plan</span>
                        )}
                      </td>
                      <td>{v.owner_name ?? <span className="text-[var(--color-muted)]">No owner</span>}</td>
                      <td className="text-[var(--color-muted)]">{v.last_contact_at ? fmtDate(v.last_contact_at) : 'Never'}</td>
                      <td className={late ? 'font-semibold text-[var(--color-bad)]' : ''}>{v.next_follow_up_at ? fmtDate(v.next_follow_up_at) : <span className="text-[var(--color-muted)]">Not set</span>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </Card>
        ) : (
          <Empty title="Nobody here" art={null}>
            {stage === 'prospect' ? 'Add the vendors you plan to call below.' : 'Try another stage or sales person.'}
          </Empty>
        )}

        <div className="mt-5 grid gap-4 lg:grid-cols-2">
          <Card>
            <h2 className="font-semibold">Add a prospect</h2>
            <p className="hint mt-1">A {desk!.name.toLowerCase()} who is not on Olready yet. Their profile stays hidden until they claim it.</p>
            <form action={deskAddProspect} className="mt-3 grid gap-3 sm:grid-cols-2">
              <input type="hidden" name="desk" value={slug} />
              <input type="hidden" name="_back" value={link({})} />
              <Field label="Business name">
                <input name="business_name" required className="input" />
              </Field>
              <Field label="Town">
                <select name="city_id" className="input" required>
                  {cities.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Phone">
                <input name="phone" className="input" inputMode="tel" />
              </Field>
              <Field label="Instagram">
                <input name="instagram" className="input" placeholder="@handle" />
              </Field>
              <Field label="Owner">
                <select name="owner" className="input" defaultValue={me.id}>
                  {members.map((m) => (
                    <option key={m.profile_id} value={m.profile_id}>
                      {m.full_name || m.email}
                    </option>
                  ))}
                  {!members.some((m) => m.profile_id === me.id) ? <option value={me.id}>Me</option> : null}
                </select>
              </Field>
              <Field label="First follow-up">
                <input type="date" name="follow_up" className="input" />
              </Field>
              <div className="sm:col-span-2">
                <Field label="How you found them">
                  <input name="note" className="input" placeholder="Instagram, referral, expo" />
                </Field>
              </div>
              <div className="sm:col-span-2">
                <button className="btn">Add prospect</button>
              </div>
            </form>
          </Card>
          <Card>
            <h2 className="font-semibold">Checks before a profile goes live</h2>
            {desk!.live_checks.length ? (
              <ul className="mt-2 list-disc space-y-1 pl-5 text-sm">
                {desk!.live_checks.map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ul>
            ) : (
              <p className="hint mt-2">None set. An admin adds them in Desk settings.</p>
            )}
          </Card>
        </div>
      </>
    );
  }

  async function Leads() {
    const tabs = NEED_TABS(desk!);
    const stage = Object.keys(tabs).find((t) => t === sp(q.stage)) ?? 'open';
    const ownerFilter = ownerParam === 'none' ? 'none' : owner;
    const [counts, needs] = await Promise.all([
      deskNeedCounts(sql, desk!, ownerFilter),
      deskNeeds(sql, desk!, { tab: stage, owner: ownerFilter, overdue: sp(q.due) === '1', q: sp(q.q) }),
    ]);
    const open = sp(q.need) ? await deskNeed(sql, desk!, sp(q.need)!) : null;
    const stageLabel = (k: string | null) => (k ? (desk!.lead_stages.find((s) => s.key === k)?.label ?? k) : 'New');
    const q3 = desk!.lead_questions.slice(0, 2);
    return (
      <>
        <nav aria-label="Stage" className="mb-3 flex flex-wrap gap-x-1 border-b border-[var(--color-line)]">
          {Object.entries(tabs).map(([k, label]) => (
            <Link
              key={k}
              href={link({ stage: k === 'open' ? null : k })}
              aria-current={stage === k ? 'page' : undefined}
              className={`-mb-px px-3 py-2 text-sm ${stage === k ? 'border-b-2 border-[var(--color-pink)] font-semibold' : 'text-[var(--color-muted)] hover:text-[var(--color-ink)]'}`}
            >
              {label} <span className="text-[var(--color-muted)]">{counts[k]}</span>
            </Link>
          ))}
        </nav>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <OwnerFilter hidden={{ tab: 'leads', ...(stage !== 'open' ? { stage } : {}) }} />
          <span className="hint">
            Act within {desk!.sla_hours} hours of verification. Up to {desk!.unlock_cap} vendors may open each lead.
          </span>
        </div>

        {open ? (
          <Card className="mb-4 border-[var(--color-pink)]" id="need">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold">
                  {open.bride_name}: {desk!.name.toLowerCase()}
                </h2>
                <p className="hint">
                  <a href={`tel:${open.phone}`} className="underline">
                    {open.phone}
                  </a>
                  , {open.city}. Verified {fmtDateTime(open.verified_at)}. {open.unlocks} of {open.unlock_cap} vendors opened it, {open.quotes} quoted.{' '}
                  <Link href={`/ops/leads/${open.lead_id}`} className="underline">
                    Whole request
                  </Link>
                </p>
              </div>
              <Link href={link({ need: null })} className="btn btn-ghost btn-sm">
                Close
              </Link>
            </div>
            {open.functions.length ? (
              <ul className="mt-3 flex flex-wrap gap-2 text-sm">
                {open.functions.map((f, i) => (
                  <li key={i} className="rounded-lg border border-[var(--color-line)] px-2.5 py-1.5">
                    <b>{f.name}</b> {f.date ? fmtDate(f.date) : ''} {f.town ? `, ${f.town}` : ''} {f.guests ? `, ${f.guests} guests` : ''}
                  </li>
                ))}
              </ul>
            ) : null}
            <form action={deskUpdateNeed} className="mt-4 grid gap-3 md:grid-cols-4">
              <input type="hidden" name="need_id" value={open.id} />
              <input type="hidden" name="desk" value={slug} />
              <input type="hidden" name="answers" value="1" />
              <input type="hidden" name="_back" value={link({ need: open.id })} />
              <Field label="Stage">
                <select name="stage" className="input" defaultValue={open.desk_stage ?? ''}>
                  <option value="">New</option>
                  {desk!.lead_stages.map((s) => (
                    <option key={s.key} value={s.key}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Owner">
                <select name="owner" className="input" defaultValue={open.owner_id ?? ''}>
                  <option value="">No owner</option>
                  {members.map((m) => (
                    <option key={m.profile_id} value={m.profile_id}>
                      {m.full_name || m.email}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Next action">
                <input name="next_action" className="input" defaultValue={open.next_action} placeholder="Confirm site visit" />
              </Field>
              <Field label="By">
                <input type="date" name="next_action_at" className="input" defaultValue={open.next_action_at ? new Date(new Date(open.next_action_at).getTime() + 5.5 * 3600e3).toISOString().slice(0, 10) : ''} />
              </Field>
              {desk!.lead_questions.map((qq) => (
                <Field key={qq.key} label={qq.label}>
                  <input name={`answer_${qq.key}`} className="input" defaultValue={open.answers?.[qq.key] ?? ''} />
                </Field>
              ))}
              <div className="flex items-end md:col-span-4">
                <button className="btn">Save</button>
              </div>
            </form>
            <div className="mt-4 flex flex-wrap items-end gap-2 border-t border-[var(--color-line)] pt-3">
              <form action={deskNeedOutcome} className="flex flex-wrap items-end gap-2">
                <input type="hidden" name="need_id" value={open.id} />
                <input type="hidden" name="desk" value={slug} />
                <input type="hidden" name="outcome" value="booked" />
                <input type="hidden" name="_back" value={link({ need: null })} />
                <label className="text-sm">
                  <span className="block text-[var(--color-muted)]">Booked with</span>
                  <select name="vendor_id" className="input w-auto py-1.5">
                    <option value="">Someone not on Olready</option>
                    {open.vendors.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.name}
                      </option>
                    ))}
                  </select>
                </label>
                <button className="btn btn-sm">Mark booked</button>
              </form>
              {(['lost', 'matching'] as const).map((o) => (
                <form key={o} action={o === 'matching' ? matchStart : deskNeedOutcome}>
                  <input type="hidden" name="need_id" value={open.id} />
                  <input type="hidden" name="desk" value={slug} />
                  <input type="hidden" name="outcome" value={o} />
                  <input type="hidden" name="reason" value={`Sent by the ${desk!.plural_name} desk`} />
                  <input type="hidden" name="_back" value={link({ need: o === 'matching' ? open.id : null })} />
                  <button className="btn btn-ghost btn-sm" disabled={o === 'matching' && Boolean(open.matching_at)}>
                    {o === 'lost' ? 'Mark lost' : open.matching_at ? 'In offline matching' : 'Send to offline matching'}
                  </button>
                </form>
              ))}
            </div>
          </Card>
        ) : null}

        {needs.length ? (
          <Card className="overflow-x-auto p-0" tabIndex={0} role="region" aria-label="Leads, scrolls sideways">
            <table className="data stack">
              <thead>
                <tr>
                  <th>Bride</th>
                  <th>Date</th>
                  {q3.map((x) => (
                    <th key={x.key}>{x.label}</th>
                  ))}
                  <th>Budget</th>
                  <th>Opened</th>
                  <th>Stage</th>
                  <th>Owner</th>
                  <th>Next action</th>
                </tr>
              </thead>
              <tbody>
                {needs.map((n) => (
                  <tr key={n.id}>
                    <td>
                      <Link href={link({ need: n.id }) + '#need'} className="font-semibold underline-offset-4 hover:underline">
                        {n.bride_name}
                      </Link>
                      <div className="text-xs text-[var(--color-muted)]">{n.city}</div>
                    </td>
                    <td>{n.functions[0]?.date ? fmtDate(n.functions[0].date) : n.event_date ? fmtDate(n.event_date) : 'Not set'}</td>
                    {q3.map((x) => (
                      <td key={x.key}>{n.answers?.[x.key] ?? <span className="text-[var(--color-muted)]">Not asked</span>}</td>
                    ))}
                    <td>{n.budget_inr ? formatInr(n.budget_inr) : <span className="text-[var(--color-muted)]">Not said</span>}</td>
                    <td>
                      {n.unlocks} of {n.unlock_cap}
                    </td>
                    <td>
                      {n.status === 'closed_booked' ? (
                        <Badge tone="ok">Booked</Badge>
                      ) : n.status === 'closed_by_bride' ? (
                        <Badge tone="bad">Lost</Badge>
                      ) : n.matching_at ? (
                        <Badge tone="gold">Matching</Badge>
                      ) : (
                        <Badge>{stageLabel(n.desk_stage)}</Badge>
                      )}
                    </td>
                    <td>{n.owner_name ?? <span className="text-[var(--color-muted)]">No owner</span>}</td>
                    <td className={n.overdue ? 'font-semibold text-[var(--color-bad)]' : ''}>
                      {n.next_action || (n.overdue ? 'Nobody has acted yet' : <span className="text-[var(--color-muted)]">Not set</span>)}
                      {n.next_action_at ? <div className="text-xs">{fmtDate(n.next_action_at)}</div> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        ) : (
          <Empty title="No leads here" art={null}>
            Verified requests for {desk!.plural_name.toLowerCase()} arrive here from the lead desk.
          </Empty>
        )}
      </>
    );
  }

  async function Report() {
    const m = monthRange(sp(q.month));
    const r = await deskReport(sql, desk!, m.from, m.to);
    const t = desk!.targets;
    const prev = monthRange(new Date(m.from.getTime() - 86400e3).toISOString().slice(0, 7));
    const next = monthRange(new Date(m.to.getTime() + 86400e3 * 2).toISOString().slice(0, 7));
    const share = members.length || 1;
    const bar = (v: number, target?: number) => (target ? Math.min(100, Math.round((v / target) * 100)) : null);
    const totals = r.totals ?? { calls: 0, signed: 0, live: 0, plans_inr: 0, renewed: 0, lost: 0, prospects: 0, logged: 0, overdue: 0, plans: 0 };
    const tiles = [
      { label: 'Signed up', v: totals.signed, target: t.signups, fmt: String(totals.signed) },
      { label: 'Profiles live', v: totals.live, target: t.live, fmt: String(totals.live) },
      { label: 'Plans and top-ups sold', v: totals.plans_inr, target: t.plans_inr, fmt: formatInr(totals.plans_inr) },
      { label: 'Renewals won', v: totals.renewed, target: t.renewals, fmt: `${totals.renewed} won, ${totals.lost} lost` },
      { label: 'Calls and visits', v: totals.calls, target: t.calls, fmt: String(totals.calls) },
    ];
    return (
      <>
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <Link href={link({ month: prev.ym })} className="btn btn-ghost btn-sm">
            {prev.label}
          </Link>
          <h2 className="text-lg font-semibold">{m.label}</h2>
          <Link href={link({ month: next.ym })} className="btn btn-ghost btn-sm">
            {next.label}
          </Link>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          {tiles.map((x) => {
            const pct = bar(x.v, x.target);
            return (
              <Card key={x.label} className="p-4">
                <p className="text-sm text-[var(--color-muted)]">{x.label}</p>
                <p className="mt-1 text-xl font-semibold">{x.fmt}</p>
                {pct != null ? (
                  <>
                    <div className="mt-2 h-1.5 rounded-full bg-[var(--color-tint)]" role="img" aria-label={`${pct}% of target`}>
                      <div className="h-1.5 rounded-full bg-[var(--color-pink)]" style={{ width: `${pct}%` }} />
                    </div>
                    <p className="hint mt-1">Target {x.label === 'Plans and top-ups sold' ? formatInr(x.target!) : x.target}</p>
                  </>
                ) : (
                  <p className="hint mt-1">No target set</p>
                )}
              </Card>
            );
          })}
        </div>
        <Card className="mt-4 overflow-x-auto p-0" tabIndex={0} role="region" aria-label="By sales person, scrolls sideways">
          <h2 className="px-4 pt-4 font-semibold">By sales person</h2>
          {r.rows.length ? (
            <table className="data stack mt-2">
              <thead>
                <tr>
                  <th>Sales person</th>
                  <th>Calls and visits</th>
                  <th>Everything logged</th>
                  <th>Follow-ups overdue</th>
                  <th>Prospects added</th>
                  <th>Signed up</th>
                  <th>Profiles live</th>
                  <th>Sold</th>
                  <th>Renewals won and lost</th>
                  <th>Against their share of the target</th>
                </tr>
              </thead>
              <tbody>
                {r.rows.map((p) => {
                  const pct = t.plans_inr ? Math.round((p.plans_inr / (t.plans_inr / share)) * 100) : null;
                  return (
                    <tr key={p.profile_id}>
                      <td className="font-semibold">
                        <Link href={link({ tab: 'vendors', owner: p.profile_id, month: null })} className="underline-offset-4 hover:underline">
                          {p.name}
                        </Link>
                      </td>
                      <td>{p.calls}</td>
                      <td>{p.logged}</td>
                      <td className={p.overdue > 2 ? 'font-semibold text-[var(--color-bad)]' : ''}>{p.overdue}</td>
                      <td>{p.prospects}</td>
                      <td>{p.signed}</td>
                      <td>{p.live}</td>
                      <td>
                        {formatInr(p.plans_inr)}
                        <div className="text-xs text-[var(--color-muted)]">{p.plans} sold</div>
                      </td>
                      <td>
                        {p.renewed} won, {p.lost} lost
                      </td>
                      <td>{pct == null ? <span className="text-[var(--color-muted)]">No target</span> : `${pct}%`}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : (
            <p className="hint p-4">Nobody works on this desk yet. An admin adds people in Desk settings.</p>
          )}
        </Card>
        <Card className="mt-4">
          <h2 className="font-semibold">Pipeline this month</h2>
          <ul className="mt-3 space-y-2">
            {r.funnel.map((f) => {
              const top = Math.max(1, r.funnel[0]?.n ?? 1, ...r.funnel.map((x) => x.n));
              return (
                <li key={f.stage} className="grid grid-cols-[12rem_1fr_3rem] items-center gap-3 text-sm">
                  <span>{f.stage}</span>
                  <span className="h-4 rounded bg-[var(--color-tint)]">
                    <span className="block h-4 rounded bg-[#e9a8c4]" style={{ width: `${Math.round((f.n / top) * 100)}%` }} />
                  </span>
                  <span className="text-right font-semibold">{f.n}</span>
                </li>
              );
            })}
          </ul>
        </Card>
      </>
    );
  }
}
