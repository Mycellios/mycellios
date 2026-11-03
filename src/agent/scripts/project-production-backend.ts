import {serve} from '@hono/node-server';
import {createApp} from '../apps/api/src/app.js';
import {loadEnv} from '../apps/api/src/env.js';
import {runAsSystem,verifyContentKeys} from '@rakazo/db';

// This composition root deliberately never imports local-server/provisioning/worker.
if(process.env.RAKAZO_PROJECT_PRODUCTION_DB!=='1')throw new Error('Use the managed production-development profile');
const env=loadEnv();
const db=new URL(env.databaseUrl);
if(env.apiHost!=='127.0.0.1'||db.hostname!=='127.0.0.1'||db.port!=='55439')throw new Error('Production development requires its owned loopback tunnel');
try {
  const handles=await createApp({...env,passiveStartup:true});
  const missing=await runAsSystem('verify production development encryption keys',()=>verifyContentKeys(handles.prisma));
  if(missing.length){await handles.stop();throw new Error('Production content keys are incomplete');}
  console.log('CONTENT_KEYS_VERIFIED; passive API startup complete (no workers, migrations, messaging pollers or reconcilers)');
  if(process.env.MYCELLIOS_PRODUCTION_PREFLIGHT==='1'){
    await handles.stop();
    console.log('PASSIVE_API_READ_ONLY_PREFLIGHT_OK');
    process.exit(0);
  }
  const server=serve({fetch:handles.app.fetch,port:env.port,hostname:env.apiHost});
  let stopping=false;
  const stop=async()=>{if(stopping)return;stopping=true;server.close();server.closeAllConnections();await handles.stop();process.exit(0);};
  process.once('SIGINT',()=>void stop());process.once('SIGTERM',()=>void stop());
} catch {
  console.error('Passive production-development API startup failed (configuration and secrets redacted)');
  process.exit(1);
}
