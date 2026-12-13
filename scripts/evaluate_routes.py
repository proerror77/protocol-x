"""Replay synthetic Foundry Function outputs in a disposable, local MDN-Agents API."""
import json
import os
from pathlib import Path
from urllib.request import Request, ProxyHandler, HTTPRedirectHandler, build_opener


class LocalOnly(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def evaluate(release, samples):
    if os.environ.get('TOC_ROUTE_REVIEW') != '1' or release != os.environ['TOC_EXERCISE_RELEASE']:
        raise RuntimeError('Review installation mismatch')
    def call(path, data=None):
        req=Request('http://127.0.0.1:18798/api/'+path, headers={
            'Authorization':'Bearer '+os.environ['MDN_AGENTS_DEV_ADMIN_TOKEN'],
            'Content-Type':'application/json'},data=json.dumps(data).encode() if data is not None else None)
        with build_opener(ProxyHandler({}),LocalOnly()).open(req,timeout=15) as response:
            return json.load(response)
    agent=call('agents',dict(name='TOC route replay '+release[:8],kind='assistant',provider='mock',
        model='mock-1',system_prompt='Review synthetic route status. No dispatch.',tools=[]))
    suite=call('eval/datasets',dict(name='ReadShuttleRouteBoard '+release[:8]))
    path='eval/datasets/'+suite['id']
    for observed, expected in samples:
        call(path+'/cases',dict(input=dict(final_answer='['+observed['routeStatus']+']',
            revision=observed['revision'],release=release,function='ReadShuttleRouteBoard'),
            expected=dict(contains=['['+expected+']']),grading_policy=dict(kind='final_answer')))
    run=call(path+'/runs',dict(agent_id=agent['id'],execution_mode='trajectory_replay'))
    gate=call('eval/runs/'+run['id']+'/gate',dict(min_score=1,require_completed=True))
    if gate['status']!='passed' or run['details']['passed_count']!=len(samples):
        raise RuntimeError('Route evaluation failed')
    job=call('evolve/jobs',dict(agent_id=agent['id'],eval_suite_id=suite['id'],objective='maximize_quality',
        execution_mode='trajectory_replay',synthesizer_mode='deterministic',max_rounds=1))
    config=job['execution_config_json']
    if config['execution_mode']!='trajectory_replay' or config['synthesizer_mode']!='deterministic':
        raise RuntimeError('Refusing live provider execution')
    call('evolve/jobs/'+job['id']+'/run',dict(max_rounds_this_run=1))
    result=call('evolve/jobs/'+job['id'])
    assert result['agent_id']==agent['id'] and result['eval_suite_id']==suite['id']
    assert result['current_round']==1
    evidence=dict(release=release,agent=agent['id'],dataset=suite['id'],run=run['id'],job=job['id'])
    path=Path(__file__).resolve().parents[1]/'data/route-evaluation.json'
    path.parent.mkdir(exist_ok=True)
    path.with_suffix('.tmp').write_text(json.dumps(evidence))
    path.with_suffix('.tmp').replace(path)
    print('MDN Agents',run['id'],gate['status'],len(samples),'cases',result['status'],flush=True)
