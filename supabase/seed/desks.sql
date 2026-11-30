-- One sales desk per trade, with the questions asked on the verification call, the stages a need
-- goes through after it, the checks before a profile goes live, and the time the desk has to act.
-- Loaded on every migrate. A desk that exists is never touched: Admin's edits stay.

insert into mkt.desks (category_id, lead_questions, lead_stages, live_checks, sla_hours)
select c.id, d.questions::jsonb, d.stages::jsonb, d.checks::jsonb, d.sla
from mkt.categories c
join (values
  ('venues',
   '[{"key":"guests","label":"Guests per function"},{"key":"food","label":"Food: veg, non-veg or both"},{"key":"rooms","label":"Rooms needed"},{"key":"flexible","label":"Date flexible?"},{"key":"budget","label":"Budget"}]',
   '[{"key":"shared","label":"Shared with venues"},{"key":"site_visit","label":"Site visit"},{"key":"quotes","label":"Quotes in"}]',
   '["Photos of every hall and lawn","Capacity per space","Per-plate prices, veg and non-veg","Rooms and parking","Licence for events"]', 24),
  ('bridal-makeup',
   '[{"key":"functions","label":"Functions needing makeup"},{"key":"people","label":"People besides her"},{"key":"trial","label":"Trial wanted?"},{"key":"look","label":"Look she likes"},{"key":"where_when","label":"Getting ready where and when"}]',
   '[{"key":"shared","label":"Shared with artists"},{"key":"trial","label":"Trial booked"},{"key":"quotes","label":"Quotes in"}]',
   '["12 looks with faces shown","Brands in kit","Trial policy","Price per function","Travel charge","Fresh sponges and brushes per client"]', 12),
  ('photographers',
   '[{"key":"functions","label":"Functions to cover"},{"key":"what","label":"Photo, film or both"},{"key":"album","label":"Album"},{"key":"prewedding","label":"Pre-wedding shoot"},{"key":"budget","label":"Budget"}]',
   '[{"key":"shared","label":"Shared with photographers"},{"key":"portfolio","label":"Portfolio call"},{"key":"quotes","label":"Quotes in"}]',
   '["3 full weddings shown","Team size","Delivery time","Album and film options"]', 24),
  ('decorators',
   '[{"key":"venue","label":"Venue known?"},{"key":"functions","label":"Functions to decorate"},{"key":"theme","label":"Theme or colours"},{"key":"flowers","label":"Fresh or artificial flowers"},{"key":"budget","label":"Budget"}]',
   '[{"key":"shared","label":"Shared with decorators"},{"key":"venue_walk","label":"Venue walk"},{"key":"design","label":"Design and quote"}]',
   '["10 setups shown","Venues worked at","Inventory owned or hired","Starting price per setup"]', 24),
  ('mehendi-artists',
   '[{"key":"bridal","label":"Bridal mehendi: hands, feet or both"},{"key":"guests","label":"Guests wanting mehendi"},{"key":"style","label":"Style she likes"},{"key":"where_when","label":"Where and when"}]',
   '[{"key":"shared","label":"Shared with artists"},{"key":"quotes","label":"Quotes in"}]',
   '["10 bridal designs shown","Organic henna?","Price per hand and per guest"]', 12),
  ('djs-dhol',
   '[{"key":"functions","label":"Functions"},{"key":"what","label":"DJ, dhol or both"},{"key":"hours","label":"Hours"},{"key":"venue_rules","label":"Venue sound limits"}]',
   '[{"key":"shared","label":"Shared with DJs"},{"key":"quotes","label":"Quotes in"}]',
   '["Videos of past events","Sound and light kit","Price per function"]', 24),
  ('caterers',
   '[{"key":"plates","label":"Plates per function"},{"key":"menu","label":"Veg, non-veg or both"},{"key":"cuisines","label":"Cuisines and counters"},{"key":"tasting","label":"Tasting wanted?"},{"key":"budget","label":"Budget per plate"}]',
   '[{"key":"shared","label":"Shared with caterers"},{"key":"tasting","label":"Tasting"},{"key":"menu_quote","label":"Menu quote"}]',
   '["Food licence (FSSAI)","Sample menus with prices","Minimum plates","Staff and service"]', 24),
  ('invitations',
   '[{"key":"kind","label":"Printed, digital or both"},{"key":"quantity","label":"How many"},{"key":"by","label":"Needed by"}]',
   '[{"key":"shared","label":"Shared with designers"},{"key":"samples","label":"Samples sent"}]',
   '["Designs shown","Price per card","Delivery time"]', 24),
  ('trousseau-packers',
   '[{"key":"items","label":"What to pack"},{"key":"quantity","label":"Number of trays or boxes"},{"key":"by","label":"Needed by"}]',
   '[{"key":"shared","label":"Shared with packers"},{"key":"quotes","label":"Quotes in"}]',
   '["Past work shown","Price per tray"]', 24),
  ('planners',
   '[{"key":"scope","label":"Full planning or on the day"},{"key":"functions","label":"Functions"},{"key":"guests","label":"Guests"},{"key":"budget","label":"Total wedding budget"}]',
   '[{"key":"shared","label":"Shared with planners"},{"key":"meeting","label":"Meeting"},{"key":"proposal","label":"Proposal in"}]',
   '["Weddings planned, with photos","Team size","Fee: fixed or percentage"]', 24),
  ('bridal-wear',
   '[{"key":"outfits","label":"Outfits needed"},{"key":"buy_rent","label":"Buy or rent"},{"key":"by","label":"Needed by"},{"key":"budget","label":"Budget"}]',
   '[{"key":"shared","label":"Shared with stores"},{"key":"visit","label":"Store visit"}]',
   '["Collection photos","Price range","Alteration time"]', 24),
  ('florists',
   '[{"key":"use","label":"What for"},{"key":"flowers","label":"Flowers she likes"},{"key":"budget","label":"Budget"}]',
   '[{"key":"shared","label":"Shared with florists"},{"key":"quotes","label":"Quotes in"}]',
   '["Work shown","Starting prices"]', 24),
  ('bartenders',
   '[{"key":"guests","label":"Guests"},{"key":"hours","label":"Hours"},{"key":"bar","label":"Bar setup needed?"}]',
   '[{"key":"shared","label":"Shared with bartenders"},{"key":"quotes","label":"Quotes in"}]',
   '["Licence where needed","Menu and price per guest"]', 24),
  ('jewellery',
   '[{"key":"pieces","label":"Pieces needed"},{"key":"metal","label":"Gold, diamond, kundan or artificial"},{"key":"buy_rent","label":"Buy or rent"},{"key":"budget","label":"Budget"}]',
   '[{"key":"shared","label":"Shared with jewellers"},{"key":"visit","label":"Store visit"}]',
   '["Collection photos","Hallmark details","Price range"]', 24),
  ('food-stalls',
   '[{"key":"stalls","label":"Which stalls"},{"key":"guests","label":"Guests"},{"key":"function","label":"Function"}]',
   '[{"key":"shared","label":"Shared with stall owners"},{"key":"quotes","label":"Quotes in"}]',
   '["Food licence (FSSAI)","Price per guest or per stall"]', 24),
  ('choreographers',
   '[{"key":"performances","label":"Performances"},{"key":"people","label":"People dancing"},{"key":"sessions","label":"Sessions and where"}]',
   '[{"key":"shared","label":"Shared with choreographers"},{"key":"quotes","label":"Quotes in"}]',
   '["Videos of past sangeets","Price per performance"]', 24),
  ('pandits',
   '[{"key":"ceremony","label":"Ceremony and tradition"},{"key":"language","label":"Language"},{"key":"date_time","label":"Date and muhurat"}]',
   '[{"key":"shared","label":"Shared with pandits"},{"key":"confirmed","label":"Confirmed"}]',
   '["Ceremonies performed","Dakshina range"]', 24),
  ('bands',
   '[{"key":"what","label":"Band, ghodi, baggi or all"},{"key":"baraat","label":"Baraat route and time"}]',
   '[{"key":"shared","label":"Shared with bands"},{"key":"quotes","label":"Quotes in"}]',
   '["Videos of past baraats","Price per baraat"]', 24)
) as d(slug, questions, stages, checks, sla) on d.slug = c.slug
on conflict (category_id) do nothing;

-- Any trade added later still gets a desk, with nothing set yet.
insert into mkt.desks (category_id) select id from mkt.categories on conflict (category_id) do nothing;

-- Vendors already carrying the Assured tag get a contract at their desk's default, to adjust in Ops.
insert into mkt.vendor_contracts (vendor_id, commission_pct, stages, notes)
select v.id, d.commission_pct, d.commission_stages, 'Created from the Assured tag; check the rate and stages.'
from mkt.vendors v join mkt.desks d on d.category_id = v.category_id
where v.assured
on conflict (vendor_id) do nothing;
