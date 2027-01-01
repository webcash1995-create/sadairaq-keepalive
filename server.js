
"use strict";

process.env.PLAYWRIGHT_BROWSERS_PATH ||= "0";

const fs = require("node:fs");
const express = require("express");
const { chromium } = require("playwright");

const app = express();

const config = {
  url: "https://www.sadairaqchat.com/chat/",
  user: process.env.CHAT_USER,
  pass: process.env.CHAT_PASS,
  userId: process.env.CHAT_USER_ID || "1948071",
  roomId: process.env.CHAT_ROOM_ID || "65",
  room: process.env.CHAT_ROOM || "روم اهل الانـــبار",
  port: Number(process.env.PORT || 3000),
  pollMs: 30000,
  staleMs: 120000,
  maxLoginAttempts: 2
};

const origin = new URL(config.url).origin;

let browser = null;
let page = null;
let stopping = false;

let status = "starting";
let errorCode = null;
let lastNetworkAt = 0;
let lastCheckAt = null;
let lastSeenInRoomAt = null;
let joinedAt = null;

let loginAttempts = 0;
let siteRestriction = false;
let challengePage = false;
let retryCount = 0;
let liveRoom = false;

const wait = ms =>
  new Promise(resolve => setTimeout(resolve, ms));

// ========================================
// URL validation
// ========================================

function isSiteUrl(value) {
  try {
    return new URL(value).origin === origin;
  } catch {
    return false;
  }
}

// ========================================
// Status management
// ========================================

function change(next, error = null) {
  if (status !== next || errorCode !== error) {
    console.log("[KEEPALIVE]", next, error || "");
  }

  status = next;
  errorCode = error;

  if (next !== "watching") {
    liveRoom = false;
    joinedAt = null;
  }
}

// ========================================
// Container memory
// ========================================

function containerMemory() {
  const paths = [
    "/sys/fs/cgroup/memory.current",
    "/sys/fs/cgroup/memory/memory.usage_in_bytes"
  ];

  for (const path of paths) {
    try {
      const value = Number(
        fs.readFileSync(path, "utf8").trim()
      );

      if (Number.isFinite(value) && value > 0) {
        return Math.round(value / 1048576);
      }
    } catch {}
  }

  return null;
}

// ========================================
// Diagnostics
// ========================================

function diagnostic() {
  return {
    ok: true,
    status,

    inRoom:
      status === "watching" &&
      liveRoom &&
      Boolean(lastCheckAt) &&
      Date.now() - Date.parse(lastCheckAt) <
        config.pollMs * 2 &&
      Date.now() - lastNetworkAt < config.staleMs,

    lastCheckAt,
    lastSeenInRoomAt,
    joinedAt,

    lastNetworkAt: lastNetworkAt
      ? new Date(lastNetworkAt).toISOString()
      : null,

    browserConnected: Boolean(
      browser && browser.isConnected()
    ),

    memory: {
      nodeRssMB: Math.round(
        process.memoryUsage().rss / 1048576
      ),
      containerMB: containerMemory()
    },

    errorCode
  };
}

// ========================================
// HTTP server
// ========================================

app.disable("x-powered-by");

app.get("/", (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json(diagnostic());
});

app.get("/status-detail", (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json(diagnostic());
});

app.get("/health", (req, res) => {
  res.status(200).json({ ok: true });
});

// ========================================
// Session verification
// ========================================

function classifySession(state) {
  if (state.challenge) {
    return "paused_verification_required";
  }

  if (state.restricted) {
    return "paused_site_restriction";
  }

  if (!state.onSite) {
    return "unexpected_page";
  }

  if (state.logged !== 1) {
    return "not_logged_in";
  }

  if (
    String(state.userId) !==
    String(config.userId)
  ) {
    return "paused_wrong_account";
  }

  if (
    state.curPage !== "chat" ||
    !state.chatVisible
  ) {
    return "logged_in_waiting_room";
  }

  if (
    String(state.roomId) !==
    String(config.roomId)
  ) {
    return "other_room";
  }

  return "in_room";
}

