
  base.sources.set('MapFeed',{assertCurrent:producerOnly,apply:producerOnly});
  base.handlers.set('ReadMapFeed',producerOnly);
  base.handlers.set('ReadMapLayers',async (_,{objects})=>{
    const {items,cursor}=await objects.query({type:'MapLayerFrame',limit:5});
    if(cursor||items.length!==4)throw Error('Map feed incomplete');
    const now=Date.now();
    const frames=items.map(({properties:p,revision})=>{
      const {payload,...summary}=p;
      if(createHash('sha256').update(payload).digest('hex')!==p.digest)throw Error('Layer digest mismatch');
      let status=p.status;
      if(['fresh','degraded'].includes(status)) {
        if(Date.parse(p.observedAt)>now)status='unavailable';
        else if(!(Date.parse(p.expiresAt)>now))status='expired';
      }
      const data=['fresh','degraded'].includes(status)?JSON.parse(payload):null;
      if(data) {
        for(const key of ['aircraft','stations'])if(data[key]) {
          data[key]=data[key].filter(v=>v.observed*1000<=now&&v.expires*1000>now);
        }
        if(data.observations)data.observations=data.observations.filter(v=>Date.parse(v.observedAt)<=now&&Date.parse(v.staleAt)>now);
        if(data.radar?.expires*1000<=now)data.radar={status:'stale',time:null,url:null};
      }
      return {...summary,revision,status,data};
    });
    return {frames,checkedAt:new Date(now).toISOString()};
  });
