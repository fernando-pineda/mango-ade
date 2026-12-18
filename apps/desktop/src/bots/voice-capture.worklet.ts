declare class AudioWorkletProcessor {
  readonly port: MessagePort
}

declare function registerProcessor(name: string, processor: new () => AudioWorkletProcessor): void

class CaptureProcessor extends AudioWorkletProcessor {
  process(inputs: Float32Array[][]): boolean {
    const channel = inputs[0]?.[0]
    if (channel !== undefined && channel.length > 0) this.port.postMessage(channel.slice())
    return true
  }
}

registerProcessor("mango-voice-capture", CaptureProcessor)
