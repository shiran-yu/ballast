// Testnet check: a multisig issuer (master weight 0, two keys, thresholds 2) locks in one transaction.
// Stellar checks every operation's signatures against the account as it was before the transaction,
// so removing a signer in an earlier operation does not invalidate the later ones.
// Usage: npx tsx scripts/multisig-lock-check.ts
import { Horizon, Keypair, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';

const H = new Horizon.Server('https://horizon-testnet.stellar.org');
const issuer = Keypair.random();
const [b, c] = [Keypair.random(), Keypair.random()];
const res = await fetch(`https://friendbot.stellar.org/?addr=${issuer.publicKey()}`);
if (!res.ok) throw new Error(`friendbot: ${res.status}`);

const build = async (ops: ReturnType<typeof Operation.setOptions>[]) => {
  let tx = new TransactionBuilder(await H.loadAccount(issuer.publicKey()), { fee: '1000', networkPassphrase: Networks.TESTNET });
  for (const op of ops) tx = tx.addOperation(op);
  return tx.setTimeout(120).build();
};

// A USDC-like issuer: master weight 0, two keys of weight 1, every threshold 2.
const setup = await build([
  Operation.setOptions({ signer: { ed25519PublicKey: b.publicKey(), weight: 1 } }),
  Operation.setOptions({ signer: { ed25519PublicKey: c.publicKey(), weight: 1 } }),
  Operation.setOptions({ masterWeight: 0, lowThreshold: 2, medThreshold: 2, highThreshold: 2 }),
]);
setup.sign(issuer);
console.log('setup', (await H.submitTransaction(setup)).hash);

// The lock that Prepare and lib/deploy.ts build: remove the other signers, then master weight 0.
const lock = await build([
  Operation.setOptions({ signer: { ed25519PublicKey: b.publicKey(), weight: 0 } }),
  Operation.setOptions({ signer: { ed25519PublicKey: c.publicKey(), weight: 0 } }),
  Operation.setOptions({ masterWeight: 0, lowThreshold: 1, medThreshold: 1, highThreshold: 1 }),
]);
lock.sign(b, c);
console.log('lock', (await H.submitTransaction(lock)).hash);

const after = await H.loadAccount(issuer.publicKey());
const live = after.signers.filter((s) => s.weight > 0);
console.log(`issuer ${issuer.publicKey()}: ${live.length} signers with weight > 0`);
if (live.length) process.exit(1);
