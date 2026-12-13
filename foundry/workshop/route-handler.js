
  const routeTask = async (args,objects) => {
    const task=await objects.read(args.transfer);
    const p=task.properties;
    return args.transfer.id==='hk-shuttle-01' && p.eventId==='hk-exercise' && p.sourceSystem==='synthetic'
      && task.revision===args.taskRevision && p.dispatchState==='acknowledged' && !p.pendingDriverId;
  };
  base.handlers.set('CanProposeShuttleRoute',async (args,{objects})=>{
    if(!await routeTask(args,objects) || args.provider!=='OSRM') return false;
    const now=Date.now(), start=Date.parse(args.plannedAt), end=Date.parse(args.validUntil);
    if(!(start<=now && now<end && end-start<=300000)) return false;
    const route=JSON.parse(args.geometry);
    return createHash('sha256').update(args.geometry).digest('hex')===args.routeDigest
      && route.seconds===args.seconds && Math.round(route.meters)===args.meters
      && route.seconds>0 && route.meters>0 && Array.isArray(route.coordinates)
      && route.coordinates.length>=2 && route.coordinates.every(([x,y])=>
        Number.isFinite(x) && Number.isFinite(y) && x>=113 && x<=115 && y>=21 && y<=24);
  });
  const review=async (args,{objects})=>{
    const impact=await objects.read(args.impact);
    const p=impact.properties;
    const now=Date.now(), at=Date.parse(args.reviewedAt);
    return impact.revision===args.expectedRevision && p.reviewState==='pending'
      && p.transferId===args.transfer.id && p.taskRevision===args.taskRevision && p.status==='pending'
      && Date.parse(p.plannedAt)<=at && at<=now && now-at<=30000 && now<Date.parse(p.validUntil)
      && await routeTask(args,objects);
  };
  base.handlers.set('CanApproveShuttleRoute',review);
  base.handlers.set('CanRejectShuttleRoute',review);

  // All route consumers (desk and evaluation) get the same validity decision.
  const loadTransfer=async ({transfer},objects)=>{
    if(transfer.type!=='TransferLeg'||transfer.id!=='hk-shuttle-01') throw Error('Unknown exercise');
    const task=await objects.read(transfer);
    if(task.properties.eventId!=='hk-exercise'||task.properties.sourceSystem!=='synthetic') throw Error('Outside exercise');
    return task;
  };
  const effective=(task,item,now)=>{
    const p=item.properties, t=task.properties;
    if(!p.reviewState || p.transferId!==task.ref.id) throw Error('Unexpected route');
    if(p.reviewState==='rejected') return 'rejected';
    const adopted=p.reviewState==='approved';
    if(task.revision!==p.taskRevision+Number(adopted) || t.pendingDriverId || t.dispatchState!=='acknowledged'
        || (adopted && t.approvedRouteId!==item.ref.id)) return 'superseded';
    return Date.parse(p.validUntil)>now ? p.reviewState : 'expired';
  };
  const summaryFields=['transferId','routeDigest','taskRevision','provider','meters','seconds','plannedAt',
    'validUntil','reviewState','reviewedAt'];
  const summarize=(task,item,now)=>({id:item.ref.id,revision:item.revision,state:effective(task,item,now),
    ...Object.fromEntries(summaryFields.map(k=>[k,item.properties[k]??null]))});
  base.handlers.set('ReadShuttleRouteBoard',async (args,{objects})=>{
    const task=await loadTransfer(args,objects);
    const {items}=await objects.query({type:'RouteImpact',where:{transferId:task.ref.id},
      orderBy:[{property:'plannedAt',direction:'desc'}],select:summaryFields,limit:50});
    const active=task.properties.approvedRouteId;
    if(active && !items.some(item=>item.ref.id===active)) items.push(await objects.read({type:'RouteImpact',id:active}));
    const now=Date.now();
    const proposals=items.filter(i=>i.properties.reviewState).map(i=>summarize(task,i,now));
    const status=task.properties.pendingDriverId?'handoff':task.properties.dispatchState!=='acknowledged'?'awaiting_acceptance':
      proposals.some(p=>p.state==='pending')?'review':proposals.some(p=>p.state==='approved')?'approved':'preview';
    return {revision:task.revision,status,proposals,asOf:new Date(now).toISOString()};
  });
  base.handlers.set('ReadShuttleRoute',async (args,{objects})=>{
    const task=await loadTransfer(args,objects);
    if(args.impact.type!=='RouteImpact') throw Error('Expected RouteImpact');
    const item=await objects.read(args.impact);
    const row=summarize(task,item,Date.now());
    const geometry=item.properties.geometry;
    const result={revision:task.revision,summary:row};
    if(['approved','pending'].includes(row.state)){
      if(createHash('sha256').update(geometry).digest('hex')!==row.routeDigest) throw Error('Route integrity');
      result.route=JSON.parse(geometry);
    }
    return result;
  });
  base.handlers.set('PlanShuttleRoute',async (args,{objects,signal})=>{
    const task=await loadTransfer(args,objects);
    if(args.revision!==task.revision) throw Error('Stale revision');
    const site=async id=>(await objects.read({type:'Site',id})).properties;
    const [origin,destination]=await Promise.all([site(task.properties.originSiteId),site(task.properties.destinationSiteId)]);
    const stops=args.via?[origin,args.via,destination]:[origin,destination];
    const path=stops.map(({latitude:y,longitude:x})=>{
      if(!(x>=113.8 && x<=114.5 && y>=22.1 && y<=22.6)) throw Error('Outside Hong Kong');
      return x.toFixed(6)+','+y.toFixed(6);
    }).join(';');
    const url='http://127.0.0.1:15051/route/v1/driving/'+path+
      '?geometries=geojson&overview=full&alternatives=true&steps=true&radiuses='+(args.via?'300;800;300':'300;300');
    const response=await fetch(url,{signal:AbortSignal.any([signal,AbortSignal.timeout(3500)]),redirect:'error'});
    if(!response.ok) throw Error('No local driving route');
    const bytes=await response.arrayBuffer();
    if(bytes.byteLength>2000000) throw Error('Route too large');
    const data=JSON.parse(new TextDecoder().decode(bytes));
    if(data.code!=='Ok'||!data.routes?.length) throw Error('Missing route');
    const routes=data.routes.slice(0,3).map(r=>{
      const coordinates=r.geometry.coordinates;
      if(r.geometry.type!=='LineString'||coordinates.length<2||coordinates.length>30000||
        !coordinates.every(([x,y])=>Number.isFinite(x)&&Number.isFinite(y)&&x>=113&&x<=115&&y>=21&&y<=24)||
        !(r.distance>0 && r.distance<1e8 && r.duration>0 && r.duration<1e8)) throw Error('Invalid route');
      const streets=[];
      for(const leg of r.legs) for(const step of leg.steps) {
        const name=step.name.trim();
        if(name && step.distance>0 && streets.at(-1)!==name) streets.push(name);
      }
      const route={coordinates,meters:r.distance,seconds:Math.ceil(r.duration),streets};
      if(args.via) {
        const [lon,lat]=data.waypoints[1].location;
        if(!(lon>=113&&lon<=115&&lat>=21&&lat<=24)) throw Error('Invalid stop');
        route.via=[lat,lon];
      }
      return {...route,digest:createHash('sha256').update(JSON.stringify(route)).digest('hex')};
    });
    return {revision:task.revision,provider:'OSRM',traffic:false,planned_at:new Date().toISOString(),ttl_seconds:300,routes};
  });
