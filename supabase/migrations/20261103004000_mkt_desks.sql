-- Ops as departments: one sales desk per trade, a central lead desk, offline matching,
-- commission contracts for Olready Assured vendors, and ad spend for the marketing console.

-- New staff kinds: sales people work inside their desks; accounts run payments; marketing runs marketing.
alter table mkt.profiles drop constraint if exists profiles_role_check;
alter table mkt.profiles add constraint profiles_role_check
  check (role in ('bride', 'vendor', 'ops', 'rm', 'content', 'admin', 'sales', 'accounts', 'marketing'));

-- ---------------------------------------------------------------- desks
-- One per trade. Everything here is edited in Ops > Admin > Desks.
create table mkt.desks (
  id serial primary key,
  category_id int not null unique references mkt.categories(id) on delete cascade,
  head_profile_id uuid references mkt.profiles(id) on delete set null,
  -- Asked on the verification call for this trade: [{"key": "guests", "label": "Guests per function"}]
  lead_questions jsonb not null default '[]',
  -- What happens to a need after verification, in order, before booked or lost: [{"key": "site_visit", "label": "Site visit"}]
  lead_stages jsonb not null default '[]',
  -- Checked before a vendor's profile goes live: ["12 looks with faces shown", ...]
  live_checks jsonb not null default '[]',
  sla_hours int not null default 24 check (sla_hours between 1 and 240),
  -- Monthly targets for the whole desk: {"signups": 20, "live": 15, "plans_inr": 200000, "calls": 500, "renewals": 8}
  targets jsonb not null default '{}',
  -- Default commission for Assured vendors in this trade, and how it is split by stage.
  commission_pct numeric(5, 2) not null default 10 check (commission_pct >= 0 and commission_pct <= 50),
  commission_stages jsonb not null default
    '[{"key": "advance", "label": "Booking advance", "share_pct": 40, "within_days": 7},
      {"key": "event", "label": "Event done", "share_pct": 40, "within_days": 7},
      {"key": "final", "label": "Final payment", "share_pct": 20, "within_days": 15}]',
  updated_at timestamptz not null default now()
);

create table mkt.desk_members (
  desk_id int not null references mkt.desks(id) on delete cascade,
  profile_id uuid not null references mkt.profiles(id) on delete cascade,
  added_at timestamptz not null default now(),
  primary key (desk_id, profile_id)
);
create index desk_members_profile on mkt.desk_members (profile_id);

-- ---------------------------------------------------------------- vendors in a desk's pipeline
alter table mkt.vendors
  add column sales_owner_id uuid references mkt.profiles(id) on delete set null,
  -- Before a profile is live; once live, the stage comes from plans and usage.
  add column sales_stage text not null default 'prospect' check (sales_stage in ('prospect', 'contacted', 'onboarding')),
  add column next_follow_up_at timestamptz,
  add column last_contact_at timestamptz;
create index vendors_sales_owner on mkt.vendors (sales_owner_id, next_follow_up_at);

-- Every call, visit, note and change a sales person makes on a vendor.
create table mkt.vendor_activities (
  id bigserial primary key,
  vendor_id uuid not null references mkt.vendors(id) on delete cascade,
  profile_id uuid references mkt.profiles(id) on delete set null,
  kind text not null check (kind in ('call', 'visit', 'whatsapp', 'email', 'note', 'stage', 'owner', 'contract', 'booking', 'receipt', 'commission')),
  outcome text not null default '',
  body text not null default '',
  created_at timestamptz not null default now()
);
create index vendor_activities_vendor on mkt.vendor_activities (vendor_id, created_at desc);
create index vendor_activities_profile on mkt.vendor_activities (profile_id, created_at desc);

-- People at the vendor to coordinate with. Staff-only: never shown to brides.
create table mkt.vendor_contacts (
  id bigserial primary key,
  vendor_id uuid not null references mkt.vendors(id) on delete cascade,
  name text not null check (length(name) between 2 and 80),
  role text not null default '',
  phone text,
  email text,
  handles text not null default '',
  alerts text not null default 'none' check (alerts in ('none', 'email', 'whatsapp', 'both')),
  created_at timestamptz not null default now()
);
create index vendor_contacts_vendor on mkt.vendor_contacts (vendor_id);

-- ---------------------------------------------------------------- Olready Assured: commission
-- A vendor with a contract is Assured. Rate and stages default from the desk and can be changed per vendor.
create table mkt.vendor_contracts (
  vendor_id uuid primary key references mkt.vendors(id) on delete cascade,
  commission_pct numeric(5, 2) not null check (commission_pct >= 0 and commission_pct <= 50),
  stages jsonb not null,
  starts_on date,
  ends_on date,
  pays_by text not null default '',
  notes text not null default '',
  updated_by uuid references mkt.profiles(id) on delete set null,
  updated_at timestamptz not null default now()
);

