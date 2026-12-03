use std::collections::HashSet;
#[cfg(target_os = "macos")]
use std::sync::Condvar;
use std::sync::{Arc, Mutex, PoisonError};

use crate::config::PlaceId;

#[derive(Clone, Default)]
pub struct KeepAlive {
    state: Arc<Mutex<KeepAliveState>>,
}

#[derive(Default)]
struct KeepAliveState {
    streams: usize,
    replying_places: HashSet<PlaceId>,
    #[cfg(target_os = "macos")]
    activity: Option<Arc<(Mutex<bool>, Condvar)>>,
}

pub struct KeepAliveGuard {
    keep_alive: KeepAlive,
}

impl KeepAlive {
    pub fn acquire(&self) -> KeepAliveGuard {
        let mut state = lock(&self.state);
        state.streams += 1;
        sync_activity(&mut state);
        KeepAliveGuard {
            keep_alive: self.clone(),
        }
    }

    pub fn set_place_replying(&self, place: PlaceId, replying: bool) {
        let mut state = lock(&self.state);
        if replying {
            state.replying_places.insert(place);
        } else {
            state.replying_places.remove(&place);
        }
        sync_activity(&mut state);
    }

    #[cfg(test)]
    pub fn is_active(&self) -> bool {
        is_state_active(&lock(&self.state))
    }
}

impl Drop for KeepAliveGuard {
    fn drop(&mut self) {
        let mut state = lock(&self.keep_alive.state);
        state.streams = state.streams.saturating_sub(1);
        sync_activity(&mut state);
    }
}

#[cfg(any(target_os = "macos", test))]
fn is_state_active(state: &KeepAliveState) -> bool {
    state.streams > 0 || !state.replying_places.is_empty()
}

#[cfg(target_os = "macos")]
fn sync_activity(state: &mut KeepAliveState) {
    if is_state_active(state) {
        if state.activity.is_none() {
            state.activity = Some(start_macos_activity());
        }
    } else if let Some(signal) = state.activity.take() {
        let (flag, ready) = &*signal;
        *lock(flag) = true;
        ready.notify_all();
    }
}

#[cfg(not(target_os = "macos"))]
fn sync_activity(_state: &mut KeepAliveState) {}

#[cfg(target_os = "macos")]
fn start_macos_activity() -> Arc<(Mutex<bool>, Condvar)> {
    use block2::StackBlock;
    use objc2_foundation::{NSActivityOptions, NSProcessInfo, NSString};

    let signal = Arc::new((Mutex::new(false), Condvar::new()));
    let worker_signal = signal.clone();
    let _ = std::thread::Builder::new()
        .name("mango-keep-alive".to_owned())
        .spawn(move || {
            let options = NSActivityOptions::UserInitiatedAllowingIdleSystemSleep
                | NSActivityOptions::LatencyCritical;
            let reason = NSString::from_str("Mango active bot execution");
            let block = StackBlock::new(move || {
                let (flag, ready) = &*worker_signal;
                let mut done = lock(flag);
                while !*done {
                    done = ready.wait(done).unwrap_or_else(PoisonError::into_inner);
                }
            });
            NSProcessInfo::processInfo()
                .performActivityWithOptions_reason_usingBlock(options, &reason, &block);
        });
    signal
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

#[cfg(test)]
mod tests {
    use super::KeepAlive;
    use crate::config::PlaceId;

    #[test]
    fn guard_and_replying_places_drive_keep_alive_state() {
        let keep_alive = KeepAlive::default();
        assert!(!keep_alive.is_active());

        let first = keep_alive.acquire();
        let second = keep_alive.acquire();
        assert!(keep_alive.is_active());

        drop(first);
        assert!(keep_alive.is_active());

        keep_alive.set_place_replying(PlaceId::local(), true);
        drop(second);
        assert!(keep_alive.is_active());

        keep_alive.set_place_replying(PlaceId::local(), false);
        assert!(!keep_alive.is_active());
    }
}
