-- Add private attachment storage without rewriting existing records, sessions or legacy files.
-- Deliberately keep verified legacy chunks as a rollback copy; do not run TRUNCATE/DELETE on them.
begin;
set local lock_timeout='5s';
set local statement_timeout='20s';
insert into storage.buckets (id,name,public,file_size_limit)
values ('office-attachments-v1','office-attachments-v1',false,50000000);

alter table app.blobs add column object_path text;
create unique index office_blob_object_path on app.blobs(object_path) where object_path is not null;
create table app.storage_uploads(
  kind text not null check(kind in ('files','archive')),
  id text not null check(length(id) between 1 and 80),
  path text not null unique,
  owner_name text not null,
  size_bytes bigint not null check(size_bytes between 0 and 50000000),
  mime text not null,
  expires_at timestamptz not null,
  primary key(kind,id)
);
create table app.storage_copies(
  path text primary key, proof_hash text not null, expires_at timestamptz not null
);
create table app.storage_gc(path text primary key);
alter table app.storage_uploads enable row level security;
alter table app.storage_copies enable row level security;
alter table app.storage_gc enable row level security;
revoke all on app.storage_uploads,app.storage_copies,app.storage_gc from public,anon,authenticated;

create function app.office_lock_attachment(k text,i text) returns void language sql
set search_path=pg_catalog as $$ select pg_advisory_xact_lock(hashtext('office-attachment:' || k),hashtext(i)); $$;

-- This helper is used only for the Storage API's database request, not to grant a direct object-table API.
create function app.office_storage_allowed(op text,bucket text,p text) returns boolean language plpgsql stable security definer
set search_path=pg_catalog,app,extensions as $$
declare h jsonb; m text; a app.accounts;
begin
  if bucket is distinct from 'office-attachments-v1' or p is null then return false; end if;
  h := coalesce(nullif(current_setting('request.headers',true),''),'{}')::jsonb;
  m := current_setting('request.method',true);
  if p is distinct from h->>'x-office-object' then return false; end if;
  if h ? 'x-office-copy' then
    return ((op='insert' and m='POST') or (op='select' and m='POST') or (op in ('select','delete') and m='DELETE'))
      and exists(select 1 from app.storage_copies c where c.path=p and c.expires_at>now()
        and c.proof_hash=encode(extensions.digest(h->>'x-office-copy','sha256'),'hex'));
  end if;
  if length(coalesce(h->>'x-office-session','')) <> 48 then return false; end if;
  begin a:=app.who(h->>'x-office-session'); exception when raise_exception then return false; end;
  if op in ('select','delete') and m='DELETE' then return exists(select 1 from app.storage_gc g where g.path=p); end if;
  if op in ('insert','select') and m='POST' then
    return exists(select 1 from app.storage_uploads u where u.path=p and u.owner_name=a.username and u.expires_at>now());
  end if;
  return false;
end $$;
revoke all on function app.office_storage_allowed(text,text,text) from public,anon,authenticated;
-- SQL's policy expression resolves this function at creation; runtime requires EXECUTE, not schema USAGE.
grant execute on function app.office_storage_allowed(text,text,text) to anon;
create policy office_attachment_insert on storage.objects for insert to anon
  with check(app.office_storage_allowed('insert',bucket_id,name));
create policy office_attachment_select on storage.objects for select to anon
  using(app.office_storage_allowed('select',bucket_id,name));
create policy office_attachment_delete on storage.objects for delete to anon
  using(app.office_storage_allowed('delete',bucket_id,name));
-- PostgreSQL combines permissive policies with OR. Prevent a policy added to a different bucket
-- later from widening access to this bucket.
create policy office_attachment_insert_guard on storage.objects as restrictive for insert to anon,authenticated
  with check(bucket_id<>'office-attachments-v1' or app.office_storage_allowed('insert',bucket_id,name));
create policy office_attachment_select_guard on storage.objects as restrictive for select to anon,authenticated
  using(bucket_id<>'office-attachments-v1' or app.office_storage_allowed('select',bucket_id,name));
create policy office_attachment_delete_guard on storage.objects as restrictive for delete to anon,authenticated
  using(bucket_id<>'office-attachments-v1' or app.office_storage_allowed('delete',bucket_id,name));
create policy office_attachment_update_guard on storage.objects as restrictive for update to anon,authenticated
  using(bucket_id<>'office-attachments-v1') with check(bucket_id<>'office-attachments-v1');
grant execute on function app.office_storage_allowed(text,text,text) to authenticated;

