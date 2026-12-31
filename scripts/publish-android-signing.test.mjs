import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {prepareSigningInput} from './publish-android-signing.mjs';

test('Android signing input uses the admitted push artifact independently of desktop builds',async()=>{
 const yaml=await readFile('.github/workflows/installer-release.yml','utf8');
 const job=yaml.split('\n  android-signing-input:\n')[1].split(/\n  \S/)[0];
 assert.match(job,/name: android-signing-input\n    needs: \[admit, ci, android\]/);
 for(const term of ["github.event_name == 'push'","github.ref == 'refs/heads/main'","needs.admit.outputs.ready == 'true'",
  'needs.admit.outputs.revision == github.sha','name: desktop-android-${{ needs.admit.outputs.revision }}',
  'actions/download-artifact@','dump badging android-build-input.apk','cmp apk-badging.txt verified-badging.txt',
  'GH_TOKEN: ${{ github.token }}','node scripts/publish-android-signing.mjs android-input'])assert.ok(job.includes(term),term);
 assert.ok(job.includes('actions: read') && job.includes('run: &verify-release-images |'));
 assert.ok(yaml.includes('run: *verify-release-images'));
 assert.ok(job.indexOf('run: &verify-release-images') < job.indexOf('node scripts/publish-android-signing.mjs'));
 assert.ok(job.includes('android-signing-proof-${{ github.run_attempt }}-${{ steps.proof.outputs.identity }}'));
 assert.ok(job.includes('sha256sum android-build-input.apk android-build.json'));
 assert.doesNotMatch(job,/run-id:|secrets\.|gradle|npm |macos|windows|linux|self-host/);
});

test('binds signing manifest to the exact APK, build receipt, source and Android upgrade identity',async t=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'android-signing-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const write=(name,data)=>writeFile(path.join(dir,name),data);
 const identity={revision:'1'.repeat(40),tree:'2'.repeat(40),version:'0.3.56',workflowRun:123};
 const {revision,tree,version}=identity;
 const info={applicationId:'com.mycellios.android',version,versionCode:103056,minSdk:26};
 const receipt={schema:'mycellios-android-build/1',revision,tree,...info,sharedWebFiles:{'index.html':'a'.repeat(64)}};
 const badge="package: name='com.mycellios.android' versionCode='103056' versionName='0.3.56' platformBuildVersionCode='36'\nsdkVersion:'26'\n";
 const hash=data=>createHash('sha256').update(data).digest('hex');
 const apk='unsigned apk';
 await write('android-build-input.apk',apk);
 await write('SHA256SUMS-android.txt',hash(apk)+'  android-build-input.apk\n');
 await write('apk-badging.txt',badge);
 for(const patch of [{revision:tree},{tree:revision},{version:'0.3.55'},{versionCode:103055},{minSdk:25},{applicationId:'other'},{sharedWebFiles:{}}]){
  await write('android-build.json',JSON.stringify({...receipt,...patch}));
  await assert.rejects(prepareSigningInput(dir,identity),/receipt differs/);
 }
 const body=JSON.stringify(receipt);
 await write('android-build.json',body);
 for(const wrong of [badge.replace('103056','103055'),badge.replace('0.3.56','0.3.55'),badge.replace('26','25'),badge.replace('package:','other:')]){
  await write('apk-badging.txt',wrong);
  await assert.rejects(prepareSigningInput(dir,identity),/metadata differs/);
 }
 await write('apk-badging.txt',badge);
 await write('android-build-input.apk','changed');
 await assert.rejects(prepareSigningInput(dir,identity),/checksum differs/);
 await write('android-build-input.apk',apk);
 const assets=await prepareSigningInput(dir,identity);
 const manifest=await readFile(path.join(dir,'android-signing.json'),'utf8');
 const asset=(fileName,data)=>({fileName,bytes:Buffer.byteLength(data),sha256:hash(data)});
 const input=asset('android-build-input.apk',apk),buildReceipt=asset('android-build.json',body);
 assert.deepEqual(assets,[input,buildReceipt,asset('android-signing.json',manifest)]);
 assert.deepEqual(JSON.parse(manifest),{schema:'mycellios-android-signing/1',...identity,automaticUpdates:false,
  android:{...info,input,buildReceipt,signing:'original-host-required',signerSha256:'55121c1851944597566e2ccd0f87590cf2fa7e36acded7c8003627edcb39016c'}});
});
