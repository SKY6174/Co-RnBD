-- Eight optional keywords of 50 characters each, plus seven stored separators.
-- Leave existing arrays intact and preserve the empty and null element checks.
set local lock_timeout = '5s';
alter table public.papers
  drop constraint papers_keywords_limit,
  add constraint papers_keywords_limit check (
    cardinality(keywords) <= 8
    and array_position(keywords, '') is null
    and array_position(keywords, null) is null
    and char_length(array_to_string(keywords, ',')) <= 407
  );
