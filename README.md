# Olready platform

Multi-category wedding vendor marketplace built on Olready's verified-lead model. Brides send one enquiry, Ops verifies it on a call, and verified vendors in each category unlock it with credits, chat, quote and report bookings.

Stack: Next.js 16 (App Router, server actions) · Postgres on Supabase (Mumbai) · Supabase Auth email codes · Tailwind 4 · Vercel (`bom1`).

## What is in it

| Milestone | What it does |
| --- | --- |
| M1 Vendors and categories | Category table with per-category fields, budget tiers, credit cost and unlock cap. Vendor onboarding, profile editor, work photos, Ops review, verified and assured tags, claim flow for Ops-built profiles. |
| M2 Multi-category leads | One enquiry creates one lead need per category. Three-stage verification call script that asks about every category. Credit ledger (plan vs top-up), unlock caps, reopen rounds (+10, max 2), fake-lead removal with per-vendor refunds, direct requests, conversations, quotes, booking reports with reporter-only rewards, packs and plans, Razorpay, PayU, bank transfer, gateway on/off switches, receipts. |
| M3 SEO pages | `/vendors/<city>/<category>/<filter>` pages generated from structured fields, FAQs written from data, JSON-LD (LocalBusiness, FAQPage, ItemList, Breadcrumb, Article), sitemap, robots, `llms.txt`, thin-page guard. |
| M4 Real Weddings | Submission with consent, vendor tagging and confirmation, Ops moderation, public pages that link every vendor. |
| M5 Bride tools | Wedding workspace, dated checklist, functions, guest list with personal RSVP links and WhatsApp share, e-invite page, shortlist with "ask all shortlisted", family members by join code. |
| M6 Reviews and disputes | Separate artist and service ratings, verified-booking tag, vendor replies, dispute queue with 48-hour contact and 7-day proof deadlines, auto-expiry, post-event feedback emails. |

| Relationship managers | Bride buys the RM service (pays first) or starts her booking perk; Ops approves and assigns an RM for 30 days or until the wedding; the RM sees her requests, shortlist, checklist and vendor chats (read only) while assigned, and keeps notes. |
| Photos and email | Vendor and real-wedding photos upload to Supabase Storage, shrunk in the browser and checked by file bytes. Event emails (new verified lead, message, quote, quote accepted, RM assigned, post-event feedback) go through a deduplicated outbox, with an on/off switch per person. |

Ops console: role-based (`ops`, `content`, `rm`, `admin`). Employees see queues but cannot download; only admins export CSV, and every export is logged. Every state change writes to `mkt.audit_log`.

## Decisions from the Olready spec that this build follows

- Add-on schema only: everything lives in the `mkt` schema. The sales site's tables and the legacy Laravel data are untouched. RLS is on for every `mkt` table with no policies, and the schema is revoked from `anon`/`authenticated`, so the public API keys read nothing.
- Leads are verified, not exclusive. A lead reaching its cap waits for Ops to decide on reopening.
- Vendor phone, email and Instagram never reach the bride's browser. Phone sharing is not blocked once a conversation starts.
- A booking reported by either side counts. The reward goes only to the reporter: a bonus credit for vendors, 7 days of RM help within 60 days for brides.
- Plans (Pro, Phoenix, Privy) activate once Ops adds the signed-contract link; Olready issues the GST tax invoice itself on payment. Top-ups activate on payment. Pack changes apply to new purchases only.
- Top-up credits unlock any budget tier; plan credits follow the plan's tiers (tiers are infrastructure, not used by the default plans).
- Ops-built profiles stay private until the vendor claims them.
- Unverified migrated artists stay visible without the verified tag.

Prices, caps and credit costs in `supabase/seed/reference.sql` are starting defaults. Admins change them in Ops > Categories and Ops > Payments.

## Run it locally

```bash
npm install
cp .env.example .env.local        # set DATABASE_URL to a local Postgres; DEV_AUTH=1
npm run db:reset                  # schema + reference data + fictional demo data
npm run dev                       # http://localhost:3000/dev-login to sign in as any demo person
npm test                          # 113 integration tests against the database
node tests/e2e/walkthrough.mjs    # 44-step UI walkthrough in headless Chrome at phone width (fresh demo data)
node tests/e2e/sweep.mjs          # every sitemap page, contact-leak scan, 7-role access matrix (fresh demo data)
```

