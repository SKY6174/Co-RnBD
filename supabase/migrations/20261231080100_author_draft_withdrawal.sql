-- Withdraw a never-submitted draft without deleting its history or inventing contact details.
-- No data backfill. Existing RPCs for submitted papers and their RLS policies stay intact.
set local lock_timeout = '5s';
alter table public.papers
  drop constraint papers_submission_contact,
  add constraint papers_submission_contact check (
    status in ('draft', 'revision')
    or (status = 'withdrawn' and submitted_at is null)
    or (btrim(contact_name) <> '' and btrim(contact_email) <> '')
  );

-- Keep the remaining trigger, reporting and recipient rules as installed. Abort if
-- the reviewed predicates are missing or ambiguous instead of silently changing scope.
do $migration$
declare
  patch record;
  definition text;
begin
  for patch in select * from (values
    ('app_private.guard_paper_update()',
      $old$old.status not in ('submitted','under_review','revision','accepted')$old$,
      $new$old.status not in ('submitted','under_review','revision','accepted')
        and not (old.status = 'draft' and old.submitted_at is null)$new$),
    ('app_private.rpc_staff_list_submissions(integer)',
      $old$x.status <> 'draft'$old$, $new$x.status <> 'draft' and x.submitted_at is not null$new$),
    ('app_private.rpc_committee_dashboard(integer)',
      $old$x.status <> 'draft'$old$, $new$x.status <> 'draft' and x.submitted_at is not null$new$),
    ('app_private.announcement_recipients(text,integer)',
      $old$s.status <> 'draft'$old$, $new$s.status <> 'draft' and s.submitted_at is not null$new$)
  ) as changes(signature, needle, replacement)
  loop
    definition := pg_get_functiondef(patch.signature::regprocedure);
    if cardinality(string_to_array(definition, patch.needle)) is distinct from 2 then
      raise exception 'Unexpected definition for %', patch.signature;
    end if;
    execute replace(definition, patch.needle, patch.replacement);
  end loop;
end;
$migration$;

-- Separate from withdraw_paper so a stale draft editor cannot withdraw a real submission.
create function app_private.rpc_withdraw_draft(p_paper_id uuid, p_updated_at timestamptz)
returns public.papers language plpgsql security definer set search_path = '' as $$
declare result public.papers;
begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  update public.papers as p set status = 'withdrawn'
   where p.id = p_paper_id and p.owner_id = auth.uid()
     and p.status = 'draft' and p.submitted_at is null and p.updated_at = p_updated_at
     and p.edition_year = app_private.current_edition_year()
   returning p.* into result;
  if not found then raise exception 'Draft unavailable or changed'; end if;
  return result;
end;
$$;
revoke all on function app_private.rpc_withdraw_draft(uuid,timestamptz) from public, anon, authenticated, service_role;
grant execute on function app_private.rpc_withdraw_draft(uuid,timestamptz) to authenticated;

create function public.withdraw_draft(p_paper_id uuid, p_updated_at timestamptz)
returns public.papers language sql security invoker set search_path = ''
begin atomic
  select app_private.rpc_withdraw_draft(p_paper_id, p_updated_at);
end;
revoke all on function public.withdraw_draft(uuid,timestamptz) from public, anon, authenticated, service_role;
grant execute on function public.withdraw_draft(uuid,timestamptz) to authenticated;
notify pgrst, 'reload schema';
