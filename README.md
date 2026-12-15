# Ballast

**Know who can print your Stellar asset, and move that power behind post-quantum signatures.**

On 2026-12-15 (mainnet ledgers 66,010,633–66,010,638), **42 of the 100 top-rated issued Stellar
assets could have new supply created by a single Ed25519 key**. In 66, at least one power over the
asset can be used with classical keys alone; 57 rest on nothing else. Protocol 30 (CAP-87) gave
Soroban ML-DSA signature verification, and none of the 100 is governed by a post-quantum contract
Ballast recognises (10 have custom admin contracts, which Ballast flags but does not analyse).

Ballast does two things:

1. **Issuer Control Report (mainnet, read-only).** For any Stellar asset it works out who can
   create supply, freeze a holder, claw back balances, or change the keys, flags and admin, and
   which kind of key each of those powers rests on. It reads the issuer's signers, thresholds and
   flags from Horizon, and the Stellar Asset Contract (SAC) and its admin from Stellar RPC. Every
   finding links to the ledger data it came from.
2. **Ballast Governor (Soroban, testnet).** A contract that becomes the SAC admin and needs
   *k-of-n* ML-DSA-65 approvals (FIPS 204, verified natively through CAP-87) for every mint,
   freeze, clawback or admin change. Mints are rate-limited and capped; control changes are
   timelocked; any one signer can veto a pending change. The issuer then removes every classical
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
   Try a mint above the 24 h limit, a freeze, or an admin handover (timelocked; the wizard defaults
   to 120 s so you can watch it become executable, production would use 48 h).
4. Open **Control report** from the console: the asset now reads *Post-quantum governed*.

Fees are paid by a testnet account the browser creates and funds with friendbot. It holds no
authority over the asset. A static build (`npm run build`, then serve `dist/`) works from any host.

## On-chain evidence (testnet)

Reference run of `scripts/testnet-demo.ts` (record: [`deployments/testnet.json`](deployments/testnet.json)):

