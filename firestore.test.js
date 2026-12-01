const {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} = require("@firebase/rules-unit-testing");
const { test, before, after, beforeEach } = require("node:test");
const fs = require("node:fs");

let testEnv;
const PROJECT_ID = process.env.GCP_PROJECT || "demo-no-project";
const ALICE_UID = "alice_uid_123";
const BOB_UID = "bob_uid_456";

const [emulatorHost, emulatorPortStr] = (process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8085").split(":");
const emulatorPort = parseInt(emulatorPortStr, 10);

before(async () => {
  const rules = fs.readFileSync("./firestore.rules", "utf8");
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules,
      host: emulatorHost,
      port: emulatorPort,
    },
  });
});

after(async () => {
  if (testEnv) {
    await testEnv.cleanup();
  }
});

beforeEach(async () => {
  if (testEnv) {
    await testEnv.clearFirestore();
  }
});

test("Unauthenticated user cannot list, read, or write chats or messages", async () => {
  const unauthDb = testEnv.unauthenticatedContext().firestore();
  await assertFails(unauthDb.collection("users").doc(ALICE_UID).collection("chats").get());
  await assertFails(
    unauthDb.collection("users").doc(ALICE_UID).collection("chats").doc("chat_1").set({
      userId: ALICE_UID,
      title: "Hack",
      languageCode: "en",
      lastMessagePreview: "Hi",
      messageCount: 1,
      createdAt: new Date(Date.now() - 1000),
      updatedAt: new Date(Date.now() - 1000),
    })
  );
  await assertFails(
    unauthDb.collection("users").doc(ALICE_UID).collection("chats").doc("chat_1").collection("messages").get()
  );
});

test("Owner can create, list, partial update, and delete chat thread and messages", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const created = new Date(Date.now() - 5000);
  const chatRef = aliceDb.collection("users").doc(ALICE_UID).collection("chats").doc("chat_1");

  // Valid create payload (no @DocumentId `id` key)
  await assertSucceeds(
    chatRef.set({
      userId: ALICE_UID,
      title: "বাংলা ও ইংরেজি সহায়তা",
      languageCode: "bn",
      lastMessagePreview: "হ্যালো chatLT!",
      messageCount: 1,
      createdAt: created,
      updatedAt: created,
    })
  );

  // List chats on subcollection
  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).collection("chats").orderBy("updatedAt", "desc").get()
  );

  // Add message matching ChatMessage Kotlin model
  const msgRef = chatRef.collection("messages").doc("msg_1");
  await assertSucceeds(
    msgRef.set({
      userId: ALICE_UID,
      chatId: "chat_1",
      role: "user",
      text: "Bitcoin এর বর্তমান অবস্থা বিশ্লেষণ করো।",
      webSearchUsed: true,
      sources: ["CoinGecko|https://www.coingecko.com"],
      createdAt: new Date(Date.now() - 2000),
    })
  );

  // Partial update on chat thread
  await assertSucceeds(
    chatRef.update({
      title: "Bitcoin Market Analysis",
      lastMessagePreview: "Bitcoin analysis summary",
      messageCount: 2,
      updatedAt: new Date(Date.now() - 1000),
    })
  );

  // List messages
  await assertSucceeds(chatRef.collection("messages").orderBy("createdAt", "asc").get());

  // Delete message and chat
  await assertSucceeds(msgRef.delete());
  await assertSucceeds(chatRef.delete());
});

test("Cross-user isolation blocks Bob from Alice's chats and messages", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    const chatRef = db.collection("users").doc(ALICE_UID).collection("chats").doc("alice_chat");
    await chatRef.set({
      userId: ALICE_UID,
      title: "Private chat",
      languageCode: "en",
      lastMessagePreview: "Secret",
      messageCount: 1,
      createdAt: new Date(Date.now() - 5000),
      updatedAt: new Date(Date.now() - 5000),
    });
    await chatRef.collection("messages").doc("m1").set({
      userId: ALICE_UID,
      chatId: "alice_chat",
      role: "user",
      text: "Hello",
      webSearchUsed: false,
      sources: [],
      createdAt: new Date(Date.now() - 4000),
    });
  });

  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();
  await assertFails(bobDb.collection("users").doc(ALICE_UID).collection("chats").get());
  await assertFails(bobDb.collection("users").doc(ALICE_UID).collection("chats").doc("alice_chat").get());
  await assertFails(bobDb.collection("users").doc(ALICE_UID).collection("chats").doc("alice_chat").delete());
  await assertFails(
    bobDb.collection("users").doc(ALICE_UID).collection("chats").doc("alice_chat").collection("messages").get()
  );
});

test("Rejects shadow fields, @DocumentId id injection, immutable field edits, future timestamps, and orphaned messages", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const chats = aliceDb.collection("users").doc(ALICE_UID).collection("chats");

  // Reject unexpected @DocumentId `id` field or ghost field
  await assertFails(
    chats.doc("chat_bad_id").set({
      id: "chat_bad_id",
      userId: ALICE_UID,
      title: "Bad",
      languageCode: "en",
      lastMessagePreview: "Bad",
      messageCount: 0,
      createdAt: new Date(Date.now() - 1000),
      updatedAt: new Date(Date.now() - 1000),
    })
  );

  // Reject future timestamp
  await assertFails(
    chats.doc("chat_future").set({
      userId: ALICE_UID,
      title: "Future",
      languageCode: "en",
      lastMessagePreview: "Hi",
      messageCount: 0,
      createdAt: new Date(Date.now() + 60000),
      updatedAt: new Date(Date.now() + 60000),
    })
  );

  // Reject orphaned message (parent chat does not exist)
  await assertFails(
    chats.doc("nonexistent_chat").collection("messages").doc("m1").set({
      userId: ALICE_UID,
      chatId: "nonexistent_chat",
      role: "user",
      text: "Orphan",
      webSearchUsed: false,
      sources: [],
      createdAt: new Date(Date.now() - 1000),
    })
  );

  // Create valid chat then verify immutable createdAt cannot be mutated and messages cannot be updated
  const created = new Date(Date.now() - 10000);
  await assertSucceeds(
    chats.doc("chat_valid").set({
      userId: ALICE_UID,
      title: "Valid",
      languageCode: "auto",
      lastMessagePreview: "Ok",
      messageCount: 1,
      createdAt: created,
      updatedAt: created,
    })
  );

  await assertFails(
    chats.doc("chat_valid").update({
      createdAt: new Date(Date.now() - 1000),
      updatedAt: new Date(Date.now() - 1000),
    })
  );

  const mRef = chats.doc("chat_valid").collection("messages").doc("m_valid");
  await assertSucceeds(
    mRef.set({
      userId: ALICE_UID,
      chatId: "chat_valid",
      role: "assistant",
      text: "Response",
      webSearchUsed: false,
      sources: [],
      createdAt: new Date(Date.now() - 2000),
    })
  );
  await assertFails(mRef.update({ text: "Tampered" }));
});
