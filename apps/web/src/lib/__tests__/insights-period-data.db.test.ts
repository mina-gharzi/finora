/**
 * @vitest-environment node
 *
 * Real PostgreSQL test for the insights period query. Connects ONLY to
 * `E2E_DATABASE_URL` (never `DATABASE_URL`) and deletes every row it creates.
 */
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as schema from "@/db/schema";

const E2E_URL = process.env.E2E_DATABASE_URL;
if (!E2E_URL) {
  throw new Error("E2E_DATABASE_URL is required for database tests");
}

const h = vi.hoisted(() => ({
  getDb: (() => {
    throw new Error("database pool not initialized");
  }) as () => unknown,
}));

vi.mock("@/db", () => ({ getDb: () => h.getDb() }));

const pool = new Pool({ connectionString: E2E_URL });
const db = drizzle(pool, { schema });
h.getDb = () => db;

const { getInsightsPeriodData } = await import("@/lib/finance/dashboard");

const FROM = "2026-09-23";
const TO = "2026-10-18";

const OWNER_ID = randomUUID();
const OTHER_ID = randomUUID();
let ownerAccountId: string;
let ownerAccount2Id: string;
let otherAccountId: string;
let catA: string;
let catB: string;

async function insertTransaction(input: {
  userId: string;
  accountId: string;
  categoryId: string | null;
  type: "income" | "expense";
  amount: number;
  occurredOn: string;
}) {
  await db.insert(schema.transactions).values(input);
}

beforeAll(async () => {
  const suffix = randomUUID();
  await db.insert(schema.users).values([
    {
      id: OWNER_ID,
      email: `insights-owner-${suffix}@example.invalid`,
      passwordHash: "not-used",
      name: "Owner",
    },
    {
      id: OTHER_ID,
      email: `insights-other-${suffix}@example.invalid`,
      passwordHash: "not-used",
      name: "Other",
    },
  ]);

  const [ownerAccount, ownerAccount2, otherAccount] = await db
    .insert(schema.accounts)
    .values([
      { userId: OWNER_ID, name: "Owner cash", type: "cash" },
      { userId: OWNER_ID, name: "Owner bank", type: "bank" },
      { userId: OTHER_ID, name: "Other cash", type: "cash" },
    ])
    .returning();
  ownerAccountId = ownerAccount.id;
  ownerAccount2Id = ownerAccount2.id;
  otherAccountId = otherAccount.id;

  const [categoryA, categoryB] = await db
    .insert(schema.categories)
    .values([
      { userId: OWNER_ID, name: "Food", kind: "expense" },
      { userId: OWNER_ID, name: "Transit", kind: "expense" },
    ])
    .returning();
  catA = categoryA.id;
  catB = categoryB.id;

  // Income on both inclusive bounds (different categories -> same income sum).
  await insertTransaction({
    userId: OWNER_ID,
    accountId: ownerAccountId,
    categoryId: null,
    type: "income",
    amount: 1_000_000,
    occurredOn: FROM,
  });
  await insertTransaction({
    userId: OWNER_ID,
    accountId: ownerAccountId,
    categoryId: null,
    type: "income",
    amount: 500_000,
    occurredOn: TO,
  });

  // Expenses: two rows in catA, one in catB, one uncategorized.
  await insertTransaction({
    userId: OWNER_ID,
    accountId: ownerAccountId,
    categoryId: catA,
    type: "expense",
    amount: 100_000,
    occurredOn: FROM,
  });
  await insertTransaction({
    userId: OWNER_ID,
    accountId: ownerAccountId,
    categoryId: catA,
    type: "expense",
    amount: 200_000,
    occurredOn: "2026-10-01",
  });
  await insertTransaction({
    userId: OWNER_ID,
    accountId: ownerAccountId,
    categoryId: catB,
    type: "expense",
    amount: 400_000,
    occurredOn: TO,
  });
  await insertTransaction({
    userId: OWNER_ID,
    accountId: ownerAccountId,
    categoryId: null,
    type: "expense",
    amount: 50_000,
    occurredOn: "2026-10-10",
  });

  // Same-day transfer, before-range and after-range expenses: all excluded.
  await db.insert(schema.transfers).values({
    userId: OWNER_ID,
    fromAccountId: ownerAccountId,
    toAccountId: ownerAccount2Id,
    amount: 9_000_000,
    occurredOn: "2026-10-05",
  });
  await insertTransaction({
    userId: OWNER_ID,
    accountId: ownerAccountId,
    categoryId: catA,
    type: "expense",
    amount: 7_000_000,
    occurredOn: "2026-09-22",
  });
  await insertTransaction({
    userId: OWNER_ID,
    accountId: ownerAccountId,
    categoryId: catA,
    type: "expense",
    amount: 8_000_000,
    occurredOn: "2026-10-19",
  });
  await insertTransaction({
    userId: OWNER_ID,
    accountId: ownerAccountId,
    categoryId: null,
    type: "income",
    amount: 6_000_000,
    occurredOn: "2026-09-22",
  });

  // Another user's income and expenses in the same range: excluded.
  await insertTransaction({
    userId: OTHER_ID,
    accountId: otherAccountId,
    categoryId: null,
    type: "income",
    amount: 42_000_000,
    occurredOn: "2026-10-01",
  });
  await insertTransaction({
    userId: OTHER_ID,
    accountId: otherAccountId,
    categoryId: null,
    type: "expense",
    amount: 33_000_000,
    occurredOn: "2026-10-01",
  });
});

afterAll(async () => {
  // ownerUserId() cascades to accounts, transactions, categories and transfers.
  await db.delete(schema.users).where(
    inArray(schema.users.id, [OWNER_ID, OTHER_ID]),
  );
  await pool.end();
});

describe("getInsightsPeriodData (real database)", () => {
  it("derives income, expense count and per-category amounts from one scoped query", async () => {
    const result = await getInsightsPeriodData(OWNER_ID, {
      from: FROM,
      to: TO,
    });

    expect(result).toEqual({
      income: 1_500_000,
      expenseCount: 4,
      expenses: expect.arrayContaining([
        { categoryId: catA, amount: 300_000 },
        { categoryId: catB, amount: 400_000 },
        { categoryId: null, amount: 50_000 },
      ]),
    });
    expect(result.expenses).toHaveLength(3);
  });

  it("applies inclusive bounds on both ends and excludes other users", async () => {
    const singleDay = await getInsightsPeriodData(OWNER_ID, {
      from: FROM,
      to: FROM,
    });
    expect(singleDay).toEqual({
      income: 1_000_000,
      expenseCount: 1,
      expenses: [{ categoryId: catA, amount: 100_000 }],
    });

    const lastDay = await getInsightsPeriodData(OWNER_ID, {
      from: TO,
      to: TO,
    });
    expect(lastDay).toEqual({
      income: 500_000,
      expenseCount: 1,
      expenses: [{ categoryId: catB, amount: 400_000 }],
    });

    const foreign = await getInsightsPeriodData(OTHER_ID, {
      from: FROM,
      to: TO,
    });
    expect(foreign).toEqual({
      income: 42_000_000,
      expenseCount: 1,
      expenses: [{ categoryId: null, amount: 33_000_000 }],
    });
  });
});
