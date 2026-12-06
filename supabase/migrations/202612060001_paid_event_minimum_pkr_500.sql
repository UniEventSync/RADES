-- Preserve existing event prices while enforcing the new minimum on future writes.
alter table public.events drop constraint if exists events_price_pkr_paid_minimum;
alter table public.events add constraint events_price_pkr_paid_minimum
  check (price_pkr = 0 or price_pkr >= 500) not valid;
