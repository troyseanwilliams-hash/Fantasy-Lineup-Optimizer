// In server/index.ts, delete the whole existing `async function seedDefaultUser() { ... }`
// (it contains your old admin password) and paste this in its place.

async function seedDefaultUser() {
  // Admin bootstrap credentials come only from Replit Secrets. Nothing is
  // hardcoded here because this repository is public. Set ADMIN_SEED_EMAIL and
  // ADMIN_SEED_PASSWORD once to create the first admin, then delete them.
  const email = process.env.ADMIN_SEED_EMAIL?.trim().toLowerCase();
  const password = process.env.ADMIN_SEED_PASSWORD;
  if (!email || !password) return;
  const [existing] = await db.select().from(users).where(eq(users.email, email));
  if (existing) {
    // Never overwrite an existing account's password from the seed.
    if (!existing.isAdmin) {
      await db.update(users).set({ isAdmin: true, updatedAt: new Date() }).where(eq(users.id, existing.id));
      console.log(`[seed] Granted admin to existing user: ${email}`);
    }
    return;
  }
  const hashedPassword = await bcrypt.hash(password, 10);
  const [user] = await db.insert(users).values({
    email,
    password: hashedPassword,
    firstName: "Admin",
    lastName: "",
    onboardingComplete: true,
    isAdmin: true,
  }).returning();
  await db.insert(subscriptions).values({
    userId: user.id,
    tier: "pro",
    status: "active",
  }).onConflictDoNothing();
  console.log(`[seed] Created admin user from ADMIN_SEED_EMAIL: ${email}`);
}