`DEV_AUTH` and the test payment gateway are refused when `NODE_ENV=production`.

## Deploy

1. **Database.** On the existing "Olready Website" Supabase project, run `DATABASE_URL=<pooler URI> npm run db:migrate`. It applies the migrations in `supabase/migrations` and loads reference data. It never drops anything without `--reset`, and `--reset` refuses to run in production.
2. **Auth.** Supabase > Authentication > Email: enable email OTP and put `{{ .Token }}` in the sign-in template. Add `/auth/confirm` as a redirect URL if you also want magic links. There are no passwords: everyone signs in at `/login` with a 6-digit code sent to their email. Put the first admin's email in `ADMIN_EMAILS`; signing in with it makes that account an admin, and admins then turn on a sign-in code (authenticator app) in Ops before reaching downloads.
3. **Vercel.** Import the repo, set the variables from `.env.example`, and keep the region `bom1`. `vercel.json` schedules `/api/cron/daily` (07:00 IST) for dispute expiry, feedback emails, plan expiry (unused plan credits are written off), RM engagements ending, and the email outbox; set `CRON_SECRET`. `proxy.ts` keeps Supabase sign-ins fresh.
4. **Photos.** Set `SUPABASE_SERVICE_ROLE_KEY` (server only). Migration 4 creates the public `olready-media` bucket.
5. **Payments.** Add Razorpay and PayU keys, point the Razorpay webhook at `/api/payments/razorpay/webhook` (events `payment.captured`, `order.paid`), then switch the gateways on in Ops > Payments.
6. **Staff.** Staff come from the sales-site admin. Set `SALES_DATABASE_URL` (on the shared Supabase project it is the same as `DATABASE_URL`) and press *Sync staff now* in Ops > Staff, or run `node scripts/link-sales-staff.mjs` (dry run; add `--apply`). Sales admins become admins, editors become content staff, commercial and sales staff get Ops; anyone deactivated there loses access here. Roles set by hand in Ops > Staff (RMs, for example) are never overwritten. Each person signs in with their email and the account links itself.
7. **Legacy artists.** Export artists from Laravel as CSV and run `node scripts/import-legacy.mjs artists.csv --dry-run`, then without `--dry-run`. Re-running updates instead of duplicating.
8. **Legacy plans.** After the artists, export plans still running on Laravel as `ref,legacy_artist_id,plan,starts_at,ends_at,credits_remaining,invoice_url,contract_url` and run `node scripts/import-legacy-plans.mjs plans.csv` (dry run), then with `--apply`. Each plan starts active with its unused enquiries as plan credits, which expire with the plan. Re-running with the same `ref` corrects the balance instead of adding to it. Ended plans are skipped. Leads already bought on Laravel stay there: those brides never agreed to the new verification and messaging, so they are not copied.
9. **One price list.** Pro, Phoenix and Privy prices are edited only in Ops > Payments > Packs and published at `/api/public/packs`. On the sales site, merge the `platform-prices` branch and set `PLATFORM_URL` and `NEXT_PUBLIC_PLATFORM_URL` to this site's origin: its 5-minute jobs cron pulls the prices, the admin price field turns read-only, and its admin links to Ops. Point the sales site's artist sign-up link (Settings > merchant URL) at `/vendor/onboard` here when you are ready to move artists off Laravel.

## Not in this build yet

- Mobile apps (web first, by decision).
- Self-makeup classes (marked "coming soon" in the spec).
- Error monitoring beyond the server logs.
- Razorpay and PayU follow their documented signatures but are untested without live keys; run one test-mode payment on each before switching them on. WhatsApp sends nothing until Meta approves the templates.
- Required category fields are enforced when a vendor saves; imported artists may be missing them until they edit their profile.

## Ops data, AI and billing (November 2026)

