export function radio(actor) {
  const listen=document.getElementById('listen'), talk=document.getElementById('talk');
  const status=msg=>document.getElementById('audioState').textContent=msg;
  const headers={'X-Toc-Drill':'synthetic'};
  let channel, ctx, mic, node, turn, cursor=0, end=0;
  async function send(url,body) {
    const response=await fetch(url,{method:'POST',body,headers,signal:AbortSignal.timeout(900)});
    if(!response.ok) throw Error(response.status===409?'对方正在讲话':'语音连接中断');
  }
  function stop() {
    if(!turn) return;
    clearTimeout(turn.timer);
    turn=null;
    mic?.getTracks().forEach(track=>track.stop());
    mic=null;
    node?.disconnect();
    node=null;
    send(channel,null).catch(()=>{});
    status('已接听 · 按住对讲');
  }
  function leave() {
    stop();
    ctx?.close();
    ctx=null;
    cursor=end=0;
    talk.disabled=true;
    listen.textContent='接听';
    status('本机演练 · 语音未连接');
  }
  async function poll(audio) {
    if(ctx!==audio) return;
    try {
      const r=await fetch(channel+'?after='+cursor,{headers,signal:AbortSignal.timeout(1600)});
      if(!r.ok) throw Error();
      const samples=new Int16Array(await r.arrayBuffer());
      if(ctx!==audio) return;
      cursor=Number(r.headers.get('X-Sequence'));
      if(samples.length && !turn) {
        const buf=audio.createBuffer(1,samples.length,16000);
        buf.copyToChannel(Float32Array.from(samples,x=>x/32768),0);
        const source=audio.createBufferSource();
        source.buffer=buf;
        source.connect(audio.destination);
        end=Math.max(end,audio.currentTime+0.035);
        source.start(end);
        end+=buf.duration;
      }
      setTimeout(()=>poll(audio),125);
    } catch {
      if(ctx===audio) {leave();status('对讲中断，请重连');}
    }
  }
  listen.onclick=async()=>{
    if(ctx) return leave();
    try {
      const audio=ctx=new AudioContext({sampleRate:16000});
      await audio.resume();
      await audio.audioWorklet.addModule('/ui/microphone.js');
      if(audio!==ctx) return;
      listen.textContent='断开';
      talk.disabled=false;
      status('已接听 · 按住对讲');
      poll(audio);
    } catch {leave();status('浏览器无法启动对讲');}
  };
  talk.onpointerdown=async e=>{
    if(!ctx||turn) return;
    talk.setPointerCapture(e.pointerId);
    const state=turn={timer:setTimeout(stop,30000)};
    try {
      const stream=await navigator.mediaDevices.getUserMedia({audio:true});
      if(turn!==state) {stream.getTracks().forEach(t=>t.stop());return;}
      mic=stream;
      node=new AudioWorkletNode(ctx,'microphone');
      ctx.createMediaStreamSource(stream).connect(node).connect(ctx.destination);
      status('正在讲话 · 松开结束');
      node.port.onmessage=({data})=>{
        if(turn!==state) return;
        send(channel,data).catch(err=>{if(turn===state){stop();status(err.message);}});
      };
    } catch {stop();status('麦克风不可用');}
  };
  talk.onpointerup=talk.onpointercancel=talk.onlostpointercapture=stop;
  window.addEventListener('blur',stop);
  window.addEventListener('pagehide',leave);
  return {change(person){leave();channel=person?'/api/radio/'+person+'/'+actor:null;}};
}
