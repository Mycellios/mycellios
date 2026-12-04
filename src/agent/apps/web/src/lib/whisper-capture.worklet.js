// This processor runs at 16 kHz. Each frame belongs to at most one paid clip.
const MAX_TURN = 29 * 16000;
const PRE_ROLL = 4000;
const SEGMENT_PAUSE = 7680;
const SESSION_PREFLIGHT_PAUSE = 1920;
const TURN_PAUSE = 30400;
const MIN_SEGMENT = 14400;
const MIN_VOICE = 2560;
const MAX_EARLY_SEGMENTS = 2;

class WhisperCapture extends AudioWorkletProcessor {
  buffer = new Float32Array(MAX_TURN);
  length = 0;
  segmentStart = 0;
  voiced = 0;
  quiet = 0;
  early = 0;
  preflighted = false;
  began = false;
  announced = false;
  finished = false;
  levelFrames = 0;

  emitClip() {
    // Keep a short tail for the recognizer and omit the rest of the dead air.
    const end = this.length - Math.max(0, this.quiet - 2560);
    const clip = this.buffer.slice(this.segmentStart, end);
    this.port.postMessage({ type: "clip", clip }, [clip.buffer]);
    this.segmentStart = this.length;
    this.voiced = 0;
    this.preflighted = false;
  }

  process(inputs) {
    if (this.finished) return false;
    const samples = inputs[0]?.[0];
    if (!samples?.length) return true;

    const rms = Math.sqrt(samples.reduce((sum, sample) => sum + sample * sample, 0) / samples.length);
    const speaking = rms > 0.035;
    this.levelFrames += samples.length;
    if (this.levelFrames >= 1280) {
      this.levelFrames = 0;
      this.port.postMessage({ type: "level", level: Math.min(1, rms * 8) });
    }

    if (!this.began && !speaking && this.length + samples.length > PRE_ROLL) {
      const keep = PRE_ROLL - samples.length;
      this.buffer.copyWithin(0, this.length - keep, this.length);
      this.length = keep;
    }
    const size = Math.min(samples.length, MAX_TURN - this.length);
    this.buffer.set(samples.subarray(0, size), this.length);
    this.length += size;
    if (speaking) {
      this.began = true;
      this.voiced += size;
      this.quiet = 0;
      if (this.voiced >= MIN_VOICE && !this.announced) {
        this.announced = true;
        this.port.postMessage({ type: "speech" });
      }
    } else if (this.began) {
      this.quiet += size;
    }

    const done = this.length >= MAX_TURN || this.quiet >= TURN_PAUSE;
    const hasWords = this.voiced >= MIN_VOICE || (done && this.voiced > 0 && this.early > 0);
    if (done) {
      if (hasWords) this.emitClip();
      this.finished = true;
      this.port.postMessage({ type: "end" });
      return false;
    }
    const canSplit = hasWords && this.early < MAX_EARLY_SEGMENTS &&
      this.length - this.segmentStart - this.quiet >= MIN_SEGMENT;
    if (canSplit && !this.preflighted && this.quiet >= SESSION_PREFLIGHT_PAUSE) {
      this.preflighted = true;
      this.port.postMessage({ type: "preflight" });
    }
    if (canSplit && this.quiet >= SEGMENT_PAUSE) {
      this.emitClip();
      this.early += 1;
    }
    return true;
  }
}

registerProcessor("mycellios-whisper-capture", WhisperCapture);
