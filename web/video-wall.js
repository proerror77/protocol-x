const PROTO_LABELS = {
  hls: 'HLS',
  webrtc_iframe: 'OTS WebRTC',
  mjpeg: 'MJPEG',
  mp4: 'MP4 流',
  local_camera: '本机采集卡',
};

export function createVideoWall({ api, context, showSuccess, showError }) {
  const root = document.querySelector('#video-wall-panel');
  if (!root) return { refresh: () => {}, setVisible: () => {} };

  const grid = root.querySelector('#video-wall-grid');
  const countBadge = root.querySelector('#video-wall-count');
  const layoutButtons = root.querySelectorAll('[data-video-layout]');
  const addBtn = root.querySelector('#video-add-btn');
  const quickCamBtn = root.querySelector('#video-quick-cam');
  const livekitBtn = root.querySelector('#video-livekit-btn');
  const refreshBtn = root.querySelector('#video-refresh-btn');

  const dialog = document.querySelector('#video-add-dialog');
  const form = document.querySelector('#video-add-form');
  const nameInput = document.querySelector('#video-add-name');
  const protoSelect = document.querySelector('#video-add-protocol');
  const urlInput = document.querySelector('#video-add-url');
  const urlWrap = document.querySelector('#video-add-url-wrap');
  const latInput = document.querySelector('#video-add-lat');
  const lonInput = document.querySelector('#video-add-lon');
  const cancelBtn = document.querySelector('#video-add-cancel');

  let layout = 4; // 1 | 4 | 9
  let visible = false;
  let feeds = [];
  let livekitStreams = [];
  const activeResources = [];
  let livekitRoom = null;

  function cleanupStreams() {
    while (activeResources.length) {
      const stop = activeResources.pop();
      try { stop(); } catch { /* ignore */ }
    }
  }

  async function connectOperatorLiveKit() {
    const eventId = context().eventId;
    if (!eventId) return;
    try {
      const info = await api(`/api/events/${encodeURIComponent(eventId)}/livekit/video-channels`);
      if (!info.channels?.length) {
        showError(`当前本机模式未启用 LiveKit 媒体服务。香港试点 LiveKit 入口为 ${info.default_rtc_url}，连接试点后可直接拉取现场 Android Operator 实时相机画面。`);
        return;
      }
      if (!window.LivekitClient?.Room) {
        showError('LiveKit Web SDK 尚未加载，请检查网络连接。');
        return;
      }
      const target = info.channels[0];
      const join = await api(target.join_path, { method: 'POST' });
      if (livekitRoom) {
        await livekitRoom.disconnect();
        livekitRoom = null;
      }
      const room = new window.LivekitClient.Room({ adaptiveStream: true, dynacast: true });
      livekitRoom = room;
      const syncTracks = () => {
        const next = [];
        room.remoteParticipants.forEach((p) => {
          p.videoTrackPublications.forEach((pub) => {
            if (pub.track) {
              next.push({
                id: `lk-${p.identity}-${pub.trackSid}`,
                name: `现场 Operator · ${p.name || p.identity}`,
                protocol: 'livekit_operator',
                track: pub.track,
              });
            }
          });
        });
        livekitStreams = next;
        render();
      };
      room.on(window.LivekitClient.RoomEvent.TrackSubscribed, syncTracks);
      room.on(window.LivekitClient.RoomEvent.TrackUnsubscribed, syncTracks);
      room.on(window.LivekitClient.RoomEvent.ParticipantDisconnected, syncTracks);
      await room.connect(join.url, join.token);
      syncTracks();
      showSuccess(`已接入现场 LiveKit 视频频道「${target.name}」，等待或接收 Android Operator 实时相机回传。`);
    } catch (err) {
      showError(`连接现场 Operator 视频失败：${err.message}`);
    }
  }

  function setLayout(nextLayout) {
    layout = nextLayout;
    grid.className = `video-wall-grid layout-${layout}`;
    layoutButtons.forEach((btn) => btn.classList.toggle('active', Number(btn.dataset.videoLayout) === layout));
    render();
  }

  function mountStream(stage, statusEl, dotEl, feed) {
    if (feed.protocol === 'livekit_operator' && feed.track) {
      const el = feed.track.attach();
      el.autoplay = true;
      el.muted = true;
      el.playsInline = true;
      stage.append(el);
      statusEl.textContent = 'Android Operator · LiveKit LIVE';
      activeResources.push(() => feed.track.detach(el));
      return;
    }

    if (feed.protocol === 'webrtc_iframe') {
      const iframe = document.createElement('iframe');
      iframe.src = feed.url;
      iframe.title = feed.name;
      iframe.allow = 'autoplay; fullscreen; camera; microphone';
      iframe.referrerPolicy = 'no-referrer';
      stage.append(iframe);
      statusEl.textContent = 'OTS / MediaMTX 播放器';
      return;
    }

    if (feed.protocol === 'mjpeg') {
      const img = document.createElement('img');
      img.alt = feed.name;
      img.src = feed.url;
      img.addEventListener('error', () => {
        dotEl.classList.add('error');
        statusEl.textContent = 'MJPEG 连接中断 · 点击重连';
      });
      stage.append(img);
      statusEl.textContent = 'MJPEG 实时流';
      return;
    }

    if (feed.protocol === 'local_camera') {
      const video = document.createElement('video');
      video.autoplay = true;
      video.muted = true;
      video.playsInline = true;
      stage.append(video);
      statusEl.textContent = '正在请求本机采集卡 / 摄像头…';
      if (!navigator.mediaDevices?.getUserMedia) {
        dotEl.classList.add('error');
        statusEl.textContent = '当前浏览器不支持摄像头采集';
        return;
      }
      navigator.mediaDevices.getUserMedia({ video: true, audio: false })
        .then((stream) => {
          video.srcObject = stream;
          statusEl.textContent = '本机实时采集 · LIVE';
          activeResources.push(() => stream.getTracks().forEach((t) => t.stop()));
        })
        .catch(() => {
          dotEl.classList.add('error');
          statusEl.textContent = '未授权摄像头或未检测到采集卡';
        });
      return;
    }

    const video = document.createElement('video');
    video.autoplay = true;
    video.muted = true;
    video.playsInline = true;
    video.controls = true;
    stage.append(video);

    if (feed.protocol === 'hls' && window.Hls?.isSupported?.()) {
      const hls = new window.Hls({ lowLatencyMode: true, backBufferLength: 15 });
      hls.loadSource(feed.url);
      hls.attachMedia(video);
      hls.on(window.Hls.Events.MANIFEST_PARSED, () => {
        video.play().catch(() => {});
        statusEl.textContent = 'HLS 实时流 · LIVE';
      });
      hls.on(window.Hls.Events.ERROR, (_, data) => {
        if (data?.fatal) {
          dotEl.classList.add('error');
          statusEl.textContent = 'HLS 信号中断 · 可点击重连';
        }
      });
      activeResources.push(() => hls.destroy());
      statusEl.textContent = '正在缓冲 HLS…';
    } else {
      video.src = feed.url;
      video.play().catch(() => {});
      video.addEventListener('error', () => {
        dotEl.classList.add('error');
        statusEl.textContent = '视频流加载失败';
      });
      statusEl.textContent = feed.protocol === 'hls' ? 'HLS 原生流' : '直连视频流';
    }
  }

  function render() {
    cleanupStreams();
    grid.replaceChildren();
    const allFeeds = [...livekitStreams, ...feeds];
    countBadge.textContent = `${allFeeds.length} 路信号`;
    const isDispatcher = context().role === 'dispatcher';
    const slots = Math.max(layout, allFeeds.length);

    for (let i = 0; i < slots; i += 1) {
      const feed = allFeeds[i];
      if (!feed) {
        const empty = document.createElement('div');
        empty.className = 'video-slot-empty';
        const code = document.createElement('span');
        code.className = 'video-slot-code';
        code.textContent = `CH-${String(i + 1).padStart(2, '0')} · STANDBY`;
        const hint = document.createElement('span');
        hint.textContent = '待接入实时影像（HLS / OTS WebRTC / MJPEG / 采集卡）';
        empty.append(code, hint);
        if (isDispatcher) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'tactical-btn';
          btn.textContent = '+ 接入通道';
          btn.addEventListener('click', () => openAddDialog());
          empty.append(btn);
        }
        grid.append(empty);
        continue;
      }

      const tile = document.createElement('article');
      tile.className = 'video-tile';

      const head = document.createElement('div');
      head.className = 'video-tile-head';

      const meta = document.createElement('div');
      meta.className = 'video-tile-meta';
      const dot = document.createElement('span');
      dot.className = 'video-live-dot';
      const name = document.createElement('span');
      name.className = 'video-tile-name';
      name.textContent = feed.name;
      const proto = document.createElement('span');
      proto.className = 'video-proto-tag';
      proto.textContent = PROTO_LABELS[feed.protocol] || feed.protocol;
      meta.append(dot, name, proto);

      const actions = document.createElement('div');
      actions.className = 'video-tile-actions';

      const reloadBtn = document.createElement('button');
      reloadBtn.type = 'button';
      reloadBtn.className = 'tactical-mini-btn';
      reloadBtn.textContent = '重连';
      reloadBtn.addEventListener('click', () => render());

      const fsBtn = document.createElement('button');
      fsBtn.type = 'button';
      fsBtn.className = 'tactical-mini-btn';
      fsBtn.textContent = '放大';
      fsBtn.addEventListener('click', () => {
        if (tile.requestFullscreen) tile.requestFullscreen().catch(() => {});
      });

      actions.append(reloadBtn, fsBtn);

      if (isDispatcher) {
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'tactical-mini-btn danger';
        delBtn.textContent = '移除';
        delBtn.addEventListener('click', async () => {
          try {
            await api(`/api/events/${encodeURIComponent(context().eventId)}/tak/videos/${encodeURIComponent(feed.id)}`, { method: 'DELETE' });
            showSuccess(`已移除影像通道「${feed.name}」`);
            await refresh();
          } catch (err) {
            showError(err.message);
          }
        });
        actions.append(delBtn);
      }

      head.append(meta, actions);

      const stage = document.createElement('div');
      stage.className = 'video-tile-stage';
      const statusEl = document.createElement('div');
      statusEl.className = 'video-tile-status';
      stage.append(statusEl);
      mountStream(stage, statusEl, dot, feed);

      tile.append(head, stage);
      grid.append(tile);
    }
  }

  function openAddDialog(defaultProto = 'webrtc_iframe') {
    if (context().role !== 'dispatcher') {
      showError('请切换为指挥员身份后接入即时影像');
      return;
    }
    protoSelect.value = defaultProto;
    updateUrlVisibility();
    nameInput.value = '';
    urlInput.value = defaultProto === 'webrtc_iframe' ? 'https://47.238.64.250:8889/cam1/' : '';
    latInput.value = '';
    lonInput.value = '';
    if (dialog && !dialog.open) dialog.showModal();
    nameInput.focus();
  }

  function updateUrlVisibility() {
    const isLocal = protoSelect.value === 'local_camera';
    urlWrap.hidden = isLocal;
    urlInput.required = !isLocal;
  }

  protoSelect?.addEventListener('change', updateUrlVisibility);
  addBtn?.addEventListener('click', () => openAddDialog('webrtc_iframe'));
  quickCamBtn?.addEventListener('click', () => openAddDialog('local_camera'));
  livekitBtn?.addEventListener('click', () => connectOperatorLiveKit());
  cancelBtn?.addEventListener('click', () => dialog?.close());
  refreshBtn?.addEventListener('click', () => refresh());

  layoutButtons.forEach((btn) => {
    btn.addEventListener('click', () => setLayout(Number(btn.dataset.videoLayout)));
  });

  form?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = nameInput.value.trim();
    const protocol = protoSelect.value;
    const url = protocol === 'local_camera' ? '' : urlInput.value.trim();
    const lat = latInput.value.trim() ? Number(latInput.value) : null;
    const lon = lonInput.value.trim() ? Number(lonInput.value) : null;
    try {
      await api(`/api/events/${encodeURIComponent(context().eventId)}/tak/videos`, {
        method: 'POST',
        body: JSON.stringify({ name, protocol, url, latitude: lat, longitude: lon }),
      });
      dialog.close();
      showSuccess(`已接入即时影像「${name}」`);
      await refresh();
    } catch (err) {
      showError(err.message);
    }
  });

  async function refresh() {
    const eventId = context().eventId;
    if (!eventId || !visible) return;
    try {
      const res = await api(`/api/events/${encodeURIComponent(eventId)}/tak/videos`);
      feeds = res?.items || [];
      render();
    } catch (err) {
      showError(err.message);
    }
  }

  function setVisible(nextVisible) {
    visible = Boolean(nextVisible);
    root.hidden = !visible;
    if (visible) refresh();
    else cleanupStreams();
  }

  return { refresh, setVisible };
}
