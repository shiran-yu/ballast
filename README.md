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
   freeze, clawback or pause of minting, and a separate, usually higher, threshold for changing the
   admin, the policy or the signers, or resuming minting. Mints are rate-limited and capped; a
   pause takes effect at once; control changes are timelocked; any one signer the change keeps can
   veto it. The issuer then removes every classical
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
   flags, trustline, SAC, governor (4 signers by default, 2 to approve operations and 3 to approve
   control changes, so one lost key blocks nothing; it warns when control needs every signer;
   optional hybrid Ed25519 co-signing), admin handover, issuer lock. The others are friendbot funding and an `is_admin()`
   read that must pass before the lock.
3. **Governor console**: propose a mint as signer 0, approve as signer 1, and the mint executes.
   Try a mint above the 24 h limit, freeze and unfreeze a holder, change the policy, or rotate a
   signer to a fresh ML-DSA key (add, remove, change the threshold). Control changes are
   timelocked; the wizard defaults to 120 s so you can watch them become executable (production
   would use 48 h). After a rotation executes, the old key can no longer approve anything.
   *Pause minting* takes effect as soon as two signers approve it; *Unpause minting* is a
   timelocked control change. The list pages back 20 proposals at a time and jumps to any number,
   and a banner above it lists every open control change, found by reading all proposals, with the
   time left until it can execute.
4. **Two devices, no shared seeds**: open the console in a second browser holding only one
   signer's seed, press *Copy approval*, and paste the bundle into the first browser's *Submit an
   approval bundle*. The bundle is checked against the proposal on chain (network, governor,
   proposal, epoch, digest, signature) before anything is sent; several bundles go in one
   `approve_batch` transaction. The submitter refuses what the contract would refuse (an expired
   proposal, a cancel from a signer who may not cancel). A new device can join without moving a
   seed: it creates a key under *Become a signer from this device*, and a proposer pastes its
   public key under *Change signers*.
5. Open **Control report** from the console: the asset now reads *Post-quantum governed*.

![Governor console: the reference governor after a signer rotation and an emergency pause, every proposal with its full details](docs/governor.png)

No time for the wizard? `#/govern` has *Open the reference governor*: the testnet governor from
the table below, read-only.

Fees are paid by a testnet account the browser creates and funds with friendbot. It holds no
authority over the asset. A static build (`npm run build`, then serve `dist/`) works from any host.

## On-chain evidence (testnet)

Reference run of `scripts/testnet-demo.ts` (record: [`deployments/testnet.json`](deployments/testnet.json)).
It uses a 90 s timelock so control changes execute within the run (production would use 48 h).
Two control changes execute on chain: a rotation of signer 1 to a fresh ML-DSA key, after which
the old key's signature no longer verifies and a proposal opened before the rotation is refused,
and an emergency pause (mint limit 0), after which a mint is refused. The reference asset is
therefore left paused.

