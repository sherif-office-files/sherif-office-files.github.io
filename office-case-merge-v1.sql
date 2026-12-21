-- Apply only after the PR checks pass. This migration adds an RPC; it does not alter office records.
begin;

create function public.office_merge_cases_v1(p_token text, p_keep text, p_drop text,
  p_keep_stamp jsonb, p_drop_stamp jsonb, p_keep_data jsonb, p_archive_before jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,app as $merge$
declare
  actor app.accounts; survivor app.records; source_case app.records;
  linked_before jsonb; survivor_data jsonb; old_audit jsonb; new_audit jsonb; stamp timestamptz;
  original_files jsonb; source_files jsonb; retained jsonb;
  row_meta record; item jsonb; result jsonb; items jsonb := '[]'::jsonb;
begin
  actor := app.who(p_token);
  if actor.role is distinct from 'main' then raise exception 'MERGE_OWNER'; end if;
  if p_keep is null or p_drop is null or p_keep=p_drop then raise exception 'MERGE_STALE'; end if;
  -- Match office_push's transaction lock: no ordinary write can interleave after this point.
  perform pg_advisory_xact_lock(20261210);
  select * into survivor from app.records where kind='cases' and id=p_keep and not deleted;
  select * into source_case from app.records where kind='cases' and id=p_drop and not deleted;
  if survivor.id is null or source_case.id is null
    or (survivor.data->>'number')::bigint >= (source_case.data->>'number')::bigint
    or coalesce(survivor.data->'stamp','null'::jsonb) is distinct from coalesce(p_keep_stamp,'null'::jsonb)
    or coalesce(source_case.data->'stamp','null'::jsonb) is distinct from coalesce(p_drop_stamp,'null'::jsonb)
  then raise exception 'MERGE_STALE'; end if;
  select coalesce(jsonb_agg(data order by id),'[]'::jsonb) into linked_before
    from app.records where kind='archive' and not deleted and data->>'caseId' in (p_keep,p_drop);
  if linked_before is distinct from p_archive_before then raise exception 'MERGE_STALE'; end if;

  original_files := coalesce(survivor.data->'files','[]'::jsonb);
  source_files := coalesce(source_case.data->'files','[]'::jsonb);
  retained := p_keep_data->'files';
  if p_keep_data->>'id' is distinct from p_keep
    or p_keep_data->'number' is distinct from survivor.data->'number'
    or p_keep_data->'clientId' is distinct from survivor.data->'clientId'
    or p_keep_data->'ref' is distinct from coalesce(nullif(survivor.data->'ref','""'::jsonb),source_case.data->'ref')
    or jsonb_typeof(retained) is distinct from 'array'
    or not (retained @> original_files and (original_files || source_files) @> retained)
    or exists (select 1 from jsonb_array_elements(retained) f group by f->>'id' having count(*)>1)
    or not coalesce(p_keep_data->'history','[]'::jsonb) @>
      (coalesce(survivor.data->'history','[]'::jsonb)||coalesce(source_case.data->'history','[]'::jsonb))
  then raise exception 'MERGE_INVALID'; end if;

  for item in select value from jsonb_array_elements(original_files || source_files) loop
    select r.data, r.id, b.complete into row_meta from app.records r left join app.blobs b using(kind,id)
      where r.kind='files' and r.id=item->>'id' and not r.deleted;
    if row_meta.id is null or row_meta.complete is distinct from true
      or coalesce(row_meta.data->>'caseId','') not in (p_keep,p_drop)
    then raise exception 'MERGE_FILES'; end if;
    if retained @> jsonb_build_array(item) then
      if row_meta.data->>'caseId'=p_drop then
        items := items || jsonb_build_array(jsonb_build_object('kind','files','id',row_meta.id,'data',jsonb_set(row_meta.data,'{caseId}',to_jsonb(p_keep))));
      end if;
    elsif exists(select 1 from jsonb_array_elements(retained) f where f->'name'=item->'name' and f->'size'=item->'size')
      and row_meta.data->>'caseId'=p_drop then
      items := items || jsonb_build_array(jsonb_build_object('kind','files','id',row_meta.id,'del',true));
    else raise exception 'MERGE_INVALID'; end if;
  end loop;
  if exists(select 1 from app.records r where r.kind='files' and not r.deleted and r.data->>'caseId'=p_drop
    and not exists(select 1 from jsonb_array_elements(original_files||source_files) f where f->>'id'=r.id))
  then raise exception 'MERGE_FILES'; end if;
  for row_meta in select id,data from app.records where kind='archive' and not deleted and data->>'caseId'=p_drop loop
    items := items || jsonb_build_array(jsonb_build_object('kind','archive','id',row_meta.id,'data',jsonb_set(row_meta.data,'{caseId}',to_jsonb(p_keep))));
  end loop;

  stamp := clock_timestamp();
  old_audit := case when jsonb_typeof(source_case.data->'caseAudit')='array' then source_case.data->'caseAudit' else '[]'::jsonb end;
  new_audit := jsonb_build_object('id',gen_random_uuid(),'by',actor.username,'at',stamp,'changes',jsonb_build_array(jsonb_build_object('field','caseMerge',
    'to',format('من مسلسل %s (%s) إلى مسلسل %s (%s)',source_case.data->>'number',source_case.data->>'ref',survivor.data->>'number',survivor.data->>'ref'))));
  survivor_data := (p_keep_data - 'caseEditBase') || jsonb_build_object('stamp',stamp,'caseAudit',old_audit||jsonb_build_array(new_audit));
  items := jsonb_build_array(jsonb_build_object('kind','cases','id',p_keep,'data',survivor_data)) || items
    || jsonb_build_array(jsonb_build_object('kind','cases','id',p_drop,'del',true));
  result := public.office_push(p_token,items);
  if (result->>'accepted')::int is distinct from jsonb_array_length(items)
    or jsonb_array_length(coalesce(result->'rejected','[]'::jsonb))<>0
  then raise exception 'MERGE_REJECTED'; end if;
  return jsonb_build_object('kept',p_keep);
end;
$merge$;

revoke all on function public.office_merge_cases_v1(text,text,text,jsonb,jsonb,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.office_merge_cases_v1(text,text,text,jsonb,jsonb,jsonb,jsonb) to anon;
notify pgrst,'reload schema';
commit;
