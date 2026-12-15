# Ballast

**Know who can print your Stellar asset, and move that power behind post-quantum signatures.**

On 2026-12-15 (mainnet ledgers 66,011,693–66,011,697), **42 of the 100 top-rated issued Stellar
assets could have new supply created by a single Ed25519 key**. In 66, at least one power over the
asset can be used with classical keys alone; 57 rest on nothing else. Protocol 30 (CAP-87) gave
Soroban ML-DSA signature verification, and none of the 100 is governed by a post-quantum contract
Ballast recognises. 10 have custom admin contracts; Ballast reads their interfaces: all 10 export
an `upgrade` function, and every role holder it could read is a classical account or another
contract.

Ballast does two things:

1. **Issuer Control Report (mainnet, read-only).** For any Stellar asset it works out who can
   create supply, freeze a holder, claw back balances, or change the keys, flags and admin, and
   which kind of key each of those powers rests on. It reads the issuer's signers, thresholds and
   flags from Horizon, and the Stellar Asset Contract (SAC) and its admin from Stellar RPC. Every
   finding links to the ledger data it came from.
2. **Ballast Governor (Soroban, testnet).** A contract that becomes the SAC admin and needs
   ML-DSA-65 approvals (FIPS 204, verified natively through CAP-87): *k-of-n* for every mint,
   freeze or clawback, and a separate, usually higher, threshold for changing the admin, the
   policy or the signers. Mints are rate-limited and capped; control changes are timelocked; any
   one signer the change keeps can veto it. The issuer then removes every classical
   signer from its account (master weight 0, other signers deleted), so no Ed25519 key controls
   the asset any more.

A browser wizard runs the whole migration on testnet in about a minute, and a console lets each
signer propose and approve with an ML-DSA key held in the browser.

![Network report: 42 of the top 100 issued Stellar assets can be minted with one Ed25519 key](docs/network.png)

![Asset report: every power over the asset, who holds it and why](docs/asset-report.png)

## Try it (5 minutes, no wallet, no account)

From a checkout of this repository (Node 22.12+):

```bash
npm ci
npm run dev        # http://localhost:5173
```

1. **Network report** (`#/`): the 100 assets, their verdict, and who can mint, freeze and claw
   back. Click any row for a live report (e.g. USDC: issuer 2-of-4 Ed25519 keys plus a contract
   admin).
2. **Migrate** (`#/migrate`): press *Run on testnet*. Nine steps, six of them testnet
   transactions you can open on StellarExpert (seven if the governor code must be uploaded first):
   flags, trustline, SAC, governor (your signer count and threshold, optional hybrid Ed25519
   co-signing), admin handover, issuer lock. The others are friendbot funding and an `is_admin()`
   read that must pass before the lock.
3. **Governor console**: propose a mint as signer 0, approve as signer 1, and the mint executes.
   Try a mint above the 24 h limit, freeze and unfreeze a holder, change the policy, or rotate a
   signer to a fresh ML-DSA key (add, remove, change the threshold). Control changes are
   timelocked; the wizard defaults to 120 s so you can watch them become executable (production
   would use 48 h). After a rotation executes, the old key can no longer approve anything.
4. **Two devices, no shared seeds**: open the console in a second browser holding only one
   signer's seed, press *Copy approval*, and paste the bundle into the first browser's *Submit an
   approval bundle*. The bundle is checked against the proposal on chain (network, governor,
   proposal, epoch, digest, signature) before anything is sent; several bundles go in one
   `approve_batch` transaction. The submitter refuses what the contract would refuse (an expired
   proposal, a cancel from a signer who may not cancel). A new device can join without moving a
   seed: it creates a key under *Become a signer from this device*, and a proposer pastes its
   public key under *Change signers*.
5. Open **Control report** from the console: the asset now reads *Post-quantum governed*.

No time for the wizard? `#/govern` has *Open the reference governor*: the testnet governor from
the table below, read-only.

Fees are paid by a testnet account the browser creates and funds with friendbot. It holds no
authority over the asset. A static build (`npm run build`, then serve `dist/`) works from any host.

