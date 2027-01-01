process.env.PLAYWRIGHT_BROWSERS_PATH = process.env.PLAYWRIGHT_BROWSERS_PATH || "0";

const express = require("express");
const { chromium } = require("playwright");

const app = express();
const PORT = process.env.PORT || 3000;

const CHAT_URL = "https://www.sadairaqchat.com/chat/";
const CHAT_USER = process.env.CHAT_USER;
const CHAT_PASS = process.env.CHAT_PASS;
const CHAT_ROOM = (process.env.CHAT_ROOM || "روم اهل الانـــبار").trim();
const TARGET_USER_ID = process.env.CHAT_USER_ID || "1948071";

let status = "starting";
let lastJoinedAt = null;
let lastSeenInRoomAt = null;
let lastDiag = {
  url: "",
  title: "",
  logged: null,
  userId: null,
  userRoom: null,
  curPage: "",
  roomTitle: "",
  userPresentInList: false,
  hasPasswordInput: false,
  inRoom: false,
  lastError: null
};

let browser;
let page;

process.on("unhandledRejection", (err) => {
  lastDiag.lastError = `unhandledRejection: ${err && err.message ? err.message : String(err)}`;
  console.error(lastDiag.lastError);
});

process.on("uncaughtException", (err) => {
  lastDiag.lastError = `uncaughtException: ${err && err.message ? err.message : String(err)}`;
  console.error(lastDiag.lastError);
});

app.get("/", (req, res) => {
  res.status(200).json({
    ok: true,
    status,
    room: CHAT_ROOM,
    inRoom: lastDiag.inRoom,
    logged: lastDiag.logged,
    lastJoinedAt,
    lastSeenInRoomAt,
    time: new Date().toISOString()
  });
});

app.get("/status-detail", (req, res) => {
  res.status(200).json({
    ok: true,
    status,
    room: CHAT_ROOM,
    lastJoinedAt,
    lastSeenInRoomAt,
    diag: lastDiag,
    time: new Date().toISOString()
  });
});

async function readSessionState(targetPage) {
  return targetPage
    .evaluate(({ expectedRoom, targetId }) => {
      const title = (document.title || "").trim();
      const bodyText = (document.body && document.body.innerText) || "";
      const loggedVal = typeof window.logged !== "undefined" ? Number(window.logged) : null;
      const userIdVal = typeof window.user_id !== "undefined" ? String(window.user_id) : null;
      const userRoomVal = typeof window.user_room !== "undefined" ? String(window.user_room) : null;
      const curPageVal = typeof window.curPage !== "undefined" ? String(window.curPage) : "";
      const roomTitleVal = typeof window.roomTitle !== "undefined" ? String(window.roomTitle).trim() : "";
      const hasPasswordInput = Boolean(document.querySelector('input[type="password"]'));
      const userPresentInList = Boolean(targetId && document.querySelector(`[data-id="${targetId}"]`));
      const hasLogsContainer = Boolean(document.querySelector("#chat_logs_container"));

      const roomMatched =
        (expectedRoom && (title.includes(expectedRoom) || roomTitleVal.includes(expectedRoom))) ||
        bodyText.includes("اهلا بكم في روم الانبار") ||
        hasLogsContainer;

      return {
        url: location.href,
        title,
        logged: loggedVal,
        userId: userIdVal,
        userRoom: userRoomVal,
        curPage: curPageVal,
        roomTitle: roomTitleVal,
        userPresentInList,
        hasPasswordInput,
        inRoom: loggedVal === 1 && !hasPasswordInput && (curPageVal === "chat" || roomMatched)
      };
    }, { expectedRoom: CHAT_ROOM, targetId: TARGET_USER_ID })
    .catch(() => ({
      url: "",
      title: "",
      logged: null,
      userId: null,
      userRoom: null,
      curPage: "",
      roomTitle: "",
      userPresentInList: false,
      hasPasswordInput: false,
      inRoom: false
    }));
}

