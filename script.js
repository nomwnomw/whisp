const SUPABASE_URL = "https://doeuexvhsowflbberkwt.supabase.co";
const SUPABASE_ANON_KEY =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImRvZXVleHZoc293ZmxiYmVya3d0Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTY0NjY0NjUsImV4cCI6MjExMjA0MjQ2NX0.yQejXgJcjvjiDPXLCSj8zbA5IDS92HnGOmWB51mvdv8";

import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm";
const sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

const $ = (id) => document.getElementById(id);
const addMsg = (text, mine, meta, ts) => {
  const d = document.createElement("div");
  d.className = "msg" + (mine ? " me" : "");
  const m = document.createElement("span");
  m.className = "meta";
  m.textContent = meta;
  d.appendChild(m);
  d.appendChild(document.createTextNode(text));
  d.dataset.ts = ts || "";
  $("log").appendChild(d);
  $("log").scrollTop = 1e9;
};
const sys = (text) => {
  const d = document.createElement("div");
  d.className = "sys";
  d.textContent = text;
  $("log").appendChild(d);
  $("log").scrollTop = 1e9;
};
const fmt = (ts) =>
  ts
    ? new Date(ts).toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "";

// ── crypto ─────────────────────────────────────────────────────────
const b64u = (buf) =>
  btoa(String.fromCharCode(...new Uint8Array(buf)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
const unb64u = (s) =>
  Uint8Array.from(atob(s.replaceAll("-", "+").replaceAll("_", "/")), (c) =>
    c.charCodeAt(0),
  );

async function deriveKey(secretStr) {
  const raw = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secretStr),
    "HKDF",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: new Uint8Array(0),
      info: new TextEncoder().encode("whisp-v1"),
    },
    raw,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}
const encrypt = async (key, text) => {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    new TextEncoder().encode(text),
  );
  return b64u(iv) + "." + b64u(ct);
};
const decrypt = async (key, blob) => {
  const [iv, ct] = blob.split(".");
  const pt = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: unb64u(iv) },
    key,
    unb64u(ct),
  );
  return new TextDecoder().decode(pt);
};

// ── router ─────────────────────────────────────────────────────────
function route() {
  const hash = location.hash || "#/room";
  if (hash.startsWith("#/chat")) {
    $("roomPage").classList.remove("active");
    $("chatPage").classList.add("active");
    $("navChat").classList.add("on");
    $("navRoom").classList.remove("on");
    $("input").focus();
  } else {
    $("chatPage").classList.remove("active");
    $("roomPage").classList.add("active");
    $("navRoom").classList.add("on");
    $("navChat").classList.remove("on");
  }
}
addEventListener("hashchange", route);

// ── session ────────────────────────────────────────────────────────
let channel = null,
  key = null,
  me = null,
  topic = null;

function leave() {
  if (channel) sb.removeChannel(channel);
}
function gotoChat() {
  location.hash = "#/chat";
}

function destroyLocal(msg) {
  leave();
  channel = null;
  key = null;
  me = null;
  topic = null;
  sessionStorage.removeItem("whisp");
  history.replaceState(null, "", location.pathname + "#/room");
  $("log").innerHTML = "";
  $("roomLabel").textContent = "···";
  $("codeInput").value = "";
  $("confirmKill").classList.remove("open");
  route();
  if (msg) setTimeout(() => sys(msg), 50);
}

