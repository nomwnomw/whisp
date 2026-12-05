# whisp // retro relay

Minimal, no-account, end-to-end-encrypted text relay between devices.
Share a room code or link — that _is_ the password. Messages are encrypted
in your browser before they ever touch the server, and any device in the
room can close it, wiping the transcript everywhere.

## How it works

- **No auth.** Creating a room generates a 128-bit secret baked into the
  link (`#/chat?r=room-…`). Possession of the code = access.
- **E2E encryption.** The AES-256-GCM key is derived from the room secret
  (HKDF, SHA-256) locally in the browser. The server only ever sees
  ciphertext blobs.
- **Persistence.** Ciphertext is stored in a Supabase table so messages
  survive between sessions — still unreadable to the server.
- **Close room.** Any participant can close the room: stored rows are
  deleted and everyone connected is ejected with their transcript wiped.
- **Transport.** Live messages go over Supabase Realtime broadcast;
  history via the Supabase REST API.

## Security: honest threat model

This tool protects against **passive observation** — the server, the
database, network sniffers, and anyone who steals a copy of the stored
rows cannot read your messages without the link.

It does **not** protect against a **malicious or compromised** Supabase,
web host, or browser environment. Known weaknesses, stated plainly:

1. **The room secret doubles as the channel name.** The same string used
   to route the Realtime channel is stored plaintext in the
   `whisp_messages.topic` column — meaning the server learns the key
   despite never receiving it over HTTPS. A malicious Supabase could
   derive the key from the topic and decrypt stored messages.
   _Planned fix:_ derive the key from a secret separate from the
   channel name.
2. **No sender verification / no identity.** Whoever holds the link can
   send as anyone in the room; recipients have no cryptographic proof of
   who said what.
3. **No forward secrecy.** One key per room for its entire life. If the
   link leaks, _all past messages_ become decryptable — unlike Signal,
   there is no ratchet.
4. **The frontend code is trusted.** Whoever serves `index.html`
   controls the JavaScript doing the encryption; a modified/hostile copy
   could exfiltrate keys or plaintext. This limitation applies to all
   browser-based crypto apps without signed/subresource-verified code.
5. **Credentials ship with the page.** The Supabase project URL and
   anon key are hardcoded in `index.html` and visible to anyone who
   views source. This is expected — the anon key is a _publishable_
   key designed for browsers — but it means strangers can use your
   Supabase quota for their own rooms. Fine for a personal toy; a
   concern if you worry about abuse or a public repo fork claiming it.
6. **Replay is possible server-side.** The server cannot forge new
   messages (GCM integrity), but could replay old ciphertext to a
   rejoining device, which the client will happily display.
7. **Live kill signals are best-effort.** Closing a room wipes stored
   rows and ejects connected devices — but a device that lost
   connectivity a moment earlier keeps its in-memory transcript until
   its tab closes.

If these don't match your threat model, use a mature tool
(Signal, SimpleX, wireguard-based tunnels, etc.) instead of this toy.

## Setup

### 1. Supabase

1. Create a project at [supabase.com](https://supabase.com) (free tier works).
2. In **Project Settings → Data API**, make sure the `public` schema is exposed.
3. In the **SQL Editor**, run:

```sql
create table public.whisp_messages (
  id         uuid primary key default gen_random_uuid(),
  topic      text   not null,
  cipher     text   not null,
  sender     uuid   not null,
  created_at timestamptz not null default now()
);

alter table public.whisp_messages enable row level security;

create policy "anon can read room messages"
on public.whisp_messages for select to anon using (true);

create policy "anon can write room messages"
on public.whisp_messages for insert to anon with check (true);

create policy "anyone can delete room messages"
on public.whisp_messages for delete to anon using (true);
```

### 2. Configure credentials

Open `index.html` and edit the two constants at the top of the module
script:

```js
const SUPABASE_URL = "https://YOUR_PROJECT.supabase.co";
const SUPABASE_ANON_KEY = "YOUR_ANON_KEY";
```

Both values are in **Supabase → Project Settings → API**. Use the
`anon / publishable` key — never the `service_role` key.

### 3. Run

The page uses ES modules and a CDN import, so **serve the folder over
HTTP** — opening the file directly via `file://` won't work:

```bash
python3 -m http.server 8000
# or: npx serve
```

Then open http://localhost:8000.

### 4. Deploy

Any static host (GitHub Pages, Netlify, Vercel, or your own server).
Just upload `index.html` and go.

## Usage

1. **Room page** → _Create a new room_ on device A.
2. Copy the invite link (click the room code in the chat header) and open
   it on device B — or paste the raw code there.
3. Chat. Messages persist until someone hits **✖ close**.

## Notes & limits

- Room codes are unguessable, but treat the link like a password —
  anyone who has it can join and read (after decryption).
- History lives server-side (as ciphertext) until the room is closed.
- Transcripts are in-memory only; closing a tab clears the local copy.

## Stack

Single HTML file, vanilla JS, Supabase (Realtime + REST). No build step,
no framework, no tracking.
