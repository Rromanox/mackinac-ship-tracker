// Saves pictures sent by the 3D page on this computer (test tool)
import http from 'node:http';import fs from 'node:fs';import path from 'node:path';
const D=process.argv[2];
http.createServer((q,r)=>{r.setHeader('Access-Control-Allow-Origin','http://localhost:4173');r.setHeader('Access-Control-Allow-Headers','*');if(q.method!=='POST')return r.end('ok');const n=new URL(q.url,'http://x').pathname.slice(1);if(!/^[a-z0-9-]+\/[a-z0-9-]+\.jpg$/.test(n)){r.statusCode=400;return r.end()}
const b=[];q.on('data',c=>b.push(c)).on('end',()=>{const f=path.join(D,n);fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,Buffer.concat(b));r.end('ok')})}).listen(4310,'127.0.0.1',()=>console.log('ready'));
