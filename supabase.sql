begin;

create table if not exists public.ogohuk_data (
  user_id uuid primary key references auth.users(id) on delete cascade,
  data jsonb not null,
  updated_at timestamptz not null default clock_timestamp()
);

-- Для существующей таблицы индекс проверяет отсутствие дубликатов.
create unique index if not exists ogohuk_data_user_id_uidx on public.ogohuk_data(user_id);
alter table public.ogohuk_data enable row level security;
revoke all on table public.ogohuk_data from public, anon, authenticated;
grant select on table public.ogohuk_data to authenticated;

drop policy if exists ogohuk_read_own on public.ogohuk_data;
create policy ogohuk_read_own on public.ogohuk_data for select to authenticated
  using (user_id = (select auth.uid()));
drop policy if exists ogohuk_scope_own on public.ogohuk_data;
create policy ogohuk_scope_own on public.ogohuk_data as restrictive for select to authenticated
  using (user_id = (select auth.uid()));

create or replace function public.ogohuk_save(p_expected timestamptz, p_data jsonb)
returns table (updated_at timestamptz)
language plpgsql security definer set search_path = ''
as $$
declare
  owner_id uuid := auth.uid();
begin
  if owner_id is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if p_data is null or jsonb_typeof(p_data) <> 'object' then
    raise exception 'Expected a JSON object' using errcode = '22023';
  end if;
  if p_expected is null then
    return query
      insert into public.ogohuk_data as saved (user_id,data,updated_at)
      values (owner_id,p_data,clock_timestamp())
      on conflict (user_id) do nothing
      returning saved.updated_at;
  else
    return query
      update public.ogohuk_data as saved set
        data = p_data,
        updated_at = greatest(clock_timestamp(),saved.updated_at + interval '1 microsecond')
      where saved.user_id = owner_id and saved.updated_at = p_expected
      returning saved.updated_at;
  end if;
end;
$$;

revoke all on function public.ogohuk_save(timestamptz,jsonb) from public, anon, authenticated;
grant execute on function public.ogohuk_save(timestamptz,jsonb) to authenticated;
notify pgrst, 'reload schema';
commit;
