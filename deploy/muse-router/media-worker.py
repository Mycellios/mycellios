import concurrent.futures as cf, hashlib, urllib.request as web, os,time,sys,tarfile,shlex
os.makedirs('/tmp/media',exist_ok=True)
os.chdir('/tmp/media')
def fetch(item):
 url,name,digest,size=item
 if os.path.exists(name) and checksum(name)==digest:return
 print('Downloading',name,flush=True)
 fd=os.open(name+'.part',os.O_CREAT|os.O_TRUNC|os.O_WRONLY,0o600)
 def block(start):
  end=min(start+chunk,size)-1
  for attempt in range(7):
   try:
    req=web.Request(url,headers={'Range':f'bytes={start}-{end}'})
    with web.urlopen(req,timeout=60) as r:
     if r.status!=206 or r.headers['Content-Range']!=f'bytes {start}-{end}/{size}':raise ValueError('range')
     pos=start
     while pos<=end:
      b=r.read(min(1048576,end+1-pos))
      if not b or os.pwrite(fd,b,pos)!=len(b):raise IOError('short read')
      pos+=len(b)
      state['downloaded']=state.get('downloaded',0)+len(b)
    return
   except Exception as e:
    if attempt==6:raise RuntimeError(name,type(e).__name__) from None
    time.sleep(2**attempt)
 chunk=32*1024*1024
 try:
  with cf.ThreadPoolExecutor(4) as pool:list(pool.map(block,range(0,size,chunk)))
 finally:os.close(fd)
 if checksum(name+'.part')!=digest:raise ValueError(name)
 os.replace(name+'.part',name)
 print('Verified',name,flush=True)
