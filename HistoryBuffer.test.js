import { describe, it, expect } from 'vitest';
import { HistoryBuffer } from './HistoryBuffer.js';

describe('HistoryBuffer', () => {
    // ─────────────────────────────────────────────────────────────────────────
    // Construction & invariants
    // ─────────────────────────────────────────────────────────────────────────
    describe('construction', () => {
        it('initializes correctly with stride 2', () => {
            const hb = new HistoryBuffer({ capacity: 10, stride: 2 });
            expect(hb.capacity).toBe(10);
            expect(hb.stride).toBe(2);
            expect(hb.frameSize).toBe(3); // time + 2 values
            expect(hb.buffer).toBeInstanceOf(Float32Array);
            expect(hb.buffer.length).toBe(30);
        });

        it('allocates the buffer zero-filled', () => {
            const hb = new HistoryBuffer({ capacity: 5, stride: 3 });
            for (let i = 0; i < hb.buffer.length; i++) expect(hb.buffer[i]).toBe(0);
        });

        it('accepts stride 0 (time-only buffer)', () => {
            const hb = new HistoryBuffer({ capacity: 5, stride: 0 });
            expect(hb.frameSize).toBe(1);
            expect(hb.buffer.length).toBe(5);
            // sample on stride=0 must not write or throw
            hb.record(100);
            const out = [];
            expect(() => hb.sample(100, out)).not.toThrow();
        });

        it('throws for capacity <= 0', () => {
            expect(() => new HistoryBuffer({ capacity: 0, stride: 1 })).toThrow();
            expect(() => new HistoryBuffer({ capacity: -1, stride: 1 })).toThrow();
        });

        it('throws for negative stride', () => {
            expect(() => new HistoryBuffer({ capacity: 5, stride: -1 })).toThrow();
        });
    });

    // ─────────────────────────────────────────────────────────────────────────
    // Empty / single-sample edge cases
    // ─────────────────────────────────────────────────────────────────────────
    describe('empty and single-sample buffers', () => {
        it('sample on empty buffer leaves out untouched', () => {
            const hb = new HistoryBuffer({ capacity: 4, stride: 2 });
            const out = [42, 99];
            hb.sample(100, out);
            expect(out).toEqual([42, 99]);
        });

        it('sample on single-sample buffer always returns that sample', () => {
            const hb = new HistoryBuffer({ capacity: 4, stride: 1 });
            hb.record(500, 7);

            const out = [0];
            hb.sample(0, out);     expect(out[0]).toBe(7); // far past
            hb.sample(500, out);   expect(out[0]).toBe(7); // exact
            hb.sample(99999, out); expect(out[0]).toBe(7); // far future
        });
    });

    // ─────────────────────────────────────────────────────────────────────────
    // Monotonic-time enforcement
    // ─────────────────────────────────────────────────────────────────────────
    describe('monotonic time enforcement', () => {
        it('clamps a single out-of-order timestamp to the previous max', () => {
            const hb = new HistoryBuffer({ capacity: 10, stride: 1 });
            hb.record(100, 50);
            hb.record(50, 60); // clamped to time=100

            const out = [0];
            hb.sample(100, out);
            expect(out[0]).toBe(60); // newest at time=100 wins
        });

        it('handles a long sequence of out-of-order writes', () => {
            const hb = new HistoryBuffer({ capacity: 10, stride: 1 });
            hb.record(100, 1);
            hb.record(50, 2);  // clamped to 100
            hb.record(30, 3);  // clamped to 100
            hb.record(200, 4); // legitimate forward jump

            const out = [0];
            // All three "stuck" frames sit at time=100; sampling at 100 returns
            // the newest of them (=3), not the one with time-key 100.
            hb.sample(100, out);
            expect(out[0]).toBe(3);

            // Sampling exactly at 200 returns the freshly-recorded value.
            hb.sample(200, out);
            expect(out[0]).toBe(4);

            // Sampling halfway between 100 and 200 lerps 3 → 4.
            hb.sample(150, out);
            expect(out[0]).toBeCloseTo(3.5, 5);
        });
    });

    // ─────────────────────────────────────────────────────────────────────────
    // Interpolation
    // ─────────────────────────────────────────────────────────────────────────
    describe('linear interpolation', () => {
        it('lerps exactly halfway between two snapshots', () => {
            const hb = new HistoryBuffer({ capacity: 10, stride: 1 });
            hb.record(100, 10);
            hb.record(200, 20);

            const out = new Float32Array(1);
            hb.sample(150, out);
            expect(out[0]).toBe(15);
        });

        it('returns the exact value at a snapshot boundary', () => {
            const hb = new HistoryBuffer({ capacity: 10, stride: 2 });
            hb.record(100, 10, 1);
            hb.record(200, 20, 2);
            hb.record(300, 30, 3);

            const out = [0, 0];
            hb.sample(200, out); // exact match on middle frame
            expect(out[0]).toBe(20);
            expect(out[1]).toBe(2);
        });

        it('interpolates per-component for stride=4', () => {
            const hb = new HistoryBuffer({ capacity: 5, stride: 4 });
            hb.record(0,  0, 0, 0, 0);
            hb.record(10, 10, 20, 30, 40);

            const out = new Float32Array(4);
            hb.sample(5, out);
            expect(out[0]).toBe(5);
            expect(out[1]).toBe(10);
            expect(out[2]).toBe(15);
            expect(out[3]).toBe(20);
        });

        it('handles a deep interpolation deep inside the buffer', () => {
            const hb = new HistoryBuffer({ capacity: 100, stride: 1 });
            for (let i = 0; i < 100; i++) hb.record(i * 10, i);

            const out = [0];
            hb.sample(525, out); // between sample 52 (520) and 53 (530)
            expect(out[0]).toBeCloseTo(52.5, 5);
        });
    });

    // ─────────────────────────────────────────────────────────────────────────
    // Clamping
    // ─────────────────────────────────────────────────────────────────────────
    describe('clamping', () => {
        it('clamps to the oldest sample when target is in the past', () => {
            const hb = new HistoryBuffer({ capacity: 10, stride: 2 });
            hb.record(100, 10, 10);
            hb.record(200, 20, 20);

            const out = [0, 0];
            hb.sample(50, out);
            expect(out[0]).toBe(10);
            expect(out[1]).toBe(10);
        });

        it('clamps to the newest sample when target is in the future', () => {
            const hb = new HistoryBuffer({ capacity: 10, stride: 2 });
            hb.record(100, 10, 10);
            hb.record(200, 20, 20);

            const out = [0, 0];
            hb.sample(300, out);
            expect(out[0]).toBe(20);
            expect(out[1]).toBe(20);
        });
    });

    // ─────────────────────────────────────────────────────────────────────────
    // Ring buffer behaviour (wrap-around)
    // ─────────────────────────────────────────────────────────────────────────
    describe('ring buffer behaviour', () => {
        it('overwrites the oldest frame once full', () => {
            const hb = new HistoryBuffer({ capacity: 3, stride: 1 });
            hb.record(100, 10);
            hb.record(200, 20);
            hb.record(300, 30);
            hb.record(400, 40); // overwrites (100, 10)

            const out = [0];
            hb.sample(250, out);
            expect(out[0]).toBe(25); // lerp between (200,20) and (300,30)

            hb.sample(100, out);
            expect(out[0]).toBe(20); // clamped to oldest remaining (200, 20)
        });

        it('survives many wraps without losing the newest sample', () => {
            const hb = new HistoryBuffer({ capacity: 8, stride: 1 });

            // Push 10× capacity of frames
            for (let i = 0; i < 80; i++) hb.record(i * 10, i);

            const out = [0];
            hb.sample(790, out); // exactly at newest
            expect(out[0]).toBe(79);

            hb.sample(99999, out); // future-clamp
            expect(out[0]).toBe(79);

            // Oldest retained frame is index 72 at time 720
            hb.sample(0, out);
            expect(out[0]).toBe(72);
        });

        it('interpolates correctly across the wrap point', () => {
            const hb = new HistoryBuffer({ capacity: 4, stride: 1 });
            // Wrap so the physically-oldest slot is somewhere in the middle.
            hb.record(100, 10);
            hb.record(200, 20);
            hb.record(300, 30);
            hb.record(400, 40); // head=0, count=4
            hb.record(500, 50); // overwrites (100, 10), head=1
            hb.record(600, 60); // overwrites (200, 20), head=2

            // Buffer should now logically hold: 300,400,500,600
            const out = [0];
            hb.sample(350, out);
            expect(out[0]).toBe(35); // lerp 300 → 400

            hb.sample(550, out);
            expect(out[0]).toBe(55); // lerp 500 → 600

            hb.sample(0, out);
            expect(out[0]).toBe(30); // past-clamp to oldest (300, 30)
        });
    });

    // ─────────────────────────────────────────────────────────────────────────
    // Allocation / GC behaviour (smoke test, not a perf benchmark)
    // ─────────────────────────────────────────────────────────────────────────
    describe('allocation discipline', () => {
        it('record/sample do not grow the backing buffer', () => {
            const hb = new HistoryBuffer({ capacity: 16, stride: 2 });
            const sizeBefore = hb.buffer.byteLength;

            const out = new Float32Array(2);
            for (let i = 0; i < 10000; i++) {
                hb.record(i, i, i * 2);
                hb.sample(i - 0.5, out);
            }

            expect(hb.buffer.byteLength).toBe(sizeBefore);
            // Final state sanity
            hb.sample(9999, out);
            expect(out[0]).toBe(9999);
            expect(out[1]).toBe(9998 * 2 + (9999 * 2 - 9998 * 2)); // = 19998
        });
    });

    // ─────────────────────────────────────────────────────────────────────────
    // Out-buffer flexibility
    // ─────────────────────────────────────────────────────────────────────────
    describe('out-buffer flexibility', () => {
        it('writes into a plain number[]', () => {
            const hb = new HistoryBuffer({ capacity: 4, stride: 2 });
            hb.record(0, 1, 2);
            hb.record(10, 11, 12);

            const out = [0, 0];
            hb.sample(5, out);
            expect(out[0]).toBe(6);
            expect(out[1]).toBe(7);
        });

        it('writes into a Float32Array', () => {
            const hb = new HistoryBuffer({ capacity: 4, stride: 2 });
            hb.record(0, 1, 2);
            hb.record(10, 11, 12);

            const out = new Float32Array(2);
            hb.sample(5, out);
            expect(out[0]).toBe(6);
            expect(out[1]).toBe(7);
        });

        it('only writes the first `stride` slots of out', () => {
            const hb = new HistoryBuffer({ capacity: 4, stride: 1 });
            hb.record(0, 5);
            hb.record(10, 15);

            const out = [42, 99, 7];
            hb.sample(5, out);
            expect(out[0]).toBe(10);   // interpolated
            expect(out[1]).toBe(99);   // untouched
            expect(out[2]).toBe(7);    // untouched
        });
    });
});
