import { randomUUID } from "node:crypto";
import { and, eq, like } from "drizzle-orm";
import { generateId } from "better-auth";
import { auth } from "./auth.js";
import { db, schema } from "./db/index.js";
import { logger } from "./debug.js";

const LINK_TTL_MS = 24 * 60 * 60 * 1000;

const PUBLIC_URL = (process.env.FRONTEND_URL || "http://localhost:3000").replace(/\/+$/, "");

// A login name, not a mailbox: demoer sends no email.
const DEFAULT_ADMIN_EMAIL = "admin@demoer.local";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeEmail(raw: string | undefined): string | null {
  const email = raw?.trim().toLowerCase() ?? "";
  return EMAIL_RE.test(email) ? email : null;
}

export type PasswordLink = { url: string; expiresAt: Date };

// Invalidates any earlier unused link for the same account.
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
  // In the fragment, so the token never reaches a server or its access log.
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
  // Inserted directly: better-auth's create hook would make it a banned "user".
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
