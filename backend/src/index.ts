import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { db } from "./db/index.js";
import { bootstrapAdmin, runCreateAdmin, runResetLink } from "./admin-bootstrap.js";
import { logger } from "./debug.js";
import { startServer } from "./server.js";
import { rehydrateSessions } from "./sessions/sessions.js";
import { closeStaleOpenTutorialSessions } from "./tracking.js";
import {
    importContent,
    formatImportResults,
    parseImportArgs,
    listUnimportedSlugs,
} from "./tutorials/tutorial-import.js";

function runMigrations(): void {
    const migrationsFolder = process.env.MIGRATIONS_DIR || "./db/migrations";
    migrate(db, { migrationsFolder });
    logger.info({ migrationsFolder }, "migrations applied");
}

// A separate command, not part of `migrate`: migrate runs on every start, where walking a large content tree and overwriting in-app edits would be surprises.
function runImportContent(argv: string[]): number {
    let opts;
    try {
        opts = parseImportArgs(argv);
    } catch (err) {
        console.error(`${(err as Error).message}

Usage: demoer import-content [--slug <slug>] [--dry-run] [--overwrite] [--publish]`);
        return 2;
    }
    const results = importContent(opts);
    console.log(formatImportResults(results, opts));
    return results.some((r) => r.action === "failed") ? 1 : 0;
}

function warnAboutUnimportedContent(): void {
    try {
        const slugs = listUnimportedSlugs();
        if (slugs.length === 0) return;
        logger.info(
            { slugs, count: slugs.length },
            `${slugs.length} tutorial(s) on disk are not in the database — run 'demoer import-content' to edit them in the browser`,
        );
    } catch (err) {
        logger.warn({ err }, "could not scan the content directory");
    }
}

async function main(): Promise<void> {
    if (process.argv[2] === "migrate") {
        runMigrations();
        return;
    }

    if (process.argv[2] === "import-content") {
        process.exitCode = runImportContent(process.argv.slice(3));
        return;
    }

    if (process.argv[2] === "create-admin") {
        process.exitCode = await runCreateAdmin(process.argv.slice(3));
        return;
    }
    if (process.argv[2] === "reset-link") {
        process.exitCode = await runResetLink(process.argv.slice(3));
        return;
    }

    // Never overwrites: in-app edits outrank what is on disk.
    if (process.env.DEMOER_AUTO_IMPORT_CONTENT === "true") {
        const results = importContent({});
        const n = results.filter((r) => r.action === "imported").length;
        if (n > 0) logger.info({ count: n }, "auto-imported tutorials from the content directory");
    }

    warnAboutUnimportedContent();

    // Before serving, so the first requests do not race an unpopulated session map.
    await rehydrateSessions().catch((err) =>
        logger.error({ err }, "session rehydrate failed"),
    );
    await closeStaleOpenTutorialSessions().catch((err) =>
        logger.error({ err }, "startup tutorial reconcile failed"),
    );

    startServer();

    // After startServer(), so the link it logs already works.
    await bootstrapAdmin().catch((err) =>
        logger.error({ err }, "admin bootstrap failed"),
    );
}

main().catch((err) => {
    logger.error({ err }, "fatal startup error");
    process.exit(1);
});
