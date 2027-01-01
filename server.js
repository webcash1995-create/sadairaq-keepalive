process.env.PLAYWRIGHT_BROWSERS_PATH = process.env.PLAYWRIGHT_BROWSERS_PATH || "0";

const express = require("express");
const { chromium } = require("playwright");

const app = express();
const PORT = process.env.PORT || 3000;

const CHAT_URL = "https://www.sadairaqchat.com/chat/";
const CHAT_USER = process.env.CHAT_USER;
const CHAT_PASS = process.env.CHAT_PASS;
const CHAT_ROOM = process.env.CHAT_ROOM || "روم اهل الانـــبار";

let status = "starting";
let lastJoinedAt = null;
let lastDiag = {
  url: "",
  title: "",
  logged: null,
  userId: null,
  inRoom: false,
  lastError: null
};

let browser;
let page;

app.get("/", (req, res) => {
  res.status(200).json({
    ok: true,
    status,
    room: CHAT_ROOM,
    inRoom: lastDiag.inRoom,
    logged: lastDiag.logged,
    lastJoinedAt,
    time: new Date().toISOString()
  });
});

app.get("/status-detail", (req, res) => {
  res.status(200).json({
    ok: true,
    status,
    room: CHAT_ROOM,
    lastJoinedAt,
    diag: lastDiag,
    time: new Date().toISOString()
  });
});

async function readSessionState(targetPage) {
  return targetPage
    .evaluate((expectedRoom) => {
      const title = document.title || "";
      const bodyText = (document.body && document.body.innerText) || "";
      const loggedVal = typeof window.logged !== "undefined" ? Number(window.logged) : null;
      const userIdVal = typeof window.user_id !== "undefined" ? window.user_id : null;
      const hasPasswordInput = Boolean(document.querySelector('input[type="password"]'));
      const roomMatched =
        title.includes(expectedRoom) ||
        bodyText.includes("اهلا بكم في روم الانبار") ||
        Boolean(document.querySelector("#chat_logs_container"));

      return {
        url: location.href,
        title,
        logged: loggedVal,
        userId: userIdVal,
        hasPasswordInput,
        inRoom: loggedVal === 1 && roomMatched
      };
    }, CHAT_ROOM)
    .catch(() => ({
      url: "",
      title: "",
      logged: null,
      userId: null,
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
        "--no-zygote"
      ]
    });

    const context = await browser.newContext({
      viewport: { width: 1280, height: 720 },
      locale: "ar-IQ"
    });
    page = await context.newPage();
    page.setDefaultTimeout(25000);

    while (true) {
      try {
        status = "opening_site";
        await page.goto(CHAT_URL, { waitUntil: "domcontentloaded", timeout: 60000 });
        await page.waitForTimeout(4000);

        let state = await readSessionState(page);
        lastDiag = { ...lastDiag, ...state, lastError: null };

        // إذا لم يكن مسجلًا بعد، نفّذ خطوات الدخول
        if (state.logged !== 1 || state.hasPasswordInput) {
          const memberBtn = page.getByText(/دخول بعضوية/i).first();
          if (await memberBtn.isVisible().catch(() => false)) {
            await memberBtn.click();
            await page.waitForTimeout(2000);
          }

          status = "logging_in";
          const userInput = page
            .locator('input[type="text"], input[name*="user" i], input[name*="name" i]')
            .first();
          const passInput = page.locator('input[type="password"]').first();

          if (await userInput.isVisible().catch(() => false)) {
            await userInput.fill(CHAT_USER);
          }
          if (await passInput.isVisible().catch(() => false)) {
            await passInput.fill(CHAT_PASS);
            await passInput.press("Enter");
            await page.waitForTimeout(6000);
          }
        }

        // محاولة اختيار الغرفة إن لم تكن مفتوحة
        status = "joining_room";
        state = await readSessionState(page);
        if (!state.inRoom) {
          const roomEl = page.getByText(CHAT_ROOM, { exact: false }).first();
          if (await roomEl.isVisible().catch(() => false)) {
            await roomEl.click();
            await page.waitForTimeout(4000);
          }
        }

        state = await readSessionState(page);
        lastDiag = { ...lastDiag, ...state, lastError: null };

        if (!state.inRoom) {
          status = "not_in_room_retrying";
          await page.waitForTimeout(30000);
          continue;
        }

        lastJoinedAt = new Date().toISOString();
        status = "watching";

        // مراقبة حقيقية للجلسة والغرفة كل 30 ثانية
        while (true) {
          await page.waitForTimeout(30000);
          const bodyText = await page.textContent("body").catch(() => "");
          const kicked = /تم طردك|تم حجبك|انقطع الاتصال|دخول بعضوية/i.test(bodyText || "");
          state = await readSessionState(page);
          lastDiag = { ...lastDiag, ...state, lastError: kicked ? "kicked_text" : null };

          if (kicked || !state.inRoom) {
            status = "kicked_or_logged_out_waiting";
            await page.waitForTimeout(30000);
            break;
          }
        }
      } catch (loopErr) {
        lastDiag.lastError = loopErr.message;
        status = `error_retrying: ${loopErr.message}`;
        await page.waitForTimeout(45000);
      }
    }
  } catch (err) {
    lastDiag.lastError = err.message;
    status = `fatal: ${err.message}`;
    if (browser) await browser.close().catch(() => {});
    setTimeout(startBot, 60000);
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
