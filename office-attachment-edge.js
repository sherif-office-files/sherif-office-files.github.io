// Deployment keeps the service key inside Supabase. Never call Storage GET from the app.
const ORIGIN='https://sherif-office-files.github.io';
const BUCKET='office-attachments-v1';
const cors={'Access-Control-Allow-Origin':ORIGIN,'Access-Control-Allow-Methods':'POST, OPTIONS','Access-Control-Allow-Headers':'apikey, authorization, content-type','Cache-Control':'private, no-store, max-age=0','Vary':'Origin','X-Content-Type-Options':'nosniff'};
const reply=(status,code)=>new Response(JSON.stringify({code}),{status,headers:{...cors,'Content-Type':'application/json'}});
Deno.serve(async req=>{
 if(req.headers.get('origin')!==ORIGIN)return reply(403,'ORIGIN');
 if(req.method==='OPTIONS')return new Response(null,{status:204,headers:cors});
 if(req.method!=='POST')return reply(405,'METHOD');
 try{
  const {p_token,p_kind,p_id}=await req.json();
  if(typeof p_token!=='string'||!(/^[0-9a-f]{48}$/).test(p_token)||!['files','archive'].includes(p_kind)||typeof p_id!=='string'||p_id.length<1||p_id.length>80)return reply(400,'BAD');
  const url=Deno.env.get('SUPABASE_URL'),anon=Deno.env.get('SUPABASE_ANON_KEY'),service=Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if(!url||!anon||!service)return reply(503,'UNAVAILABLE');
  const lookup=await fetch(url+'/rest/v1/rpc/office_storage_find',{method:'POST',headers:{apikey:anon,Authorization:'Bearer '+anon,'Content-Type':'application/json'},body:JSON.stringify({p_token,p_kind,p_id}),redirect:'error'});
  const meta=await lookup.json();
  if(!lookup.ok)return meta?.message==='AUTH'?reply(401,'AUTH'):reply(503,'UNAVAILABLE');
  if(!meta.path)return reply(404,'MISSING');
  if(!(/^attachments\/[0-9a-f-]{36}$/).test(meta.path))return reply(502,'UNAVAILABLE');
  const upstream=await fetch(url+'/storage/v1/object/authenticated/'+BUCKET+'/'+meta.path,{headers:{apikey:service,Authorization:'Bearer '+service,'Cache-Control':'no-store'},redirect:'error'});
  if(!upstream.ok)return [400,404].includes(upstream.status)?reply(404,'MISSING'):reply(502,'UNAVAILABLE');
  return new Response(upstream.body,{status:200,headers:{...cors,'Content-Type':'application/octet-stream'}});
 }catch{return reply(503,'UNAVAILABLE');}
});