- **Data** (`/ops/data`): 15 lists (vendors, leads, needs, unlocks, orders, refunds, plans, credit and ads-wallet ledgers, tax documents, reviews, conversations, callbacks, emails, audit) with search, filters, sorting and paging. Admins download any list as filtered; downloads need a passed sign-in code and are audited.
- **Ask the data** (`/ops/assistant`): Claude (`ANTHROPIC_OPS_MODEL`) writes one SELECT over the `ops_reports` views, which hold no phone numbers, emails or brides' names. Queries are checked, then run read-only as the `ops_assistant` role (8 s, 500 rows). Daily limits are in Settings.
- **Quote reader**: each quote is read once (`ANTHROPIC_QUOTE_MODEL`) into Included / Charged extra / Worth asking, shown on Compare quotes and in conversations.
- **Tax invoices**: issued when an order is paid, with a credit note per refund. Numbering is gap-free per financial year, the split is CGST+SGST/UTGST or IGST by place of supply, and every document is a PDF at `/invoices/[id]`. Configure with `SELLER_*`, `INVOICE_PREFIX` and `INVOICE_SAC*`; have your accountant confirm the SAC codes.
- **WhatsApp** (`/ops/whatsapp`): Meta Cloud API or Wati, set through `WHATSAPP_*` and `WATI_API_URL`. Nothing is sent until an approved template is mapped and switched on. Brides only receive messages for requests where they ticked the box, and vendors only if they turned alerts on. STOP replies go to the webhook at `/api/whatsapp`.
- **Ask Olready** (`/me/assistant`): the brides' planning helper, built on Claude with tools over Olready's own data (`ANTHROPIC_BRIDE_MODEL`). It covers vendor search (by guests, price, style and rating), vendor details, the bride's own plan, her quotes, a Tricity price guide, ideas and guides. It changes the shortlist, checklist and category budgets only through Confirm cards, and prepares quote requests that she sends herself. Every answer is checked before it is shown: vendor links not found by a lookup in that chat are removed, phone numbers and emails are stripped, and prices given without a lookup are flagged. Ops review flagged and unhelpful answers at `/ops/bride-ai`. Limits, the on/off switch and how long chats are kept (90 days) are in Settings. Run the live 50-question evaluation with `RUN_EVAL=1 ANTHROPIC_API_KEY=… EVAL_DATABASE_URL=… npm run eval:assistant`.

## Sign-up, vendor landing and admin (November 2026)

- **Signing up is signing in.** `/login` has two doors, "Planning a wedding" and "Wedding business". There is no password: a new email gets a code and creates the account, with the name typed on the first step. Brides land in My wedding, where any request sent earlier with the same email is waiting. Vendors land in their dashboard, or in onboarding if they have no business yet. Staff land in Ops. Sending a request at `/enquire` needs no account at all.
- **For vendors** (`/for-vendors`): the landing page for businesses. It covers what a verified lead looks like, how it works, the categories, live prices from the price list, FAQs and sign-in. The header, footer and home page link here.
- **Admin:** the Ops home shows admins this month's billing after refunds, GST to pay, new plans and unspent ads-wallet balances, all from tax documents. Its queues now include banners to approve, failed WhatsApp messages and Ask Olready answers to check. Categories → *Cities and towns* adds, renames, reorders or switches off towns (the state sets the invoice place of supply).

## Big days, policies and search (November 2026)

