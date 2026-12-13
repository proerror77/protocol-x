"""Fixed public HKO half-hour grid. Never send the viewport, route or an operator location."""
import csv
from datetime import datetime
from functools import lru_cache
from http.client import HTTPException
from math import isfinite
from threading import Lock, Thread
from time import time
from urllib.request import ProxyHandler, Request, build_opener

from app.travel_actions import NoRedirect
from .weather import HK

URL = 'https://data.weather.gov.hk/weatherAPI/hko_data/F3/Gridded_rainfall_nowcast.csv'
AGE = 1800


@lru_cache(maxsize=64)
def stamp(value):
    return int(datetime.strptime(value, '%Y%m%d%H%M').replace(tzinfo=HK).timestamp())


def parse_grid(text):
    rows = csv.reader(text.splitlines())
    header = next(rows, [])
    if len(header) != 5 or not header[-1].endswith('(mm)'):
        raise ValueError('Unknown rainfall feed')
    issued = None
    frames = {}
    for at, end, latitude, longitude, amount in rows:
        if issued is None:
            issued = stamp(at)
        period = stamp(end)
        if stamp(at) != issued or period - issued not in (1800,3600,5400,7200):
            raise ValueError('Mixed or invalid rainfall periods')
        lat, lon = float(latitude), float(longitude)
        if not (22.05 <= lat <= 22.65 and 113.75 <= lon <= 114.55):
            continue
        try:
            value = float(amount)
        except ValueError:
            value = None
        if value is not None and (not isfinite(value) or not 0 <= value <= 1000):
            value = None
        frame = frames.setdefault(period,{})
        if (lat,lon) in frame:
            raise ValueError('Duplicate grid point')
        frame[lat,lon] = value
    if len(frames)!=4:
        raise ValueError('Incomplete forecast')
    cells = next(iter(frames.values()))
    latitudes = sorted({y for y,x in cells}, reverse=True)
    longitudes = sorted({x for y,x in cells})
    for axis in (latitudes,longitudes):
        if not 30 <= len(axis) <= 50 or any(not .016 <= abs(a-b) <= .021 for a,b in zip(axis,axis[1:])):
            raise ValueError('Unexpected grid spacing')
    if len(cells)!=len(latitudes)*len(longitudes) or any(f.keys()!=cells.keys() for f in frames.values()):
        raise ValueError('Incomplete grid')
    return dict(issued=issued,expires=issued+AGE,latitudes=latitudes,longitudes=longitudes,
                frames=[dict(end=end,values=[grid[y,x] for y in latitudes for x in longitudes])
                        for end,grid in sorted(frames.items())])


def download():
    with build_opener(ProxyHandler({}),NoRedirect()).open(Request(URL),timeout=35) as response:
        raw=response.read(4_000_001)
        if response.geturl()!=URL or len(raw)>4_000_000:
            raise ValueError('Unexpected response')
    return parse_grid(raw.decode('utf-8-sig'))


class Nowcast:
    def __init__(self):
        self.lock=Lock()
        self.grid=None
        self.fetching=False
        self.retry=0
        self.failed=False

    def refresh(self):
        try:
            grid=download()
            with self.lock:
                if grid['issued']>time() or (self.grid and grid['issued']<self.grid['issued']):
                    raise ValueError('Clock mismatch')
                self.grid=grid
                self.failed=False
        except (OSError,HTTPException,ValueError,OverflowError,csv.Error):
            with self.lock:
                self.failed=True
        finally:
            with self.lock:
                self.retry=time()+(90 if self.failed else 180)
                self.fetching=False

    def read(self):
        now=time()
        with self.lock:
            if not self.fetching and now>=self.retry:
                self.fetching=True
                Thread(target=self.refresh,daemon=True).start()
            retry=3 if self.fetching else max(1,int(self.retry-now))
            if self.grid and self.grid['issued']<=now<self.grid['expires']:
                return dict(self.grid,status='cached' if self.failed else 'ok',retry_in=retry)
            return dict(status='loading' if self.fetching else 'stale' if self.grid else 'unavailable',
                        frames=[],retry_in=retry)