// ========================================
// Inspect current webpage
// ========================================

async function inspect() {
  if (!page || page.isClosed()) {
    throw new Error("page_closed");
  }

  const state = await page.evaluate(() => {
    const visible = selector =>
      Array.from(document.querySelectorAll(selector))
        .some(el =>
          Boolean(
            el.offsetWidth ||
            el.offsetHeight ||
            el.getClientRects().length
          )
        );

    const title = document.title || "";

    const challenge =
      /just a moment|attention required|verify you are human/i
        .test(title) ||
      visible(
        "#challenge-form, " +
        "#cf-challenge-running, " +
        ".cf-challenge, " +
        "iframe[src*='challenges.cloudflare.com'], " +
        "iframe[src*='recaptcha'], " +
        "iframe[src*='hcaptcha']"
      );

    const alerts = Array.from(
      document.querySelectorAll(
        "#top_notify, " +
        "#small_modal_content, " +
        "#large_modal_content, " +
        "#over_modal_content, " +
        "[role='alert']"
      )
    )
      .filter(el => el.getClientRects().length)
      .map(el => el.innerText || "")
      .join(" ");

    const restricted =
      /تم طردك|لقد تم طردك|تم حجبك|تم حظرك|حسابك محظور|حسابك موقوف|تم منعك من الدخول/i
        .test(alerts);

    return {
      challenge,
      restricted,
      logged: Number(window.logged ?? 0),
      userId: String(window.user_id ?? ""),
      curPage: String(window.curPage ?? ""),
      roomId: String(window.user_room ?? ""),
      chatVisible: visible("#chat_logs_container")
    };
  });

  state.onSite = isSiteUrl(page.url());
  state.challenge ||= challengePage;
  state.restricted ||= siteRestriction;

  lastCheckAt = new Date().toISOString();

  return classifySession(state);
}

// ========================================
// Browser cleanup
// ========================================

async function cleanup() {
  const oldBrowser = browser;

  browser = null;
  page = null;

  if (oldBrowser) {
    await oldBrowser.close().catch(() => {});
  }
}

// ========================================
// Browser startup
// ========================================

async function openBrowser() {
  change("launching_browser");

  lastNetworkAt = 0;
  siteRestriction = false;
  challengePage = false;

  browser = await chromium.launch({
    headless: true,
    args: [
      "--disable-dev-shm-usage",
      "--mute-audio"
    ]
  });

  browser.on("disconnected", () => {
    if (
      !stopping &&
      browser &&
      !status.startsWith("paused_")
    ) {
      change("browser_disconnected");
    }
  });

  const context = await browser.newContext({
    viewport: {
      width: 800,
      height: 600
    },
    locale: "ar-IQ",
    acceptDownloads: false
  });

  page = await context.newPage();

  page.setDefaultTimeout(15000);

  // Reduce unnecessary resource usage.

  await page.route("**/*", async route => {
    const type = route.request().resourceType();

    if (["image", "media", "font"].includes(type)) {
      await route.abort().catch(() => {});
    } else {
      await route.continue().catch(() => {});
    }
  });

  // Observe HTTP responses.

  page.on("response", response => {
    if (!isSiteUrl(response.url())) return;

    const code = response.status();
    const type = response.request().resourceType();

    if (
      type === "document" &&
      [401, 403, 429].includes(code)
    ) {
      siteRestriction = true;
    }

    if (
      response.headers()["cf-mitigated"] ===
      "challenge"
    ) {
      challengePage = true;
    }

    if (
      code >= 200 &&
      code < 300 &&
      ["xhr", "fetch"].includes(type)
    ) {
      lastNetworkAt = Date.now();
    }
  });

  // Observe legitimate incoming WebSocket traffic.

  page.on("websocket", socket => {
    try {
      const wsUrl = new URL(socket.url());

      if (
        wsUrl.hostname !==
        new URL(config.url).hostname
      ) {
        return;
      }

      socket.on("framereceived", () => {
        lastNetworkAt = Date.now();
      });
    } catch {}
  });

  // Open the chat and record diagnostics.

  change("opening_site");

  let response;

  try {
    response = await page.goto(config.url, {
      waitUntil: "domcontentloaded",
      timeout: 60000
    });
  } catch (err) {
    console.log("[NAVIGATION-ERROR]", err.name);
    throw err;
  }

  await wait(2500);

  const sessionState = await inspect();

  console.log(
    "[CONNECTION-DIAGNOSTIC]",
    JSON.stringify({
      httpStatus: response
        ? response.status()
        : null,

      cloudflareChallenge: challengePage,

      siteRestriction: siteRestriction,

      pageTitle:
        (await page.title()).slice(0, 120),

      sameOrigin: isSiteUrl(page.url()),

      browserConnected: browser.isConnected(),

      sessionState: sessionState
    })
  );
}