- **Big days.** A request lists up to 8 functions (Roka, Mehendi, Sangeet, Wedding, Reception and so on), each with its own date and guest count, and says which functions each category is for. Nothing ticked means all of them. Vendors see only the functions they are needed for, on the lead card and in the conversation, and can price each one; the quote total is the sum. Ops can add, correct or remove functions on the verification call, and the request's headline date and guests follow. Functions also fill the bride's wedding plan without overwriting dates she set. A request drops off vendors' lists once its last function has passed.
- **Policies.** `/terms`, `/privacy`, `/refunds`, `/contact` and `/about`, adapted from the sales-site v3.1 texts and versioned in `lib/legal.ts` (`LEGAL_VERSION`, `LEGAL_EFFECTIVE`). Buying, topping up, the RM service and vendor onboarding need the terms box ticked, and the version accepted is stored on the order, lead or profile. Contact messages arrive in the Ops home queue. Have counsel review the texts before launch.
- **Price guides** (`/cost/<category>` and `/cost/<category>/<town>`): what vendors cost, from live starting prices and, once there are 5 or more, the middle of real quotes from the last year. Each guide shows the range, a breakdown by type, the lowest-priced and best-reviewed vendors, and FAQs. A guide stays `noindex` until `min_vendors_to_index` vendors list a price.
- **Directory** (`/directory`): every town, category, filter page, price guide, idea topic and guide in one place, linked from the footer.
- **Search engines.** The sitemap lists landing and filter pages, vendors with their photos, price guides, idea photos, guides and collections. `llms.txt` lists the same for answer engines. Vendor pages carry LocalBusiness JSON-LD with the areas served, images and reviews. Price guides carry FAQPage and BreadcrumbList. Each key page has its own 1200×630 share image (`lib/og.tsx`). Filter pages are titled the way people search ("Airbrush makeup artists in Mohali"). `robots.txt` hides private areas and is covered by a test.

## Pan-India places and vendor calendars (November 2026)

- **Towns across India.** Every district is a town (`data/towns.csv`, 614 towns), named the way people search (Gurugram, Noida, Kochi, Ooty) with old names kept as aliases (Gurgaon, Gautam Buddha Nagar, Ernakulam). The Tricity towns (Mohali, Zirakpur, Kharar, New Chandigarh, Dera Bassi) are carved out of the Mohali district by pincode. Every town is launched. Menus, quick picks, the footer and Ask Olready's prompt show a short ranked list (the Tricity, then the big wedding cities, then towns with the most vendors); every town works in forms, search and listings. Ops > Places searches, renames, switches off or un-launches towns.
- **Pincodes.** `data/pincodes.csv.gz` holds all 19,097 pincodes from the All India Pincode Directory (Department of Posts, data.gov.in, Government Open Data License – India; credited on /about). Each maps to one town. Ops can move a pincode to another town, and later reloads keep that choice. `npm run db:migrate` loads both files when they change; the first load takes about 15 seconds. Tests load only North India (`MKT_PLACE_STATES`).
- **Areas.** 268 hand-made Tricity areas (Chandigarh sectors with their India Post pincodes, Mohali phases and sectors, Panchkula sectors and MDC, Zirakpur VIP Road and Patiala Road, and so on), and 18,712 elsewhere from each pincode's main post office. Ops adds, renames or switches off areas per town.
- **One place box.** Requests, the wedding setup, vendor onboarding and the vendor profile use one type-ahead: a town, an old name or a pincode. A pincode fills in the town and the area. Requests also take a place per function (home, venue, area), shared with the wedding plan.
- **Vendor addresses.** Area, street address, pincode, Google Maps link (coordinates read from it) and the towns served. The street address, map and coordinates reach the browser only when the vendor ticks "show my full address" (venues by default); billing details never do. Vendor JSON-LD carries postal code, street address and geo when public.
- **Search pages.** Area pages (`/vendors/chandigarh/venues/sector-35`, "Wedding venues in Sector 35, Chandigarh") and India-wide pages (`/vendors/india/photographers`) are indexed once they have enough vendors. Price guides are India-wide and per town. The directory groups towns by state.
- **GST.** GSTINs are checked with their check digit. A billing pincode sets the invoice state when there is no GSTIN. Place of supply: GSTIN state, then billing state, then the vendor's town's state.
- **Vendor calendars** (`/vendor/calendar`). Vendors mark days booked or closed (whole day, day or evening; per hall for venues) and set how many bookings they take a day. A booking reported on Olready fills its function dates in on its own. A day is *free*, *some bookings*, *booked* or *closed*. Brides are told "free" only when the calendar was updated in the last 45 days (`calendar_fresh_days`); otherwise "not marked, your request will ask". "My calendar is up to date" confirms it. Vendors who have not updated in 30 days get a monthly reminder email.
- **Google Calendar.** Vendors paste their calendar's secret iCal address and the daily job reads it, replacing the earlier import. Olready dates are also published as a private iCal feed (`/api/calendar/<token>.ics`) they can add to their phone.
- **Where brides see it.** A "Check a date" box on every vendor page (her own function dates are checked when she is signed in), a "Free on" date filter on listings with a "Free on 14 Feb" badge, her shortlist against her dates, and Ask Olready (`search_vendors` takes a date; `vendor_details` checks her dates). Vendors see a warning on a lead whose dates they have marked booked, and are left out of new-lead alerts when booked on every date. Ops can mark dates for a vendor on the phone.

