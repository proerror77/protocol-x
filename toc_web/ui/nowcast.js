// Rainfall amounts are per half hour. No spatial interpolation or extrapolation.
export const bands=[[.00001,'#339ef7'],[1,'#00c6b2'],[5,'#fbc751'],[10,'#fc7244'],[20,'#ca48ab']];
export function frameAt(grid,index,now) {
  if(!grid || (grid.status && !['ok','cached'].includes(grid.status)) ||
    !Number.isFinite(grid.issued) || !Number.isFinite(grid.expires) ||
    !(grid.issued<=now && now<grid.expires))return null;
  const frame=grid.frames?.[index];
  return frame && Number.isFinite(frame.end) && frame.end>now && Array.isArray(frame.values) ? frame:null;
}
function edges(axis) {
  return [axis[0]+(axis[0]-axis[1])/2,
    ...axis.slice(1).map((v,i)=>(axis[i]+v)/2),
    axis.at(-1)+(axis.at(-1)-axis.at(-2))/2];
}
function locate(edges,v) {
  const ascending=edges[0]<edges[1];
  const n=edges.findIndex(edge=>ascending?v<edge:v>edge);
  return n>0?n-1:-1;
}
export function exposure(grid,frame,line) {
  if(!frame||!line?.length)return null;
  const ys=edges(grid.latitudes),xs=edges(grid.longitudes);
  let total=0,covered=0,maximum=null,peak=null;
  for(let i=1;i<line.length;i++) {
    const [y,x]=line[i-1],dy=line[i][0]-y,dx=line[i][1]-x;
    const length=Math.hypot(dy,dx*Math.cos(y*Math.PI/180))*111195;
    const steps=Math.ceil(length/100);
    total+=length;
    for(let k=0;k<steps;k++) {
      const fraction=(k+.5)/steps;
      const lat=y+dy*fraction,lon=x+dx*fraction;
      const row=locate(ys,lat),col=locate(xs,lon);
      if(row<0||col<0)continue;
      const value=frame.values[row*grid.longitudes.length+col];
      if(!Number.isFinite(value)||value<0)continue;
      covered+=length/steps;
      if(maximum===null||value>maximum){maximum=value;peak=[lat,lon];}
    }
  }
  if(!total)return null;
  return {coverage:Math.min(100,Math.floor(100*covered/total+1e-8)),maximum,peak};
}
export function raster(grid,frame) {
  const ys=edges(grid.latitudes), xs=edges(grid.longitudes);
  const [north,south,west,east]=[ys[0],ys.at(-1),xs[0],xs.at(-1)];
  const canvas=document.createElement('canvas');
  canvas.width=grid.longitudes.length*16;
  canvas.height=grid.latitudes.length*16;
  const ctx=canvas.getContext('2d');
  const x=xs.map(v=>Math.round(canvas.width*(v-west)/(east-west)));
  function draw(project) {
    const y=ys.map(v=>Math.round(canvas.height*(project(north)-project(v))/(project(north)-project(south))));
    ctx.clearRect(0,0,canvas.width,canvas.height);
    frame.values.forEach((v,i)=>{
      if(!Number.isFinite(v)||v<=0)return;
      const a=i%grid.longitudes.length,b=Math.floor(i/grid.longitudes.length);
      ctx.fillStyle=bands.findLast(([limit])=>v>=limit)?.[1]||bands[0][1];
      ctx.fillRect(x[a],y[b],x[a+1]-x[a],y[b+1]-y[b]);
    });
    return canvas.toDataURL('image/png');
  }
  // A provider may republish corrected amounts with the same validity window.
  const key=JSON.stringify([grid.issued,frame.end,grid.latitudes,grid.longitudes,frame.values]);
  return {west,east,north,south,key,flat:draw(v=>Math.asinh(Math.tan(v*Math.PI/180))),globe:draw(v=>v)};
}

export function forecastControl(host,onChange,focus) {
  const times=document.createElement('div'), line=document.createElement('p');
  const legend=document.createElement('div');
  times.className='forecast-times';legend.className='forecast-legend';
  for(const [i,[limit,color]] of bands.entries()) {
    const segment=document.createElement('span');
    segment.textContent=i?limit+'+':'>0';
    segment.style.borderColor=color;legend.append(segment);
  }
  const title=document.createElement('small');
  title.textContent='每半小时累计雨量 · mm · 香港时间';
  const locate=document.createElement('button');
  locate.textContent='查看沿线峰值位置';
  const buttons=Array.from({length:4},(_,i)=>{
    const b=document.createElement('button');
    b.type='button'; b.dataset.frame=i; b.onclick=()=>onChange(i);
    times.append(b);return b;
  });
  host.append(title,times,legend,line,locate);
  const clock=s=>new Date(s*1000).toLocaleTimeString('zh-CN',{timeZone:'Asia/Hong_Kong',hour12:false,hour:'2-digit',minute:'2-digit'});
  return (grid,index,stats,now,visible)=>{
    host.hidden=!visible;
    if(!visible)return;
    for(const [i,b] of buttons.entries()) {
      const f=frameAt(grid,i,now);
      b.disabled=!f;
      b.setAttribute('aria-pressed',Boolean(f)&&i===index);
      b.textContent=f?clock(f.end):'—';
      b.title=f?clock(f.end-1800)+' – '+clock(f.end):'暂无数据';
    }
    const frame=frameAt(grid,index,now);
    const prefix=frame?clock(frame.end-1800)+' – '+clock(frame.end)+' · ':'';
    line.textContent=!frame?'时段不可用':prefix+(stats?
      (stats.maximum==null?'沿线无有效网格':'沿线最高 '+stats.maximum+' mm · 覆盖 '+stats.coverage+'%'):'载入路线可查看沿线预报');
    locate.hidden=!(frame && stats?.maximum>0 && stats.peak);
    locate.onclick=locate.hidden?null:()=>focus(stats.peak);
  };
}
