from datetime import datetime, timedelta
import pytest
from toc_web import nowcast


def sample():
    start=datetime(2026,12,14,2,0,tzinfo=nowcast.HK)
    yield 'at,end,lat,lon,rain (mm)'
    for i in range(1,5):
        end=start+timedelta(minutes=30*i)
        for r in range(30):
            for c in range(30):
                v='N/A' if c==0 else str(i-1)
                yield f'{start:%Y%m%d%H%M},{end:%Y%m%d%H%M},{22.6-.018*r:.3f},{113.8+.019*c:.3f},{v}'


def test_known_dry_missing_and_wet_cells():
    grid=nowcast.parse_grid('\n'.join(sample()))
    assert [f['values'][:2] for f in grid['frames']]==[[None,0],[None,1],[None,2],[None,3]]
    assert grid['frames'][-1]['end']==grid['issued']+7200


def test_incomplete_or_duplicate_grid_is_not_published():
    rows=list(sample())
    for broken in [rows[:-1],rows+[rows[-1]]]:
        with pytest.raises(ValueError):
            nowcast.parse_grid('\n'.join(broken))
