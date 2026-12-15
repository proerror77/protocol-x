// The server sends revision hints only. A cursor belongs to one visible workspace
// and becomes usable for resume only after that snapshot was actually applied.
export async function watchWorkspace({
  url, headers, signal, refresh, onUnauthorized, request = fetch, idleMs = 35000, retryMs = 4000,
}) {
  let revision;
  let poll = false;
  async function apply(change) {
    const next = change?.revision;
    if (typeof next !== 'string' || !next || next.length > 100) throw new Error('工作区版本无效');
    if (signal.aborted || next === revision) return;
    if (!await refresh()) throw new Error('工作区尚未同步');
    revision = next;
  }

  while (!signal.aborted) {
    const connection = new AbortController();
    const active = AbortSignal.any([signal, connection.signal]);
    let timeout;
    const reset = () => {
      clearTimeout(timeout);
      timeout = setTimeout(() => connection.abort(), idleMs);
    };
    try {
      reset();
      const query = revision ? '?after=' + encodeURIComponent(revision) : '';
      const response = await request(url + query, {
        headers: { ...headers, Accept: poll ? 'application/json' : 'text/event-stream' },
        cache: 'no-store', signal: active,
      });
      if (!response.ok) throw Object.assign(new Error('工作区订阅不可用'), { status: response.status });
      const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
      if (type === 'application/json') {
        // An older server ignores Accept and returns the original long poll response.
        await apply(await response.json());
        poll = false;
        continue;
      }
      if (type !== 'text/event-stream') throw new Error('工作区订阅格式无效');
      await consume(response.body, active, reset, apply);
    } catch (error) {
      if (signal.aborted) return;
      if (error.status === 401 || error.status === 403) {
        onUnauthorized();
        return;
      }
      // A proxy may buffer SSE. Catch up over JSON before trying the stream again.
      poll = true;
      await refresh();
    } finally {
      clearTimeout(timeout);
      connection.abort();
    }
    if (!signal.aborted) await new Promise(resolve => setTimeout(resolve, retryMs));
  }
}

async function consume(body, signal, reset, apply) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  let receivedFrame = false;
  try {
    while (!signal.aborted) {
      const { done, value } = await reader.read();
      if (done) {
        if (!receivedFrame) throw new Error('工作区订阅在首帧前中断');
        return; // Never acknowledge a partial frame.
      }
      pending += decoder.decode(value, { stream: true });
      const frames = pending.split(/\r?\n\r?\n/);
      pending = frames.pop();
      if (pending.length > 4096) throw new Error('工作区消息过长');
      for (const frame of frames) {
        if (signal.aborted) return;
        const data = frame.split(/\r?\n/).filter(line => line.startsWith('data:'));
        if (data.length) await apply(JSON.parse(data.map(line => line.slice(5)).join('\n')));
        if (frame) receivedFrame = true;
        reset();
      }
    }
  } finally {
    await reader.cancel();
  }
}