## Brides from ads (November 2026)

- **No account needed.** A bride who answers an Instagram or Facebook ad is added in Ops > Leads and waits for the verification call like any other request. Vendors who unlock it get her phone number.
- **Paste a sheet.** *Bring in leads from an Instagram or Facebook ad* takes the rows copied from Meta's leads sheet (or any sheet with name and phone columns). Town comes from the city or pincode column, services from the answer text, with defaults for forms that ask neither. A lead brought in before is skipped by its Meta id; a phone number with a request still waiting gets the new services added to it.
- **Straight from Meta.** Set `META_LEADS_VERIFY_TOKEN`, `META_LEADS_PAGE_TOKEN` and `META_APP_SECRET`, then subscribe the page's `leadgen` field to `/api/meta/leads`. Untested without live keys; try one test lead from Meta's Lead Ads Testing Tool first.
- **Her email, on the call.** The lead page has *Her sign-in email*. Once saved she signs in with it (an emailed code) and finds her request, chats and quotes; if she already has an account the request moves into it at once.
- **Which ad worked.** Each lead keeps its campaign name. Leads can be filtered by source, and *Where leads came from* shows leads, verified, opened and booked per source and campaign for 90 days.
- **Picked or not.** A bride's request list shows *Vendors you picked* (shortlisted or asked for by name, with those yet to reply) apart from *Other vendors who wrote to you*.
- **The call form.** The lead page's *Her details* holds her name, partner's name, sign-in email, two phone numbers, best time to call, WhatsApp consent, the main town with area and pincode, and team notes. Each function has its date, time of day, guests, its own town and a venue. A category is shown to vendors who work in any town its functions are in (`mkt.need_city_ids`). Each category takes a budget and a one-line *what she wants*, which vendors see on the lead; phone numbers and emails are refused there.

## Notifications (November 2026)

Every notice goes by email, and by WhatsApp too once its template is approved and switched on in Ops > WhatsApp. Each has a dedupe key, and an alert that fails never undoes the action behind it (`lib/alerts.ts`).

| Who | When | Email template | WhatsApp event |
|---|---|---|---|
| Bride | Sends a request | `request_received` | `request_received` |
| Bride | Request verified, new message, new quote | existing | existing |
| Bride and vendor | Booking recorded | `booking_confirmed`, `booking_recorded_vendor` | `booking_recorded_bride`, `booking_recorded_vendor` |
| Vendor | Profile live, sent back or paused; claim decided | `vendor_profile_*`, `claim_*` | `vendor_profile_live` |
| Vendor | Payment in (with tax invoice); plan active | `payment_received`, `plan_started` | same names |
| Vendor | Few enquiries left (weekly at most) | `credits_low` | `credits_low` |
| Vendor | Plan behind on usage (every `plan_nudge_every_days`) | `plan_usage_low` | `plan_usage_low` |
| Vendor | New review; dispute contacted, decided or expired | `review_received`, `dispute_update` | `review_received` |
| Team | New request, bank transfer, profile or claim to review, plan waiting for contract, dispute, RM request | `staff_alert` | `staff_alert` |

- **Plan usage.** A plan is behind when the share of enquiries used trails the share of time gone by more than `plan_nudge_gap_pct` points (and at least a fifth of the plan has passed). The vendor sees a notice on their dashboard, gets the nudge, and appears in Ops > Plan usage with a phone link so someone can call.
- **Team alerts.** Set `STAFF_ALERT_EMAILS` and `STAFF_ALERT_PHONES`. Alerts raised between `staff_quiet_from_hour` and `staff_quiet_to_hour` (India time) are held until the quiet hours end. Requests the team types or pastes in themselves do not alert.
- **Unread.** Conversations count messages from the other side since they were last opened; the count shows on the Conversations tab, the My wedding tab and each chat.

