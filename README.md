# Ballast

**Know who can print your Stellar asset, and move that power behind post-quantum signatures.**

**Live:** https://shiran-yu.github.io/ballast/ (static site, no wallet needed; the governor runs on testnet)

**Video (2:57, narrated, captioned):** https://youtu.be/J_q_a8Urc40

On 2026-12-15 (mainnet ledgers 66,013,230–66,013,235), **42 of the 100 top-rated issued Stellar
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

![Governor console: the reference governor (2 of 4, 3 of 4 for control) after a signer rotation, an instant pause and a timelocked unpause](docs/governor.png)

No time for the wizard? `#/govern` has *Open the reference governor*: the testnet governor from
the table below, read-only.

Fees are paid by a testnet account the browser creates and funds with friendbot. It holds no
authority over the asset. A static build (`npm run build`, then serve `dist/`) works from any host.

## On-chain evidence (testnet)

Reference run of `scripts/testnet-demo.ts` (record: [`deployments/testnet.json`](deployments/testnet.json)).
It uses a 90 s timelock so control changes execute within the run (production would use 48 h).
The governor has four signers (2 of 4 for operations, 3 of 4 for control changes). Signers 0, 2
and 3 rotate out signer 1 without its cooperation (its veto is refused), after which its old key's
signature no longer verifies and a proposal opened before the rotation is refused. An instant
pause stops minting with the operational threshold; the timelocked unpause then executes and a
held mint goes through. A proposal signature replayed as an approval is refused.

