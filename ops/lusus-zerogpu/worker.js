// Browser secrets never reach Hugging Face; provider secrets never reach browsers.
const SITE = 'https://kaan-ozkan.github.io';
const MAX_BODY = 128000, MAX_RESULT = 256000;
const SESSION_TTL=30*86400000;
const failure = (code, message) => ({error:{code,message}});
function stageError(stage,cause) { const error=new Error('Hosted request failed');error.stage=stage;error.causeType=cause?.name;return error; }
const hex=bytes=>Array.from(new Uint8Array(bytes),x=>x.toString(16).padStart(2,'0')).join('');
async function sessionKey(env) {
  return crypto.subtle.importKey('raw',new TextEncoder().encode(env.CHAT_ACCESS_SHA256),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
}
export async function browserSession(env,now=Date.now()) {
  const body=`ai1.${now+SESSION_TTL}.${hex(crypto.getRandomValues(new Uint8Array(16)))}`;
  const signature=await crypto.subtle.sign('HMAC',await sessionKey(env),new TextEncoder().encode('lusus-browser-session:'+body));
  return body+'.'+hex(signature);
}
export async function validBrowserSession(token,env,now=Date.now()) {
  const match=/^(ai1\.(\d{13})\.[a-f0-9]{32})\.([a-f0-9]{64})$/.exec(token);
  if(!env.CHAT_ACCESS_SHA256||!match||Number(match[2])<=now||Number(match[2])>now+SESSION_TTL+60000)return false;
  const signature=Uint8Array.from(match[3].match(/../g),byte=>parseInt(byte,16));
  return crypto.subtle.verify('HMAC',await sessionKey(env),signature,new TextEncoder().encode('lusus-browser-session:'+match[1]));
}
export function spaceOrigin(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || !/^[a-z0-9-]+\.hf\.space$/.test(url.hostname) || url.username || url.password || url.port || url.pathname !== '/' || url.search || url.hash) throw new Error('Invalid Space origin');
  return url.origin;
}
export async function authorized(request, env) {
  const value=request.headers.get('Authorization') || '';
  if (!value.startsWith('Bearer ') || value.length>247 || !env.CHAT_ACCESS_SHA256) return false;
  if(value.startsWith('Bearer ai1.'))return validBrowserSession(value.slice(7),env);
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value.slice(7)));
  const actual=Array.from(new Uint8Array(digest),x=>x.toString(16).padStart(2,'0')).join('');
  // Fixed-length, full comparison rather than an early-exiting string compare.
  let diff=actual.length^env.CHAT_ACCESS_SHA256.length;
  for (let i=0;i<actual.length;i++) diff|=actual.charCodeAt(i)^env.CHAT_ACCESS_SHA256.charCodeAt(i);
  return diff===0;
}
export async function completed(stream) {
  if (!stream) throw new Error('Missing stream');
  const reader=stream.getReader(), decoder=new TextDecoder(); let buffer='', size=0;
  try {
    while (true) {
      const {done,value}=await reader.read();
      if (done) break;
      size+=value.byteLength;if(size>MAX_RESULT)throw new Error('Result too large');
      buffer=(buffer+decoder.decode(value,{stream:true})).replace(/\r\n/g,'\n');
      let end;
      while((end=buffer.indexOf('\n\n'))!==-1) {
        const event=buffer.slice(0,end);buffer=buffer.slice(end+2);
        const type=event.match(/^event:\s*(.*)$/m)?.[1]?.trim();
        const data=event.split('\n').filter(line=>line.startsWith('data:')).map(line=>line.slice(5).trimStart()).join('\n');
        if(type==='error')throw new Error('Provider failed');
        if(type==='complete') {
          const result=JSON.parse(data);
          if(!Array.isArray(result)||!result[0]||typeof result[0]!=='object'||Array.isArray(result[0]))throw new Error('Invalid result');
          return result[0];
        }
      }
    }
    throw new Error('Incomplete result');
  } finally { await reader.cancel().catch(()=>{}); reader.releaseLock(); }
}
export async function callSpace(env, payload, fetcher=fetch, signal) {
  let origin;try {origin=spaceOrigin(env.HF_SPACE_URL);}catch(error){throw stageError('space_origin',error);}
  const headers={'Content-Type':'application/json',Authorization:`Bearer ${env.HF_TOKEN}`};
  // Manual mode is supported by this compatibility date. Non-2xx responses
  // (including redirects) are rejected without forwarding any credentials.
  let queued;try {queued=await fetcher(origin+'/gradio_api/call/chat',{method:'POST',headers,body:JSON.stringify({data:[env.LUSUS_BACKEND_TOKEN,JSON.stringify(payload)]}),signal,redirect:'manual'});}catch(error){throw stageError('queue_fetch',error);}
  if(!queued.ok)throw stageError('queue_http_'+queued.status);
  const {event_id:id}=await queued.json();
  if(typeof id!=='string'||!/^[a-zA-Z0-9_-]{1,100}$/.test(id))throw new Error('Invalid event');
  let result;try {result=await fetcher(origin+'/gradio_api/call/chat/'+id,{headers:{Authorization:`Bearer ${env.HF_TOKEN}`},signal,redirect:'manual'});}catch(error){throw stageError('result_fetch',error);}
  if(!result.ok)throw stageError('result_http_'+result.status);
  try{return await completed(result.body);}catch(error){throw stageError('result_stream',error);}
}
export function validPayload(body) {
  return body && typeof body==='object' && !Array.isArray(body) && !('model' in body) && !('tools' in body) &&
    ['item','market'].includes(body.scope) && (body.scope==='market'||Number.isSafeInteger(body.itemId)&&body.itemId>0&&body.itemId<=10000000) &&
    ['alliance-neutral','horde-neutral','neutral-alliance','neutral-horde'].includes(body.route) &&
    typeof body.briefing==='string' && body.briefing.length<=18000 && Array.isArray(body.messages) && body.messages.length>0 && body.messages.length<=11 && body.messages.length%2===1 &&
    body.messages.every((message,i)=>message && message.role===(i%2?'assistant':'user') && typeof message.text==='string' && message.text.trim() && message.text.length<=(i%2?10000:2000));
}
export default {
  async fetch(request,env) {
    const origin=request.headers.get('Origin'), allowed=origin===SITE;
    const headers={'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Vary':'Origin'};
    if(allowed)Object.assign(headers,{'Access-Control-Allow-Origin':SITE,'Access-Control-Allow-Methods':'GET,POST,OPTIONS','Access-Control-Allow-Headers':'Authorization,Content-Type'});
    const reply=(status,data)=>new Response(status===204?null:JSON.stringify(data),{status,headers});
    if(origin&&!allowed)return reply(403,failure('origin','Use the auction dashboard.'));
    if(request.method==='OPTIONS')return reply(allowed?204:403,{});
    const path=new URL(request.url).pathname;
    const configured=Boolean(env.HF_TOKEN&&env.HF_SPACE_URL&&env.LUSUS_BACKEND_TOKEN&&env.CHAT_ACCESS_SHA256&&env.LUSUS_ENABLED==='1');
    if(path==='/health'&&request.method==='GET')return reply(200,{service:'lusus',backend:'zerogpu',local:false,configured,status:configured?'ready':'ZeroGPU setup or activation is pending. Hosted inference is disabled; your local GPU is not used.'});
    if(request.method!=='POST'||!['/activate','/session','/chat','/cancel'].includes(path))return reply(404,{});
    if(!allowed)return reply(403,failure('origin','Use the auction dashboard.'));
    if(path==='/activate') {
      if(!configured)return reply(503,failure('hosting_disabled','Hosted AI is temporarily unavailable. Try again later.'));
      if(!request.headers.get('Content-Type')?.startsWith('application/json')||Number(request.headers.get('Content-Length'))>256)return reply(400,failure('invalid_request','Invalid activation request.'));
      await request.body?.cancel();
      return reply(200,{authenticated:true,token:await browserSession(env)});
    }
    if(!await authorized(request,env))return reply(401,failure('unauthorized','Activate AI to continue.'));
    if(path==='/session')return reply(200,{authenticated:true});
    if(path==='/cancel')return reply(200,{cancelled:false,message:'Stopped waiting. A queued or running hosted request may continue until its time limit.'});
    if(!configured)return reply(503,failure('hosting_disabled','ZeroGPU setup or activation is pending. No local or paid fallback is used.'));
    let body;
    try {
      if(!request.headers.get('Content-Type')?.startsWith('application/json'))throw new Error();
      if(Number(request.headers.get('Content-Length'))>MAX_BODY)throw new Error();
      // Read a bounded stream even if Content-Length is missing or dishonest.
      const reader=request.body?.getReader();if(!reader)throw new Error();
      let bytes=0;const chunks=[];
      try {while(true){const {done,value}=await reader.read();if(done)break;bytes+=value.length;if(bytes>MAX_BODY)throw new Error();chunks.push(value);}}finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
      const raw=new Uint8Array(bytes);let offset=0;for(const chunk of chunks){raw.set(chunk,offset);offset+=chunk.length;}
      body=JSON.parse(new TextDecoder().decode(raw));if(!validPayload(body))throw new Error();
    } catch {return reply(400,failure('invalid_request','Invalid conversation or request size.'));}
    try {
      const result=await callSpace(env,body,fetch,AbortSignal.any([request.signal,AbortSignal.timeout(110000)]));
      const status=Number.isInteger(result._status)&&result._status>=200&&result._status<=599?result._status:200;delete result._status;
      return reply(status,result);
    } catch (error) {const data=failure('hosted_unavailable','ZeroGPU could not complete the reply. Free quota, queue capacity or startup time may be limiting it. No local or paid fallback was used.');data.error.diagnostic={stage:error.stage||'request_setup',type:error.causeType||error.name};return reply(503,data);}
  }
};
