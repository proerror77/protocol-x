// Standalone pure function embedded into the versioned Foundry implementation at compose time.
export function sampleShuttleRain(road,grid,start) {
  const unknown={coverage:0,maximum:null,periods:[]};
  if(!grid || !Number.isFinite(start) || !(road.seconds>0))return unknown;
  const {latitudes:ys,longitudes:xs,frames}=grid;
  if(!Array.isArray(ys)||!Array.isArray(xs)||!Array.isArray(frames)||ys.length<2||xs.length<2)return unknown;
  const locate=(axis,v)=>{
    const sign=axis[1]>axis[0]?1:-1;
    if(sign*(v-axis[0]) < -Math.abs(axis[1]-axis[0])/2)return -1;
    for(let i=1;i<axis.length;i++)if(sign*(v-(axis[i-1]+axis[i])/2)<0)return i-1;
    return sign*(v-axis.at(-1))<Math.abs(axis.at(-1)-axis.at(-2))/2?axis.length-1:-1;
  };
  const points=road.coordinates;
  const lengths=points.slice(1).map(([x,y],i)=>Math.hypot(y-points[i][1],
    (x-points[i][0])*Math.cos(points[i][1]*Math.PI/180))*111195);
  const total=lengths.reduce((a,b)=>a+b,0);
  if(!Number.isFinite(total)||total<=0||total>500000)return unknown;
  let distance=0,covered=0,maximum=null;
  const periods=new Set();
  for(const [i,length] of lengths.entries()){
    const [x,y]=points[i], [endX,endY]=points[i+1];
    const count=Math.ceil(length/100);
    for(let n=0;n<count;n++){
      const f=(n+.5)/count;
      const t=start+road.seconds*(distance+length*f)/total;
      const frame=frames.find(v=>v.end-1800<=t && t<v.end);
      if(!frame||frame.values?.length!==ys.length*xs.length)continue;
      const row=locate(ys,y+(endY-y)*f),col=locate(xs,x+(endX-x)*f);
      if(row<0||col<0)continue;
      const amount=frame.values[row*xs.length+col];
      if(!Number.isFinite(amount)||amount<0||amount>1000)continue;
      covered+=length/count;
      maximum=maximum===null?amount:Math.max(maximum,amount);
      periods.add(frame.end);
    }
    distance+=length;
  }
  return {coverage:Math.min(100,Math.floor(100*covered/total+1e-8)),maximum,periods:[...periods]};
}
