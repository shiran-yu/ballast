# Ballast

**Know who can print your Stellar asset, and move that power behind post-quantum signatures.**

On 2026-12-15 (mainnet ledgers 66,011,251–66,011,255), **42 of the 100 top-rated issued Stellar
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
   *k-of-n* ML-DSA-65 approvals (FIPS 204, verified natively through CAP-87) for every mint,
   freeze, clawback or admin change. Mints are rate-limited and capped; control changes are
   timelocked; any one signer the change keeps can veto it. The issuer then removes every classical
   signer from its account (master weight 0, other signers deleted), so no Ed25519 key controls
   the asset any more.

A browser wizard runs the whole migration on testnet in about a minute, and a console lets each
signer propose and approve with an ML-DSA key held in the browser.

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
   proposal, epoch, digest, signature) before anything is sent.
5. Open **Control report** from the console: the asset now reads *Post-quantum governed*.

No time for the wizard? `#/govern` has *Open the reference governor*: the testnet governor from
the table below, read-only.

Fees are paid by a testnet account the browser creates and funds with friendbot. It holds no
authority over the asset. A static build (`npm run build`, then serve `dist/`) works from any host.

## On-chain evidence (testnet)

Reference run of `scripts/testnet-demo.ts` (record: [`deployments/testnet.json`](deployments/testnet.json)):

