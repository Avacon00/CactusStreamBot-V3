import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DeckClient } from './client.mjs';
test('discovers the actual gateway port and sends a paired action', async () => {
 const calls=[];
 const client=new DeckClient(async (url, init) => {
  calls.push([url,init]);
  if(url.endsWith('/')) return Response.json(url.includes('18456') ? {app:'cactus',instanceId:'app-1'} : {});
  if(url.endsWith('/pair')) return Response.json({token:'secret',instanceId:'app-1'});
  return Response.json({ok:true,result:{id:'clip-1'}});
 });
 const credentials=await client.pair('ABCD-EFGH');
 assert.equal(credentials.instanceId,'app-1');
 assert.deepEqual(await client.request('action',{action:'clip'}),{ok:true,result:{id:'clip-1'}});
 assert.equal(calls.at(-1)[0],'http://127.0.0.1:18456/api/deck/action');
 assert.equal(calls.at(-1)[1].headers.Authorization,'Bearer secret');
});
test('reports provider failures and never retries an action', async () => {
 let count=0;
 const client=new DeckClient(async (url) => { if(url.endsWith('/')) return Response.json({app:'cactus',instanceId:'app-1'}); count++; return Response.json({error:'Twitch offline'},{status:422}); },{token:'secret',instanceId:'app-1'});
 await assert.rejects(client.request('action',{action:'clip'}),/Twitch offline/); assert.equal(count,1);
});
test('rejects overlapping pairing without losing successful credentials', async () => {
 let release;
 const wait=new Promise(resolve=>{release=resolve;});
 const client=new DeckClient(async url=>{
  if(url.endsWith('/'))return Response.json({app:'cactus',instanceId:'app-1'});
  await wait;return Response.json({token:'valid-token',instanceId:'app-1'});
 });
 const first=client.pair('ABCD-EFGH');
 await assert.rejects(client.pair('ABCD-EFGH'),/progress/);
 release();await first;assert.equal(client.credentials.token,'valid-token');
});
test('port-qualified pairing code targets the intended gateway', async () => {
 const calls=[];
 const client=new DeckClient(async (url, init)=>{calls.push([url,init]);return Response.json(url.endsWith('/')?{app:'cactus',instanceId:'second'}:{token:'second-token',instanceId:'second'});});
 await client.pair('ABCD-EFGH:18456');
 assert.equal(calls[0][0],'http://127.0.0.1:18456/');
 assert.equal(calls[1][0],'http://127.0.0.1:18456/api/deck/pair');
 assert.deepEqual(JSON.parse(calls[1][1].body),{code:'ABCD-EFGH'});
 assert.equal(client.credentials.instanceId,'second');
});
test('tells a revoked pairing apart from an unreachable app and keeps the token', async () => {
 let mode='ok';
 const client=new DeckClient(async url=>{
  if(mode==='down') throw new Error('ECONNREFUSED');
  if(url.endsWith('/')) return Response.json({app:'cactus',instanceId:'app-1'});
  if(url.endsWith('/pair')) return mode==='badcode'?Response.json({error:'Pairing code invalid'},{status:401}):Response.json({token:'fresh',instanceId:'app-1'});
  return mode==='revoked'?Response.json({error:'Plugin is not paired'},{status:401}):Response.json({paired:true});
 });
 assert.equal(await client.status(),'unpaired');
 client.credentials={token:'secret',instanceId:'app-1'};
 assert.equal(await client.status(),'paired');
 mode='down'; assert.equal(await client.status(),'offline'); assert.equal(client.credentials.token,'secret');
 mode='revoked'; assert.equal(await client.status(),'revoked'); assert.equal(client.credentials.token,'secret');
 mode='badcode'; await assert.rejects(client.pair('ABCD-EFGH'),/invalid/); assert.equal(client.contact,'revoked');
 mode='ok'; await client.pair('ABCD-EFGH'); assert.equal(await client.status(),'paired'); assert.equal(client.credentials.token,'fresh');
});
