begin;
create extension if not exists pgtap with schema extensions;
select extensions.plan(9);

select extensions.ok(not has_function_privilege('anon','public.codementor_quota(uuid,integer,integer,integer)','EXECUTE'),'anonymous callers cannot reserve usage');
select extensions.ok(not has_function_privilege('authenticated','public.codementor_quota(uuid,integer,integer,integer)','EXECUTE'),'app users cannot call the ledger directly');
select extensions.ok(has_function_privilege('service_role','public.codementor_quota(uuid,integer,integer,integer)','EXECUTE'),'only the service reserves usage');

delete from public.codementor_daily_usage where usage_day = (now() at time zone 'Asia/Seoul')::date;
select extensions.is(public.codementor_quota('11111111-1111-4111-8111-111111111111',0,4,5)->>'remaining','4','initial balance is readable');
select extensions.is(public.codementor_quota('11111111-1111-4111-8111-111111111111',3,4,5)->>'used','3','OCR reserves three units');
select extensions.is(public.codementor_quota('11111111-1111-4111-8111-111111111111',3,4,5)->>'denial','USER_LIMIT','personal limit rejects the whole reservation');
select extensions.is(public.codementor_quota('11111111-1111-4111-8111-111111111111',0,4,5)->>'used','3','rejected personal request does not charge');
select extensions.is(public.codementor_quota('22222222-2222-4222-8222-222222222222',3,4,5)->>'denial','SERVICE_LIMIT','shared limit rejects across accounts');
select extensions.is(public.codementor_quota('22222222-2222-4222-8222-222222222222',1,4,5)->>'used','1','shared balance remains available for a smaller request');

select * from extensions.finish();
rollback;
