-- Durable lead storage for the contact form (ArabicMarket.asia).
-- Apply once in a DEDICATED Supabase project (SQL editor or `supabase db push`). The app talks to it only from the
-- server, with the service-role key; row-level security is on and no policy exists, so the public (anon) key can do nothing.
-- Leads are never deleted by the application: a trigger blocks DELETE unless an operator explicitly opts in (see bottom).

create table if not exists public.leads (
  id                uuid primary key default gen_random_uuid(),
  submission_id     text not null unique check (submission_id ~ '^[A-Za-z0-9-]{8,64}$'),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),

  -- the form, exactly as submitted (server-validated and length-clipped before insert)
  locale            text,
  name              text not null,
  company           text not null,
  website           text,
  business_type     text not null,
  target_market     text,
  situation         text,
  contact           text not null,
  message           text,

  -- abuse control: HMAC of the client IP with a server secret (the raw address is never stored)
  ip_hash           text,

  -- notification state, one block per channel
  email_status      text not null default 'pending' check (email_status in ('pending','accepted','failed','not_configured')),
  email_attempts    int  not null default 0,
  email_last_error  text,
  email_provider_id text,
  email_accepted_at timestamptz,

  webhook_status      text not null default 'pending' check (webhook_status in ('pending','accepted','failed','not_configured')),
  webhook_attempts    int  not null default 0,
  webhook_last_error  text,
  webhook_accepted_at timestamptz,

  last_attempt_at   timestamptz,
  next_retry_at     timestamptz   -- null = nothing left to retry (done, or attempts exhausted: needs a human)
);

create index if not exists leads_retry_idx on public.leads (next_retry_at) where next_retry_at is not null;
create index if not exists leads_ip_recent_idx on public.leads (ip_hash, created_at desc) where ip_hash is not null;

create or replace function public.leads_touch() returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end $$;
drop trigger if exists leads_touch on public.leads;
create trigger leads_touch before update on public.leads for each row execute function public.leads_touch();

-- Lock the table down: only the service role (which bypasses RLS) can touch it.
alter table public.leads enable row level security;
revoke all on public.leads from anon, authenticated;

-- Atomically leases up to p_limit leads whose notifications are due (safe with concurrent replay runs).
create or replace function public.claim_due_leads(p_limit int default 20)
returns setof public.leads language plpgsql security definer set search_path = public as $$
begin
  return query
  with due as (
    select id from public.leads
    where next_retry_at is not null and next_retry_at <= now()
      and (email_status in ('pending','failed') or webhook_status in ('pending','failed'))
    order by next_retry_at
    limit greatest(1, least(p_limit, 100))
    for update skip locked
  )
  update public.leads l
     set next_retry_at = now() + interval '5 minutes',   -- lease: a crashed run is retried after 5 minutes
         last_attempt_at = now()
    from due where l.id = due.id
  returning l.*;
end $$;
revoke all on function public.claim_due_leads(int) from public, anon, authenticated;

-- Leads must never be deleted by accident or by application code. A deliberate erasure (e.g. a data-subject request)
-- is done in the SQL editor with:  select set_config('app.allow_lead_delete', 'on', true);  delete from public.leads where ...;
create or replace function public.leads_block_delete() returns trigger language plpgsql as $$
begin
  if coalesce(current_setting('app.allow_lead_delete', true), '') <> 'on' then
    raise exception 'Deleting leads is disabled (set app.allow_lead_delete = on in this transaction to override)';
  end if;
  return old;
end $$;
drop trigger if exists leads_block_delete on public.leads;
create trigger leads_block_delete before delete on public.leads for each row execute function public.leads_block_delete();
