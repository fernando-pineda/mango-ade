use std::collections::HashSet;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex, MutexGuard, PoisonError};

use tokio::sync::{Mutex, OwnedRwLockWriteGuard, RwLock, RwLockReadGuard};

use crate::family::{DisplayError, OwnerInput, WatchId};
use crate::stack::{Pressed, Stack};

pub struct Control {
    agent_gate: Arc<RwLock<()>>,
    watchers: StdMutex<HashSet<WatchId>>,
    seat: Mutex<Seat>,
    next_take: AtomicU64,
}

enum Seat {
    Free,
    Pending { watch: WatchId, take: u64 },
    Held(Holder),
}

struct Holder {
    watch: WatchId,
    pressed: Pressed,
    _agent_paused: OwnedRwLockWriteGuard<()>,
}

impl Control {
    pub fn new() -> Self {
        Self {
            agent_gate: Arc::new(RwLock::new(())),
            watchers: StdMutex::new(HashSet::new()),
            seat: Mutex::new(Seat::Free),
            next_take: AtomicU64::new(0),
        }
    }

    pub async fn agent_input(&self) -> RwLockReadGuard<'_, ()> {
        self.agent_gate.read().await
    }

    pub fn join(&self, watch: WatchId) {
        self.watchers().insert(watch);
    }

    pub async fn leave(&self, watch: WatchId, stack: &Stack) -> Result<(), DisplayError> {
        self.watchers().remove(&watch);
        self.release(watch, stack)
            .await
            .or_else(|error| match error {
                DisplayError::NotInControl(_) => Ok(()),
                other => Err(other),
            })
    }

    pub async fn take(&self, watch: WatchId) -> Result<(), DisplayError> {
        let take = self.next_take.fetch_add(1, Ordering::Relaxed);
        {
            let mut seat = self.seat.lock().await;
            match &*seat {
                Seat::Held(holder) if holder.watch == watch => return Ok(()),
                Seat::Held(Holder { watch: current, .. })
                | Seat::Pending { watch: current, .. } => {
                    return Err(DisplayError::ControlHeld(*current));
                }
                Seat::Free => *seat = Seat::Pending { watch, take },
            }
        }
        let agent_paused = self.agent_gate.clone().write_owned().await;
        let mut seat = self.seat.lock().await;
        if !matches!(*seat, Seat::Pending { take: pending, .. } if pending == take) {
            return Err(DisplayError::NotInControl(watch));
        }
        if !self.watchers().contains(&watch) {
            *seat = Seat::Free;
            return Err(DisplayError::UnknownWatch(watch));
        }
        *seat = Seat::Held(Holder {
            watch,
            pressed: Pressed::default(),
            _agent_paused: agent_paused,
        });
        Ok(())
    }

    pub async fn release(&self, watch: WatchId, stack: &Stack) -> Result<(), DisplayError> {
        let mut seat = self.seat.lock().await;
        if seat.occupant() != Some(watch) {
            return Err(DisplayError::NotInControl(watch));
        }
        match std::mem::replace(&mut *seat, Seat::Free) {
            Seat::Held(holder) => stack.release_all(holder.pressed).await,
            Seat::Free | Seat::Pending { .. } => Ok(()),
        }
    }

    pub async fn input(
        &self,
        watch: WatchId,
        stack: &Stack,
        inputs: Vec<OwnerInput>,
    ) -> Result<(), DisplayError> {
        let mut seat = self.seat.lock().await;
        let Seat::Held(holder) = &mut *seat else {
            return Err(DisplayError::NotInControl(watch));
        };
        if holder.watch != watch {
            return Err(DisplayError::NotInControl(watch));
        }
        for owner_input in inputs {
            holder.pressed = stack
                .owner_input(owner_input, holder.pressed.clone())
                .await?;
        }
        Ok(())
    }

    fn watchers(&self) -> MutexGuard<'_, HashSet<WatchId>> {
        self.watchers.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl Seat {
    fn occupant(&self) -> Option<WatchId> {
        match self {
            Seat::Free => None,
            Seat::Pending { watch, .. } => Some(*watch),
            Seat::Held(holder) => Some(holder.watch),
        }
    }
}
