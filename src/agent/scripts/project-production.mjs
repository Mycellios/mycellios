// Explicit production-database development profile. No dotenv, migrations or workers.
// SSH transports the allowlisted configuration directly into this process' memory.
import {spawn} from 'node:child_process';
import {createRequire} from 'node:module';
import net from 'node:net';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {projectLocalEnvironment} from './project-local-env.mjs';
import {createPreview} from './production-preview.mjs';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const require=createRequire(import.meta.url);
const mode=process.argv[2];
const sshArgs=['-T','-o','BatchMode=yes','-o','ConnectTimeout=8','-o','ConnectionAttempts=1','-o','ServerAliveInterval=10','-o','ServerAliveCountMax=3'];
const host='hetzner-apps-prod', tunnelPort=55439;
const children=new Set();
let gateway;
let stopping=false;
function child(command,args,options={}) {
  const p=spawn(command,args,{cwd:root,windowsHide:true,...options});
  children.add(p);p.on('exit',()=>children.delete(p));return p;
}
function stop(code=0){if(stopping)return;stopping=true;gateway?.close();gateway?.closeAllConnections();for(const p of children)p.kill();setTimeout(()=>process.exit(code),300).unref();}
for(const sig of ['SIGINT','SIGTERM'])process.once(sig,()=>stop());
function sshConfig(){return new Promise((resolve,reject)=>{
  const p=child('ssh',[...sshArgs,host,'python3 -'],{stdio:['pipe','pipe','pipe']});
  let output=''; const timer=setTimeout(()=>{p.kill();reject(new Error('SSH configuration timed out'));},20000);
  p.stdout.on('data',chunk=>{output+=chunk;if(output.length>65536){p.kill();reject(new Error('SSH response exceeded limit'));}});
  // Never echo remote stderr or response bodies: they may contain configuration.
  p.stderr.resume();
  p.on('error',()=>{clearTimeout(timer);reject(new Error('SSH could not start'));});
  p.on('exit',code=>{clearTimeout(timer);if(code!==0)return reject(new Error('SSH configuration failed'));try{resolve(JSON.parse(output));}catch{reject(new Error('SSH configuration response invalid'));}finally{output='';}});
  p.stdin.end(`import json,subprocess\napi,db=json.loads(subprocess.check_output(['docker','inspect','mycellios-agent-api-20261024','mycellios-agent-postgres-20261024'],timeout=10))\nallowed={'DATABASE_URL','ENCRYPTION_KEY','ENCRYPTION_MASTER_KEYS','BETTER_AUTH_SECRET','CONTENT_ENCRYPTION','OIDC_ISSUER','OIDC_CLIENT_ID','OIDC_CLIENT_SECRET','OIDC_NAME','OIDC_SCOPES','OIDC_ALLOW_SIGNUP_BYPASS','MYCELLIOS_SSO_ENABLED','AUTH_PASSWORD_ENABLED','SIGNUPS_ENABLED','SIGNUP_ALLOWLIST'}\nenv=dict(v.split('=',1) for v in api['Config']['Env'] if '=' in v and v.split('=',1)[0] in allowed)\nshared=set(api['NetworkSettings']['Networks']) & set(db['NetworkSettings']['Networks'])\nassert shared\nip=db['NetworkSettings']['Networks'][sorted(shared)[0]]['IPAddress']\nprint(json.dumps({'env':env,'ip':ip}))\n`);
});}
function portFree(){return new Promise((resolve,reject)=>{
  const server=net.createServer();server.once('error',()=>reject(new Error('Production tunnel port is already in use; refusing to adopt it')));server.listen(tunnelPort,'127.0.0.1',()=>server.close(resolve));
});}
async function probe(env){
  const {Client}=require('pg');const client=new Client({connectionString:env.DATABASE_URL,connectionTimeoutMillis:5000,query_timeout:5000,application_name:'mycellios-development-readonly-probe'});
  try{await client.connect();await client.query('BEGIN READ ONLY');const result=await client.query('SELECT current_database() IS NOT NULL AS database_ok, current_user IS NOT NULL AS user_ok, pg_is_in_recovery() AS replica');if(!result.rows[0]?.database_ok||!result.rows[0]?.user_ok)throw Error();await client.query('ROLLBACK');console.log('POSTGRES_READ_ONLY_OK');}finally{await client.end().catch(()=>{});}
}
async function main(){
  if(!['backend','web','verify','verify-api'].includes(mode))throw new Error('Use project-production.mjs backend|web|verify|verify-api');
  const env={...projectLocalEnvironment(),RAKAZO_PROJECT_LOCAL:'1',RAKAZO_PROJECT_PRODUCTION_DB:'1',WEB_PORT:'5194',WEB_ORIGIN:'http://127.0.0.1:5194',BETTER_AUTH_URL:'http://127.0.0.1:5194',API_PORT:'3104',API_URL:'http://127.0.0.1:3104',API_PROXY_TARGET:'http://127.0.0.1:3104',DATA_DIR:path.join(root,'data','project-production-preview'),DB_POOL_MAX:'2'};
  if(mode==='web'){
    Object.assign(env,{WEB_PORT:'5195',MYCELLIOS_PRODUCTION_HMR:'1'});
    gateway=createPreview({port:5194,hostname:'127.0.0.1',preview:'http://127.0.0.1:5195',development:true,applicationApi:'http://127.0.0.1:3104'});
    gateway.on('error',()=>stop(1));gateway.listen(5194,'127.0.0.1');
    const cli=path.join(path.dirname(require.resolve('vite/package.json')),'bin/vite.js');
    const p=child(process.execPath,[cli,'--host','127.0.0.1','--port','5195','--strictPort'],{cwd:path.join(root,'apps/web'),env,stdio:['ignore','inherit','inherit']});p.on('error',()=>stop(1));p.on('exit',code=>stop(code??1));return;
  }
  await portFree();
  const config=await sshConfig();
  if(!/^\d+\.\d+\.\d+\.\d+$/.test(config.ip))throw new Error('Invalid private database address');
  for(const name of ['DATABASE_URL','ENCRYPTION_KEY','BETTER_AUTH_SECRET'])if(!config.env[name])throw new Error('Required protected production configuration is missing');
  Object.assign(env,config.env);
  const url=new URL(env.DATABASE_URL);url.hostname='127.0.0.1';url.port=String(tunnelPort);url.searchParams.set('application_name','mycellios-development');env.DATABASE_URL=url.href;env.REALTIME_DATABASE_URL=url.href;delete env.DATABASE_MIGRATION_URL;
  if(mode==='verify-api'){url.searchParams.set('options','-c default_transaction_read_only=on -c statement_timeout=15000');env.DATABASE_URL=url.href;env.REALTIME_DATABASE_URL=url.href;env.MYCELLIOS_PRODUCTION_PREFLIGHT='1';}
  Object.assign(env,{WEB_ORIGIN:'http://127.0.0.1:5194',BETTER_AUTH_URL:'http://127.0.0.1:5194',API_URL:'http://127.0.0.1:3104',SECRET_STORE:'encrypted',WAKEUP_DRIVER:'graphile',TICKET_BOARD_ENABLED:'false',PHONE_CALLS_ENABLED:'false',MYCELLIOS_DESKTOP_RELAY_ENABLED:'false'});
  for(const key of Object.keys(config.env))delete config.env[key];
  const tunnel=child('ssh',[...sshArgs,'-n','-N','-o','ExitOnForwardFailure=yes','-L',`127.0.0.1:${tunnelPort}:${config.ip}:5432`,host],{stdio:'ignore'});
  let tunnelFailed=false;tunnel.on('error',()=>{tunnelFailed=true;stop(1);});tunnel.on('exit',()=>{tunnelFailed=true;if(!stopping)stop(1);});
  const end=Date.now()+15000;let verified=false;
  while(Date.now()<end&&!tunnelFailed){try{await probe(env);verified=true;break;}catch{await new Promise(r=>setTimeout(r,500));}}
  if(!verified)throw new Error('PostgreSQL read-only verification through owned SSH tunnel failed');
  if(mode==='verify'){stop(0);return;}
  const p=child(process.execPath,['--import','tsx',path.join(root,'scripts','project-production-backend.ts')],{env,stdio:['ignore','inherit','inherit']});
  p.on('error',()=>stop(1));p.on('exit',code=>stop(code??1));
  // Drop the parent references after child creation. Never serialize these values.
  for(const key of Object.keys(env))delete env[key];
}
main().catch(()=>{console.error('Production development profile failed; secrets redacted. Check SSH, tunnel availability and required configuration.');stop(1);});
