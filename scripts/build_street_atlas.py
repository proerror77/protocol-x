"""Offline Hong Kong fallback. Build-only tools: osmium, Pillow and numpy."""
import argparse
from collections import defaultdict
from hashlib import sha256
import json
import math
from pathlib import Path
import numpy as np
import osmium
from PIL import Image, ImageDraw, ImageFont

SIZE = 512
CLASSES = ['service','residential','unclassified','tertiary','secondary','primary','trunk','motorway']
PLACES = ['city','town','suburb','quarter','village','neighbourhood']


def project(lon, lat):
    return (lon+180)/360, (1-math.asinh(math.tan(math.radians(lat)))/math.pi)/2


class Network(osmium.SimpleHandler):
    def __init__(self):
        super().__init__()
        self.lines, self.labels = [], []

    def node(self, n):
        place = n.tags.get('place')
        if place in PLACES:
            name = n.tags.get('name:zh') or n.tags.get('name')
            if name:
                self.labels.append((PLACES.index(place), name, project(n.location.lon, n.location.lat)))

    def way(self, w):
        kind = w.tags.get('highway','').removesuffix('_link')
        if kind not in CLASSES:
            return
        pts = [project(n.lon,n.lat) for n in w.nodes if n.location.valid()]
        if len(pts)<2:
            return
        rank = CLASSES.index(kind)
        self.lines.append((rank,pts))
        name = w.tags.get('name:zh') or w.tags.get('name')
        if name and rank>=1 and len(pts)>=3:
            self.labels.append((13-rank,name,pts[len(pts)//2]))


def background(path):
    h = np.asarray(Image.open(path).convert('RGB'),dtype='float32')
    z = h[:,:,0]*256+h[:,:,1]+h[:,:,2]/256-32768
    # Blank margins of the HK grid carry no survey evidence.
    t = np.clip((z-6)/160,0,1)[:,:,None]
    rgb = np.array([242,241,233])*(1-t)+np.array([176,211,178])*t
    rgb[z<=0] = [162,207,227]
    return Image.fromarray(rgb.astype('uint8')).resize((SIZE,SIZE),Image.Resampling.BILINEAR)


def render(net, root, out, zoom, font):
    tiles = {(int(p.parent.name),int(p.stem)):p for p in (root/str(zoom)).glob('*/*.png')}
    roads, labels = defaultdict(list), defaultdict(list)
    n = 2**zoom
    for rank,pts in net.lines:
        if rank < max(0,15-zoom) or (zoom<13 and rank==3):
            continue
        line=[(round(x*n*SIZE),round(y*n*SIZE)) for x,y in pts]
        xs,ys=zip(*line)
        for x in range((min(xs)-8)//SIZE,(max(xs)+8)//SIZE+1):
            for y in range((min(ys)-8)//SIZE,(max(ys)+8)//SIZE+1):
                if (x,y) in tiles:
                    roads[x,y].append((rank,[(a-x*SIZE,b-y*SIZE) for a,b in line]))
    taken=set()
    for rank,name,(x,y) in sorted(net.labels):
        if rank>zoom-9 and not (zoom>=13 and rank>=6 and rank<=zoom-5):
            continue
        x,y=round(x*n*SIZE),round(y*n*SIZE)
        size=28 if rank<3 else 23 if rank<6 else 20
        if len(name)>10 or (x//SIZE,y//SIZE) not in tiles:
            continue
        cells={(i,j) for i in range((x-size*len(name)//2-14)//24,(x+size*len(name)//2+14)//24+1)
               for j in range((y-24)//22,(y+24)//22+1)}
        if cells & taken or (name,x//440,y//440) in taken:
            continue
        taken.update(cells)
        taken.add((name,x//440,y//440))
        for a in range((x-180)//SIZE,(x+180)//SIZE+1):
            for b in range((y-36)//SIZE,(y+36)//SIZE+1):
                labels[a,b].append((x-a*SIZE,y-b*SIZE,name,size))
    fonts={s:ImageFont.truetype(font,s) for s in (20,23,28)}
    for key,path in tiles.items():
        image=background(path)
        draw=ImageDraw.Draw(image)
        lines=sorted(roads[key])
        for edge in (True,False):
            for rank,line in lines:
                width=max(2,rank+zoom-14)
                color=('#e9b562' if rank>=6 else '#d6c9a9' if rank>=4 else '#d4d8d2') if edge else (
                    '#ffdc8f' if rank>=6 else '#fff6d6' if rank>=4 else '#ffffff')
                draw.line(line,color,width+2*int(edge),joint='curve')
        for x,y,name,size in labels[key]:
            draw.text((x,y),name,font=fonts[size],anchor='mm',fill='#203b47' if size>20 else '#4c6063',
                      stroke_width=3,stroke_fill='#ffffff')
        dest=out/path.relative_to(root).with_suffix('.webp')
        dest.parent.mkdir(parents=True,exist_ok=True)
        image.save(dest,quality=86,method=1)
    print(zoom,len(tiles),flush=True)


if __name__=='__main__':
    p=argparse.ArgumentParser()
    for name in ('pbf','terrain','out','font'):
        p.add_argument(name,type=Path)
    args=p.parse_args()
    network=Network()
    network.apply_file(str(args.pbf),locations=True,idx='flex_mem')
    for z in range(8,16):
        render(network,args.terrain,args.out,z,str(args.font))
    (args.out/'manifest.json').write_text(json.dumps(dict(
        roads=sha256(args.pbf.read_bytes()).hexdigest(),terrain=json.loads((args.terrain/'index.json').read_text())['sha256'],
        credit='© OpenStreetMap contributors (ODbL), Lands Department, HKSAR Government',maxZoom=15)))