| | ID |
|---|---|
| Governor contract | [`CCFYGRVQH25NRLVPU754IKTEJV2XYKXE47XD3ARV4LG3U2CMFMJYUBVD`](https://stellar.expert/explorer/testnet/contract/CCFYGRVQH25NRLVPU754IKTEJV2XYKXE47XD3ARV4LG3U2CMFMJYUBVD) |
| Governor Wasm hash | `83399008b397cf917512bc9125d2b71d479b3b1871e92c743d1bdc661c735a08` |
| Asset `QBOND` SAC | [`CDMXFPADXYTKERRURP7OVYBKPVFL65OXMDIUYQ2CO4HC3KYMDO4XUGYF`](https://stellar.expert/explorer/testnet/contract/CDMXFPADXYTKERRURP7OVYBKPVFL65OXMDIUYQ2CO4HC3KYMDO4XUGYF) |
| Issuer (locked) | [`GD4BTCIXF6ATPSXTQFLXH77HAGKUN4IHLJOKRZVLY646DNOGUTIIHUMN`](https://stellar.expert/explorer/testnet/account/GD4BTCIXF6ATPSXTQFLXH77HAGKUN4IHLJOKRZVLY646DNOGUTIIHUMN) |

| Step | Transaction or result |
|---|---|
| Issuer sets AUTH_REVOCABLE + AUTH_CLAWBACK_ENABLED | [`05693edc3227…`](https://stellar.expert/explorer/testnet/tx/05693edc3227504d94c6651073807c0942d6faed53a1333dff3c69289f367a7e) |
| Holder opens a QBOND trustline | [`e16d6759bf32…`](https://stellar.expert/explorer/testnet/tx/e16d6759bf3276ad59b045c79364eeae41c9c39931b2b065615b07aaf77387b8) |
| Deploy Stellar Asset Contract CDMXFPADXYTKERRURP7OVYBKPVFL65OXMDIUYQ2CO4HC3KYMDO4XUGYF | [`0670c1146f65…`](https://stellar.expert/explorer/testnet/tx/0670c1146f656d7fdbfcd2402d435cc2286ee3bed83f94e7fa5d18c1018867e3) |
| Upload governor wasm 83399008b397cf917512bc9125d2b71d479b3b1871e92c743d1bdc661c735a08 | [`563332080403…`](https://stellar.expert/explorer/testnet/tx/5633320804034d9caa6f62173d4be48950f2328433b7f196207d8a1daa39329c) |
| Deploy governor CCFYGRVQH25NRLVPU754IKTEJV2XYKXE47XD3ARV4LG3U2CMFMJYUBVD (ML-DSA-65: 2-of-3 operational, 3-of-3 control) | [`085bd61827e6…`](https://stellar.expert/explorer/testnet/tx/085bd61827e645d058ec8f4a4a83c1f39775cea22a6024aa4ee9d2b3c900d44e) |
| Issuer hands SAC admin to the governor | [`6df2f30e7258…`](https://stellar.expert/explorer/testnet/tx/6df2f30e7258ec0c493e7e9866a108e4750fb19b7146ea5a91e09025b8230e2a) |
| Issuer locks its Ed25519 master key (weight 0) | [`bcba76f9f3cf…`](https://stellar.expert/explorer/testnet/tx/bcba76f9f3cfa965678fbd58eeebbb6f0198b738390b49f40cf361e0d1e2a5ea) |
| Signer 0 proposes #0: Mint 250,000 QBOND to GBLF…IGBN | [`1f49619a9960…`](https://stellar.expert/explorer/testnet/tx/1f49619a996086abb764dbb90b5b391fde4e6e3c2a8487ddd5ce9c51bd401f48) |
| Signer 2 approves #0 -> Executed | [`0486cddbedbb…`](https://stellar.expert/explorer/testnet/tx/0486cddbedbb51be645c6308e6e41bb88f733dc74ba84e3177bb0df2aed461d4) |
| Issuer pays QBOND with its locked classic key | rejected at submission: `txBadAuth` (the locked issuer can no longer sign) |
| Issuer calls SAC mint directly | rejected at submission: `txBadAuth` (the locked issuer can no longer sign) |
| An account that is not the SAC admin calls mint | failed on chain, `INVOKE_HOST_FUNCTION_TRAPPED` (the SAC requires its admin, the governor): [`28d2dbb199f8…`](https://stellar.expert/explorer/testnet/tx/28d2dbb199f8d146cec1e9b926b29aa9092734e1e03bb77aa01b7e79434870aa) |
| Signer 1 proposes #1: Mint 900,000 QBOND to GBLF…IGBN | [`0d2c488d3564…`](https://stellar.expert/explorer/testnet/tx/0d2c488d3564bf1d54b89d47e89aefa51d256f24ce289c7b486d5f8381319695) |
| 2nd approval of a mint over the 24h limit | rejected in simulation: governor error 114, `MintWindowExceeded` |
| Signer 1 proposes #2: Freeze GBLF…IGBN | [`70a4f9ccb384…`](https://stellar.expert/explorer/testnet/tx/70a4f9ccb384d806c8bd452eafc7503e703029614a18eee4687296df54ece822) |
| Signer 0 approves #2 -> Executed | [`0c0c543004a5…`](https://stellar.expert/explorer/testnet/tx/0c0c543004a5fcb6cdb00a8285b44d8c78436948be346678e12f1ef9a529a46d) |
| Frozen holder transfers | rejected in simulation: SAC error 11, `BalanceDeauthorizedError` |
| Signer 1 proposes #3: Unfreeze GBLF…IGBN | [`c28dbd771791…`](https://stellar.expert/explorer/testnet/tx/c28dbd771791b33945a2bd52aabb950331a80037d3de088d9a31c915550aefdc) |
| Signer 2 cancels #3, proposed by signer 1 | rejected in simulation: governor error 120, `OnlyProposerCanCancel` |
| Signer 1 withdraws its own #3 | [`5816e515ebab…`](https://stellar.expert/explorer/testnet/tx/5816e515ebab1b768ada5b80751b125b4291a8b5ba59a02756912d91cb0a3d63) |
| Signer 0 proposes #4: Replace signers: 2-of-3 operational, 3-of-3 control | [`5d8e42d7d62f…`](https://stellar.expert/explorer/testnet/tx/5d8e42d7d62f02878a31a23e99a8469ba69ad6d91356aa465131edfb0402a14c) |
| Signer 1 vetoes #4, which removes it | rejected in simulation: governor error 119, `CannotVetoOwnRemoval` |
| Signer 0 withdraws its own pending #4 | [`04f432a5d080…`](https://stellar.expert/explorer/testnet/tx/04f432a5d0806a91dbf10e3468c0a5d8214dbff2283be1dd9160c2a516bfe973) |
| Signer 0 proposes #5: Hand asset admin to GAMJ…KEDF | [`0ea83d6d2688…`](https://stellar.expert/explorer/testnet/tx/0ea83d6d2688182ee2e3bd0506f5d88faa6826b02bb35cdffee1206979d7b36f) |
| Approve_batch #5 with signer 1 twice | rejected in simulation: governor error 109, `AlreadyApproved` |
| Signers 1 and 2 approve #5 in one approve_batch -> Approved (3 of 3, timelocked 90s) | [`811523097557…`](https://stellar.expert/explorer/testnet/tx/8115230975579838b09eb883ef424f873d8042125194af89b7ecfad4b22d6c2d) |
| Execute handover before the timelock | rejected in simulation: governor error 113, `Timelocked` |
| Signer 2 vetoes #5 | [`12cc47d6f052…`](https://stellar.expert/explorer/testnet/tx/12cc47d6f05263e8ff4231d423f6d3dd776439abf11e6c1227e1435ac3d4a715) |
| Execute the vetoed handover | rejected in simulation: governor error 112, `NotApproved` |
| Signer 0 proposes #6: Replace signers: 2-of-3 operational, 3-of-3 control | [`a747a430b72b…`](https://stellar.expert/explorer/testnet/tx/a747a430b72bfcec0a69a120c06a111b6e14e7c51db8cfadce959367b8f3962a) |
| Signers 1 and 2 approve #6 in one approve_batch -> Approved (3 of 3, timelocked 90s; execute_after 1797352018) | [`defb8dbe9b0c…`](https://stellar.expert/explorer/testnet/tx/defb8dbe9b0c52880ba949dd0fca5af89f7df20b152240307e5010fbac5a8cf3) |
| Signer 2 proposes #7: Mint 1 QBOND to GBLF…IGBN | [`fd4c21e34c2c…`](https://stellar.expert/explorer/testnet/tx/fd4c21e34c2cc35b37e8e8d4d3cdde3bd8175583658037cdbac46f782b288b04) |
| Execute #6 -> Executed | [`f9f1fb58d337…`](https://stellar.expert/explorer/testnet/tx/f9f1fb58d33706055b0c24cd51711c91de1c8f3872ddab095e2ab4a77813f82d) |
| Signer 0 approves #7, opened under epoch 0 | rejected in simulation: governor error 111, `StaleSignerSet` |
| Signer 0 proposes #8: Unfreeze GBLF…IGBN | [`c94a3305938d…`](https://stellar.expert/explorer/testnet/tx/c94a3305938d73da90c2725b82ba9f917a25e8ee2d8dbd9ea0c44db21395eadf) |
| Signer 1 approves #8 -> Executed | [`d2601b750f9f…`](https://stellar.expert/explorer/testnet/tx/d2601b750f9f6fa1ca223be03ae240f5547d71192ceba6c8ecaed08b72123319) |
| Signer 0 proposes #9: Mint 1 QBOND to GBLF…IGBN | [`22ca9332471b…`](https://stellar.expert/explorer/testnet/tx/22ca9332471bc0d6c598712125cc2de658ac21214e878ec43eb771252faa21b9) |
| Removed signer 1 key approves #9 | rejected in simulation: the ML-DSA-65 signature does not verify under the rotated-in key (`Error(Crypto, InvalidInput)`) |
| Signer 1 approves #9 -> Executed | [`4b037b79fd00…`](https://stellar.expert/explorer/testnet/tx/4b037b79fd008aa7f47c872542e6f7bdab01d9961faae8ccb000aa7c170b21a1) |
| Signer 0 proposes #10: Change policy: 0 per 86400s, cap 10,000,000, timelock 90s, TTL 604800s | [`784f0b7e2f2a…`](https://stellar.expert/explorer/testnet/tx/784f0b7e2f2a67f06b181568a8666022e02e288cde865aad5091e9ac6870775b) |
| Signers 1 and 2 approve #10 in one approve_batch -> Approved (3 of 3 with the new signer 1, timelocked 90s; execute_after 1797352143) | [`2ddd0bff7816…`](https://stellar.expert/explorer/testnet/tx/2ddd0bff78166f0c6b92e46eb88940f64ecfd4415670c04211508daef01e2dfe) |
| Execute #10 -> Executed | [`fc137396a6cb…`](https://stellar.expert/explorer/testnet/tx/fc137396a6cb4cd7d9be3ca17d19687d69da25358e9e4ed43658369ac38fb4d5) |
| Signer 1 proposes #11: Mint 1 QBOND to GBLF…IGBN | [`b1ae4b305791…`](https://stellar.expert/explorer/testnet/tx/b1ae4b305791cd3ca53affef417e554e7b41ef39619da01dc7c2037f22bc5a7b) |
| Threshold approval of #11 while paused | rejected in simulation: governor error 114, `MintWindowExceeded` |

Check it yourself: `npx tsx scripts/report.ts QBOND GD4BTCIXF6ATPSXTQFLXH77HAGKUN4IHLJOKRZVLY646DNOGUTIIHUMN --testnet`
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
| ... of which the admin contract's code can be replaced (exports `upgrade`, or a CAP-85 code owner; 7 distinct codebases) | 10 |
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

Any asset, not only the 100 in the snapshot, can be checked live from a checkout:

```bash
npm run report -- USDC GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN --json
npm run report -- XRP GBXRPL45NPHCVMFFAYZVUVFFVKSIZ362ZXFP7I2ETNQ3QKZMFLPRDTD5 --fail-on single-key,quantum-exposed
# exit 3: "fail-on matched: single-key, quantum-exposed" (a listing or CI gate)
```

A wallet can warn before a user adds a trustline to an asset one key can mint; a listing team can
attach the record to its due-diligence file. The page `#/integrate` shows live examples and the
embed snippets. Each asset page also lists the **migration plan** for that asset (`lib/plan.ts`):
the ordered steps, who must sign each one today, and what blocks it.

*Prepare* on a step builds it for the signers' own wallet, on the network the report was read from.
The issuer's classic steps (flags, lock) become an unsigned transaction envelope from the issuer at
its current Horizon sequence (fee 1,000 stroops per operation, valid one hour), with a link that
opens it in Stellar Laboratory for review and signing. Soroban steps (deploy the SAC, deploy the
governor, `set_admin`, the `is_admin` check) need simulation, so they are given as `stellar` CLI
lines with the asset, contract and network filled in. Ballast never signs or sends anything. The lock
transaction removes the other signers and zeroes the master weight in one transaction; Stellar
checks every operation's signatures against the account as it was before the transaction, so a
multisig issuer signs it once at its high threshold. Checked on testnet with a USDC-like issuer
(master weight 0, two keys, thresholds 2):
[`35012145f434…`](https://stellar.expert/explorer/testnet/tx/35012145f434ddfb53499ca3193b5122e31c1183ca277581a3584815a158a6d0).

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
policy. The *operational* threshold covers mint, clawback, freeze and `PauseMinting`; the *control*
threshold covers `SetAdmin`, `SetPolicy`, `SetSigners` and `UnpauseMinting`. The contract requires
1 ≤ operational ≤ control ≤ number of signers, and only `SetSigners` changes either. Keep control
below the number of signers (the wizard and the deploy template use 2 and 3 of 4): when control
needs every signer, one lost key blocks every control change, including the rotation that would
replace it; the wizard and the console warn about that. It has no upgrade function, so an instance keeps
the code its Wasm hash names; the report recognises a governor only by that hash, and only when it
is configured for the asset it administers.

- `propose(signer, action, memo, approval)` opens proposal *n*; the proposer's signature counts as
  the first approval, and the proposal records the threshold its action needs. `approve(n, signer,
  approval)` adds one; `approve_batch(n, approvals)` adds several in one transaction, verifies every
  signature and rejects the whole call if one fails or a signer repeats. When the threshold is met,
  a mint, clawback, freeze or pause runs at once; `SetAdmin`, `SetPolicy`, `SetSigners` and
  `UnpauseMinting` wait for the timelock and then anyone may call `execute(n)`. The earliest execution time and the expiry are
  written on the proposal when it is approved, so a later policy change cannot shorten them.
- `cancel(n, signer, approval)` withdraws or vetoes. The proposer may withdraw its own proposal of
  any kind while it is still pending, even a `SetSigners` that removes it. A control change, pending
  or approved, can also be vetoed by any one signer the change keeps, so one lost or stolen key
  cannot block its own rotation. A pending mint, freeze, clawback or pause has no veto: only its
  proposer can withdraw it, so one hostile key cannot hold up incident response. As in any k-of-n scheme,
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
  the FIPS 204 context `ballast:propose:v1` for the proposer's own signature, `ballast:approve:v1`
  for every later approval and `ballast:cancel:v1` for a withdrawal or veto, so no signature can
  be replayed as another kind: a signer that front-runs a proposal with the same action and number
  cannot submit the victim's proposal signature as its approval. Hybrid signers also sign
  `context || digest` with Ed25519.
- `PauseMinting` is the emergency brake: once the operational threshold approves it, every `Mint`
  fails with `MintingPaused` (123) until `UnpauseMinting`, a timelocked control change, executes.
  A mint that failed while paused stays pending and can be approved again afterwards. Freeze and
  clawback keep working while minting is paused.
- `SetAdmin` naming the governor itself is refused (`AdminIsGovernor`, 124): the asset would be
  left with an admin that can never act. The console also warns before proposing a new admin that
  is neither an existing account (Horizon) nor a deployed contract (RPC).
- The proposal form, the bundle submitter and the *Details* view of every proposal row (open by
  default while a proposal is pending, so the approve buttons sit under it) show the full action:
  full addresses, every policy field with units, thresholds old → new, and
  for a signer change each signer marked added, removed, kept or changed (a hybrid signer whose
  Ed25519 key changes is *changed*, not kept). A mint limit or supply cap of 0 is also accepted,
  so a `SetPolicy` can stop minting for good; like any policy change it needs the control threshold
  and waits out the timelock (`PauseMinting` is the immediate path).
- The console's proposal list shows 20 at a time with *Load older* and *Jump to #*, and above it
  lists every open (pending or approved) control change, found by reading every proposal id six at
  a time, so a flood of newer proposals cannot push a timelocked `SetAdmin` out of view.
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
  budget (the test asserts it stays between 2.5 and 3.5 million).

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
  only the current admin can call `set_admin`. An account admin is assessed like the issuer, with
  the same notes on pre-authorised and hash-preimage signers. A
  contract admin running the current Ballast Wasm, configured for this asset, is read through its
  `config()`; any other contract (including older Ballast builds) is reported as *custom contract,
  review its code*. For a custom contract the report also lists its exported functions, whether
  it exports an upgrade function, and the holder of each role a zero-argument getter returns
  (read-only simulation, one level deep). A contract running code behind a CAP-85 external
  reference counts as upgradeable: its code can be replaced by its code owner, whose keys are
  resolved like a role holder's. The verdict does not depend on these facts.
- The verdict is *custom contract* only when every authority that can act is a contract. An
  issuer that can still act beside a contract admin is reported by its own signers (one key or
  multisig), even when they are not Ed25519 keys.
- `AUTH_REQUIRED` is a note, not a fifth power: new holders need approval (trustline
  authorization at the issuer's low threshold, or SAC `set_authorized` by the admin), and the note
  names who can give it. It decides who may join, not what existing holders keep, so the verdict
  and the API's four powers are unchanged.
- Native XLM (`npm run report -- XLM native`, page `#/asset/public/XLM/native`) has no issuer
  account and its asset contract has no admin: every power is off, and the verdict is *locked*
  with the headline "Native XLM: no issuer; supply follows protocol rules". An issued asset coded
  `XLM` is reported with its issuer like any other.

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
cargo test -p ballast-governor          # 44 tests, incl. fixtures shared with test/ (digest, keygen, TS-made approve and propose signatures)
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
npm run report -- USDC GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN
npm run report -- XLM native              # native lumens: no issuer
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
