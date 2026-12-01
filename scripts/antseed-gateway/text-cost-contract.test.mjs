import assert from 'node:assert/strict';
import {test} from 'node:test';
import {boundedTextRequest,boundedHoldUsdc,tokenPolicyCaps,priceMicros} from './text-cost-contract.mjs';
import {patchGatewayServer} from './patch-gateway.mjs';
const model='a'.repeat(40)+'@gpt-example';
const input=()=>({model,messages:[{role:'user',content:'Hola'}],max_tokens:128,store:false,mycellios_cost_bounds:{version:2,input:'2.000001',output:'8'}});
test('strips private bounds and reserves exact rounded maximum before delivery',()=>{
 const request=boundedTextRequest('/v1/chat/completions',model,input());
 assert(!('mycellios_cost_bounds' in request));
 const bytes=Buffer.from(JSON.stringify(request));
 const exact=(BigInt(bytes.length+8192+64)*2_000_001n+128n*8_000_000n+999_999n)/1_000_000n;
 assert.equal(boundedHoldUsdc(bytes,request),Number(exact));
 assert.deepEqual(tokenPolicyCaps(request),{maxInputUsdPerMillion:2.000001,maxCachedInputUsdPerMillion:2.000001,maxOutputUsdPerMillion:8});
});
test('accepts truly free prices without dropping the pre-execution admission',()=>{
 const body=input();body.mycellios_cost_bounds.input='0';body.mycellios_cost_bounds.output='0';
 const request=boundedTextRequest('/v1/chat/completions',model,body);assert.equal(boundedHoldUsdc(Buffer.from(JSON.stringify(request)),request),0);
});
for(const value of ['-1','NaN','Infinity','1e9','1000001','0.0000001','1.2.3',1,null])test('rejects an ambiguous or unbounded price '+String(value),()=>assert.throws(()=>priceMicros(value)));
test('does not trust a cloned or forged request object as a cost contract',()=>assert.throws(()=>boundedHoldUsdc(Buffer.from('{}'),input())));
for(const extra of [{modalities:['audio']},{audio:{voice:'x'}},{store:true},{tools:[{type:'web_search'}]},{messages:[{role:'user',content:[{type:'image_url',image_url:{url:'secret'}}]}]},{max_tokens:8193}])test('rejects an extra charging path '+JSON.stringify(extra),()=>assert.throws(()=>boundedTextRequest('/v1/chat/completions',model,{...input(),...extra})));
test('requires a pinned service for a generic quote',()=>assert.throws(()=>boundedTextRequest('/v1/chat/completions','gpt-example',input())));
test('does not activate paid routes besides text completions',()=>assert.equal(boundedTextRequest('/v1/images/generations',model,input()),null));
test('admits bounded Kokoro speech with explicit Spanish controls', () => {
 const voiceModel='a'.repeat(40)+'@mycellios-kokoro-es';
 const body={model:voiceModel,messages:[{role:'user',content:'Hola, soy Mico.'}],max_tokens:1,
  stream:false,store:false,language:'es',voice:'ef_dora',speed:1,mycellios_cost_bounds:{version:2,input:'0.3',output:'0'}};
 const accepted=boundedTextRequest('/v1/chat/completions',voiceModel,body);
 assert.equal(accepted.voice,'ef_dora');
 assert.equal(accepted.language,'es');
 assert.equal(tokenPolicyCaps(accepted).maxOutputUsdPerMillion,0);
 const bytes=Buffer.from(JSON.stringify(accepted));
 assert.equal(boundedHoldUsdc(bytes,accepted),Math.ceil((bytes.length+8192+64)*0.3));
 for (const change of [{voice:'af_heart'},{stream:true},{max_tokens:2},{speed:3},{tools:[]},
  {messages:[{role:'user',content:'a'.repeat(401)}]},
  {mycellios_cost_bounds:{version:2,input:'0.300001',output:'0'}},
  {mycellios_cost_bounds:{version:2,input:'0.3',output:'0.1'}}]) {
   assert.throws(()=>boundedTextRequest('/v1/chat/completions',voiceModel,{...body,...change}));
 }
 assert.throws(()=>boundedTextRequest('/v1/chat/completions',model,{...body,model}));
});
test('patching fails closed on upstream drift',()=>assert.throws(()=>patchGatewayServer('changed upstream',['key-owned'])));
