# Zingo Sybyr: Security & Privacy Threat Model (`THREAT_MODEL.md`)

## 1. Security Objectives & Assets

1. **Network-Layer Anonymity:** Hide the user's IP address from ZNS indexers, Zcash.me, and avatar CDNs (`*.supabase.co`) and reduce timing correlation across lookups (timing analysis remains a residual risk).
2. **Recipient Integrity (Anti-Spoofing):** Guarantee that the Zcash address paid in a shielded transaction comes strictly from the ZNS registry (never silently replaced by an external profile API), block address mismatches until acknowledged, reject homoglyphs locally, and warn on suffixed impersonators or address-poisoning lookalikes.
3. **Renderer Sandbox & Process Isolation:** Preserve Electron's SES lockdown, LavaMoat webpack policy (`lavamoat/webpack/policy.json`), strict CSP (`connect-src` / `img-src`), and least-privilege `public/preload.js` bridge.
4. **Wallet availability.** Drop the shared wallet read guard before waiting for the two new ZNS network operations.

---

## 2. Trust Boundaries

```
+-------------------------------------------------------------------------+
| Renderer (SES Lockdown + Strict CSP: NO external fetch, NO remote img)  |
|   src/utils/zns.ts, znsReverse.ts, SendConfirmModal, ZnsProfileCard     |
+------------------------------------+------------------------------------+
                                     | Narrow preload allowlist ONLY:
                                     | zns:resolve, zns:reverse, zns:profile,
                                     | zns:claimInfo, zns:doctorProbe,
                                     | zns:getResolverConfig, zns:setResolverUrl
                                     v
+-------------------------------------------------------------------------+
| Electron Main Process (public/znsIdentity.js)                           |
|   Validation, Mainnet failover, RAM-only TTL caches, shuffle + jitter,  |
|   PNG/JPEG/WebP magic-byte verification (rejects SVG), fail-closed gate |
+------------------------------------+------------------------------------+
                                     | Main-only native handles (NOT in preload):
                                     | mixnet_post, mixnet_fetch_bytes,
                                     | set_zns_custom_host
                                     v
+-------------------------------------------------------------------------+
| Rust Native Addon (native/src/lib.rs) + Forked zingolib (zl-netutils)   |
|   Strict HTTPS:443 URL/host allowlist, NO userinfo, NO IP/localhost,    |
|   NO HTTP redirects, read guard dropped before I/O, fresh Nym 4.0 exit  |
+-------------------------------------------------------------------------+
```

---

## 3. Adversarial Attack Matrix (Automated Verification)

