const { TextDecoder, TextEncoder } = require("util");
const timers = require("timers");

global.TextEncoder = TextEncoder;
global.TextDecoder = TextDecoder;
global.setImmediate = timers.setImmediate;
global.clearImmediate = timers.clearImmediate;

if (global.performance && typeof global.performance.markResourceTiming !== "function") {
  global.performance.markResourceTiming = function markResourceTiming() {};
}

const {
  ReadableStream,
  TransformStream,
  WritableStream,
} = require("stream/web");

global.ReadableStream = ReadableStream;
global.TransformStream = TransformStream;
global.WritableStream = WritableStream;

const { Request, Response, Headers, fetch } = require("undici");

global.Request = Request;
global.Response = Response;
global.Headers = Headers;
global.fetch = fetch;

// Point the Admin SDK at the local emulators before any Firebase module loads.
// firebase emulators:exec also sets FIRESTORE_EMULATOR_HOST and
// FIREBASE_AUTH_EMULATOR_HOST; these defaults cover a direct Jest run
// against emulators that are already listening.
process.env.FIRESTORE_EMULATOR_HOST =
  process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080";
process.env.FIREBASE_AUTH_EMULATOR_HOST =
  process.env.FIREBASE_AUTH_EMULATOR_HOST || "127.0.0.1:9099";

process.env.FIREBASE_CONFIG = JSON.stringify({
  projectId: "nfc-profile-card",
});
process.env.GCLOUD_PROJECT = "nfc-profile-card";
process.env.GOOGLE_CLOUD_PROJECT = "nfc-profile-card";

process.env.NEXT_PUBLIC_FIREBASE_API_KEY = "demo-api-key";
process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN =
  "nfc-profile-card.firebaseapp.com";
process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID = "nfc-profile-card";
process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET =
  "nfc-profile-card.appspot.com";
process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID = "0";
process.env.NEXT_PUBLIC_FIREBASE_APP_ID = "1:0:web:demo";