## Look and feel (November 2026)

- **`components/Feel.tsx`** gives every page a progress line while a link or form is loading, a spinner on the button that was pressed, and marigold petals on moments worth marking (request sent, booking recorded, payment in, profile live). It listens at the document, so no page or form needs changing. Honours reduced-motion.
- **`components/Art.tsx`** holds Olready's own drawings: the marigold, progress rings, sparklines, bars, small scenes for empty screens, and drawn cover art for vendors and weddings without a photo.
- **Dashboards open on a hero.** Bride: the couple's names, a countdown, and rings for vendors booked, checklist, guests replied and budget. Vendor: greeting, plan ring, profile strength with the next step. Ops: greeting, how many things are waiting, and 14-day lines for requests, unlocks and bookings.
- **Loaders** are shimmer skeletons in the dashboards only. Public pages have no `loading.tsx` on purpose, so a missing page still answers 404 to Google.
- **Team alert recipients** are edited in Ops > Settings > Who gets team alerts (admin), with a test button. The `STAFF_ALERT_*` environment values are only the starting list.

## Error monitoring (November 2026)

No outside service. Every crash is stored in `mkt.error_events`, grouped by what broke and where, and shown in Ops > Errors.

- **Server:** `instrumentation.ts` (`onRequestError`) records anything thrown while showing a page, saving a form or answering a route.
- **Browser:** `components/Feel.tsx` reports uncaught errors and failed promises (three a visit at most) to `/api/errors`; `app/error.tsx` and `app/global-error.tsx` report what they catch.
- **Private by design:** query strings are dropped, ids and tokens in addresses are masked, and emails, phone numbers, database URLs and keys are removed from messages and stacks.
- **Alerts:** the team alert list hears the first time a fault appears, and again if one marked fixed comes back.
- **`/api/health`** answers 200 when the site can reach its database and the database has every migration the deployed code expects; 503 when it cannot reach it, or with `"schema":"behind"` when `npm run db:migrate` has not been run since the last deploy. Point an uptime monitor at it.

## Deployment notes (from the first Vercel and Supabase deploy)

- `app/layout.tsx` is `force-dynamic`: the header and footer read the database, and Vercel cancels those queries if it tries to prerender.
- `lib/db.ts` is set for Supabase's transaction pooler: no prepared statements, one query at a time per connection (`max_pipeline: 1`), no type fetch, three connections in production, SSL required.
- `.vercelignore` keeps local data, env files and deploy scratch out of uploads.
- **The bride's request form** lets her mark any function as being in a different town; vendors who work there see the request too.

## Reaching visitors who are not signed in (November 2026)

Everything ends in a mobile number in **Ops > Leads > Numbers to call** (`mkt.captures`), with the page she was on, the town and service it suggests, vendors she saved and her chat. The team alert list hears. After the call, *Start request* turns it into a normal request with her saved vendors as her picks; the lead's campaign records which prompt it came from.

- **Chat helper** (`components/Capture.tsx`, `/api/public/ask`, `askVisitor`): Ask Olready with read-only lookups for anyone. After `visitor_ai_free` questions it asks for her number, then continues. Limits: `visitor_ai_per_day` per visitor, four times that per network, `visitor_ai_site_day` across the site. Chats are kept 30 days unless a number was left.
- **WhatsApp button**: opens a chat with the team's number, with the page she is on in the message.
- **Call-me card**: slides up once after `capture_prompt_seconds` on the site or `capture_prompt_views` vendor or listing pages.
- **Leaving prompt**: desktop only, when the pointer leaves the top of the page.
- **Saving before sign-in**: a heart is kept in her browser and she is asked for her number to keep the list. After she signs in and sets up her wedding, the saved vendors join her shortlist (`MergeSaved`).
- **Manners**: one prompt per visit; the card not again for 7 days, the leaving prompt for 14; nothing for 30 days after she leaves a number or sends a request; nothing on dashboards, sign-in, the request form, or guests' invite and RSVP pages; all switchable in Settings.
- **Cookies**: `olr_v` (a random code for the chat limit) joins the sign-in cookies and `olr_town`. No advertising or analytics cookies. The privacy page says so.

