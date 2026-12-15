# Ballast

**Know who can print your Stellar asset, and move that power behind post-quantum signatures.**

On 2026-12-15 (mainnet ledgers 66,010,760–66,010,764), **42 of the 100 top-rated issued Stellar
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
   timelocked; any one remaining signer can veto a pending change. The issuer then removes every classical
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
4. Open **Control report** from the console: the asset now reads *Post-quantum governed*.

Fees are paid by a testnet account the browser creates and funds with friendbot. It holds no
authority over the asset. A static build (`npm run build`, then serve `dist/`) works from any host.

## On-chain evidence (testnet)

Reference run of `scripts/testnet-demo.ts` (record: [`deployments/testnet.json`](deployments/testnet.json)):

| | ID |
|---|---|
| Governor contract | [`CABDRMG35GA2PA36IMAOJXUGEQCL3PZFZFDFBP3GI53ZGPGYPLTCUOPR`](https://stellar.expert/explorer/testnet/contract/CABDRMG35GA2PA36IMAOJXUGEQCL3PZFZFDFBP3GI53ZGPGYPLTCUOPR) |
| Governor Wasm hash (v0.2.0) | `2cc33c89848d95ec37e361cc6d2e45c4f974f28a4ec0349838bb2b5d4d1a2bf4` |
| Asset `QBOND` SAC | [`CAUJVOTPPPKUMRYUZNCHDNG3EB7PYMFTCLPMORODPRKZPPMCOVTW4GJK`](https://stellar.expert/explorer/testnet/contract/CAUJVOTPPPKUMRYUZNCHDNG3EB7PYMFTCLPMORODPRKZPPMCOVTW4GJK) |
| Issuer (locked) | [`GBAO46DMMEPQHZK6GOMHRJG4PDMRBE2LWWSIC4WFFBGI25R3PHFKPFIC`](https://stellar.expert/explorer/testnet/account/GBAO46DMMEPQHZK6GOMHRJG4PDMRBE2LWWSIC4WFFBGI25R3PHFKPFIC) |

| Step | Transaction or result |
|---|---|
| Issuer sets AUTH_REVOCABLE + AUTH_CLAWBACK_ENABLED | [`80f1ff579837…`](https://stellar.expert/explorer/testnet/tx/80f1ff5798371e72165f1533d6ddb2ce14cebdb2ede8a95988d58cff18c99dcd) |
| Holder opens a QBOND trustline | [`9a605f63ae19…`](https://stellar.expert/explorer/testnet/tx/9a605f63ae191282c49699de6a8969d89e355c86833c7068867536fae9341861) |
| Deploy the Stellar Asset Contract | [`3c581a76460e…`](https://stellar.expert/explorer/testnet/tx/3c581a76460e70a3d00364e4b70e1693d5c4987e4760a4c6ec5cd90d12f2e049) |
| Upload governor Wasm | [`ae10795a084e…`](https://stellar.expert/explorer/testnet/tx/ae10795a084e666232391acc535ab0ebc57eed4d2fcf71640e1a7986e0f04818) |
| Deploy governor, 2-of-3 ML-DSA-65 | [`9aefc8b887d6…`](https://stellar.expert/explorer/testnet/tx/9aefc8b887d620bfb51a208157ff8fd9ecb28a9dfb4bd5ea7be38076ec2d87d7) |
| Issuer hands the SAC admin to the governor | [`b5bc0115df0d…`](https://stellar.expert/explorer/testnet/tx/b5bc0115df0d517145c61040c2342265a9a65908540c9bd1fc4119f8d1e2b9ea) |
| `is_admin()` checked, then every classical signer removed from the issuer | [`104c64245a51…`](https://stellar.expert/explorer/testnet/tx/104c64245a516d986fa8953e66327e0eb9495ddf46ca61eda27f607f24fdb861) |
| Signer 0 proposes #0: mint 250,000 QBOND | [`98e13ad99586…`](https://stellar.expert/explorer/testnet/tx/98e13ad9958628452da7d0a3b5adeb22002b1f70797dae7c7ce3f17286c0409f) |
| Signer 2 approves #0, mint executes | [`0adf8a687154…`](https://stellar.expert/explorer/testnet/tx/0adf8a687154b8fd8b383bd31e21ee086126a91e80310f790df475026870719c) |
| Issuer tries to pay QBOND with its old key | rejected at submission: `txBadAuth` |
| Issuer tries to call SAC `mint` directly | rejected at submission: `txBadAuth` (the locked issuer can no longer sign any transaction) |
| Signer 1 proposes #1: mint 900,000 (over the 1,000,000 per 24 h limit with #0) | [`75b45381e1cf…`](https://stellar.expert/explorer/testnet/tx/75b45381e1cfad6bd2ec10ea887bdbd8b4fb213808d43ab854409f35e0b85e49) |
| Second approval of #1 | rejected in simulation: governor error 14, `MintWindowExceeded` |
| Signer 1 proposes #2: freeze the holder | [`92a4c144e553…`](https://stellar.expert/explorer/testnet/tx/92a4c144e5531015825f23196237bae7ed1414c03bac072c8bfe3ce1b4356744) |
| Signer 0 approves #2, holder frozen | [`a8144dc825b2…`](https://stellar.expert/explorer/testnet/tx/a8144dc825b2540b6dc5af4c64497f0271187f0e092ca88f237f512a2521f64f) |
| Frozen holder tries to transfer | rejected in simulation by the SAC: error 11, `BalanceDeauthorizedError` |
| Signer 0 proposes #3: hand the admin to another account | [`e5a6baee8173…`](https://stellar.expert/explorer/testnet/tx/e5a6baee817324cccff4bec019b852dfa4b74103c577ce15c057937d3fefd7b5) |
| Signer 1 approves #3: threshold met, timelocked 48 h | [`3101d555be97…`](https://stellar.expert/explorer/testnet/tx/3101d555be97ec2ceadd2ee25e70795076358947be8e526107041086f7757304) |
| Execute #3 before the timelock | rejected in simulation: governor error 13, `Timelocked` |
| Signer 2 vetoes #3 alone | [`0da308a6d6cc…`](https://stellar.expert/explorer/testnet/tx/0da308a6d6cc34fddd84790b0143b5759e3536c4bf04e361de52a63d1b431a9f) |
| Execute #3 after the veto | rejected in simulation: governor error 12, `NotApproved` |

Check it yourself: `npx tsx scripts/report.ts QBOND GBAO46DMMEPQHZK6GOMHRJG4PDMRBE2LWWSIC4WFFBGI25R3PHFKPFIC --testnet`
prints `verdict: pq-governed  Post-quantum governed: Ballast Governor: 2 of 3 ML-DSA-65 signers`.
Testnet is reset from time to time; [`deployments/testnet.json`](deployments/testnet.json) keeps
the record of this run.

## The mainnet scan

`npx tsx scripts/scan.ts --top 100` writes [`public/mainnet-scan.json`](public/mainnet-scan.json).
The 100 assets are the top issued assets (XLM excluded) in StellarExpert's public rating; every
finding and holder count comes from Horizon and Stellar RPC. Snapshot of 2026-12-15, ledgers
66,010,760–66,010,764:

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
| Under a post-quantum governor Ballast recognises | 0 |

The 42 single-key assets have 735,534 holdings between them (trustlines and contract balances,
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
policy. It has no upgrade function, so an instance keeps the code its Wasm hash names; the report
recognises a governor only by that hash, and only when it is configured for the asset it administers.

- `propose(signer, action, memo, approval)` opens proposal *n*; the proposer's signature counts as
  the first approval. `approve(n, signer, approval)` adds one. When the threshold is met, a mint,
  clawback or freeze runs at once; `SetAdmin`, `SetPolicy` and `SetSigners` wait for the timelock
  and then anyone may call `execute(n)`. `cancel(n, signer, approval)` lets one signer veto a
  proposal that has not executed, with one exception: a signer cannot veto a `SetSigners` that
  removes it, so one lost or stolen key cannot block its own rotation. As in any k-of-n scheme, k
  signers acting together therefore control the signer set; the timelock gives everyone else time
  to see the change coming.
- Each approval signs `sha256(XDR(SignedPayload))`, where the payload binds the network id, the
  governor address, the signer-set epoch, the proposal number, the action and the memo. ML-DSA uses
  the FIPS 204 context `ballast:approve:v1` (or `ballast:cancel:v1`), so an approval can never be
  replayed as a veto. Hybrid signers also sign `context || digest` with Ed25519.
- The client computes the digest itself and refuses to sign unless it equals the contract's
  `digest()`; a lying RPC cannot get a signer to approve something else.
- Mints count against a rolling window: the sum minted in any `mint_window_secs` never exceeds
  the limit. A cap bounds net issuance (minted minus clawed back, floored at zero, so clawing back
  supply that predates the governor frees no headroom). Policy changes need a nonzero timelock.
- Rotating the signer set bumps an epoch, which invalidates every pending proposal.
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
cargo test -p ballast-governor          # 27 tests, incl. fixtures shared with test/ (digest, keygen, a TS-made signature)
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
