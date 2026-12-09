/** Local-only gateway client. Never retries mutating requests. */
export class DeckClient {
 /** @param {typeof fetch} fetcher @param {{token?:string,instanceId?:string}} credentials */
 constructor(fetcher=fetch, credentials={}) { this.fetcher=fetcher; this.credentials=credentials; this.base=null; this.pairing=false; /** @type {'unknown'|'paired'|'revoked'|'offline'} */ this.contact='unknown'; }
 /** Kopplungsstatus, frisch beim Gateway erfragt: Ein gespeichertes Token allein beweist keine gültige Kopplung. */
 async status() {
  if(!this.credentials.token) return 'unpaired';
  try { await this.request('status'); } catch { /* request() hat den Grund vermerkt. */ }
  return this.contact;
 }
 async discover() {
  for(let port=18455;port<=18484;port++) {
   const base=`http://127.0.0.1:${port}`;
   try { const r=await this.fetcher(`${base}/`,{signal:AbortSignal.timeout(300)}); const info=await r.json();
    if(r.ok && info.app==='cactus' && (!this.credentials.instanceId || info.instanceId===this.credentials.instanceId)) { this.base=base; return base; }
   } catch { /* Try next port; no action has been sent. */ }
  }
  throw new Error('CactusStreamBot gateway unavailable');
 }
 async pair(code) {
  if(this.pairing) throw new Error('Pairing already in progress');
  this.pairing=true;
  const previous=this.credentials; this.credentials={}; this.base=null;
  try {
   const qualified=/^([A-Z2-9]{4}-[A-Z2-9]{4}):(\d{5})$/.exec(code);
   if(qualified) {
    const port=Number(qualified[2]);
    if(port<18455 || port>18484) throw new Error('Invalid gateway port');
    const base=`http://127.0.0.1:${port}`;
    const response=await this.fetcher(`${base}/`,{signal:AbortSignal.timeout(1000)});
    const info=await response.json();
    if(!response.ok || info.app!=='cactus') throw new Error('Cactus gateway unavailable');
    this.base=base; code=qualified[1];
   } else if(code.includes(':')) throw new Error('Invalid pairing code');
   const result=await this.request('pair',{code}); this.credentials=result; this.contact='paired'; return result;
  } catch(error) { this.credentials=previous; this.base=null; throw error; }
  finally { this.pairing=false; }
 }

 async request(path, body) {
  const token=this.credentials.token;
  // Nur eine Antwort zum noch gespeicherten Token sagt etwas über die Kopplung aus. Das Token bleibt immer erhalten.
  const note=(/** @type {'paired'|'revoked'|'offline'} */ contact) => { if(path!=='pair' && token===this.credentials.token) this.contact=contact; };
  let response;
  try {
   if(!this.base) await this.discover();
   response=await this.fetcher(`${this.base}/api/deck/${path}`,{method:body?'POST':'GET', headers:{'Content-Type':'application/json',Authorization:`Bearer ${token??''}`},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(10000)});
  } catch(error) { this.base=null; note('offline'); throw error; }
  if(response.status===401) note('revoked');
  else if(response.ok || response.status===422) note('paired');
  const data=await response.json();
  if(!response.ok) throw new Error(data.error || `Gateway error ${response.status}`);
  return data;
 }
}
