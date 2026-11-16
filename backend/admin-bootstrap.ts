// The admin account and password links.
//
// No registration ever grants the admin role. Instead the server makes sure an
// admin account exists when it starts, and prints a one-time link where that
// person sets their password. The same link mechanism is the password recovery
// path (`demoer reset-link`), since demoer sends no email.
//
// The link carries a better-auth reset-password token, so the page behind it
// finishes through the stock POST /api/auth/reset-password endpoint.
import { randomUUID } from "node:crypto";
import { and, eq, like } from "drizzle-orm";
import { generateId } from "better-auth";
import { auth } from "./auth.js";
import { db, schema } from "./db/index.js";
import { logger } from "./debug.js";

// Long enough to start the stack and come back to it; a restart or
// `demoer reset-link` issues a fresh one.
const LINK_TTL_MS = 24 * 60 * 60 * 1000;

const PUBLIC_URL = (process.env.FRONTEND_URL || "http://localhost:3000").replace(/\/+$/, "");

// The admin signs in with this address. It is a login name, not a mailbox:
// demoer sends no email. ADMIN_EMAIL overrides it.
const DEFAULT_ADMIN_EMAIL = "admin@demoer.local";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeEmail(raw: string | undefined): string | null {
  const email = raw?.trim().toLowerCase() ?? "";
  return EMAIL_RE.test(email) ? email : null;
}

export type PasswordLink = { url: string; expiresAt: Date };

/**
 * Issue a one-time link where the account's owner sets a password. Any earlier
 * unused link for the same account stops working.
 */
export async function createPasswordLink(userId: string): Promise<PasswordLink> {
  db.delete(schema.verification)
    .where(
      and(
        eq(schema.verification.value, userId),
        like(schema.verification.identifier, "reset-password:%"),
      ),
    )
    .run();

  const token = generateId(24);
  const expiresAt = new Date(Date.now() + LINK_TTL_MS);
  const ctx = await auth.$context;
  await ctx.internalAdapter.createVerificationValue({
    value: userId,
    identifier: `reset-password:${token}`,
    expiresAt,
  });
  // The token rides in the fragment, which browsers never send to a server, so
  // it stays out of proxy and access logs.
  return { url: `${PUBLIC_URL}/set-password#token=${token}`, expiresAt };
}

function findUserByEmail(email: string) {
  return db
    .select({ id: schema.user.id, role: schema.user.role })
    .from(schema.user)
    .where(eq(schema.user.email, email))
    .limit(1)
    .get();
}

/**
 * Make `email` an enabled admin: create the account, or promote the one that
 * has that address. Written straight to the table — better-auth's create hook
 * would file it as an unapproved regular user.
 */
export function ensureAdmin(email: string): { userId: string; outcome: "created" | "promoted" | "unchanged" } {
  const existing = findUserByEmail(email);
  if (existing) {
    if (existing.role === "admin") return { userId: existing.id, outcome: "unchanged" };
    db.update(schema.user)
      .set({ role: "admin", banned: false, banReason: null, banExpires: null, updatedAt: new Date() })
      .where(eq(schema.user.id, existing.id))
      .run();
    return { userId: existing.id, outcome: "promoted" };
  }
  const userId = randomUUID();
  db.insert(schema.user)
    .values({
      id: userId,
      name: "Administrator",
      email,
      emailVerified: true,
      role: "admin",
      banned: false,
      disabled: false,
      isAnonymous: false,
    })
    .run();
  return { userId, outcome: "created" };
}

function hasPassword(userId: string): boolean {
  return (
    db
      .select({ id: schema.account.id })
      .from(schema.account)
      .where(and(eq(schema.account.userId, userId), eq(schema.account.providerId, "credential")))
      .limit(1)
      .get() !== undefined
  );
}

/**
 * Startup check. Does nothing once an admin can sign in. Until then, every
 * start prints a fresh link for the admin account, creating that account
 * (admin@demoer.local unless ADMIN_EMAIL says otherwise) if there is none.
 */
export async function bootstrapAdmin(): Promise<void> {
  const admins = db
    .select({ id: schema.user.id, email: schema.user.email })
    .from(schema.user)
    .where(eq(schema.user.role, "admin"))
    .all();
  if (admins.some((a) => hasPassword(a.id))) return;

  let admin = admins[0];
  if (!admin) {
    const configured = process.env.ADMIN_EMAIL?.trim();
    const email = configured ? normalizeEmail(configured) : DEFAULT_ADMIN_EMAIL;
    if (!email) {
      logger.warn(
        { ADMIN_EMAIL: configured },
        "ADMIN_EMAIL is not a valid address, so no admin account was created — fix it and restart, or run 'demoer create-admin <email>'",
      );
      return;
    }
    const { userId, outcome } = ensureAdmin(email);
    admin = { id: userId, email };
    logger.info({ email, outcome }, "admin account ready");
  }

  const link = await createPasswordLink(admin.id);
  logger.warn(
    { email: admin.email, url: link.url, expiresAt: link.expiresAt.toISOString() },
    `the admin account ${admin.email} has no password yet — set one at ${link.url}`,
  );
}

function printLink(email: string, link: PasswordLink): void {
  console.log(`Set the password for ${email} at:\n\n  ${link.url}\n`);
  console.log(`The link works once and expires ${link.expiresAt.toISOString()}.`);
}

/** `demoer create-admin <email>`: create or promote, then print a link. */
export async function runCreateAdmin(args: string[]): Promise<number> {
  const email = normalizeEmail(args[0]);
  if (!email) {
    console.error("Usage: demoer create-admin <email>");
    return 1;
  }
  const { userId, outcome } = ensureAdmin(email);
  console.log(
    outcome === "created"
      ? `Created the admin account ${email}.`
      : outcome === "promoted"
        ? `${email} is now an admin.`
        : `${email} is already an admin.`,
  );
  if (outcome === "created" || !hasPassword(userId)) {
    printLink(email, await createPasswordLink(userId));
  }
  return 0;
}

/** `demoer reset-link <email>`: print a password link for an existing account. */
export async function runResetLink(args: string[]): Promise<number> {
  const email = normalizeEmail(args[0]);
  if (!email) {
    console.error("Usage: demoer reset-link <email>");
    return 1;
  }
  const user = findUserByEmail(email);
  if (!user) {
    console.error(`No account has the address ${email}.`);
    return 1;
  }
  printLink(email, await createPasswordLink(user.id));
  return 0;
}
