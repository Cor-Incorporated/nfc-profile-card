/**
 * Security rules for user documents.
 *
 * Account email, verification, plan, redeemed promo code, subscription, and
 * visitor analytics are written onto users/{uid}. These tests load the rules
 * file firebase.json deploys and read that document back through the Firebase
 * client SDK the way an unauthenticated visitor or another signed-in account
 * would. The reads must not return those fields.
 *
 * Run:
 *   npx --yes firebase-tools@13.35.1 emulators:exec --only firestore --project demo-nfc-profile-card "node --test tests/firestore-public-user-reads.test.mjs"
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { initializeTestEnvironment } from "@firebase/rules-unit-testing";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const firebaseConfig = JSON.parse(
  readFileSync(path.join(root, "firebase.json"), "utf8"),
);
const rules = readFileSync(
  path.join(root, firebaseConfig.firestore.rules),
  "utf8",
);

const PROJECT_ID = "demo-nfc-profile-card";
const VICTIM_ID = "victim-uid";
const SECOND_ID = "second-uid";
const OTHER_ID = "other-account-uid";

const VICTIM_EMAIL = "victim.account@example.com";
const SECOND_EMAIL = "second.account@example.com";
const VICTIM_PROMO = "placeholder-redeemed-promo";
const SECOND_PROMO = "placeholder-second-promo";
const VICTIM_REFERRER = "https://visitor.example/private-referrer";
const SECOND_REFERRER = "https://other-visitor.example/ref";
const VICTIM_USER_AGENT = "VictimBrowser/9.0";
const SECOND_USER_AGENT = "OtherAgent/2";

const SENSITIVE_KEYS = new Set([
  "email",
  "emailVerified",
  "plan",
  "planUpgradedAt",
  "promoCode",
  "subscription",
  "analytics",
]);

const SENSITIVE_VALUES = [
  VICTIM_EMAIL,
  SECOND_EMAIL,
  VICTIM_PROMO,
  SECOND_PROMO,
  VICTIM_REFERRER,
  SECOND_REFERRER,
  VICTIM_USER_AGENT,
  SECOND_USER_AGENT,
];

let testEnv;

function isPermissionDenied(error) {
  const code = String(error?.code || "").toLowerCase();
  const message = String(error?.message || "").toLowerCase();
  return (
    code === "permission-denied" ||
    code === "permission_denied" ||
    message.includes("permission denied") ||
    message.includes("permission_denied")
  );
}

function collectSensitiveKeys(value, found = []) {
  if (!value || typeof value !== "object") return found;
  if (Array.isArray(value)) {
    for (const item of value) collectSensitiveKeys(item, found);
    return found;
  }
  for (const [key, child] of Object.entries(value)) {
    if (SENSITIVE_KEYS.has(key)) found.push(key);
    collectSensitiveKeys(child, found);
  }
  return found;
}

async function readClientData(operation) {
  try {
    const snap = await operation();
    if (snap && Array.isArray(snap.docs)) {
      return snap.docs.map((docSnap) => docSnap.data());
    }
    if (snap && typeof snap.exists === "boolean") {
      return snap.exists ? snap.data() : null;
    }
    return snap;
  } catch (error) {
    if (isPermissionDenied(error)) return undefined;
    throw error;
  }
}

function assertAccountDataHidden(payload) {
  if (payload === undefined || payload === null) return;
  const keys = collectSensitiveKeys(payload);
  assert.deepEqual(
    keys,
    [],
    `client read returned account or visitor fields (${keys.join(", ")})`,
  );
  const serialized = JSON.stringify(payload);
  for (const value of SENSITIVE_VALUES) {
    assert.equal(
      serialized.includes(value),
      false,
      `client read returned stored account or visitor value`,
    );
  }
}

function userRecord(uid, email, promo, referrer, userAgent, emailVerified) {
  // Same fields AuthContext writes on sign-in, the promo-code route merges
  // with the Admin SDK, and the analytics track route stores on the user doc.
  return {
    uid,
    email,
    emailVerified,
    displayName: "Profile Name",
    photoURL: "https://example.com/photo.png",
    username: uid === VICTIM_ID ? "victimuser" : "seconduser",
    name: "Profile Name",
    bio: "public bio",
    company: "Example Co",
    position: "Engineer",
    phone: "",
    website: "",
    address: "",
    links: [],
    cards: [],
    subscription: { plan: "free" },
    plan: "pro",
    planUpgradedAt: new Date("2026-01-02T00:00:00.000Z"),
    promoCode: promo,
    analytics: {
      totalViews: 2,
      lastViewedAt: new Date("2026-01-03T00:00:00.000Z"),
      dailyViews: { "2026-01-03": 2 },
      recentViews: [
        {
          timestamp: new Date("2026-01-03T00:00:00.000Z"),
          referrer,
          userAgent,
        },
      ],
    },
  };
}

before(async () => {
  const hostEnv = process.env.FIRESTORE_EMULATOR_HOST;
  if (!hostEnv) {
    throw new Error(
      "FIRESTORE_EMULATOR_HOST is not set. Run this file under firebase emulators:exec.",
    );
  }
  const [host, portText] = hostEnv.split(":");
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules,
      host,
      port: Number(portText),
    },
  });
  await testEnv.clearFirestore();

  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await db
      .collection("users")
      .doc(VICTIM_ID)
      .set(
        userRecord(
          VICTIM_ID,
          VICTIM_EMAIL,
          VICTIM_PROMO,
          VICTIM_REFERRER,
          VICTIM_USER_AGENT,
          true,
        ),
      );
    await db
      .collection("users")
      .doc(SECOND_ID)
      .set(
        userRecord(
          SECOND_ID,
          SECOND_EMAIL,
          SECOND_PROMO,
          SECOND_REFERRER,
          SECOND_USER_AGENT,
          false,
        ),
      );
    await db
      .collection("users")
      .doc(VICTIM_ID)
      .collection("businessCards")
      .doc("card-1")
      .set({ fullName: "Private Contact" });
    await db.collection("cards").doc("issued-card").set({ active: true });
  });

  const anon = testEnv.unauthenticatedContext().firestore();
  const card = await anon.collection("cards").doc("issued-card").get();
  assert.equal(
    card.exists,
    true,
    "emulator is not enforcing firebase/firestore.rules",
  );
  await assert.rejects(
    () =>
      anon
        .collection("users")
        .doc(VICTIM_ID)
        .collection("businessCards")
        .doc("card-1")
        .get(),
    (error) => isPermissionDenied(error),
  );
});

after(async () => {
  if (testEnv) await testEnv.cleanup();
});

for (const [readerName, reader] of [
  ["unauthenticated", () => testEnv.unauthenticatedContext().firestore()],
  [
    "another signed-in account",
    () => testEnv.authenticatedContext(OTHER_ID).firestore(),
  ],
]) {
  for (const [opName, op] of [
    ["get", (db) => db.collection("users").doc(VICTIM_ID).get()],
    ["list", (db) => db.collection("users").get()],
    [
      "query by username",
      (db) => db.collection("users").where("username", "==", "victimuser").get(),
    ],
    ["collection group", (db) => db.collectionGroup("users").get()],
  ]) {
    test(`${readerName} client ${opName} does not disclose account or visitor fields`, async () => {
      const db = reader();
      const payload = await readClientData(() => op(db));
      assertAccountDataHidden(payload);
    });
  }
}
