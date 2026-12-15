// Thin RPC helpers: build, simulate, sign, send and wait.
import {
  Account,
  BASE_FEE,
  Contract,
  Keypair,
  Networks,
  Transaction,
  TransactionBuilder,
  rpc,
  xdr,
} from '@stellar/stellar-sdk';

export const TESTNET = {
  rpcUrl: 'https://soroban-testnet.stellar.org',
  passphrase: Networks.TESTNET,
  friendbot: 'https://friendbot.stellar.org',
  explorer: 'https://stellar.expert/explorer/testnet',
};

export type Net = typeof TESTNET;

export interface Sent {
  hash: string;
  returnValue?: xdr.ScVal;
}

export class Chain {
  readonly server: rpc.Server;
  constructor(readonly net: Net = TESTNET) {
    this.server = new rpc.Server(net.rpcUrl);
  }

  async fund(pub: string): Promise<void> {
    const r = await fetch(`${this.net.friendbot}?addr=${encodeURIComponent(pub)}`);
    if (!r.ok && !(await r.text()).includes('createAccountAlreadyExist')) throw new Error(`friendbot failed for ${pub}`);
  }

  async builder(source: string): Promise<TransactionBuilder> {
    const acct = await this.server.getAccount(source);
    return new TransactionBuilder(acct, { fee: BASE_FEE, networkPassphrase: this.net.passphrase }).setTimeout(120);
  }

  /** Sign and submit; Soroban transactions are simulated and assembled first. */
  async submit(tx: Transaction, signers: Keypair[], soroban = true): Promise<Sent> {
    const ready = soroban ? await this.server.prepareTransaction(tx) : tx;
    for (const k of signers) ready.sign(k);
    const sent = await this.server.sendTransaction(ready);
    if (sent.status === 'ERROR') {
      throw new TxError(`send failed: ${sent.errorResult ? xdrName(sent.errorResult) : 'unknown'}`, sent.hash);
    }
    const res = await this.server.pollTransaction(sent.hash, { attempts: 30 });
    if (res.status !== 'SUCCESS') throw new TxError(`tx ${sent.hash} ${res.status}`, sent.hash);
    return { hash: sent.hash, returnValue: res.returnValue };
  }

  async invoke(source: Keypair, contractId: string, method: string, args: xdr.ScVal[]): Promise<Sent> {
    const b = await this.builder(source.publicKey());
    const tx = b.addOperation(new Contract(contractId).call(method, ...args)).build();
    return this.submit(tx, [source]);
  }

  /** Read-only call through simulation; no account or fee needed. */
  async view(contractId: string, method: string, args: xdr.ScVal[] = []): Promise<xdr.ScVal> {
    const src = new Account(Keypair.random().publicKey(), '0');
    const tx = new TransactionBuilder(src, { fee: BASE_FEE, networkPassphrase: this.net.passphrase })
      .addOperation(new Contract(contractId).call(method, ...args))
      .setTimeout(30)
      .build();
    const sim = await this.server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) throw new Error(`${method}: ${sim.error}`);
    if (!sim.result) throw new Error(`${method}: no result`);
    return sim.result.retval;
  }

  link(kind: 'tx' | 'contract' | 'account', id: string): string {
    return `${this.net.explorer}/${kind}/${id}`;
  }
}

export class TxError extends Error {
  constructor(
    msg: string,
    readonly hash?: string,
  ) {
    super(msg);
  }
}

/** Result code name of a rejected transaction, e.g. txBadAuth. */
function xdrName(r: xdr.TransactionResult): string {
  return r.result.type;
}
