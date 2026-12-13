use std::collections::HashSet;

/// Bounded execution concurrency pool for Bare-Metal Factory mode (`--max-concurrency 1..=64`).
#[derive(Debug)]
pub struct ConcurrencyPool {
    max_concurrency: usize,
    active: HashSet<String>,
}

impl ConcurrencyPool {
    pub fn new(max_concurrency: u16) -> Self {
        Self {
            max_concurrency: usize::from(max_concurrency.clamp(1, 64)),
            active: HashSet::new(),
        }
    }

    #[cfg(test)]
    pub fn max_concurrency(&self) -> u16 {
        u16::try_from(self.max_concurrency).unwrap_or(64)
    }

    #[cfg(test)]
    pub fn active_count(&self) -> usize {
        self.active.len()
    }

    pub fn try_acquire(&mut self, execution_id: &str) -> Result<(), String> {
        if self.active.contains(execution_id) {
            return Ok(());
        }
        if self.active.len() >= self.max_concurrency {
            return Err(format!(
                "runner concurrency limit reached ({}/{})",
                self.active.len(),
                self.max_concurrency
            ));
        }
        self.active.insert(execution_id.to_string());
        Ok(())
    }

    pub fn release(&mut self, execution_id: &str) -> bool {
        self.active.remove(execution_id)
    }

    pub fn unclaimed(&self, claimed: &[String]) -> Vec<String> {
        self.active
            .iter()
            .filter(|id| !claimed.contains(id))
            .cloned()
            .collect()
    }

    pub fn drain_all(&mut self) -> Vec<String> {
        self.active.drain().collect()
    }
}
