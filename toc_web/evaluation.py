"""Read only the local synthetic replay that belongs to this Foundry release."""
from uuid import UUID
import json
import os


def evidence(read, root):
    path = root / 'data/route-evaluation.json'
    if not path.is_file():
        return {'state':'not_run'}
    binding = json.loads(path.read_text())
    if binding['release'] != os.environ['TOC_EXERCISE_RELEASE']:
        return {'state':'different_release'}
    token = os.environ.get('TOC_REPLAY_READER')
    if not token:
        return {'state':'unavailable'}

    def get(path):
        return read('http://127.0.0.1:18798/api/'+path, token)

    dataset = str(UUID(binding['dataset']))
    runs = get('eval/runs?dataset_id='+dataset)
    run = next((item for item in runs if item['id']==binding['run']),None)
    if not run:
        return {'state':'unavailable'}
    job = get('evolve/jobs/'+str(UUID(binding['job'])))
    detail = run['details']
    settings = job['execution_config_json']
    if (job['agent_id'] != binding['agent'] or run['agent_id'] != binding['agent']
            or job['eval_suite_id'] != dataset or run['dataset_id'] != dataset
            or job['baseline_version_id'] != run['agent_version_id']
            or detail['execution_mode'] != 'trajectory_replay'
            or settings.get('execution_mode') != 'trajectory_replay'
            or settings.get('synthesizer_mode') != 'deterministic'):
        return {'state':'mismatch'}
    cases = get('eval/datasets/'+dataset+'/cases')
    inputs = {item['id']: item['input'] for item in cases}
    rows = []
    for case in detail['cases']:
        sample = inputs[case['case_id']]
        if sample['release'] != binding['release'] or sample['function'] != 'ReadShuttleRouteBoard':
            return {'state':'mismatch'}
        rows.append(dict(revision=sample['revision'],status=sample['final_answer'].strip('[]'),passed=case['passed']))
    return dict(state='verified',version=get('deployment/version')['cargo_package_version'],
                run=run['id'],agent=run['agent_id'],completed=detail['completed_at'],rows=rows,
                passed=detail['passed_count'],count=detail['case_count'],job=job['id'],
                rounds=job['current_round'],result=job['status'],mode=detail['execution_mode'])