// ========================================
// Automatic login
// ========================================

async function login() {
  if (
    loginAttempts >= config.maxLoginAttempts
  ) {
    return "paused_login_attempt_limit";
  }

  const member = process.env.CHAT_MEMBER_SELECTOR
    ? page.locator(
        process.env.CHAT_MEMBER_SELECTOR
      ).first()
    : page.getByText(
        /دخول بعضوية|تسجيل الدخول بعضوية/i
      ).first();

  if (
    await member.isVisible().catch(() => false)
  ) {
    await member.click();
    await wait(800);
  }

  const pass = page.locator(
    process.env.CHAT_PASS_SELECTOR ||
    'input[type="password"]:visible'
  ).first();

  if (
    !await pass.isVisible().catch(() => false)
  ) {
    return "login_form_not_found";
  }

  let user;

  if (process.env.CHAT_USER_SELECTOR) {
    user = page.locator(
      process.env.CHAT_USER_SELECTOR
    ).first();
  } else {
    const candidates = page.locator(
      "#user_username:visible, " +
      "#login_username:visible, " +
      'input[autocomplete="username"]:visible, ' +
      'input[name="username"]:visible, ' +
      'input[name="user"]:visible, ' +
      'input[name="email"]:visible'
    );

    if (await candidates.count() === 1) {
      user = candidates.first();
    } else {
      const textInputs = page.locator(
        'input[type="text"]:visible, ' +
        'input[type="email"]:visible'
      );

      if (await textInputs.count() === 1) {
        user = textInputs.first();
      }
    }
  }

  if (
    !user ||
    !await user.isVisible().catch(() => false)
  ) {
    return "login_form_not_found";
  }

  // Never enter credentials on another website.

  if (!isSiteUrl(page.url())) {
    return "unexpected_page";
  }

  const before = await inspect();

  if (before.startsWith("paused_")) {
    return before;
  }

  if (before !== "not_logged_in") {
    return before;
  }

  change("logging_in");

  await user.fill(config.user);
  await pass.fill(config.pass);

  loginAttempts++;

  if (process.env.CHAT_LOGIN_SELECTOR) {
    await page.locator(
      process.env.CHAT_LOGIN_SELECTOR
    ).first().click();
  } else {
    const submit = page.locator(
      'button[type="submit"]:visible, ' +
      'input[type="submit"]:visible'
    );

    if (await submit.count() === 1) {
      await submit.first().click();
    } else {
      await pass.press("Enter");
    }
  }

  await wait(3000);

  for (let i = 0; i < 6 && !stopping; i++) {
    const state = await inspect();

    if (state !== "not_logged_in") {
      return state;
    }

    await wait(2000);
  }

  return "login_not_confirmed";
}

// ========================================
// Join the selected room
// ========================================

