import type { components } from "$lib/providers/riven";

const MiB = 1024 ** 2;

export function formatBytes(bytes: number): string {
    if (!bytes) return "0 B";
    const sizes = ["B", "KiB", "MiB", "GiB", "TiB"];
    const i = Math.min(sizes.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
    return `${(bytes / 1024 ** i).toFixed(1)} ${sizes[i]}`;
}

export function formatBudget(bytes: number): string {
    if (bytes > 0 && bytes < MiB) return formatBytes(bytes);
    return `${Number((bytes / MiB).toFixed(2))} MiB`;
}

// The API's legacy *_mbps fields carry binary megabytes per second.
export function formatThroughput(mibPerSecond: number): string {
    return `${(mibPerSecond || 0).toFixed(2)} MiB/s`;
}

export function formatPrefetch(value?: components["schemas"]["PrefetchWindow"] | null): string {
    if (!value) return "";
    if (!value.configured_chunks) return "Prefetch disabled";
    const size = value.chunk_size_bytes / MiB;
    return `Base: ${value.configured_chunks} × ${size} MiB = ${value.configured_chunks * size} MiB · Adaptive target: ${value.window_chunks} chunks (${value.window_chunks * size} MiB)`;
}

const reasons: Record<string, string> = {
    tmpfs_cap: "Configured tmpfs ceiling",
    memory_headroom: "Container memory minus 1,536 MiB reserve",
    tmpfs_free: "50% of free tmpfs space",
    disk_total: "90% of disk capacity",
    disk_free: "Existing cache plus 90% of free disk space"
};

export function cacheLimitReason(limit: components["schemas"]["CacheTierLimit"]): string {
    if (limit.effective_bytes >= limit.configured_bytes) return "";
    return reasons[limit.limited_by ?? ""] ?? "Reduced by backend";
}
