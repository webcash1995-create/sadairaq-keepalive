const express = require("express");
const { chromium } = require("playwright");

const app = express();
const PORT = process.env.PORT || 3000;

const CHAT_URL = "https://www.sadairaqchat.com/chat/";
const CHAT_USER = process.env.CHAT_USER;
const CHAT_PASS = process.env.CHAT_PASS;
const CHAT_ROOM = process.env.CHAT_ROOM || "روم اهل الانـــبار";

let status = "starting";
let browser;
let page;

app.get("/", (req, res) => {
  res.status(200).json({ ok: true, status, room: CHAT_ROOM, time: new Date().toISOString() });
});

async function startBot() {
  try {
    status = "launching_browser";
    browser = await chromium.launch({
      headless: true,
      args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage"]
    });

    const context = await browser.newContext({
      viewport: { width: 1280, height: 720 }
    });
    page = await context.newPage();

    while (true) {
      try {
        status = "opening_site";
        await page.goto(CHAT_URL, { waitUntil: "domcontentloaded", timeout: 60000 });
        await page.waitForTimeout(3000);

        // الضغط على زر دخول بعضوية إذا ظهر
        const memberBtn = page.getByText(/دخول بعضوية/i).first();
        if (await memberBtn.isVisible().catch(() => false)) {
          await memberBtn.click();
          await page.waitForTimeout(2000);
        }

        // إدخال الاسم وكلمة المرور
        status = "logging_in";
        const userInput = page.locator('input[type="text"], input[name*="user" i], input[name*="name" i]').first();
        const passInput = page.locator('input[type="password"]').first();

        if (await userInput.isVisible().catch(() => false)) {
          await userInput.fill(CHAT_USER);
        }
        if (await passInput.isVisible().catch(() => false)) {
          await passInput.fill(CHAT_PASS);
          await passInput.press("Enter");
          await page.waitForTimeout(5000);
        }

        // محاولة اختيار الغرفة المطلوبة
        status = "joining_room";
        const roomEl = page.getByText(CHAT_ROOM, { exact: false }).first();
        if (await roomEl.isVisible().catch(() => false)) {
          await roomEl.click();
          await page.waitForTimeout(3000);
        }

        status = "watching";
        // مراقبة الصفحة كل 30 ثانية للتأكد من عدم الطرد أو فصل الجلسة
        while (true) {
          await page.waitForTimeout(30000);
          const bodyText = await page.textContent("body").catch(() => "");
          const kicked =
            /تم طردك|تم حجبك|انقطع الاتصال|دخول بعضوية/i.test(bodyText || "");

          if (kicked) {
            status = "kicked_or_logged_out_waiting";
            await page.waitForTimeout(60000); // انتظار دقيقة لتجنب الحظر المتكرر
            break;
          }
        }
      } catch (loopErr) {
        status = `error_retrying: ${loopErr.message}`;
        await page.waitForTimeout(60000);
      }
    }
  } catch (err) {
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
