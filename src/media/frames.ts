// Exact video frames, decoded by ffmpeg.
//
// A FrameReader keeps one ffmpeg running that decodes a file in order, as raw RGBA at a chosen size.
// Asking for the next frames (as export does) just reads on; asking for an earlier frame, or one far
// ahead, starts ffmpeg again right at it. Frame n is the frame shown at n / fps.
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { startFfmpeg } from "./ffmpeg.ts";

/** Further ahead than this, starting again at the frame beats decoding everything in between. */
const MAX_SKIP = 90;

export class FrameReader {
  readonly frameBytes: number;
  private proc: ChildProcessWithoutNullStreams | undefined;
  private next = 0; // the frame the running decoder will produce next
  private chunks: Buffer[] = [];
  private buffered = 0;
  private ended = false;
  private wake: (() => void) | undefined;
  private last: { n: number; data: Buffer } | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly file: string;
  private readonly fps: number;
  private readonly frames: number;
  readonly width: number;
  readonly height: number;

  /** `frames` is how many frames the file has; requests past the end get the last frame. */
  constructor(file: string, fps: number, frames: number, width: number, height: number) {
    this.file = file;
    this.fps = fps;
    this.frames = Math.max(1, frames);
    this.width = width;
    this.height = height;
    this.frameBytes = width * height * 4;
  }

  /** Frame n as RGBA. Requests run one at a time, in the order they're made. */
  read(n: number): Promise<Buffer> {
    const job = this.queue.then(() => this.readNow(Math.min(Math.max(0, Math.floor(n)), this.frames - 1)));
    this.queue = job.catch(() => {});
    return job;
  }

  private async readNow(n: number): Promise<Buffer> {
    if (this.last?.n === n) return this.last.data;
    if (!this.proc || n < this.next || n - this.next > MAX_SKIP) this.start(n);
    let data: Buffer | undefined;
    while (this.next <= n) {
      const frame = await this.take();
      if (!frame) break; // the file ended early: keep showing the last frame we got
      data = frame;
      this.last = { n: this.next, data: frame };
      this.next++;
    }
    if (!data) {
      if (this.last) return this.last.data;
      throw new Error(`couldn't decode frame ${n} of ${this.file}`);
    }
    return data;
  }

  private start(n: number): void {
    this.close();
    // seek on the input, half a frame early: ffmpeg then drops frames until the one shown at n / fps
    const at = Math.max(0, (n - 0.5) / this.fps);
    const { proc, done } = startFfmpeg([
      ...(at > 0 ? ["-ss", at.toFixed(6)] : []),
      "-i", this.file,
      "-map", "0:v:0", "-an", "-sn",
      // keep every source frame as it is (no frame-rate conversion), just resized to what's drawn
      "-fps_mode", "passthrough",
      "-vf", `scale=${this.width}:${this.height}:flags=bicubic,format=rgba`,
      "-f", "rawvideo", "-pix_fmt", "rgba", "-",
    ]);
    done.catch(() => {}); // a decoder we stop on purpose exits with a signal
    proc.stdin.end();
    this.proc = proc;
    this.next = n;
    this.chunks = [];
    this.buffered = 0;
    this.ended = false;
    // a replaced decoder may still deliver data or end after it's killed: ignore it
    proc.stdout.on("data", (d: Buffer) => {
      if (this.proc !== proc) return;
      this.chunks.push(d);
      this.buffered += d.length;
      // don't let a decoder run far ahead of what's asked for
      if (this.buffered > this.frameBytes * 4) proc.stdout.pause();
      this.wake?.();
    });
    proc.stdout.on("end", () => {
      if (this.proc !== proc) return;
      this.ended = true;
      this.wake?.();
    });
  }

  /** The next whole frame from the decoder, or undefined at the end. */
  private async take(): Promise<Buffer | undefined> {
    const proc = this.proc!;
    while (this.buffered < this.frameBytes && !this.ended) {
      proc.stdout.resume();
      await new Promise<void>((resolve) => (this.wake = resolve));
      this.wake = undefined;
    }
    if (this.buffered < this.frameBytes) return undefined;
    const all = this.chunks.length === 1 ? this.chunks[0]! : Buffer.concat(this.chunks);
    const frame = all.subarray(0, this.frameBytes);
    const rest = all.subarray(this.frameBytes);
    this.chunks = rest.length ? [rest] : [];
    this.buffered = rest.length;
    if (this.buffered <= this.frameBytes * 4) proc.stdout.resume();
    return Buffer.from(frame); // a copy, so the big buffer underneath can be freed
  }

  close(): void {
    this.proc?.kill("SIGKILL");
    this.proc = undefined;
    this.last = undefined;
  }
}