| | ID |
|---|---|
| Governor contract | [`CB2F6PE2A62A4N46DLJZBUZIEC3TTMOJRYSQ56KI5UVKS6MMS7CJUY4E`](https://stellar.expert/explorer/testnet/contract/CB2F6PE2A62A4N46DLJZBUZIEC3TTMOJRYSQ56KI5UVKS6MMS7CJUY4E) |
| Governor Wasm hash | `5af9be31c8ed4ae3121cb39cf8df04b85f9aced9c2445464e06a487fedf23dc5` |
| Asset `QBOND` SAC | [`CA5AUHILSAVTWKK6GQGY455K3IO45GYWXBSCQE72GDY4LKQOYGEHZOKW`](https://stellar.expert/explorer/testnet/contract/CA5AUHILSAVTWKK6GQGY455K3IO45GYWXBSCQE72GDY4LKQOYGEHZOKW) |
| Issuer (locked) | [`GABMDHL5XGOG7JW4BNSUO2G3F5XRV2UZDHVLEBS7RDNYLMTNRIONELYV`](https://stellar.expert/explorer/testnet/account/GABMDHL5XGOG7JW4BNSUO2G3F5XRV2UZDHVLEBS7RDNYLMTNRIONELYV) |

| Step | Transaction or result |
|---|---|
| Issuer sets AUTH_REVOCABLE + AUTH_CLAWBACK_ENABLED | [`86b808f9ff68…`](https://stellar.expert/explorer/testnet/tx/86b808f9ff68f0fa642ac95a1464b2b48d0479eccb5cdc3fc528e6346d9830d9) |
| Holder opens a QBOND trustline | [`b06c841c5416…`](https://stellar.expert/explorer/testnet/tx/b06c841c54169cc5873fdca397c3af4f10655993aaa13f27465c18b332af7aba) |
| Deploy the Stellar Asset Contract | [`f275418d98a1…`](https://stellar.expert/explorer/testnet/tx/f275418d98a19a48aa0d5f5f0abbd13ef50777c0aef16037d21ff7f41cbf960e) |
| Upload governor Wasm | [`93f714c61425…`](https://stellar.expert/explorer/testnet/tx/93f714c614251a0e2fae3ca3135d63208e3ef3d1f9d4bffaac5b3f43bed1330e) |
| Deploy governor, 2-of-3 ML-DSA-65 | [`5f32f8b6e8c1…`](https://stellar.expert/explorer/testnet/tx/5f32f8b6e8c16fed89cb25f10c95a74d5c82af786a24eedb67865332da92ff35) |
| Issuer hands the SAC admin to the governor | [`64e74c52c09b…`](https://stellar.expert/explorer/testnet/tx/64e74c52c09be0adb9f51ebff941fc2b5d664167c0dbcca70fdbbd64df5bccd8) |
| `is_admin()` checked, then issuer master key set to weight 0 | [`a408eeb0e6cf…`](https://stellar.expert/explorer/testnet/tx/a408eeb0e6cfe769ed1b037740af1bbd9c35f3c186050c1415b6cec8ed3ed94c) |
| Signer 0 proposes #0: mint 250,000 QBOND | [`7c7e3c64100d…`](https://stellar.expert/explorer/testnet/tx/7c7e3c64100d47af3dec4c663d40ecdc71b01fdd4160349311c7b3dd30818033) |
| Signer 2 approves #0, mint executes | [`223d9a2d659d…`](https://stellar.expert/explorer/testnet/tx/223d9a2d659d560078f3ec34122a1cfafe0f09b500a1ea078859104a480c84e6) |
| Issuer tries to pay QBOND with its old key | rejected at submission: `txBadAuth` |
| Issuer tries to call SAC `mint` directly | rejected at submission: `txBadAuth` (the locked issuer can no longer sign any transaction) |
| Signer 1 proposes #1: mint 900,000 (over the 1,000,000 per 24 h limit with #0) | [`7f15a37823cd…`](https://stellar.expert/explorer/testnet/tx/7f15a37823cd1623017f8d2646a4e766cc57bb03e8590710b6150027c5aea5e0) |
| Second approval of #1 | rejected in simulation: governor error 14, `MintWindowExceeded` |
| Signer 1 proposes #2: freeze the holder | [`f6fa74cbe64d…`](https://stellar.expert/explorer/testnet/tx/f6fa74cbe64d7e88ef40b9e757096ee81337f186477cdaa560d31095eeb844fd) |
| Signer 0 approves #2, holder frozen | [`cad00c0f8b5f…`](https://stellar.expert/explorer/testnet/tx/cad00c0f8b5f64e77024ac2cb167a69d23d9df256fcb97ae6d5f3906b4168c34) |
| Frozen holder tries to transfer | rejected in simulation by the SAC: error 11, `BalanceDeauthorizedError` |
| Signer 0 proposes #3: hand the admin to another account | [`e4c5e35a63a5…`](https://stellar.expert/explorer/testnet/tx/e4c5e35a63a56ce354001c70e3ff909cb8c359786c425ad1c09a82d43b64609b) |
| Signer 1 approves #3: threshold met, timelocked 48 h | [`12d2181d014f…`](https://stellar.expert/explorer/testnet/tx/12d2181d014f48700b72d14db1c3a0e956025378009494edf4bcb72baf7044d2) |
| Execute #3 before the timelock | rejected in simulation: governor error 13, `Timelocked` |
| Signer 2 vetoes #3 alone | [`c24f73215db4…`](https://stellar.expert/explorer/testnet/tx/c24f73215db4c5ccda09c1c250191f51ed13f75283fe0c2238cb425003304701) |
| Execute #3 after the veto | rejected in simulation: governor error 12, `NotApproved` |

Check it yourself: `npx tsx scripts/report.ts QBOND GABMDHL5XGOG7JW4BNSUO2G3F5XRV2UZDHVLEBS7RDNYLMTNRIONELYV --testnet`
prints `verdict: pq-governed  Post-quantum governed: Ballast Governor: 2 of 3 ML-DSA-65 signers`.
Testnet is reset from time to time; [`deployments/testnet.json`](deployments/testnet.json) keeps
the record of this run.

## The mainnet scan

`npx tsx scripts/scan.ts --top 100` writes [`public/mainnet-scan.json`](public/mainnet-scan.json).
The 100 assets are the top issued assets (XLM excluded) in StellarExpert's public rating; every
finding and holder count comes from Horizon and Stellar RPC. Snapshot of 2026-12-15, ledgers
66,010,633–66,010,638:

| Finding | Assets |
|---|---|
| Someone can still create supply | 67 |
| One Ed25519 key can create supply (alone, or any one of several) | 42 |
| At least one power can be used with classical keys alone | 66 |
| Every active power rests on classical accounts only | 57 |
| Classical multisig on the issuer (2 or more keys); 5 of them also have a custom admin contract | 24 |
| Controlled only by a custom admin contract (USDT0) | 1 |
| Locked: nobody can mint, freeze, claw back or change the rules | 33 |
| SAC deployed | 68 |
| SAC admin is a contract, not the issuer | 10 |
| Under a post-quantum governor Ballast recognises | 0 |

The 42 single-key assets have 735,527 holdings between them (trustlines and contract balances,
summed per asset, so an account holding two of them counts twice).

Ten of these assets, including several stablecoins and tokenised funds, already moved their SAC
admin to a contract. That is the pattern Ballast builds on; Ballast adds post-quantum signers,
issuance limits, a timelock and a report anyone can check.

These findings describe on-chain key configuration. They say nothing about how well an issuer
protects its keys, and a single key in a hardware security module is a normal setup today. The
risk they describe is a stolen key now, and a forged Ed25519 signature once a large quantum
computer exists: a Stellar account's address *is* its Ed25519 public key, so every issuer key is
already public.

## How it works

```
contracts/governor/   Soroban contract (Rust, soroban-sdk 30): the Ballast Governor
lib/governor.ts       ScVal encoders that mirror the contract types, the signed digest, ML-DSA-65 / Ed25519 signing
lib/client.ts         Governor client: read state, propose / approve / execute / veto
lib/deploy.ts         The migration steps, shared by the CLI and the wizard
lib/report.ts         Issuer Control Report engine; assess() is the pure rule set
web/                  React app (static, hash-routed)
scripts/              testnet-demo.ts, report.ts, scan.ts
test/                 TypeScript tests, incl. conformance with the Rust contract
```

**Governor.** One instance per asset; its constructor takes the SAC address, the signers (each an
ML-DSA-65 public key, optionally with an Ed25519 key for hybrid signing), the threshold and the
policy. It has no upgrade function: the code holders verify is the code that runs.

- `propose(signer, action, memo, approval)` opens proposal *n*; the proposer's signature counts as
  the first approval. `approve(n, signer, approval)` adds one. When the threshold is met, a mint,
  clawback or freeze runs at once; `SetAdmin`, `SetPolicy` and `SetSigners` wait for the timelock
  and then anyone may call `execute(n)`. `cancel(n, signer, approval)` lets one signer veto.
- Each approval signs `sha256(XDR(SignedPayload))`, where the payload binds the network id, the
  governor address, the signer-set epoch, the proposal number, the action and the memo. ML-DSA uses
  the FIPS 204 context `ballast:approve:v1` (or `ballast:cancel:v1`), so an approval can never be
  replayed as a veto. Hybrid signers also sign `context || digest` with Ed25519.
- The client computes the digest itself and refuses to sign unless it equals the contract's
  `digest()`; a lying RPC cannot get a signer to approve something else.
- Mints count against a fixed window limit (the window restarts with the first mint after it
  ends, so up to twice the limit can land across a boundary) and a cap on net issuance (minted
  minus clawed back).
  Rotating the signer set bumps an epoch, which invalidates every pending proposal.
- One ML-DSA-65 verification plus a mint costs about 3 million CPU instructions in the SDK test
  budget (the test asserts it stays under 100 million).

**Report rules** (`assess()` in `lib/report.ts`): a payment from the issuer creates supply and
needs the medium threshold; freezing (`SetTrustLineFlags`) needs the low threshold and
`AUTH_REVOCABLE`; clawback needs the medium threshold and `AUTH_CLAWBACK_ENABLED`; changing
flags, and `set_admin` on a SAC the issuer administers, need the medium threshold; changing
signers or thresholds needs the high threshold. Key counts are exact for weighted signers: when
only some keys can act alone, the report says how many. A SAC admin other than the issuer adds its own path to
mint, freeze, claw back and `set_admin`. An account admin is assessed like the issuer at its
medium threshold. A contract admin running a known Ballast Wasm is read through its `config()`;
any other contract is reported as *custom contract, review its code*, and one running code behind a
CAP-85 external reference names the owner who can swap that code.

## Limits (read before relying on it)

- **Unaudited, testnet only.** Do not put the governor in charge of a mainnet asset without an
  audit. Locking an issuer is irreversible.
- **Transactions are still Ed25519.** Stellar transaction envelopes are signed with Ed25519, so
  someone must pay fees with a classical key. In Ballast that key only pays fees; the asset's
  powers sit behind ML-DSA. Classic account signers themselves are not post-quantum.
- **The demo keeps signer seeds in the browser's localStorage.** That is a testnet convenience, not
  a custody design. Production signers would hold ML-DSA keys in an HSM or an offline signer.
- **Report scope.** Custom admin contracts are flagged, not analysed. Ranking comes from
  StellarExpert; its market-cap figures are not used anywhere. Clawback applies only to trustlines
  opened after the flag was set; the report notes this rather than checking each trustline.
- **Mainnet migration** is not automated here: an issuer would sign the same four steps
  (deploy SAC, deploy governor, `set_admin`, lock) with its own wallet after an audit.

## Development

```bash
# contract (Rust 1.87+, target wasm32v1-none, stellar-cli 30)
cargo test -p ballast-governor          # 20 tests, incl. conformance fixtures shared with test/
stellar contract build --package ballast-governor
cp target/wasm32v1-none/release/ballast_governor.wasm public/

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

## AI tools used

Built with Claude Code (Anthropic) as a pair programmer for code, tests and documentation. Every
on-chain result above was produced by running the code in this repository.

## License

MIT, see [LICENSE](LICENSE). Not affiliated with the Stellar Development Foundation or with any
issuer named in the scan.
