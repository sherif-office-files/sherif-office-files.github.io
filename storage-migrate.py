#!/usr/bin/env python3
"""Stage existing attachments in the same project's private bucket and verify every byte.

Only a database administrator can run this. Reads the public Supabase key from
index.html and the database credential via PostgreSQL's usual environment. Writes
no credentials, identifiers, names or document contents to stdout. Keeps the
original database chunks and existing account/record mappings unchanged.
"""
import base64
import gzip
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import sys
import uuid

import psycopg
import requests

ROOT = Path(__file__).resolve().parent
BUCKET = 'office-attachments-v1'
BASE, ANON = re.search(r"const CLOUD=\{url:'([^']+)',key:'([^']+)'", (ROOT/'index.html').read_text()).groups()
LIMIT = 50000000


def rows(conn, sql, args=None):
    return conn.execute(sql, args).fetchall()


def snapshot(conn, target):
    # Only case data and source attachment bytes, not account credentials or sessions.
    # Use a newly created private file and a consistent database snapshot.
    with conn.transaction():
        conn.execute('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
        fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, 'wb') as raw, gzip.GzipFile(fileobj=raw, mode='wb') as backup:
            for table in ('records','blobs','chunks'):
                with conn.cursor().copy(f'COPY (SELECT row_to_json(t) FROM app.{table} t) TO STDOUT') as source:
                    backup.write(f'--{table}\n'.encode())
                    for item in source:
                        backup.write(bytes(item))
        expected = dict((table,rows(conn, f'SELECT count(*) FROM app.{table}')[0][0]) for table in ('records','blobs','chunks'))
    checked={k:0 for k in expected}
    with gzip.open(target,'rt') as backup:
        for line in backup:
            if line.startswith('--'):
                current=line[2:].strip()
            else:
                if not json.loads(line.replace('\\\\','\\')): raise RuntimeError('invalid backup row')
                checked[current]+=1
    if expected != checked: raise RuntimeError('backup inventory mismatch')
    print(f"Private backup verified: {checked['records']} records, {checked['blobs']} blob descriptors, {checked['chunks']} chunks",flush=True)


def request(session, method, path, proof=None, data=None, suffix=None):
    route = suffix or ('object/authenticated' if method=='GET' else 'object')
    hdr = {'apikey':ANON,'Authorization':'Bearer '+ANON,'x-office-object':path}
    if proof: hdr['x-office-copy']=proof
    if method=='POST': hdr.update({'Content-Type':'application/octet-stream','x-upsert':'false','Cache-Control':'no-store'})
    return session.request(method,f'{BASE}/storage/v1/{route}/{BUCKET}/{path}',headers=hdr,data=data,allow_redirects=False,timeout=(12,90))


def contents(conn,kind,key,n,expected):
    chunks=rows(conn,'select idx,data from app.chunks where kind=%s and id=%s order by idx',(kind,key))
    if [r[0] for r in chunks] != list(range(n)): raise RuntimeError('source chunks missing or inconsistent')
    data=b''.join(base64.b64decode(c,validate=True) for _,c in chunks)
    if len(data)!=expected: raise RuntimeError('source size mismatch')
    return data


