/**
 * End-to-end demo of the task escrow flow against the configured cluster
 * (local validator by default; set ANCHOR_PROVIDER_URL to devnet to run
 * the same flow on devnet with devnet SOL).
 *
 * Run with: yarn demo   (after `anchor build`, with a validator running
 * or ANCHOR_PROVIDER_URL=https://api.devnet.solana.com)
 */
import * as anchor from "@anchor-lang/core";
import { Program } from "@anchor-lang/core";
import { TaskEscrow } from "../target/types/task_escrow";
import { LAMPORTS_PER_SOL, PublicKey, SystemProgram } from "@solana/web3.js";

async function main() {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const program = anchor.workspace.taskEscrow as Program<TaskEscrow>;
  const connection = provider.connection;

  const creator = anchor.web3.Keypair.generate();
  const worker = anchor.web3.Keypair.generate();
  const reward = new anchor.BN(0.1 * LAMPORTS_PER_SOL);
  const taskId = Math.floor(Date.now() / 1000);

  // Fund the demo keypairs from the provider wallet (works on local
  // validators and devnet alike; avoids faucet rate limits).
  for (const kp of [creator, worker]) {
    const tx = new anchor.web3.Transaction().add(
      SystemProgram.transfer({
        fromPubkey: provider.wallet.publicKey,
        toPubkey: kp.publicKey,
        lamports: 2 * LAMPORTS_PER_SOL,
      })
    );
    await provider.sendAndConfirm(tx);
  }
  console.log("creator:", creator.publicKey.toBase58());
  console.log("worker: ", worker.publicKey.toBase58());

  const [task] = PublicKey.findProgramAddressSync(
    [
      Buffer.from("task"),
      creator.publicKey.toBuffer(),
      new anchor.BN(taskId).toArrayLike(Buffer, "le", 8),
    ],
    program.programId
  );
  console.log("task PDA:", task.toBase58());

  let tx = await program.methods
    .createTask(new anchor.BN(taskId), "Demo task", reward)
    .accountsPartial({
      task,
      creator: creator.publicKey,
      systemProgram: SystemProgram.programId,
    })
    .signers([creator])
    .rpc();
  console.log("create_task tx:", tx);

  tx = await program.methods
    .claimTask()
    .accountsPartial({ task, worker: worker.publicKey })
    .signers([worker])
    .rpc();
  console.log("claim_task tx:", tx);

  tx = await program.methods
    .submitWork("https://example.com/demo-proof")
    .accountsPartial({ task, worker: worker.publicKey })
    .signers([worker])
    .rpc();
  console.log("submit_work tx:", tx);

  const before = await connection.getBalance(worker.publicKey);
  tx = await program.methods
    .confirmDone()
    .accountsPartial({
      task,
      creator: creator.publicKey,
      worker: worker.publicKey,
      systemProgram: SystemProgram.programId,
    })
    .signers([creator])
    .rpc();
  console.log("confirm_done tx:", tx);

  const after = await connection.getBalance(worker.publicKey);
  console.log(
    `worker balance delta: ${(after - before) / LAMPORTS_PER_SOL} SOL`
  );

  const account = await program.account.task.fetch(task);
  console.log("final status:", JSON.stringify(account.status));
  console.log("proof:", account.proof);
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error(err);
    process.exit(1);
  }
);
