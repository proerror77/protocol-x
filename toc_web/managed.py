"""One tool-free MDN Agents session per synthetic advisory, isolated from the evidence session."""
import json
import os
import secrets
import socket
import subprocess
import time
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
from urllib.request import ProxyHandler, Request, build_opener

from app.travel_actions import NoRedirect
from . import advisory


def checked(ok):
    if not ok:
        raise ValueError('Unverified MDN Agents turn')


@contextmanager
def model_boundary(plan, complete):
    # MDN sends a full local runtime context. Only the original typed numeric
    # projection may cross the external model boundary, even on retries.
    key = secrets.token_urlsafe(32)
    prompt = json.dumps(advisory.summary(plan),separators=(',',':'))
    receipts = []

    class Handler(BaseHTTPRequestHandler):
        def setup(self):
            super().setup()
            self.connection.settimeout(5)

        def log_message(self,*_):
            pass

        def do_POST(self):
            try:
                checked(self.path=='/v1/chat/completions' and not receipts)
                checked(secrets.compare_digest(self.headers.get('Authorization',''),'Bearer '+key))
                size=int(self.headers['Content-Length'])
                checked(0<size<=256000)
                body=json.loads(self.rfile.read(size))
                context=json.loads(body['messages'][-1]['content'])
                checked(context['last_user_message']==prompt and body['model']==advisory.MODEL)
                receipts.append({'session':context['session_id'],'version':context['agent_version_id']})
                answer=complete(plan)
                receipts[0]['answer']=answer
                payload=json.dumps({'choices':[{'message':{'role':'assistant','content':json.dumps(answer)}}]}).encode()
            except (ValueError,KeyError,TypeError,IndexError,OSError):
                self.send_error(502)
                return
            self.send_response(200)
            self.send_header('Content-Type','application/json')
            self.send_header('Content-Length',str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

    with HTTPServer(('127.0.0.1',0),Handler) as server:
        thread=Thread(target=server.serve_forever,args=(0.1,),daemon=True)
        thread.start()
        try:
            yield f'http://127.0.0.1:{server.server_port}',key,prompt,receipts
        finally:
            server.shutdown()
            thread.join()


@contextmanager
def runtime(provider,key):
    root=Path(os.environ['TOC_AGENTS_HOME']).resolve(strict=True)
    token=secrets.token_urlsafe(32)
    with TemporaryDirectory(prefix='toc-turn-') as tmp:
        Path(tmp,'config').symlink_to(root/'config',target_is_directory=True)
        with socket.socket() as sock:
            sock.bind(('127.0.0.1',0))
            address=f'127.0.0.1:{sock.getsockname()[1]}'
        env=dict(HOME=tmp,PATH='/usr/bin:/bin',MDN_AGENTS_ADDR=address,
                 MDN_AGENTS_INSECURE_DEV_AUTH='true',MDN_AGENTS_ALLOW_IN_MEMORY_STORE='1',
                 MDN_AGENTS_DEV_ADMIN_TOKEN=token,MDN_AGENTS_PROVIDER_BASE_URL=provider,
                 MDN_AGENTS_PROVIDER_MODEL=advisory.MODEL,MDN_AGENTS_PROVIDER_API_KEY=key)
        proc=subprocess.Popen([root/'bin/mdn-agents-api'],cwd=tmp,env=env,stdin=subprocess.DEVNULL,
                              stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        opener=build_opener(ProxyHandler({}),NoRedirect())
        def call(path,data=None):
            checked(proc.poll() is None)
            req=Request('http://'+address+path,headers={'Authorization':'Bearer '+token,
                        'Content-Type':'application/json','X-Mdn-Agents-Worker-Id':'toc-advisory'},
                        data=json.dumps(data).encode() if data is not None else None)
            with opener.open(req,timeout=55) as response:
                return json.loads(response.read(1_000_000))
        try:
            deadline=time.monotonic()+8
            while True:
                try:
                    if call('/healthz')['status']=='ok':
                        break
                except OSError:
                    pass
                checked(time.monotonic()<deadline)
                time.sleep(.1)
            yield call
        finally:
            proc.terminate()
            try:
                proc.wait(3)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()


def analyze(plan,complete=advisory.analyze):
    with model_boundary(plan,complete) as (url,key,prompt,receipts),runtime(url,key) as call:
        agent=call('/api/agents',dict(name='TOC comparison',kind='assistant',provider='openai-compatible',
                    model=advisory.MODEL,system_prompt=advisory.PROMPT,tools=[]))
        session=call('/api/sessions',dict(agent_id=agent['id'],title='Synthetic comparison',message=prompt))
        sid=session['id']
        def jobs():
            return [j for j in call('/api/session-loop-jobs') if j['session_id']==sid]
        job,=jobs()
        checked(job['status']=='queued')
        call('/api/session-loop-jobs/'+job['id']+'/run',{})
        settled,=jobs()
        events=call('/api/sessions/'+sid+'/events')
        checked(settled['id']==job['id'] and settled['status']=='completed' and len(receipts)==1)
        receipt=receipts[0]
        checked(receipt['session']==sid and receipt['version']==session['agent_version_id'])
        def event(kind):
            item,=[e for e in events if e['session_id']==sid and e['event_type']==kind]
            return item
        checked(event('session.loop.completed')['payload']['session_loop_job_id']==job['id'])
        response=event('llm.response')['payload']
        checked(response['client']=='openai-compatible-http' and not response['tool_calls'])
        final=event('agent.final')
        answer=json.loads(final['payload']['message'])
        checked(answer==receipt['answer'] and json.loads(response['final_message'])==answer)
        return dict(**answer,managed=dict(session=sid,job=job['id'],final=final['id'],
                    version=session['agent_version_id'],worker=settled['worker_id']))
