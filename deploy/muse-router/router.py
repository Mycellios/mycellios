"""Private operator gateway. Never use customer credentials or public ingress."""
import asyncio
import hmac
import json
import os
import re
import time
from pathlib import Path
from aiohttp import ClientSession, ClientTimeout, web

VAST = 'http://127.0.0.1:18102/v1'
SALAD = os.environ['PILOT_SALAD']
if not re.fullmatch(r'https://[a-z0-9-]+\.salad\.cloud/v1', SALAD):
    raise ValueError('Invalid Salad gateway')
DEADLINE = int(os.environ['SALAD_DEADLINE'])
SAMPLES = Path(os.environ['SALAD_SAMPLES'])
TOKEN = Path('operator.key').read_text().strip()
assert len(TOKEN) >= 40
active = dict(vast=0, salad=0)
totals = active.copy()
errors = active.copy()
blocked = active.copy()
last = 'salad'


def capacity(now):
    """Use only fresh verified samples of the authorized experiment."""
    try:
        with SAMPLES.open('rb') as f:
            f.seek(max(0, os.fstat(f.fileno()).st_size - 16384))
            lines = f.readlines()
        for line in reversed(lines):
            sample = json.loads(line)
            if not 0 <= now - sample['t'] < 95 or sample['status'] != 'running':
                return 0
            if 'probe' in sample and sample['probe'][0] != 200:
                return 0
            if 'instances' in sample:
                return sum(4 for _, state, ready, _, version in sample['instances'][:3]
                           if state == 'running' and ready is True and version == 3)
    except (OSError, ValueError, IndexError, KeyError, TypeError):
        pass
    return 0


def sampled_cost():
    seconds = 0
    previous = None
    with SAMPLES.open() as stream:
        for line in stream:
            try:
                row = json.loads(line)
                if 'counts' not in row:
                    continue
                if previous:
                    seconds += previous[1] * min(90, max(0, row['t'] - previous[0]))
                previous = row['t'], row['counts']['running_count']
            except (ValueError, KeyError, TypeError):
                continue
    return round(seconds * 0.09 / 3600, 4)


async def engine_ready():
    try:
        auth = 'Bearer ' + Path(os.environ['ENGINE_CLIENT']).read_text().strip()
        async with ClientSession(timeout=ClientTimeout(total=3)) as client:
            async with client.get(VAST + '/models', headers={'Authorization': auth},
                                  allow_redirects=False) as response:
                return response.status == 200 and any(
                    item['id'] == 'muse' for item in (await response.json())['data'])
    except Exception:
        return False


def choose(limits, now):
    global last
    eligible = [k for k in limits if active[k] < limits[k] and blocked[k] <= now]
    if not eligible:
        raise web.HTTPServiceUnavailable()
    last = min(eligible, key=lambda k: (active[k] / limits[k], k == last))
    return last


async def salad_key():
    proc = await asyncio.create_subprocess_exec(
        os.environ['OP_BIN'], 'read', os.environ['PILOT_KEY_REF'],
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL)
    try:
        data, _ = await asyncio.wait_for(proc.communicate(), 12)
    except BaseException:
        if proc.returncode is None:
            proc.kill()
        await proc.wait()
        raise
    if proc.returncode or not data.strip():
        raise RuntimeError('credential unavailable')
    return data.decode().strip()


async def serve(req):
    if 'Origin' in req.headers or not hmac.compare_digest(
            req.headers.get('Authorization', '').encode(), ('Bearer ' + TOKEN).encode()):
        raise web.HTTPUnauthorized()
    now = time.time()
    limits = dict(vast=int(await engine_ready()), salad=capacity(now) if now < DEADLINE - 65 else 0)
    if req.path == '/status':
        try:
            cost = await asyncio.to_thread(sampled_cost)
        except OSError:
            cost = None
        return web.json_response(dict(salad_estimated_usd=cost, limits=limits, active=active, dispatched=totals,
                                      errors=errors, blocked_until=blocked))
    try:
        data = await req.json()
    except ValueError:
        raise web.HTTPBadRequest()
    # Pilot accepts only synthetic jobs. Never forward arbitrary browser content.
    if not isinstance(data, dict) or set(data) != {'number'} or type(data['number']) != int or not 1 <= data['number'] <= 999:
        raise web.HTTPBadRequest()
    n = data['number']
    name = choose(limits, now)
    active[name] += 1
    try:
        if name == 'salad':
            headers = {'Salad-Api-Key': await salad_key()}
            if time.time() >= DEADLINE - 45:
                raise RuntimeError('experiment ending')
            url, model = SALAD, 'muse-3090'
        else:
            headers = {'Authorization': 'Bearer ' + Path(os.environ['ENGINE_CLIENT']).read_text().strip()}
            url, model = VAST, 'muse'
        body = dict(model=model, max_tokens=256, temperature=0,
                    messages=[dict(role='user', content=f'Responde solo con el número. ¿Cuánto es 23 + {n}?')])
        totals[name] += 1
        async with ClientSession(timeout=ClientTimeout(total=45)) as client:
            async with client.post(url + '/chat/completions', headers=headers, json=body,
                                   allow_redirects=False) as response:
                if response.status != 200:
                    raise RuntimeError('upstream unavailable')
                value = (await response.json())['choices'][0]['message']['content']
                return web.json_response(dict(provider=name, correct=str(value).strip()==str(n+23),
                                              seconds=round(time.time()-now, 3)))
    except Exception:
        errors[name] += 1
        blocked[name] = time.time() + 60
        # Avoid replaying a job that could already have reached inference.
        raise web.HTTPBadGateway() from None
    finally:
        active[name] -= 1


if __name__ == '__main__':
    os.umask(0o077)
    app = web.Application(client_max_size=256)
    app.router.add_get('/status', serve)
    app.router.add_post('/probe', serve)
    web.run_app(app, path='router.sock', access_log=None)
