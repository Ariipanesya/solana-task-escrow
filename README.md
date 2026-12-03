# Solana Task Escrow

A small, complete task-escrow program on Solana, built with the Anchor
framework. A creator posts a task and funds an escrow; a worker claims it,
submits proof of work, and the creator releases the payment — or cancels
an unclaimed task and gets refunded.

It is the Solana counterpart of an EVM task-board escrow I built earlier
(Solidity, BNB Chain): same product flow, re-implemented natively for
Solana's account model.

## How it works

```
Creator                Task PDA (escrow)              Worker
   |  create_task           |                            |
   |  (funds reward) -----> |  status: Open              |
   |                        | <----- claim_task ---------|
   |                        |  status: Claimed           |
   |                        | <----- submit_work --------|
   |                        |  status: Submitted         |
   |  confirm_done -------> |  releases reward --------> |
   |                        |  status: Done              |
   |                        |                            |
   |  cancel_task --------> |  refunds reward (Open only)|
   |                        |  status: Cancelled         |
```

- Each task is a PDA derived from `["task", creator, task_id]`. The PDA
  itself holds the escrowed lamports. Funding uses a System Program
  transfer into the PDA; payouts move lamports directly out of the
  program-owned PDA (System Program transfers cannot spend from an
  account that carries data).
- Task lifecycle: `Open -> Claimed -> Submitted -> Done`, or
  `Open -> Cancelled`.
- Authorization is enforced with Anchor constraints: only the assigned
  worker can submit, only the creator can confirm or cancel, and a
  creator cannot claim their own task.
- Every transition emits an event (`TaskCreated`, `TaskClaimed`,
  `WorkSubmitted`, `TaskDone`, `TaskCancelled`).

## Instructions

| Instruction   | Signer  | Effect                                            |
|---------------|---------|---------------------------------------------------|
| `create_task` | creator | Creates the task PDA, escrows `reward` lamports   |
| `claim_task`  | worker  | Assigns the worker, `Open -> Claimed`             |
| `submit_work` | worker  | Stores a proof string, `Claimed -> Submitted`     |
| `confirm_done`| creator | Pays the worker, `Submitted -> Done`              |
| `cancel_task` | creator | Refunds the creator, `Open -> Cancelled`          |

## Run the tests

Prerequisites: Rust (rustup), Solana CLI, Anchor CLI (via avm), Node.js.

```bash
anchor test
```

This builds the program, starts a local validator, deploys, and runs the
TypeScript test suite in `tests/task-escrow.ts` (9 tests), covering:

- the full happy path (create -> claim -> submit -> confirm -> worker paid
  exactly the reward),
- the cancel/refund path,
- failure cases: zero reward, double claim, submit by a non-worker,
  confirm by a non-creator, cancel after claim.

## Run the demo

```bash
anchor build
npm run demo         # against a local validator
```

Set `ANCHOR_PROVIDER_URL=https://api.devnet.solana.com` (and
`ANCHOR_WALLET` to a funded devnet keypair) to run the same flow on
devnet.

## Devnet deployment

- Program ID (reserved keypair): `AbDZWsnPhG3Ab7j8GHL6wYA4bKP9auyogwDG8x8CmwyX`
- Cluster: devnet — **not deployed yet**. Deployment was attempted on
  2026-12-03, but the public devnet faucet rate-limited every airdrop
  request from the build environment, so the deployer wallet could not
  be funded. The program is verified on a local validator instead (see
  tests above); deploying later is `anchor deploy --provider.cluster
  devnet` with a funded devnet wallet.
- Deploy transaction: none yet.

## Limitations (read this)

- This is a **devnet / local-validator proof of work**, not a mainnet
  product. It has **not been audited**.
- Escrow is native SOL only (no SPL tokens), one worker per task, no
  deadlines or dispute flow.
- The proof field is a plain string (link/hash) — verifying the actual
  work happens off-chain, by the creator, before confirming.
- Account space is fixed at creation (title <= 64 bytes, proof <= 200
  bytes).

## Stack

- Rust + Anchor (`anchor-lang`) for the on-chain program
- TypeScript + `@anchor-lang/core` + `@solana/web3.js` for tests and the
  demo client
- Mocha/Chai test suite against a local validator

## License

MIT
