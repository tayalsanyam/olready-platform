import 'server-only';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { createServerClient } from '@supabase/ssr';
import { sql } from './db';
import { LEGAL_VERSION } from './legal';

export type Role = 'bride' | 'vendor' | 'ops' | 'rm' | 'content' | 'admin' | 'sales' | 'accounts' | 'marketing';
export type Profile = {
  id: string;
  auth_user_id: string | null;
  email: string | null;
  phone: string | null;
  full_name: string;
  role: Role;
};

export const STAFF_ROLES: Role[] = ['ops', 'rm', 'content', 'admin', 'sales', 'accounts', 'marketing'];
export const DEV_COOKIE = 'olr_dev_uid';

export function devAuthEnabled() {
  return process.env.DEV_AUTH === '1' && process.env.NODE_ENV !== 'production';
}

export async function supabaseServer() {
  const store = await cookies();
  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll: () => store.getAll(),
        setAll: (list) => {
          try {
            list.forEach(({ name, value, options }) => store.set(name, value, options));
          } catch {
            // Called from a Server Component: cookies are read-only there.
          }
        },
      },
    }
  );
}

/** The signed-in person's profile, or null. Creates a bride profile on first sign-in. */
export async function currentProfile(): Promise<Profile | null> {
  if (devAuthEnabled()) {
    const id = (await cookies()).get(DEV_COOKIE)?.value;
    if (!id) return null;
    const [p] = await sql<Profile[]>`select * from mkt.profiles where id = ${id}`;
    return p ?? null;
  }
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL) return null;
  const supabase = await supabaseServer();
  const { data } = await supabase.auth.getUser();
  const user = data.user;
  if (!user) return null;
  const [existing] = await sql<Profile[]>`select * from mkt.profiles where auth_user_id = ${user.id}`;
  if (existing) return promoteListedAdmin(existing);
  // An Ops-created profile (e.g. a migrated artist) is linked by email on first sign-in.
  const email = user.email?.toLowerCase() ?? null;
  const [linked] = await sql<Profile[]>`
    update mkt.profiles set auth_user_id = ${user.id}
    where email = ${email} and auth_user_id is null
    returning *`;
  if (linked) return promoteListedAdmin(linked);
  const [created] = await sql<Profile[]>`
    insert into mkt.profiles (auth_user_id, email, full_name, role, terms_version, terms_accepted_at)
    values (${user.id}, ${email}, ${(user.user_metadata?.full_name as string) ?? ''}, 'bride', ${LEGAL_VERSION}, now())
    returning *`;
  // Enquiries sent before signing up are attached by email.
  await sql`update mkt.leads set bride_profile_id = ${created.id} where bride_profile_id is null and email = ${email}`;
  return promoteListedAdmin(created);
}

/** Emails in ADMIN_EMAILS (comma-separated) become admins when they sign in: how the first admin is made. */
export function listedAdmin(email: string | null | undefined) {
  const list = (process.env.ADMIN_EMAILS ?? '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
  return Boolean(email && list.includes(email.toLowerCase()));
}

async function promoteListedAdmin(p: Profile): Promise<Profile> {
  if (p.role === 'admin' || !listedAdmin(p.email)) return p;
  const [up] = await sql<Profile[]>`update mkt.profiles set role = 'admin', role_source = 'platform' where id = ${p.id} returning *`;
  await sql`insert into mkt.audit_log (actor_profile_id, action, entity, entity_id) values (${p.id}, 'staff.admin_from_env', 'profile', ${p.id})`;
  return up ?? p;
}

export async function requireProfile(next = '/'): Promise<Profile> {
  const p = await currentProfile();
  if (!p) redirect(`/login?next=${encodeURIComponent(next)}`);
  return p;
}

export async function requireRole(roles: Role[], next = '/'): Promise<Profile> {
  const p = await requireProfile(next);
  if (!roles.includes(p.role)) redirect('/?denied=1');
  // Staff pass the authenticator check once per session before any staff page or action.
  if (STAFF_ROLES.includes(p.role)) {
    const { mfaNeeded } = await import('./mfa');
    const need = await mfaNeeded(p.id);
    if (need) redirect(`/mfa?next=${encodeURIComponent(next)}`);
  }
  return p;
}

export const requireStaff = (next = '/ops') => requireRole(STAFF_ROLES, next);
export const requireAdmin = (next = '/ops') => requireRole(['admin'], next);

export function canDownload(p: Profile) {
  // Employees get role-based views without downloads; only admins export.
  return p.role === 'admin';
}
