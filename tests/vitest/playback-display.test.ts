import { describe, expect, it } from "vitest";
import {
    cacheLimitReason,
    formatBudget,
    formatBytes,
    formatPrefetch,
    formatThroughput
} from "../../src/lib/components/telemetry/playback-display";
import { getStreamReadAhead } from "../../src/lib/components/settings/settings-safety";

describe("playback telemetry display", () => {
    const mib = 1024 ** 2;
    const window = { chunk_size_bytes: 8 * mib, configured_chunks: 12, window_chunks: 18 };

    it("labels the original binary rates without rescaling", () => {
        expect(formatThroughput(11.92)).toBe("11.92 MiB/s");
        expect(formatThroughput(0)).toBe("0.00 MiB/s");
        expect(formatBytes(1024 * mib)).toBe("1.0 GiB");
        expect(formatBudget(6048 * mib)).toBe("6048 MiB");
        expect(formatBudget(0)).toBe("0 MiB");
    });

    it("distinguishes the settings fallback from the adaptive target", () => {
        const base = getStreamReadAhead({ stream: { chunk_size_mb: 8, prefetch_chunks: 12 } });
        expect(base?.totalMb).toBe(96);
        expect(formatPrefetch(window)).toContain("12 × 8 MiB = 96 MiB");
        expect(formatPrefetch(window)).toContain("18 chunks (144 MiB)");
    });

    it("distinguishes absent telemetry from disabled prefetch", () => {
        expect(formatPrefetch()).toBe("");
        expect(formatPrefetch(null)).toBe("");
        expect(formatPrefetch({ ...window, configured_chunks: 0 })).toBe("Prefetch disabled");
    });

    it("only flags reduced budgets and tolerates new reason codes", () => {
        const hot = {
            tier: "hot" as const,
            is_tmpfs: true,
            configured_bytes: mib,
            effective_bytes: 0
        };
        expect(cacheLimitReason({ ...hot, limited_by: "tmpfs_free" })).toContain("50%");
        expect(cacheLimitReason({ ...hot, limited_by: "other" })).toBe("Reduced by backend");
        expect(cacheLimitReason({ ...hot, effective_bytes: mib })).toBe("");
    });
});