async function startRoom(code, isNew) {
  let secret;
  if (isNew) {
    secret = b64u(crypto.getRandomValues(new Uint8Array(16)));
    code = "room-" + secret;
  } else {
    code = code.trim();
    secret = code.startsWith("room-") ? code.slice(5) : code;
  }

  key = await deriveKey(secret);
  me = crypto.randomUUID();
  topic = code;

  // 1) replay stored history (encrypted rows from the table)
  $("log").innerHTML = "";
  const { data: history, error } = await sb
    .from("whisp_messages")
    .select("cipher, sender, created_at")
    .eq("topic", topic)
    .order("created_at");
  if (error) {
    sys("(couldn't load history — check the table setup)");
  } else if (history && history.length) {
    sys(
      `${history.length} message${history.length > 1 ? "s" : ""} waiting from before…`,
    );
    for (const row of history) {
      try {
        const text = await decrypt(key, row.cipher);
        addMsg(
          text,
          row.sender === me,
          row.sender === me
            ? "you · " + fmt(row.created_at)
            : (row.sender?.slice(0, 5) || "anon") + " · " + fmt(row.created_at),
          row.created_at,
        );
      } catch {
        /* skip undecryptable */
      }
    }
  }

  // 2) live channel
  leave();
  channel = sb.channel(topic, { config: { broadcast: { self: false } } });

  channel
    .on("broadcast", { event: "msg" }, async ({ payload }) => {
      try {
        const text = await decrypt(key, payload.c);
        addMsg(
          text,
          payload.id === me,
          payload.id === me ? "" : payload.name || "anon",
        );
      } catch {
        /* wrong key */
      }
    })

    .on("broadcast", { event: "kill" }, ({ payload }) => {
      destroyLocal(
        payload.by === me
          ? "room closed — transcript wiped everywhere"
          : `room closed by ${payload.name || "another device"} — transcript wiped`,
      );
    })

    .on("presence", { event: "sync" }, () => {
      const n = Object.keys(channel.presenceState()).length;
      sys(`${n} device${n > 1 ? "s" : ""} present`);
    })
    .subscribe(async (status) => {
      if (status === "SUBSCRIBED") {
        channel.track({ id: me });
        $("roomLabel").textContent =
          code.length > 18 ? code.slice(0, 18) + "…" : code;
        sys(
          history && history.length
            ? "history restored — you're live"
            : isNew
              ? "room opened — share the code or link"
              : "joined room",
        );
        gotoChat();
      }
    });
}

// ── wiring ─────────────────────────────────────────────────────────
$("newBtn").onclick = () => startRoom(null, true);

function tryJoin() {
  const c = $("codeInput").value;
  if (!c.trim()) return;
  startRoom(c, false);
}
$("joinBtn").onclick = tryJoin;
$("codeInput").onkeydown = (e) => {
  if (e.key === "Enter") tryJoin();
};

async function send() {
  const t = $("input").value.trim();
  if (!t || !channel) return;

  const c = await encrypt(key, t);
  const created = new Date().toISOString();

  // store ciphertext so future joiners can read it
  sb.from("whisp_messages")
    .insert({ topic, cipher: c, sender: me, created_at: created })
    .then();

  channel.send({
    type: "broadcast",
    event: "msg",
    payload: { c, id: me, name: me.slice(0, 5) },
  });
  addMsg(t, true);
  $("input").value = "";
  $("input").style.height = "auto";
  $("input").focus();
}
$("send").onclick = send;
$("input").onkeydown = (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    send();
  }
};
$("input").oninput = () => {
  $("input").style.height = "auto";
  $("input").style.height = Math.min($("input").scrollHeight, 96) + "px";
};

$("roomLabel").onclick = () => {
  const secretCode = sessionStorage.getItem("whisp");
  navigator.clipboard
    .writeText(
      location.origin +
        location.pathname +
        "#/chat?r=" +
        encodeURIComponent(secretCode),
    )
    .then(() => sys("invite link copied"));
};

// ── close room ─────────────────────────────────────────────────────
$("killBtn").onclick = () => $("confirmKill").classList.add("open");
$("killCancel").onclick = () => $("confirmKill").classList.remove("open");

$("killYes").onclick = async () => {
  if (!channel) return;
  await sb.from("whisp_messages").delete().eq("topic", topic); // wipe server rows
  channel.send({
    type: "broadcast",
    event: "kill",
    payload: { by: me, name: me.slice(0, 5) },
  });
  destroyLocal("room closed — transcript wiped");
};

// deep-link join: #/chat?r=<code>
const m = location.hash.match(/[?&]r=([^&]+)/);
if (m) {
  const code = decodeURIComponent(m[1]);
  sessionStorage.setItem("whisp", code);
  startRoom(code, false);
}

route();
