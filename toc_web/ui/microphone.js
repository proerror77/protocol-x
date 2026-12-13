class Microphone extends AudioWorkletProcessor {
  constructor() {
    super();
    this.frame=new Int16Array(2048);
    this.offset=0;
  }
  process(inputs) {
    for(const value of inputs[0][0]||[]) {
      this.frame[this.offset++]=32767*Math.max(-1,Math.min(1,value));
      if(this.offset===this.frame.length) {
        this.port.postMessage(this.frame);
        this.offset=0;
      }
    }
    return true;
  }
}
registerProcessor('microphone',Microphone);