## Signing in (November 2026)

- **One door for everyone:** `/login`. Brides and vendors pick a tab; staff use the same page (footer link *Team sign-in*). What an account can do comes from its role, not from the door.
- **The code email is ours.** With `SUPABASE_SERVICE_ROLE_KEY` and `RESEND_API_KEY` set, Supabase only makes the code (`auth.admin.generateLink`) and the site sends it through Resend from `EMAIL_FROM`: a six-digit code plus a link to `NEXT_PUBLIC_SITE_URL/auth/confirm`. If Resend refuses (for example the sending domain is not verified), Supabase's built-in email is used instead and the reason appears in Ops > Errors. `lib/signin.ts`.
- **Supabase dashboard, still worth setting** so the fallback email is right too: Authentication > URL Configuration > Site URL = the live address (not localhost), and add `<live address>/auth/confirm` to Redirect URLs; in the Magic Link and Confirm signup templates show `{{ .Token }}`.
- **After every sign-in** the visitor passes `/welcome`: staff go to Ops; a bride or vendor with no mobile number on file is asked for it once (a bride with no request yet also lands in Numbers to call as *Signed up*). `/me` and `/vendor` send anyone without a number back there.
- **Admins:** emails in `ADMIN_EMAILS` become admin when they sign in. An admin adds teammates in Ops > Staff > *Add someone* (email and role); that person then signs in at `/login` with the same email.
- **Authenticator:** Ops > My authenticator (or `/mfa`) shows a QR code for Google Authenticator, Authy or Microsoft Authenticator. Admins can make it compulsory in Settings and reset someone's in Ops > Staff.
- **Before an account:** every *Ask Olready* and *Help me choose* link opens the visitor chat for someone not signed in. She gets `visitor_ai_free` answers (3) before her number is asked for.

## One place for leads, one for vendors, and trade-specific profiles (November 2026)

