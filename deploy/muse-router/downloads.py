"""Guard one bounded Salad pilot. No application traffic or allocation changes."""
import datetime as dt
import fcntl
import json
import os
import re
from pathlib import Path
import subprocess
import sys
import time
import uuid

import requests

ROOT = os.environ['PILOT_ROOT']
GROUP = os.environ['PILOT_GROUP']
GROUP_ID = os.environ['PILOT_GROUP_ID']
if not ROOT.startswith('https://api.salad.com/api/public/organizations/'):
    raise ValueError('Invalid Salad API endpoint')
scope = re.fullmatch(r'/projects/([a-z0-9-]+)/containers/([a-z0-9-]+)', GROUP)
if not scope:
    raise ValueError('Invalid pilot scope')
END = int(os.environ['SALAD_DEADLINE'])
SIZES = {'weights.gguf': 15686273440, 'projector.gguf': 1664293824, 'draft.gguf': 1883980192}
TOTAL = sum(SIZES.values())
HISTORY = Path('download-events.jsonl')


def stamp(value):
    return dt.datetime.fromisoformat(value.replace('Z', '+00:00')).timestamp()


def validate(group):
    return (group['id'] == GROUP_ID and group['version'] == 3 and group['replicas'] in (2, 3)
            and group['priority'] == 'batch' and group['networking']['auth']
            and group['current_state']['status'] == 'running'
            and group['current_state']['start_time'].startswith('2026-12-26T16:15:17.')
            and group['container']['image'].endswith('@sha256:727293eae01e8368aef6b35ff68d2f5bd9d463413b74834bc7ac77b055f37903'))


def measure(node, entries, now):
    start = stamp(node['update_time'])
    finished = {}
    for row in entries:
        if row['resource']['labels']['instance_id'] != node['id']:
            continue
        text = row.get('text_log', '').strip()
        when = stamp(row['time'])
        if when < start - 10 or when > now:
            continue
        if text.startswith('Downloading '):
            start = min(start, when)
        if text.startswith('Verified ') and text[9:] in SIZES:
            finished[text[9:]] = when
    age = int(now - start)
    result = dict(id=node['id'], machine=node['machine_id'], age=age, ready=node['ready'],
                  verified=sorted(finished), slow=False)
    if len(finished) == 3:
        elapsed = max(1, max(finished.values()) - start)
        result.update(seconds=round(elapsed), effective_MBps=round(TOTAL / elapsed / 1e6, 2))
    elif not node['ready'] and 'weights.gguf' not in finished:
        # Two small files occupy four connections, weights occupy five.
        # This projection assumes similar bandwidth per connection.
        if len(finished) == 2:
            elapsed = max(1, max(finished.values()) - start)
            rate = (TOTAL - SIZES['weights.gguf']) / elapsed * 9 / 4
            result.update(estimated_MBps=round(rate / 1e6, 2), estimated_seconds=round(TOTAL / rate))
        result['slow'] = age >= 900 or result.get('estimated_seconds', 0) > 900
    return result


def eligible(node, current, previous, now):
    if not (node['version'] == 3 and node['state'] == 'running' and node['started']
            and node['ready'] is False and current['slow'] and now < END - 900):
        return False
    if not any(r.get('id') == node['id'] and r.get('machine') == node['machine_id']
               and r.get('slow') and 45 <= now-r['t'] <= 185 for r in previous):
        return False
    attempts = [r for r in previous if r.get('event') == 'intent']
    return (not any(r['id'] == node['id'] or now-r['t'] < 900 for r in attempts)
            and sum(now-r['t'] < 3600 for r in attempts) < 2)


def main(live):
    now = int(time.time())
    if now >= END or Path('finished').exists():
        return
    key = subprocess.check_output([os.environ['OP_BIN'],'read',os.environ['PILOT_KEY_REF']],
                                  timeout=12).decode().strip()

    def api(path, method='GET', body=None):
        response = requests.request(method, ROOT + path, headers={'Salad-Api-Key':key},
                                    json=body, timeout=10, allow_redirects=False)
        if response.status_code != (202 if path.endswith('/reallocate') else 200):
            raise RuntimeError(response.status_code)
        return None if path.endswith('/reallocate') else response.json()

    def record(**event):
        if live:
            with HISTORY.open('a') as out:
                print(json.dumps(dict(t=int(time.time()), **event)), file=out, flush=True)
                os.fsync(out.fileno())
        else:
            print(event)

    if not validate(api(GROUP)):
        raise RuntimeError('unexpected pilot')
    nodes = api(GROUP+'/instances')['instances']
    previous = [json.loads(line) for line in HISTORY.read_text().splitlines()] if HISTORY.exists() else []
    done = {r['id'] for r in previous if 'effective_MBps' in r or r.get('ready')}
    pending = [n for n in nodes if n['version']==3 and n['state']=='running' and n['id'] not in done]
    if not pending:
        return
    ids = ' or '.join(f'resource.labels.instance_id = "{uuid.UUID(n["id"])}"' for n in pending)
    query = (f'resource.labels.project_name = "{scope[1]}" and resource.labels.container_group_name = "{scope[2]}" '
             'and (text_log contains "Verified" or text_log contains "Downloading") and (' + ids + ')')
    rows = api('/log-entries','POST',dict(query=query, page_size=100,
               start_time='2026-12-26T16:52:00Z', end_time=time.strftime('%Y-%m-%dT%H:%M:%SZ',time.gmtime(now))))['items']
    candidates = []
    for node in pending:
        result = measure(node, rows, now)
        record(**result)
        if eligible(node, result, previous, now):
            candidates.append((result['age'], node['id'], node['machine_id']))
    if not candidates or len(rows) >= 100 or not validate(api(GROUP)):
        return
    _, target, machine = max(candidates)
    fresh = api(GROUP+'/instances')['instances']
    if not any(n['id'] != target and n['version']==3 and n['ready'] and n['state']=='running' for n in fresh):
        return
    for node in fresh:
        if node['id']==target and node['machine_id']==machine and eligible(
                node, measure(node,rows,now), previous, time.time()):
            record(event='intent', id=target, machine=machine)
            if live:
                api(GROUP+'/instances/'+target+'/reallocate','POST')
                record(event='accepted', id=target)
            return


if __name__ == '__main__':
    os.umask(0o077)
    with open('download.lock','a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        main(sys.argv[1:] == ['--live'])
