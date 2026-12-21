\set ON_ERROR_STOP on
begin;
insert into app.accounts(username,salt,rsalt,hash,rhash,role) values ('synthetic-main','x','x','x','x','main'),('synthetic-member','x','x','x','x','member');
insert into app.access(username,device_id,status) values('synthetic-member','test-device','approved');
select app.mk_session('synthetic-main','test-device') as maintok \gset
select app.mk_session('synthetic-member','test-device') as membertok \gset
set local role anon;
select set_config('request.method','POST',true) as method \gset
select public.office_storage_start(:'membertok','files','bin-file',4,'application/pdf')->>'path' as path \gset
select set_config('request.headers',jsonb_build_object('x-office-object',:'path','x-office-session',:'membertok')::text,true) as headers \gset
select 1/nullif(((public.office_storage_finish(:'membertok','files','bin-file',:'path')->>'complete')='false')::int,0) as no_metadata_before_transfer;
insert into storage.objects values('office-attachments-v1',:'path','{"size":4}') returning name;
select 1/nullif(((public.office_storage_finish(:'membertok','files','bin-file',:'path')->>'complete')='true')::int,0) as completed_after_transfer;
select set_config('request.method','GET',true) as method \gset
select 1/nullif((count(*)=0)::int,0) as hidden_until_synced from storage.objects;
reset role;
insert into app.records(kind,id,data) values('files','bin-file','{"id":"bin-file"}');
set local role anon;
select 1/nullif(((public.office_storage_find(:'maintok','files','bin-file')->>'path')=:'path')::int,0) as discoverable_by_office_account;
select 1/nullif((count(*)=0)::int,0) as direct_read_denied_even_to_approved_device from storage.objects;
select set_config('request.headers',jsonb_build_object('x-office-object',:'path')::text,true) as headers \gset
select 1/nullif((count(*)=0)::int,0) as unauthenticated_cannot_read from storage.objects;
reset role;
delete from app.blobs where id='bin-file';
set local role anon;
select set_config('request.headers',jsonb_build_object('x-office-object',:'path','x-office-session',:'membertok')::text,true) as headers \gset
select 1/nullif((count(*)=0)::int,0) as deleted_file_not_downloadable from storage.objects;
select set_config('request.method','DELETE',true) as method \gset
delete from storage.objects where name=:'path' returning name;
select 1/nullif(((public.office_storage_gc(:'membertok'))='[]'::jsonb)::int,0) as storage_gc_closed;
rollback;