| | ID |
|---|---|
| Governor contract | [`CDWI3NBTQOKB2KPFXFZG7GV64NY5ADOGM4HAAVP3RF7C6NIVC4F3VXXO`](https://stellar.expert/explorer/testnet/contract/CDWI3NBTQOKB2KPFXFZG7GV64NY5ADOGM4HAAVP3RF7C6NIVC4F3VXXO) |
| Governor Wasm hash | `faa84a6826460a4b9c036de134429d79a9570d7fb5fa9fda3d3c210871657c5e` |
| Asset `QBOND` SAC | [`CAIVHRPKR3HRX7WETESZVYR3UQNH5GIBDVLTKCYBEG47535K5R6FTU65`](https://stellar.expert/explorer/testnet/contract/CAIVHRPKR3HRX7WETESZVYR3UQNH5GIBDVLTKCYBEG47535K5R6FTU65) |
| Issuer (locked) | [`GCRKQ6YYGTNXMFSYYNXSQKSV6VTISQ4WQWI6LWCC5DRRAARPFEWAJTMV`](https://stellar.expert/explorer/testnet/account/GCRKQ6YYGTNXMFSYYNXSQKSV6VTISQ4WQWI6LWCC5DRRAARPFEWAJTMV) |

| Step | Transaction or result |
|---|---|
| Issuer sets AUTH_REVOCABLE + AUTH_CLAWBACK_ENABLED | [`ca3a5c8bc838…`](https://stellar.expert/explorer/testnet/tx/ca3a5c8bc8380c828c1a91068c9aeac9f7fd298137feb9d8f89b89cbe544478b) |
| Holder opens a QBOND trustline | [`63358a8d8a0f…`](https://stellar.expert/explorer/testnet/tx/63358a8d8a0feb83c3a475d881db5b21df7c84bf42e97df71c653ac7cd4f3e8e) |
| Deploy Stellar Asset Contract CAIVHRPKR3HRX7WETESZVYR3UQNH5GIBDVLTKCYBEG47535K5R6FTU65 | [`585710229706…`](https://stellar.expert/explorer/testnet/tx/585710229706374281d67228afd3e7a82850a4a7f0e225b664b8b9db005f0271) |
| Upload governor wasm faa84a6826460a4b9c036de134429d79a9570d7fb5fa9fda3d3c210871657c5e | [`1592ec546271…`](https://stellar.expert/explorer/testnet/tx/1592ec546271b6052ad93276424c79571af2645b7a5e8c47b21f6a650332ab4f) |
| Deploy governor CDWI3NBTQOKB2KPFXFZG7GV64NY5ADOGM4HAAVP3RF7C6NIVC4F3VXXO (ML-DSA-65: 2-of-4 operational, 3-of-4 control) | [`d4c1f0cb727c…`](https://stellar.expert/explorer/testnet/tx/d4c1f0cb727c4d14f3dfe41a78f7f59f45105d2d2885295167b06098001a3147) |
| Issuer hands SAC admin to the governor | [`a082cf774aac…`](https://stellar.expert/explorer/testnet/tx/a082cf774aacb1dd6ade9b061372adb32363355f5f54eaf8124e064c9d64c7f6) |
| Issuer locks its Ed25519 master key (weight 0) | [`b533fe70d7e7…`](https://stellar.expert/explorer/testnet/tx/b533fe70d7e72ed3d92dca0a04438c84e9185ddb1e20f386cd8be183d7bde7bf) |
| Signer 0 proposes #0: Mint 250,000 QBOND to GAGS…VSYY | [`0cf8fa9a43d1…`](https://stellar.expert/explorer/testnet/tx/0cf8fa9a43d1b9f4d8b2fda02290741d9cf6b8cab43927eba0935c9bb4fdb21b) |
| Signer 2 approves #0 -> Executed | [`3501c09991de…`](https://stellar.expert/explorer/testnet/tx/3501c09991de0b126487bc0d63b6f40815f3765a80ed902154e9632491e190a1) |
| Issuer pays QBOND with its locked classic key | rejected at submission: `txBadAuth` (the locked issuer can no longer sign) |
| Issuer calls SAC mint directly | rejected at submission: `txBadAuth` (the locked issuer can no longer sign) |
| An account that is not the SAC admin calls mint | failed on chain, `INVOKE_HOST_FUNCTION_TRAPPED` (the SAC requires its admin, the governor): [`bd4c85d09352…`](https://stellar.expert/explorer/testnet/tx/bd4c85d09352df48ee1ffb149e37ea29e6733244efb61e752fbe9f52465e6a5a) |
| Signer 1 proposes #1: Mint 900,000 QBOND to GAGS…VSYY | [`47ed1eae6d32…`](https://stellar.expert/explorer/testnet/tx/47ed1eae6d3229ef4f7db8675bc33e585a766e7759ec699464359bacab0f63c7) |
| 2nd approval of a mint over the 24h limit | rejected in simulation: governor error 114, `MintWindowExceeded` |
| Signer 1 proposes #2: Freeze GAGS…VSYY | [`ccd3ecbab923…`](https://stellar.expert/explorer/testnet/tx/ccd3ecbab923cfae2baec717e3067c8c24b27041db241a5eabbf105f2a21e976) |
| Signer 0 approves #2 -> Executed | [`499fa798f2e1…`](https://stellar.expert/explorer/testnet/tx/499fa798f2e1a6bd3cd7f5f9764b26bfb0fe7ad17a278f4936b3b2ab21758cf7) |
| Frozen holder transfers | rejected in simulation: SAC error 11, `BalanceDeauthorizedError` |
| Signer 1 proposes #3: Unfreeze GAGS…VSYY | [`3e20e4aadc85…`](https://stellar.expert/explorer/testnet/tx/3e20e4aadc8516bd44a51daaa479d08ea76d5200de8a3cabfc800dfe6af12f99) |
| Signer 2 cancels #3, proposed by signer 1 | rejected in simulation: governor error 120, `OnlyProposerCanCancel` |
| Signer 1 withdraws its own #3 | [`0a756554870a…`](https://stellar.expert/explorer/testnet/tx/0a756554870a87a73e80c72cc8ef823fa8abc221e372dae28df8b8b74d70100e) |
| Signer 0 proposes #4: Replace signers: 2-of-4 operational, 3-of-4 control | [`52d59d7be664…`](https://stellar.expert/explorer/testnet/tx/52d59d7be664fe9941e7c9c55da830e02c3cc77bd4b5c05305cba350fd34eee7) |
| Signer 1 vetoes #4, which removes it | rejected in simulation: governor error 119, `CannotVetoOwnRemoval` |
| Signer 0 withdraws its own pending #4 | [`8e24d1619b9f…`](https://stellar.expert/explorer/testnet/tx/8e24d1619b9ff879767a75d28844c0f6c3bbe7ff60cfa7f7b3ae05ca3c6a803d) |
| Signer 1 proposes #5: Hand asset admin to GBMB…V3LR | [`c62d0dd9efb6…`](https://stellar.expert/explorer/testnet/tx/c62d0dd9efb6bcc38cfe54552fb16adb3bdd43466a17745ae6e6d75a1c167375) |
| Signer 0's proposal signature for #5 replayed as its approval | rejected in simulation: a proposal signature (context `ballast:propose:v1`) does not verify as an approval (`Error(Crypto, InvalidInput)`) |
| Propose handing the asset admin to the governor itself | rejected in simulation: governor error 124, `AdminIsGovernor` |
| Approve_batch #5 with signer 2 twice | rejected in simulation: governor error 109, `AlreadyApproved` |
| Signers 0 and 2 approve #5 in one approve_batch -> Approved (3 of 4, timelocked 90s; execute_after 1797357238) | [`20a6d2518fb9…`](https://stellar.expert/explorer/testnet/tx/20a6d2518fb997a435085b2bb1ad6339fdce3c7f04b7d1b94d309904694f3ad1) |
| Execute handover before the timelock | rejected in simulation: governor error 113, `Timelocked` |
| Signer 3 vetoes #5 | [`90c985294854…`](https://stellar.expert/explorer/testnet/tx/90c985294854232b4850f63ad0113c5b607398077a45ccb38a9ec0c0d381a8f7) |
| Execute the vetoed handover | rejected in simulation: governor error 112, `NotApproved` |
| Signer 0 proposes #6: Replace signers: 2-of-4 operational, 3-of-4 control | [`e421ab30a348…`](https://stellar.expert/explorer/testnet/tx/e421ab30a34839331e2a3871661d8977d2c02da14a7b5bcaf0f58deac88dd700) |
| Signers 2 and 3 approve #6 in one approve_batch -> Approved (3 of 4 without signer 1, timelocked 90s; execute_after 1797357253) | [`1e94f626f40a…`](https://stellar.expert/explorer/testnet/tx/1e94f626f40a3053cd50848a6582f43d34560329bae2704aa424466cc7142d0d) |
| Signer 1 vetoes the approved #6, which removes it | rejected in simulation: governor error 119, `CannotVetoOwnRemoval` |
| Signer 2 proposes #7: Mint 1 QBOND to GAGS…VSYY | [`bbf150a81396…`](https://stellar.expert/explorer/testnet/tx/bbf150a813962f2bb030affe580634c469b86fce30e8a6717411227f32f994aa) |
| Execute #6 -> Executed | [`a90b2fce8c76…`](https://stellar.expert/explorer/testnet/tx/a90b2fce8c76c21c98f3da209cf74ac3474140786b5cb711dbddb75c72a0c211) |
| Signer 0 approves #7, opened under epoch 0 | rejected in simulation: governor error 111, `StaleSignerSet` |
| Signer 0 proposes #8: Unfreeze GAGS…VSYY | [`eb8feba71541…`](https://stellar.expert/explorer/testnet/tx/eb8feba7154109c6782a2e3bd6328e737ff85aacfe482bd8f382257c1028f977) |
| Signer 1 approves #8 -> Executed | [`d607e4bea9ac…`](https://stellar.expert/explorer/testnet/tx/d607e4bea9ac7b2724ce3341ceaad86de5a324cc222d6da17a6a11ed41824712) |
| Signer 0 proposes #9: Mint 1 QBOND to GAGS…VSYY | [`ddfcd8f40a8d…`](https://stellar.expert/explorer/testnet/tx/ddfcd8f40a8d41a14d6c3f4a475edbea306e9166ae988c0a254b003caafbdeb4) |
| Removed signer 1 key approves #9 | rejected in simulation: the ML-DSA-65 signature does not verify under the rotated-in key (`Error(Crypto, InvalidInput)`) |
| Signer 1 approves #9 -> Executed | [`3fc7ae5b8199…`](https://stellar.expert/explorer/testnet/tx/3fc7ae5b8199302c682b20893c05a2865e8b91d3fd8db9c2ce20baf0341299a7) |
| Signer 3 proposes #10: Pause minting | [`01a32d15279c…`](https://stellar.expert/explorer/testnet/tx/01a32d15279c31a1528a93c1adf62238572ba0941440afdc9d954f399ec0919c) |
| Signer 2 approves #10 -> Executed | [`5c23fbc60322…`](https://stellar.expert/explorer/testnet/tx/5c23fbc60322a4258bf8e2dc03be446b7afca82db6b949e64e79f12bcd190e01) |
| Signer 1 proposes #11: Mint 1 QBOND to GAGS…VSYY | [`bbbb6bfb4d99…`](https://stellar.expert/explorer/testnet/tx/bbbb6bfb4d999d98fc7fd267e0e7f19aa153e3a18fe32f61d54e503e1b285e54) |
| Threshold approval of #11 while paused | rejected in simulation: governor error 123, `MintingPaused` |
| Signer 0 proposes #12: Unpause minting | [`bc30cfecfdce…`](https://stellar.expert/explorer/testnet/tx/bc30cfecfdcea511f8f9bffeb5806db4a36a43b9fee8415d38b2e46cb08ee8af) |
| Signers 1 and 2 approve #12 in one approve_batch -> Approved (3 of 4 with the new signer 1, timelocked 90s; execute_after 1797357398) | [`9abce421e0fd…`](https://stellar.expert/explorer/testnet/tx/9abce421e0fd165280c78cbad10bde475c8e4adad8f7c62400906d5127649e2e) |
| Execute unpause #12 before the timelock | rejected in simulation: governor error 113, `Timelocked` |
| Execute #12 -> Executed | [`85102c47ba07…`](https://stellar.expert/explorer/testnet/tx/85102c47ba0769685b3db1d87cd77ece1946dc69a298fce070571af4544c06d5) |
| Signer 0 approves #11 -> Executed | [`555f95d20c7a…`](https://stellar.expert/explorer/testnet/tx/555f95d20c7a5396db9378356499eab84347c78d6db9398624a362d4cf2e91ad) |

Check it yourself: `npx tsx scripts/report.ts QBOND GCRKQ6YYGTNXMFSYYNXSQKSV6VTISQ4WQWI6LWCC5DRRAARPFEWAJTMV --testnet`
prints `verdict: pq-governed  Post-quantum governed: Ballast Governor: 2 of 4 ML-DSA-65 signers, 3 of 4 for admin, policy and signer changes`.
Testnet is reset from time to time; [`deployments/testnet.json`](deployments/testnet.json) keeps
the record of this run. After a reset, `npx tsx scripts/testnet-demo.ts --out deployments/testnet.json` rebuilds
the whole reference deployment (about 10 minutes; friendbot pays the fees), and the wizard always
starts from a fresh asset.

## The mainnet scan

`npx tsx scripts/scan.ts --top 100` writes [`public/mainnet-scan.json`](public/mainnet-scan.json).
The 100 assets are the top issued assets (XLM excluded) in StellarExpert's public rating; every
finding and holder count comes from Horizon and Stellar RPC. Snapshot of 2026-12-15, ledgers
66,013,230–66,013,235:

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

The 42 single-key assets have 745,841 holdings between them (trustlines and contract balances,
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
from `public/mainnet-scan.json`; schema `ballast.issuer-control/v1` in `lib/api.ts`). The hosted
copy is the committed snapshot, so its numbers match this README; running the `pages` workflow by
hand rescans mainnet and republishes:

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
(master weight 0, two keys, thresholds 2) by `scripts/multisig-lock-check.ts`:
[`635a3b385215…`](https://stellar.expert/explorer/testnet/tx/635a3b3852152bdcd032488cc0e9d247943f2d222bf3a27a2cd5153d849ff496).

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
- **What does it cost to run?** An approval that verifies one ML-DSA-65 signature and executes a
  mint costs about 3 million CPU instructions in the contract's tests, well within a Soroban transaction's limits;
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
scripts/              testnet-demo.ts, multisig-lock-check.ts, report.ts, scan.ts, publish.ts, screenshots.ts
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
  proposer can withdraw it, so one hostile key cannot cancel incident response (by opening proposals of its own it can
  only make an honest proposer sign again for the next proposal number). As in any k-of-n scheme,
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
  (level `fixed` in the CLI and the API)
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
- **What the console checks and the contract does not.** The contract accepts a mint or clawback
  aimed at the governor or the asset contract itself; the console refuses to propose one, and the
  proposal still needs k approvals.
- **Mainnet migration** is not automated here: an issuer would sign the steps *Prepare* lists
  (flags, deploy SAC, deploy governor, `set_admin`, the `is_admin` check, lock) with its own wallet
  after an audit.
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
on-chain result above was produced by running the code in this repository
(`scripts/testnet-demo.ts`, and `scripts/multisig-lock-check.ts` for the multisig lock).

## License

MIT, see [LICENSE](LICENSE). Not affiliated with the Stellar Development Foundation or with any
issuer named in the scan.
