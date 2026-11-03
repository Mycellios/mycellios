import {test} from 'node:test';
import assert from 'node:assert/strict';
import {withAgentUploadLimit} from './agent-proxy-upload-limit.mjs';
const block=`    location /agent/ {
      if ($host != www.mycellios.com) { return 308 https://www.mycellios.com$request_uri; }
      set $agent_front http://mycellios-agent-front-20261024:8080;
      proxy_set_header Cookie $http_cookie;
      proxy_pass $agent_front;
    }`;
const before='events {}\nhttp {\n server {\n client_max_body_size 1m;\n';
const after='\n location /other/ { client_max_body_size 2m; }\n}\n}\n';
test('patches only the Agent location and keeps releases, cookies and unrelated limits',()=>{
  const changed=withAgentUploadLimit(before+block+after);
  assert.equal(changed,before+block.replace('location /agent/ {','location /agent/ {\n      client_max_body_size 16m;')+after);
  assert.equal(withAgentUploadLimit(changed),changed);
});
test('replaces an existing scoped limit without duplicates',()=>{
  const config=block.replace('proxy_pass','client_max_body_size 1m;\n      proxy_pass');
  const changed=withAgentUploadLimit(config);
  assert.ok(changed.includes('client_max_body_size 16m;'));
  assert.equal(changed.match(/client_max_body_size/g).length,1);
});
test('retains CRLF and ignores braces in comments and strings',()=>{
  const config=block.replace('set $agent_front','# { comment\n      set $note "}";\n      set $agent_front').replaceAll('\n','\r\n');
  assert.ok(withAgentUploadLimit(config).includes('\r\n      client_max_body_size 16m;\r\n'));
});
test('refuses missing, ambiguous, malformed and unfamiliar targets',()=>{
  for(const config of ['',block+'\n'+block,block.slice(0,-1),block.replace('$agent_front;','$other;')]) assert.throws(()=>withAgentUploadLimit(config));
});
