const axios = require("axios");
const fs = require("fs-extra");
const path = require("path");

// ───────────── CONFIG ─────────────
// API base list: remote config first, then fallbacks. Add your own working API at the top if needed.
const API_CONFIG_URL =
  "https://raw.githubusercontent.com/xalmandevv/xalmanx210/refs/heads/main/apis.json";
const API_KEY_NAME = "xalman-hub";
const FALLBACK_BASES = ["https://xalman-apis.vercel.app"];

const ITEMS_PER_PAGE = 8;
const CACHE_DIR = path.join(__dirname, "cache");
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36";

fs.ensureDirSync(CACHE_DIR);

// ───────────── HELPERS ─────────────
let remoteBase = null;

async function getBases() {
  const bases = [];
  try {
    if (!remoteBase) {
      const { data } = await axios.get(API_CONFIG_URL, { timeout: 10000 });
      if (typeof data?.[API_KEY_NAME] === "string" && data[API_KEY_NAME].trim())
        remoteBase = data[API_KEY_NAME].trim().replace(/\/+$/, "");
    }
  } catch (e) {
    console.error("[album] apis.json load failed:", e.message);
  }
  if (remoteBase) bases.push(remoteBase);
  for (const b of FALLBACK_BASES) if (!bases.includes(b)) bases.push(b);
  return bases;
}

// Try every base until one answers. Remembers the one that worked.
async function apiGet(query = "") {
  let lastErr;
  for (const base of await getBases()) {
    try {
      const res = await axios.get(`${base}/api/category${query}`, {
        timeout: 20000,
        headers: { "User-Agent": UA }
      });
      return res.data;
    } catch (e) {
      lastErr = e;
      console.error(`[album] ${base} failed:`, e.message);
      if (base === remoteBase) remoteBase = null; // re-fetch config next time
    }
  }
  throw lastErr || new Error("No API available");
}

const fancy = (t) =>
  String(t).replace(/[a-z]/g, (c) =>
    String.fromCodePoint(0x1d400 + c.charCodeAt(0) - 97)
  );
const numStyle = (n) =>
  String(n).replace(/[0-9]/g, (d) => String.fromCodePoint(0x1d7ec + Number(d)));

function buildMenu(categories, page, totalPages, full) {
  const start = (page - 1) * ITEMS_PER_PAGE;
  const list = categories.slice(start, start + ITEMS_PER_PAGE);
  let text = `✨ ─── ✦ 𝐀𝐋𝐁𝐔𝐌 ✦ ─── ✨\n\n`;
  list.forEach((cat, i) => {
    text += ` ⚡ ${numStyle(i + 1)} ❯ ${fancy(String(cat).toLowerCase())}\n`;
  });
  text += `\n📊 𝐏𝐚𝐠𝐞 [ ${numStyle(page)} / ${numStyle(totalPages)} ]\n`;
  text += `─────────────────────\n`;
  text += full
    ? `↩️ Reply "p" = Previous\n↪️ Reply "n" = Next\n💬 Reply number to select\n`
    : `↩️ p | ↪️ n\n`;
  return text;
}

function sendMenu(message, author, categories, page, totalPages, full) {
  return new Promise((resolve) => {
    message.reply(buildMenu(categories, page, totalPages, full), (err, info) => {
      if (!err && info) {
        global.GoatBot.onReply.set(info.messageID, {
          commandName: "album",
          author,
          categories,
          page,
          totalPages,
          messageID: info.messageID
        });
      }
      resolve();
    });
  });
}

async function safeUnsend(message, id) {
  try {
    if (id) await message.unsend(id);
  } catch (_) {}
}

// ───────────── COMMAND ─────────────
module.exports = {
  config: {
    name: "album",
    aliases: ["gallery", "alb"],
    version: "12.0",
    author: "xalman",
    countDown: 5,
    role: 0,
    category: "MEDIA",
    shortDescription: "get category based video from API",
    guide: "{p}album [page]"
  },

  onStart: async function ({ message, event, args }) {
    try {
      const data = await apiGet();
      const categories = data?.categories || data?.available_categories;

      if (!Array.isArray(categories) || !categories.length)
        return message.reply("⚠️ No categories found in API.");

      const totalPages = Math.ceil(categories.length / ITEMS_PER_PAGE);
      let page = parseInt(args[0]) || 1;
      page = Math.min(Math.max(page, 1), totalPages);

      return sendMenu(message, event.senderID, categories, page, totalPages, true);
    } catch (err) {
      console.error("[album] onStart error:", err);
      return message.reply(
        `⚠️ API Connection Error!\n${err?.response?.status ? "HTTP " + err.response.status : err.message}`
      );
    }
  },

  onReply: async function ({ message, event, Reply }) {
    const { author, categories, page, totalPages, messageID } = Reply;
    if (event.senderID !== author) return;

    const input = String(event.body || "").trim().toLowerCase();

    // page navigation
    if (input === "n" || input === "p") {
      let newPage = page;
      if (input === "n" && page < totalPages) newPage++;
      if (input === "p" && page > 1) newPage--;
      await safeUnsend(message, messageID);
      return sendMenu(message, author, categories, newPage, totalPages, false);
    }

    const current = categories.slice(
      (page - 1) * ITEMS_PER_PAGE,
      (page - 1) * ITEMS_PER_PAGE + ITEMS_PER_PAGE
    );
    const pick = parseInt(input);
    if (isNaN(pick) || pick < 1 || pick > current.length)
      return message.reply("🔢 Invalid");

    const category = current[pick - 1];
    await safeUnsend(message, messageID);

    let wait;
    let filePath;
    try {
      wait = await message.reply(`🌀 Streaming ${String(category).toUpperCase()}...`);

      const data = await apiGet(`?name=${encodeURIComponent(category)}`);
      const mediaUrl = data?.data || data?.url;
      if (!mediaUrl || typeof mediaUrl !== "string") {
        await safeUnsend(message, wait?.messageID);
        return message.reply("❌ Not found");
      }

      const extMatch = mediaUrl.split("?")[0].match(/\.([a-z0-9]{2,4})$/i);
      const ext = extMatch ? extMatch[1].toLowerCase() : "mp4";
      filePath = path.join(CACHE_DIR, `album_${Date.now()}.${ext}`);

      const response = await axios.get(mediaUrl, {
        responseType: "stream",
        timeout: 60000,
        headers: { "User-Agent": UA }
      });

      await new Promise((resolve, reject) => {
        const writer = fs.createWriteStream(filePath);
        response.data.pipe(writer);
        writer.on("finish", resolve);
        writer.on("error", reject);
        response.data.on("error", reject);
      });

      await safeUnsend(message, wait?.messageID);

      await message.reply({
        body: `🎬 𝐀𝐋𝐁𝐔𝐌\n💎 ${String(category).toUpperCase()}`,
        attachment: fs.createReadStream(filePath)
      });
    } catch (err) {
      console.error("[album] stream error:", err);
      await safeUnsend(message, wait?.messageID);
      return message.reply(`⚠️ Stream Failed\n${err.message}`);
    } finally {
      if (filePath) fs.remove(filePath).catch(() => {});
    }
  }
};
