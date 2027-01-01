const express = require("express");

const app = express();
const PORT = process.env.PORT || 3000;

const CHAT_ROOM = (process.env.CHAT_ROOM || "روم اهل الانـــبار").trim();
const TARGET_USER_ID = process.env.CHAT_USER_ID || "1948071";
const STARTED_AT = new Date().toISOString();

process.on("unhandledRejection", (err) => {
  console.error("unhandledRejection:", err && err.message ? err.message : String(err));
});

process.on("uncaughtException", (err) => {
  console.error("uncaughtException:", err && err.message ? err.message : String(err));
});

app.get("/", (req, res) => {
  res.status(200).json({
    ok: true,
    status: "paused_no_browser",
    room: CHAT_ROOM,
    targetUserId: TARGET_USER_ID,
    inRoom: false,
    logged: null,
    startedAt: STARTED_AT,
    reason: "cloudflare_challenge_and_render_free_memory_restarts",
    time: new Date().toISOString()
  });
});

app.get("/status-detail", (req, res) => {
  res.status(200).json({
    ok: true,
    status: "paused_no_browser",
    room: CHAT_ROOM,
    targetUserId: TARGET_USER_ID,
    browserRunning: false,
    startedAt: STARTED_AT,
    note: "Chromium disabled on Render Free tier to prevent restart loops and ERR_NAME_NOT_RESOLVED on Cloudflare challenges.",
    diag: {
      url: "",
      title: "",
      logged: null,
      userId: TARGET_USER_ID,
      userRoom: null,
      curPage: "",
      roomTitle: CHAT_ROOM,
      userPresentInList: false,
      hasPasswordInput: false,
      inRoom: false,
      lastError: "paused_no_browser"
    },
    time: new Date().toISOString()
  });
});

app.listen(PORT, () => {
  console.log(`Keepalive monitor running on port ${PORT} (browser disabled)`);
});
