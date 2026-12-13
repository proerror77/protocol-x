from datetime import datetime,timedelta,timezone
import json
import pytest
from toc_web.layer_feed import LayerFeed,KEYS


def fixture(monkeypatch,tmp_path):
    monkeypatch.setenv('TOC_EXERCISE_RELEASE','test')
    monkeypatch.setenv('EIGOS_DEV_TOKEN','dev')
    monkeypatch.setenv('TOC_LAYER_INPUT',str(tmp_path/'map.csv'))
    now=datetime.now(timezone.utc)
    rows=[dict(id=k,digest='digest-'+k,revision=4,status='fresh',
               expiresAt=(now+timedelta(seconds=400)).isoformat(),data={'sample':k}) for k in sorted(KEYS)]
    (tmp_path/'map-receipt.json').write_text(json.dumps(dict(
        release='test',runId='one',snapshot='raw',frames=rows)))
    def read(url,*args):
        if url.endswith('/health'):
            return dict(ontologyRelease='test')
        assert url.endswith('/ontology/functions') and args[1]['function']=='ReadMapLayers'
        return dict(frames=rows,checkedAt=now.isoformat())
    return rows,LayerFeed(read,'local')


def test_one_verified_run_and_expiry_even_when_cached(monkeypatch,tmp_path):
    rows,feed=fixture(monkeypatch,tmp_path)
    data=feed.published()
    assert len(data)==5
    assert {data[k]['runId'] for k in KEYS}=={'one'}
    first=rows[0]
    first['expiresAt']='2020-01-01T00:00:00Z'
    assert feed.view(first['id'])['status']=='expired'
    assert 'sample' not in feed.view(first['id'])


@pytest.mark.parametrize('change',['digest','partial','offline','release','missing'])
def test_bad_publication_never_falls_back_to_external_api(change,monkeypatch,tmp_path):
    rows,feed=fixture(monkeypatch,tmp_path)
    if change=='digest':
        rows[-1]['digest']='bad'
    elif change=='partial':
        rows.pop()
    elif change=='offline':
        def offline(*_):
            raise OSError
        feed.read=offline
    elif change=='release':
        monkeypatch.setenv('TOC_EXERCISE_RELEASE','changed')
    else:
        (tmp_path/'map-receipt.json').unlink()
    result=feed.published()
    assert result['runId'] is None
    assert all(result[key]['status']=='unavailable' and 'sample' not in result[key] for key in KEYS)
