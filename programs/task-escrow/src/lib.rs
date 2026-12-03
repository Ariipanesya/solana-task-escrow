use anchor_lang::prelude::*;
use anchor_lang::system_program::{transfer, Transfer};

declare_id!("AbDZWsnPhG3Ab7j8GHL6wYA4bKP9auyogwDG8x8CmwyX");

pub const MAX_TITLE_LEN: usize = 64;
pub const MAX_PROOF_LEN: usize = 200;

#[program]
pub mod task_escrow {
    use super::*;

    /// Creator creates a task and funds its escrow PDA with `reward` lamports.
    pub fn create_task(
        ctx: Context<CreateTask>,
        task_id: u64,
        title: String,
        reward: u64,
    ) -> Result<()> {
        require!(reward > 0, EscrowError::InvalidReward);
        require!(title.len() <= MAX_TITLE_LEN, EscrowError::TitleTooLong);

        let task = &mut ctx.accounts.task;
        task.creator = ctx.accounts.creator.key();
        task.worker = Pubkey::default();
        task.reward = reward;
        task.status = TaskStatus::Open;
        task.task_id = task_id;
        task.title = title;
        task.proof = String::new();
        task.bump = ctx.bumps.task;
        task.created_at = Clock::get()?.unix_timestamp;

        // Move the reward from the creator into the task PDA (the escrow).
        transfer(
            CpiContext::new(
                ctx.accounts.system_program.key(),
                Transfer {
                    from: ctx.accounts.creator.to_account_info(),
                    to: task.to_account_info(),
                },
            ),
            reward,
        )?;

        emit!(TaskCreated {
            task: task.key(),
            creator: task.creator,
            task_id,
            reward,
        });
        msg!("Task {} created with reward {} lamports", task_id, reward);
        Ok(())
    }

    /// A worker claims an open task.
    pub fn claim_task(ctx: Context<ClaimTask>) -> Result<()> {
        let task = &mut ctx.accounts.task;
        require!(task.status == TaskStatus::Open, EscrowError::InvalidStatus);
        require!(
            ctx.accounts.worker.key() != task.creator,
            EscrowError::SelfClaim
        );

        task.worker = ctx.accounts.worker.key();
        task.status = TaskStatus::Claimed;

        emit!(TaskClaimed {
            task: task.key(),
            worker: task.worker,
        });
        msg!("Task {} claimed", task.task_id);
        Ok(())
    }

    /// The assigned worker marks the work as submitted, with a proof string
    /// (a link or hash pointing at the delivered work).
    pub fn submit_work(ctx: Context<SubmitWork>, proof: String) -> Result<()> {
        let task = &mut ctx.accounts.task;
        require!(
            task.status == TaskStatus::Claimed,
            EscrowError::InvalidStatus
        );
        require!(proof.len() <= MAX_PROOF_LEN, EscrowError::ProofTooLong);

        task.proof = proof;
        task.status = TaskStatus::Submitted;

        emit!(WorkSubmitted {
            task: task.key(),
            worker: task.worker,
        });
        msg!("Work submitted for task {}", task.task_id);
        Ok(())
    }

    /// The creator approves the submitted work; the escrow releases the
    /// reward to the worker.
    pub fn confirm_done(ctx: Context<ConfirmDone>) -> Result<()> {
        let task = &mut ctx.accounts.task;
        require!(
            task.status == TaskStatus::Submitted,
            EscrowError::InvalidStatus
        );

        let reward = task.reward;

        // The task PDA is program-owned and carries data, so the System
        // Program cannot transfer out of it. Move lamports directly,
        // which the owning program is allowed to do.
        let task_info = task.to_account_info();
        let worker_info = ctx.accounts.worker.to_account_info();
        **task_info.try_borrow_mut_lamports()? -= reward;
        **worker_info.try_borrow_mut_lamports()? += reward;

        task.status = TaskStatus::Done;

        emit!(TaskDone {
            task: task.key(),
            worker: task.worker,
            reward,
        });
        msg!("Task {} done, {} lamports released", task.task_id, reward);
        Ok(())
    }