create function public.office_storage_start(p_token text,p_kind text,p_id text,p_size bigint,p_mime text) returns jsonb
language plpgsql security definer set search_path=pg_catalog,app as $$
declare a app.accounts; u app.storage_uploads; r app.records;
begin
  a:=app.who(p_token);
  if p_kind is null or p_kind not in ('files','archive') or p_id is null or length(p_id) not between 1 and 80 or p_size is null or p_size<0 then raise exception 'BAD'; end if;
  perform app.office_lock_attachment(p_kind,p_id);
  if exists(select 1 from app.blobs b where b.kind=p_kind and b.id=p_id and b.complete) then return jsonb_build_object('exists',true); end if;
  if p_size>50000000 then raise exception 'FILE_TOO_LARGE'; end if;
  select * into r from app.records where kind=p_kind and id=p_id;
  if found and (a.role<>'main' or r.deleted) then raise exception 'FORBIDDEN'; end if;
  select * into u from app.storage_uploads where kind=p_kind and id=p_id for update;
  if found then
    if u.expires_at<=now() then
      insert into app.storage_gc values(u.path) on conflict do nothing;
      delete from app.storage_uploads where kind=p_kind and id=p_id;
    elsif u.owner_name=a.username and u.size_bytes=p_size and u.mime=left(coalesce(p_mime,''),120) then
      return jsonb_build_object('path',u.path);
    else raise exception 'BUSY';
    end if;
  end if;
  insert into app.storage_uploads values(p_kind,p_id,'attachments/'||gen_random_uuid()::text,a.username,p_size,left(coalesce(p_mime,''),120),now()+interval '1 hour') returning * into u;
  return jsonb_build_object('path',u.path);
end $$;

create function public.office_storage_finish(p_token text,p_kind text,p_id text,p_path text) returns jsonb
language plpgsql security definer set search_path=pg_catalog,app as $$
declare a app.accounts; u app.storage_uploads; stored_size bigint; done boolean;
begin
  a:=app.who(p_token);
  perform app.office_lock_attachment(p_kind,p_id);
  select * into u from app.storage_uploads where kind=p_kind and id=p_id and path=p_path for update;
  if not found then
    if exists(select 1 from app.blobs b where b.kind=p_kind and b.id=p_id and b.complete) then return jsonb_build_object('complete',true); end if;
    raise exception 'UPLOAD_EXPIRED';
  end if;
  if u.owner_name<>a.username or u.expires_at<=now() then raise exception 'FORBIDDEN'; end if;
  select (metadata->>'size')::bigint into stored_size from storage.objects where bucket_id='office-attachments-v1' and name=p_path;
  if not found then return jsonb_build_object('complete',false); end if;
  if stored_size is distinct from u.size_bytes then raise exception 'UPLOAD_SIZE_MISMATCH'; end if;
  -- A legacy upload may have finished in parallel; never replace its complete contents.
  if exists(select 1 from app.records where kind=p_kind and id=p_id and deleted) then
    raise exception 'FORBIDDEN';
  end if;
  insert into app.blobs(kind,id,n,size,mime,complete,object_path)
    values(p_kind,p_id,0,stored_size,u.mime,true,u.path)
    on conflict(kind,id) do update set n=0,size=stored_size,mime=u.mime,complete=true,object_path=u.path where not app.blobs.complete
    returning true into done;
  if not coalesce(done,false) then insert into app.storage_gc values(u.path) on conflict do nothing; end if;
  delete from app.storage_uploads where kind=p_kind and id=p_id;
  return jsonb_build_object('complete',true);
end $$;

create function public.office_storage_find(p_token text,p_kind text,p_id text) returns jsonb
language plpgsql security definer set search_path=pg_catalog,app as $$
declare a app.accounts; b app.blobs;
begin
  a:=app.who(p_token);
  select bl.* into b from app.blobs bl join app.records r using(kind,id)
    where bl.kind=p_kind and bl.id=p_id and bl.complete and not r.deleted;
  if not found then return jsonb_build_object('missing',true); end if;
  return jsonb_build_object('path',b.object_path,'size',b.size,'mime',b.mime,'legacy',b.n>0);
end $$;

-- The existing deletion and role checks remain authoritative. Queue object cleanup only after deletion.
create function app.office_queue_storage_delete() returns trigger language plpgsql security definer set search_path=pg_catalog,app as $$
begin
  if old.object_path is not null then insert into app.storage_gc values(old.object_path) on conflict do nothing; end if;
  return old;
end $$;
create trigger office_queue_storage_delete after delete on app.blobs for each row execute function app.office_queue_storage_delete();

create function public.office_storage_gc(p_token text) returns jsonb
language plpgsql security definer set search_path=pg_catalog,app as $$
declare a app.accounts;
begin
  a:=app.who(p_token);
  delete from app.storage_gc g where not exists(select 1 from storage.objects o where o.bucket_id='office-attachments-v1' and o.name=g.path);
  return coalesce((select jsonb_agg(path) from (select path from app.storage_gc order by path limit 5) q),'[]'::jsonb);
end $$;

revoke all on function public.office_storage_start(text,text,text,bigint,text),public.office_storage_finish(text,text,text,text),public.office_storage_find(text,text,text),public.office_storage_gc(text) from public,anon,authenticated;
grant execute on function public.office_storage_start(text,text,text,bigint,text),public.office_storage_finish(text,text,text,text),public.office_storage_find(text,text,text),public.office_storage_gc(text) to anon;
notify pgrst,'reload schema';
commit;
