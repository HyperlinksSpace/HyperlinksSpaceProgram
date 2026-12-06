# Marketing strategy: acquire users, notice PRO, connect Telegram

**Product:** Hyperlinks Space Program (HSP) — web / TMA / desktop shell: Telegram messages (TDLib), wallet + swap (TON), AI column, feed, PRO (DLLR / USDT).  
**Related:** [`more.md`](more.md), [`bring-your-own-data-platform-strategy.md`](bring-your-own-data-platform-strategy.md), [`ai-column-vercel-gateway-and-revenue-model.md`](ai-column-vercel-gateway-and-revenue-model.md), [`tdlib-build-your-own-telegram-messages-and-token-analytics.md`](tdlib-build-your-own-telegram-messages-and-token-analytics.md).

---

## 0) Diagnosis (why growth feels stuck)

| Problem | What users experience today | Why it kills conversion |
|---------|----------------------------|-------------------------|
| **PRO is invisible** | Small undercover **PRO** control in the authenticated header | Free users never learn what PRO unlocks; no “aha → pay” moment |
| **Telegram not connected** | Connect lives in a quiet footer / empty-state line (`Connect Telegram to see your chats here`) | Without TDLib, Messages is a dead column — the product looks empty |
| **Welcome is vague** | “Welcome to our program” / “best way to earn and spend” | Ads and shares need a **single job** headline; earn/spend is not a job |
| **One URL, two jobs** | `/` is both marketing and signed-in app | Paid traffic lands in a login wall without a selling story or proof |

Ads cannot fix a funnel that hides the two activation actions (Connect Telegram + open PRO). Fix **in-product prompts on the free tier first**, then buy traffic.

---

## 1) One sentence / one wedge (pick and stay)

### 1.1 Honest answer: Telegram already “did” chat + money + bots

Telegram already has (or hosts):

| Telegram has | What it is |
|--------------|------------|
| **Chats** | The product |
| **Wallet / Stars / payments** | Money inside Telegram’s chrome |
| **Mini Apps / bots** | Third-party UIs **overlaid** on Telegram |
| **Premium / AI experiments** | Features Telegram owns and can change |

So this line is **weak as a differentiator**:

> ~~Your Telegram + TON wallet + AI in one workspace — connect once, trade and ask without switching apps.~~

A sharp user hears: “a Mini App / clone of what Telegram already bundled.” That is not a reason to switch, pay PRO, or remember HSP.

### 1.2 What HSP is actually best at (today)

HSP is not better at being Telegram. It is better at being a **dense workstation that uses Telegram as one live column**, with surfaces Telegram will not ship as first-class product:

| Dimension | Telegram | HSP (real edge) |
|-----------|----------|-----------------|
| **Layout** | Chat-first; Mini App is a modal / overlay | **Persistent multi-column shell** (messages ∥ feed/smart ∥ swap/AI) on wide web/desktop — see three jobs at once |
| **Trading** | Wallet / partner rails Telegram chooses | **Open DEX path** (e.g. Swap.Coffee hybrid search, charts, jetton catalog) in the same chrome as chats — founder-controlled routing, not Telegram’s wallet UX |
| **AI** | Telegram’s AI / bots, closed product surface | **AI column over *your* connected TDLib context** + PRO model/quota economics *you* set (DLLR / USDT) |
| **Identity & surface** | Telegram account is the root | **HSP account** on web/Windows; Telegram is a **connector** (sign-in ≠ messages session) |
| **Money story** | Stars / TON wallet as Telegram features | **DLLR + PRO subscription** as *your* ledger and upsell — Telegram does not sell *your* plan |
| **Long game** | Messenger + ecosystem | **BYOD shell** — same chrome for more streams later ([`bring-your-own-data-platform-strategy.md`](bring-your-own-data-platform-strategy.md)); Telegram will not become “liquid ERP over your data” |

**One-line wedge (use this instead):**

> **A desktop-class workspace: your Telegram chats beside live TON trading and AI you control — not a Mini App trapped inside Telegram.**

Shorter ad form:

> **Chats, DEX, and AI in one shell — Telegram is the inbox, not the whole product.**

### 1.3 Why it is better (only claim what is true)

**Better for:** TON / jetton power users and ops people who live in Telegram *and* trade / ask AI all day — especially on **wide screen / Windows**, where Telegram Desktop stays chat-primary and Mini Apps stay temporary.

