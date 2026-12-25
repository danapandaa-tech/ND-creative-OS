# Indigo ecosystem integration design

Written 24 December 2026. A record of the design at that date, not a description of the current code.

> This repository is public, so details of unfinished security and billing work are left out here.
> They are in the private working copy of this document.

**Connect the apps with a one-word hint first, linked premium second and a single account last.** Keep every database separate, make Creator OS the authority on accounts and premium, and retire hermes-saas-app.

The first step is to enforce, on ND-cognitive-OS’s server, the promise that AI sees only summaries.

## What exists today

The code contradicts four assumptions in the original brief, and each one changes a recommendation.

| Assumption | What the code shows | Effect on the design |
| --- | --- | --- |
| Both newer apps use Better Auth | Only hermes-saas-app does. Creator OS has its own scrypt passwords and `cop_session` cookie (`lib/pilot/auth/index.ts`, `lib/pilot/web/session.ts`) | A shared auth database would need an auth migration first |
| ND-cognitive-OS has users to link | It has no accounts. State lives in browser localStorage (`src/logic/useStore.js`) | The first link must start from the browser, not from a user table |
| Creator OS premium is a subscription | It is a one-off £29 lifetime flag. See `lib/pilot/billing/entitlements.ts` | There is no renewal or cancellation to share |
| hermes-saas-app is a dormant shell with no repo access | There is a local checkout. Its `lib/cognitive/` is a TypeScript port of ND-cognitive-OS with Postgres storage, Better Auth and Stripe subscriptions | It is a second home for the cognitive product, not a blank shell |

ND-cognitive-OS’s `AGENTS.md` says it is already merged into Hermes and deprecated. No such notice exists in its `src/` today, and its later README presents it as a live product. Section E settles that conflict.

## A. Shared identity

**Recommendation: link accounts explicitly now, with Creator OS as the account of record. Move to token-based single sign-on only when a second app needs real accounts.**

| Option | For | Against | Verdict |
| --- | --- | --- | --- |
| Shared auth database | One user table, simple joins | Creator OS and Hermes have incompatible auth schemas. One migration or leak hits every app, and cognitive data sits next to billing data | Reject |
| Token-based SSO (OpenID Connect) | Separate databases, standard protocol, per-app consent, no extra vendor | Creator OS must move to Better Auth first. Too much work while the only sibling has no accounts | Phase 3 |
| Same email, separate sessions | Almost free | Matching on an email address does not prove that one person controls both accounts | Reject for access; fine for support lookups |
| Explicit link code | Proves control of both sides, no email matching, pattern already in production code | The user types one code per app | Phase 2 |

**How linking works.** Creator OS already issues short-lived, single-use, hashed codes for Telegram (`issueTelegramLinkCode`). The same pattern extends to apps:

1. The signed-in user opens Creator OS Settings, picks “Connect an app” and gets an 8-character code, valid for 10 minutes.
2. They enter it in the sibling app.
3. The sibling’s server exchanges the code, plus its own app secret, for an opaque link token.
4. Creator OS stores a hash of the token in `app_links` (user, app, scopes, created, revoked). The sibling keeps the token in an httpOnly cookie.

The sibling never receives the email address or the Creator OS user id. Disconnecting in either app revokes the link.

