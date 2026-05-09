/**
 * Configuration for {@link HistoryBuffer}.
 */
export interface HistoryBufferConfig {
    /**
     * Maximum number of snapshots retained. Once full, the oldest snapshot is
     * overwritten by the next `record()` call.
     */
    capacity: number;

    /**
     * Number of values stored per snapshot (e.g. `2` for a `(x, y)` position,
     * `3` for `(x, y, z)`, `4` for a quaternion).
     *
     * `record()` accepts up to **4** discrete value arguments to guarantee a
     * zero-allocation hot path. Higher strides are accepted at construction,
     * but only the first 4 values are written by `record()` — for stride > 4
     * you must write directly into {@link HistoryBuffer.buffer}.
     */
    stride: number;
}

/**
 * Zero-GC ring buffer of timestamped snapshots, with linear interpolation
 * between the two snapshots that bracket a given target time.
 *
 * Storage is a single `Float32Array` of length `capacity * (stride + 1)`.
 * Each frame is laid out contiguously as `[time, v0, v1, ..., v_(stride-1)]`.
 *
 * Use cases: render/simulation rate decoupling, snapshot interpolation for
 * netcode, rollback/replay, high-frequency input history, and any other
 * "where was this thing at time T?" query in a real-time loop.
 *
 * **Time precision note:** timestamps are stored as `Float32`. For the typical
 * relative-time use case (deltas of seconds or minutes) this is precise enough.
 * For absolute timestamps from `performance.now()` running for many hours,
 * either pass relative time or expect millisecond-level precision degradation.
 */
export class HistoryBuffer {
    /** @see HistoryBufferConfig.capacity */
    public readonly capacity: number;

    /** @see HistoryBufferConfig.stride */
    public readonly stride: number;

    /** Total floats per frame (`stride + 1`, accounting for the timestamp slot). */
    public readonly frameSize: number;

    /**
     * Backing storage. Exposed for advanced direct-access patterns (compute
     * kernels, batched lerpers, ECS systems). Treat as read-only by convention —
     * mutating it directly will desync the buffer's internal cursors.
     */
    public readonly buffer: Float32Array;

    /**
     * @param config Configuration controlling capacity and per-snapshot stride.
     * @throws {Error} if `capacity <= 0` or `stride < 0`.
     */
    constructor(config: HistoryBufferConfig);

    /**
     * Record a snapshot at the given time.
     *
     * Uses discrete numeric arguments (rather than an object/array) to guarantee
     * **zero heap allocations** on the hot path. Up to 4 values are supported;
     * extra values for higher strides must be written to {@link buffer} directly.
     *
     * **Monotonic time enforcement:** if `time` is less than the last recorded
     * time, it is silently clamped up to the previous `lastTime`. This prevents
     * out-of-order writes (network jitter, clock corrections) from breaking
     * subsequent interpolation.
     *
     * @param time Timestamp for this snapshot.
     * @param v0   First value (used when stride >= 1).
     * @param v1   Second value (used when stride >= 2).
     * @param v2   Third value (used when stride >= 3).
     * @param v3   Fourth value (used when stride >= 4).
     */
    record(time: number, v0?: number, v1?: number, v2?: number, v3?: number): void;

    /**
     * Sample the buffer at `targetTime`, writing the result into `out`.
     *
     * - If the buffer is empty, `out` is left untouched.
     * - If `targetTime` is at or beyond the newest snapshot, the newest frame
     *   is written verbatim (future-clamp).
     * - If `targetTime` is at or before the oldest retained snapshot, the
     *   oldest frame is written verbatim (past-clamp).
     * - Otherwise, the two snapshots that bracket `targetTime` are found and
     *   `out` receives their component-wise linear interpolation.
     *
     * **Zero allocations.** The caller owns `out`; this method only reads from
     * `buffer` and writes scalars into `out`.
     *
     * @param targetTime The time to sample at.
     * @param out Destination buffer; must have length >= `stride`. Only indices
     *            `[0 .. stride - 1]` are written.
     */
    sample(targetTime: number, out: Float32Array | number[]): void;
}
