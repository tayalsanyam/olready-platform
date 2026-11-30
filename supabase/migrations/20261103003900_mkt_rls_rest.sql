-- The last three mkt tables without row security. The API roles already have no access to schema mkt;
-- this makes every table consistent, so a future grant cannot expose them by accident.
-- The app connects as the table owner, which row security does not restrict.
alter table mkt.pincodes enable row level security;
alter table mkt.states enable row level security;
alter table mkt.vendor_calendar enable row level security;