**Better because:**

1. **Simultaneity** — read a chat while the swap chart and AI stay open. Telegram’s model is sequential (chat → open wallet / Mini App → back).
2. **Trading depth you own** — aggregator-style jetton discovery and charts in-product, not “whatever Telegram Wallet exposes.”
3. **AI tied to *connected* messages + your PRO meter** — monetization and model choice are HSP’s, not Telegram Premium’s roadmap.
4. **Escape hatch** — web/desktop identity; path to own graph / BYOD so the company is not only a Mini App renting Telegram distribution ([`more.md`](more.md)).

**Not better at:** replacing Telegram for casual chat, beating Telegram on network effects, or “we also have a wallet.” Do not advertise those.

### 1.4 ICP

Near term: **crypto-native Telegram power users** (TON / jettons / traders / community ops) who already alt-tab between Telegram Desktop and a DEX / ChatGPT — HSP collapses that into one shell.

Secondary later: teams / BYOD — do **not** lead Meta/Google ads with that yet.

---

## 2) Free-tier dialogs: PRO + Connect Telegram (must ship)

Do **not** wait for a new landing to fix noticeability. On **signed-in free** users, force intentional, dismissible, **scarce** dialogs.

### 2.1 Connect Telegram dialog (activation #1)

**When to show (any one):**

1. First authenticated home paint if `telegramMessagesConnected === false` (after ~1–2s so shell paints).
2. User opens **Messages** tab / column with empty list and not connected.
3. User taps AI with a “use my chats” affordance while disconnected.
4. Soft re-prompt after 3 days if still disconnected (max 1× / 7 days after dismiss).

**Dialog content (copy direction):**

- Title: **Connect Telegram messages**
- Body: **See your real chats here — same inbox as Telegram Desktop, next to wallet and AI.**
- Primary CTA: **Connect** → existing `TelegramConnectSheet` (QR / phone).
- Secondary: **Not now**

**Rules:** Never block the whole app permanently. Never require PRO to connect. Connect is **free activation**; PRO is **paid depth**.

### 2.2 PRO dialog on free tier (monetization #1)

**When to show (any one):**

1. After Connect succeeds (or session already connected) — once per user: **“Unlock best AI models”** open `ProAccessDialog`.
2. Free AI quota exhausted → open PRO (already natural); add a short modal if today it only fails silently.
3. First visit to Swap with a wallet but no PRO — optional soft sheet: cashback / AI help on trades (only if those features are launched).
4. Day 2 / day 7 nudge if never opened PRO (header badge pulse is not enough).

**Dialog content:**

- Lead with **one launched benefit** (today: AI models / quota), not the full feature laundry list.
- Price in plain language: **from $X / month** (catalog), pay with USDT / TON / DLLR as you already support.
- Primary: **See plans** → existing carousel.
- Secondary: **Continue free**

**Rules:** Cap interrupts (e.g. max 2 modal prompts per week total across Connect + PRO). Prefer **contextual** (quota, empty messages) over random popups.

### 2.3 Make PRO noticeable without only relying on dialogs

| Change | Why |
|--------|-----|
| First-session **header PRO** treatment (label, contrast, or “Free” chip next to it) | Majority never find undercover control |
| Messages empty state: dual CTA **Connect Telegram** + text link **What is PRO?** | Empty state is the highest attention surface |
| After connect: toast / sheet **“Try PRO AI on this chat”** | Ties paywall to a moment of value |
| Side menu entry **PRO** with plan status | Discovery for people who ignore the header |

Header undercover PRO can stay for power users; **new users need a loud path**.

---

## 3) Do you need another selling landing?

**Short answer:** Yes — **one dedicated sell / start page**, not five brand pages. Keep `/` as the app shell; add something like `/start` or `/welcome` (or `program.hyperlinks.space/start`) optimized for ads and shares.

| Surface | Job |
|---------|-----|
| **`/` signed-out** (current Welcome) | Fast auth; tighten headline to the wedge |
| **`/start` (new)** | Sell: hero job + 3 proof bullets + CTA Sign in / Open in Telegram + short “Connect Telegram → wallet → AI” |
| **In-app free dialogs** | Activate Connect + PRO (section 2) |
| **Shield / owner landing** (backlog) | Ops / founder — not primary paid traffic |