| | ID |
|---|---|
| Governor contract | [`CA3QS7AYY3QSSXQSGKBPBWQGUPCFMPDL7YGZMDZVOFOLVK6G5I6U6ZB5`](https://stellar.expert/explorer/testnet/contract/CA3QS7AYY3QSSXQSGKBPBWQGUPCFMPDL7YGZMDZVOFOLVK6G5I6U6ZB5) |
| Governor Wasm hash | `35273b653de70c9bc6d58219f5f5e82259368f4ed985298362e470e49cda1448` |
| Asset `QBOND` SAC | [`CCIYEH6YTBVQOAZYRWQ2X6QLA3EBZ2DRSCI6PLPHJH6TYAILPZBPAOHA`](https://stellar.expert/explorer/testnet/contract/CCIYEH6YTBVQOAZYRWQ2X6QLA3EBZ2DRSCI6PLPHJH6TYAILPZBPAOHA) |
| Issuer (locked) | [`GDXDVBHPGQT2VJKK2FHS5GKQ4CO7DVNF5FINDY2CEPPG3OVJYBEFSLFD`](https://stellar.expert/explorer/testnet/account/GDXDVBHPGQT2VJKK2FHS5GKQ4CO7DVNF5FINDY2CEPPG3OVJYBEFSLFD) |

| Step | Transaction or result |
|---|---|
| Issuer sets AUTH_REVOCABLE + AUTH_CLAWBACK_ENABLED | [`a53e0c3ae742…`](https://stellar.expert/explorer/testnet/tx/a53e0c3ae742356130a82263e9aa26e9f5755a48e86ee14971074266d5052e27) |
| Holder opens a QBOND trustline | [`43eb8ee19e54…`](https://stellar.expert/explorer/testnet/tx/43eb8ee19e548f9f334e87001731e680f147ffa0614a26f8897ddbf20a9a78ea) |
| Deploy Stellar Asset Contract CCIYEH6YTBVQOAZYRWQ2X6QLA3EBZ2DRSCI6PLPHJH6TYAILPZBPAOHA | [`4c7b4183ac8f…`](https://stellar.expert/explorer/testnet/tx/4c7b4183ac8f28c9b178b68555ae993714c501852c1f07ad6c3f461ca8c6392a) |
| Upload governor wasm 35273b653de70c9bc6d58219f5f5e82259368f4ed985298362e470e49cda1448 | [`12e94a1ef558…`](https://stellar.expert/explorer/testnet/tx/12e94a1ef5585d6b0b31453a78caeecab02ae4281697d33e5610cb59448766b3) |
| Deploy governor CA3QS7AYY3QSSXQSGKBPBWQGUPCFMPDL7YGZMDZVOFOLVK6G5I6U6ZB5 (2-of-3 ML-DSA-65) | [`38e3ab494031…`](https://stellar.expert/explorer/testnet/tx/38e3ab49403129cfe2fd5a65facaa0753299dd0d3ec03d879e05290958ea8332) |
| Issuer hands SAC admin to the governor | [`fc04b25e2ea6…`](https://stellar.expert/explorer/testnet/tx/fc04b25e2ea67ae5bda27daf9dd00418b710279cb1466578280f20f6f541f8a5) |
| Issuer locks its Ed25519 master key (weight 0) | [`8db1fe6b2801…`](https://stellar.expert/explorer/testnet/tx/8db1fe6b28010208c835d2840428ca7fc8e5a6a4e2dbf7bae1c7d59431b06b8b) |
| Signer 0 proposes #0: Mint 250,000 QBOND to GDPC…6PDJ | [`1965bb0189cb…`](https://stellar.expert/explorer/testnet/tx/1965bb0189cb021d8989e00a5198e0ed9732e7df48c4f41cee4a46e09459e101) |
| Signer 2 approves #0 -> Executed | [`dbeb93bc1cc8…`](https://stellar.expert/explorer/testnet/tx/dbeb93bc1cc8587e572452c2f33fe116c696cb03965ab478218e9220100c2dfa) |
| Issuer pays QBOND with its locked classic key | rejected at submission: `txBadAuth` (the locked issuer can no longer sign) |
| Issuer calls SAC mint directly | rejected at submission: `txBadAuth` (the locked issuer can no longer sign) |
| An account that is not the SAC admin calls mint | failed on chain, `INVOKE_HOST_FUNCTION_TRAPPED` (the SAC requires its admin, the governor): [`1ca5ce7647ba…`](https://stellar.expert/explorer/testnet/tx/1ca5ce7647ba495c24a22edfeaf53272ce119ece57b594c0b87528b0ca3b3295) |
| Signer 1 proposes #1: Mint 900,000 QBOND to GDPC…6PDJ | [`c5b58e28bf87…`](https://stellar.expert/explorer/testnet/tx/c5b58e28bf876f27d340f4593ba71529da4225fbc116281c48ed0b81cf788d9a) |
| 2nd approval of a mint over the 24h limit | rejected in simulation: governor error 14, `MintWindowExceeded` |
| Signer 1 proposes #2: Freeze GDPC…6PDJ | [`2653ac97764f…`](https://stellar.expert/explorer/testnet/tx/2653ac97764f167ac8c26cc2b852cf4677398ea53fa256f04acc40c0707df80e) |
| Signer 0 approves #2 -> Executed | [`5055cbd8bdf8…`](https://stellar.expert/explorer/testnet/tx/5055cbd8bdf8012b729f03048732121ac0efd857d9a3a02a0801d90dba1dc8ac) |
| Frozen holder transfers | rejected in simulation: SAC error 11, `BalanceDeauthorizedError` |
| Signer 1 proposes #3: Unfreeze GDPC…6PDJ | [`ed8800c6adf0…`](https://stellar.expert/explorer/testnet/tx/ed8800c6adf0cd6c50fc39f1455207a9250ce38e925b6ae2b4954d8ccdb7c367) |
| Signer 2 cancels #3, proposed by signer 1 | rejected in simulation: governor error 20, `OnlyProposerCanCancel` |
| Signer 1 withdraws its own #3 | [`3dc371de87f6…`](https://stellar.expert/explorer/testnet/tx/3dc371de87f61af870eae93a55ee7f9dd3efd0f3bdd33cfa1129b4a7e64d1cc4) |
| Signer 0 proposes #4: Hand asset admin to GBXZ…7VKC | [`4b31fa4ad9c9…`](https://stellar.expert/explorer/testnet/tx/4b31fa4ad9c9774ada64d459c9641050403c429d91437cd4412842d302578b0e) |
| Signer 1 approves #4 -> Approved | [`9a7988af41a6…`](https://stellar.expert/explorer/testnet/tx/9a7988af41a60ffb024531dfbb6d7278d6c0b1cd9e615732ab8b8d5a77080acc) |
| Execute handover before the timelock | rejected in simulation: governor error 13, `Timelocked` |
| Signer 2 vetoes #4 | [`97ad67d8d311…`](https://stellar.expert/explorer/testnet/tx/97ad67d8d31167c5d1b2bd300ebb8ab95524fad6864bea96abf437ab7c5e8d2a) |
| Execute the vetoed handover | rejected in simulation: governor error 12, `NotApproved` |

Check it yourself: `npx tsx scripts/report.ts QBOND GDXDVBHPGQT2VJKK2FHS5GKQ4CO7DVNF5FINDY2CEPPG3OVJYBEFSLFD --testnet`
prints `verdict: pq-governed  Post-quantum governed: Ballast Governor: 2 of 3 ML-DSA-65 signers`.
Testnet is reset from time to time; [`deployments/testnet.json`](deployments/testnet.json) keeps
the record of this run.

## The mainnet scan

`npx tsx scripts/scan.ts --top 100` writes [`public/mainnet-scan.json`](public/mainnet-scan.json).
The 100 assets are the top issued assets (XLM excluded) in StellarExpert's public rating; every
finding and holder count comes from Horizon and Stellar RPC. Snapshot of 2026-12-15, ledgers
66,011,251–66,011,255:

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

The 42 single-key assets have 735,545 holdings between them (trustlines and contract balances,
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
  hash is on the ledger, so the transaction may mint or change signers. An issuer with one is
  never reported as locked; if it reaches a threshold alone, the verdict is "one key can act". It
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
cargo test -p ballast-governor          # 29 tests, incl. fixtures shared with test/ (digest, keygen, a TS-made signature)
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