    /// The creator cancels a task that nobody has claimed yet; the escrow
    /// refunds the reward to the creator.
    pub fn cancel_task(ctx: Context<CancelTask>) -> Result<()> {
        let task = &mut ctx.accounts.task;
        require!(task.status == TaskStatus::Open, EscrowError::InvalidStatus);

        let reward = task.reward;

        // Same direct lamport move as confirm_done: the escrow PDA is
        // program-owned, so System Program transfers out of it are invalid.
        let task_info = task.to_account_info();
        let creator_info = ctx.accounts.creator.to_account_info();
        **task_info.try_borrow_mut_lamports()? -= reward;
        **creator_info.try_borrow_mut_lamports()? += reward;

        task.status = TaskStatus::Cancelled;

        emit!(TaskCancelled {
            task: task.key(),
            creator: task.creator,
            reward,
        });
        msg!("Task {} cancelled, {} lamports refunded", task.task_id, reward);
        Ok(())
    }
}

#[derive(Accounts)]
#[instruction(task_id: u64)]
pub struct CreateTask<'info> {
    #[account(
        init,
        payer = creator,
        space = Task::SPACE,
        seeds = [b"task", creator.key().as_ref(), &task_id.to_le_bytes()],
        bump
    )]
    pub task: Account<'info, Task>,
    #[account(mut)]
    pub creator: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ClaimTask<'info> {
    #[account(mut, seeds = [b"task", task.creator.as_ref(), &task.task_id.to_le_bytes()], bump = task.bump)]
    pub task: Account<'info, Task>,
    pub worker: Signer<'info>,
}

#[derive(Accounts)]
pub struct SubmitWork<'info> {
    #[account(
        mut,
        seeds = [b"task", task.creator.as_ref(), &task.task_id.to_le_bytes()],
        bump = task.bump,
        constraint = task.worker == worker.key() @ EscrowError::Unauthorized
    )]
    pub task: Account<'info, Task>,
    pub worker: Signer<'info>,
}

#[derive(Accounts)]
pub struct ConfirmDone<'info> {
    #[account(
        mut,
        seeds = [b"task", task.creator.as_ref(), &task.task_id.to_le_bytes()],
        bump = task.bump,
        has_one = creator @ EscrowError::Unauthorized,
        has_one = worker @ EscrowError::Unauthorized
    )]
    pub task: Account<'info, Task>,
    #[account(mut)]
    pub creator: Signer<'info>,
    /// CHECK: verified against task.worker by the has_one constraint above.
    #[account(mut)]
    pub worker: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct CancelTask<'info> {
    #[account(
        mut,
        seeds = [b"task", task.creator.as_ref(), &task.task_id.to_le_bytes()],
        bump = task.bump,
        has_one = creator @ EscrowError::Unauthorized
    )]
    pub task: Account<'info, Task>,
    #[account(mut)]
    pub creator: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[account]
pub struct Task {
    pub creator: Pubkey,
    pub worker: Pubkey,
    pub reward: u64,
    pub status: TaskStatus,
    pub task_id: u64,
    pub title: String,
    pub proof: String,
    pub bump: u8,
    pub created_at: i64,
}

impl Task {
    // 8 discriminator + 32 creator + 32 worker + 8 reward + 1 status
    // + 8 task_id + (4 + 64) title + (4 + 200) proof + 1 bump + 8 created_at
    pub const SPACE: usize = 8 + 32 + 32 + 8 + 1 + 8 + (4 + MAX_TITLE_LEN) + (4 + MAX_PROOF_LEN) + 1 + 8;
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug)]
pub enum TaskStatus {
    Open,
    Claimed,
    Submitted,
    Done,
    Cancelled,
}

#[event]
pub struct TaskCreated {
    pub task: Pubkey,
    pub creator: Pubkey,
    pub task_id: u64,
    pub reward: u64,
}

#[event]
pub struct TaskClaimed {
    pub task: Pubkey,
    pub worker: Pubkey,
}

#[event]
pub struct WorkSubmitted {
    pub task: Pubkey,
    pub worker: Pubkey,
}

#[event]
pub struct TaskDone {
    pub task: Pubkey,
    pub worker: Pubkey,
    pub reward: u64,
}

#[event]
pub struct TaskCancelled {
    pub task: Pubkey,
    pub creator: Pubkey,
    pub reward: u64,
}

#[error_code]
pub enum EscrowError {
    #[msg("Task is not in the required status for this action")]
    InvalidStatus,
    #[msg("Signer is not authorized for this task")]
    Unauthorized,
    #[msg("Reward must be greater than zero")]
    InvalidReward,
    #[msg("Title is too long")]
    TitleTooLong,
    #[msg("Proof string is too long")]
    ProofTooLong,
    #[msg("Creator cannot claim their own task")]
    SelfClaim,
}
