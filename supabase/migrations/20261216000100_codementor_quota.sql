create table if not exists public.codementor_daily_usage (
  usage_day date not null,
  account_scope text not null,
  units integer not null default 0 check (units >= 0),
  primary key (usage_day, account_scope)
);

alter table public.codementor_daily_usage enable row level security;
revoke all on table public.codementor_daily_usage from public, anon, authenticated;
grant select, insert, update, delete on table public.codementor_daily_usage to service_role;

-- Zero units reads a balance. Positive units reserve before the provider request.
create or replace function public.codementor_quota(
  p_user_id uuid,
  p_units integer,
  p_user_limit integer,
  p_service_limit integer
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_day date := (statement_timestamp() at time zone 'Asia/Seoul')::date;
  v_reset timestamptz := ((v_day + 1)::timestamp at time zone 'Asia/Seoul');
  v_user_scope text := 'user:' || p_user_id::text;
  v_service_scope constant text := 'service';
  v_user_used integer := 0;
  v_service_used integer := 0;
  v_denial text;
begin
  if p_user_id is null or p_units is null or p_units not in (0, 1, 3)
    or p_user_limit is null or p_user_limit not between 3 and 100000
    or p_service_limit is null or p_service_limit not between p_user_limit and 10000000 then
    raise exception 'Invalid CodeMentor quota parameters' using errcode = '22023';
  end if;

  if p_units = 0 then
    select coalesce(max(units) filter (where account_scope = v_user_scope), 0),
           coalesce(max(units) filter (where account_scope = v_service_scope), 0)
      into v_user_used, v_service_used
    from public.codementor_daily_usage
    where usage_day = v_day and account_scope in (v_user_scope, v_service_scope);
  else
    -- Always lock the service row first. Concurrent users cannot overrun the shared limit.
    insert into public.codementor_daily_usage (usage_day, account_scope)
    values (v_day, v_service_scope) on conflict do nothing;
    select units into v_service_used from public.codementor_daily_usage
    where usage_day = v_day and account_scope = v_service_scope for update;

    if v_service_used + p_units > p_service_limit then
      v_denial := 'SERVICE_LIMIT';
      select coalesce(max(units), 0) into v_user_used from public.codementor_daily_usage
      where usage_day = v_day and account_scope = v_user_scope;
    else
      insert into public.codementor_daily_usage (usage_day, account_scope)
      values (v_day, v_user_scope) on conflict do nothing;
      select units into v_user_used from public.codementor_daily_usage
      where usage_day = v_day and account_scope = v_user_scope for update;

      if v_user_used + p_units > p_user_limit then
        v_denial := 'USER_LIMIT';
      else
        v_user_used := v_user_used + p_units;
        v_service_used := v_service_used + p_units;
        update public.codementor_daily_usage
        set units = case when account_scope = v_user_scope then v_user_used else v_service_used end
        where usage_day = v_day and account_scope in (v_user_scope, v_service_scope);
      end if;
    end if;
  end if;

  return jsonb_build_object(
    'allowed', v_denial is null,
    'denial', v_denial,
    'limit', p_user_limit,
    'used', v_user_used,
    'remaining', greatest(0, p_user_limit - v_user_used),
    'serviceAvailable', v_service_used < p_service_limit,
    'resetsAt', v_reset
  );
end;
$$;

revoke all on function public.codementor_quota(uuid, integer, integer, integer)
from public, anon, authenticated;
grant execute on function public.codementor_quota(uuid, integer, integer, integer)
to service_role;
