import {readFile, writeFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';

// Ten-MiB attachments expand in base64. Match the API's bounded 16-MiB RPC limit.
export const AGENT_PROXY_BODY_LIMIT = '16m';

/** Change only the Agent location, preserving every unrelated release/route byte. */
export function withAgentUploadLimit(config) {
  const starts = [...config.matchAll(/^[ \t]*location\s+\/agent\/\s*\{/gm)];
  if (starts.length !== 1) throw new Error('Expected exactly one /agent/ proxy location');
  const start = starts[0].index;
  const open = config.indexOf('{', start);
  let depth = 1, end = open + 1, quote = '', comment = false;
  for (; end < config.length && depth; end++) {
    const c=config[end];
    if (comment) { if(c==='\n') comment=false; continue; }
    if (quote) { if(c==='\\') end++; else if(c===quote) quote=''; continue; }
    if(c==='#') comment=true;
    else if(c==='"'||c==="'") quote=c;
    else if(c==='{') depth++;
    else if(c==='}') depth--;
  }
  if(depth) throw new Error('Unclosed /agent/ location');
  const block=config.slice(open+1,end-1);
  if (!/proxy_pass\s+\$agent_front\s*;/.test(block)) throw new Error('Agent upstream was not recognized');
  const limits=[...block.matchAll(/^[ \t]*client_max_body_size\s+([^;\r\n]+);/gm)];
  if(limits.length>1) throw new Error('Ambiguous Agent body limits');
  const newline=config.includes('\r\n')?'\r\n':'\n';
  const changed=limits.length
    ? block.replace(/(^[ \t]*client_max_body_size\s+)[^;\r\n]+;/m,`$1${AGENT_PROXY_BODY_LIMIT};`)
    : `${newline}      client_max_body_size ${AGENT_PROXY_BODY_LIMIT};${block}`;
  return config.slice(0,open+1)+changed+config.slice(end-1);
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const [input,output]=process.argv.slice(2);
  if(!input||!output||input===output) throw new Error('Usage: node agent-proxy-upload-limit.mjs INPUT CANDIDATE (distinct files)');
  await writeFile(output,withAgentUploadLimit(await readFile(input,'utf8')),{flag:'wx'});
}
