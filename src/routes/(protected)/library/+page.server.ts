import type { PageServerLoad } from "./$types";
import { redirect, error } from "@sveltejs/kit";
import { itemsSearchSchema } from "$lib/schemas/items";
import { zod4 } from "sveltekit-superforms/adapters";
import providers from "$lib/providers";
import { superValidate } from "sveltekit-superforms";
import * as dateUtils from "$lib/utils/date";
import { createScopedLogger } from "$lib/logger";
import { getActorHeadersForUser } from "$lib/server/permissions";

const logger = createScopedLogger("library-page-server");

const VALID_ITEM_TYPES = ["movie", "show", "season", "episode"] as const;
type ValidItemType = (typeof VALID_ITEM_TYPES)[number];
type ItemType = ValidItemType | "unknown";

interface RivenLibraryItem {
    id: number;
    type: string;
    title: string;
    state?: string | null;
    tmdb_id?: string | null;
    tvdb_id?: string | null;
    imdb_id?: string | null;
    parent_ids?: {
        tmdb_id?: string | null;
        tvdb_id?: string | null;
        imdb_id?: string | null;
    } | null;
    poster_path?: string | null;
    aired_at?: string | null;
    media_metadata?: Record<string, unknown> | null;
    filesystem_entry?: Record<string, unknown> | null;
}

function getStateBadge(state: string | null | undefined): {
    text: string;
    variant: "success" | "error" | "default";
} | null {
    const normalized = state?.trim();
    if (!normalized) return null;

    const labelMap: Record<string, string> = {
        PartiallyCompleted: "Partial"
    };

    const successStates = new Set(["Completed", "Symlinked", "Downloaded"]);
    const errorStates = new Set(["Failed"]);

    if (successStates.has(normalized)) {
        return { text: labelMap[normalized] ?? normalized, variant: "success" };
    }

    if (errorStates.has(normalized)) {
        return { text: labelMap[normalized] ?? normalized, variant: "error" };
    }

    return { text: labelMap[normalized] ?? normalized, variant: "default" };
}

function getItemType(type: string): ItemType {
    return VALID_ITEM_TYPES.includes(type as ValidItemType) ? (type as ValidItemType) : "unknown";
}

function extractYear(airedAt: string | null | undefined): number | string {
    if (!airedAt) return "N/A";
    const year = dateUtils.getYearFromISO(airedAt);
    return year ?? "N/A";
}

function transformItems(items: RivenLibraryItem[]) {
    return items
        .map((item) => {
            // Determine ID and indexer for navigation
            let id: string | number | null = null;
            let indexer: "tmdb" | "tvdb" | "riven" = "tmdb";

            if (item.type === "movie") {
                if (item.tmdb_id) {
                    id = item.tmdb_id;
                    indexer = "tmdb";
                } else if (item.tvdb_id) {
                    id = item.tvdb_id;
                    indexer = "tvdb";
                } else if (item.id != null) {
                    id = String(item.id);
                    indexer = "riven";
                }
            } else if (item.type === "show") {
                if (item.tvdb_id) {
                    id = item.tvdb_id;
                    indexer = "tvdb";
                } else if (item.tmdb_id) {
                    id = item.tmdb_id;
                    indexer = "tmdb";
                } else if (item.id != null) {
                    id = String(item.id);
                    indexer = "riven";
                }
            } else if (item.type === "season" || item.type === "episode") {
                if (item.parent_ids?.tvdb_id) {
                    id = item.parent_ids.tvdb_id;
                    indexer = "tvdb";
                } else if (item.parent_ids?.tmdb_id) {
                    id = item.parent_ids.tmdb_id;
                    indexer = "tmdb";
                } else if (item.tvdb_id) {
                    id = item.tvdb_id;
                    indexer = "tvdb";
                } else if (item.tmdb_id) {
                    id = item.tmdb_id;
                    indexer = "tmdb";
                } else if (item.id != null) {
                    id = String(item.id);
                    indexer = "riven";
                }
            }

            // Skip items without valid navigation IDs
            if (!id || id === "") {
                logger.warn(
                    `Skipping item "${item.title}" (riven_id: ${item.id}, type: ${item.type}): missing required ID field`
                );
                return null;
            }

            return {
                id,
                title: item.title,
                poster_path: item.poster_path,
                media_type: item.type,
                year: extractYear(item.aired_at),
                indexer,
                type: getItemType(item.type),
                riven_id: item.id,
                parent_ids: item.parent_ids ?? null,
                state: item.state ?? null,
                badge: getStateBadge(item.state),
                media_metadata: item.media_metadata ?? null,
                filesystem_entry: item.filesystem_entry ?? null
            };
        })
        .filter((item): item is NonNullable<typeof item> => item !== null);
}

export const load: PageServerLoad = async (event) => {
    if (!event.locals.user || !event.locals.session) {
        return redirect(302, "/auth/login");
    }

    const itemsSearchForm = await superValidate(event.url.searchParams, zod4(itemsSearchSchema));
    const actorHeaders = getActorHeadersForUser(event.locals.user);

    const itemsResponse = await providers.riven.GET("/api/v1/items", {
        params: {
            query: itemsSearchForm.data
        },
        baseUrl: event.locals.backendUrl,
        headers: {
            "x-api-key": event.locals.apiKey,
            ...actorHeaders
        },
        fetch: event.fetch
    });

    if (itemsResponse.error) {
        error(500, "Failed to fetch items");
    }

    return {
        items: itemsResponse.data
            ? transformItems(itemsResponse.data.items as unknown as RivenLibraryItem[])
            : [],
        page: itemsResponse.data ? itemsResponse.data.page : 1,
        totalPages: itemsResponse.data ? itemsResponse.data.total_pages : 1,
        limit: itemsResponse.data ? itemsResponse.data.limit : 20,
        totalItems: itemsResponse.data ? itemsResponse.data.total_items : 0,
        itemsSearchForm
    };
};
