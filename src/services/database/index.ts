/**
 * Database-Barrel (§4.9): Client + Repositories. Fachdaten laufen über
 * plugin-sql; Komponenten nutzen ausschließlich die Repositories/Services,
 * nie rohes SQL (§6 Datenregeln). Weitere Repositories (sounds, rewards,
 * songrequests) werden direkt aus `repositories/` importiert.
 */

export { getDb, newId } from "./client";
export { pruneExpiredDatabaseRows, readHistoryRetentionDays } from "./retention";
export { settingsRepo } from "./repositories/settings";
export { commandsRepo } from "./repositories/commands";
export { eventsRepo } from "./repositories/events";
export { communityRepo } from "./repositories/community";
export { loyaltyRepo } from "./repositories/loyalty";
