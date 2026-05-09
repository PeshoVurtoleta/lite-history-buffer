/**
 * Zero-GC ring buffer of timestamped snapshots, with linear interpolation between
 * the two snapshots that bracket a given target time.
 *
 * Storage layout: a single `Float32Array` of length `capacity * (stride + 1)`.
 * Each frame is `[time, v0, v1, ..., v_(stride-1)]` packed contiguously. Once
 * the buffer is full, new frames overwrite the oldest in place — no shifting,
 * no allocations, no GC pressure on the hot path.
 *
 * Typical use: render-tick / simulation-tick decoupling, snapshot interpolation
 * for netcode, rollback/replay, and high-frequency input history.
 *
 * @example
 * // Track a 2D entity position over the last 60 ticks
 * const hb = new HistoryBuffer({ capacity: 60, stride: 2 });
 * hb.record(performance.now(), entity.x, entity.y);
 *
 * const out = new Float32Array(2);
 * hb.sample(performance.now() - 50, out); // where was it 50ms ago?
 */
export class HistoryBuffer {
    /**
     * @param {{ capacity: number, stride: number }} config
     *   `capacity` — maximum number of snapshots retained (must be > 0).
     *   `stride`   — number of values stored per snapshot (must be >= 0).
     *                `record()` accepts up to 4 values as discrete arguments;
     *                strides above 4 are accepted but only the first 4 values
     *                are written by `record()` — the rest of each frame
     *                remains zero unless you write to `buffer` directly.
     * @throws {Error} if `capacity <= 0` or `stride < 0`.
     */
    constructor(config) {
        if (config.capacity <= 0 || config.stride < 0) {
            throw new Error('HistoryBuffer: capacity must be > 0 and stride >= 0');
        }

        this.capacity = config.capacity;
        this.stride = config.stride;
        /** Total floats per frame: time + stride values. */
        this.frameSize = this.stride + 1;
        /** Backing storage. Exposed for advanced direct access (read-only by convention). */
        this.buffer = new Float32Array(this.capacity * this.frameSize);

        /** Write cursor — index of the slot the *next* `record()` will write to. */
        this.head = 0;
        /** Number of populated frames; saturates at `capacity`. */
        this.count = 0;
        /** Highest timestamp ever recorded; used to clamp out-of-order writes. */
        this.lastTime = -Infinity;
    }

    /**
     * Record a snapshot at the given time.
     *
     * Discrete numeric arguments (rather than an array or object) guarantee zero
     * heap allocations on the hot path. Up to 4 values are supported; for higher
     * strides, write to `buffer` directly using the `head` cursor.
     *
     * **Monotonic time enforcement:** if `time` is less than the last recorded
     * time, it is silently clamped up to `lastTime`. This prevents interpolation
     * from breaking on out-of-order writes (e.g. after a clock correction or a
     * delayed network packet).
     *
     * @param {number} time  Timestamp for this snapshot.
     * @param {number} [v0]  First value (used when stride >= 1).
     * @param {number} [v1]  Second value (used when stride >= 2).
     * @param {number} [v2]  Third value (used when stride >= 3).
     * @param {number} [v3]  Fourth value (used when stride >= 4).
     */
    record(time, v0 = 0, v1 = 0, v2 = 0, v3 = 0) {
        // Enforce monotonic timestamps to prevent interpolation breakage
        time = Math.max(time, this.lastTime);
        this.lastTime = time;

        const offset = this.head * this.frameSize;
        const buf = this.buffer; // Cache for V8

        buf[offset] = time;
        if (this.stride > 0) buf[offset + 1] = v0;
        if (this.stride > 1) buf[offset + 2] = v1;
        if (this.stride > 2) buf[offset + 3] = v2;
        if (this.stride > 3) buf[offset + 4] = v3;

        this.head = (this.head + 1) % this.capacity;
        if (this.count < this.capacity) {
            this.count++;
        }
    }

    /**
     * Sample the buffer at `targetTime`, writing the interpolated values into `out`.
     *
     * Behaviour:
     *  - If the buffer is empty, `out` is left untouched.
     *  - If `targetTime >= newest recorded time`, the newest frame is written
     *    verbatim (future-clamp).
     *  - If `targetTime <= oldest retained time`, the oldest frame is written
     *    verbatim (past-clamp).
     *  - Otherwise, the two snapshots that bracket `targetTime` are found by a
     *    backwards walk from newest, and `out` receives their linear interpolation
     *    component-wise: `out[s] = a + t * (b - a)`.
     *
     * The walk is O(k) where k is the distance from newest to the matching pair —
     * effectively O(1) for the common "render is just behind simulation" case.
     *
     * **Zero allocations.** The caller owns `out`; this method only reads from
     * `buffer` and writes scalars into `out`.
     *
     * @param {number} targetTime  The time to sample at.
     * @param {Float32Array | number[]} out
     *   Destination buffer. Must have length >= `stride`. Only indices
     *   `[0 .. stride - 1]` are written.
     */
    sample(targetTime, out) {
        if (this.count === 0) return;

        const buf = this.buffer; // Cache for V8
        let newestIdx = (this.head - 1 + this.capacity) % this.capacity;
        let newestOffset = newestIdx * this.frameSize;
        let newestTime = buf[newestOffset];

        if (targetTime >= newestTime) {
            this._write(newestOffset, out, buf);
            return;
        }

        let candidateOldestIdx = newestIdx; // Semantically accurate
        let found = false;

        // Time-traveling scan
        for (let i = 1; i < this.count; i++) {
            const prevIdx = (newestIdx - 1 + this.capacity) % this.capacity;
            const prevOffset = prevIdx * this.frameSize;
            const prevTime = buf[prevOffset];

            if (prevTime <= targetTime) {
                const timeSpan = newestTime - prevTime;
                const t = timeSpan > 0 ? (targetTime - prevTime) / timeSpan : 0;

                for (let s = 0; s < this.stride; s++) {
                    const valA = buf[prevOffset + 1 + s];
                    const valB = buf[newestOffset + 1 + s];
                    out[s] = valA + t * (valB - valA);
                }
                found = true;
                break;
            }

            newestIdx = prevIdx;
            newestOffset = prevOffset;
            newestTime = prevTime;
            candidateOldestIdx = prevIdx;
        }

        if (!found) {
            const oldestOffset = candidateOldestIdx * this.frameSize;
            this._write(oldestOffset, out, buf);
        }
    }

    /**
     * Copy the values of the frame at `offset` into `out`. Internal helper used
     * for the past-clamp and future-clamp branches of `sample()`.
     * @private
     */
    _write(offset, out, buf) {
        for (let i = 0; i < this.stride; i++) {
            out[i] = buf[offset + 1 + i];
        }
    }
}
