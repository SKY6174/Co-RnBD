update storage.buckets
set allowed_mime_types = array['application/pdf', 'application/hwp+zip']
where id = 'paper-pdfs';

create or replace function app_private.guard_file_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  storage_mime text;
begin
  select metadata->>'mimetype' into storage_mime
  from storage.objects
  where bucket_id = 'paper-pdfs' and name = new.storage_path;

  if not found then
    raise exception 'Uploaded manuscript file not found';
  end if;

  -- Preserve compatibility with older PDF objects without a recorded MIME type.
  if lower(new.storage_path) like '%.pdf'
    and coalesce(storage_mime, 'application/pdf') = 'application/pdf' then
    return new;
  end if;

  if new.file_stage = 'submission' and lower(new.storage_path) like '%.hwpx'
    and storage_mime = 'application/hwp+zip' then
    return new;
  end if;

  raise exception 'Invalid file format for manuscript stage';
end;
$$;
