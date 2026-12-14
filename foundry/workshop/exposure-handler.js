
// Evaluate both departures against exactly one publication and one OSRM geometry.
// A uniform travel speed is an approximation, not a traffic or flood observation.
  base.handlers.set('AssessShuttleExposure',async ({transfer,revision,departures},ctx)=>{
    const result=await base.handlers.get('PlanShuttleRoute')({transfer,revision},ctx);
    const board=await base.handlers.get('ReadMapLayers')({},ctx);
    const source=board.frames.find(f=>f.id==='nowcast');
    const road=result.routes[0];
    const evidence=board.frames.filter(f=>['weather','nowcast','tak'].includes(f.id))
      .map(({id,digest,status,revision,synthetic,expiresAt})=>({id,digest,status,revision,synthetic,expiresAt}));
    const windows=departures.map(at=>sampleShuttleRain(road,source.data,Date.parse(at)/1000));
    return {revision,routeDigest:road.digest,seconds:road.seconds,meters:road.meters,evidence,windows};
  });
