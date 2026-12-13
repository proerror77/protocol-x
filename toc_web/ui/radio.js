// Same channel, session and press lifecycle as Protocol X VoiceChannel.
let sdk;
function loadClient() {
  if (!sdk) sdk=new Promise((resolve,reject)=>{
    const script=document.createElement('script');
    script.src='/lib-ptt.js';
    script.onload=()=>resolve(window.LivekitClient);
    script.onerror=()=>{sdk=null;reject(Error('未安装 LiveKit 客户端'));};
    document.head.append(script);
  });
  return sdk;
}
export function radio(actor) {
  const listen=document.getElementById('listen'), talk=document.getElementById('talk');
  const status=msg=>document.getElementById('audioState').textContent=msg;
  const headers={'X-Toc-Drill':'synthetic','X-Toc-Actor':actor,'Content-Type':'application/json'};
  let channel, connection, turn;
  async function post(url,body) {
    const r=await fetch(url,{method:'POST',headers,body:JSON.stringify(body),signal:AbortSignal.timeout(3200)});
    const result=await r.json();
    if(!r.ok) throw Error(result.detail||'对讲连接中断');
    return result;
  }
  const floor=(state,op)=>post(state.url+'/floor/'+op,state.press);
  async function stop() {
    const state=turn;
    if(!state) return;
    turn=null;
    clearTimeout(state.timeout);
    clearInterval(state.renew);
    state.track?.stop();
    talk.disabled=true;
    try {
      if(state.track) await state.conn.room.localParticipant.unpublishTrack(state.track);
    } catch { /* Disconnect also removes the publication. */ } finally {
      if(state.claimed) await floor(state,'release').catch(()=>{});
      if(connection===state.conn && !turn) {
        talk.disabled=false;
        status('已接听 · 按住对讲');
      }
    }
  }
  function leave() {
    const prior=connection;
    connection=null;
    stop();
    prior?.room?.disconnect();
    document.querySelectorAll('audio[data-ptt]').forEach(el=>el.remove());
    talk.disabled=true;
    listen.textContent='接听';
    status('Protocol X · 语音未连接');
  }
  listen.onclick=async()=>{
    if(connection) return leave();
    const conn=connection={};
    status('正在加入频道…');
    try {
      const [client,session]=await Promise.all([loadClient(),post(channel+'/join',{})]);
      if(conn!==connection) return;
      conn.session=session;
      const room=conn.room=new client.Room();
      room.on(client.RoomEvent.TrackSubscribed,track=>{
        if(track.kind!=='audio'||connection!==conn) return;
        const element=track.attach();
        element.hidden=true;
        element.dataset.ptt='true';
        document.body.append(element);
        element.play().catch(()=>status('请重新接听以启用声音'));
      });
      room.on(client.RoomEvent.TrackUnsubscribed,track=>track.detach().forEach(el=>el.remove()));
      room.on(client.RoomEvent.Disconnected,()=>{if(conn===connection) leave();});
      await room.connect(session.url,session.token);
      if(conn!==connection) return room.disconnect();
      listen.textContent='断开';
      talk.disabled=false;
      status('已接听 · 按住对讲');
    } catch(e) {
      if(conn===connection) {leave();status(e.message);}
    }
  };
  talk.onpointerdown=async e=>{
    if(!connection?.room || turn || talk.disabled) return;
    talk.setPointerCapture(e.pointerId);
    const conn=connection;
    const state=turn={conn,url:channel,press:{session_id:conn.session.session_id,press_id:crypto.randomUUID()}};
    const fail=async err=>{
      if(turn!==state) return;
      await stop();
      if(connection===conn && !turn) status(err.message);
    };
    status('申请话权…');
    try {
      const {lease_ms}=await floor(state,'claim');
      if(turn!==state) return void floor(state,'release').catch(()=>{});
      state.claimed=true;
      state.renew=setInterval(()=>floor(state,'renew').catch(fail),Math.floor(lease_ms/2));
      state.timeout=setTimeout(stop,30000);
      const track=await window.LivekitClient.createLocalAudioTrack();
      if(turn!==state) return track.stop();
      state.track=track;
      const participant=conn.room.localParticipant;
      // Server lease and LiveKit permission notification may arrive in either order.
      for(let i=0;i<40 && !participant.permissions?.canPublish && turn===state;i++)
        await new Promise(resolve=>setTimeout(resolve,50));
      if(turn!==state) return;
      if(!participant.permissions?.canPublish) throw Error('未确认麦克风话权');
      await participant.publishTrack(track);
      if(turn===state) status('正在讲话 · 松开结束');
      else await participant.unpublishTrack(track);
    } catch(e) {await fail(e);}
  };
  talk.onpointerup=talk.onpointercancel=talk.onlostpointercapture=stop;
  window.addEventListener('blur',stop);
  window.addEventListener('pagehide',leave);
  return {change(person){leave();channel=person?'/api/field/events/hk-exercise/channels/'+person+'/ptt':null;}};
}
