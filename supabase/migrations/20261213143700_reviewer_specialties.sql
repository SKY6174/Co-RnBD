-- Specialties describe a roster entry. Eligibility remains bound to the paper track
-- and the verified account. Existing roster RLS and grants apply to this column.
alter table public.review_committee
  add column specialties varchar(40)[] not null default '{}',
  add constraint review_committee_specialties_check check (
    cardinality(specialties) <= 8 and coalesce(array_ndims(specialties),1)=1
    and array_position(specialties,null) is null
    and not (''=any(specialties))
    and array_to_string(specialties,'') !~ '[[:cntrl:]]'
  );
notify pgrst, 'reload schema';
