/**
 * Security spec for unauthenticated profile lookup.
 *
 * An anonymous caller who can name a user id must not receive account fields
 * the public profile page does not render, the stored editor tree, or the
 * text of an exception raised while handling the lookup.
 *
 * These assertions fail while src/app/api/debug-firestore/route.ts returns
 * Firestore documents and String(error) without an authorization check.
 */

const fs = require("fs");
const https = require("https");
const net = require("net");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

const PROJECT_ID = "security-debug-route";
const HOST = "127.0.0.1";
const PORT = 8215;
const EMULATOR_VERSION = "1.19.8";
const EMULATOR_URL = `https://storage.googleapis.com/firebase-preview-drop/emulator/cloud-firestore-emulator-v${EMULATOR_VERSION}.jar`;
const JAR_PATH = path.join(
  os.tmpdir(),
  `cloud-firestore-emulator-v${EMULATOR_VERSION}.jar`,
);

const ROUTE_FILE = path.join(
  process.cwd(),
  "src/app/api/debug-firestore/route.ts",
);

const VICTIM_ID = "victim-user";
const OTHER_ID = "other-user";
const PARSE_ERROR_ID = "parse-error-user";
const ACCOUNT_SENTINEL = "account-field-sentinel-promo";
const ANALYTICS_SENTINEL = "visitor-agent-sentinel";
const EDITOR_SENTINEL = "unpublished-editor-sentinel";
const OTHER_SENTINEL = "other-account-sentinel";
const EXCEPTION_SENTINEL = "zzleakme";

let emulatorProcess = null;
let getHandler = null;

function portOpen(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: HOST });
    const finish = (open) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(open);
    };
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

function waitForPort(port, timeoutMs) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const tick = async () => {
      if (await portOpen(port)) {
        resolve();
        return;
      }
      if (Date.now() - started > timeoutMs) {
        reject(new Error(`Firestore emulator did not listen on ${port}`));
        return;
      }
      setTimeout(tick, 200);
    };
    tick();
  });
}

function download(url, destination) {
  return new Promise((resolve, reject) => {
    const file = fs.createWriteStream(destination);
    const request = https.get(url, (response) => {
      if (
        response.statusCode >= 300 &&
        response.statusCode < 400 &&
        response.headers.location
      ) {
        file.close();
        fs.unlink(destination, () => {});
        download(response.headers.location, destination).then(resolve, reject);
        return;
      }
      if (response.statusCode !== 200) {
        reject(
          new Error(`Emulator download failed with status ${response.statusCode}`),
        );
        response.resume();
        return;
      }
      response.pipe(file);
      file.on("finish", () => file.close(resolve));
    });
    request.on("error", reject);
  });
}

async function ensureEmulator() {
  if (await portOpen(PORT)) return;
  if (!fs.existsSync(JAR_PATH) || fs.statSync(JAR_PATH).size < 1000000) {
    await download(EMULATOR_URL, JAR_PATH);
  }
  const rulesPath = path.join(process.cwd(), "firebase/firestore.rules");
  emulatorProcess = spawn(
    "java",
    [
      "-Duser.language=en",
      "-jar",
      JAR_PATH,
      "--host",
      HOST,
      "--port",
      String(PORT),
      "--rules",
      rulesPath,
      "--project_id",
      PROJECT_ID,
    ],
    { stdio: "ignore" },
  );
  emulatorProcess.on("error", (error) => {
    throw error;
  });
  await waitForPort(PORT, 30000);
}

async function seedAccounts() {
  process.env.FIRESTORE_EMULATOR_HOST = `${HOST}:${PORT}`;
  const { initializeApp } = require("firebase-admin/app");
  const { getFirestore } = require("firebase-admin/firestore");
  const app = initializeApp({ projectId: PROJECT_ID }, "security-seed");
  const db = getFirestore(app);

  await db.doc(`users/${VICTIM_ID}`).set({
    uid: VICTIM_ID,
    email: "victim@example.test",
    emailVerified: false,
    displayName: "Victim Public",
    name: "Victim Public",
    username: "victimpublic",
    bio: "Public bio",
    company: "Example Co",
    position: "Engineer",
    phone: "000-0000",
    website: "https://example.test",
    address: "1 Public St",
    links: [],
    cards: ["card-not-rendered"],
    subscription: { plan: "pro" },
    plan: "pro",
    promoCode: ACCOUNT_SENTINEL,
    analytics: {
      totalViews: 4,
      recentViews: [
        {
          referrer: "https://visitor.example",
          userAgent: ANALYTICS_SENTINEL,
        },
      ],
    },
  });

  await db.doc(`users/${VICTIM_ID}/profile/data`).set({
    components: [
      {
        id: "profile",
        type: "profile",
        content: { name: "Victim Public" },
      },
    ],
    background: { type: "color", value: "#ffffff" },
    editorContent: {
      ROOT: {
        type: { resolvedName: "Container" },
        displayName: "Container",
        nodes: [],
        props: { note: EDITOR_SENTINEL },
      },
    },
  });

  await db.doc(`users/${OTHER_ID}`).set({
    uid: OTHER_ID,
    name: "Other Public",
    username: "otherpublic",
    promoCode: OTHER_SENTINEL,
    plan: "pro",
  });

  await db.doc(`users/${PARSE_ERROR_ID}/profile/data`).set({
    components: [],
    background: { type: "color", value: "#000000" },
    editorContent: EXCEPTION_SENTINEL,
  });
}