- **Ops > Leads** holds every lead by stage: numbers to call (visitor captures), to verify, with vendors, no vendor yet (verified two days ago, nobody opened it), full and waiting for a decision, booked, closed, all. Search by name, phone, town or campaign; filter by source. The old Numbers to call, Capped leads and Plan usage pages redirect here or to Vendors.
- **Ops > Vendors** holds every vendor by where they stand: to review (with claims), new this month, on a plan, ending in 30 days, behind on usage, waiting for contract, plan expired, top-ups only, never paid, not finished, paused, all. Each row shows the plan with usage and end date, enquiries left, last activity, what they have paid, and a number to dial. One definition per group in `lib/opsBooks.ts` feeds both the list and the counts; Today links to the same groups.
- **Each trade has its own profile form** (`supabase/seed/category-specifics.sql`, loaded on every migrate; adds what is missing and never overwrites an admin's edit). 151 fields across the 18 categories, grouped under headings: a makeup artist picks brands in her kit, looks and what is included; a caterer cuisines, counters and minimum plates; a venue spaces, rooms and rules. Edit them in Ops > Catalog, including the section heading.
- **Price list** (`mkt.vendor_offers`, `lib/offers.ts`): up to 12 lines with a price, a unit (per function, day, hour, plate, person, piece, hand, set) and "onwards". Each category suggests its usual lines. Phone numbers and links are refused. The public profile shows the price list first, then the details under the same headings, reworded for the bride; a "No" is left out.

## Where the site runs (November 2026)

`vercel.json` runs the functions in Sydney (`syd1`) because the Supabase database is in Sydney (ap-southeast-2). From Mumbai every query took about 150 ms and pages make 15 to 35 of them one after another, so pages took 3 to 6 seconds. Keep the functions in the same region as the database: if the database moves to Mumbai (ap-south-1), change this back to `bom1`.

## Launch tools (November 2026)

Full notes in `docs/operations.md`.

- **Remove demo data:** Ops > Data shows a card while any demo vendor, person or request exists; an admin types REMOVE DEMO to clear them (`lib/demoData.ts`). Real rows that pointed at a demo vendor keep everything else. The test payment gateway is switched off.
- **Meta Pixel with consent:** set `META_PIXEL_ID`. Nothing from Meta loads until the visitor presses Allow (`components/Consent.tsx`); "Cookie choices" in the footer reopens the question. Sends PageView, Lead (request sent or number left) and CompleteRegistration.
- **Price-list suggestions** per category are edited in Ops > Catalog; a migrate no longer overwrites them.
- **Data lists** gained Numbers left by visitors and Price lists, both downloadable.
- **Backups:** `npm run db:backup` (needs the direct connection and `pg_dump`); restore tested.
- **Checks on every push:** `.github/workflows/checks.yml` runs types, a vulnerability check, tests and a build.
- **Add to home screen:** `app/manifest.ts`.
- **Next.js 16.4.6:** 16.4.4 had a known security vulnerability and its build now stops with a warning.
- **Classes** (`lib/classes.ts`, `/classes`, `/vendor/classes`, Ops > Classes): makeup and mehendi artists list self-makeup or mehendi classes; visitors ask for a seat with a name and number; the artist confirms and takes the fee. Seat requests also reach Leads > Numbers to call.
- **Hindi and Punjabi** (`lib/i18n.ts`, `components/Translate.tsx`): the menu, home, request form, what happens next, listings, vendor pages, classes and the bride's space. Choice on the home page and in the footer. Needs a native speaker's read before ads.
- **Store apps:** the site installs from the browser today; `/.well-known/assetlinks.json` is ready for a Play Store app built with PWABuilder. Steps in `docs/operations.md`.

## Departments: trade desks, lead desk, matching, payments, marketing (November 2026)

Full notes in `docs/operations.md` under Departments. Migration `20261103004000_mkt_desks.sql`; defaults in `supabase/seed/desks.sql` (loaded on every migrate, never overwrites an admin's edit).

- **Roles:** `sales` (works the trade desks they are on), `accounts` (Payments and orders), `marketing` (Marketing, promotions, discount codes, email, content). Ops and admin see everything. Give roles in Ops > Staff.
- **Trade desks** (`lib/desks.ts`, `/ops/desks/[slug]`): one per category, with a head and any number of sales people. Vendors tab is a list by stage (prospect, contacted, onboarding, live, plan, renewal, lapsed, paused) filtered to "mine" for a sales person; Leads tab follows the desk's own stages; Report counts calls, prospects, sign-ups, profiles live, sales, renewals and losses per person against the desk's monthly targets. Everything is counted from what happened.
- **Vendor record** (`app/ops/vendors/[id]/Crm.tsx`): owner and stage, calls and visits with a next follow-up, coordination contacts (staff only, never shown to brides), the commission contract, and bookings with their commission stages.
- **Olready Assured** (`lib/commission.ts`): a commission contract makes a vendor Assured. Rate and stages ("Advance 40% within 7 days of the receipt" and so on) default from the desk and can be changed per vendor. A booking copies the rate and stages, so later contract changes do not touch weddings already booked. A stage falls due when the vendor's receipt is entered; Payments marks it received or waived.
- **Lead desk:** verifiers ask each trade's own questions on the call (`app/ops/leads/[id]`); answers travel with each need to its desk. A need not acted on within the desk's hours shows as overdue.
- **Offline matching** (`lib/matching.ts`, `/ops/matching`): needs from RM brides, needs nobody opened in two days, needs in towns with fewer than three paying vendors, or any need sent by hand. The team calls vendors (on Olready or not), records free/not free and quotes, and sends a shortlist to her account, email and WhatsApp. Her yes gives that vendor her details: Assured vendors use no credits; others pay the trade's lead credits, and if they have none the debt shows in Payments > Credits owed.
- **Payments** (`/ops/payments`): plans to activate, commission due (overdue first), commission waiting for receipts, credits owed from matches.
- **Marketing** (`/ops/marketing`): requests, verified brides and bookings by source and campaign per month, with spend typed in and cost per verified bride.
- **My day:** every staff member's Ops home lists their follow-ups and leads to move; admins also see every desk's numbers in one table.
