import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {lstat,readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {platformVersions} from './installer-version.mjs';
import {assertMainStillAdmits,publishAndroidSigningAssets} from './release-publication.mjs';

async function describe(folder,fileName,maxBytes){
 const file=path.join(folder,fileName);
 const stat=await lstat(file);
 if(!stat.isFile()||stat.size<1||stat.size>maxBytes)throw Error('Invalid Android artifact size or type');
 const hash=createHash('sha256');
 for await(const chunk of createReadStream(file))hash.update(chunk);
 return {fileName,sha256:hash.digest('hex'),bytes:stat.size};
}

export async function prepareSigningInput(folder,{version,revision,tree,workflowRun}){
 const {androidVersionCode:versionCode}=platformVersions(version);
 if(![revision,tree].every(id=>/^[a-f0-9]{40}$/.test(id))||!Number.isSafeInteger(workflowRun)||workflowRun<1)
  throw Error('Exact Android source and workflow run required');
 const buildReceipt=await describe(folder,'android-build.json',4_000_000);
 const read=name=>readFile(path.join(folder,name),'utf8');
 const receipt=JSON.parse(await read(buildReceipt.fileName));
 const applicationId='com.mycellios.android',minSdk=26;
 const files=receipt.sharedWebFiles;
 if(receipt.schema!=='mycellios-android-build/1'||receipt.revision!==revision||receipt.tree!==tree||
    receipt.version!==version||receipt.versionCode!==versionCode||receipt.applicationId!==applicationId||receipt.minSdk!==minSdk||
    !files||typeof files!=='object'||Array.isArray(files)||!Object.keys(files).length||
    !Object.values(files).every(hash=>typeof hash==='string'&&/^[0-9a-f]{64}$/.test(hash)))
  throw Error('Android build receipt differs from the admitted source');
 const badging=await read('apk-badging.txt');
 const packages=badging.match(/^package: .*$/gm)??[];
 if(packages.length!==1||!packages[0].startsWith(`package: name='${applicationId}' versionCode='${versionCode}' versionName='${version}'`)||
    !/^sdkVersion:'26'$/m.test(badging))throw Error('Android APK metadata differs');
 const input=await describe(folder,'android-build-input.apk',498_999_999);
 if((await read('SHA256SUMS-android.txt')).trim()!==`${input.sha256}  ${input.fileName}`)
  throw Error('Android APK checksum differs');
 const android={version,versionCode,applicationId,minSdk,input,buildReceipt,signing:'original-host-required',
  signerSha256:'55121c1851944597566e2ccd0f87590cf2fa7e36acded7c8003627edcb39016c'};
 const manifest={schema:'mycellios-android-signing/1',version,revision,tree,workflowRun,automaticUpdates:false,android};
 await writeFile(path.join(folder,'android-signing.json'),JSON.stringify(manifest,null,2),{flag:'wx'});
 return [input,buildReceipt,await describe(folder,'android-signing.json',16_384)];
}

async function publish(folder){
 const env=process.env;
 const git=(...args)=>execFileSync('git',args,{encoding:'utf8'}).trim();
 const revision=git('rev-parse','HEAD'),tree=git('rev-parse','HEAD^{tree}');
 if(!folder||env.GITHUB_REPOSITORY!=='Mycellios/mycellios'||env.GITHUB_EVENT_NAME!=='push'||
    env.GITHUB_REF!=='refs/heads/main'||revision!==env.GITHUB_SHA)throw Error('First-party main push required');
 const versionAt=ref=>JSON.parse(git('show',ref+':config/agent-release.json')).version;
 const version=versionAt(revision);
 const artifacts=await prepareSigningInput(folder,{version,revision,tree,workflowRun:Number(env.GITHUB_RUN_ID)});
 const assertCurrentMain=()=>{
  git('fetch','origin','main:refs/remotes/origin/main','--no-tags');
  const main=git('rev-parse','origin/main');
  git('merge-base','--is-ancestor',revision,main);
  assertMainStillAdmits({revision,version,main,mainContainsRevision:true,mainVersion:versionAt(main)});
 };
 const gh=(...args)=>execFileSync('gh',args,{stdio:['ignore','pipe','pipe'],encoding:'utf8'});
 const api=async resource=>{
  const response=await fetch('https://api.github.com/repos/Mycellios/mycellios/'+resource,{
   redirect:'error',signal:AbortSignal.timeout(15000),headers:{authorization:'Bearer '+env.GH_TOKEN,accept:'application/vnd.github+json'}});
  if(response.status===404)return null;
  if(!response.ok)throw Error('Release API unavailable');
  return response.json();
 };
 const notesFile=path.join(folder,'notes.md');
 await writeFile(notesFile,'Unsigned Android build for the original signing host only. Do not install this APK.\n',{flag:'wx'});
 await publishAndroidSigningAssets({out:folder,tag:`android-signing-v${version}`,revision,artifacts,notesFile,gh,api,assertCurrentMain});
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)await publish(process.argv[2]);
