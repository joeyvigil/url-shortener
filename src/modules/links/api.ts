// Public API of the links module. Other modules (and main.ts) may import ONLY this
// file — everything under internal/ and db/ is private and may change freely.
export { linksRoutes } from "./internal/routes.ts";
export type { CreateLinkInput } from "./internal/schemas.ts";
export type { CreateLinkResult, Link } from "./internal/service.ts";
export { createLink, getLink, linkExists, resolveCode } from "./internal/service.ts";