| Attack ID | Threat / Attacker Goal | Defense Mechanism | Automated Verification |
|---|---|---|---|
| **A1: SSRF / Open Mixnet Proxy** | Compromised renderer or crafted URL tries to abuse Nym addon to scan `127.0.0.1`, `169.254.169.254`, `http://`, `:8443`, `user@host`, or arbitrary domains | Raw `mixnet_post` / `mixnet_fetch_bytes` / `set_zns_custom_host` are NEVER exposed in `preload.js`; Rust enforces HTTPS:443, no userinfo, no IP/localhost/`.local`, no redirects, and exact host allowlists; gating `zns:setResolverUrl` behind main-process presence confirmation (matching `requireDeviceAuth`) is tracked for upstream PR 2 | `zl-netutils` tests + `public/znsIdentity.test.js` + `scripts/sybyr-e2e.js` + `vectors/sybyr-vectors.json` |
| **A2: Silent Clearnet / Nakednet Downgrade** | Nym mixnet is turned off or disconnected; app silently falls back to clearnet and leaks user IP to ZNS/Zcash.me | Rust `NetworkAccess` returns `HttpGetError::SenderExposed`; `public/electron.js` passes `clearnetFetch: null` so production ZNS IPC has no wired clearnet transport even if a renderer passes `allowClearnet: true`; Rust allowlist rejections never trigger clearnet fallback; UI displays a warning tone if `clearnet` is ever returned | `zl-netutils` tests + `public/znsIdentity.test.js` + `scripts/sybyr-e2e.js --live` (monitors two JS fetch paths under SES `lockdown`; independent OS-level packet capture remains external verification) |
| **A3: Profile Hijack / Address Spoofing / Homoglyphs / Address Poisoning / Treasury Spoof** | Compromised Zcash.me profile returns a different address than ZNS, an unverified clone (`julian-1782`), attacker uses Cyrillic `а`/`е`/`о` lookalikes, a spoofed `zcash:` URI label (`label=alice.zcash`), a clipboard address-poisoning lookalike matching the first/last 5 payload chars, or a custom resolver substitutes `treasury_address` / claim verification | ZNS address is immutable source of truth; mismatch sets `verdict: "address-mismatch"` and locks `SendConfirmModal` Confirm button until explicit checkbox; unreachable pre-send ZNS rechecks (`unchecked`) also require explicit acknowledgement before sending; 3-layer **Sybyr Spoof Shield** blocks Cyrillic/zero-width homoglyphs in recipient input, warns on mixed-script `displayName` in `ZnsProfileCard`, strips `.zcash`/`.zec` lookalikes from collapsed URI request labels, flags suffixed clones, and warns locally (zero network calls) on HRP-aware 5+5 address-poisoning lookalikes against contacts and sent history while showing local prior-payment count; `claimInfo` and claim verification query strictly built-in ZNS endpoints (cross-checking `treasury_address`, availability, and claimed `address` against the second built-in Mainnet indexer when reachable, failing closed on conflicting valid addresses or already-registered peers while preserving availability if a peer is unreachable or lagging), reject `synced: false`, and block duplicate in-flight or recently confirmed claims; `getSendManyJSON` never tags `ZNS:` protocol memos with Reply-To | `src/utils/zns.test.ts` + `src/utils/spoofShield.test.ts` + `sybyrVectors.test.ts` + `public/znsIdentity.test.js` + `ZnsProfileCard` / `SendConfirmModal` / `ToAddrBox` / `ClaimZnsModal` Jest tests |
| **A4: Malicious Avatar / SVG XSS / Redirect Tracking** | Remote `profile_image_url` redirects to tracker IP, serves executable `<svg>`/`<html>`, or bombs memory (>256 KiB) | Avatars fetched in Rust OVER NYM (`*.supabase.co` / `*.zcash.me` only), HTTP redirects disabled, body capped at 256 KiB, magic bytes strictly validated for PNG/JPEG/WebP only (SVG/HTML/GIF rejected) | `public/znsIdentity.test.js` + `scripts/sybyr-e2e.js --live` + `vectors/sybyr-vectors.json` |
| **A5: Traffic Analysis & Passive Screen Correlation** | Indexer links a batch of recipients or detects when user opens History / Messages / Address Book or pastes a raw Unified Address in Send | Opening History, Messages, Receive, Address Book or Doctor — or pasting a raw Unified Address in Send — starts zero ZNS or Zcash.me lookups (startup migration of legacy ZNS contacts, upstream SwapKit `routableChains()` on Mainnet Address Book, and continuous wallet sync remain documented separate routes); History & Messages reverse lookups exclude known wallet-owned UAs (double-checked via `check_my_address`) and `t`-addresses; Send pasted-address lookup and Receive name check run strictly on explicit user click over fail-closed Nym (and Send requires bidirectional reverse + fresh forward match before showing the ZNS alias/profile without altering the pasted address); multi-recipient pre-send ZNS rechecks, batch reverse lookup, and contact refresh randomize query order (Fisher-Yates shuffle) + inject 150 to 450 ms random jitter + fresh Nym exit per call (reducing correlation, while timing correlation remains a residual risk); main-process and renderer caches are RAM-only with short TTLs (5 min forward/renderer, 10 min main-process reverse) | `public/znsIdentity.test.js` + `znsReverse.test.ts` + `recheckZnsContacts.test.ts` + `ToAddrBox.test.tsx` + `sybyrVectors.test.ts` + `refreshZnsContacts` Jest test |
| **A6: Supply-Chain / Theme / Lock Contention Regression** | Adding dependencies breaks LavaMoat; UI edits break `tokens.test.ts`; Nym RTT stalls `LIGHTCLIENT` | Zero new npm dependencies; upstream policy SHA-256 check; `tokens.test.ts` gate; limited `NetworkAccess` lock scope verified in `native/src/lock_discipline_tests.rs` | `yarn sybyr:verify` + `.github/workflows/sybyr-ci.yml` + `cargo test --manifest-path native/Cargo.toml` |

---

## 4. Explicit Non-Goals & Cryptographic Honesty

* **Name-holder petitions.** This implementation does not authenticate petitions or provide signature login. See `buildz.cash/guides/TECHNICAL-GUIDE.md` and `appliedzcash.com/wishlist/signature-login/`.
* **Sender-supplied Reply-To tags.** A `sybyr:<name>` tag remains unverified after Verify / Reply resolves the destination.
* **Per-query fresh Nym exits vs full-registry download trade-off.** Per-query lookups avoid downloading the entire ZNS registry (which would hit the `1 MiB` response cap as registrations grow and cannot serve Zcash.me profiles or avatars). Nym protects the user's IP address, while the resolver still sees individual queries (`with_proof` on forward resolve; `{ query: address }` on reverse). Batch lookups use randomized ordering and `150–450 ms` jitter, custom resolver answers carry explicit warning badges in Send and Doctor, Mixnet Doctor exposes an opt-in RAM-only Nym ZNS query audit log (capped at 50 entries, never written to disk or exported in copied reports), and Discreet Mode masks resolved ZNS names across History, Dashboard, Messages, TransferDrawer, Receive, and the Mixnet Doctor query log.
* **Local disk residuals outside RAM caches.** Caches and the Mixnet Doctor query log stay strictly in RAM. Three local wallet state items remain persisted on disk: active pending-claim tracking in `localStorage` (up to 7 days; cleared on verification, stop, or wallet deletion), a user-configured custom resolver URL in `settings.json`, and saved contact `znsAlias` labels in `AddressBook.json`.
* **Testnet Funds Only for Experimental Claim Flows:** In-app `ZNS:claim` minting is demonstrated and tested with Testnet TAZ on `light.zcash.me/zns-testnet` per ZBW Rule 4.5. Registering a ZNS name publicly associates the chosen Unified Address with that name on-chain.
