import type { BlogPost } from "../types";

/**
 * Blog registry — fallback ONLY; the CMS is the source of truth.
 *
 * The hard-coded fallback posts were REMOVED (AB5 wording list, item 26):
 * they still carried old flat-rate / per-mile / discount / "we deliver"
 * copy that would surface if the CMS call ever failed, and crawlers could
 * read them in the bundle. The CMS (admin panel) now solely drives the
 * blog index and the /blog/$slug detail pages; with the API unreachable
 * the index shows its empty state and unknown slugs show the in-page
 * not-found (an API 404 was already authoritative before this change).
 *
 * To add a fallback post: create ./<slug>.ts following the BlogPost shape
 * (see ../types.ts), import it below, and list it in POSTS.
 */
const POSTS: BlogPost[] = [];

/** Newest first (sorted copy — the registry itself is never mutated). */
export const BLOG_POSTS: BlogPost[] = [...POSTS].sort((a, b) =>
  b.date.localeCompare(a.date),
);

export function getBlogPost(slug: string): BlogPost | undefined {
  return POSTS.find((post) => post.slug === slug);
}