-- A booking a bride made with an Assured vendor. The rate and stages are copied in, so a later
-- change to the contract does not change what was agreed for this wedding.
create table mkt.assured_bookings (
  id bigserial primary key,
  vendor_id uuid not null references mkt.vendors(id) on delete cascade,
  lead_need_id uuid references mkt.lead_needs(id) on delete set null,
  bride_name text not null check (length(bride_name) between 2 and 80),
  event_date date,
  booking_value_inr int not null check (booking_value_inr > 0),
  commission_pct numeric(5, 2) not null,
  status text not null default 'open' check (status in ('open', 'cancelled')),
  created_by uuid references mkt.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
create index assured_bookings_vendor on mkt.assured_bookings (vendor_id, created_at desc);

-- One row per commission stage of a booking. A receipt the vendor shares makes its stage due.
create table mkt.commission_items (
  id bigserial primary key,
  booking_id bigint not null references mkt.assured_bookings(id) on delete cascade,
  stage_key text not null,
  stage_label text not null,
  share_pct numeric(5, 2) not null,
  amount_inr int not null check (amount_inr >= 0),
  within_days int not null default 7,
  status text not null default 'pending' check (status in ('pending', 'due', 'received', 'waived')),
  receipt_inr int,
  receipt_on date,
  receipt_note text not null default '',
  due_on date,
  received_inr int,
  received_on date,
  received_ref text not null default '',
  updated_at timestamptz not null default now(),
  unique (booking_id, stage_key)
);
create index commission_items_due on mkt.commission_items (status, due_on);

-- ---------------------------------------------------------------- needs on a trade desk
alter table mkt.lead_needs
  add column owner_profile_id uuid references mkt.profiles(id) on delete set null,
  -- A key from the desk's lead_stages; empty means just verified, nobody has acted yet.
  add column desk_stage text,
  add column next_action text not null default '',
  add column next_action_at timestamptz,
  -- Answers to this trade's verification-call questions: {"guests": "250, 400", "food": "Veg"}
  add column answers jsonb not null default '{}',
  -- Set when the team takes the need into offline matching.
  add column matching_at timestamptz,
  add column matching_reason text;
create index lead_needs_owner on mkt.lead_needs (owner_profile_id, next_action_at);

-- ---------------------------------------------------------------- offline matching
create table mkt.match_candidates (
  id bigserial primary key,
  lead_need_id uuid not null references mkt.lead_needs(id) on delete cascade,
  vendor_id uuid references mkt.vendors(id) on delete cascade,
  -- A vendor who is not on Olready yet.
  outside_name text,
  outside_phone text,
  call_result text not null default 'todo' check (call_result in ('todo', 'available', 'not_available', 'call_back')),
  quote_inr int check (quote_inr is null or quote_inr > 0),
  note text not null default '',
  shortlisted boolean not null default false,
  sent_at timestamptz,
  bride_answer text check (bride_answer in ('yes', 'no')),
  answered_at timestamptz,
  created_by uuid references mkt.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  check (vendor_id is not null or outside_name is not null),
  unique (lead_need_id, vendor_id)
);
create index match_candidates_need on mkt.match_candidates (lead_need_id);

-- How a vendor got a bride's details: by opening the lead, or because the team matched them.
alter table mkt.unlocks
  add column via text not null default 'self' check (via in ('self', 'match')),
  -- Matched but the vendor had no credits left: Payments collects it.
  add column credit_owed boolean not null default false;

-- ---------------------------------------------------------------- marketing
create table mkt.campaign_spend (
  id bigserial primary key,
  month date not null check (extract(day from month) = 1),
  source text not null,
  campaign text not null default '',
  amount_inr int not null check (amount_inr >= 0),
  updated_by uuid references mkt.profiles(id) on delete set null,
  updated_at timestamptz not null default now(),
  unique (month, source, campaign)
);

alter table mkt.desks enable row level security;
alter table mkt.desk_members enable row level security;
alter table mkt.vendor_activities enable row level security;
alter table mkt.vendor_contacts enable row level security;
alter table mkt.vendor_contracts enable row level security;
alter table mkt.assured_bookings enable row level security;
alter table mkt.commission_items enable row level security;
alter table mkt.match_candidates enable row level security;
alter table mkt.campaign_spend enable row level security;

-- Vendors that already carry the Assured tag get a contract at the desk default, to edit later.
-- (Desks are created with the reference data, after migrations; see supabase/seed/desks.sql.)