async function joinRoom() {
  change("joining_room");

  const room = process.env.CHAT_ROOM_SELECTOR
    ? page.locator(process.env.CHAT_ROOM_SELECTOR)
    : page.getByText(config.room, {
        exact: true
      });

  if (
    await room.count() !== 1 ||
    !await room.first().isVisible()
  ) {
    return "room_control_not_found";
  }

  await room.first().click();

  for (let i = 0; i < 6 && !stopping; i++) {
    await wait(2000);

    const outcome = await inspect();

    if (
      outcome === "in_room" ||
      outcome.startsWith("paused_")
    ) {
      return outcome;
    }
  }

  return "room_not_confirmed";
}

// ========================================
// Main keepalive loop
// ========================================

async function startBot() {
  if (
    !config.user ||
    !config.pass ||
    !/^\d+$/.test(config.userId) ||
    !/^\d+$/.test(config.roomId)
  ) {
    change("missing_or_invalid_env_vars");
    return;
  }

  while (!stopping) {
    let outcome;

    try {
      await openBrowser();

      outcome = await inspect();

      if (outcome === "not_logged_in") {
        outcome = await login();
      }

      if (
        outcome === "other_room" ||
        outcome === "logged_in_waiting_room"
      ) {
        outcome = await joinRoom();
      }

      if (outcome === "in_room") {
        loginAttempts = 0;

        let lastKnownLive = Date.now();

        while (!stopping) {
          const current = await inspect();

          if (current !== "in_room") {
            outcome = current;
            break;
          }

          const now = Date.now();

          const networkFresh =
            lastNetworkAt > 0 &&
            now - lastNetworkAt <
              config.staleMs;

          if (networkFresh) {
            change("watching");

            liveRoom = true;

            joinedAt ||=
              new Date().toISOString();

            lastSeenInRoomAt =
              new Date().toISOString();

            lastKnownLive = now;
            retryCount = 0;
          } else {
            change(
              "room_visible_waiting_for_network"
            );

            if (
              now - lastKnownLive >
              config.staleMs
            ) {
              outcome = "network_stale_retrying";
              break;
            }
          }

          console.log(
            "[MEMORY]",
            JSON.stringify(diagnostic().memory)
          );

          await wait(config.pollMs);
        }
      }
    } catch {
      outcome = "technical_retry";
    } finally {
      await cleanup();
    }

    if (stopping) break;

    // Stop when security verification, restrictions,
    // or unknown login interfaces require manual review.

    if (
      outcome?.startsWith("paused_") ||
      outcome === "unexpected_page" ||
      outcome === "login_form_not_found" ||
      outcome === "room_control_not_found" ||
      outcome === "room_not_confirmed"
    ) {
      change(
        outcome.startsWith("paused_")
          ? outcome
          : "paused_manual_check",
        outcome
      );

      break;
    }

    if (
      outcome === "login_not_confirmed" &&
      loginAttempts >= config.maxLoginAttempts
    ) {
      change(
        "paused_login_attempt_limit",
        "login_not_confirmed"
      );

      break;
    }

    // Retry only technical interruptions.

    change(
      "retry_wait",
      outcome || "technical_retry"
    );

    const delay = Math.min(
      300000,
      30000 * 2 ** Math.min(retryCount++, 4)
    );

    await wait(delay);
  }
}

// ========================================
// Start HTTP monitoring service
// ========================================

const server = app.listen(
  config.port,
  "0.0.0.0",
  () => {
    console.log(
      "Keepalive monitor listening on port",
      config.port
    );

    startBot().catch(() => {
      change("fatal_startup_error");
    });
  }
);

// ========================================
// Graceful shutdown
// ========================================

async function shutdown() {
  if (stopping) return;

  stopping = true;

  change("stopping");

  await cleanup();

  server.close(() => process.exit(0));

  setTimeout(
    () => process.exit(0),
    5000
  ).unref();
}

process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
