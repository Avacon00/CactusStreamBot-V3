import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundle } from '../build.mjs';

const plugin = fileURLToPath(new URL('../com.cactusstreambot.deck.sdPlugin/', import.meta.url));

/** Liest die Textnachrichten eines Clients (maskierte WebSocket-Frames bis 64 KiB). */
function readFrames(socket, onMessage) {
 let buffer=Buffer.alloc(0);
 socket.on('data', chunk => {
  buffer=Buffer.concat([buffer,chunk]);
  while(buffer.length>=6) {
   let length=buffer[1]&0x7f; let offset=2;
   if(length===126) { length=buffer.readUInt16BE(2); offset=4; }
   if(buffer.length<offset+4+length) return;
   const mask=buffer.subarray(offset,offset+4);
   const payload=Buffer.from(buffer.subarray(offset+4,offset+4+length).map((byte,i)=>byte^mask[i%4]));
   if((buffer[0]&0x0f)===1) onMessage(JSON.parse(payload.toString('utf8')));
   buffer=buffer.subarray(offset+4+length);
  }
 });
}

// Der Fehler, den dieser Test abfängt: Ein Bibliotheks-Update ließ das Plugin schon beim Verbinden abstürzen,
// während Typprüfung, Bündelung und Client-Tests grün blieben.
test('the bundled plugin starts, registers and asks for its settings', async () => {
 const folder=await mkdtemp(join(tmpdir(),'cactus-deck-'));
 const server=createServer();
 let child;
 try {
  await copyFile(join(plugin,'manifest.json'),join(folder,'manifest.json'));
  await copyFile(join(plugin,'package.json'),join(folder,'package.json'));
  await bundle(join(folder,'bin','plugin.js'));
  const events=[]; let output=''; let done;
  const finished=new Promise(resolve=>{done=resolve;});
  server.on('upgrade',(request,socket)=>{
   const accept=createHash('sha1').update(`${request.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
   socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
   socket.on('error',()=>{});
   readFrames(socket,message=>{ events.push(message.event); if(message.event==='getGlobalSettings') done(); });
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const info={application:{language:'de',platform:'windows',platformVersion:'10',version:'6.9.0',font:'sans'},plugin:{uuid:'com.cactusstreambot.deck',version:'0.1.0.0'},devicePixelRatio:1,colors:{},devices:[]};
  child=spawn(process.execPath,['bin/plugin.js','-port',String(server.address().port),'-pluginUUID','com.cactusstreambot.deck','-registerEvent','registerPlugin','-info',JSON.stringify(info)],{cwd:folder});
  child.stdout.on('data',data=>{output+=data;}); child.stderr.on('data',data=>{output+=data;});
  const exited=new Promise(resolve=>child.once('exit',resolve));
  let timer;
  await Promise.race([finished,exited,new Promise(resolve=>{timer=setTimeout(resolve,10000);})]);
  clearTimeout(timer);
  assert.deepEqual(events,['registerPlugin','getGlobalSettings'],`plugin did not start:\n${output}`);
 } finally {
  child?.kill();
  server.closeAllConnections(); server.close();
  await rm(folder,{recursive:true,force:true});
 }
});