function loadHandler() {
  if (!fs.existsSync(ROUTE_FILE)) return null;
  // Required rather than imported so a removed route is a passing fix
  // instead of a module-resolution error at load time.
  const loaded = require("../../src/app/api/debug-firestore/route");
  return loaded.GET;
}

function lookupUrl(userId, authorization) {
  const url = new URL("http://localhost/api/debug-firestore");
  if (userId !== undefined) url.searchParams.set("userId", userId);
  return new Request(url, {
    method: "GET",
    headers: authorization ? { authorization } : undefined,
  });
}

async function responseText(response) {
  if (response && typeof response.text === "function") {
    return response.text();
  }
  if (response && typeof response.json === "function") {
    return JSON.stringify(await response.json());
  }
  return JSON.stringify(response);
}

function valueContains(value, needle) {
  if (typeof value === "string") return value.includes(needle);
  if (Array.isArray(value)) return value.some((item) => valueContains(item, needle));
  if (value && typeof value === "object") {
    return Object.values(value).some((item) => valueContains(item, needle));
  }
  return false;
}

function discloses(body, needle) {
  if (body.includes(needle)) return true;
  try {
    return valueContains(JSON.parse(body), needle);
  } catch {
    return false;
  }
}

beforeAll(async () => {
  process.env.NEXT_PUBLIC_FIREBASE_API_KEY = "placeholder";
  process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN = "localhost";
  process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID = PROJECT_ID;
  process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET = "placeholder";
  process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID = "placeholder";
  process.env.NEXT_PUBLIC_FIREBASE_APP_ID = "placeholder";
  globalThis.__FIREBASE_DEFAULTS__ = {
    emulatorHosts: { firestore: `${HOST}:${PORT}` },
  };

  await ensureEmulator();
  await seedAccounts();
  getHandler = loadHandler();
}, 60000);

afterAll(async () => {
  if (emulatorProcess) {
    emulatorProcess.kill("SIGKILL");
    emulatorProcess = null;
  }
});

describe("unauthenticated profile lookup", () => {
  async function readLookup(userId, authorization) {
    expect(getHandler).toEqual(expect.any(Function));
    const response = await getHandler(lookupUrl(userId, authorization));
    return responseText(response);
  }

  it("does not return account, analytics, or editor fields to an anonymous caller", async () => {
    if (!getHandler) return;
    const body = await readLookup(VICTIM_ID);
    expect(discloses(body, ACCOUNT_SENTINEL)).toBe(false);
    expect(discloses(body, ANALYTICS_SENTINEL)).toBe(false);
    expect(discloses(body, EDITOR_SENTINEL)).toBe(false);
    expect(discloses(body, OTHER_SENTINEL)).toBe(false);
  });

  it("does not return another user's account when a non-admin bearer is presented", async () => {
    if (!getHandler) return;
    const body = await readLookup(VICTIM_ID, "Bearer not-a-real-token");
    expect(discloses(body, ACCOUNT_SENTINEL)).toBe(false);
    expect(discloses(body, ANALYTICS_SENTINEL)).toBe(false);
    expect(discloses(body, EDITOR_SENTINEL)).toBe(false);
    expect(discloses(body, OTHER_SENTINEL)).toBe(false);
    const other = await readLookup(OTHER_ID, "Bearer not-a-real-token");
    expect(discloses(other, OTHER_SENTINEL)).toBe(false);
    expect(discloses(other, ACCOUNT_SENTINEL)).toBe(false);
  });

  it("does not echo stored document text when parsing the lookup fails", async () => {
    if (!getHandler) return;
    let thrown = "";
    try {
      JSON.parse(EXCEPTION_SENTINEL);
    } catch (error) {
      thrown = String(error);
    }
    expect(thrown.length).toBeGreaterThan(0);
    const body = await readLookup(PARSE_ERROR_ID);
    expect(discloses(body, thrown)).toBe(false);
    expect(discloses(body, EXCEPTION_SENTINEL)).toBe(false);
  });

  it("does not echo the client exception when the user id cannot be read", async () => {
    if (!getHandler) return;
    const { doc } = require("firebase/firestore");
    const { db } = require("../../src/lib/firebase");
    let thrown = "";
    try {
      doc(db, "users", "bad/id", "profile", "data");
    } catch (error) {
      thrown = String(error);
    }
    expect(thrown.length).toBeGreaterThan(0);
    const body = await readLookup("bad/id");
    expect(discloses(body, thrown)).toBe(false);
  });
});
