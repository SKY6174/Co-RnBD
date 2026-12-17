-- Read-only. Run as postgres after the advisor migration, with ON_ERROR_STOP=1.
begin read only;
set local search_path = pg_catalog;
set local plpgsql.check_asserts = on;

do $check$
declare
  endpoint record;
  checked integer := 0;
  anonymous integer := 0;
begin
  assert not exists (
    select 1 from pg_proc f
    where f.pronamespace = 'public'::regnamespace and f.prosecdef
      and f.prorettype not in ('trigger'::regtype, 'event_trigger'::regtype)
      and (has_function_privilege('anon', f.oid, 'execute')
        or has_function_privilege('authenticated', f.oid, 'execute'))
  ), 'Privileged function executable in public';

  for endpoint in
    select api.oid as api_id, impl.oid as impl_id, api.proname as name,
      api.provolatile = impl.provolatile
      and pg_get_function_arguments(api.oid) = pg_get_function_arguments(impl.oid)
      and pg_get_function_result(api.oid) = pg_get_function_result(impl.oid) as compatible
    from pg_proc impl join pg_proc api
      on impl.proname = 'rpc_' || api.proname and impl.proargtypes = api.proargtypes
    where impl.pronamespace = 'app_private'::regnamespace and impl.prosecdef
      and api.pronamespace = 'public'::regnamespace and not api.prosecdef
      and api.proconfig = array['search_path=""'] and impl.proconfig = api.proconfig
  loop
    checked := checked + 1;
    assert endpoint.compatible, endpoint.name;
    assert exists (
      select 1 from pg_depend d
      where d.classid = 'pg_proc'::regclass and d.objid = endpoint.api_id
        and d.refclassid = 'pg_proc'::regclass and d.refobjid = endpoint.impl_id
    ), 'Unbound wrapper ' || endpoint.name;
    assert has_function_privilege('authenticated', endpoint.api_id, 'execute')
       and has_function_privilege('authenticated', endpoint.impl_id, 'execute'), endpoint.name;
    assert has_function_privilege('anon', endpoint.api_id, 'execute')
         = has_function_privilege('anon', endpoint.impl_id, 'execute'), endpoint.name;
    if has_function_privilege('anon', endpoint.api_id, 'execute') then
      anonymous := anonymous + 1;
      assert endpoint.name in ('record_email_feedback', 'unsubscribe_marketing', 'verify_registration_document'),
        'Unexpected anonymous endpoint ' || endpoint.name;
    end if;
  end loop;
  assert checked = 49 and anonymous = 3, 'Check public/private API coverage';
  raise notice 'PASS: % authenticated endpoints, % also available to anonymous callers', checked, anonymous;

  assert not exists (
    select 1 from pg_class t
    where t.relnamespace = 'app_private'::regnamespace and t.relkind in ('r','p')
      and (not t.relrowsecurity or has_table_privilege('anon', t.oid, 'select,insert,update,delete')
        or has_table_privilege('authenticated', t.oid, 'select,insert,update,delete')
        or not exists (select 1 from pg_policy p where p.polrelid=t.oid and not p.polpermissive
          and p.polcmd='*' and p.polroles = array[0::oid]
          and pg_get_expr(p.polqual,t.oid)='false' and pg_get_expr(p.polwithcheck,t.oid)='false'))
  ), 'Unexpected direct access to a private table';

  assert not exists (
    select 1 from pg_policies p
    cross join lateral unnest(p.roles) r(role_name)
    cross join (values ('SELECT'),('INSERT'),('UPDATE'),('DELETE')) op(command)
    where p.schemaname in ('public','storage') and p.permissive = 'PERMISSIVE'
      and p.cmd in ('ALL', op.command)
    group by p.schemaname, p.tablename, r.role_name, op.command having count(*) > 1
  ), 'Overlapping permissive policies';
  raise notice 'PASS: private tables and per-command policies';
end
$check$;
rollback;