def copy_all(conn, limit=None):
    initial=rows(conn,"select b.kind,b.id,b.n,b.size from app.blobs b join app.records r using(kind,id) where b.complete and not r.deleted and b.object_path is null order by b.kind,b.id")
    missing=rows(conn,"select count(*) from app.records r left join app.blobs b using(kind,id) where not r.deleted and r.kind in ('files','archive') and not coalesce(b.complete,false)")[0][0]
    if missing or any(x[3] is None or x[3]>LIMIT or x[2]<1 for x in initial): raise RuntimeError('unresolved source inventory')
    if rows(conn,'select public,file_size_limit from storage.buckets where id=%s',(BUCKET,)) != [(False,LIMIT)]: raise RuntimeError('private bucket not verified')
    copied=0; moved=0
    with requests.Session() as session:
        for kind,key,n,size in initial[:limit]:
            path='attachments/'+str(uuid.uuid4())
            proof=secrets.token_hex(32)
            conn.execute("insert into app.storage_copies values(%s,%s,now()+interval '15 minutes')",(path,hashlib.sha256(proof.encode()).hexdigest()))
            marked=False
            try:
                data=contents(conn,kind,key,n,size)
                response=request(session,'POST',path,proof,data)
                if response.status_code not in (200,201): raise RuntimeError(f'private copy upload HTTP {response.status_code}')
                signed=session.post(f'{BASE}/storage/v1/object/sign/{BUCKET}/{path}',headers={'apikey':ANON,'Authorization':'Bearer '+ANON,'x-office-object':path,'x-office-copy':proof},json={'expiresIn':45},allow_redirects=False,timeout=(12,20))
                if signed.status_code!=200: raise RuntimeError(f'migration verification authorization HTTP {signed.status_code}')
                brief=signed.json().get('signedURL','')
                if not brief.startswith(f'/object/sign/{BUCKET}/{path}?token='): raise RuntimeError('unexpected verification destination')
                protected=session.get(BASE+'/storage/v1'+brief,allow_redirects=False,timeout=(12,30))
                if protected.status_code!=200: raise RuntimeError(f'authorized verification HTTP {protected.status_code}')
                if protected.content != data: raise RuntimeError('destination bytes differ')
                for route in ('object/authenticated','object/public'):
                    blocked=request(session,'GET',path,suffix=route)
                    if blocked.status_code not in (400,401,403,404): raise RuntimeError(f'private object not confirmed HTTP {blocked.status_code}')
                with conn.transaction():
                    conn.execute('select app.office_lock_attachment(%s,%s)',(kind,key))
                    check=rows(conn,'select b.n,b.size,b.object_path,r.deleted from app.blobs b join app.records r using(kind,id) where b.kind=%s and b.id=%s and b.complete for update of b',(kind,key))
                    if check!=[(n,size,None,False)]: raise RuntimeError('source changed before cutover')
                    if contents(conn,kind,key,n,size)!=data: raise RuntimeError('source bytes changed before cutover')
                    conn.execute('update app.blobs set object_path=%s where kind=%s and id=%s',(path,kind,key))
                marked=True
                copied+=1;moved+=size
                print(f'Verified object {copied}/{len(initial)}',flush=True)
            finally:
                try:
                    if not marked:
                        # Check a pending write whose response may have been lost before cleanup.
                        referenced=rows(conn,'select exists(select 1 from app.blobs where object_path=%s)',(path,))[0][0]
                        if not referenced:
                            status=request(session,'DELETE',path,proof).status_code
                            if status not in (200,204,404): print(f'Staging cleanup remains: HTTP {status}', file=sys.stderr)
                finally:
                    conn.execute('delete from app.storage_copies where path=%s',(path,))
    with conn.transaction():
        outstanding = rows(conn,"select count(*) from app.records r left join app.blobs b using(kind,id) where r.kind in ('archive','files') and not r.deleted and (not coalesce(b.complete,false) or b.object_path is null)")[0][0]
        retained = rows(conn,'select count(*) from app.blobs where n>0 and object_path is not null')[0][0]
        metadata_matches = rows(conn,"select count(*) from app.blobs b join storage.objects o on o.bucket_id=%s and o.name=b.object_path and (o.metadata->>'size')::bigint=b.size",(BUCKET,))[0][0]
    print(f'Copied and matched byte-for-byte: {copied} ({moved} bytes). Original copies retained: {retained}. Storage metadata matches: {metadata_matches}. Outstanding live attachments: {outstanding}.',flush=True)
    if (outstanding and limit is None) or metadata_matches<retained: raise RuntimeError('final inventory mismatch')


def main():
    with psycopg.connect(autocommit=True,connect_timeout=10) as conn:
        if len(sys.argv)==3 and sys.argv[1]=='backup': snapshot(conn,sys.argv[2]); return
        if sys.argv[1:]==['copy']: copy_all(conn); return
        if len(sys.argv)==3 and sys.argv[1]=='copy':
            limit=int(sys.argv[2])
            if limit<1: raise RuntimeError('batch size must be positive')
            copy_all(conn, limit); return
    raise RuntimeError('usage: storage-migrate.py backup FILE | copy')


if __name__=='__main__':
    try: main()
    except Exception as exc:
        if isinstance(exc,RuntimeError): print(str(exc),file=sys.stderr)
        else: print(type(exc).__name__+': migration stopped without changing unpublished app',file=sys.stderr)
        sys.exit(1)