**The later SSO step stays inside the current stack.** Better Auth’s [OAuth 2.1 Provider](https://better-auth.com/docs/plugins/oauth-provider) supports OpenID Connect, stored consent and pairwise subject ids, which stop apps correlating a user by id. Its [custom password verify hook](https://better-auth.com/docs/authentication/email-password) should let existing Creator OS scrypt hashes keep working; test that before committing. Avoid a session cookie shared across `*.indigos.uk`: [Better Auth’s own guidance](https://better-auth.com/docs/concepts/cookies) is to enable it only when necessary.

## B. Shared entitlements

**Recommendation: keep `user_entitlements` in Creator OS as the only authority, and let siblings ask it through one small check API.** Siblings never read the table directly and never run their own webhook for Indigo premium.

The two options in the brief are really one design. The table holds the truth and the API is the only door to it. Direct database reads would give every app a credential to Creator OS’s whole database.

```http
GET https://app.indigos.uk/api/indigo/entitlements
Authorization: Bearer <link token>
X-Indigo-App: nd-cognitive-os
X-Indigo-App-Secret: <per-app secret>

200 { "v": 1, "premium": true, "checked_at": "2027-01-20T09:00:00Z" }
401 link unknown or revoked
```

- **Caching:** a sibling may reuse an answer for 1 hour. If Creator OS is down, it may use the last good answer for 24 hours, then falls back to free.
- **Meaning:** Creator OS reports only that premium is held. Each sibling decides what that unlocks.
- **Credits stay in Creator OS.** Spending one balance from several apps needs distributed reservations, for little user benefit.
- **ND-cognitive-OS benefit:** a higher daily cap on AI insights. Every rule-based feature stays free.
- **Never promise unlimited AI elsewhere.** Premium is a one-off £29, so each added app is a permanent running cost against a payment already received.

### Harden the webhook before sharing its answer

Every app that trusts this answer inherits its mistakes. Before the check API ships, each grant should be tied to a verified account and a known product, record its source, and be reversible after a refund or dispute.

## C. The magic path

**Recommendation: send the suggestion, never the state.** ND-cognitive-OS decides locally what would help, and only that hint crosses, when the user clicks. This needs no shared account.

```mermaid
flowchart LR
  subgraph nd["ND-cognitive-OS (browser)"]
    data["State, logs, SPARK, discoveries<br/>stay in localStorage"] --> rule["Local rule picks a hint"]
  end
  subgraph co["Creator OS"]
    card["Dismissible card<br/>shown once, never saved or prompted"]
    words["User's words, facts and recent messages"] --> comodel["Creator OS model<br/>has no knowledge of the hint"]
  end
  rule -->|"hint only, on a click"| card
  data -->|"enum summary, separate consent"| insight["Cognitive insight model<br/>optional, on Adaption"]
```

### The contract, version 1

```text
https://app.indigos.uk/#indigo=1&hint=brain_dump

hint: brain_dump | focus_block
```

The hint sits in the URL fragment, which browsers do not send to servers, so it stays out of access logs. Creator OS reads it, removes it from the address bar, ignores unknown values and shows one card. If the user must sign in first, it is held in `sessionStorage` until then.

| Local state | Offer | Hint sent |
| --- | --- | --- |
| overwhelmed, scattered | “Put it all down in a Brain Dump” | `brain_dump` |
| hyperfocus, flow, focused | “Protect this. Start a focus block” | `focus_block` |
| recovering, dormant | Rest suggestion inside ND-cognitive-OS | Nothing |
| dissociated, depleted energy or sensory overload (overrides the rows above) | Grounding inside ND-cognitive-OS | Nothing |

Creator OS has no focus block today. Version 1 is a small screen: the latest open next action, a gentle timer and nothing else.

### Rules both sides keep

- **Direction:** ND-cognitive-OS to Creator OS only. Nothing flows back.
- **Never crosses:** state names, energy, sensory levels, history, patterns, warnings, SPARK results or free text.
- **Never stored or prompted:** the hint is not saved against the user and never enters a prompt or analytics event.
- **Consent:** the button says what is sent (“Opens Creator OS with the suggestion ‘Brain Dump’. Your state is not shared”). Automatic hints wait for phase 3 and need their own opt-in, off by default.

### Limits of the AI privacy invariant

**The invariant holds for cognitive data, not for Creator OS as a whole.** Brain Dump sends the user’s own words to its model, with up to 12 stored facts and 12 recent messages (`lib/pilot/core/prompts.ts`). The card should say so.

**The server has to enforce the invariant, not the browser.** ND-cognitive-OS’s endpoint must accept only the enum summary and build the prompt itself.

**Do not call the summary anonymous.** It describes one person’s state and dated transitions. Under [GDPR recital 26](https://gdpr-info.eu/recitals/no-26/), pseudonymised data is still personal data. The [ICO](https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/lawful-basis/special-category-data/what-is-special-category-data) counts data that reveals something about health status as health data. Plan for explicit consent on the insight feature, drop the dates, and have a privacy adviser confirm the position.

## D. Shared AI layer

**Recommendation: a small versioned server-side package, `@indigo/ai`, not a central AI service.** Each app installs a pinned version, holds its own key and counts usage in its own database. A gateway service would become one outage and one deployment that every app depends on.

### Contents

1. **Adaption client:** the streaming client from archetype-astrology (`src/lib/astrologer.server.ts`), with its timeout and output cap.
2. **Model registry:** apps ask for a task, never a model id.
3. **Limiter:** the reserve-before-call pattern from `src/lib/demo-limits.server.ts`.

| Task | Used by | Model id in code today | Input allowed |
| --- | --- | --- | --- |
| `reading.astro` | archetype-astrology | `stack:gemma-4-31b-it-1` | Chart context and chat |
| `insight.cognitive` | ND-cognitive-OS | `gemma-4-31b-it` | Validated enum summary only |

**Confirm the cognitive model first.** The README calls it a fine-tune, but the code calls the plain id and says it deliberately avoids the `stack:` version. That stack is the one archetype-astrology calls astro-seer. Nothing in the repos identifies a separate ND fine-tune.

The registry must also force the privacy flags archetype-astrology already sends: `store: false`, `agentic_memory: false`, `self_improvement: false` and `tool_choice: "none"`.

### Limits: keep, change, add

- **Keep:** count before calling, both caps in one SQL statement, refuse if the count cannot be stored, group IPv6 by /64, and include the day in the hash.
- **Change the hash key.** It is derived from `ADAPTION_API_KEY`, so rotating that key resets the day’s counts. Use a separate `USAGE_HASH_SECRET` per app, so visitors cannot be matched across apps.
- **Add a `task` column** to the `ai_usage` key, so each feature has its own cap.
- **Add cleanup:** delete rows older than 7 days. Nothing removes them now.
- **Budget:** the global caps of all apps together must fit the Adaption budget, because no single app sees the total.

Use this limiter for anonymous and free use. A failed call still costs the visitor a try, which is right for a demo and wrong for paid use. Paid generation keeps Creator OS’s reserve, settle and release flow (`lib/pilot/billing/access.ts`).

ND-cognitive-OS needs a small Neon database for `ai_usage` only. Creator OS keeps its own configurable model layer for now.

## E. hermes-saas-app

**Recommendation: retire it as a product and keep the repo as a parts archive.** ND-cognitive-OS becomes the only cognitive app.

- **It breaks the local-first promise.** Hermes stores emotional logs, sensory logs and SPARK results in Postgres. ND-cognitive-OS keeps them on the device.
- **It competes on billing.** It has its own $12 per month plan and Stripe webhook, a second source of truth for premium.
- **It uses other AI vendors.** Chat runs on OpenRouter, and the uncommitted insight route calls Nebius.
- **The hub role is taken.** `www.indigos.uk` is live, so a marketing hub needs a page there rather than a workspace app with auth and a database.

The cost is losing signed-in sync of cognitive state across devices. If users ask for it, design it later as an encrypted, opt-in backup.

### Retirement checklist

- [ ] Save any uncommitted work, checking it for secrets before pushing.
- [ ] Count real users and active Stripe subscriptions. If there are any, cancel billing, give notice and offer an export.
- [ ] Find the Vercel project that serves it.
- [ ] Redirect the site to `www.indigos.uk`, then delete the database after the notice period.
- [ ] Archive the repo and correct the “merged into Hermes” notes in ND-cognitive-OS’s `AGENTS.md` and `INTEGRATION_PLAN.md`.

## F. Phasing

**The one-week MVP is the hint hand-off plus a locked-down AI proxy.** It needs no shared login, shared database or billing change.

| Phase | Ships | Move on when |
| --- | --- | --- |
| 1. One-week MVP | ND-cognitive-OS: server-built prompt, privacy flags, durable limits, insight consent, hint button. Creator OS: hint card and simple focus block | People use the hand-off, and no cognitive field appears in Creator OS requests |
| 2. Linked premium | Webhook fixes, email verification, account deletion and export, then link codes and the entitlement API. Hermes retired | A second app needs its own accounts |
| 3. Indigo account | Creator OS on Better Auth, acting as OpenID Connect provider. Automatic hints as an opt-in | Decide then |

If the week runs short, cut the focus block, not the proxy fix. `brain_dump` alone proves the idea.

In phase 1, copy the Adaption client and limiter into ND-cognitive-OS. Extract them as `@indigo/ai` in phase 2, once two apps have shown what is common.

### GDPR gates before phase 2

- **Deletion and export:** both must work in Creator OS. Deleting an account must also revoke its app links.
- **Region:** Creator OS functions run in `iad1`, in the US. Move them to a European region near the database, and check where Neon and Adaption process data.
- **Paperwork:** processor agreements, a privacy notice per app and a short impact assessment for cognitive insights.

### Do not integrate yet

- A shared database or a cookie across all subdomains
- Cognitive history, patterns or SPARK results in any other app
- Cognitive state in Creator OS prompts
- Credits spendable outside Creator OS
- Astrology or birth data with anything else
- Hints through Telegram, Buffer or scheduled posts

## Open questions

- [ ] What is the exact Adaption id of the ND cognitive fine-tune, if one exists?
- [ ] Does Adaption offer separate keys and spend limits per app?
- [ ] Does the £29 founding price include sibling apps, or only Creator OS?
- [ ] Does Hermes have any real users or paying subscribers?

## Suggested sequence

1. **Lock the ND-cognitive-OS AI proxy:** the server builds the prompt from a validated summary, with durable limits and privacy flags.
2. **Ship the `brain_dump` hint,** then `focus_block`.
3. **Freeze Hermes:** save its uncommitted work and check for users.
4. **Repair the Creator OS foundations:** the webhook, email verification, deletion, export and region.
5. **Add link codes and the entitlement API,** with ND-cognitive-OS as the first consumer.
6. **Retire Hermes and extract `@indigo/ai`.**
7. **Build the Indigo account** on Better Auth only when a second app needs real accounts.
