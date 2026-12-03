import * as anchor from "@anchor-lang/core";
import { Program } from "@anchor-lang/core";
import { TaskEscrow } from "../target/types/task_escrow";
import { expect } from "chai";
import { LAMPORTS_PER_SOL, PublicKey, SystemProgram } from "@solana/web3.js";

describe("task_escrow", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const program = anchor.workspace.taskEscrow as Program<TaskEscrow>;
  const connection = provider.connection;

  const creator = anchor.web3.Keypair.generate();
  const worker = anchor.web3.Keypair.generate();
  const stranger = anchor.web3.Keypair.generate();

  const REWARD = new anchor.BN(0.5 * LAMPORTS_PER_SOL);

  function taskPda(taskId: number): [PublicKey, number] {
    return PublicKey.findProgramAddressSync(
      [
        Buffer.from("task"),
        creator.publicKey.toBuffer(),
        new anchor.BN(taskId).toArrayLike(Buffer, "le", 8),
      ],
      program.programId
    );
  }

  async function airdrop(pubkey: PublicKey, sol: number) {
    const sig = await connection.requestAirdrop(
      pubkey,
      sol * LAMPORTS_PER_SOL
    );
    const latest = await connection.getLatestBlockhash();
    await connection.confirmTransaction({ signature: sig, ...latest });
  }

  async function balance(pubkey: PublicKey): Promise<number> {
    return connection.getBalance(pubkey);
  }

  before(async () => {
    await airdrop(creator.publicKey, 10);
    await airdrop(worker.publicKey, 2);
    await airdrop(stranger.publicKey, 2);
  });

  it("creates a task and funds the escrow PDA", async () => {
    const [task] = taskPda(1);
    await program.methods
      .createTask(new anchor.BN(1), "Write the docs", REWARD)
      .accounts({
        task,
        creator: creator.publicKey,
        systemProgram: SystemProgram.programId,
      })
      .signers([creator])
      .rpc();

    const account = await program.account.task.fetch(task);
    expect(account.creator.toBase58()).to.equal(creator.publicKey.toBase58());
    expect(account.reward.toString()).to.equal(REWARD.toString());
    expect(account.status).to.deep.equal({ open: {} });
    expect(account.title).to.equal("Write the docs");

    const escrowBalance = await balance(task);
    expect(escrowBalance).to.be.greaterThan(REWARD.toNumber());
  });

  it("rejects a zero reward", async () => {
    const [task] = taskPda(99);
    try {
      await program.methods
        .createTask(new anchor.BN(99), "Free work", new anchor.BN(0))
        .accounts({
          task,
          creator: creator.publicKey,
          systemProgram: SystemProgram.programId,
        })
        .signers([creator])
        .rpc();
      expect.fail("expected createTask with zero reward to fail");
    } catch (err) {
      expect(String(err)).to.contain("InvalidReward");
    }
  });

  it("lets a worker claim the task, and rejects a second claim", async () => {
    const [task] = taskPda(1);
    await program.methods
      .claimTask()
      .accounts({ task, worker: worker.publicKey })
      .signers([worker])
      .rpc();

    const account = await program.account.task.fetch(task);
    expect(account.status).to.deep.equal({ claimed: {} });
    expect(account.worker.toBase58()).to.equal(worker.publicKey.toBase58());

    try {
      await program.methods
        .claimTask()
        .accounts({ task, worker: stranger.publicKey })
        .signers([stranger])
        .rpc();
      expect.fail("expected second claim to fail");
    } catch (err) {
      expect(String(err)).to.contain("InvalidStatus");
    }
  });

  it("rejects submit from anyone but the assigned worker", async () => {
    const [task] = taskPda(1);
    try {
      await program.methods
        .submitWork("https://example.com/fake")
        .accounts({ task, worker: stranger.publicKey })
        .signers([stranger])
        .rpc();
      expect.fail("expected submit by stranger to fail");
    } catch (err) {
      expect(String(err)).to.contain("Unauthorized");
    }
  });

  it("lets the worker submit work", async () => {
    const [task] = taskPda(1);
    await program.methods
      .submitWork("https://github.com/example/work")
      .accounts({ task, worker: worker.publicKey })
      .signers([worker])
      .rpc();

    const account = await program.account.task.fetch(task);
    expect(account.status).to.deep.equal({ submitted: {} });
    expect(account.proof).to.equal("https://github.com/example/work");
  });

  it("rejects confirm from anyone but the creator", async () => {
    const [task] = taskPda(1);
    try {
      await program.methods
        .confirmDone()
        .accounts({
          task,
          creator: stranger.publicKey,
          worker: worker.publicKey,
          systemProgram: SystemProgram.programId,
        })
        .signers([stranger])
        .rpc();
      expect.fail("expected confirm by stranger to fail");
    } catch (err) {
      expect(String(err)).to.contain("Unauthorized");
    }
  });

  it("releases the escrow to the worker on confirm", async () => {
    const [task] = taskPda(1);
    const workerBefore = await balance(worker.publicKey);

    await program.methods
      .confirmDone()
      .accounts({
        task,
        creator: creator.publicKey,
        worker: worker.publicKey,
        systemProgram: SystemProgram.programId,
      })
      .signers([creator])
      .rpc();

    const workerAfter = await balance(worker.publicKey);
    expect(workerAfter - workerBefore).to.equal(REWARD.toNumber());

    const account = await program.account.task.fetch(task);
    expect(account.status).to.deep.equal({ done: {} });
  });

  it("refunds the creator when cancelling an unclaimed task", async () => {
    const [task] = taskPda(2);
    await program.methods
      .createTask(new anchor.BN(2), "Cancel me", REWARD)
      .accounts({
        task,
        creator: creator.publicKey,
        systemProgram: SystemProgram.programId,
      })
      .signers([creator])
      .rpc();

    const escrowBefore = await balance(task);
    expect(escrowBefore).to.be.greaterThan(REWARD.toNumber());

    await program.methods
      .cancelTask()
      .accounts({
        task,
        creator: creator.publicKey,
        systemProgram: SystemProgram.programId,
      })
      .signers([creator])
      .rpc();

    const escrowAfter = await balance(task);
    expect(escrowBefore - escrowAfter).to.equal(REWARD.toNumber());

    const account = await program.account.task.fetch(task);
    expect(account.status).to.deep.equal({ cancelled: {} });
  });

  it("rejects cancelling a task that is already claimed", async () => {
    const [task] = taskPda(3);
    await program.methods
      .createTask(new anchor.BN(3), "Claimed already", REWARD)
      .accounts({
        task,
        creator: creator.publicKey,
        systemProgram: SystemProgram.programId,
      })
      .signers([creator])
      .rpc();
    await program.methods
      .claimTask()
      .accounts({ task, worker: worker.publicKey })
      .signers([worker])
      .rpc();

    try {
      await program.methods
        .cancelTask()
        .accounts({
          task,
          creator: creator.publicKey,
          systemProgram: SystemProgram.programId,
        })
        .signers([creator])
        .rpc();
      expect.fail("expected cancel after claim to fail");
    } catch (err) {
      expect(String(err)).to.contain("InvalidStatus");
    }
  });
});
