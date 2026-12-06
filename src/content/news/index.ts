import type { NewsPost } from "../types";

/**
 * News registry — fallback ONLY; the CMS is the source of truth.
 *
 * The hard-coded fallback announcements were REMOVED (AB5 wording list,
 * item 26) — the CMS solely drives the news index and the /news/$slug
 * detail pages. With the API unreachable the index shows its empty state
 * and unknown slugs show the in-page not-found (an API 404 was already
 * authoritative before this change).
 *
 * To add a fallback announcement: create ./<slug>.ts following the
 * NewsPost shape (see ../types.ts), import it below, and list it in POSTS.
 */
const POSTS: NewsPost[] = [];

/** Newest first (sorted copy — the registry itself is never mutated). */
export const NEWS_POSTS: NewsPost[] = [...POSTS].sort((a, b) =>
  b.date.localeCompare(a.date),
);

export function getNewsPost(slug: string): NewsPost | undefined {
  return POSTS.find((post) => post.slug === slug);
}
