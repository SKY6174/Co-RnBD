-- Per-edition registration serial (001, 002, ...) for matching individual bank transfers.
-- Depositors write name + three-digit serial, e.g. 홍길동001. Numbers follow application order,
-- are never reused within an edition (cancelled rows keep theirs), and cannot be changed.

alter table public.attendee_registrations add column registration_serial integer;

-- Backfill existing rows in application order. User triggers are paused so the backfill does not
-- run window checks or touch issued documents; the serial is the only column written.
alter table public.attendee_registrations disable trigger user;
update public.attendee_registrations r set registration_serial = s.n
  from (
    select id, row_number() over (partition by edition_year order by created_at, id) as n
    from public.attendee_registrations
  ) s
  where s.id = r.id;
alter table public.attendee_registrations enable trigger user;

alter table public.attendee_registrations
  alter column registration_serial set not null,
  add constraint attendee_registrations_serial_positive check (registration_serial > 0),
  add constraint attendee_registrations_edition_serial_key unique (edition_year, registration_serial);

-- Assigned by the server on insert (any client value is ignored) and kept on every update.
create function app_private.assign_registration_serial()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
begin
  if tg_op = 'INSERT' then
    perform pg_advisory_xact_lock(hashtext('attendee_registration_serial'), new.edition_year);
    select coalesce(max(r.registration_serial), 0) + 1 into new.registration_serial
      from public.attendee_registrations r where r.edition_year = new.edition_year;
  else
    new.registration_serial := old.registration_serial;
  end if;
  return new;
end;
$function$;

revoke all on function app_private.assign_registration_serial() from public, anon, authenticated;

create trigger assign_registration_serial
  before insert or update on public.attendee_registrations
  for each row execute function app_private.assign_registration_serial();
