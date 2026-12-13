async ({wasm, trials}) => {
  const {decode} = await import('/static/elevation.js');
  const img = await createImageBitmap(await (await fetch('/terrain/hk/15/26771/14290.png')).blob());
  const canvas = new OffscreenCanvas(256,256);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img,0,0);
  const input = decode(ctx.getImageData(0,0,256,256).data);
  const reference = new Float32Array(input.length);
  const bytes = input.byteLength;
  const results = {};
  async function measure(label, fn) {
    const times = [];
    for (let i = -5; i < trials; ++i) {
      const start = performance.now();
      const result = await fn();
      if (i >= 0) times.push(performance.now()-start);
      if (i === 0 && !reference.every((v,k) => v === result[k])) throw Error(label + ' mismatch');
    }
    times.sort((a,b) => a-b);
    results[label] = [times[Math.floor(trials*.5)], times[Math.floor(trials*.95)]].map(t => +t.toFixed(3));
  }
  await measure('js', () => {
    for (let y=1; y<255; ++y) for (let x=1; x<255; ++x) {
      const i=y*256+x, dx=input[i+1]-input[i-1], dy=input[i+256]-input[i-256];
      reference[i]=dx*dx+dy*dy;
    }
    return reference;
  });
  const {instance} = await WebAssembly.instantiate(Uint8Array.from(atob(wasm), x => x.charCodeAt(0)));
  const offset = 131072;
  const source = new Float32Array(instance.exports.memory.buffer,offset,input.length);
  const dest = new Float32Array(instance.exports.memory.buffer,offset+bytes,input.length);
  const output = new Float32Array(input.length);
  await measure('wasm', () => {
    source.set(input);
    instance.exports.gradient(offset, offset+bytes);
    output.set(dest);
    return output;
  });
  const adapter = await navigator.gpu?.requestAdapter();
  if (!adapter) return results;
  const device = await adapter.requestDevice();
  try {
    const module = device.createShaderModule({code:`
      @group(0) @binding(0) var<storage,read> h: array<f32>;
      @group(0) @binding(1) var<storage,read_write> outGrid: array<f32>;
      @compute @workgroup_size(8,8)
      fn main(@builtin(global_invocation_id) p: vec3u) {
        if(p.x==0u || p.x==255u || p.y==0u || p.y==255u){return;}
        let i=p.y*256u+p.x;
        let dx=h[i+1u]-h[i-1u];
        let dy=h[i+256u]-h[i-256u];
        outGrid[i]=dx*dx+dy*dy;
      }`});
    const pipeline = await device.createComputePipelineAsync({layout:'auto',compute:{module,entryPoint:'main'}});
    const buffer = usage => device.createBuffer({size:bytes,usage});
    const U=GPUBufferUsage;
    const src=buffer(U.STORAGE|U.COPY_DST), dst=buffer(U.STORAGE|U.COPY_SRC), read=buffer(U.MAP_READ|U.COPY_DST);
    const group=device.createBindGroup({layout:pipeline.getBindGroupLayout(0),
      entries:[src,dst].map((buffer,binding)=>({binding,resource:{buffer}}))});
    await measure('webgpu', async () => {
      device.queue.writeBuffer(src,0,input);
      const commands=device.createCommandEncoder();
      const pass=commands.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(0,group);
      pass.dispatchWorkgroups(32,32);
      pass.end();
      commands.copyBufferToBuffer(dst,0,read,0,bytes);
      device.queue.submit([commands.finish()]);
      await read.mapAsync(GPUMapMode.READ);
      output.set(new Float32Array(read.getMappedRange()));
      read.unmap();
      return output;
    });
    results.adapter = adapter.info.architecture;
  } finally { device.destroy(); }
  return results;
}