## On-chain evidence (testnet)

Reference run of `scripts/testnet-demo.ts` (record: [`deployments/testnet.json`](deployments/testnet.json)):

| | ID |
|---|---|
| Governor contract | [`CD4Q6LR4UY6HZ2NBKWPNWS7ZSRWDQ3KHBOKAEI3HZUFS5TN2CDNSKVEV`](https://stellar.expert/explorer/testnet/contract/CD4Q6LR4UY6HZ2NBKWPNWS7ZSRWDQ3KHBOKAEI3HZUFS5TN2CDNSKVEV) |
| Governor Wasm hash | `83399008b397cf917512bc9125d2b71d479b3b1871e92c743d1bdc661c735a08` |
| Asset `QBOND` SAC | [`CBGZOOAURXH3JUGIQ5S6ODFVGYXCNN2AHTLMUJBPQXGV5FLX2YSIVBQG`](https://stellar.expert/explorer/testnet/contract/CBGZOOAURXH3JUGIQ5S6ODFVGYXCNN2AHTLMUJBPQXGV5FLX2YSIVBQG) |
| Issuer (locked) | [`GA5CKNIL7TAOET6NMCRW7ECNR5AE66ZFRIGBYQMQDT52O4ANIVYXBIWG`](https://stellar.expert/explorer/testnet/account/GA5CKNIL7TAOET6NMCRW7ECNR5AE66ZFRIGBYQMQDT52O4ANIVYXBIWG) |

| Step | Transaction or result |
|---|---|
| Issuer sets AUTH_REVOCABLE + AUTH_CLAWBACK_ENABLED | [`270a049912eb…`](https://stellar.expert/explorer/testnet/tx/270a049912ebd107f8025775000414e83b5216e11fee75d95ccf25cf692236b3) |
| Holder opens a QBOND trustline | [`c2bb4dab52fc…`](https://stellar.expert/explorer/testnet/tx/c2bb4dab52fc887d9e99353773a87cccaf18b2c31dc6ae3bb916a49b17ff4140) |
| Deploy Stellar Asset Contract CBGZOOAURXH3JUGIQ5S6ODFVGYXCNN2AHTLMUJBPQXGV5FLX2YSIVBQG | [`11484aeddfa5…`](https://stellar.expert/explorer/testnet/tx/11484aeddfa57553d25d76231dbf3265053e3339aeece2d14ebd46a69de2536b) |
| Upload governor wasm 83399008b397cf917512bc9125d2b71d479b3b1871e92c743d1bdc661c735a08 | [`b29a0dbc9e13…`](https://stellar.expert/explorer/testnet/tx/b29a0dbc9e13e7a7be93040168a61b0b519ed0716f0f21a03c507f90c9e6c4b4) |
| Deploy governor CD4Q6LR4UY6HZ2NBKWPNWS7ZSRWDQ3KHBOKAEI3HZUFS5TN2CDNSKVEV (ML-DSA-65: 2-of-3 operational, 3-of-3 control) | [`d1083ec37035…`](https://stellar.expert/explorer/testnet/tx/d1083ec37035d6e26319f1a76e1164f392d0aaa5f2447e60d884d76d415b2dc5) |
| Issuer hands SAC admin to the governor | [`376690a49c72…`](https://stellar.expert/explorer/testnet/tx/376690a49c724969a03be74c2acc613f2f6a9293470e2fac9a4e240db88d457e) |
| Issuer locks its Ed25519 master key (weight 0) | [`f22483f81b6d…`](https://stellar.expert/explorer/testnet/tx/f22483f81b6d2314c33a78faa3d3d64293149cee685a7380f1339115824e2ea6) |
| Signer 0 proposes #0: Mint 250,000 QBOND to GBGZ…WOY6 | [`47306329e154…`](https://stellar.expert/explorer/testnet/tx/47306329e154b8f032a6a402729ea3600de8cf47c54741aa074107fe68e3e0d3) |
| Signer 2 approves #0 -> Executed | [`0d9926ee9902…`](https://stellar.expert/explorer/testnet/tx/0d9926ee990212cc76883497e8da2afec14b262efe3f7c0e07bdd94e3e521eea) |
| Issuer pays QBOND with its locked classic key | rejected at submission: `txBadAuth` (the locked issuer can no longer sign) |
| Issuer calls SAC mint directly | rejected at submission: `txBadAuth` (the locked issuer can no longer sign) |
| An account that is not the SAC admin calls mint | failed on chain, `INVOKE_HOST_FUNCTION_TRAPPED` (the SAC requires its admin, the governor): [`f4558d84dd84…`](https://stellar.expert/explorer/testnet/tx/f4558d84dd8447b16e074a56fec136dca52f0c7f00dbe09a5fedf68a41d82aea) |
| Signer 1 proposes #1: Mint 900,000 QBOND to GBGZ…WOY6 | [`24e5c552f27a…`](https://stellar.expert/explorer/testnet/tx/24e5c552f27ac9efc55d4869e9728a2dfcd66ff46e7a8ceca7460252ce1f34d8) |
| 2nd approval of a mint over the 24h limit | rejected in simulation: governor error 114, `MintWindowExceeded` |
| Signer 1 proposes #2: Freeze GBGZ…WOY6 | [`960371afd75e…`](https://stellar.expert/explorer/testnet/tx/960371afd75e2b15f92ccfb675a7cec95dcc67bb066b4dc5b58714778f36dd91) |
| Signer 0 approves #2 -> Executed | [`990f6adaa9c3…`](https://stellar.expert/explorer/testnet/tx/990f6adaa9c356b419a8549260e73705cea68a13fb38cbe516a7819c5ad3a10b) |
| Frozen holder transfers | rejected in simulation: SAC error 11, `BalanceDeauthorizedError` |
| Signer 1 proposes #3: Unfreeze GBGZ…WOY6 | [`0d8ca4a6c6f2…`](https://stellar.expert/explorer/testnet/tx/0d8ca4a6c6f21f68c98da7c3a263a086bb5643516e8f27f0f89b3a290bc74dfb) |
| Signer 2 cancels #3, proposed by signer 1 | rejected in simulation: governor error 120, `OnlyProposerCanCancel` |
| Signer 1 withdraws its own #3 | [`c38d9f7448d9…`](https://stellar.expert/explorer/testnet/tx/c38d9f7448d9ef6ecaad09c9987f477d8ce38c6a39b8ea5d6f200a1e1d717ac3) |
| Signer 0 proposes #4: Replace signers: 2-of-3 operational, 3-of-3 control | [`725b91b9b3e4…`](https://stellar.expert/explorer/testnet/tx/725b91b9b3e409ff8078df80aee4c0ef7f009d9b736017949bdd367b19ca634e) |
| Signer 1 vetoes #4, which removes it | rejected in simulation: governor error 119, `CannotVetoOwnRemoval` |
| Signer 0 withdraws its own pending #4 | [`0948a0431133…`](https://stellar.expert/explorer/testnet/tx/0948a043113388d3629d5c2304d9cead76c2a9cca787ebf2b88f17c7b577feaa) |
| Signer 0 proposes #5: Hand asset admin to GD3Y…DNGV | [`b26f5be218c6…`](https://stellar.expert/explorer/testnet/tx/b26f5be218c63df88a42f8515700007caeea1cd7f46e269ad7fe781f5ff96903) |
| Approve_batch #5 with signer 1 twice | rejected in simulation: governor error 109, `AlreadyApproved` |
| Signers 1 and 2 approve #5 in one approve_batch -> Approved (3 of 3, timelocked 48h) | [`7c35b5470eb1…`](https://stellar.expert/explorer/testnet/tx/7c35b5470eb107b5ec318e56072fc1dca159a73db3efa2611e78716d3971d20f) |
| Execute handover before the timelock | rejected in simulation: governor error 113, `Timelocked` |
| Signer 2 vetoes #5 | [`192c3efee2ee…`](https://stellar.expert/explorer/testnet/tx/192c3efee2ee4c5a401c17310ae7b9a9b1971f0cfd7b22255164515395051ef8) |
| Execute the vetoed handover | rejected in simulation: governor error 112, `NotApproved` |

Check it yourself: `npx tsx scripts/report.ts QBOND GA5CKNIL7TAOET6NMCRW7ECNR5AE66ZFRIGBYQMQDT52O4ANIVYXBIWG --testnet`
prints `verdict: pq-governed  Post-quantum governed: Ballast Governor: 2 of 3 ML-DSA-65 signers, 3 of 3 for admin, policy and signer changes`.
Testnet is reset from time to time; [`deployments/testnet.json`](deployments/testnet.json) keeps
the record of this run.

## The mainnet scan

`npx tsx scripts/scan.ts --top 100` writes [`public/mainnet-scan.json`](public/mainnet-scan.json).
The 100 assets are the top issued assets (XLM excluded) in StellarExpert's public rating; every
finding and holder count comes from Horizon and Stellar RPC. Snapshot of 2026-12-15, ledgers
66,011,693–66,011,697:

| Finding | Assets |
|---|---|
| Someone can still create supply | 67 |
| Someone can freeze a holder (now, or after turning on a flag the issuer still controls) | 67 |
| Clawback switched on for new trustlines | 13 |
| One Ed25519 key can create supply (alone, or any one of several) | 42 |
| At least one power can be used with classical keys alone | 66 |
| Every active power rests on classical accounts only | 57 |
| Classical multisig on the issuer (2 or more keys); 5 of them also have a custom admin contract | 24 |
| Controlled only by a custom admin contract (USDT0) | 1 |
| Locked: nobody can mint, freeze, claw back or change the rules | 33 |
| SAC deployed | 68 |
| SAC admin is a contract, not the issuer | 10 |
| ... of which the admin contract exports `upgrade` (7 distinct codebases) | 10 |
| Under a post-quantum governor Ballast recognises | 0 |

The 42 single-key assets have 745,821 holdings between them (trustlines and contract balances,
summed per asset, so an account holding two of them counts twice).

Ten of these assets, including several stablecoins and tokenised funds, already moved their SAC
admin to a contract. That is the pattern Ballast builds on; Ballast adds post-quantum signers,
issuance limits, a timelock and a report anyone can check.

For those ten admin contracts Ballast reads the contract spec, calls, read-only, each zero-argument
getter that returns an address and whose name is on a fixed role list (`get_admin`, `owner`,
`get_pauser`, `get_administrator`, ...), and resolves the holder
one level deep. USDC's admin contract, for example, names four roles held by classical accounts:
admin, owner and pauser are each 2-of-4 Ed25519 multisigs and the blocklister is one Ed25519 key.
What each role may do is decided by the contract's code, which Ballast does not interpret; the
report states the role names and holders, and that the contract exports a function named
`upgrade`. KALE's admin
contract has no role getters; USDT0's owner is another contract.

These findings describe on-chain key configuration. They say nothing about how well an issuer
protects its keys, and a single key in a hardware security module is a normal setup today. The
risk they describe is a stolen key now, and a forged Ed25519 signature once a large quantum
computer exists: a Stellar account's address *is* its Ed25519 public key, so every issuer key is
already public.

## For wallets, exchanges and explorers

The scan is also published as static files next to the app (`npm run publish` regenerates them
from `public/mainnet-scan.json`; schema `ballast.issuer-control/v1` in `lib/api.ts`):

- `api/v1/index.json`: one compact row per asset (level, headline, powers and who holds them).
- `api/v1/assets/{CODE}-{ISSUER}.json`: one asset, with evidence links and its live-report path.
- `badges/{CODE}-{ISSUER}.svg`: a badge ("issuer control: one key / multisig / locked / PQ
  governed / custom contract") an issuer or explorer can embed.

A wallet can warn before a user adds a trustline to an asset one key can mint; a listing team can
attach the record to its due-diligence file. The page `#/integrate` shows live examples and the
embed snippets. Each asset page also lists the **migration plan** for that asset (`lib/plan.ts`):
the ordered steps, who must sign each one today, and what blocks it.

*Prepare* on a step builds it for the signers' own wallet, on the network the report was read from.
The issuer's classic steps (flags, lock) become an unsigned transaction envelope from the issuer at
its current Horizon sequence (fee 1,000 stroops per operation, valid one hour), with a link that
opens it in Stellar Laboratory for review and signing. Soroban steps (deploy the SAC, deploy the
governor, `set_admin`, the `is_admin` check) need simulation, so they are given as `stellar` CLI
lines with the asset, contract and network filled in. Ballast never signs or sends anything.

## Questions an issuer will ask

- **Is the lock a dead end?** No. The lock removes the issuer account's keys, not the asset's
  admin. The governor can hand the SAC admin to a newer governor (or any other contract) with a
  timelocked, vetoable `SetAdmin` that the control threshold approves. The governor has no
  upgrade function on purpose: moving to new code is a visible admin change, not a silent swap.
- **Large quantum computers do not exist yet. Why now?** Two reasons that hold today. An issuer
  key on Stellar is its public address, and for the 42 single-key assets a theft or leak of that
  one key is control of the whole asset; the governor replaces that with k-of-n approvals, a mint rate limit, a supply cap and a timelock
  with veto on control changes. And migrating takes time (new keys, new custody, signers to
  coordinate), so doing it before the threat is cheaper than during.
- **What does it cost to run?** Each approval verifies one ML-DSA-65 signature on chain (about
  3 million CPU instructions in the contract's tests), well within a Soroban transaction's limits;
  `approve_batch` puts several approvals in one transaction.
- **Do signers need special hardware?** Not for the testnet demo, which keeps seeds in the
  browser. In production a signer holds an ML-DSA-65 key wherever its custody allows (an HSM or
  an offline machine) and sends approvals as signed bundles; any device can submit them.

## How it works

```
contracts/governor/   Soroban contract (Rust, soroban-sdk 30): the Ballast Governor
lib/governor.ts       ScVal encoders that mirror the contract types, the signed digest, ML-DSA-65 / Ed25519 signing
lib/client.ts         Governor client: read state, propose / approve / execute / veto
lib/deploy.ts         The migration steps, shared by the CLI and the wizard
lib/report.ts         Issuer Control Report engine; assess() is the pure rule set
web/                  React app (static, hash-routed)
scripts/              testnet-demo.ts, report.ts, scan.ts, publish.ts
test/                 TypeScript tests, incl. conformance with the Rust contract
```

**Governor.** One instance per asset; its constructor takes the SAC address, the signers (each an
ML-DSA-65 public key, optionally with an Ed25519 key for hybrid signing), two thresholds and the
policy. The *operational* threshold covers mint, clawback and freeze; the *control* threshold covers
`SetAdmin`, `SetPolicy` and `SetSigners`. The contract requires 1 ≤ operational ≤ control ≤ number
of signers, and only `SetSigners` changes either. It has no upgrade function, so an instance keeps
the code its Wasm hash names; the report recognises a governor only by that hash, and only when it
is configured for the asset it administers.

- `propose(signer, action, memo, approval)` opens proposal *n*; the proposer's signature counts as
  the first approval, and the proposal records the threshold its action needs. `approve(n, signer,
  approval)` adds one; `approve_batch(n, approvals)` adds several in one transaction, verifies every
  signature and rejects the whole call if one fails or a signer repeats. When the threshold is met,
  a mint, clawback or freeze runs at once; `SetAdmin`, `SetPolicy` and `SetSigners` wait for the
  timelock and then anyone may call `execute(n)`. The earliest execution time and the expiry are
  written on the proposal when it is approved, so a later policy change cannot shorten them.
- `cancel(n, signer, approval)` withdraws or vetoes. The proposer may withdraw its own proposal of
  any kind while it is still pending, even a `SetSigners` that removes it. A control change, pending
  or approved, can also be vetoed by any one signer the change keeps, so one lost or stolen key
  cannot block its own rotation. A pending mint, freeze or clawback has no veto: only its proposer
  can withdraw it, so one hostile key cannot hold up incident response. As in any k-of-n scheme,
  the control-threshold signers acting together control the signer set; the timelock gives everyone
  else time to see the change coming. An approved `SetSigners` that replaces every signer cannot be
  vetoed by anyone (a control threshold of signers approved it and none is kept), so rotate in
  stages if you want a veto window.
- If a key is lost or stolen, rotate it out first: the key cannot veto its own removal, and the
  rotation starts a new epoch that voids every pending proposal, including any the stolen key
  opened. Until then it can veto other control changes and keep its own proposals open, but it
  cannot execute anything without k approvals.
- Each approval signs `sha256(XDR(SignedPayload))`, where the payload binds the network id, the
  governor address, the signer-set epoch, the proposal number, the action and the memo. ML-DSA uses
  the FIPS 204 context `ballast:approve:v1` (or `ballast:cancel:v1`), so an approval can never be
  replayed as a veto. Hybrid signers also sign `context || digest` with Ed25519.
- The proposal form, the bundle submitter and the *Details* view of every proposal row (open by
  default while a proposal is pending, so the approve buttons sit under it) show the full action:
  full addresses, every policy field with units, thresholds old → new, and
  for a signer change each signer marked added, removed, kept or changed (a hybrid signer whose
  Ed25519 key changes is *changed*, not kept). A mint limit or supply cap of 0 is accepted, so a
  `SetPolicy` can pause minting; like any policy change it needs the control threshold and waits
  out the timelock.
- The client signs only the proposal it displayed: it computes that payload's digest itself,
  never re-reads the proposal before signing, and refuses if the contract's `digest()` differs.
  A lying RPC can at worst make the transaction fail; it cannot get a signer to approve a
  different action (`test/client.test.ts` swaps the action under the client to check this).
- Mints count against a rolling window: under one policy, the sum minted in any
  `mint_window_secs` never exceeds the limit, and at most 64 mints fit in one window. A cap bounds the governor's net issuance:
  minted minus clawed back, floored at zero, so clawbacks never drive it negative (a clawback of
  older supply still lowers it while it is above zero). Durations are bounded: window and
  timelock 60 s to 1 year, proposal lifetime 5 minutes to 1 year. Mint accounting uses checked
  arithmetic: an amount that would overflow is refused as exceeding the window limit or the cap,
  never by a host panic.
- Rotating the signer set bumps an epoch, which invalidates every pending proposal.
- Storage rent: every state change extends the touched proposal and the contract instance to the
  network's maximum TTL (`env.storage().max_ttl()`) once less than half of it is left. An entry
  left untouched for longer than that is archived, not lost; any account can restore it, and the
  console still lists the other proposals and marks the unreadable one.
- Governor error codes start at 101, so they never collide with the Stellar Asset Contract's own
  codes (2 to 15); the app names which contract an error came from when the host's event log shows it.
- One ML-DSA-65 verification plus a mint costs about 3 million CPU instructions in the SDK test
  budget (the test asserts it stays under 100 million).

**Report rules** (`assess()` in `lib/report.ts`, tested in `test/report.test.ts`):

- A payment from the issuer creates supply and needs the medium threshold; clawback needs medium
  and `AUTH_CLAWBACK_ENABLED`; freezing (`SetTrustLineFlags`) needs low and `AUTH_REVOCABLE`;
  setting flags needs medium; changing signers, master weight or thresholds needs high.
- Thresholds are not independent: whoever reaches the high threshold can lower the others, so
  each power is credited to the cheaper of its own threshold and the high one (the report says
  "via the high threshold" when that route wins). If `AUTH_REVOCABLE` is off but flags are not
  immutable, freezing is still possible for whoever can both set the flag and freeze, and for a
  SAC admin other than the issuer once the issuer has set it: the SAC's `set_authorized(false)`
  checks the issuer's live `AUTH_REVOCABLE` flag.
- Key counts are exact for weighted signers: when only some keys can act alone, the report says
  how many. Only Ed25519 keys count as quantum-exposed.
- A pre-authorised transaction signer counts at its full weight, alone or with keys: only its
  hash is on the ledger, so the transaction may mint or change signers. An issuer whose
  thresholds it can reach is not reported as locked; if it reaches a threshold alone, the verdict
  is "one key can act". It
  is not an Ed25519 key, so it is not counted as quantum-exposed.
- A hash-preimage signer is labelled as such: a set containing one is not called classical or
  Ed25519 multisig, and it does not count towards "one Ed25519 key". It is not counted as
  quantum-exposed, but it is not post-quantum either: its preimage becomes public the first time it
  signs.
- A merged issuer is not "locked": anyone can recreate the account, and its old key then signs
  with full weight. The report flags it, and the migration plan blocks.
- A SAC admin other than the issuer adds its own path to mint, freeze, claw back and `set_admin`;
  only the current admin can call `set_admin`. An account admin is assessed like the issuer. A
  contract admin running the current Ballast Wasm, configured for this asset, is read through its
  `config()`; any other contract (including older Ballast builds) is reported as *custom contract,
  review its code*, and one running code behind a CAP-85 external reference names the owner who
  can swap that code. For a custom contract the report also lists its exported functions, whether
  it exports an upgrade function, and the holder of each role a zero-argument getter returns
  (read-only simulation, one level deep). The verdict does not depend on these facts.

## Limits (read before relying on it)

- **Unaudited, testnet only.** Do not put the governor in charge of a mainnet asset without an
  audit. Locking an issuer is irreversible.
- **Transactions are still Ed25519.** Stellar transaction envelopes are signed with Ed25519, so
  someone must pay fees with a classical key. In Ballast that key only pays fees; the asset's
  powers sit behind ML-DSA. Classic account signers themselves are not post-quantum.
- **The demo keeps signer seeds in the browser's localStorage.** That is a testnet convenience, not
  a custody design. Production signers would hold ML-DSA keys in an HSM or an offline signer.
- **Report scope.** Custom admin contracts are inspected, not analysed: role names come from
  getter names, and roles behind other functions (such as `get_role_member(role, i)`) are missed. Ranking comes from
  StellarExpert; its market-cap figures are not used anywhere. Clawback applies only to trustlines
  opened after the flag was set; the report notes this rather than checking each trustline.
- **Mainnet migration** is not automated here: an issuer would sign the same four steps
  (deploy SAC, deploy governor, `set_admin`, lock) with its own wallet after an audit.
  *Prepare* only builds them. Once the issuer is locked, its flags are final and it can no longer
  change its `home_domain` or any other account option, so its SEP-1 `stellar.toml` stays on the
  current domain.

## Development

```bash
# contract (Rust 1.100.0 pinned in rust-toolchain.toml, target wasm32v1-none, stellar-cli 30)
cargo test -p ballast-governor          # 40 tests, incl. fixtures shared with test/ (digest, keygen, a TS-made signature)
stellar contract build --package ballast-governor
cp target/wasm32v1-none/release/ballast_governor.wasm public/
sha256sum public/ballast_governor.wasm   # equals the Wasm hash above and the on-chain code of the governor

# client, report and app (Node 22.12+)
npm ci
npm test                                 # vitest
npm run typecheck
npm run build

# testnet and mainnet scripts
npx tsx scripts/testnet-demo.ts          # full migration + governance run, writes .ballast/
npx tsx scripts/report.ts USDC GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN
npx tsx scripts/scan.ts --top 100
```

## Reproducible build

The toolchain is pinned (`rust-toolchain.toml`: Rust 1.100.0; stellar-cli 30.0.1). CI rebuilds the
governor from source and fails unless the result is byte-identical to `public/ballast_governor.wasm`,
to the hash the report recognises (`lib/report.ts`), to the hash the wizard deploys and to the
`wasmHash` of the testnet deployment record. Anyone can compare that hash with the code hash of the
governor contract on StellarExpert.

## AI tools used

Built with Claude Code (Anthropic) as a pair programmer for code, tests and documentation. Every
on-chain result above was produced by running the code in this repository.

## License

MIT, see [LICENSE](LICENSE). Not affiliated with the Stellar Development Foundation or with any
issuer named in the scan.