async function startBot() {
  try {
    status = "launching_browser";
    browser = await chromium.launch({
      headless: true,
      args: [
        "--no-sandbox",
        "--disable-setuid-sandbox",
        "--disable-dev-shm-usage",
        "--disable-gpu",
        "--no-zygote",
        "--mute-audio",
        "--disable-background-networking",
        "--disable-extensions",
        '--js-flags="--max-old-space-size=256"'
      ]
    });

    browser.on("disconnected", () => {
      lastDiag.lastError = "browser_disconnected";
      status = "browser_disconnected_retrying";
    });

    const context = await browser.newContext({
      viewport: { width: 1024, height: 600 },
      locale: "ar-IQ"
    });
    page = await context.newPage();
    page.setDefaultTimeout(25000);

    await page.route("**/*", (route) => {
      const req = route.request();
      const type = req.resourceType();
      const url = req.url();
      if (
        type === "image" ||
        type === "media" ||
        type === "font" ||
        type === "stylesheet" ||
        /zeno\.fm|jitsi|voice_rooms/i.test(url)
      ) {
        return route.abort().catch(() => {});
      }
      return route.continue().catch(() => {});
    });

    while (true) {
      try {
        status = "opening_site";
        await page.goto(CHAT_URL, { waitUntil: "domcontentloaded", timeout: 60000 });
        await page.waitForTimeout(5000);

        let state = await readSessionState(page);
        lastDiag = { ...lastDiag, ...state, lastError: null };

        if (state.logged !== 1 || state.hasPasswordInput) {
          const memberBtn = page.getByText(/دخول بعضوية/i).first();
          if (await memberBtn.isVisible().catch(() => false)) {
            await memberBtn.click();
            await page.waitForTimeout(2000);
          }

          status = "logging_in";
          const userInput = page.locator('input[type="text"], input[name*="user" i], input[name*="name" i]').first();
          const passInput = page.locator('input[type="password"]').first();

          if (await userInput.isVisible().catch(() => false)) await userInput.fill(CHAT_USER);
          if (await passInput.isVisible().catch(() => false)) {
            await passInput.fill(CHAT_PASS);
            await passInput.press("Enter");
            await page.waitForTimeout(7000);
          }
          state = await readSessionState(page);
        }

        status = "joining_room";
        if (!state.inRoom && CHAT_ROOM) {
          const roomEl = page.getByText(CHAT_ROOM, { exact: false }).first();
          if (await roomEl.isVisible().catch(() => false)) {
            await roomEl.click();
            await page.waitForTimeout(5000);
          }
          state = await readSessionState(page);
        }

        lastDiag = { ...lastDiag, ...state, lastError: null };

        if (!state.inRoom) {
          status = "not_in_room_retrying";
          await page.waitForTimeout(60000);
          continue;
        }

        const nowIso = new Date().toISOString();
        if (!lastJoinedAt) lastJoinedAt = nowIso;
        lastSeenInRoomAt = nowIso;
        status = "watching";

        while (true) {
          await page.waitForTimeout(45000);
          state = await readSessionState(page);
          lastDiag = { ...lastDiag, ...state, lastError: null };
          if (!state.inRoom) {
            lastJoinedAt = null;
            status = "kicked_or_logged_out_waiting";
            await page.waitForTimeout(60000);
            break;
          }
          lastSeenInRoomAt = new Date().toISOString();
        }
      } catch (loopErr) {
        lastJoinedAt = null;
        lastDiag.lastError = loopErr.message;
        status = `error_retrying: ${loopErr.message}`;
        await page.waitForTimeout(75000);
      }
    }
  } catch (err) {
    lastJoinedAt = null;
    lastDiag.lastError = err.message;
    status = `fatal: ${err.message}`;
    if (browser) await browser.close().catch(() => {});
    setTimeout(startBot, 90000);
  }
}

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
  if (CHAT_USER && CHAT_PASS) {
    startBot();
  } else {
    status = "missing_env_vars";
  }
});
