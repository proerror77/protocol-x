import json
import os
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import pytest

from toc_web import managed, advisory


def plan():
    return dict(expectedMinutes=30,margin=5,questions=['private'],options=[
        dict(extra=0,spare=9),dict(extra=4,spare=5)])


def test_boundary_refuses_bad_ticket_or_changed_metrics_and_replay():
    called=[]
    def complete(value):
        called.append(value)
        return dict(model=advisory.MODEL,pick='A',reason='example',risk='example')
    with managed.model_boundary(plan(),complete) as (url,key,prompt,receipts):
        def submit(token,text):
            ctx=json.dumps(dict(session_id='session',agent_version_id='version',last_user_message=text))
            data=json.dumps(dict(model=advisory.MODEL,messages=[dict(content=ctx)])).encode()
            req=Request(url+'/v1/chat/completions',data=data,headers={'Authorization':'Bearer '+token})
            return json.load(urlopen(req,timeout=2))
        with pytest.raises(HTTPError):
            submit('bad-key',prompt)
        with pytest.raises(HTTPError):
            submit(key,'arbitrary prompt')
        assert not called and not receipts and 'private' not in prompt
        assert submit(key,prompt)['choices'][0]['message']['role']=='assistant'
        with pytest.raises(HTTPError):
            submit(key,prompt)
        assert len(called)==1


@pytest.mark.skipif(not os.getenv('TOC_AGENTS_HOME'),reason='requires the installed MDN Agents binary')
def test_native_worker_reads_back_final_without_external_provider():
    result=managed.analyze(plan(),lambda _:dict(model=advisory.MODEL,pick='HOLD',reason='local',risk='test'))
    assert result['pick']=='HOLD'
    assert result['managed']['worker']=='toc-advisory'
    assert result['managed']['job']!=result['managed']['final']
