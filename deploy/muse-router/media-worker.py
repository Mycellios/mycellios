# Loaded immediately before start() on the pinned Salad media worker v16.
# Existing renderers, their model manifest and the GPU lock stay authoritative.
import time, os, concurrent.futures as cf
from pathlib import Path as P
import threading, json, uuid
results={}
guard=threading.Lock()
# Optional, reclaimable Linux page cache. Only the prepared manifest can
# name a file. Hints never pin RAM, change the renderer or skip verification.
_image_weights = ('qwen3vl_8b_int8_convrot.safetensors',
                  'chatrlabs_qwen_image21_step90000_bf16.safetensors',
                  'qwen_image_2.1_vae_bf16.safetensors')
_video_weights = ('qwen3vl_32b_minimax_h3_int4.safetensors',
                  'minimax-h3-ref2va-int4.safetensors',
                  'turbo.safetensors', 'minimax_h3_video_vae_int8_convrot.safetensors',
                  'minimax_h3_audio_vae_fp32.safetensors')
_cache_epoch = threading.Event()
_prepared = threading.Event()
_original_phase = setphase

def _read_ahead(paths, stop, budget):
 # Bounded requests keep cancellation responsive. No user-space weight copy.
 for index,(path,size) in enumerate(paths):
  if stop.is_set() or budget <= 0:return
  try:
   with path.open('rb') as stream:
    fd=stream.fileno()
    if os.fstat(fd).st_size!=size:continue
    window=min(size,budget//(len(paths)-index))
    for offset in range(0,window,2**20):
     if stop.is_set() or budget<=0:return
     length=min(2**20,window-offset)
     os.posix_fadvise(fd,offset,length,os.POSIX_FADV_WILLNEED)
     budget-=length
  except OSError:return

def _stage_cache(phase):
 global _cache_epoch
 _cache_epoch.set()
 if not _prepared.is_set() or not hasattr(os,'POSIX_FADV_WILLNEED'):return
 if phase not in ('ready','image','video'):return
 try:
  mib=int(os.environ.get('MYCELLIOS_MEDIA_READAHEAD_MIB','0'))
  if not 1<=mib<=4096:return
  manifest={P(name).name:(P(name),size) for _,name,_,size in files}
  names=_video_weights if phase=='video' else _image_weights
  paths=[manifest[name] for name in names]
  _cache_epoch=threading.Event()
  threading.Thread(target=_read_ahead,args=(paths,_cache_epoch,mib*2**20),daemon=True).start()
 except (ValueError,KeyError,RuntimeError,OSError):return

def setphase(phase):
 _original_phase(phase)
 _stage_cache(phase)

def prepare():
 try:
  setphase('preparing')
  for item in files:P(item[1]).parent.mkdir(parents=True,exist_ok=True)
  if P('ready').exists():
   _prepared.set();setphase('ready');return
  with cf.ThreadPoolExecutor(4) as pool:
   tasks=[pool.submit(install),pool.submit(tela)]+[pool.submit(fetch,x) for x in files]
   for task in cf.as_completed(tasks):task.result()
  P('ready').touch()
  _prepared.set()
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
 for ext in ('.mp4','.png'):
  P('render-'+state['job_id']+ext).unlink(missing_ok=True)
 graph['5']['inputs']['prompt']=default
 state.pop('output',None)

def shared_job(id_,kind,prompt):
 data=None
 try:
  state['job_id']=id_
  clean()
  render(prompt,prompt,'landscape',int(id_[:7],16),kind=='image')
  path=P('dog.png')
  if kind=='video':
   run('ffmpeg','-nostdin','-loglevel','error','-y','-i','clip.mp4','-t','5','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac','-movflags','+faststart','result.mp4',timeout=120)
   path=P('result.mp4')
  if 12<=path.stat().st_size<=(8 if kind=='image' else 20)*1024*1024:data=path.read_bytes()
 except Exception:
  print('Render failed',flush=True)
 finally:
  clean()
  with guard:results[id_]=(time.monotonic()+1800,kind,data)
  setphase('ready')
  lock.release()

class Handler(Handler):
 def log_message(self,*args):pass
 def shared_reply(self,code,body=b'',mime='application/json',job_id=None):
  self.send_response(code)
  if job_id:self.send_header('X-Job-Id',job_id)
  self.send_header('Cache-Control','no-store')
  self.send_header('Content-Type',mime)
  self.send_header('Content-Length',str(len(body)))
  self.end_headers()
  self.wfile.write(body)
 def do_GET(self):
  if self.path=='/jobs/ready':
   if not _prepared.is_set():return self.shared_reply(503)
   if lock.locked():return self.shared_reply(409)
   return self.shared_reply(200,b'{"ready":true}')
  if not self.path.startswith('/jobs/'):
   if '-' in state.get('job_id','') and self.path.partition('?')[0] in ('/dog.png','/clip.mp4','/status'):
    if self.path.startswith('/status'):return self.shared_reply(200,json.dumps({'phase':state['phase']}).encode())
    return self.shared_reply(404)
   return super().do_GET()
  key=self.path[6:]
  with guard:entry=results.get(key)
  if not entry:return self.shared_reply(404)
  _,kind,data=entry
  if not kind:return self.shared_reply(202)
  if not data:return self.shared_reply(410,job_id=key)
  self.shared_reply(200,data,'image/png' if kind=='image' else 'video/mp4',key)
 def do_POST(self):
  if self.path!='/jobs':return super().do_POST()
  try:
   size=int(self.headers.get('Content-Length',0))
   if self.path!='/jobs' or not 1<=size<=32000:return self.shared_reply(400)
   body=json.loads(self.rfile.read(size))
   key,kind,prompt=body['id'],body['kind'],body['prompt']
   if (set(body)!={'id','kind','prompt'} or str(uuid.UUID(key,version=4))!=key or
       kind not in ('image','video') or not isinstance(prompt,str) or not 1<=len(prompt.strip())<=4000):
    return self.shared_reply(400)
  except (ValueError,TypeError,AttributeError,KeyError):return self.shared_reply(400)
  with guard:
   if key in results:return self.shared_reply(202)
   if len(results)>=32 or not lock.acquire(False):return self.shared_reply(409)
   results[key]=(float('inf'),None,None)
  threading.Thread(target=shared_job,args=(key,kind,prompt)).start()
  self.shared_reply(202)

def prepare_shared():
 lock.acquire()
 threading.Thread(target=purge,daemon=True).start()
 threading.Thread(target=prepare).start()