**What `/start` must contain (no dashboard clutter):**

1. Brand name as hero signal.  
2. One headline = wedge.  
3. One supporting sentence.  
4. One CTA group: **Open app** / **Open in Telegram**.  
5. Optional second strip below fold: Connect Telegram, Wallet, AI — still one story.  
6. No PRO price table in the first viewport; price belongs in-app PRO dialog and a short `#pricing` anchor below fold if needed for ads Quality Score.

**Do not** build a second competing product story. Fix Welcome copy either way:

- From: “best way to earn and spend”  
- To: the wedge in §1.2 (workspace / shell — not “Telegram + wallet clone”).

---

## 4) Channels: Google Ads vs Meta vs rest

### 4.1 Recommendation (order)

| Priority | Channel | Use for |
|----------|---------|---------|
| **1** | **Product + Telegram distribution** | Bot, Mini App deep links, pinned channel posts, partner communities |
| **2** | **Meta (Instagram / Facebook / Advantage+)** | Creative testing, crypto/Telegram-curious audiences, retargeting site visitors |
| **3** | **Google Ads (Search + YouTube, not broad Display first)** | High-intent queries; YouTube for demos |
| **4** | **X / Telegram ads / KOL** | Narrative and TON ecosystem |
| **5** | **Google Display / random native** | Avoid until creative + landing convert |

**Why Meta before heavy Google Search:** HSP is a **new category name**. Search volume for “Hyperlinks Space Program” is near zero. Meta wins on **interest + creative**; Google wins later on **brand + competitor + problem queries**.

### 4.2 Google Ads (AdWords) — how exactly

**Campaign types to start:**

1. **Search — Brand** (exact/phrase: product name, domain) — cheap, protect brand.  
2. **Search — Problem / category** (small budget):  
   - telegram wallet web  
   - telegram desktop alternative crypto  
   - ton wallet telegram  
   - ai for telegram chats  
   Avoid generic “crypto exchange” / “buy bitcoin” (expensive, wrong intent).  
3. **YouTube — in-stream skippable** — 15–30s: screen record Connect → chats appear → swap/AI. CTA to `/start`.  
4. **Performance Max** — only after Search + `/start` convert; feed it the same landing and creative.

**Landing rule:** Every ad → `/start?utm_…`, then auth, then **forced Connect prompt** if needed. Never send cold traffic into an empty Messages column with no explanation.

**Budgets (bootstrap):** Brand $5–10/day; category Search $15–30/day; YouTube $20–40/day. Kill any ad set with CTR &lt; 1% (Search) or landing bounce &gt; ~70% after 100 clicks.

### 4.3 Meta — how exactly

**Objectives:** Traffic → Landing, then switch winners to **App / conversions** once you have a pixel event `ConnectTelegram` and `ProSubscribe`.

**Pixels / events to implement:**

| Event | Fire when |
|-------|-----------|
| `PageView` | `/start` |
| `CompleteRegistration` | First successful HSP auth |
| `ConnectTelegram` | TDLib / messages connected |
| `StartTrial` or `Subscribe` | PRO payment confirmed |

**Audiences:**

1. Interest: Telegram, crypto, TON, DeFi, trading (narrow; exclude under-18).  
2. Lookalike from: connected users, then PRO payers (once you have ≥100–200).  
3. Retarget: visited `/start` or opened app, **not connected** → creative “Connect your chats in one tap”.  
4. Retarget: connected, **not PRO** → “Unlock best AI on your chats”.

**Creative formula (3 variants):**

- **A — Problem:** “Tired of alt-tabbing Telegram ↔ wallet ↔ ChatGPT?”  
- **B — Demo:** Screen capture of Messages + swap + AI.  
- **C — Social proof / scarcity:** community ops / trader workflow (honest, no fake metrics).

Primary text short; first 3 seconds must show the **three-pane** (or mobile stack) product, not a logo only.

### 4.4 Organic / owned (do this in parallel with any ads)

| Lever | Action |
|-------|--------|
| **Telegram channel + bot** | Pin: Open Mini App → Connect messages → PRO AI. Weekly demo clip. |
| **Partner chats** | TON / jetton communities: guest post or mini-collab with clear CTA to Mini App. |
| **Windows EXE + web** | Position desktop for “all-day traders”; ads can split TMA vs desktop creatives. |
| **Referral** | Later: DLLR / PRO days for inviting a user who **Connects** (reward activation, not empty signups). |

