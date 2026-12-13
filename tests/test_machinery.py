import json
from datetime import datetime, timedelta, timezone
from uuid import uuid4

import pytest
from fastapi import HTTPException

from toc_web.machinery import SUBJECT, eligible, heartbeat, require_action, session_evidence


def test_blocked_or_unknown_transitions_never_enable_a_control(monkeypatch):
    base=dict(action='RequestHandoff',input={'transfer':SUBJECT},missing=['expectedRevision'])
    assert not eligible([{**base,'status':s} for s in ['blocked','needs_check','unknown']])
    assert not eligible([dict(action='DeleteTransfer',status='ready')])
    monkeypatch.setenv('TOC_EXERCISE_RELEASE','isolated')
    monkeypatch.setenv('EIGOS_DEV_TOKEN','isolated')
    def read(url,token,body):
        assert url.endswith('/ontology/services/machinery_next_actions')
        return dict(release='isolated',object=SUBJECT,items=[dict(**base,status='needs_input')])
    for body in [{'transfer':SUBJECT},{'transfer':{},'expectedRevision':2}]:
        with pytest.raises(HTTPException) as error:
            require_action(read,'local',SUBJECT,'RequestHandoff',body)
        assert error.value.status_code==409
    require_action(read,'local',SUBJECT,'RequestHandoff',dict(transfer=SUBJECT,expectedRevision=2))


def test_heartbeat_is_not_proof_of_delivery(tmp_path,monkeypatch):
    path=tmp_path/'heartbeat'
    session=str(uuid4())
    monkeypatch.setenv('TOC_MACH_STATUS',str(path))
    monkeypatch.setenv('TOC_MACH_SESSION',session)
    monkeypatch.setenv('TOC_REPLAY_READER','test')
    watch=dict(id='watch')
    info=dict(release='a',subscription='watch',session=session,deliveries={'failed':2})
    for age in (0,60):
        info['checkedAt']=(datetime.now(timezone.utc)-timedelta(seconds=age)).isoformat()
        path.write_text(json.dumps(info))
        assert heartbeat('a',watch)['online']==(age==0)
        assert not heartbeat('b',watch)['online']
    event=dict(session_id=session,seq=1,event_type='foundry.machinery_replanned',created_at='2026-12-13T12:00:00Z',
               payload=dict(release='a',object=SUBJECT,subscription='watch',commits={'through':'8'}))
    events=[event,{**event,'session_id':str(uuid4())},{**event,'event_type':'thread.created'}]
    assert session_evidence(lambda *_:events,'a',watch)['received']==1
    assert session_evidence(lambda *_:events,'b',watch)['received']==0