def checksum(path):
 with open(path,'rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()
from pathlib import Path as P
import socket,http.server as http,json,threading,subprocess as sp,traceback,shutil,re
state={'phase':'init'}; lock=threading.Lock()
def setphase(s):
 state['phase']=s;print(s,flush=True)
def run(*a,**kw):
 with open('run.log','ab') as out:sp.run(a,stdout=out,stderr=sp.STDOUT,check=True,**kw)
def install():
 run('apt-get','update','-qq')
 run('apt-get','install','-y','--no-install-recommends','libgomp1','libstdc++6','libgl1','libglib2.0-0','ffmpeg','git')
 u='https://codeload.github.com/Comfy-Org/ComfyUI/tar.gz/b0b743566f65daafc423b4fea8a2fbda94b3384a'
 if not P('app').exists():
  web.urlretrieve(u,'comfy.tar.gz')
  with tarfile.open('comfy.tar.gz') as f:f.extractall(filter='data')
  next(P('.').glob('ComfyUI-*')).rename('app')
 for x in files:P('app',x[1]).parent.mkdir(parents=True,exist_ok=True)
 for x in files:
  link=P('app',x[1])
  if not link.is_symlink():link.symlink_to(P(x[1]).absolute())
  assert link.readlink()==P(x[1]).absolute()
 pip=[sys.executable,'-m','pip','install','--no-cache-dir','--retries','6','--timeout','120']
 run(*pip,'torch==2.9.1','torchvision==0.24.1','torchaudio==2.9.1','--index-url','https://download.pytorch.org/whl/cu128')
 run(*pip,'-r','app/requirements.txt')
 P('installed').touch()
def tela():
 fetch(('https://github.com/sfumato-ai/tela/releases/download/v0.5.26/tela-linux-x86_64-cu128.tar.gz','tela.tar.gz','45df100348c17cee1694fc9aae578643d15cd3c862dc28ba13f40101ecb194cb',638372820))
 with tarfile.open('tela.tar.gz') as f:f.extractall('tela',filter='data')
def get(path,data=None):
 return json.load(web.urlopen('http://127.0.0.1:8188/'+path,data=json.dumps(data).encode() if data else None,timeout=30))
def render(prompt,kind):
 t=time.time();setphase('image')
 with open('run.log','ab') as log:
  p=sp.Popen([sys.executable,'main.py','--listen','127.0.0.1','--disable-all-custom-nodes','--preview-method','none'],cwd='app',stdout=log,stderr=sp.STDOUT)
 try:
  for _ in range(300):
   if p.poll()!=None:raise RuntimeError('Comfy stopped')
   try:get('system_stats');break
   except Exception:time.sleep(1)
  graph['5']['inputs']['prompt']=prompt
  try:k=get('prompt',{'prompt':graph})['prompt_id']
  except web.HTTPError as e:raise ValueError(e.read()[:800]) from None
  for _ in range(1200):
   r=get('history/'+k).get(k)
   if r:
    if '16' not in r['outputs']:raise RuntimeError(str(r['status'])[-700:])
    img=r['outputs']['16']['images'][0];shutil.copy(P('app/output',img['subfolder'],img['filename']),'dog.png');break
   time.sleep(1)
  else:raise TimeoutError()
 finally:
  if p.poll()==None:p.terminate()
  try:p.wait(30)
  except sp.TimeoutExpired:p.kill();p.wait()
 state['image_s']=round(time.time()-t,1)
 if kind=='image':return P('dog.png')
 motion=prompt
 setphase('video');t=time.time()
 P('motion.txt').write_text(motion)
 os.environ.update(TELA_MODELS=os.path.abspath('models'),TELA_CACHE=os.path.abspath('cache'),COMFYUI_MODELS='off',TELA_OFFLINE='1')
 binary=next(x for x in P('tela').rglob('tela') if x.is_file())
 run(str(binary.absolute()),*'render --checkpoint minimax-h3-ref2va-int4.safetensors --text-encoder qwen3vl_32b_minimax_h3_int4.safetensors --quant dit=w4a8 --quant text=w4a8 --quant vae-video-dec=int8 --lora turbo.safetensors:1:branch --spark on --steps 4 --sampler euler --cfg 1 --shift 12/3 --ref dog.png --size 1344x768 --frames 124 --audio generate --seed 4242 --prompt @motion.txt --preview off -o clip.mp4'.split(),timeout=1800)
 run('ffmpeg','-nostdin','-loglevel','error','-y','-i','clip.mp4','-t','5','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac','-movflags','+faststart','result.mp4',timeout=120)
 return P('result.mp4')
# Bootstrap supplies the pinned files and Comfy graph. Never start a sample render.
import uuid
results={}
guard=threading.Lock()
def prepare():
 try:
  setphase('preparing')
  for item in files:P(item[1]).parent.mkdir(parents=True,exist_ok=True)
  with cf.ThreadPoolExecutor(4) as pool:
   tasks=[pool.submit(install),pool.submit(tela)]+[pool.submit(fetch,x) for x in files]
   for task in cf.as_completed(tasks):task.result()
  setphase('ready')
 except Exception:
  setphase('failed')
  os._exit(1)
 finally:lock.release()

def purge():
 while True:
  time.sleep(60)
  with guard:
   for id_,(expiry,_,_) in list(results.items()):
    if expiry<time.monotonic():del results[id_]

def clean():
 for name in ('dog.png','motion.txt','clip.mp4','result.mp4','run.log'):
  P(name).unlink(missing_ok=True)
 shutil.rmtree('app/output',ignore_errors=True)
 P('app/output').mkdir(parents=True,exist_ok=True)
 graph['5']['inputs']['prompt']=''

def job(id_,kind,prompt):
 data=None
 try:
  clean()
  path=render(prompt,kind)
  if 12<=path.stat().st_size<=(8 if kind=='image' else 20)*1024*1024:data=path.read_bytes()
 except Exception:
  print('Render failed',flush=True)
 finally:
  clean()
  with guard:results[id_]=(time.monotonic()+1800,kind,data)
  setphase('ready')
  lock.release()

class Handler(http.BaseHTTPRequestHandler):
 def log_message(self,*args):pass
 def reply(self,code,body=b'',mime='application/json',job_id=None):
  self.send_response(code)
  if job_id:self.send_header('X-Job-Id',job_id)
  self.send_header('Cache-Control','no-store')
  self.send_header('Content-Type',mime)
  self.send_header('Content-Length',str(len(body)))
  self.end_headers()
  self.wfile.write(body)
 def do_GET(self):
  if self.path=='/status':return self.reply(200,json.dumps({'phase':state['phase']}).encode())
  if not self.path.startswith('/jobs/'):return self.reply(404)
  key=self.path[6:]
  with guard:entry=results.get(key)
  if not entry:return self.reply(404)
  _,kind,data=entry
  if not kind:return self.reply(202)
  if not data:return self.reply(410,job_id=key)
  self.reply(200,data,'image/png' if kind=='image' else 'video/mp4',key)
 def do_POST(self):
  try:
   size=int(self.headers.get('Content-Length',0))
   if self.path!='/jobs' or not 1<=size<=32000:return self.reply(400)
   body=json.loads(self.rfile.read(size))
   key,kind,prompt=body['id'],body['kind'],body['prompt']
   if (set(body)!={'id','kind','prompt'} or str(uuid.UUID(key,version=4))!=key or
       kind not in ('image','video') or not isinstance(prompt,str) or not 1<=len(prompt.strip())<=4000):
    return self.reply(400)
  except (ValueError,TypeError,AttributeError,KeyError):return self.reply(400)
  with guard:
   if key in results:return self.reply(202)
   if len(results)>=32 or not lock.acquire(False):return self.reply(409)
   results[key]=(float('inf'),None,None)
  threading.Thread(target=job,args=(key,kind,prompt)).start()
  self.reply(202)

class Server(http.ThreadingHTTPServer):address_family=socket.AF_INET6
def start():
 server=Server(('::',8080),Handler)
 lock.acquire()
 threading.Thread(target=purge,daemon=True).start()
 threading.Thread(target=prepare).start()
 server.serve_forever()