---

## 5) Funnel metrics (what “attract users” means)

Track weekly:

| Stage | Metric | Target direction |
|-------|--------|------------------|
| Visit | `/start` or Welcome sessions | ↑ |
| Auth | Sign-in rate | ↑ |
| **Activation** | % who **Connect Telegram** within 24h | **Primary north star** |
| Habit | Day-7 return among connected | ↑ |
| Revenue | % connected who open PRO; PRO pay rate | ↑ |
| Ads | CPA to **Connect**, not to bare signup | Optimize here |

A paid signup with empty Messages is a failed acquisition. Optimize campaigns to **ConnectTelegram** cost, then **ProSubscribe**.

---

## 6) Copy bank (for ads, `/start`, dialogs)

**Headlines (test):**

1. Chats, DEX, and AI in one shell — not a Mini App.  
2. Telegram Desktop for chat. HSP when you also trade and ask.  
3. Your inbox beside live TON markets and AI you control.  
4. Stop alt-tabbing Telegram ↔ DEX ↔ ChatGPT.

**PRO (free-tier dialog):**

- Title: Unlock PRO AI  
- Body: Better models and higher limits on the chats you already connected.  
- CTA: See plans  

**Connect:**

- Title: Connect Telegram messages  
- Body: Load your real inbox here — free, same account as Telegram.  
- CTA: Connect  

**Welcome subtitle replacement (app):**

- Replace earn/spend-only line with the §1.2 wedge (DLLR/earn can stay secondary below).

---

## 7) What not to do

- Do not run broad Google Display or Meta “reach” before Connect rate is healthy.  
- Do not sell PRO hard **before** Connect — users have nothing for AI to work on.  
- Do not launch five landings with different promises.  
- Do not hide Connect behind PRO.  
- Do not use fake “900M users” / Telegram-scale claims; sell the **workspace**, not network size ([`more.md`](more.md)).

---

## 8) 30-day execution order

| Days | Work |
|------|------|
| **1–7** | Ship free-tier **Connect** dialog + louder empty state; ship **PRO** prompt after connect / quota; analytics events |
| **1–10** | `/start` selling page + Welcome headline fix; UTM + Meta/Google pixels |
| **7–14** | Organic: channel pin, 3 demo creatives, 2 partner posts |
| **14–21** | Meta traffic tests ($20–50/day) → `/start`; kill losers |
| **21–30** | Google Brand + small category Search + one YouTube demo; optimize to Connect CPA |
| **Ongoing** | Only then scale spend; add referral once Connect rate is stable |

---

## 9) Answers to the direct questions

| Question | Answer |
|----------|--------|
| **AdWords?** | Yes, but **Brand + narrow problem Search + YouTube**, not broad Display first. Send traffic to a **sell page**, measure **Connect**, not vanity clicks. |
| **Meta?** | **Yes as primary paid** for creative/ICP testing and retargeting (not-connected / not-PRO). |
| **How exactly to attract users?** | Wedge = **workstation, not Mini App clone** → Telegram + partners → `/start` → auth → **Connect** → trade/AI value → **PRO**. Ads only amplify that chain. |
| **One more selling landing?** | **Yes — one `/start`**, plus sharper Welcome. Do not replace in-app activation with a brochure. |
| **PRO + Connect dialogs on free tier?** | **Yes — required.** PRO button alone will not be noticed; without Connect the product looks empty. |

---

## 10) Implementation hooks (engineering checklist)

| Item | Likely touchpoints |
|------|--------------------|
| Connect auto-prompt | `TelegramMessagesConnectionContext`, Messages empty state, `TelegramConnectSheet` |
| PRO auto-prompt | `openProAccess` / `ProAccessDialog`, AI quota store, post-connect success path |
| Header noticeability | `HomeAuthenticatedHeaderRow` / `UndercoverProButton` |
| `/start` route | Expo router page + reuse Welcome auth CTAs |
| Events | Meta Pixel + Google tag on web; mirror key events server-side if possible |
| Welcome strings | `locales` `welcome.title` / `welcome.subtitle` |

This doc is strategy + copy direction; UI work should follow section 8 without inventing a second product narrative.
