import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import {createPreview,isAccountPath,localSessionCookies} from './production-preview.mjs';
const listen=server=>new Promise(resolve=>server.listen(0,'127.0.0.1',()=>resolve(server.address().port)));
const close=server=>new Promise(resolve=>{server.closeAllConnections?.();server.close(resolve);});
test('centralizes only explicit account paths; application APIs remain local',()=>{
 for(const p of ['/api/auth/sign-in/oauth2','/api/auth/callback/oidc?code=x','/auth/v1/oauth/authorize?state=x','/oauth/consent?id=x','/oauth/consent-assets/login.css','/public/v1/auth-config'])assert.equal(isAccountPath(p),true,p);
 for(const p of ['/rpc/threads','/api/computers/screen','/api/authentication','/oauth/consent-evil','/public/v1/anything'])assert.equal(isAccountPath(p),false,p);
 assert.throws(()=>createPreview({development:true,applicationApi:'https://evil.test'}));
 assert.throws(()=>createPreview({applicationApi:'http://127.0.0.1:3104'}));
});
test('maps signed session cookie names without logging or changing token bytes and rejects ambiguous sessions',()=>{
 assert.equal(localSessionCookies('__Secure-better-auth.session_token=signed%3Dtoken; other=x'),'better-auth.session_token=signed%3Dtoken; other=x');
 assert.equal(localSessionCookies('__Secure-better-auth.oauth_state=nonce; better-auth.oauth_state=other'),'__Secure-better-auth.oauth_state=nonce; better-auth.oauth_state=other');
 assert.throws(()=>localSessionCookies('__Secure-better-auth.session_token=a; better-auth.session_token=b'));
});
test('HTTP application RPC and user data are served by the local backend with its original Origin',async()=>{
 const seen=[];
 const api=http.createServer((req,res)=>{seen.push({url:req.url,origin:req.headers.origin,cookie:req.headers.cookie});res.setHeader('content-type','application/json');res.end(JSON.stringify({servedBy:'local-backend',value:'https://www.mycellios.com/original'}));});
 const ui=http.createServer((_req,res)=>res.end('LOCAL_UI'));
 const apiPort=await listen(api),uiPort=await listen(ui);
 const reserve=net.createServer();const port=await listen(reserve);await close(reserve);
 const gateway=createPreview({port,hostname:'127.0.0.1',development:true,preview:`http://127.0.0.1:${uiPort}`,applicationApi:`http://127.0.0.1:${apiPort}`});await new Promise(r=>gateway.listen(port,'127.0.0.1',r));
 const origin=`http://127.0.0.1:${port}`;
 try {
  const r=await fetch(origin+'/rpc/threads',{headers:{origin,cookie:'__Secure-better-auth.session_token=signed'}});
  assert.deepEqual(await r.json(),{servedBy:'local-backend',value:'https://www.mycellios.com/original'});
  assert.deepEqual(seen,[{url:'/rpc/threads',origin,cookie:'better-auth.session_token=signed'}]);
  assert.equal(await(await fetch(origin+'/app')).text(),'LOCAL_UI');
  assert.equal((await fetch(origin+'/rpc/threads',{headers:{origin:'https://evil.test'}})).status,403);
  assert.equal((await fetch(origin+'/api/auth/%2F..%2Frpc')).status,400);
  assert.equal((await fetch(origin+'/rpc/threads',{headers:{cookie:'__Secure-better-auth.session_token=a; better-auth.session_token=b'}})).status,400);
  assert.equal(seen.length,1);
 }finally{await close(gateway);await close(ui);await close(api);}
});
test('HMR is restricted to the fixed Vite socket with no account cookies or bearer',async()=>{
 let received;
 const vite=http.createServer();const remotes=new Set();
 vite.on('upgrade',(req,socket)=>{remotes.add(socket);socket.on('close',()=>remotes.delete(socket));received=req.headers;socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Protocol: vite-hmr\r\n\r\n');});
 const vp=await listen(vite),reserve=net.createServer(),port=await listen(reserve);await close(reserve);
 const gateway=createPreview({port,hostname:'127.0.0.1',development:true,preview:`http://127.0.0.1:${vp}`,applicationApi:'http://127.0.0.1:3104'});await new Promise(r=>gateway.listen(port,'127.0.0.1',r));
 const request=(path,origin)=>new Promise((resolve,reject)=>{const q=http.request({hostname:'127.0.0.1',port,path,headers:{connection:'Upgrade',upgrade:'websocket','sec-websocket-protocol':'vite-hmr',origin,cookie:'private=value',authorization:'Bearer private'}},res=>{res.resume();resolve(res.statusCode);});q.on('upgrade',(_r,s)=>{s.destroy();resolve(101);});q.on('error',reject);q.end();});
 try{assert.equal(await request('/__vite_hmr?token=opaque',`http://127.0.0.1:${port}`),101);assert.equal(received.cookie,undefined);assert.equal(received.authorization,undefined);assert.equal(await request('/rpc/socket',`http://127.0.0.1:${port}`),403);assert.equal(await request('/__vite_hmr','https://evil.test'),403);}finally{for(const s of remotes)s.destroy();await close(gateway);await close(vite);}
});
