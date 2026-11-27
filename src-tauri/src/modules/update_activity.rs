//! A single admission lock shared by background work and update installation.
//! Leases follow detached tasks; dropping an IPC future must not make live work idle.
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

#[derive(Default)]
struct Activity {
    installing: bool,
    jobs: BTreeMap<&'static str, usize>,
}

#[derive(Clone, Default)]
pub struct UpdateActivity(Arc<Mutex<Activity>>);

#[derive(Clone)]
pub struct WorkLease(Arc<WorkRegistration>);

struct WorkRegistration {
    activity: UpdateActivity,
    label: &'static str,
}

pub struct InstallLease(UpdateActivity);

impl UpdateActivity {
    pub fn is_installing(&self) -> bool {
        self.0.lock().map(|state| state.installing).unwrap_or(true)
    }

    pub fn begin(&self, label: &'static str) -> Result<WorkLease, String> {
        let mut state = self.0.lock().map_err(|_| "Cannot inspect active work.")?;
        if state.installing {
            return Err("An update is being installed. Wait for Thanatology to restart.".into());
        }
        *state.jobs.entry(label).or_default() += 1;
        Ok(WorkLease(Arc::new(WorkRegistration {
            activity: self.clone(),
            label,
        })))
    }

    pub fn blockers(&self) -> Result<Vec<String>, String> {
        let state = self.0.lock().map_err(|_| "Cannot inspect active work.")?;
        let mut blockers = state
            .jobs
            .keys()
            .map(|label| label.to_string())
            .collect::<Vec<_>>();
        if state.installing {
            blockers.push("Update installation".into());
        }
        Ok(blockers)
    }

    pub fn begin_install(&self) -> Result<InstallLease, String> {
        let mut state = self.0.lock().map_err(|_| "Cannot inspect active work.")?;
        if state.installing {
            return Err("An update is already being installed.".into());
        }
        if !state.jobs.is_empty() {
            return Err(format!(
                "Finish or stop active work before installing: {}.",
                state.jobs.keys().copied().collect::<Vec<_>>().join(", ")
            ));
        }
        state.installing = true;
        Ok(InstallLease(self.clone()))
    }
}

impl Drop for WorkRegistration {
    fn drop(&mut self) {
        if let Ok(mut state) = self.activity.0.lock() {
            if let Some(count) = state.jobs.get_mut(self.label) {
                *count -= 1;
                if *count == 0 {
                    state.jobs.remove(self.label);
                }
            }
        }
    }
}

impl Drop for InstallLease {
    fn drop(&mut self) {
        if let Ok(mut state) = self.0 .0.lock() {
            state.installing = false;
        }
    }
}

// Explicit clone keeps the registration alive in blocking/detached work.
impl WorkLease {
    pub fn for_task(&self) -> Self {
        Self(self.0.clone())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Barrier;

    #[test]
    fn detached_work_blocks_install_until_the_last_owner_finishes() {
        let activity = UpdateActivity::default();
        let request = activity.begin("Evidence processing").unwrap();
        let task = request.for_task();
        drop(request);
        assert!(activity.begin_install().is_err());
        drop(task);
        let install = activity.begin_install().unwrap();
        assert!(activity.begin("Memory analysis").is_err());
        drop(install); // A failed installation must release admission.
        assert!(activity.begin("Memory analysis").is_ok());
    }

    #[test]
    fn concurrent_work_and_install_cannot_both_be_admitted() {
        for _ in 0..100 {
            let activity = UpdateActivity::default();
            let barrier = Arc::new(Barrier::new(2));
            let other = activity.clone();
            let sync = barrier.clone();
            let work = std::thread::spawn(move || {
                sync.wait();
                let lease = other.begin("Export");
                sync.wait();
                lease
            });
            barrier.wait();
            let install = activity.begin_install();
            barrier.wait();
            let work = work.join().unwrap();
            assert_ne!(install.is_ok(), work.is_ok());
        }
    }
}
